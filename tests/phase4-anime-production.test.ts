import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertSafeStoragePath,
  assertVoiceAssignmentUnchanged,
  buildAudioSyncPlan,
  buildDefaultProductionTimeline,
  buildProviderAwareVideoInput,
  buildPublishingPackage,
  clampSignedUrlTtl,
  computeSha256Hex,
  convertImageBytesToSafeBase64,
  estimatePhase4ProductionCosts,
  extractGlobalSubtitleCuesFromClips,
  generateAnimeAssSubtitle,
  PAID_VIDEO_GENERATION_ENABLED,
  PAID_VOICE_GENERATION_ENABLED,
  planEpisodeClips,
  ProductionOrchestrator,
  splitDurationIntoDualProviderClips,
  validateCharacterReferences,
  validateProductionApprovalGate,
  buildSceneVoiceTimeline,
  type CharacterReferenceSummary,
  type CreateProductionRunStoreInput,
  type CreativeSceneInput,
  type EnqueueProductionJobInput,
  type PersistedProductionJobRecord,
  type PlannedClipSpec,
  type ProductionApprovalGateInput,
  type ProductionApprovalRecord,
  type ProductionClipPatch,
  type ProductionClipRecord,
  type ProductionRunPatch,
  type ProductionRunRecord,
  type ProductionStorageBucket,
  type ProductionStoragePort,
  type ProductionStore,
  type ProductionTimelineRecord,
  type PublishingPackageRecord,
  type VideoAssetRecord,
} from "@/lib/production";
import { mapHttpErrorToProviderError, ProviderError } from "@/lib/providers";
import {
  buildDefaultMediaProviderState,
  VideoProviderRouter,
  type MediaProviderStateRecord,
  type ReserveVideoJobInput,
  type UpdateVideoJobPatch,
  type UpsertProviderStatePatch,
  type VideoJobRecord,
  type VideoRouterCostLedgerEntry,
  type VideoRouterProviderLogEntry,
  type VideoRouterStore,
} from "@/lib/video";
import type { VoiceIdentityBibleEntry } from "@/lib/voice";
import {
  buildFfmpegAssemblyArgs,
  ensurePathInsideDir,
  MockFixtureAssembler,
  ProductionWorkerRunner,
  type ClaimedAssemblyJob,
  type WorkerQueuePort,
} from "@/lib/worker";

const OWNER_UUID = "11111111-1111-4111-8111-111111111111";
const INTRUDER_UUID = "99999999-9999-4999-8999-999999999999";
const PROJECT_UUID = "22222222-2222-4222-8222-222222222222";
const ASSET_UUID = "33333333-3333-4333-8333-333333333333";

// Valid minimal PNG header bytes (magic bytes for magic-byte verification)
const SAMPLE_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

function makeSampleScenes(): CreativeSceneInput[] {
  return [
    {
      sceneId: "44444444-4444-4444-8444-444444444401",
      sceneNumber: 1,
      title: "Atap Neon Malam",
      durationSeconds: 14, // Splits into 7s + 7s (strictly 4..12s!)
      promptVisual: "Neoz berdiri tenang di atas gedung bertingkat neon malam Jakarta-Tokyo.",
      cameraDirection: "Slow orbital push-in, low angle silhouette",
      environmentLock: "Wet rain-slicked rooftop, magenta/cyan neon skyline, night fog",
      continuityNotes: "Maintain rain reflections and Neoz dark-purple jacket trim",
      characterSlugs: ["neoz", "vara"],
      referenceImagePaths: [`${OWNER_UUID}/mascots/neoz-ref.png`],
      dialogueCues: [
        {
          id: "line-1",
          speakerSlug: "neoz",
          speakerName: "Neoz",
          text: "Hujan malam ini terlalu tenang.",
          language: "id",
          startSec: 1.0,
          endSec: 4.5,
          faceSafeZone: "bottom_safe",
        },
        {
          id: "line-2",
          speakerSlug: "vara",
          speakerName: "Vara",
          text: "Kau selalu waspada, Neoz. Santai sedikit dong.",
          language: "id",
          startSec: 8.2,
          endSec: 12.6,
          faceSafeZone: "lower_occupied",
        },
      ],
      audioDirection: {
        mood: "tense_melancholic",
        bgmCue: "Dark synth-piano pad 90 BPM",
        sfxCues: ["soft_rain_loop", "distant_thunder"],
        ambientCue: "Night city rooftop wind",
        targetLufs: -14,
        nativeAudioEnabled: true,
      },
      subtitleDirection: {
        enabled: true,
        language: "id",
        secondaryLanguage: "en",
        position: "bottom_safe",
        speakerStyled: true,
        notes: "Vara close-up at beat 2 uses top-safe override",
      },
    },
    {
      sceneId: "44444444-4444-4444-8444-444444444402",
      sceneNumber: 2,
      title: "Yuji Mendobrak Pintu",
      durationSeconds: 10, // Single 10s clip
      promptVisual: "Yuji berlari kencang membuka pintu atap sambil melambaikan tangan penuh semangat.",
      cameraDirection: "Dynamic whip pan to medium action shot",
      environmentLock: "Wet rain-slicked rooftop, steel rooftop door, warm yellow stairwell spill",
      continuityNotes: "Yuji wears yellow hoodie accents, hair slightly damp",
      characterSlugs: ["yuji", "neoz"],
      continueFromPreviousFrame: true,
      dialogueCues: [
        {
          id: "line-3",
          speakerSlug: "yuji",
          speakerName: "Yuji",
          text: "Kalian berdua jangan mulai misi tanpa aku!",
          language: "id",
          startSec: 1.5,
          endSec: 6.2,
        },
      ],
      audioDirection: {
        mood: "energetic_comedic",
        bgmCue: "Upbeat anime percussion sting",
        sfxCues: ["metal_door_slam", "footsteps_puddle"],
        ambientCue: "Night city rooftop wind",
        targetLufs: -14,
        nativeAudioEnabled: true,
      },
      subtitleDirection: {
        enabled: true,
        language: "id",
        position: "bottom_safe",
        speakerStyled: true,
        notes: "",
      },
    },
  ];
}

function makeCharacterRegistry(allLocked = true): CharacterReferenceSummary[] {
  return [
    {
      slug: "neoz",
      name: "Neoz",
      isOfficialMascot: true,
      officialMascotSlug: "neoz",
      identityLocked: allLocked,
      visualSummary: "Dark layered hair, dark purple-trimmed outfit",
      accentHex: "#7C3AED",
      referenceStoragePath: `${OWNER_UUID}/mascots/neoz-ref.png`,
      referenceSignedUrl: "https://example.supabase.co/storage/v1/object/sign/mascots/neoz.png",
      voiceApproved: true,
      voiceProfileId: "vp-neoz-1",
      providerVoiceId: "Indonesian_ReservedYoungMan",
      voiceModelId: "minimax/speech-2.8-turbo",
    },
    {
      slug: "vara",
      name: "Vara",
      isOfficialMascot: true,
      officialMascotSlug: "vara",
      identityLocked: true,
      visualSummary: "Long flowing hair, elegant pink accents",
      accentHex: "#EC4899",
      referenceStoragePath: `${OWNER_UUID}/mascots/vara-ref.png`,
      referenceSignedUrl: "https://example.supabase.co/storage/v1/object/sign/mascots/vara.png",
      voiceApproved: true,
      voiceProfileId: "vp-vara-1",
      providerVoiceId: "Indonesian_CalmWoman",
      voiceModelId: "minimax/speech-2.8-turbo",
    },
    {
      slug: "yuji",
      name: "Yuji",
      isOfficialMascot: true,
      officialMascotSlug: "yuji",
      identityLocked: true,
      visualSummary: "Brown spiky hair, energetic yellow streetwear",
      accentHex: "#F59E0B",
      referenceStoragePath: null,
      referenceSignedUrl: null,
      voiceApproved: false,
      voiceProfileId: null,
      providerVoiceId: null,
      voiceModelId: null,
    },
  ];
}

// ============================================================================
// Persistent In-Memory Mocks (Mirroring Supabase Phase 3 & Phase 4 Contracts)
// ============================================================================
class MockPrivateStorage implements ProductionStoragePort {
  public objects = new Map<string, { bytes: Uint8Array; contentType: string; sha256: string }>();

  async upload(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    path: string;
    bytes: Uint8Array;
    contentType: string;
  }) {
    const safePath = assertSafeStoragePath(params.ownerId, params.path);
    const sha256 = computeSha256Hex(params.bytes);
    this.objects.set(`${params.bucket}::${safePath}`, {
      bytes: new Uint8Array(params.bytes),
      contentType: params.contentType,
      sha256,
    });
    return {
      bucket: params.bucket,
      path: safePath,
      byteLength: params.bytes.byteLength,
      contentType: params.contentType,
      sha256Checksum: sha256,
    };
  }

  async download(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    path: string;
  }) {
    const safePath = assertSafeStoragePath(params.ownerId, params.path);
    const hit = this.objects.get(`${params.bucket}::${safePath}`);
    if (!hit) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        message: `Object not found: ${params.bucket}/${safePath}`,
      });
    }
    return { bytes: new Uint8Array(hit.bytes), byteLength: hit.bytes.byteLength };
  }

  async createSignedUrl(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    path: string;
    expiresInSeconds?: number;
    downloadFilename?: string;
  }) {
    const safePath = assertSafeStoragePath(params.ownerId, params.path);
    const ttl = clampSignedUrlTtl(params.expiresInSeconds);
    const dl = params.downloadFilename
      ? `&download=${encodeURIComponent(params.downloadFilename)}`
      : "";
    return {
      bucket: params.bucket,
      path: safePath,
      signedUrl: `https://mock.supabase.co/storage/v1/object/sign/${params.bucket}/${safePath}?token=mock&ttl=${ttl}${dl}`,
      expiresInSeconds: ttl,
      expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
    };
  }

  async exists(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    path: string;
  }) {
    const safePath = assertSafeStoragePath(params.ownerId, params.path);
    return this.objects.has(`${params.bucket}::${safePath}`);
  }
}

class MockVideoStore implements VideoRouterStore {
  public states = new Map<string, MediaProviderStateRecord>();
  public jobs = new Map<string, VideoJobRecord>();
  public costs: VideoRouterCostLedgerEntry[] = [];
  public logs: VideoRouterProviderLogEntry[] = [];
  private actualJobs = new Set<string>();

  async getOrInitProviderState(userId: string) {
    const s = this.states.get(userId);
    if (s) return { ...s };
    const created = buildDefaultMediaProviderState(userId);
    this.states.set(userId, created);
    return { ...created };
  }
  async saveProviderState(userId: string, patch: UpsertProviderStatePatch) {
    const cur = await this.getOrInitProviderState(userId);
    const next: MediaProviderStateRecord = { ...cur, ...patch, updatedAt: new Date().toISOString() };
    this.states.set(userId, next);
    return { ...next };
  }
  async getJobById(userId: string, jobId: string) {
    const j = this.jobs.get(jobId);
    return j && j.userId === userId ? { ...j } : null;
  }
  async getJobByIdempotencyKey(userId: string, idempotencyKey: string) {
    const matches = [...this.jobs.values()].filter(
      (j) => j.userId === userId && j.idempotencyKey === idempotencyKey
    );
    if (matches.length === 0) return null;
    return { ...(matches.find((m) => m.status !== "failed") ?? matches[matches.length - 1]!) };
  }
  async reserveJob(input: ReserveVideoJobInput) {
    const active = [...this.jobs.values()].find(
      (j) => j.userId === input.userId && j.idempotencyKey === input.idempotencyKey && j.status !== "failed"
    );
    if (active) return { job: { ...active }, created: false };
    const now = new Date().toISOString();
    const rec: VideoJobRecord = {
      id: crypto.randomUUID(),
      userId: input.userId,
      projectId: input.projectId,
      productionJobId: input.productionJobId,
      sceneId: input.sceneId,
      idempotencyKey: input.idempotencyKey,
      provider: input.provider,
      modelId: input.modelId,
      providerTaskId: null,
      status: "submitting",
      currency: input.currency,
      estimatedCost: input.estimatedCost,
      actualCost: null,
      outputUrl: null,
      storageBucket: "clips",
      storagePath: null,
      errorCode: null,
      errorMessage: null,
      billingRecorded: false,
      attemptCount: 1,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };
    this.jobs.set(rec.id, rec);
    return { job: { ...rec }, created: true };
  }
  async updateJob(userId: string, jobId: string, patch: UpdateVideoJobPatch) {
    const cur = this.jobs.get(jobId);
    if (!cur || cur.userId !== userId) throw new Error("Job not found");
    const next = { ...cur, ...patch, updatedAt: new Date().toISOString() };
    this.jobs.set(jobId, next);
    return { ...next };
  }
  async recordCost(entry: VideoRouterCostLedgerEntry) {
    if (entry.recordType === "actual") {
      if (this.actualJobs.has(entry.videoProviderJobId)) return;
      this.actualJobs.add(entry.videoProviderJobId);
    }
    this.costs.push({ ...entry });
  }
  async recordLog(entry: VideoRouterProviderLogEntry) {
    this.logs.push({ ...entry });
  }
}

class MockProductionStore implements ProductionStore, WorkerQueuePort {
  public approvals: ProductionApprovalRecord[] = [];
  public runs = new Map<string, ProductionRunRecord>();
  public clips = new Map<string, ProductionClipRecord>();
  public jobs = new Map<string, PersistedProductionJobRecord>();
  public assets = new Map<string, VideoAssetRecord>();
  public subtitles = new Map<string, Record<string, unknown>>();
  public timelines = new Map<string, ProductionTimelineRecord>();
  public packages = new Map<string, PublishingPackageRecord>();

  async getLatestStage5Approval(ownerId: string, projectId: string) {
    const hits = this.approvals.filter((a) => a.userId === ownerId && a.projectId === projectId);
    return hits[hits.length - 1] ?? null;
  }
  async saveStage5Approval(
    ownerId: string,
    input: ProductionApprovalGateInput,
    decidedAtIso: string
  ) {
    const rec: ProductionApprovalRecord = {
      id: crypto.randomUUID(),
      userId: ownerId,
      projectId: input.projectId,
      approvalType: "stage5_production_start",
      status: "approved",
      creativeApproved: input.creativeApproved,
      characterDesignApproved: input.characterDesignApproved,
      voiceAssignmentApproved: input.voiceAssignmentApproved,
      productionPlanApproved: input.productionPlanApproved,
      costEstimateApproved: input.costEstimateApproved,
      estimatedCostUsd: input.estimatedCostUsd,
      estimatedCostIdr: input.estimatedCostIdr,
      approvedByUserId: ownerId,
      feedbackNotes: input.feedbackNotes ?? "",
      decidedAt: decidedAtIso,
      createdAt: decidedAtIso,
      updatedAt: decidedAtIso,
    };
    this.approvals.push(rec);
    return { ...rec };
  }
  async getRunById(ownerId: string, runId: string) {
    const r = this.runs.get(runId);
    return r && r.userId === ownerId ? { ...r } : null;
  }
  async getRunByIdempotencyKey(ownerId: string, idempotencyKey: string) {
    const hit = [...this.runs.values()].find(
      (r) => r.userId === ownerId && r.idempotencyKey === idempotencyKey
    );
    return hit ? { ...hit } : null;
  }
  async createRunWithClips(run: CreateProductionRunStoreInput, planned: PlannedClipSpec[]) {
    const existing = await this.getRunByIdempotencyKey(run.userId, run.idempotencyKey);
    if (existing) {
      return {
        run: existing,
        clips: await this.listClipsForRun(run.userId, existing.id),
        created: false,
      };
    }
    const now = new Date().toISOString();
    const runRec: ProductionRunRecord = {
      id: crypto.randomUUID(),
      ...run,
      parentJobId: null,
      status: "queued",
      stage: run.approvalId ? "approved" : "planning",
      actualCostUsd: 0,
      actualCostIdr: 0,
      completedClips: 0,
      failedClips: 0,
      reconcilingClips: 0,
      progress: 0,
      finalVideoAssetId: null,
      teaserVideoAssetId: null,
      subtitleId: null,
      diagnostics: {},
      errorCode: null,
      errorMessage: null,
      startedAt: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.runs.set(runRec.id, runRec);
    const createdClips: ProductionClipRecord[] = [];
    const idByOrder = new Map<number, string>();
    for (const c of planned) {
      const id = crypto.randomUUID();
      const rec: ProductionClipRecord = {
        id,
        userId: run.userId,
        productionRunId: runRec.id,
        projectId: run.projectId,
        sceneId: c.sceneId,
        clipOrder: c.clipOrder,
        idempotencyKey: c.idempotencyKey,
        sceneTitle: c.sceneTitle,
        promptVisual: c.promptVisual,
        cameraDirection: c.cameraDirection,
        environmentLock: c.environmentLock,
        durationSeconds: c.durationSeconds,
        continuityMode: c.continuityMode,
        continuityFromClipId:
          c.continuityFromClipOrder !== null ? (idByOrder.get(c.continuityFromClipOrder) ?? null) : null,
        lastFrameStoragePath: null,
        characterSlugs: [...c.characterSlugs],
        referenceImagePaths: [...c.referenceImagePaths],
        dialogueCues: [...c.dialogueCues],
        audioDirection: c.audioDirection,
        subtitleDirection: c.subtitleDirection,
        status: "queued",
        boundProvider: null,
        videoProviderJobId: null,
        childJobId: null,
        videoAssetId: null,
        storageBucket: "clips",
        storagePath: null,
        archivedFromSecondary: false,
        estimatedCostUsd: c.estimatedCostUsd,
        estimatedCostIdr: c.estimatedCostIdr,
        actualCostUsd: null,
        actualCostIdr: null,
        attemptCount: 0,
        errorCode: null,
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      };
      idByOrder.set(c.clipOrder, id);
      this.clips.set(id, rec);
      createdClips.push({ ...rec });
    }
    return { run: { ...runRec }, clips: createdClips, created: true };
  }
  async updateRun(ownerId: string, runId: string, patch: ProductionRunPatch) {
    const cur = this.runs.get(runId);
    if (!cur || cur.userId !== ownerId) throw new Error("Run not found");
    const next = { ...cur, ...patch, updatedAt: new Date().toISOString() };
    this.runs.set(runId, next);
    return { ...next };
  }
  async listClipsForRun(ownerId: string, runId: string) {
    return [...this.clips.values()]
      .filter((c) => c.userId === ownerId && c.productionRunId === runId)
      .sort((a, b) => a.clipOrder - b.clipOrder)
      .map((c) => ({ ...c }));
  }
  async updateClip(ownerId: string, clipId: string, patch: ProductionClipPatch) {
    const cur = this.clips.get(clipId);
    if (!cur || cur.userId !== ownerId) throw new Error("Clip not found");
    // Mirror `protect_production_clip_plans_binding()` DB trigger!
    if (cur.boundProvider !== null && patch.boundProvider !== undefined && patch.boundProvider !== cur.boundProvider) {
      throw new Error("Clip Provider Binding Protection violated");
    }
    if (cur.status === "completed" && patch.status !== undefined && patch.status !== "completed") {
      throw new Error("Completed Clip Protection violated");
    }
    const next = { ...cur, ...patch, updatedAt: new Date().toISOString() };
    this.clips.set(clipId, next);
    return { ...next };
  }
  async enqueueJob(input: EnqueueProductionJobInput) {
    const existing = [...this.jobs.values()].find(
      (j) => j.userId === input.userId && j.idempotencyKey === input.idempotencyKey
    );
    if (existing) return { job: { ...existing }, created: false };
    const now = new Date().toISOString();
    const rec: PersistedProductionJobRecord = {
      id: crypto.randomUUID(),
      userId: input.userId,
      projectId: input.projectId,
      productionRunId: input.productionRunId ?? null,
      parentJobId: input.parentJobId ?? null,
      videoProviderJobId: input.videoProviderJobId ?? null,
      clipIndex: input.clipIndex ?? null,
      jobType: input.jobType,
      idempotencyKey: input.idempotencyKey,
      provider: input.provider,
      status: input.status ?? "queued",
      progress: input.progress ?? 0,
      attemptCount: 0,
      maxAttempts: input.maxAttempts ?? 3,
      nextRetryAt: null,
      workerId: null,
      leaseToken: null,
      leaseExpiresAt: null,
      requestPayload: input.requestPayload,
      resultPayload: {},
      errorCode: null,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };
    this.jobs.set(rec.id, rec);
    return { job: { ...rec }, created: true };
  }
  async updateJob(ownerId: string, jobId: string, patch: Record<string, unknown>) {
    const cur = this.jobs.get(jobId);
    if (!cur || cur.userId !== ownerId) throw new Error("Job not found");
    const next = { ...cur, ...patch, updatedAt: new Date().toISOString() } as PersistedProductionJobRecord;
    this.jobs.set(jobId, next);
    return { ...next };
  }
  async recordVideoAsset(asset: Omit<VideoAssetRecord, "id" | "createdAt">) {
    const rec: VideoAssetRecord = {
      ...asset,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.assets.set(rec.id, rec);
    return { ...rec };
  }
  async getVideoAssetById(ownerId: string, assetId: string) {
    const a = this.assets.get(assetId);
    return a && a.userId === ownerId ? { ...a } : null;
  }
  async saveSubtitleMetadata(params: Record<string, unknown>) {
    const id = crypto.randomUUID();
    this.subtitles.set(id, { id, ...params });
    return { id };
  }
  async saveTimeline(tl: {
    userId: string;
    productionRunId: string;
    projectId: string;
    fps: number;
    totalDurationMs: number;
    tracks: ProductionTimelineRecord["tracks"];
    inspectorNotes: string;
  }) {
    const prev = this.timelines.get(tl.productionRunId);
    const rec: ProductionTimelineRecord = {
      id: prev?.id ?? crypto.randomUUID(),
      ...tl,
      version: prev ? prev.version + 1 : 1,
      updatedAt: new Date().toISOString(),
    };
    this.timelines.set(tl.productionRunId, rec);
    return { ...rec };
  }
  async getTimelineByRunId(ownerId: string, runId: string) {
    const t = this.timelines.get(runId);
    return t && t.userId === ownerId ? { ...t } : null;
  }
  async savePublishingPackage(_ownerId: string, pkg: PublishingPackageRecord) {
    const rec = { ...pkg, id: crypto.randomUUID() };
    this.packages.set(pkg.productionRunId, rec);
    return rec;
  }

  // WorkerQueuePort implementation with strict lease locking
  async claimNextAssemblyJob(params: {
    workerId: string;
    leaseDurationMs: number;
    nowIso: string;
  }): Promise<ClaimedAssemblyJob | null> {
    const nowMs = Date.parse(params.nowIso);
    const candidate = [...this.jobs.values()].find((j) => {
      if (j.jobType !== "video_assembly" && j.jobType !== "teaser_assembly") return false;
      if (j.status === "queued") return true;
      if (j.status === "retrying") return !j.nextRetryAt || Date.parse(j.nextRetryAt) <= nowMs;
      if (j.status === "processing") {
        return j.leaseExpiresAt !== null && Date.parse(j.leaseExpiresAt) <= nowMs;
      }
      return false;
    });
    if (!candidate) return null;
    const leaseToken = crypto.randomUUID();
    const leaseExpiresAt = new Date(nowMs + params.leaseDurationMs).toISOString();
    candidate.status = "processing";
    candidate.workerId = params.workerId;
    candidate.leaseToken = leaseToken;
    candidate.leaseExpiresAt = leaseExpiresAt;
    candidate.attemptCount += 1;
    return {
      id: candidate.id,
      userId: candidate.userId,
      projectId: candidate.projectId,
      episodeId: null,
      productionRunId: candidate.productionRunId ?? "",
      jobType: candidate.jobType as "video_assembly" | "teaser_assembly",
      attemptCount: candidate.attemptCount,
      maxAttempts: candidate.maxAttempts,
      workerId: params.workerId,
      leaseToken,
      leaseExpiresAt,
      payload: candidate.requestPayload as ClaimedAssemblyJob["payload"],
    };
  }
  async renewLeaseAndProgress(params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    progress: number;
    leaseExpiresAt: string;
  }) {
    const j = this.jobs.get(params.jobId);
    if (!j || j.workerId !== params.workerId || j.leaseToken !== params.leaseToken) return false;
    j.progress = params.progress;
    j.leaseExpiresAt = params.leaseExpiresAt;
    return true;
  }
  async completeAssemblyJob(params: {
    job: ClaimedAssemblyJob;
    asset: {
      storageBucket: "exports";
      storagePath: string;
      fileSizeBytes: number;
      sha256Checksum: string;
      nativeResolution: "768P" | "2K";
      exportResolution: "720p" | "1080p";
      resolutionDisclosure: string;
      aspectRatio: "16:9" | "9:16";
      fps: number;
      durationSeconds: number;
      brandingApplied: boolean;
      engine: "local_ffmpeg" | "mock_fixture";
    };
    completedAt: string;
  }) {
    const asset = await this.recordVideoAsset({
      userId: params.job.userId,
      projectId: params.job.projectId,
      episodeId: params.job.episodeId,
      sceneId: null,
      productionJobId: params.job.id,
      videoProviderJobId: null,
      assetType: params.job.jobType === "teaser_assembly" ? "teaser_clip" : "assembled_episode",
      sourceProvider: "local_ffmpeg",
      storageBucket: "exports",
      storagePath: params.asset.storagePath,
      nativeResolution: params.asset.nativeResolution,
      exportResolution: params.asset.exportResolution,
      resolutionDisclosure: params.asset.resolutionDisclosure,
      aspectRatio: params.asset.aspectRatio,
      fps: params.asset.fps,
      durationSeconds: params.asset.durationSeconds,
      fileSizeBytes: params.asset.fileSizeBytes,
      hasNativeAudio: true,
      brandingApplied: params.asset.brandingApplied,
      sourceExpiresAt: null,
      archivedAt: params.completedAt,
      sha256Checksum: params.asset.sha256Checksum,
    });
    const j = this.jobs.get(params.job.id)!;
    j.status = "completed";
    j.progress = 100;
    j.leaseToken = null;
    j.leaseExpiresAt = null;
    j.completedAt = params.completedAt;
    const run = this.runs.get(params.job.productionRunId);
    if (run) {
      run.finalVideoAssetId = asset.id;
      run.status = "completed";
      run.stage = "completed";
      run.progress = 100;
      run.completedAt = params.completedAt;
    }
    return { videoAssetId: asset.id };
  }
  async failAssemblyJob(params: {
    job: ClaimedAssemblyJob;
    nextStatus: "retrying" | "failed";
    nextRetryAt: string | null;
    errorCode: string;
    errorMessage: string;
  }) {
    const j = this.jobs.get(params.job.id)!;
    j.status = params.nextStatus;
    j.nextRetryAt = params.nextRetryAt;
    j.leaseToken = null;
    j.leaseExpiresAt = null;
    j.errorCode = params.errorCode;
    j.errorMessage = params.errorMessage;
  }
}

// ============================================================================
// Mock Supabase for Owner-Only API Route Security & Signed URL Tests
// ============================================================================
const routeMockState = {
  sessionUserId: OWNER_UUID as string | null,
  assets: [
    {
      id: ASSET_UUID,
      user_id: OWNER_UUID,
      project_id: PROJECT_UUID,
      asset_type: "assembled_episode",
      source_provider: "local_ffmpeg",
      storage_bucket: "exports",
      storage_path: `${OWNER_UUID}/runs/run-1/episode-1080p-24fps.mp4`,
      native_resolution: "2K",
      export_resolution: "1080p",
      resolution_disclosure: "Source 2K downscaled to 1080p @ 24 FPS.",
      aspect_ratio: "16:9",
      fps: 24,
      duration_seconds: 24,
      file_size_bytes: 1024,
      has_native_audio: true,
      branding_applied: true,
    },
  ] as Array<Record<string, unknown>>,
};

function makeRouteBuilder(table: string) {
  const filters: Array<(r: Record<string, unknown>) => boolean> = [];
  let op: "select" | "insert" | "update" | "upsert" = "select";
  let payload: Record<string, unknown> | null = null;

  const getRows = () => {
    if (table === "users") {
      return [{ id: OWNER_UUID, email: "owner@shaaproductions.studio", role: "owner", is_active: true }];
    }
    if (table === "video_assets") return routeMockState.assets;
    return [];
  };

  const exec = async (mode: "many" | "single" | "maybeSingle" = "many") => {
    if (op === "insert" || op === "upsert") {
      const row = { id: crypto.randomUUID(), ...payload };
      return { data: mode === "many" ? [row] : row, error: null };
    }
    const rows = getRows().filter((r) => filters.every((f) => f(r)));
    if (mode === "single") {
      return rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: "Not found" } };
    }
    if (mode === "maybeSingle") return { data: rows[0] ?? null, error: null };
    return { data: rows, error: null };
  };

  const b = {
    select: () => b,
    insert: (p: Record<string, unknown>) => {
      op = "insert";
      payload = p;
      return b;
    },
    update: (p: Record<string, unknown>) => {
      op = "update";
      payload = p;
      return b;
    },
    upsert: (p: Record<string, unknown>) => {
      op = "upsert";
      payload = p;
      return b;
    },
    eq: (col: string, val: unknown) => {
      filters.push((r) => r[col] === val);
      return b;
    },
    order: () => b,
    limit: () => b,
    single: () => exec("single"),
    maybeSingle: () => exec("maybeSingle"),
    then: (res?: ((v: unknown) => unknown) | null, rej?: ((e: unknown) => unknown) | null) =>
      exec("many").then(res, rej),
  };
  return b;
}

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: {
      getUser: async () =>
        routeMockState.sessionUserId
          ? { data: { user: { id: routeMockState.sessionUserId, email: "owner@shaaproductions.studio" } }, error: null }
          : { data: { user: null }, error: { message: "Unauthenticated" } },
    },
    from: (t: string) => makeRouteBuilder(t),
  })),
  createSupabaseAdminClient: vi.fn(() => ({
    from: (t: string) => makeRouteBuilder(t),
    storage: {
      listBuckets: async () => ({ data: [{ id: "exports" }, { id: "clips" }, { id: "audio" }, { id: "subtitles" }], error: null }),
      from: (bucket: string) => ({
        createSignedUrl: async (objectPath: string, ttl: number, opts?: { download?: string }) => ({
          data: {
            signedUrl: `https://signed.supabase.co/${bucket}/${objectPath}?ttl=${ttl}${opts?.download ? `&dl=${opts.download}` : ""}`,
          },
          error: null,
        }),
      }),
    },
  })),
}));

import { POST as postApprove } from "@/app/api/production/approve/route";
import { POST as postStart } from "@/app/api/production/start/route";
import { POST as postTimeline } from "@/app/api/production/timeline/route";
import { GET as getSnapshot } from "@/app/api/production/snapshot/route";
import { GET as getAssetSignedUrl } from "@/app/api/production/assets/[id]/url/route";

describe("Phase 4 — Additive SQL Migration Safety Audit (20261206000006)", () => {
  const sqlPath = path.resolve(
    process.cwd(),
    "supabase/migrations/20261206000006_phase4_anime_production.sql"
  );
  const sql = fs.readFileSync(sqlPath, "utf8");

  it("is strictly additive, atomic, rerun-safe, least-privilege, and enforces 4–12s clips & 5-gate Stage 5 approval", () => {
    expect(sql).toContain("begin;");
    expect(sql).toContain("commit;");
    expect(sql).toContain("to_regprocedure('public.set_updated_at()') is null");
    expect(sql).toContain("idx_cost_records_one_actual_per_video_job");

    expect(sql).toContain("create table if not exists public.production_runs");
    expect(sql).toContain("create table if not exists public.production_clip_plans");
    expect(sql).toContain("create table if not exists public.production_timelines");
    expect(sql).toContain("create table if not exists public.production_publishing_packages");

    // 4-12s dual-provider clip duration rule
    expect(sql).toContain("duration_seconds between 4 and 12");
    // 5-checkpoint Stage 5 approval gate
    expect(sql).toContain("chk_approvals_stage5_all_gates");
    expect(sql).toContain("creative_approved = true");
    expect(sql).toContain("character_design_approved = true");
    expect(sql).toContain("voice_assignment_approved = true");
    expect(sql).toContain("production_plan_approved = true");
    expect(sql).toContain("cost_estimate_approved = true");
    // Worker lease columns & needs_reconciliation status
    expect(sql).toContain("lease_token uuid");
    expect(sql).toContain("lease_expires_at timestamptz");
    expect(sql).toContain("'needs_reconciliation'");
    // Provider binding protection trigger
    expect(sql).toContain("protect_production_clip_plans_binding()");
    // Least-privilege RLS
    expect(sql).toContain("revoke all on table public.%I from anon");
    expect(sql).toContain("grant select on table public.%I to authenticated");
    expect(sql).toContain("grant all on table public.%I to service_role");

    const executableSql = sql
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .toLowerCase();
    expect(executableSql).not.toMatch(/\bdrop\s+table\b/);
    expect(executableSql).not.toMatch(/\btruncate\b/);
  });
});

describe("Phase 4 — Paid Generation Flags, Clip Planner (4–12s), USD/IDR Cost Separation & Approval Gate", () => {
  it("keeps BOTH PAID_VIDEO_GENERATION_ENABLED and PAID_VOICE_GENERATION_ENABLED strictly false", () => {
    expect(PAID_VIDEO_GENERATION_ENABLED).toBe(false);
    expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);
  });

  it("3 & 4. splits arbitrary durations >= 4s strictly into 4–12s clips matching target duration exactly", () => {
    for (const total of [4, 6, 12, 13, 14, 24, 25, 30, 45, 60, 300]) {
      const chunks = splitDurationIntoDualProviderClips(total, 6);
      expect(chunks.reduce((a, b) => a + b, 0)).toBe(total);
      for (const d of chunks) {
        expect(d).toBeGreaterThanOrEqual(4);
        expect(d).toBeLessThanOrEqual(12);
        expect(Number.isInteger(d)).toBe(true);
      }
    }
    expect(() => splitDurationIntoDualProviderClips(3)).toThrow(/integer >= 4/i);
  });

  it("1 & 15. plans episode clips, computes strictly separated USD & IDR estimates, and validates all 5 approval gates", () => {
    const plan = planEpisodeClips({
      runKey: "ep01-test",
      targetDurationSeconds: 24,
      exportResolution: "1080p",
      preferredClipSeconds: 7,
      scenes: makeSampleScenes(),
    });
    expect(plan.matchesTargetDuration).toBe(true);
    expect(plan.plannedDurationSeconds).toBe(24);
    expect(plan.clips).toHaveLength(3); // 7s + 7s + 10s
    expect(plan.nativeResolution).toBe("2K");
    expect(plan.kiosApiIdOption).toBe("2k");
    expect(plan.clips[1]?.continuityMode).toBe("last_frame_i2v");
    expect(plan.clips[2]?.continuityMode).toBe("last_frame_i2v");

    const est = estimatePhase4ProductionCosts({
      clips: plan.clips,
      exportResolution: "1080p",
      audioMode: "voice_bible_tts_mix",
      ttsModelId: "minimax/speech-2.8-turbo",
    });
    expect(est.usd.currency).toBe("USD");
    expect(est.idr.currency).toBe("IDR");
    expect(est.usd.videoPrimaryUsd).toBeCloseTo(24 * 0.156, 6);
    expect(est.idr.videoFallbackIdr).toBe(24 * 4000);
    expect(est.idr.voiceTtsIdr).toBeGreaterThan(0);
    expect(est.exchangeRateNote).toMatch(/ZERO invented exchange rate/i);

    // Incomplete approval gate rejected
    const partial = validateProductionApprovalGate({
      creativeApproved: true,
      characterDesignApproved: true,
      voiceAssignmentApproved: false,
      productionPlanApproved: true,
      costEstimateApproved: true,
    });
    expect(partial.approved).toBe(false);
    expect(partial.missingGates).toContain("voice_assignment_approval");

    // Unapproved speaker voices also fail approval gate when checked
    const unapprovedVoice = validateProductionApprovalGate(
      {
        creativeApproved: true,
        characterDesignApproved: true,
        voiceAssignmentApproved: true,
        productionPlanApproved: true,
        costEstimateApproved: true,
      },
      { ready: false, missingSpeakers: ["Yuji"] }
    );
    expect(unapprovedVoice.approved).toBe(false);
    expect(unapprovedVoice.missingGates[0]).toContain("Yuji");
  });
});

describe("Phase 4 — Character Continuity Lock, Voice Bible Integration, .ass Subtitles, Audio Sync & Publishing", () => {
  it("5. validates official Neoz/Vara/Yuji identity lock, enforces KiosAPI mutual exclusion, and converts safe I2V base64", () => {
    const reg = makeCharacterRegistry(true);
    const val = validateCharacterReferences(["neoz", "vara", "yuji"], reg);
    expect(val.valid).toBe(true);
    expect(val.lockedSlugs).toEqual(["neoz", "vara", "yuji"]);
    expect(val.missingReferenceFileSlugs).toEqual(["yuji"]);

    const plan = planEpisodeClips({
      runKey: "cont-check",
      targetDurationSeconds: 24,
      exportResolution: "1080p",
      scenes: makeSampleScenes(),
    });

    // KiosAPI.com clip #2 (last_frame_i2v) receives `inputReference` ONLY — NEVER mixed with `images`!
    const primaryLastFrame = buildProviderAwareVideoInput({
      targetProvider: "kiosapi",
      clip: plan.clips[1]!,
      registry: reg,
      nativeResolution: "2K",
      aspectRatio: "16:9",
      generateAudio: true,
      projectId: PROJECT_UUID,
      lastFrameSignedUrl: "https://signed.example.com/clip-1-last.png",
      characterReferenceSignedUrls: ["https://signed.example.com/neoz.png"],
    });
    expect(primaryLastFrame.inputReference).toBe("https://signed.example.com/clip-1-last.png");
    expect(primaryLastFrame.images).toBeUndefined();
    expect(primaryLastFrame.prompt).toContain("Neoz");
    expect(primaryLastFrame.prompt).toContain("Vara");

    // Kiosapi.id receives single verified base64 image ONLY — NEVER URL arrays
    const converted = convertImageBytesToSafeBase64(SAMPLE_PNG_BYTES);
    expect(converted.mime).toBe("image/png");
    expect(converted.base64DataUrl.startsWith("data:image/png;base64,")).toBe(true);

    const secondaryI2v = buildProviderAwareVideoInput({
      targetProvider: "kiosapi_id",
      clip: plan.clips[0]!,
      registry: reg,
      nativeResolution: "2K",
      aspectRatio: "16:9",
      generateAudio: true,
      projectId: PROJECT_UUID,
      characterReferenceSignedUrls: ["https://signed.example.com/neoz.png"],
      singleFallbackImageBytes: SAMPLE_PNG_BYTES,
    });
    expect(secondaryI2v.images).toBeUndefined();
    expect(secondaryI2v.inputReference).toBeUndefined();
    expect(secondaryI2v.fallbackImageMime).toBe("image/png");

    // Invalid magic bytes rejected
    expect(() => convertImageBytesToSafeBase64(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]))).toThrow(
      /magic bytes/i
    );
  });

  it("refuses auto-selecting unapproved character voices and blocks silent voice ID drift", () => {
    const bible: VoiceIdentityBibleEntry[] = [
      {
        characterSlug: "neoz",
        characterName: "Neoz",
        provider: "kiosapi_id",
        modelId: "minimax/speech-2.8-turbo",
        approvedVoiceId: "Indonesian_ReservedYoungMan",
        voiceVersion: 1,
        approvedStatus: "approved",
        isLocked: true,
        approvedAt: new Date().toISOString(),
        personalityProfile: {
          traitsId: ["Dingin", "Misterius"],
          traitsEn: ["Cool", "Mysterious"],
          desiredVoice: "Low-mid baritone",
          avoid: "Overly cheerful",
        },
      },
    ];

    const voicePlan = buildSceneVoiceTimeline({
      scenes: makeSampleScenes(),
      mascotBible: bible,
      npcAssignments: [],
      audioMode: "voice_bible_tts_mix",
    });

    expect(voicePlan.ready).toBe(false);
    expect(voicePlan.status).toBe("voice_approval_required");
    expect(voicePlan.missingSpeakers).toContain("Vara");
    expect(voicePlan.missingSpeakers).toContain("Yuji");
    // Unapproved lines stay null — NEVER auto-selected!
    expect(voicePlan.timeline.find((t) => t.speakerSlug === "yuji")?.providerVoiceId).toBeNull();

    expect(() =>
      assertVoiceAssignmentUnchanged({
        speakerName: "Neoz",
        lockedVoiceId: "Indonesian_ReservedYoungMan",
        requestedVoiceId: "Indonesian_DeterminedBoy",
      })
    ).toThrow(/cannot change silently/i);
  });

  it("11. generates speaker-aware anime .ass subtitles (ID & EN) with face-safe positioning & escaping", () => {
    const plan = planEpisodeClips({
      runKey: "sub-test",
      targetDurationSeconds: 24,
      exportResolution: "1080p",
      scenes: makeSampleScenes(),
    });
    const cues = extractGlobalSubtitleCuesFromClips(plan.clips, "id");
    const assId = generateAnimeAssSubtitle({
      ownerId: OWNER_UUID,
      runId: "run-001",
      title: "Malam di Atap Neon",
      language: "id",
      aspectRatio: "16:9",
      cues,
    });

    expect(assId.format).toBe("ass");
    expect(assId.cueCount).toBe(3);
    expect(assId.content).toContain("ScriptType: v4.00+");
    expect(assId.content).toContain("Style: Neoz,");
    expect(assId.content).toContain("Style: Vara,");
    expect(assId.content).toContain("Style: Yuji,");
    expect(assId.content).toContain("{\\an8\\fad(100,120)}"); // Vara lower_occupied face-safe override!
    expect(assId.suggestedStorageBucket).toBe("subtitles");
    expect(assId.suggestedStoragePath).toBe(`${OWNER_UUID}/runs/run-001/subtitles-id.ass`);

    // English 9:16 vertical safe-zone check + brace escaping
    const assEn = generateAnimeAssSubtitle({
      ownerId: OWNER_UUID,
      runId: "run-001",
      title: "Neon Rooftop",
      language: "en",
      aspectRatio: "9:16",
      cues: [
        {
          id: "en-1",
          speakerSlug: "neoz",
          speakerName: "Neoz",
          text: "Stay sharp {always}.",
          language: "en",
          startSec: 0.5,
          endSec: 3.0,
        },
      ],
    });
    expect(assEn.playResX).toBe(1080);
    expect(assEn.playResY).toBe(1920);
    expect(assEn.content).toContain("\\{always\\}");
  });

  it("12. builds -14 LUFS audio-video sync plan, detects missing audio & duration mismatch, and reports lip-sync honestly", () => {
    const plan = planEpisodeClips({
      runKey: "sync-test",
      targetDurationSeconds: 24,
      exportResolution: "1080p",
      scenes: makeSampleScenes(),
    });
    const sync = buildAudioSyncPlan({
      audioMode: "minimax_h3_native",
      clips: plan.clips,
      segments: [
        {
          id: "seg-1",
          kind: "voice",
          clipOrder: 1,
          label: "Neoz Line 1",
          startSec: 1.0,
          expectedDurationSec: 3.5,
          actualAudioDurationSec: 5.2, // +1.7s mismatch!
          hasAudioStream: true,
          offsetMs: 120,
          volume: 1.0,
          fadeInSec: 0.1,
          fadeOutSec: 0.15,
        },
        {
          id: "seg-2",
          kind: "voice",
          clipOrder: 2,
          label: "Vara Line 2",
          startSec: 8.2,
          expectedDurationSec: 4.0,
          actualAudioDurationSec: null,
          hasAudioStream: false, // Missing audio!
        },
      ],
    });

    expect(sync.normalizeFilter).toContain("loudnorm=I=-14");
    expect(sync.diagnostics.healthy).toBe(false);
    expect(sync.diagnostics.missingAudioCount).toBe(1);
    expect(sync.diagnostics.durationMismatchCount).toBe(1);
    expect(sync.diagnostics.lipSyncStatus).toBe("data_unavailable");
    expect(sync.diagnostics.nativeVoiceConsistencyNote).toMatch(/independently per clip/i);
  });

  it("17. generates Publishing Package strictly from Creative Flow data with 30s TikTok teaser & zero paid image gen", () => {
    const plan = planEpisodeClips({
      runKey: "pub-test",
      targetDurationSeconds: 24,
      exportResolution: "1080p",
      scenes: makeSampleScenes(),
    });
    const pkg = buildPublishingPackage({
      productionRunId: "run-pub-1",
      projectId: PROJECT_UUID,
      projectTitle: "Bayangan Neon",
      episodeTitle: "Pertemuan di Atap",
      episodeNumber: 1,
      storySummary: "Neoz dan Vara menunggu Yuji di atap gedung di bawah hujan malam.",
      genres: ["Action", "Mystery"],
      presenterSlug: "neoz",
      language: "id",
      clips: plan.clips,
      finalExportStoragePath: `${OWNER_UUID}/runs/run-pub-1/episode-1080p-24fps.mp4`,
    });

    expect(pkg.generatedFromCreativeFlowOnly).toBe(true);
    expect(pkg.videoTitle).toContain("Bayangan Neon");
    expect(pkg.videoTitle).toContain("EP 01");
    expect(pkg.description).toContain("00:00 Atap Neon Malam");
    expect(pkg.description).toContain("00:14 Yuji Mendobrak Pintu");
    expect(pkg.thumbnail.paidImageGenerationUsed).toBe(false);
    expect(pkg.thumbnail.sourceMode).toBe("video_frame_with_typography");
    expect(pkg.tiktokTeaser30s.targetSeconds).toBe(30);
    expect(pkg.tiktokTeaser30s.selectedSeconds).toBeLessThanOrEqual(30);
    expect(pkg.tiktokTeaser30s.clipOrders).toEqual([1, 2, 3]);
    expect(pkg.hashtags).toContain("#ShaaProduction");
  });
});

describe("Phase 4 — Orchestrator Integration, Fallback Archival, Resume/Idempotency & Local Fixture FFmpeg Worker", () => {
  let prodStore: MockProductionStore;
  let videoStore: MockVideoStore;
  let storage: MockPrivateStorage;
  let primaryCreateCalls: number;
  let secondaryCreateCalls: number;
  let failClip2Once: boolean;
  let timeoutClip3: boolean;
  let triggerBalanceExhaustionOnClip2: boolean;

  function makeOrchestrator(allowPaid = true) {
    const videoRouter = new VideoProviderRouter({
      store: videoStore,
      allowPaidVideoGeneration: allowPaid,
      primaryAdapter: {
        verifyConnection: async () => ({
          ok: true,
          provider: "kiosapi",
          baseUrl: "https://kiosapi.com/v1",
          configuredModel: "MiniMax-H3",
          configuredModelFound: true,
          totalModelsAvailable: 1,
          availableVideoModels: ["MiniMax-H3"],
          availableImageModels: [],
          autoGroupImageCapable: false,
          tokenGroupHint: null,
          durationMs: 10,
        }),
        createVideoTask: async (inp) => {
          primaryCreateCalls += 1;
          if (triggerBalanceExhaustionOnClip2 && primaryCreateCalls === 2) {
            throw mapHttpErrorToProviderError({
              provider: "kiosapi",
              status: 402,
              bodyText: JSON.stringify({
                error: { code: "insufficient_balance", message: "Saldo tidak mencukupi" },
              }),
              endpoint: "https://kiosapi.com/v1/videos",
            });
          }
          if (failClip2Once && primaryCreateCalls === 2) {
            failClip2Once = false;
            throw mapHttpErrorToProviderError({
              provider: "kiosapi",
              status: 502,
              bodyText: "Bad Gateway",
              endpoint: "https://kiosapi.com/v1/videos",
            });
          }
          if (timeoutClip3 && inp.seconds === 10) {
            throw new ProviderError({
              provider: "kiosapi",
              code: "TIMEOUT",
              retryable: true,
              message: "Submit timed out",
            });
          }
          return {
            task: {
              id: `kiosapi-t-${primaryCreateCalls}`,
              object: "video",
              model: "MiniMax-H3",
              status: "queued",
              progress: 0,
              createdAt: 1,
              completedAt: null,
              errorMessage: null,
              quotaRefunded: false,
            },
            reservedCostUsd: (inp.seconds ?? 6) * 0.156,
            nativeResolution: "2K",
            seconds: inp.seconds ?? 6,
            inputMode: "text",
            durationMs: 15,
          };
        },
        getVideoTaskStatus: async (taskId) => ({
          id: taskId,
          object: "video",
          model: "MiniMax-H3",
          status: "completed",
          progress: 100,
          createdAt: 1,
          completedAt: 2,
          errorMessage: null,
          quotaRefunded: false,
        }),
        downloadVideoContent: async (taskId) => ({
          taskId,
          contentType: "video/mp4",
          contentLength: 8,
          bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
          durationMs: 12,
        }),
      },
      secondaryAdapter: {
        createVideoJob: async (inp) => {
          secondaryCreateCalls += 1;
          return {
            jobId: `kiosid-j-${secondaryCreateCalls}`,
            model: "minimax/h3",
            mode: "t2v",
            status: "running",
            pollUrl: `https://api.kiosapi.id/v1/jobs/kiosid-j-${secondaryCreateCalls}`,
            estimateRupiah: (inp.durationSeconds ?? 6) * 4000,
            option: "2k",
            durationSeconds: inp.durationSeconds ?? 6,
            durationMs: 15,
          };
        },
        getVideoJobStatus: async (jobId) => ({
          jobId,
          status: "succeeded",
          videoUrl: `https://api.kiosapi.id/v1/jobs/${jobId}/video`,
          audioUrl: null,
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          costRupiah: 28000,
          errorMessage: null,
          durationMs: 12,
        }),
        downloadVideo: async (jobId) => ({
          jobId,
          contentType: "video/mp4",
          contentLength: 10,
          bytes: new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2, 1, 0]),
          durationMs: 12,
        }),
      },
    });

    return new ProductionOrchestrator({
      store: prodStore,
      videoRouter,
      storage,
      allowPaidVideoGeneration: allowPaid,
      allowPaidVoiceGeneration: false,
    });
  }

  beforeEach(() => {
    prodStore = new MockProductionStore();
    videoStore = new MockVideoStore();
    storage = new MockPrivateStorage();
    primaryCreateCalls = 0;
    secondaryCreateCalls = 0;
    failClip2Once = false;
    timeoutClip3 = false;
    triggerBalanceExhaustionOnClip2 = false;
  });

  it("blocks clip dispatch without approval AND keeps paid dispatch locked when PAID_VIDEO_GENERATION_ENABLED=false", async () => {
    const safeOrch = makeOrchestrator(false);
    const { run } = await safeOrch.createPlannedRun(OWNER_UUID, {
      projectId: PROJECT_UUID,
      runKey: "gate-test-1",
      title: "Bayangan Neon",
      storySummary: "Test",
      targetDurationSeconds: 24,
      exportResolution: "1080p",
      aspectRatio: "16:9",
      dialogueLanguage: "id",
      audioMode: "minimax_h3_native",
      scenes: makeSampleScenes(),
    });

    // Without Stage 5 approval -> rejected
    await expect(
      safeOrch.dispatchClips(OWNER_UUID, run.id, { characterRegistry: makeCharacterRegistry() })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    // Record valid 5-gate Stage 5 approval -> paid gate STILL blocks real execution!
    await safeOrch.recordStage5Approval(OWNER_UUID, {
      projectId: PROJECT_UUID,
      productionRunId: run.id,
      creativeApproved: true,
      characterDesignApproved: true,
      voiceAssignmentApproved: true,
      productionPlanApproved: true,
      costEstimateApproved: true,
      estimatedCostUsd: 3.744,
      estimatedCostIdr: 0,
      feedbackNotes: "Approved plan",
    });

    await expect(
      safeOrch.dispatchClips(OWNER_UUID, run.id, { characterRegistry: makeCharacterRegistry() })
    ).rejects.toMatchObject({ code: "UNSUPPORTED_CAPABILITY" });
    expect(primaryCreateCalls).toBe(0);
    expect(secondaryCreateCalls).toBe(0);
  });

  it("polls every submitted clip asynchronously via pollInFlightClips(), archives all MP4s, is idempotent, never submits new tasks, and unlocks assembly only when ALL clips are archived", async () => {
    const orch = makeOrchestrator(true);
    await orch.recordStage5Approval(OWNER_UUID, {
      projectId: PROJECT_UUID,
      creativeApproved: true,
      characterDesignApproved: true,
      voiceAssignmentApproved: true,
      productionPlanApproved: true,
      costEstimateApproved: true,
      estimatedCostUsd: 3.744,
      estimatedCostIdr: 0,
      feedbackNotes: "Go",
    });
    const { run, clips } = await orch.createPlannedRun(OWNER_UUID, {
      projectId: PROJECT_UUID,
      runKey: "poll-batch-1",
      title: "Bayangan Neon",
      storySummary: "Ringkasan",
      targetDurationSeconds: 24,
      exportResolution: "1080p",
      aspectRatio: "16:9",
      dialogueLanguage: "id",
      audioMode: "minimax_h3_native",
      scenes: makeSampleScenes(),
    });

    // Nothing submitted yet -> nothing to poll, assembly stays locked, zero upstream calls.
    const idle = await orch.pollInFlightClips(OWNER_UUID, run.id);
    expect(idle.polled).toBe(0);
    expect(idle.allClipsCompleted).toBe(false);
    expect(idle.readyForAssembly).toBe(false);
    await expect(
      orch.prepareSubtitlesAndEnqueueAssembly(OWNER_UUID, run.id)
    ).rejects.toMatchObject({ code: "TASK_NOT_READY" });

    // Submit all clips (mock KiosAPI.com primary).
    await orch.dispatchClips(OWNER_UUID, run.id, {
      characterRegistry: makeCharacterRegistry(),
    });
    const submittedCalls = primaryCreateCalls;
    expect(submittedCalls).toBe(clips.length);

    // One poll cycle finishes + archives every clip in a single batch.
    const cycle = await orch.pollInFlightClips(OWNER_UUID, run.id);
    expect(cycle.polled).toBe(clips.length);
    expect(cycle.completed).toBe(clips.length);
    expect(cycle.failed).toBe(0);
    expect(cycle.stillRunning).toBe(0);
    expect(cycle.allClipsCompleted).toBe(true);
    expect(cycle.readyForAssembly).toBe(true);
    expect(cycle.clips.every((c) => c.archived && c.pollError === null)).toBe(true);
    for (const c of await prodStore.listClipsForRun(OWNER_UUID, run.id)) {
      expect(
        await storage.exists({ ownerId: OWNER_UUID, bucket: "clips", path: c.storagePath! })
      ).toBe(true);
    }

    // Polling again is idempotent: zero clips polled and ZERO new provider submissions (no double billing).
    const again = await orch.pollInFlightClips(OWNER_UUID, run.id);
    expect(again.polled).toBe(0);
    expect(again.allClipsCompleted).toBe(true);
    expect(primaryCreateCalls).toBe(submittedCalls);
    expect(secondaryCreateCalls).toBe(0);

    // Assembly is now unlocked for the local FFmpeg worker.
    const prep = await orch.prepareSubtitlesAndEnqueueAssembly(OWNER_UUID, run.id);
    expect(prep.created).toBe(true);
    expect(prep.assemblyJob.jobType).toBe("video_assembly");
  });

  it("6, 7, 8, 9, 10, 14 & 15. orchestrates fallback + immediate Kiosapi.id archival, skips completed clips on resume, blocks duplicate timeout submits, and keeps USD/IDR separated", async () => {
    const orch = makeOrchestrator(true);
    await orch.recordStage5Approval(OWNER_UUID, {
      projectId: PROJECT_UUID,
      creativeApproved: true,
      characterDesignApproved: true,
      voiceAssignmentApproved: true,
      productionPlanApproved: true,
      costEstimateApproved: true,
      estimatedCostUsd: 3.744,
      estimatedCostIdr: 96000,
      feedbackNotes: "Go",
    });

    const firstCreate = await orch.createPlannedRun(OWNER_UUID, {
      projectId: PROJECT_UUID,
      runKey: "ep01-orch",
      title: "Bayangan Neon",
      storySummary: "Ringkasan",
      targetDurationSeconds: 24,
      exportResolution: "1080p",
      aspectRatio: "16:9",
      dialogueLanguage: "id",
      audioMode: "minimax_h3_native",
      scenes: makeSampleScenes(),
    });
    expect(firstCreate.created).toBe(true);

    // Idempotent re-create returns same run without duplicating clips
    const dupCreate = await orch.createPlannedRun(OWNER_UUID, {
      projectId: PROJECT_UUID,
      runKey: "ep01-orch",
      title: "Bayangan Neon",
      storySummary: "Ringkasan",
      targetDurationSeconds: 24,
      exportResolution: "1080p",
      aspectRatio: "16:9",
      dialogueLanguage: "id",
      audioMode: "minimax_h3_native",
      scenes: makeSampleScenes(),
    });
    expect(dupCreate.created).toBe(false);
    expect(dupCreate.run.id).toBe(firstCreate.run.id);

    // Clip 1 succeeds on PRIMARY (USD), Clip 2 fails 502 (no fallback!), Clip 3 hits TIMEOUT (needs_reconciliation)
    failClip2Once = true;
    timeoutClip3 = true;
    const d1 = await orch.dispatchClips(OWNER_UUID, firstCreate.run.id, {
      characterRegistry: makeCharacterRegistry(),
    });
    expect(d1.outcomes.map((o) => o.action)).toEqual([
      "submitted",
      "failed",
      "needs_reconciliation",
    ]);
    expect(d1.run.status).toBe("needs_reconciliation");
    expect(primaryCreateCalls).toBe(3);

    // Poll & archive Clip 1 on KiosAPI.com (USD)
    const clip1 = firstCreate.clips[0]!;
    const p1 = await orch.pollAndArchiveClip(OWNER_UUID, firstCreate.run.id, clip1.id);
    expect(p1.providerUsed).toBe("kiosapi");
    expect(p1.clip.status).toBe("completed");
    expect(p1.archivedAsset?.storageBucket).toBe("clips");
    expect(await storage.exists({ ownerId: OWNER_UUID, bucket: "clips", path: p1.clip.storagePath! })).toBe(true);

    // Simulate server restart (fresh orchestrator instance reading same persistent stores)
    const restartedOrch = makeOrchestrator(true);
    // Partial retry (`onlyFailed: true`): skips completed Clip 1 & reconciling Clip 3, retries ONLY Clip 2!
    const d2 = await restartedOrch.dispatchClips(OWNER_UUID, firstCreate.run.id, {
      characterRegistry: makeCharacterRegistry(),
      onlyFailed: true,
    });
    expect(d2.outcomes[0]?.action).toBe("skipped_completed");
    expect(d2.outcomes[1]?.action).toBe("submitted");
    expect(d2.outcomes[2]?.action).toBe("needs_reconciliation");
    expect(primaryCreateCalls).toBe(4); // ONLY Clip 2 called primary again!

    // Also test zero auto-fallback on 402 insufficient balance + owner-controlled switch to Kiosapi.id archival
    const run2 = await restartedOrch.createPlannedRun(OWNER_UUID, {
      projectId: PROJECT_UUID,
      runKey: "ep02-fallback",
      title: "Episode 2",
      storySummary: "Ringkasan",
      targetDurationSeconds: 24,
      exportResolution: "1080p",
      aspectRatio: "16:9",
      dialogueLanguage: "id",
      audioMode: "minimax_h3_native",
      scenes: makeSampleScenes(),
    });
    primaryCreateCalls = 0;
    secondaryCreateCalls = 0;
    timeoutClip3 = false;
    triggerBalanceExhaustionOnClip2 = true;

    const fbDispatch = await restartedOrch.dispatchClips(OWNER_UUID, run2.run.id, {
      characterRegistry: makeCharacterRegistry(),
    });
    // Clip 1 succeeds on owner-selected KiosAPI.com; Clip 2 hits 402 and MUST fail cleanly with zero auto-fallback!
    expect(fbDispatch.outcomes[0]?.provider).toBe("kiosapi");
    expect(fbDispatch.outcomes[1]?.action).toBe("failed");
    expect(fbDispatch.outcomes[1]?.fallbackTriggered).toBe(false);
    expect(secondaryCreateCalls).toBe(0);

    // Owner explicitly switches provider to Kiosapi.id ($0), then retries failed Clip 2 (boundProvider is still null!)
    await videoStore.saveProviderState(OWNER_UUID, {
      activeProvider: "kiosapi_id",
      status: "fallback_active",
      fallbackReason: "Owner manually switched to Kiosapi.id after balance check",
      activatedAt: new Date().toISOString(),
    });
    const ownerSwitchedDispatch = await restartedOrch.dispatchClips(OWNER_UUID, run2.run.id, {
      characterRegistry: makeCharacterRegistry(),
      onlyFailed: true,
    });
    expect(ownerSwitchedDispatch.outcomes[1]?.provider).toBe("kiosapi_id");
    expect(ownerSwitchedDispatch.outcomes[1]?.fallbackTriggered).toBe(false);
    expect(ownerSwitchedDispatch.outcomes[2]?.action).toBe("deduplicated_in_flight");

    // Poll & immediately archive all 3 clips (Clips 1 & 3 from KiosAPI USD, Clip 2 from owner-selected Kiosapi.id IDR)
    for (const c of run2.clips) {
      await restartedOrch.pollAndArchiveClip(OWNER_UUID, run2.run.id, c.id);
    }
    const finalClips = await prodStore.listClipsForRun(OWNER_UUID, run2.run.id);
    expect(finalClips[0]?.archivedFromSecondary).toBe(false);
    expect(finalClips[0]?.actualCostUsd).toBeGreaterThan(0);
    expect(finalClips[0]?.actualCostIdr).toBeNull();
    expect(finalClips[1]?.archivedFromSecondary).toBe(true);
    expect(finalClips[1]?.actualCostIdr).toBe(28000);
    expect(finalClips[1]?.actualCostUsd).toBeNull();

    // Prepare opt-in .ass subtitle & enqueue assembly job for worker
    const prep = await restartedOrch.prepareSubtitlesAndEnqueueAssembly(OWNER_UUID, run2.run.id, {
      includeSubtitles: true,
    });
    expect(prep.subtitleCueCount).toBe(3);
    expect(
      await storage.exists({ ownerId: OWNER_UUID, bucket: "subtitles", path: prep.subtitleStoragePath! })
    ).toBe(true);

    // 13. Run modular worker with MockFixtureAssembler, verify lease lock, export upload, & temp cleanup
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-p4-test-"));
    try {
      const deterministicPreflight = async () => ({
        ok: true,
        isLongForm1080p: false,
        freeMemBytes: 4 * 1024 * 1024 * 1024,
        totalMemBytes: 8 * 1024 * 1024 * 1024,
        freeDiskBytes: 20 * 1024 * 1024 * 1024,
        thresholds: {
          minFreeRamBytes: 512 * 1024 * 1024,
          warnFreeRamBytes: 1024 * 1024 * 1024,
          minFreeDiskBytes: 1024 * 1024 * 1024,
          warnFreeDiskBytes: 2 * 1024 * 1024 * 1024,
        },
        warnings: [],
        blockers: [],
      });

      const worker = new ProductionWorkerRunner({
        workerId: "test-worker-1",
        queue: prodStore,
        storage,
        assembler: new MockFixtureAssembler(),
        tempRootDir: tempRoot,
        maxConcurrentJobs: 1,
        resourcePreflightFn: deterministicPreflight,
      });

      const tick = await worker.processNextJob();
      expect(tick.processed).toBe(true);
      expect(tick.outcome).toBe("completed");
      expect(tick.assemblyResult?.engine).toBe("mock_fixture");
      expect(tick.assemblyResult?.realFfmpegExecuted).toBe(false); // Honest!
      expect(tick.assemblyResult?.fps).toBe(24);
      expect(tick.assemblyResult?.brandingApplied).toBe(true);
      expect(tick.exportStoragePath).toContain(`${OWNER_UUID}/runs/`);
      expect(
        await storage.exists({ ownerId: OWNER_UUID, bucket: "exports", path: tick.exportStoragePath! })
      ).toBe(true);

      // Temp directory cleaned completely after job finishes
      const leftover = await fsp.readdir(tempRoot);
      expect(leftover).toHaveLength(0);

      // Second worker finds NO double-claimable job
      const worker2 = new ProductionWorkerRunner({
        workerId: "test-worker-2",
        queue: prodStore,
        storage,
        assembler: new MockFixtureAssembler(),
        tempRootDir: tempRoot,
        resourcePreflightFn: deterministicPreflight,
      });
      const tick2 = await worker2.processNextJob();
      expect(tick2.processed).toBe(false);
    } finally {
      await fsp.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("13b & 14. builds shell-free FFmpeg branding args (24 FPS, -14 LUFS, watermark + 2–5s end text, no end card) and blocks path traversal", () => {
    const built = buildFfmpegAssemblyArgs({
      concatListPath: "C:/tmp/job/concat-list.txt",
      outputPath: "C:/tmp/job/episode-1080p.mp4",
      subtitlePath: "C:/tmp/job/subtitles.ass",
      exportResolution: "1080p",
      aspectRatio: "16:9",
      fps: 24,
      totalDurationSeconds: 24,
      targetLufs: -14,
      branding: { endingWindowSeconds: 4 },
    });

    expect(built.width).toBe(1920);
    expect(built.height).toBe(1080);
    expect(built.branding.separateEndCard).toBe(false);
    const vf = built.args[built.args.indexOf("-vf") + 1] ?? "";
    const af = built.args[built.args.indexOf("-af") + 1] ?? "";
    expect(vf).toContain("force_original_aspect_ratio=decrease");
    expect(vf).toContain("pad=1920:1080");
    expect(vf).toContain("fps=24");
    expect(vf).toContain("ass='");
    expect(vf).toContain("drawtext=text='ShaaProduction'");
    expect(vf).toContain("between(t,20,24)");
    expect(af).toContain("loudnorm=I=-14");

    // Path traversal blocked both locally and in Storage paths
    expect(() => ensurePathInsideDir("C:/tmp/job-1", "../secret.env")).toThrow(/traversal/i);
    expect(() => assertSafeStoragePath(OWNER_UUID, `${OWNER_UUID}/../other/file.mp4`)).toThrow(
      /traversal/i
    );
    expect(() => assertSafeStoragePath(OWNER_UUID, `${INTRUDER_UUID}/runs/x.mp4`)).toThrow(
      /Cross-owner/i
    );
    expect(clampSignedUrlTtl(10)).toBe(60);
    expect(clampSignedUrlTtl(99999)).toBe(900);
  });

  it("never records actual USD/IDR cost on mock runs (`isMockRun: true`)", async () => {
    const orch = makeOrchestrator(true);
    await orch.recordStage5Approval(OWNER_UUID, {
      projectId: PROJECT_UUID,
      creativeApproved: true,
      characterDesignApproved: true,
      voiceAssignmentApproved: true,
      productionPlanApproved: true,
      costEstimateApproved: true,
      estimatedCostUsd: 0,
      estimatedCostIdr: 0,
      feedbackNotes: "Mock dry run",
    });

    const { run, clips } = await orch.createPlannedRun(OWNER_UUID, {
      projectId: PROJECT_UUID,
      runKey: "mock-zero-bill",
      title: "Mock Episode",
      storySummary: "Mock",
      targetDurationSeconds: 24,
      exportResolution: "720p",
      aspectRatio: "9:16",
      dialogueLanguage: "id",
      audioMode: "minimax_h3_native",
      scenes: makeSampleScenes(),
      isMockRun: true,
    });
    await orch.dispatchClips(OWNER_UUID, run.id, { characterRegistry: makeCharacterRegistry() });
    const polled = await orch.pollAndArchiveClip(OWNER_UUID, run.id, clips[0]!.id);
    expect(polled.clip.actualCostUsd).toBeNull();
    expect(polled.clip.actualCostIdr).toBeNull();
    expect(polled.run.actualCostUsd).toBe(0);
    expect(polled.run.actualCostIdr).toBe(0);
  });

  it("builds default 6-track persistent timeline with video, voice, subtitle, music, sfx, and ambient tracks", () => {
    const plan = planEpisodeClips({
      runKey: "tl-test",
      targetDurationSeconds: 24,
      exportResolution: "1080p",
      scenes: makeSampleScenes(),
    });
    const tl = buildDefaultProductionTimeline({
      ownerId: OWNER_UUID,
      productionRunId: "run-tl-1",
      projectId: PROJECT_UUID,
      clips: plan.clips,
      subtitleStoragePath: `${OWNER_UUID}/runs/run-tl-1/subtitles-id.ass`,
    });
    expect(tl.tracks.map((t) => t.kind)).toEqual([
      "video",
      "voice",
      "subtitle",
      "music",
      "sfx",
      "ambient",
    ]);
    expect(tl.totalDurationMs).toBe(24_000);
    expect(tl.tracks[0]?.items).toHaveLength(3);
    expect(tl.tracks[1]?.items).toHaveLength(3);
  });
});

describe("Phase 4 — Owner-Only API Routes, Authorization & Private Signed Playback/Download (2 & 16)", () => {
  beforeEach(() => {
    routeMockState.sessionUserId = OWNER_UUID;
  });

  it("blocks unauthenticated (401) and non-owner second user (403) across all Phase 4 endpoints", async () => {
    routeMockState.sessionUserId = null;
    expect((await getSnapshot()).status).toBe(401);
    expect(
      (
        await postApprove(
          new NextRequest("http://localhost/api/production/approve", {
            method: "POST",
            body: JSON.stringify({}),
          })
        )
      ).status
    ).toBe(401);
    expect(
      (
        await postStart(
          new NextRequest("http://localhost/api/production/start", {
            method: "POST",
            body: JSON.stringify({}),
          })
        )
      ).status
    ).toBe(401);
    expect(
      (
        await postTimeline(
          new NextRequest("http://localhost/api/production/timeline", {
            method: "POST",
            body: JSON.stringify({}),
          })
        )
      ).status
    ).toBe(401);
    expect(
      (
        await getAssetSignedUrl(
          new NextRequest(`http://localhost/api/production/assets/${ASSET_UUID}/url`),
          { params: Promise.resolve({ id: ASSET_UUID }) }
        )
      ).status
    ).toBe(401);

    // Non-owner authenticated second user -> 403
    routeMockState.sessionUserId = INTRUDER_UUID;
    expect((await getSnapshot()).status).toBe(403);
    expect(
      (
        await getAssetSignedUrl(
          new NextRequest(`http://localhost/api/production/assets/${ASSET_UUID}/url`),
          { params: Promise.resolve({ id: ASSET_UUID }) }
        )
      ).status
    ).toBe(403);
  });

  it("rejects client user_id tampering (400), blocks live paid dispatch (409), and issues private signed playback/download URLs (200)", async () => {
    const tamper = await postApprove(
      new NextRequest("http://localhost/api/production/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          user_id: INTRUDER_UUID,
          projectId: PROJECT_UUID,
          creativeApproved: true,
          characterDesignApproved: true,
          voiceAssignmentApproved: true,
          productionPlanApproved: true,
          costEstimateApproved: true,
          estimatedCostUsd: 1,
          estimatedCostIdr: 0,
        }),
      })
    );
    expect(tamper.status).toBe(400);

    // Server-side hard paid guard rejects `dispatch_live` with HTTP 409
    const paidBlock = await postStart(
      new NextRequest("http://localhost/api/production/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: PROJECT_UUID,
          mode: "dispatch_live",
          audioMode: "minimax_h3_native",
        }),
      })
    );
    expect(paidBlock.status).toBe(409);
    const paidBody = (await paidBlock.json()) as {
      code: string;
      paidVideoGenerationEnabled: boolean;
    };
    expect(paidBody.code).toBe("PAID_GENERATION_DISABLED");
    expect(paidBody.paidVideoGenerationEnabled).toBe(false);

    // Valid owner request receives short-lived private signed URL for playback & download
    const playRes = await getAssetSignedUrl(
      new NextRequest(`http://localhost/api/production/assets/${ASSET_UUID}/url?ttl=300`),
      { params: Promise.resolve({ id: ASSET_UUID }) }
    );
    expect(playRes.status).toBe(200);
    const playJson = (await playRes.json()) as {
      signedUrl: string;
      expiresInSeconds: number;
      metadata: { brandingApplied: boolean; fps: number };
    };
    expect(playJson.signedUrl).toContain("exports/");
    expect(playJson.expiresInSeconds).toBe(300);
    expect(playJson.metadata.brandingApplied).toBe(true);
    expect(playJson.metadata.fps).toBe(24);

    const dlRes = await getAssetSignedUrl(
      new NextRequest(`http://localhost/api/production/assets/${ASSET_UUID}/url?download=1`),
      { params: Promise.resolve({ id: ASSET_UUID }) }
    );
    expect(dlRes.status).toBe(200);
    const dlJson = (await dlRes.json()) as { signedUrl: string; download: boolean };
    expect(dlJson.download).toBe(true);
    expect(dlJson.signedUrl).toContain("ShaaProduction-assembled_episode-1080p.mp4");

    // Invalid UUID rejected with 400
    const badId = await getAssetSignedUrl(
      new NextRequest("http://localhost/api/production/assets/not-a-uuid/url"),
      { params: Promise.resolve({ id: "not-a-uuid" }) }
    );
    expect(badId.status).toBe(400);
  });
});
