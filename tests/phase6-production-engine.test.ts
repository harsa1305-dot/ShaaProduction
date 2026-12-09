import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildDurationPacingProfile,
  buildInformationalFactCheckSummary,
  enforceProjectCastDiscipline,
  selectPurposefulCinematographyShot,
} from "@/lib/production/cinematography-pacing";
import { planEpisodeClips } from "@/lib/production/clip-planner";
import {
  ProductionOrchestrator,
  type CreateProductionRunStoreInput,
  type EnqueueProductionJobInput,
  type PersistedProductionJobRecord,
  type ProductionClipPatch,
  type ProductionRunPatch,
  type ProductionStore,
} from "@/lib/production/orchestrator";
import { computeSha256Hex, type ProductionStoragePort } from "@/lib/production/storage-service";
import {
  PAID_VIDEO_GENERATION_ENABLED,
  PAID_VOICE_GENERATION_ENABLED,
  type CharacterReferenceSummary,
  type CreativeSceneInput,
  type PlannedClipSpec,
  type ProductionApprovalGateInput,
  type ProductionApprovalRecord,
  type ProductionClipRecord,
  type ProductionRunRecord,
  type ProductionTimelineRecord,
  type PublishingPackageRecord,
  type VideoAssetRecord,
} from "@/lib/production/types";
import { buildZeroCostDraftStoryTemplate } from "@/lib/creative/creative-service";
import { buildFfmpegAssemblyArgs } from "@/lib/worker/ffmpeg-assembler";
import { ProviderError } from "@/lib/providers/errors";
import { buildDefaultMediaProviderState } from "@/lib/video/types";
import type { VideoProviderRouter } from "@/lib/video/video-router";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";

function makeMemoryStorage(): ProductionStoragePort {
  const map = new Map<string, { bytes: Uint8Array; contentType: string; sha256: string }>();
  return {
    async upload({ bucket, path: p, bytes, contentType }) {
      const sha = computeSha256Hex(bytes);
      map.set(`${bucket}:${p}`, { bytes: new Uint8Array(bytes), contentType, sha256: sha });
      return {
        bucket,
        path: p,
        byteLength: bytes.byteLength,
        contentType,
        sha256Checksum: sha,
      };
    },
    async download({ bucket, path: p }) {
      const hit = map.get(`${bucket}:${p}`);
      if (!hit) throw new Error(`Missing object ${bucket}:${p}`);
      return { bytes: new Uint8Array(hit.bytes), byteLength: hit.bytes.byteLength };
    },
    async createSignedUrl({ bucket, path: p, expiresInSeconds = 900 }) {
      return {
        bucket,
        path: p,
        signedUrl: `https://mock.storage.local/${bucket}/${p}`,
        expiresInSeconds,
        expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString(),
      };
    },
    async exists({ bucket, path: p }) {
      return map.has(`${bucket}:${p}`);
    },
  };
}

class InMemoryProductionStore implements ProductionStore {
  approvals: ProductionApprovalRecord[] = [];
  runs = new Map<string, ProductionRunRecord>();
  clips = new Map<string, ProductionClipRecord[]>();
  jobs = new Map<string, PersistedProductionJobRecord>();
  assets = new Map<string, VideoAssetRecord>();
  timelines = new Map<string, ProductionTimelineRecord>();
  packages = new Map<string, PublishingPackageRecord>();
  private seq = 1;

  async getLatestStage5Approval(ownerId: string, projectId: string) {
    const matches = this.approvals.filter(
      (a) => a.userId === ownerId && a.projectId === projectId
    );
    return matches.length > 0 ? matches[matches.length - 1]! : null;
  }

  async saveStage5Approval(
    ownerId: string,
    input: ProductionApprovalGateInput,
    decidedAtIso: string
  ): Promise<ProductionApprovalRecord> {
    const rec: ProductionApprovalRecord = {
      id: `appr-${this.seq++}`,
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
      maxBudgetUsd: input.maxBudgetUsd ?? null,
      maxBudgetIdr: input.maxBudgetIdr ?? null,
      maxClipAttempts: input.maxClipAttempts ?? null,
      maxConsecutiveFailures: input.maxConsecutiveFailures ?? null,
      stopOnCapExceeded: input.stopOnCapExceeded ?? true,
      stopOnReconciliation: input.stopOnReconciliation ?? false,
      approvedByUserId: ownerId,
      feedbackNotes: input.feedbackNotes ?? "",
      decidedAt: decidedAtIso,
      createdAt: decidedAtIso,
      updatedAt: decidedAtIso,
    };
    this.approvals.push(rec);
    return rec;
  }

  async getRunById(ownerId: string, runId: string) {
    const r = this.runs.get(runId);
    return r && r.userId === ownerId ? { ...r } : null;
  }

  async getRunByIdempotencyKey(ownerId: string, key: string) {
    for (const r of this.runs.values()) {
      if (r.userId === ownerId && r.idempotencyKey === key) return { ...r };
    }
    return null;
  }

  async createRunWithClips(runInput: CreateProductionRunStoreInput, clips: PlannedClipSpec[]) {
    const existing = await this.getRunByIdempotencyKey(runInput.userId, runInput.idempotencyKey);
    if (existing) {
      return {
        run: existing,
        clips: (this.clips.get(existing.id) ?? []).map((c) => ({ ...c })),
        created: false,
      };
    }
    const now = new Date().toISOString();
    const id = `run-${this.seq++}`;
    const run: ProductionRunRecord = {
      id,
      ...runInput,
      parentJobId: null,
      status: "queued",
      stage: "planning",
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
    const clipRows: ProductionClipRecord[] = clips.map((c) => ({
      id: `clip-${this.seq++}`,
      userId: run.userId,
      productionRunId: id,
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
      continuityFromClipId: null,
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
    }));
    this.runs.set(id, run);
    this.clips.set(id, clipRows);
    return { run: { ...run }, clips: clipRows.map((c) => ({ ...c })), created: true };
  }

  async updateRun(ownerId: string, runId: string, patch: ProductionRunPatch) {
    const cur = this.runs.get(runId);
    if (!cur || cur.userId !== ownerId) throw new Error("Run not found");
    const next: ProductionRunRecord = { ...cur, ...patch, updatedAt: new Date().toISOString() };
    this.runs.set(runId, next);
    return { ...next };
  }

  async listClipsForRun(ownerId: string, runId: string) {
    const run = this.runs.get(runId);
    if (!run || run.userId !== ownerId) return [];
    return (this.clips.get(runId) ?? []).map((c) => ({ ...c }));
  }

  async updateClip(ownerId: string, clipId: string, patch: ProductionClipPatch) {
    for (const [runId, list] of this.clips.entries()) {
      const idx = list.findIndex((c) => c.id === clipId && c.userId === ownerId);
      if (idx >= 0) {
        const next: ProductionClipRecord = {
          ...list[idx]!,
          ...patch,
          updatedAt: new Date().toISOString(),
        };
        list[idx] = next;
        this.clips.set(runId, list);
        return { ...next };
      }
    }
    throw new Error("Clip not found");
  }

  async enqueueJob(input: EnqueueProductionJobInput) {
    for (const j of this.jobs.values()) {
      if (j.userId === input.userId && j.idempotencyKey === input.idempotencyKey) {
        return { job: { ...j }, created: false };
      }
    }
    const now = new Date().toISOString();
    const job: PersistedProductionJobRecord = {
      id: `job-${this.seq++}`,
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
    this.jobs.set(job.id, job);
    return { job: { ...job }, created: true };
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
      id: `va-${this.seq++}`,
      createdAt: new Date().toISOString(),
    };
    this.assets.set(rec.id, rec);
    return rec;
  }

  async getVideoAssetById(ownerId: string, assetId: string) {
    const hit = this.assets.get(assetId);
    return hit && hit.userId === ownerId ? hit : null;
  }

  async saveSubtitleMetadata() {
    return { id: `sub-${this.seq++}` };
  }

  async saveTimeline(timeline: {
    userId: string;
    productionRunId: string;
    projectId: string;
    fps: number;
    totalDurationMs: number;
    tracks: ProductionTimelineRecord["tracks"];
    inspectorNotes: string;
  }) {
    const rec: ProductionTimelineRecord = {
      id: `tl-${this.seq++}`,
      ...timeline,
      version: 1,
      updatedAt: new Date().toISOString(),
    };
    this.timelines.set(timeline.productionRunId, rec);
    return rec;
  }

  async getTimelineByRunId(ownerId: string, runId: string) {
    const hit = this.timelines.get(runId);
    return hit && hit.userId === ownerId ? hit : null;
  }

  async savePublishingPackage(_ownerId: string, pkg: PublishingPackageRecord) {
    this.packages.set(pkg.productionRunId, pkg);
    return pkg;
  }
}

function sampleScenes(): CreativeSceneInput[] {
  const defaultAudio = {
    mood: "cinematic_warm",
    bgmCue: "Warm ambient anime lo-fi synth",
    sfxCues: ["notebook_flip", "camera_click"],
    ambientCue: "Night studio breeze",
    targetLufs: -14,
    nativeAudioEnabled: true,
  };
  const defaultSub = {
    enabled: true,
    language: "id" as const,
    position: "bottom_safe" as const,
    speakerStyled: true,
    notes: "",
  };
  return [
    {
      sceneId: "sc-1",
      sceneNumber: 1,
      title: "Pembukaan Studio Malam",
      durationSeconds: 10,
      promptVisual: "Vara opens the notebook calmly while Yuji adjusts the lighting rig.",
      cameraDirection: "Medium push-in with clean anime lighting",
      environmentLock: "Studio SHAA Rooftop, Tokyo-Jakarta hybrid at dusk",
      continuityNotes: "Maintain consistent warm amber key lighting across rooftop shots.",
      characterSlugs: ["vara", "yuji"],
      storyboards: [
        {
          panelOrder: 1,
          shotType: "medium",
          framingNotes: "Rule of thirds with Vara foreground right and Yuji background left; warm amber rim light",
          actionDescription: "Vara reviews episode notes while Yuji dramatically points at the whiteboard",
        },
      ],
      dialogueCues: [
        {
          id: "cue-1",
          speakerSlug: "vara",
          speakerName: "Vara",
          text: "Semua catatan riset sudah siap, Yuji.",
          language: "id",
          startSec: 0.4,
          endSec: 4.0,
        },
        {
          id: "cue-2",
          speakerSlug: "yuji",
          speakerName: "Yuji",
          text: "Mantap! Tapi jangan kaget kalau papan tulisnya jatuh ya!",
          language: "id",
          startSec: 4.5,
          endSec: 9.2,
        },
      ],
      audioDirection: defaultAudio,
      subtitleDirection: defaultSub,
    },
    {
      sceneId: "sc-2",
      sceneNumber: 2,
      title: "Puncak Diskusi",
      durationSeconds: 10,
      promptVisual: "Yuji tries to balance props while Vara steadies the camera.",
      cameraDirection: "Over-the-shoulder dialogue exchange",
      environmentLock: "Studio SHAA Rooftop, Tokyo-Jakarta hybrid at dusk",
      continuityNotes: "Keep tripod position locked on left third.",
      characterSlugs: ["vara", "yuji"],
      dialogueCues: [
        {
          id: "cue-3",
          speakerSlug: "vara",
          speakerName: "Vara",
          text: "Pelan-pelan, kita rekam sekali jadi.",
          language: "id",
          startSec: 0.5,
          endSec: 4.5,
        },
      ],
      audioDirection: defaultAudio,
      subtitleDirection: defaultSub,
    },
    {
      sceneId: "sc-3",
      sceneNumber: 3,
      title: "Penutup Hangat",
      durationSeconds: 10,
      promptVisual: "Both look out over the glowing city skyline.",
      cameraDirection: "Slow pull-out establishing shot",
      environmentLock: "Studio SHAA Rooftop, Tokyo-Jakarta hybrid at dusk",
      continuityNotes: "Hold clean lower-center area for ending ShaaProduction text.",
      characterSlugs: ["vara", "yuji"],
      dialogueCues: [
        {
          id: "cue-4",
          speakerSlug: "yuji",
          speakerName: "Yuji",
          text: "Oke, episode berikutnya bakal lebih seru lagi!",
          language: "id",
          startSec: 1.0,
          endSec: 5.5,
        },
      ],
      audioDirection: defaultAudio,
      subtitleDirection: defaultSub,
    },
  ];
}

const REGISTRY: CharacterReferenceSummary[] = [
  {
    slug: "vara",
    name: "Vara",
    isOfficialMascot: true,
    officialMascotSlug: "vara",
    identityLocked: true,
    visualSummary: "Long flowing dark hair, pink accent, warm elegant anime design",
    accentHex: "#EC4899",
    referenceStoragePath: `${OWNER_ID}/mascots/vara.png`,
    referenceSignedUrl: "https://mock.storage/vara.png",
    voiceApproved: true,
    voiceProfileId: "vp-vara",
    providerVoiceId: "Indonesian_CalmWoman",
    voiceModelId: "minimax/speech-2.8-turbo",
  },
  {
    slug: "yuji",
    name: "Yuji",
    isOfficialMascot: true,
    officialMascotSlug: "yuji",
    identityLocked: true,
    visualSummary: "Energetic spiky hair, playful amber streetwear accent",
    accentHex: "#F59E0B",
    referenceStoragePath: `${OWNER_ID}/mascots/yuji.png`,
    referenceSignedUrl: "https://mock.storage/yuji.png",
    voiceApproved: true,
    voiceProfileId: "vp-yuji",
    providerVoiceId: "Indonesian_FriendlyYouth",
    voiceModelId: "minimax/speech-2.8-turbo",
  },
];

describe("Phase 6 — Full Anime Production Engine (100% Mock, $0.00 / Rp 0)", () => {
  it("keeps server paid video & voice execution gates strictly false by default", () => {
    expect(PAID_VIDEO_GENERATION_ENABLED).toBe(false);
    expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);
  });

  it("adapts duration pacing for TikTok 9:16 vs YouTube 5m entertainment & 10m informational + 30s teaser", () => {
    const tiktokMicro = buildDurationPacingProfile({
      contentType: "entertainment",
      platform: "tiktok",
      aspectRatio: "9:16",
      targetDurationSeconds: 36,
    });
    expect(tiktokMicro.actStructure).toBe("micro_hook");
    expect(tiktokMicro.requires30sTikTokTeaser).toBe(false);
    expect(tiktokMicro.maxTikTokEpisodesPerSeries).toBe(5);

    const ytEnt = buildDurationPacingProfile({
      contentType: "entertainment",
      platform: "youtube",
      aspectRatio: "16:9",
      targetDurationSeconds: 300,
    });
    expect(ytEnt.actStructure).toBe("three_act_5m");
    expect(ytEnt.requires30sTikTokTeaser).toBe(true);
    expect(ytEnt.teaserDurationCapSeconds).toBe(30);

    const ytInfo = buildDurationPacingProfile({
      contentType: "informational",
      platform: "youtube",
      aspectRatio: "16:9",
      targetDurationSeconds: 600,
    });
    expect(ytInfo.actStructure).toBe("deep_dive_10m");
    expect(ytInfo.requires30sTikTokTeaser).toBe(true);
  });

  it("builds honest informational fact-check summary without fabricating sources", () => {
    const emptyInfo = buildInformationalFactCheckSummary({
      contentType: "informational",
      sources: [],
    });
    expect(emptyInfo.hasVerifiedSources).toBe(false);
    expect(emptyInfo.warnings.length).toBeGreaterThan(0);

    const groundedInfo = buildInformationalFactCheckSummary({
      contentType: "informational",
      sources: [
        {
          title: "NASA Exoplanet Archive",
          sourceUrl: "https://exoplanetarchive.ipac.caltech.edu/",
          verified: true,
          keyFacts: ["More than 5,000 exoplanets confirmed."],
        },
        {
          title: "Invalid Non-URL",
          sourceUrl: "not-a-url",
          keyFacts: ["Should be ignored"],
        },
      ],
    });
    expect(groundedInfo.hasVerifiedSources).toBe(true);
    expect(groundedInfo.verifiedSourceCount).toBe(1);
    expect(groundedInfo.verifiedFactsCount).toBe(1);
    expect(groundedInfo.distinguishesFactsFromNarration).toBe(true);
    expect(groundedInfo.warnings).toHaveLength(0);
  });

  it("enforces strict cast discipline: never injects unselected Neoz when owner picks Vara + Yuji", () => {
    const nowIso = new Date().toISOString();
    const draft = buildZeroCostDraftStoryTemplate({
      project: {
        id: PROJECT_ID,
        seriesId: null,
        seriesTitle: null,
        episodeId: null,
        episodeNumber: 1,
        episodeTitle: "Episode 1",
        title: "Eksperimen Sains Malam",
        ideaPrompt: "Mengapa langit malam tampak gelap meski bintang sangat banyak.",
        contentType: "informational",
        genres: ["sci-fi"],
        platform: "youtube",
        presenterSlug: "vara",
        mainCastSlugs: ["vara", "yuji"],
        dialogueLanguage: "id",
        aspectRatio: "16:9",
        generationResolution: "768P",
        targetResolution: "1080p",
        targetDurationSeconds: 120,
        endingType: "complete",
        stage: "creative_review",
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    });

    // Simulate a rogue LLM injecting unselected mascot "neoz"
    const rogueStory = {
      ...draft,
      scenes: draft.scenes.map((sc, idx) =>
        idx === 0
          ? {
              ...sc,
              characterSlugs: ["neoz", "vara"],
              dialogueLines: [
                {
                  id: "rogue-1",
                  speakerSlug: "neoz",
                  speakerName: "Neoz",
                  text: "Hmph, harusnya tidak muncul di sini.",
                  emotion: "cold",
                  startSec: 0,
                  endSec: 2,
                  faceSafeZone: "bottom_safe" as const,
                },
                ...sc.dialogueLines,
              ],
            }
          : sc
      ),
    };

    const enforced = enforceProjectCastDiscipline(rogueStory, {
      presenterSlug: "vara",
      mainCastSlugs: ["vara", "yuji"],
    });

    expect(enforced.correctedDisallowedSlugs).toContain("neoz");
    for (const sc of enforced.story.scenes) {
      expect(sc.characterSlugs).not.toContain("neoz");
      for (const d of sc.dialogueLines) {
        expect(d.speakerSlug).not.toBe("neoz");
      }
    }
    // Presenter Vara remains intact
    const firstScenePresenter = enforced.story.scenes[0]?.characterAssignments?.find(
      (a) => a.characterSlug === "vara"
    );
    expect(firstScenePresenter?.role).toBe("presenter");
  });

  it("wires storyboard cinematography panels and purposeful shot directives into clip prompts", () => {
    const shot = selectPurposefulCinematographyShot({
      beatRole: "tension",
      characterCount: 2,
      aspectRatio: "9:16",
    });
    expect(shot.shotType).toBe("over_the_shoulder");
    expect(shot.framingRule).toContain("9:16");
    expect(shot.cleanVisualDirective).toContain("no popup overlays");

    const plan = planEpisodeClips({
      runKey: "phase6-cine-1",
      scenes: sampleScenes(),
      targetDurationSeconds: 30,
      exportResolution: "1080p",
      generationResolution: "768P",
      aspectRatio: "16:9",
      preferredClipSeconds: 10,
    });

    expect(plan.clips.length).toBeGreaterThanOrEqual(3);
    expect(plan.clips[0]!.promptVisual).toContain("Storyboard (medium)");
    expect(plan.clips[0]!.promptVisual).toContain("Vara reviews episode notes");
    expect(plan.clips[0]!.promptVisual).toContain("Rule of thirds");
    expect(plan.clips[0]!.cameraDirection).toContain("[medium]");
    // Clip without explicit storyboard panel still receives purposeful cinematography guidance
    expect(plan.clips[1]!.promptVisual).toContain("Cinematography (");
    expect(plan.clips[1]!.promptVisual).toContain("cinematic TV anime composition");
  });

  it("builds FFmpeg assembly args for both standard pad and 16:9->9:16 crop_fill teaser with exact ShaaProduction branding", () => {
    const teaserArgs = buildFfmpegAssemblyArgs({
      concatListPath: "/tmp/concat.txt",
      outputPath: "/tmp/teaser-30s.mp4",
      subtitlePath: "/tmp/teaser.ass",
      exportResolution: "1080p",
      aspectRatio: "9:16",
      framingMode: "crop_fill",
      fps: 24,
      totalDurationSeconds: 30,
      branding: {
        cornerWatermarkText: "ShaaProduction",
        endingCenterText: "ShaaProduction",
        endingWindowSeconds: 3,
        separateEndCard: false,
      },
    });

    const vfIdx = teaserArgs.args.indexOf("-vf");
    expect(vfIdx).toBeGreaterThan(-1);
    const vf = teaserArgs.args[vfIdx + 1]!;
    expect(vf).toContain("force_original_aspect_ratio=increase");
    expect(vf).toContain("crop=1080:1920");
    expect(vf).toContain("drawtext=text='ShaaProduction'");
    expect(vf).toContain("between(t,27,30)");
    expect(teaserArgs.width).toBe(1080);
    expect(teaserArgs.height).toBe(1920);
    expect(teaserArgs.branding.separateEndCard).toBe(false);

    // Verify scripts/ffmpeg-worker.mjs accepts canonical clipPaths + subtitlePath + framingMode
    const workerSrc = fs.readFileSync(
      path.join(process.cwd(), "scripts", "ffmpeg-worker.mjs"),
      "utf8"
    );
    expect(workerSrc).toContain("payload.clipPaths");
    expect(workerSrc).toContain("payload.subtitlePath");
    expect(workerSrc).toContain('framingMode === "crop_fill"');
  });

  it("enforces bounded retries, attempt-scoped retry idempotency, completed-clip reuse, spending caps, and 30s teaser enqueue", async () => {
    const store = new InMemoryProductionStore();
    const storage = makeMemoryStorage();

    const submittedKeys: string[] = [];
    let failClip2Once = true;
    const makeMockJob = (
      id: string,
      idempotencyKey: string,
      status: "in_progress" | "completed"
    ) => ({
      id,
      userId: OWNER_ID,
      projectId: PROJECT_ID,
      productionJobId: null,
      sceneId: null,
      idempotencyKey,
      provider: "kiosapi" as const,
      modelId: "minimax/hailuo-2.3",
      providerTaskId: `task-${id}`,
      status,
      currency: "USD" as const,
      estimatedCost: 0.96,
      actualCost: status === "completed" ? 0.96 : null,
      outputUrl: null,
      storageBucket: null,
      storagePath: null,
      errorCode: null,
      errorMessage: null,
      billingRecorded: status === "completed",
      attemptCount: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      completedAt: status === "completed" ? new Date().toISOString() : null,
    });

    const mockRouter: Pick<
      VideoProviderRouter,
      "getProviderState" | "submitVideoJob" | "pollVideoJob" | "downloadVideoJob"
    > = {
      async getProviderState(userId) {
        return buildDefaultMediaProviderState(userId);
      },
      async submitVideoJob(_userId, input) {
        submittedKeys.push(input.idempotencyKey);
        if (submittedKeys.length === 2 && failClip2Once) {
          failClip2Once = false;
          throw new ProviderError({
            provider: "kiosapi",
            code: "UPSTREAM_UNAVAILABLE",
            retryable: true,
            message: "Simulated transient clip #2 failure",
          });
        }
        return {
          job: makeMockJob(`vpj-${submittedKeys.length}`, input.idempotencyKey, "in_progress"),
          providerState: buildDefaultMediaProviderState(OWNER_ID),
          deduplicated: false,
          fallbackTriggered: false,
          reconciliationRequired: false,
          providerUsed: "kiosapi",
          fallbackReason: null,
        };
      },
      async pollVideoJob(_userId, jobId) {
        return {
          job: makeMockJob(jobId, `poll-${jobId}`, "completed"),
          providerUsed: "kiosapi",
          upstreamStatus: "completed",
          billingRecordedNow: false,
          skippedUpstreamPoll: false,
        };
      },
      async downloadVideoJob(_userId, jobId) {
        return {
          job: makeMockJob(jobId, `dl-${jobId}`, "completed"),
          bytes: new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]),
          contentType: "video/mp4",
          contentLength: 8,
          durationMs: 12,
          providerUsed: "kiosapi",
        };
      },
    };

    // 1. Default orchestrator (allowPaidVideoGeneration=false) MUST reject paid dispatch even with Stage 5 approval
    const safeOrchestrator = new ProductionOrchestrator({
      store,
      videoRouter: mockRouter,
      storage,
    });

    await safeOrchestrator.recordStage5Approval(OWNER_ID, {
      projectId: PROJECT_ID,
      creativeApproved: true,
      characterDesignApproved: true,
      voiceAssignmentApproved: true,
      productionPlanApproved: true,
      costEstimateApproved: true,
      estimatedCostUsd: 2.88,
      estimatedCostIdr: 75000,
      maxBudgetUsd: 5.0,
      maxClipAttempts: 2,
      maxConsecutiveFailures: 2,
      stopOnCapExceeded: true,
      stopOnReconciliation: false,
      feedbackNotes: "Mock cap approval",
    });

    const planned = await safeOrchestrator.createPlannedRun(OWNER_ID, {
      projectId: PROJECT_ID,
      runKey: "phase6-orch-test",
      title: "Episode 1 — Studio Malam",
      storySummary: "Vara dan Yuji menyiapkan episode anime malam.",
      targetDurationSeconds: 30,
      exportResolution: "1080p",
      generationResolution: "768P",
      aspectRatio: "16:9",
      dialogueLanguage: "id",
      audioMode: "minimax_h3_native",
      preferredClipSeconds: 10,
      scenes: sampleScenes(),
      isMockRun: true,
    });

    await expect(
      safeOrchestrator.dispatchClips(OWNER_ID, planned.run.id, {
        characterRegistry: REGISTRY,
      })
    ).rejects.toMatchObject({ code: "UNSUPPORTED_CAPABILITY" });

    // 2. Mock-enabled orchestrator tests spending cap halt on first pass ($1.50 cap allows clip #1 @ $0.96, halts before clip #2!)
    const mockOrchestrator = new ProductionOrchestrator({
      store,
      videoRouter: mockRouter,
      storage,
      allowPaidVideoGeneration: true,
      allowPaidVoiceGeneration: false,
    });

    const cappedRes = await mockOrchestrator.dispatchClips(OWNER_ID, planned.run.id, {
      characterRegistry: REGISTRY,
      maxBudgetUsd: 1.5,
      stopOnCapExceeded: true,
    });
    expect(cappedRes.outcomes[0]?.action).toBe("submitted");
    expect(cappedRes.outcomes[1]?.action).toBe("halted_budget_cap");
    expect(cappedRes.outcomes[2]?.action).toBe("halted_budget_cap");
    expect(cappedRes.run.diagnostics.haltAction).toBe("halted_budget_cap");

    // Archive clip #1 so it is completed
    const clipsAfter1 = await store.listClipsForRun(OWNER_ID, planned.run.id);
    await mockOrchestrator.pollAndArchiveClip(OWNER_ID, planned.run.id, clipsAfter1[0]!.id);

    // 3. Resume with full $5.00 cap: clip #1 MUST be skipped_completed, clip #2 fails once, clip #3 submits
    const pass2 = await mockOrchestrator.dispatchClips(OWNER_ID, planned.run.id, {
      characterRegistry: REGISTRY,
      maxBudgetUsd: 5.0,
    });
    expect(pass2.outcomes[0]?.action).toBe("skipped_completed");
    expect(pass2.outcomes[1]?.action).toBe("failed");
    expect(pass2.outcomes[2]?.action).toBe("submitted");

    // 4. Partial retry (onlyFailed: true) retries clip #2 with attempt-scoped retry key and NEVER regenerates clip #1!
    const retryRes = await mockOrchestrator.dispatchClips(OWNER_ID, planned.run.id, {
      characterRegistry: REGISTRY,
      onlyFailed: true,
      maxBudgetUsd: 5.0,
    });
    expect(retryRes.outcomes[0]?.action).toBe("skipped_completed");
    expect(retryRes.outcomes[1]?.action).toBe("submitted");
    expect(submittedKeys.some((k) => k.includes(":retry-2"))).toBe(true);

    // Poll & archive clips #2 and #3
    const clipsAfterRetry = await store.listClipsForRun(OWNER_ID, planned.run.id);
    await mockOrchestrator.pollAndArchiveClip(OWNER_ID, planned.run.id, clipsAfterRetry[1]!.id);
    await mockOrchestrator.pollAndArchiveClip(OWNER_ID, planned.run.id, clipsAfterRetry[2]!.id);

    // 5. Enqueue 30-second 9:16 TikTok promotional teaser from completed clips (zero extra video provider calls!)
    const submitCountBeforeTeaser = submittedKeys.length;
    const teaser = await mockOrchestrator.enqueueTikTokTeaserAssembly(
      OWNER_ID,
      planned.run.id,
      { genres: ["anime", "comedy"] }
    );
    expect(submittedKeys.length).toBe(submitCountBeforeTeaser);
    expect(teaser.selectedDurationSeconds).toBeLessThanOrEqual(30);
    expect(teaser.teaserJob.jobType).toBe("teaser_assembly");
    expect(teaser.teaserJob.requestPayload.aspectRatio).toBe("9:16");
    expect(teaser.teaserJob.requestPayload.framingMode).toBe("crop_fill");
    expect(teaser.teaserJob.requestPayload.branding).toMatchObject({
      cornerWatermarkText: "ShaaProduction",
      endingCenterText: "ShaaProduction",
      separateEndCard: false,
    });
    expect(teaser.teaserSubtitlePath).toContain("teaser-30s-id.ass");
  });

  it("enforces maxClipAttempts bounded retry ceiling", async () => {
    const store = new InMemoryProductionStore();
    const storage = makeMemoryStorage();
    const alwaysFail = vi.fn().mockRejectedValue(
      new ProviderError({
        provider: "kiosapi",
        code: "UPSTREAM_UNAVAILABLE",
        retryable: true,
        message: "Persistent error",
      })
    );
    const orch = new ProductionOrchestrator({
      store,
      storage,
      allowPaidVideoGeneration: true,
      videoRouter: {
        getProviderState: async (u) => buildDefaultMediaProviderState(u),
        submitVideoJob: alwaysFail,
        pollVideoJob: vi.fn(),
        downloadVideoJob: vi.fn(),
      },
    });
    await orch.recordStage5Approval(OWNER_ID, {
      projectId: PROJECT_ID,
      creativeApproved: true,
      characterDesignApproved: true,
      voiceAssignmentApproved: true,
      productionPlanApproved: true,
      costEstimateApproved: true,
      estimatedCostUsd: 0.96,
      estimatedCostIdr: 25000,
      maxClipAttempts: 1,
      maxConsecutiveFailures: 2,
      feedbackNotes: "",
    });
    const planned = await orch.createPlannedRun(OWNER_ID, {
      projectId: PROJECT_ID,
      runKey: "bounded-retry-run",
      title: "Bounded Retry",
      storySummary: "Test bounded retry",
      targetDurationSeconds: 10,
      exportResolution: "1080p",
      generationResolution: "768P",
      aspectRatio: "9:16",
      dialogueLanguage: "id",
      audioMode: "minimax_h3_native",
      preferredClipSeconds: 10,
      scenes: [sampleScenes()[0]!],
      isMockRun: true,
    });

    const first = await orch.dispatchClips(OWNER_ID, planned.run.id, {
      characterRegistry: REGISTRY,
    });
    expect(first.outcomes[0]?.action).toBe("failed");

    const second = await orch.dispatchClips(OWNER_ID, planned.run.id, {
      characterRegistry: REGISTRY,
      onlyFailed: true,
    });
    expect(second.outcomes[0]?.action).toBe("max_attempts_reached");
    expect(alwaysFail).toHaveBeenCalledTimes(1);
  });
});
