import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  ProductionOrchestrator,
  type CreateProductionRunStoreInput,
  type EnqueueProductionJobInput,
  type PersistedProductionJobRecord,
  type ProductionClipPatch,
  type ProductionRunPatch,
  type ProductionStore,
} from "@/lib/production/orchestrator";
import type { ProductionStoragePort } from "@/lib/production/storage-service";
import type {
  CreativeSceneInput,
  PlannedClipSpec,
  ProductionApprovalGateInput,
  ProductionApprovalRecord,
  ProductionClipRecord,
  ProductionRunRecord,
  ProductionTimelineRecord,
  PublishingPackageRecord,
  VideoAssetRecord,
} from "@/lib/production/types";
import { ProviderError } from "@/lib/providers/errors";
import {
  buildClientSafeDefaultSelection,
  toImmutableProjectProviderSnapshot,
} from "@/lib/providers/owner-selection-types";
import { buildFinalVideoLibraryItems } from "@/lib/studio/final-video-library";
import {
  estimateManualVideoProductionCost,
  getVideoModelDescriptor,
  MANUAL_VIDEO_PROVIDER_CATALOG,
  validateManualVideoSelectionShape,
  type VideoModelDescriptor,
} from "@/lib/video/manual-selection";
import {
  mapUnifiedInputToKiosApiIdRequest,
  mapUnifiedInputToKiosApiRequest,
} from "@/lib/video/provider-capabilities";
import {
  assertValidConfiguredVideoSelection,
  getConfiguredVideoProviderOptionsSync,
  getRegisteredVideoProviderEntries,
  isVideoProviderConfigured,
} from "@/lib/video/provider-registry";
import type {
  MediaProviderStateRecord,
  UnifiedVideoJobInput,
  VideoJobRecord,
} from "@/lib/video/types";
import {
  VideoProviderRouter,
  type PrimaryVideoAdapter,
  type ReserveVideoJobInput,
  type SecondaryVideoAdapter,
  type UpdateVideoJobPatch,
  type UpsertProviderStatePatch,
  type VideoRouterStore,
} from "@/lib/video/video-router";

function createInMemoryVideoRouterStore(
  initialActive: "kiosapi" | "kiosapi_id" = "kiosapi"
): VideoRouterStore & { jobs: Map<string, VideoJobRecord> } {
  let state: MediaProviderStateRecord = {
    id: "state-1",
    userId: "owner-1",
    domain: "video",
    primaryProvider: "kiosapi",
    fallbackProvider: "kiosapi_id",
    activeProvider: initialActive,
    status: initialActive === "kiosapi" ? "primary_active" : "fallback_active",
    fallbackReason: null,
    activatedAt: null,
    lastVerifiedAt: null,
    manualReactivatedAt: null,
    createdAt: "2026-12-18T00:00:00.000Z",
    updatedAt: "2026-12-18T00:00:00.000Z",
  };
  const jobs = new Map<string, VideoJobRecord>();
  let seq = 1;

  return {
    jobs,
    async getOrInitProviderState() {
      return { ...state };
    },
    async saveProviderState(_userId: string, patch: UpsertProviderStatePatch) {
      state = {
        ...state,
        activeProvider: patch.activeProvider,
        status: patch.status,
        fallbackReason: patch.fallbackReason,
        activatedAt: patch.activatedAt,
        lastVerifiedAt: patch.lastVerifiedAt ?? state.lastVerifiedAt,
        manualReactivatedAt: patch.manualReactivatedAt ?? state.manualReactivatedAt,
        updatedAt: "2026-12-18T00:01:00.000Z",
      };
      return { ...state };
    },
    async getJobById(_userId, jobId) {
      const hit = jobs.get(jobId);
      return hit ? { ...hit } : null;
    },
    async getJobByIdempotencyKey(_userId, key) {
      for (const j of jobs.values()) {
        if (j.idempotencyKey === key) return { ...j };
      }
      return null;
    },
    async reserveJob(input: ReserveVideoJobInput) {
      for (const j of jobs.values()) {
        if (j.idempotencyKey === input.idempotencyKey) {
          return { job: { ...j }, created: false };
        }
      }
      const id = `vjob-${seq++}`;
      const record: VideoJobRecord = {
        id,
        userId: input.userId,
        projectId: input.projectId,
        productionJobId: input.productionJobId,
        sceneId: input.sceneId,
        idempotencyKey: input.idempotencyKey,
        provider: input.provider,
        providerTaskId: null,
        modelId: input.modelId,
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
        createdAt: "2026-12-18T00:00:00.000Z",
        updatedAt: "2026-12-18T00:00:00.000Z",
        completedAt: null,
      };
      jobs.set(id, record);
      return { job: { ...record }, created: true };
    },
    async updateJob(_userId, jobId, patch: UpdateVideoJobPatch) {
      const prev = jobs.get(jobId);
      if (!prev) throw new Error(`Missing job ${jobId}`);
      const next: VideoJobRecord = {
        ...prev,
        ...patch,
        updatedAt: "2026-12-18T00:02:00.000Z",
      };
      jobs.set(jobId, next);
      return { ...next };
    },
    async recordCost() {},
    async recordLog() {},
  };
}

function createInMemoryProductionStore(): ProductionStore & {
  runs: Map<string, ProductionRunRecord>;
  clips: Map<string, ProductionClipRecord>;
  jobs: Map<string, PersistedProductionJobRecord>;
} {
  const runs = new Map<string, ProductionRunRecord>();
  const clips = new Map<string, ProductionClipRecord>();
  const jobs = new Map<string, PersistedProductionJobRecord>();
  const timelines = new Map<string, ProductionTimelineRecord>();
  const assets = new Map<string, VideoAssetRecord>();
  let approval: ProductionApprovalRecord | null = null;
  let seq = 1;

  return {
    runs,
    clips,
    jobs,
    async getLatestStage5Approval() {
      return approval;
    },
    async saveStage5Approval(
      ownerId: string,
      input: ProductionApprovalGateInput,
      decidedAtIso: string
    ) {
      approval = {
        id: `appr-${seq++}`,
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
      return approval;
    },
    async getRunById(_ownerId, runId) {
      const r = runs.get(runId);
      return r ? { ...r } : null;
    },
    async getRunByIdempotencyKey(_ownerId, key) {
      for (const r of runs.values()) {
        if (r.idempotencyKey === key) return { ...r };
      }
      return null;
    },
    async createRunWithClips(
      runInput: CreateProductionRunStoreInput,
      plannedClips: PlannedClipSpec[]
    ) {
      for (const existing of runs.values()) {
        if (existing.idempotencyKey === runInput.idempotencyKey) {
          const existingClips = [...clips.values()]
            .filter((c) => c.productionRunId === existing.id)
            .sort((a, b) => a.clipOrder - b.clipOrder);
          return { run: { ...existing }, clips: existingClips, created: false };
        }
      }
      const runId = `run-${seq++}`;
      const run: ProductionRunRecord = {
        id: runId,
        userId: runInput.userId,
        projectId: runInput.projectId,
        episodeId: runInput.episodeId,
        approvalId: runInput.approvalId,
        parentJobId: null,
        idempotencyKey: runInput.idempotencyKey,
        title: runInput.title,
        storySummary: runInput.storySummary,
        status: "queued",
        stage: "planning",
        targetDurationSeconds: runInput.targetDurationSeconds,
        plannedDurationSeconds: runInput.plannedDurationSeconds,
        exportResolution: runInput.exportResolution,
        nativeResolution: runInput.nativeResolution,
        resolutionDisclosure: runInput.resolutionDisclosure,
        aspectRatio: runInput.aspectRatio,
        fps: runInput.fps,
        dialogueLanguage: runInput.dialogueLanguage,
        audioMode: runInput.audioMode,
        estimatedCostUsd: runInput.estimatedCostUsd,
        estimatedCostIdr: runInput.estimatedCostIdr,
        actualCostUsd: 0,
        actualCostIdr: 0,
        totalClips: plannedClips.length,
        completedClips: 0,
        failedClips: 0,
        reconcilingClips: 0,
        progress: 0,
        finalVideoAssetId: null,
        teaserVideoAssetId: null,
        subtitleId: null,
        isMockRun: runInput.isMockRun,
        diagnostics: {},
        errorCode: null,
        errorMessage: null,
        startedAt: null,
        completedAt: null,
        createdAt: "2026-12-18T00:00:00.000Z",
        updatedAt: "2026-12-18T00:00:00.000Z",
      };
      runs.set(runId, run);
      const createdClips: ProductionClipRecord[] = plannedClips.map((c) => {
        const clipId = `clip-${seq++}`;
        const rec: ProductionClipRecord = {
          id: clipId,
          userId: runInput.userId,
          productionRunId: runId,
          projectId: runInput.projectId,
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
          characterSlugs: c.characterSlugs,
          referenceImagePaths: c.referenceImagePaths,
          dialogueCues: c.dialogueCues,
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
          createdAt: "2026-12-18T00:00:00.000Z",
          updatedAt: "2026-12-18T00:00:00.000Z",
          completedAt: null,
        };
        clips.set(clipId, rec);
        return rec;
      });
      return { run: { ...run }, clips: createdClips, created: true };
    },
    async updateRun(_ownerId, runId, patch: ProductionRunPatch) {
      const prev = runs.get(runId);
      if (!prev) throw new Error("Run not found");
      const next: ProductionRunRecord = { ...prev, ...patch };
      runs.set(runId, next);
      return { ...next };
    },
    async listClipsForRun(_ownerId, runId) {
      return [...clips.values()]
        .filter((c) => c.productionRunId === runId)
        .sort((a, b) => a.clipOrder - b.clipOrder)
        .map((c) => ({ ...c }));
    },
    async updateClip(_ownerId, clipId, patch: ProductionClipPatch) {
      const prev = clips.get(clipId);
      if (!prev) throw new Error("Clip not found");
      const next: ProductionClipRecord = { ...prev, ...patch };
      clips.set(clipId, next);
      return { ...next };
    },
    async enqueueJob(input: EnqueueProductionJobInput) {
      for (const existing of jobs.values()) {
        if (existing.idempotencyKey === input.idempotencyKey) {
          return { job: { ...existing }, created: false };
        }
      }
      const id = `pjob-${seq++}`;
      const rec: PersistedProductionJobRecord = {
        id,
        userId: input.userId,
        projectId: input.projectId,
        parentJobId: input.parentJobId ?? null,
        productionRunId: input.productionRunId ?? null,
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
        createdAt: "2026-12-18T00:00:00.000Z",
        updatedAt: "2026-12-18T00:00:00.000Z",
        completedAt: null,
      };
      jobs.set(id, rec);
      return { job: { ...rec }, created: true };
    },
    async updateJob(_ownerId, jobId, patch) {
      const prev = jobs.get(jobId);
      if (!prev) throw new Error("Job not found");
      const next: PersistedProductionJobRecord = { ...prev, ...patch };
      jobs.set(jobId, next);
      return { ...next };
    },
    async recordVideoAsset(asset) {
      const id = `vasset-${seq++}`;
      const rec: VideoAssetRecord = {
        ...asset,
        id,
        createdAt: "2026-12-18T00:00:00.000Z",
      };
      assets.set(id, rec);
      return rec;
    },
    async getVideoAssetById(_ownerId, assetId) {
      return assets.get(assetId) ?? null;
    },
    async saveSubtitleMetadata() {
      return { id: `sub-${seq++}` };
    },
    async saveTimeline(tl) {
      const rec: ProductionTimelineRecord = {
        ...tl,
        id: `tl-${seq++}`,
        version: 1,
        updatedAt: "2026-12-18T00:00:00.000Z",
      };
      timelines.set(tl.productionRunId, rec);
      return rec;
    },
    async getTimelineByRunId(_ownerId, runId) {
      return timelines.get(runId) ?? null;
    },
    async savePublishingPackage(_ownerId, pkg: PublishingPackageRecord) {
      return pkg;
    },
  };
}

const SAMPLE_SCENE: CreativeSceneInput = {
  sceneId: "11111111-1111-4111-8111-111111111111",
  sceneNumber: 1,
  title: "Neoz & Vara Rooftop Opening",
  durationSeconds: 6,
  promptVisual:
    "2D TV anime cinematic shot of Neoz in red jacket and Vara in white floral robe standing on a misty twilight rooftop.",
  cameraDirection: "Slow sweeping dolly push-in",
  environmentLock: "Neo-Jakarta twilight rooftop",
  continuityNotes: "Maintain consistent character design and lighting.",
  characterSlugs: ["neoz", "vara"],
  dialogueCues: [
    {
      id: "line-1",
      speakerSlug: "neoz",
      speakerName: "Neoz",
      text: "Malam ini kita mulai.",
      language: "id",
      startSec: 0.5,
      endSec: 2.5,
      emotion: "calm",
    },
  ],
  audioDirection: {
    mood: "dramatic",
    bgmCue: "soft piano",
    sfxCues: ["wind"],
    ambientCue: "city twilight",
    targetLufs: -14,
    nativeAudioEnabled: true,
  },
  subtitleDirection: {
    enabled: false,
    language: "id",
    position: "bottom_safe",
    speakerStyled: true,
    notes: "",
  },
};

describe("Phase 25 — Manual AI Video Provider & Model Selection (Mocked, $0.00)", () => {
  describe("1. Extensible Registry & Configured-Only Filtering", () => {
    it("only exposes genuinely configured video providers and never exposes API keys", () => {
      const none = getConfiguredVideoProviderOptionsSync({});
      expect(none).toHaveLength(0);

      const onlyCom = getConfiguredVideoProviderOptionsSync({
        MINIMAX_API_KEY: "sk-secret-com-key-123456",
      });
      expect(onlyCom.map((p) => p.id)).toEqual(["kiosapi"]);
      expect(onlyCom[0]?.models.map((m) => m.modelId)).toEqual(["MiniMax-H3"]);
      expect(JSON.stringify(onlyCom)).not.toContain("sk-secret-com-key-123456");

      const onlyId = getConfiguredVideoProviderOptionsSync({
        KIOS_ID_API_KEY: "kios-id-secret-999999",
      });
      expect(onlyId.map((p) => p.id)).toEqual(["kiosapi_id"]);
      expect(onlyId[0]?.models.map((m) => m.modelId)).toEqual([
        "minimax/h3",
        "minimax/h3-i2v",
      ]);
      expect(JSON.stringify(onlyId)).not.toContain("kios-id-secret-999999");

      const both = getConfiguredVideoProviderOptionsSync({
        MINIMAX_API_KEY: "sk-com-ok",
        KIOS_ID_API_KEY: "kios-id-ok",
      });
      expect(both.map((p) => p.id)).toEqual(["kiosapi", "kiosapi_id"]);
      expect(isVideoProviderConfigured("kiosapi", { MINIMAX_API_KEY: "x" })).toBe(true);
      expect(isVideoProviderConfigured("kiosapi_id", { MINIMAX_API_KEY: "x" })).toBe(false);
    });

    it("has extensible registry entries matching the verified catalog", () => {
      const entries = getRegisteredVideoProviderEntries();
      expect(entries.map((e) => e.descriptor.id)).toEqual(
        MANUAL_VIDEO_PROVIDER_CATALOG.map((d) => d.id)
      );
    });
  });

  describe("2. Backend Validation of Provider, Model, Credentials & Parameters", () => {
    const bothEnv = { MINIMAX_API_KEY: "sk-com", KIOS_ID_API_KEY: "sk-id" };

    it("accepts all verified provider/model pairs with valid parameters", () => {
      const com = assertValidConfiguredVideoSelection({
        provider: "kiosapi",
        modelId: "MiniMax-H3",
        generationResolution: "768P",
        aspectRatio: "16:9",
        clipDurationSeconds: 12,
        env: bothEnv,
      });
      expect(com.provider).toBe("kiosapi");
      expect(com.modelId).toBe("MiniMax-H3");
      expect(com.currency).toBe("USD");

      const idT2v = assertValidConfiguredVideoSelection({
        provider: "kiosapi_id",
        modelId: "minimax/h3",
        generationResolution: "2K",
        aspectRatio: "9:16",
        clipDurationSeconds: 8,
        env: bothEnv,
      });
      expect(idT2v.provider).toBe("kiosapi_id");
      expect(idT2v.modelId).toBe("minimax/h3");
      expect(idT2v.currency).toBe("IDR");

      const idI2v = assertValidConfiguredVideoSelection({
        provider: "kiosapi_id",
        modelId: "minimax/h3-i2v",
        generationResolution: "768P",
        aspectRatio: "16:9",
        clipDurationSeconds: 6,
        env: bothEnv,
      });
      expect(idI2v.modelId).toBe("minimax/h3-i2v");
    });

    it("rejects mismatched provider/model combinations, invalid parameters, and unconfigured credentials", () => {
      // Cross-provider mismatch: kiosapi + minimax/h3
      expect(() =>
        assertValidConfiguredVideoSelection({
          provider: "kiosapi",
          modelId: "minimax/h3",
          env: bothEnv,
        })
      ).toThrowError(ProviderError);

      // Cross-provider mismatch: kiosapi_id + MiniMax-H3
      expect(() =>
        assertValidConfiguredVideoSelection({
          provider: "kiosapi_id",
          modelId: "MiniMax-H3",
          env: bothEnv,
        })
      ).toThrowError(ProviderError);

      // Duration > 12s rejected for Kiosapi.id
      const badDur = validateManualVideoSelectionShape({
        provider: "kiosapi_id",
        modelId: "minimax/h3",
        clipDurationSeconds: 15,
      });
      expect(badDur.valid).toBe(false);
      expect(badDur.errors[0]).toMatch(/4–12s/);

      // Aspect ratio 21:9 rejected for Kiosapi.id
      const badRatio = validateManualVideoSelectionShape({
        provider: "kiosapi_id",
        modelId: "minimax/h3",
        aspectRatio: "21:9",
      });
      expect(badRatio.valid).toBe(false);

      // Unconfigured credentials rejected with CONFIG_ERROR (no secret printed)
      expect(() =>
        assertValidConfiguredVideoSelection({
          provider: "kiosapi_id",
          modelId: "minimax/h3",
          env: { MINIMAX_API_KEY: "sk-only-com" },
        })
      ).toThrowError(/KIOS_ID_API_KEY/);
    });
  });

  describe("3. Strict Model Fidelity & Provider Routing (Zero Silent Model/Provider Swap)", () => {
    it("strictly preserves minimax/h3 (T2V) even when base64 fallback image is present, and requires base64 for minimax/h3-i2v", () => {
      const base: UnifiedVideoJobInput = {
        idempotencyKey: "clip-fidelity-key-01",
        prompt: "Anime rooftop sunset",
        seconds: 6,
        resolution: "768P",
        aspectRatio: "16:9",
        fallbackImageBase64: "iVBORw0KGgo=",
        fallbackImageMime: "image/png",
      };

      // Explicit T2V must NEVER silently morph into minimax/h3-i2v!
      const t2vReq = mapUnifiedInputToKiosApiIdRequest({
        ...base,
        selectedModelId: "minimax/h3",
      });
      expect(t2vReq.mode).toBe("t2v");
      expect(t2vReq.model).toBe("minimax/h3");

      // Explicit I2V with base64 produces i2v payload
      const i2vReq = mapUnifiedInputToKiosApiIdRequest({
        ...base,
        selectedModelId: "minimax/h3-i2v",
      });
      expect(i2vReq.mode).toBe("i2v");
      expect(i2vReq.model).toBe("minimax/h3-i2v");
      expect(i2vReq.imageBase64).toBe("iVBORw0KGgo=");

      // Explicit I2V WITHOUT base64 fails cleanly (never silently downgrades to T2V!)
      expect(() =>
        mapUnifiedInputToKiosApiIdRequest({
          ...base,
          fallbackImageBase64: undefined,
          fallbackImageMime: undefined,
          selectedModelId: "minimax/h3-i2v",
        })
      ).toThrowError(ProviderError);

      // Mismatched model on KiosAPI.com rejected immediately
      expect(() =>
        mapUnifiedInputToKiosApiRequest({
          ...base,
          selectedModelId: "minimax/h3",
        })
      ).toThrowError(ProviderError);
    });

    it("routes strictly to KiosAPI.com or Kiosapi.id based on owner selection with zero cross-provider leakage", async () => {
      const store = createInMemoryVideoRouterStore("kiosapi");
      const primaryCreate = vi.fn<PrimaryVideoAdapter["createVideoTask"]>(async (req) => ({
        task: {
          id: "com-task-1",
          object: "video",
          model: req.model ?? "MiniMax-H3",
          status: "queued",
          progress: 0,
          seconds: req.seconds ?? 6,
          resolution: req.resolution ?? "768P",
          aspectRatio: req.aspectRatio ?? "16:9",
          createdAt: 1766000000,
          completedAt: null,
          errorMessage: null,
          quotaRefunded: false,
          raw: {},
        },
        nativeResolution: req.resolution ?? "768P",
        seconds: req.seconds ?? 6,
        inputMode: "text",
        reservedCostUsd: 0.576,
        durationMs: 120,
      }));
      const secondaryCreate = vi.fn<SecondaryVideoAdapter["createVideoJob"]>(async (req) => ({
        jobId: "id-job-1",
        status: "running",
        mode: req.mode,
        model: req.model ?? (req.mode === "i2v" ? "minimax/h3-i2v" : "minimax/h3"),
        option: req.option ?? "768p",
        durationSeconds: req.durationSeconds ?? 6,
        estimateRupiah: 15000,
        pollUrl: "https://api.kiosapi.id/v1/jobs/id-job-1",
        requestId: "req-1",
        durationMs: 95,
      }));

      const router = new VideoProviderRouter({
        store,
        primaryAdapter: {
          verifyConnection: vi.fn(),
          createVideoTask: primaryCreate,
          getVideoTaskStatus: vi.fn(),
          downloadVideoContent: vi.fn(),
        },
        secondaryAdapter: {
          createVideoJob: secondaryCreate,
          getVideoJobStatus: vi.fn(),
          downloadVideo: vi.fn(),
        },
        allowPaidVideoGeneration: true,
      });

      // 1) Owner selects KiosAPI.com + MiniMax-H3 -> ONLY primary adapter called
      const resCom = await router.submitVideoJob("owner-1", {
        idempotencyKey: "manual-select-com-001",
        prompt: "Anime sword clash",
        seconds: 6,
        resolution: "768P",
        aspectRatio: "16:9",
        selectedProvider: "kiosapi",
        selectedModelId: "MiniMax-H3",
      });
      expect(resCom.job.provider).toBe("kiosapi");
      expect(resCom.job.modelId).toBe("MiniMax-H3");
      expect(resCom.job.currency).toBe("USD");
      expect(primaryCreate).toHaveBeenCalledTimes(1);
      expect(secondaryCreate).toHaveBeenCalledTimes(0);

      // 2) Owner switches manually to Kiosapi.id + minimax/h3 (T2V) even with fallback bytes -> ONLY secondary adapter called as T2V!
      const resId = await router.submitVideoJob("owner-1", {
        idempotencyKey: "manual-select-id-002",
        prompt: "Anime rooftop monologue",
        seconds: 6,
        resolution: "768P",
        aspectRatio: "16:9",
        fallbackImageBase64: "iVBORw0KGgo=",
        fallbackImageMime: "image/png",
        selectedProvider: "kiosapi_id",
        selectedModelId: "minimax/h3",
      });
      expect(resId.job.provider).toBe("kiosapi_id");
      expect(resId.job.modelId).toBe("minimax/h3");
      expect(resId.job.currency).toBe("IDR");
      expect(primaryCreate).toHaveBeenCalledTimes(1);
      expect(secondaryCreate).toHaveBeenCalledTimes(1);
      expect(secondaryCreate.mock.calls[0]?.[0]).toMatchObject({
        mode: "t2v",
        model: "minimax/h3",
      });

      // 3) Owner selects Kiosapi.id + minimax/h3-i2v -> secondary adapter called as I2V
      const resI2v = await router.submitVideoJob("owner-1", {
        idempotencyKey: "manual-select-i2v-003",
        prompt: "Vara smiling in courtyard",
        seconds: 6,
        resolution: "768P",
        aspectRatio: "16:9",
        fallbackImageBase64: "iVBORw0KGgo=",
        fallbackImageMime: "image/png",
        selectedProvider: "kiosapi_id",
        selectedModelId: "minimax/h3-i2v",
      });
      expect(resI2v.job.provider).toBe("kiosapi_id");
      expect(resI2v.job.modelId).toBe("minimax/h3-i2v");
      expect(secondaryCreate).toHaveBeenCalledTimes(2);
      expect(secondaryCreate.mock.calls[1]?.[0]).toMatchObject({
        mode: "i2v",
        model: "minimax/h3-i2v",
      });
    });
  });

  describe("4. Dynamic Cost Estimation & Honest Uncertainty Disclosure", () => {
    it("calculates exact USD and IDR estimates and separates currencies strictly", () => {
      const usdEst = estimateManualVideoProductionCost({
        provider: "kiosapi",
        modelId: "MiniMax-H3",
        totalDurationSeconds: 30,
        generationResolution: "768P",
        exportResolution: "1080p",
        aspectRatio: "16:9",
        audioMode: "voice_bible_tts_mix",
        dialogueCharCount: 1000,
      });
      expect(usdEst.currency).toBe("USD");
      expect(usdEst.pricingAvailable).toBe(true);
      expect(usdEst.videoCost).toBe(2.88);
      // Voice TTS is billed in IDR separately, NEVER summed into USD total!
      expect(usdEst.totalEstimatedCost).toBe(2.88);
      expect(usdEst.items.some((i) => i.id === "voice_tts_separate_idr")).toBe(true);

      const idrEst = estimateManualVideoProductionCost({
        provider: "kiosapi_id",
        modelId: "minimax/h3",
        totalDurationSeconds: 30,
        generationResolution: "2K",
        exportResolution: "1080p",
        aspectRatio: "9:16",
        audioMode: "voice_bible_tts_mix",
        dialogueCharCount: 2000,
        balance: {
          available: 100_000,
          currency: "IDR",
          status: "live",
          capturedAt: "2026-12-18T00:00:00Z",
          noteId: "Live",
          noteEn: "Live",
        },
      });
      expect(idrEst.currency).toBe("IDR");
      expect(idrEst.videoCost).toBe(120_000);
      expect(idrEst.totalEstimatedCost).toBe(121_000); // 120,000 video + 1,000 TTS
      expect(idrEst.balanceSufficient).toBe(false); // 100,000 < 121,000
    });

    it("never fabricates pricing when a model has unavailable pricing", () => {
      const baseModel = getVideoModelDescriptor("kiosapi", "MiniMax-H3")!;
      const unpricedModel: VideoModelDescriptor = {
        ...baseModel,
        pricing: {
          ...baseModel.pricing,
          available: false,
          verified: false,
          perSecondByResolution: {},
        },
      };
      const est = estimateManualVideoProductionCost({
        provider: "kiosapi",
        modelId: "MiniMax-H3",
        totalDurationSeconds: 24,
        generationResolution: "768P",
        exportResolution: "720p",
        aspectRatio: "16:9",
        customModelOverride: unpricedModel,
      });
      expect(est.pricingAvailable).toBe(false);
      expect(est.videoCost).toBeNull();
      expect(est.totalEstimatedCost).toBeNull();
      expect(est.formattedTotal).toBe("Estimasi belum pasti");
    });
  });

  describe("5. Zero Automatic Failover on Insufficient Balance / Errors", () => {
    it("fails cleanly on KiosAPI.com INSUFFICIENT_BALANCE with actualCost=0 and ZERO failover to Kiosapi.id", async () => {
      const store = createInMemoryVideoRouterStore("kiosapi");
      const primaryCreate = vi.fn<PrimaryVideoAdapter["createVideoTask"]>(async () => {
        throw new ProviderError({
          provider: "kiosapi",
          code: "INSUFFICIENT_BALANCE",
          httpStatus: 402,
          retryable: false,
          message: "Saldo USD KiosAPI.com tidak mencukupi.",
        });
      });
      const secondaryCreate = vi.fn<SecondaryVideoAdapter["createVideoJob"]>();

      const router = new VideoProviderRouter({
        store,
        primaryAdapter: {
          verifyConnection: vi.fn(),
          createVideoTask: primaryCreate,
          getVideoTaskStatus: vi.fn(),
          downloadVideoContent: vi.fn(),
        },
        secondaryAdapter: {
          createVideoJob: secondaryCreate,
          getVideoJobStatus: vi.fn(),
          downloadVideo: vi.fn(),
        },
        allowPaidVideoGeneration: true,
      });

      await expect(
        router.submitVideoJob("owner-1", {
          idempotencyKey: "no-failover-com-001",
          prompt: "Anime battle",
          seconds: 6,
          resolution: "768P",
          aspectRatio: "16:9",
          selectedProvider: "kiosapi",
          selectedModelId: "MiniMax-H3",
        })
      ).rejects.toMatchObject({ code: "INSUFFICIENT_BALANCE", provider: "kiosapi" });

      expect(primaryCreate).toHaveBeenCalledTimes(1);
      expect(secondaryCreate).toHaveBeenCalledTimes(0);

      const savedJob = [...store.jobs.values()][0]!;
      expect(savedJob.status).toBe("failed");
      expect(savedJob.actualCost).toBe(0);
      expect(savedJob.provider).toBe("kiosapi");
      expect((await router.getProviderState("owner-1")).activeProvider).toBe("kiosapi");
    });

    it("fails cleanly on Kiosapi.id INSUFFICIENT_BALANCE with actualCost=0 and ZERO failover to KiosAPI.com", async () => {
      const store = createInMemoryVideoRouterStore("kiosapi_id");
      const primaryCreate = vi.fn<PrimaryVideoAdapter["createVideoTask"]>();
      const secondaryCreate = vi.fn<SecondaryVideoAdapter["createVideoJob"]>(async () => {
        throw new ProviderError({
          provider: "kiosapi_id",
          code: "INSUFFICIENT_BALANCE",
          httpStatus: 402,
          retryable: false,
          message: "Saldo IDR Kiosapi.id tidak mencukupi.",
        });
      });

      const router = new VideoProviderRouter({
        store,
        primaryAdapter: {
          verifyConnection: vi.fn(),
          createVideoTask: primaryCreate,
          getVideoTaskStatus: vi.fn(),
          downloadVideoContent: vi.fn(),
        },
        secondaryAdapter: {
          createVideoJob: secondaryCreate,
          getVideoJobStatus: vi.fn(),
          downloadVideo: vi.fn(),
        },
        allowPaidVideoGeneration: true,
      });

      await expect(
        router.submitVideoJob("owner-1", {
          idempotencyKey: "no-failover-id-001",
          prompt: "Anime rooftop",
          seconds: 6,
          resolution: "768P",
          aspectRatio: "16:9",
          selectedProvider: "kiosapi_id",
          selectedModelId: "minimax/h3",
        })
      ).rejects.toMatchObject({ code: "INSUFFICIENT_BALANCE", provider: "kiosapi_id" });

      expect(secondaryCreate).toHaveBeenCalledTimes(1);
      expect(primaryCreate).toHaveBeenCalledTimes(0);
      const savedJob = [...store.jobs.values()][0]!;
      expect(savedJob.status).toBe("failed");
      expect(savedJob.actualCost).toBe(0);
      expect(savedJob.provider).toBe("kiosapi_id");
    });
  });

  describe("6. Orchestrator Persistence, Worker Lineage & Retry Without Duplicate Billing", () => {
    it("persists videoProvider & videoModel across run, clip jobs, assembly job, and skips completed clips on retry", async () => {
      const prodStore = createInMemoryProductionStore();
      const videoStore = createInMemoryVideoRouterStore("kiosapi");
      let attempt = 0;

      const secondaryCreate = vi.fn<SecondaryVideoAdapter["createVideoJob"]>(async (req) => {
        attempt += 1;
        // Clip 2 fails on first attempt, succeeds on partial retry!
        if (attempt === 2) {
          throw new ProviderError({
            provider: "kiosapi_id",
            code: "UPSTREAM_UNAVAILABLE",
            httpStatus: 502,
            retryable: true,
            message: "Kiosapi.id upstream temporary 502",
          });
        }
        return {
          jobId: `id-job-${attempt}`,
          status: "running",
          mode: req.mode,
          model: req.model ?? "minimax/h3",
          option: req.option ?? "768p",
          durationSeconds: req.durationSeconds ?? 6,
          estimateRupiah: 15000,
          pollUrl: `https://api.kiosapi.id/v1/jobs/id-job-${attempt}`,
          requestId: `req-${attempt}`,
          durationMs: 80,
        };
      });
      const primaryCreate = vi.fn<PrimaryVideoAdapter["createVideoTask"]>();

      const videoRouter = new VideoProviderRouter({
        store: videoStore,
        primaryAdapter: {
          verifyConnection: vi.fn(),
          createVideoTask: primaryCreate,
          getVideoTaskStatus: vi.fn(),
          downloadVideoContent: vi.fn(),
        },
        secondaryAdapter: {
          createVideoJob: secondaryCreate,
          getVideoJobStatus: vi.fn(),
          downloadVideo: vi.fn(),
        },
        allowPaidVideoGeneration: true,
      });

      const storage: ProductionStoragePort = {
        async upload(p) {
          return {
            bucket: p.bucket,
            path: p.path,
            byteLength: p.bytes.byteLength,
            contentType: p.contentType,
            sha256Checksum: "mock-sha256",
          };
        },
        async download() {
          const bytes = new Uint8Array([1, 2, 3]);
          return { bytes, byteLength: bytes.byteLength };
        },
        async createSignedUrl(p) {
          return {
            bucket: p.bucket,
            path: p.path,
            signedUrl: `https://signed.local/${p.bucket}/${p.path}`,
            expiresInSeconds: p.expiresInSeconds ?? 300,
            expiresAt: "2026-12-18T01:00:00Z",
          };
        },
        async exists() {
          return true;
        },
      };

      const orchestrator = new ProductionOrchestrator({
        store: prodStore,
        videoRouter,
        storage,
        allowPaidVideoGeneration: true,
        allowPaidVoiceGeneration: false,
      });

      const projectId = "22222222-2222-4222-8222-222222222222";
      await orchestrator.recordStage5Approval("owner-1", {
        projectId,
        creativeApproved: true,
        characterDesignApproved: true,
        voiceAssignmentApproved: true,
        productionPlanApproved: true,
        costEstimateApproved: true,
        estimatedCostUsd: 0,
        estimatedCostIdr: 30000,
        feedbackNotes: "Approved Kiosapi.id manual selection",
      });

      const snapshot = toImmutableProjectProviderSnapshot({
        ...buildClientSafeDefaultSelection("owner-1", "kiosapi_id", "kiosapi_id"),
        videoProvider: "kiosapi_id",
        videoModel: "minimax/h3",
      });

      const scene2: CreativeSceneInput = {
        ...SAMPLE_SCENE,
        sceneId: "33333333-3333-4333-8333-333333333333",
        sceneNumber: 2,
        title: "Yuji Entrance",
      };

      const planned = await orchestrator.createPlannedRun("owner-1", {
        projectId,
        runKey: "manual-kiosid-v1",
        title: "Manual Kiosapi.id Episode",
        storySummary: "Two scene test",
        targetDurationSeconds: 12,
        exportResolution: "1080p",
        generationResolution: "768P",
        aspectRatio: "16:9",
        dialogueLanguage: "id",
        audioMode: "minimax_h3_native",
        scenes: [SAMPLE_SCENE, scene2],
        providerSnapshot: snapshot,
      });

      // Verify parent_production job persisted videoProvider & videoModel
      const parentJob = [...prodStore.jobs.values()].find(
        (j) => j.jobType === "parent_production"
      );
      expect(parentJob?.requestPayload).toMatchObject({
        videoProvider: "kiosapi_id",
        videoModel: "minimax/h3",
        videoCurrency: "IDR",
      });

      // Dispatch clips: Clip 1 succeeds, Clip 2 fails (502) — ZERO failover to KiosAPI.com!
      const firstDispatch = await orchestrator.dispatchClips("owner-1", planned.run.id, {
        characterRegistry: [],
      });
      expect(primaryCreate).toHaveBeenCalledTimes(0);
      expect(secondaryCreate).toHaveBeenCalledTimes(2);
      expect(firstDispatch.outcomes[0]).toMatchObject({
        action: "submitted",
        provider: "kiosapi_id",
        modelId: "minimax/h3",
        fallbackTriggered: false,
      });
      expect(firstDispatch.outcomes[1]).toMatchObject({
        action: "failed",
        provider: "kiosapi_id",
        modelId: "minimax/h3",
        fallbackTriggered: false,
        errorCode: "UPSTREAM_UNAVAILABLE",
      });

      // Mark Clip 1 completed & archived
      await prodStore.updateClip("owner-1", planned.clips[0]!.id, {
        status: "completed",
        storagePath: "owner-1/clips/clip-1.mp4",
      });

      // Partial retry (`onlyFailed: true`): MUST skip Clip 1 (zero duplicate billing) and retry ONLY Clip 2 on same provider/model!
      const retryRes = await orchestrator.dispatchClips("owner-1", planned.run.id, {
        characterRegistry: [],
        onlyFailed: true,
      });
      expect(secondaryCreate).toHaveBeenCalledTimes(3); // +1 for Clip 2 ONLY
      expect(primaryCreate).toHaveBeenCalledTimes(0);
      expect(retryRes.outcomes[0]?.action).toBe("skipped_completed");
      expect(retryRes.outcomes[1]).toMatchObject({
        action: "submitted",
        provider: "kiosapi_id",
        modelId: "minimax/h3",
      });

      // Mark Clip 2 completed & enqueue FFmpeg assembly -> verify assembly payload preserves provider/model lineage
      await prodStore.updateClip("owner-1", planned.clips[1]!.id, {
        status: "completed",
        storagePath: "owner-1/clips/clip-2.mp4",
      });
      const assembled = await orchestrator.prepareSubtitlesAndEnqueueAssembly(
        "owner-1",
        planned.run.id
      );
      expect(assembled.assemblyJob.requestPayload).toMatchObject({
        videoProvider: "kiosapi_id",
        videoModel: "minimax/h3",
      });
    });
  });

  describe("7. Video Library Provider/Model Display & API Auth Fail-Closed", () => {
    it("surfaces videoProvider & videoModel on Video Library items from run diagnostics or project packaging", () => {
      const items = buildFinalVideoLibraryItems({
        runs: [
          {
            id: "run-lib-1",
            project_id: "proj-lib-1",
            episode_id: null,
            title: "Kiosapi.id Episode",
            status: "completed",
            final_video_asset_id: "asset-lib-1",
            teaser_video_asset_id: null,
            diagnostics: {
              providerSnapshot: {
                llmProvider: "sumopod",
                llmModel: "deepseek-v4-flash",
                videoProvider: "kiosapi_id",
                videoModel: "minimax/h3-i2v",
                ttsProvider: "kiosapi_id",
                ttsModel: "xai/grok-tts",
                lockedAt: "2026-12-18T00:00:00Z",
              },
            },
            completed_at: "2026-12-18T00:10:00Z",
            created_at: "2026-12-18T00:00:00Z",
          },
        ],
        assets: [
          {
            id: "asset-lib-1",
            project_id: "proj-lib-1",
            episode_id: null,
            asset_type: "assembled_episode",
            storage_bucket: "exports",
            storage_path: "owner-1/exports/ep1.mp4",
            native_resolution: "768P",
            export_resolution: "1080p",
            resolution_disclosure: "768P -> 1080p",
            aspect_ratio: "16:9",
            fps: 24,
            duration_seconds: 30,
            file_size_bytes: 5_000_000,
            has_native_audio: true,
            branding_applied: true,
            archived_at: "2026-12-18T00:10:00Z",
            created_at: "2026-12-18T00:10:00Z",
          },
        ],
        projects: [
          {
            id: "proj-lib-1",
            series_id: null,
            title: "Kiosapi.id Project",
            content_type: "entertainment",
            genres: ["Action"],
            dialogue_language: "id",
            platform: "youtube",
            packaging: {},
          },
        ],
        episodes: [],
        series: [],
      });

      expect(items).toHaveLength(1);
      expect(items[0]?.videoProvider).toBe("kiosapi_id");
      expect(items[0]?.videoModel).toBe("minimax/h3-i2v");
    });

    it("fails closed on GET /api/video/providers when owner authentication is absent", async () => {
      const { GET } = await import("@/app/api/video/providers/route");
      const req = new NextRequest("http://localhost:3000/api/video/providers");
      const res = await GET(req);
      expect([401, 503]).toContain(res.status);
    });
  });
});
