import { ProviderError } from "@/lib/providers/errors";
import {
  roundIdr,
  roundUsd,
  type TargetExportResolution,
  type VideoGenerationResolution,
} from "@/lib/providers/cost-calculator";
import type { VideoProviderRouter } from "@/lib/video/video-router";
import {
  PAID_VIDEO_GENERATION_ENABLED,
  type VideoProviderId,
} from "@/lib/video/types";
import { PAID_VOICE_GENERATION_ENABLED } from "@/lib/voice/presets";
import { extractIntentionalPauseWindowsFromClips } from "./audio-sync";
import { buildProviderAwareVideoInput } from "./character-continuity";
import {
  estimatePhase4ProductionCosts,
  planEpisodeClips,
  validateProductionApprovalGate,
} from "./clip-planner";
import { buildClipArchivePath, type ProductionStoragePort } from "./storage-service";
import {
  extractGlobalSubtitleCuesFromClips,
  generateAnimeAssSubtitle,
} from "./subtitle-generator";
import { buildDefaultProductionTimeline } from "./timeline-service";
import { buildPublishingPackage } from "./publishing-package";
import type { InformationalContentSelection } from "@/lib/creative/informational-selection";
import {
  parsePersistedProviderSnapshot,
  type ProjectProviderSnapshot,
} from "@/lib/providers/owner-selection-types";
import type { AnimeMotionConfig, AnimeMotionMode } from "./anime-motion";
import type { ResolvedVisualProfileConfig } from "./visual-profiles";
import type { AssemblyAudioPathPayload } from "@/lib/worker/types";
import {
  PHASE4_DEFAULT_FPS,
  type CharacterReferenceSummary,
  type CreativeSceneInput,
  type PlannedClipSpec,
  type ProductionApprovalGateInput,
  type ProductionApprovalRecord,
  type ProductionAspectRatio,
  type ProductionAudioMode,
  type ProductionClipRecord,
  type ProductionJobState,
  type ProductionLanguage,
  type ProductionRunRecord,
  type ProductionRunStage,
  type ProductionTimelineRecord,
  type PublishingPackageRecord,
  type VideoAssetRecord,
} from "./types";

export interface EnqueueProductionJobInput {
  userId: string;
  projectId: string;
  episodeId?: string | null;
  sceneId?: string | null;
  approvalId?: string | null;
  parentJobId?: string | null;
  productionRunId?: string | null;
  videoProviderJobId?: string | null;
  clipIndex?: number | null;
  jobType:
    | "parent_production"
    | "clip_video"
    | "clip_archive"
    | "audio_sync"
    | "subtitle_generate"
    | "video_assembly"
    | "teaser_assembly"
    | "publishing_package";
  idempotencyKey: string;
  provider: "sumopod" | "kiosapi" | "kiosapi_id" | "local_ffmpeg" | "cloud_ffmpeg";
  status?: ProductionJobState;
  progress?: number;
  maxAttempts?: number;
  requestPayload: Record<string, unknown>;
}

export interface PersistedProductionJobRecord {
  id: string;
  userId: string;
  projectId: string;
  productionRunId: string | null;
  parentJobId: string | null;
  videoProviderJobId: string | null;
  clipIndex: number | null;
  jobType: EnqueueProductionJobInput["jobType"];
  idempotencyKey: string;
  provider: EnqueueProductionJobInput["provider"];
  status: ProductionJobState;
  progress: number;
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  workerId: string | null;
  leaseToken: string | null;
  leaseExpiresAt: string | null;
  requestPayload: Record<string, unknown>;
  resultPayload: Record<string, unknown>;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface CreateProductionRunStoreInput {
  userId: string;
  projectId: string;
  episodeId: string | null;
  approvalId: string | null;
  idempotencyKey: string;
  title: string;
  storySummary: string;
  targetDurationSeconds: number;
  plannedDurationSeconds: number;
  exportResolution: TargetExportResolution;
  nativeResolution: "768P" | "2K";
  resolutionDisclosure: string;
  aspectRatio: ProductionAspectRatio;
  fps: number;
  dialogueLanguage: ProductionLanguage;
  audioMode: ProductionAudioMode;
  estimatedCostUsd: number;
  estimatedCostIdr: number;
  totalClips: number;
  isMockRun: boolean;
}

export interface ProductionRunPatch {
  approvalId?: string | null;
  parentJobId?: string | null;
  status?: ProductionJobState;
  stage?: ProductionRunStage;
  actualCostUsd?: number;
  actualCostIdr?: number;
  completedClips?: number;
  failedClips?: number;
  reconcilingClips?: number;
  progress?: number;
  finalVideoAssetId?: string | null;
  teaserVideoAssetId?: string | null;
  subtitleId?: string | null;
  diagnostics?: Record<string, unknown>;
  errorCode?: string | null;
  errorMessage?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
}

export interface ProductionClipPatch {
  status?: ProductionJobState;
  boundProvider?: VideoProviderId | null;
  videoProviderJobId?: string | null;
  childJobId?: string | null;
  videoAssetId?: string | null;
  storagePath?: string | null;
  lastFrameStoragePath?: string | null;
  archivedFromSecondary?: boolean;
  actualCostUsd?: number | null;
  actualCostIdr?: number | null;
  attemptCount?: number;
  errorCode?: string | null;
  errorMessage?: string | null;
  completedAt?: string | null;
}

/**
 * Persistent storage contract backing `ProductionOrchestrator`.
 * Implemented by `SupabaseProductionStore` in production and by persistent mock stores in tests.
 */
export interface ProductionStore {
  getLatestStage5Approval(
    ownerId: string,
    projectId: string
  ): Promise<ProductionApprovalRecord | null>;
  saveStage5Approval(
    ownerId: string,
    input: ProductionApprovalGateInput,
    decidedAtIso: string
  ): Promise<ProductionApprovalRecord>;
  getRunById(ownerId: string, runId: string): Promise<ProductionRunRecord | null>;
  getRunByIdempotencyKey(
    ownerId: string,
    idempotencyKey: string
  ): Promise<ProductionRunRecord | null>;
  createRunWithClips(
    run: CreateProductionRunStoreInput,
    clips: PlannedClipSpec[]
  ): Promise<{ run: ProductionRunRecord; clips: ProductionClipRecord[]; created: boolean }>;
  updateRun(
    ownerId: string,
    runId: string,
    patch: ProductionRunPatch
  ): Promise<ProductionRunRecord>;
  listClipsForRun(ownerId: string, runId: string): Promise<ProductionClipRecord[]>;
  updateClip(
    ownerId: string,
    clipId: string,
    patch: ProductionClipPatch
  ): Promise<ProductionClipRecord>;
  enqueueJob(
    input: EnqueueProductionJobInput
  ): Promise<{ job: PersistedProductionJobRecord; created: boolean }>;
  updateJob(
    ownerId: string,
    jobId: string,
    patch: Partial<{
      status: ProductionJobState;
      progress: number;
      attemptCount: number;
      nextRetryAt: string | null;
      videoProviderJobId: string | null;
      resultPayload: Record<string, unknown>;
      errorCode: string | null;
      errorMessage: string | null;
      completedAt: string | null;
    }>
  ): Promise<PersistedProductionJobRecord>;
  recordVideoAsset(
    asset: Omit<VideoAssetRecord, "id" | "createdAt">
  ): Promise<VideoAssetRecord>;
  getVideoAssetById(ownerId: string, assetId: string): Promise<VideoAssetRecord | null>;
  saveSubtitleMetadata(params: {
    userId: string;
    projectId: string;
    episodeId: string | null;
    productionRunId: string;
    language: ProductionLanguage;
    storagePath: string;
    cueCount: number;
    cuesJson: unknown[];
    styleConfig: Record<string, unknown>;
  }): Promise<{ id: string }>;
  saveTimeline(timeline: {
    userId: string;
    productionRunId: string;
    projectId: string;
    fps: number;
    totalDurationMs: number;
    tracks: ProductionTimelineRecord["tracks"];
    inspectorNotes: string;
  }): Promise<ProductionTimelineRecord>;
  getTimelineByRunId(
    ownerId: string,
    runId: string
  ): Promise<ProductionTimelineRecord | null>;
  savePublishingPackage(
    ownerId: string,
    pkg: PublishingPackageRecord
  ): Promise<PublishingPackageRecord>;
  getJobByIdempotencyKey?(
    ownerId: string,
    idempotencyKey: string
  ): Promise<PersistedProductionJobRecord | null>;
  recordOperationalLog?(entry: {
    ownerId: string;
    projectId?: string | null;
    productionJobId?: string | null;
    endpoint: string;
    message?: string | null;
    metadata?: Record<string, unknown>;
    success?: boolean;
    provider?: "supabase" | "ffmpeg";
  }): Promise<void>;
}

export interface CreatePlannedRunInput {
  projectId: string;
  episodeId?: string | null;
  runKey: string;
  title: string;
  storySummary: string;
  targetDurationSeconds: number;
  exportResolution: TargetExportResolution;
  /** Explicit AI generation resolution (`768P` | `2K`), decoupled from `exportResolution`. */
  generationResolution?: VideoGenerationResolution;
  aspectRatio: ProductionAspectRatio;
  dialogueLanguage: ProductionLanguage;
  audioMode: ProductionAudioMode;
  preferredClipSeconds?: number;
  scenes: CreativeSceneInput[];
  informationalSelection?: InformationalContentSelection | null;
  /** Immutable multi-provider snapshot locked onto this production run at creation time. */
  providerSnapshot?: ProjectProviderSnapshot | null;
  isMockRun?: boolean;
}

export interface ClipDispatchOutcome {
  clipId: string;
  clipOrder: number;
  action:
    | "submitted"
    | "skipped_completed"
    | "deduplicated_in_flight"
    | "needs_reconciliation"
    | "max_attempts_reached"
    | "halted_budget_cap"
    | "halted_stop_condition"
    | "failed";
  provider: VideoProviderId | null;
  modelId?: string | null;
  fallbackTriggered: boolean;
  videoProviderJobId: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface ProductionOrchestratorOptions {
  store: ProductionStore;
  videoRouter: Pick<
    VideoProviderRouter,
    "getProviderState" | "submitVideoJob" | "pollVideoJob" | "downloadVideoJob"
  >;
  storage: ProductionStoragePort;
  /**
   * HARD SERVER-SIDE SAFETY GATES:
   * Both strictly default to `false` (`PAID_VIDEO_GENERATION_ENABLED` & `PAID_VOICE_GENERATION_ENABLED`).
   * May be set to `true` ONLY inside isolated mock integration tests.
   */
  allowPaidVideoGeneration?: boolean;
  allowPaidVoiceGeneration?: boolean;
  now?: () => Date;
}

export function computeRunProgressRollup(clips: ProductionClipRecord[]): {
  totalClips: number;
  completedClips: number;
  failedClips: number;
  reconcilingClips: number;
  processingClips: number;
  status: ProductionJobState;
  stage: ProductionRunStage;
  progress: number;
  actualCostUsd: number;
  actualCostIdr: number;
} {
  const totalClips = clips.length;
  let completedClips = 0;
  let failedClips = 0;
  let reconcilingClips = 0;
  let processingClips = 0;
  let retryingClips = 0;
  let actualCostUsd = 0;
  let actualCostIdr = 0;

  for (const clip of clips) {
    if (clip.status === "completed") completedClips += 1;
    else if (clip.status === "failed") failedClips += 1;
    else if (clip.status === "needs_reconciliation") reconcilingClips += 1;
    else if (clip.status === "retrying") retryingClips += 1;
    else if (clip.status === "processing") processingClips += 1;

    if (typeof clip.actualCostUsd === "number" && Number.isFinite(clip.actualCostUsd)) {
      actualCostUsd += clip.actualCostUsd;
    }
    if (typeof clip.actualCostIdr === "number" && Number.isFinite(clip.actualCostIdr)) {
      actualCostIdr += clip.actualCostIdr;
    }
  }

  let status: ProductionJobState = "queued";
  let stage: ProductionRunStage = "approved";

  if (totalClips > 0 && completedClips === totalClips) {
    status = "processing";
    stage = "assembling";
  } else if (reconcilingClips > 0) {
    status = "needs_reconciliation";
    stage = "needs_reconciliation";
  } else if (retryingClips > 0) {
    status = "retrying";
    stage = "generating_clips";
  } else if (processingClips > 0) {
    status = "processing";
    stage = "generating_clips";
  } else if (failedClips > 0) {
    status = "failed";
    stage = "failed";
  }

  // Reserve 0..80% for clip generation & archival, 80..100% for subtitle/audio/FFmpeg assembly
  const clipPct =
    totalClips > 0
      ? Math.round(((completedClips + processingClips * 0.35) / totalClips) * 80)
      : 0;

  return {
    totalClips,
    completedClips,
    failedClips,
    reconcilingClips,
    processingClips,
    status,
    stage,
    progress: Math.max(0, Math.min(80, clipPct)),
    actualCostUsd: roundUsd(actualCostUsd),
    actualCostIdr: roundIdr(actualCostIdr),
  };
}

/**
 * Persistent Phase 4 Anime Production Orchestrator.
 *
 * Orchestrates Stage 5 → 6 → 7 asynchronously via Supabase-backed state so long-running
 * rendering NEVER executes inside a Vercel Serverless Function request:
 *   - Enforces persistent 5-gate Stage 5 Production Approval on the server.
 *   - Enforces `PAID_VIDEO_GENERATION_ENABLED` & `PAID_VOICE_GENERATION_ENABLED` on the server.
 *   - Delegates all video submit/poll/download strictly to Phase 3 `VideoProviderRouter`.
 *   - Never re-submits completed clips or `needs_reconciliation` clips.
 *   - Immediately archives Kiosapi.id MP4 clips to private Supabase Storage before expiry.
 *   - Enqueues `video_assembly` & `teaser_assembly` jobs for the separate local modular FFmpeg worker.
 */
export class ProductionOrchestrator {
  private readonly store: ProductionStore;
  private readonly videoRouter: ProductionOrchestratorOptions["videoRouter"];
  private readonly storage: ProductionStoragePort;
  private readonly allowPaidVideoGeneration: boolean;
  private readonly allowPaidVoiceGeneration: boolean;
  private readonly now: () => Date;

  constructor(options: ProductionOrchestratorOptions) {
    this.store = options.store;
    this.videoRouter = options.videoRouter;
    this.storage = options.storage;
    this.allowPaidVideoGeneration =
      options.allowPaidVideoGeneration ?? PAID_VIDEO_GENERATION_ENABLED;
    this.allowPaidVoiceGeneration =
      options.allowPaidVoiceGeneration ?? PAID_VOICE_GENERATION_ENABLED;
    this.now = options.now ?? (() => new Date());
  }

  private async logCompletedRunGuard(
    ownerId: string,
    run: ProductionRunRecord,
    event: string,
    details: Record<string, unknown> = {}
  ): Promise<void> {
    if (!this.store.recordOperationalLog) return;
    try {
      await this.store.recordOperationalLog({
        ownerId,
        projectId: run.projectId,
        productionJobId: run.parentJobId,
        endpoint: `orchestrator.${event}`,
        message: `Completed Run Protection skipped '${event}' on completed run '${run.id}'.`,
        metadata: {
          event,
          productionRunId: run.id,
          status: run.status,
          completedAt: run.completedAt,
          finalVideoAssetId: run.finalVideoAssetId,
          ...details,
        },
      });
    } catch {
      // Operational diagnostics must never mask primary guard behavior.
    }
  }

  /**
   * Persists verified owner's Stage 5 Production Approval Gate (5 checkpoints required).
   * Strictly NEVER turns on paid generation flags!
   */
  async recordStage5Approval(
    ownerId: string,
    input: ProductionApprovalGateInput,
    voiceReadiness?: { ready: boolean; missingSpeakers: string[] }
  ): Promise<ProductionApprovalRecord> {
    const check = validateProductionApprovalGate(input, voiceReadiness);
    if (!check.approved) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Production Approval Gate incomplete. Missing required approvals: ${check.missingGates.join(", ")}.`,
      });
    }

    const nowIso = this.now().toISOString();
    const record = await this.store.saveStage5Approval(ownerId, input, nowIso);

    if (input.productionRunId) {
      const existingRun = await this.store.getRunById(ownerId, input.productionRunId);
      if (existingRun) {
        if (existingRun.status === "completed") {
          await this.logCompletedRunGuard(
            ownerId,
            existingRun,
            "completed_run_approval_attach_skipped",
            { approvalId: record.id }
          );
        } else {
          await this.store.updateRun(ownerId, existingRun.id, {
            approvalId: record.id,
            stage: existingRun.stage === "planning" ? "approved" : existingRun.stage,
          });
        }
      }
    }

    return record;
  }

  /**
   * Verifies on the server that the project has an active, persisted, complete 5-gate Stage 5 approval.
   */
  async assertServerApprovalGate(
    ownerId: string,
    projectId: string
  ): Promise<ProductionApprovalRecord> {
    const approval = await this.store.getLatestStage5Approval(ownerId, projectId);
    if (!approval || approval.status !== "approved") {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message:
          "Server Approval Gate rejected: verified Stage 5 Production Approval is required before starting production.",
      });
    }

    const check = validateProductionApprovalGate(approval);
    if (!check.approved) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Server Approval Gate rejected: persisted approval is missing gates (${check.missingGates.join(", ")}).`,
      });
    }

    return approval;
  }

  /**
   * Creates (or idempotently retrieves) a planned parent production run, its 4–12s dual-provider
   * clip plans, its initial persistent 6-track timeline, and its parent `production_jobs` record.
   * Performs ZERO paid API calls.
   */
  async createPlannedRun(
    ownerId: string,
    input: CreatePlannedRunInput
  ): Promise<{
    run: ProductionRunRecord;
    clips: ProductionClipRecord[];
    timeline: ProductionTimelineRecord;
    created: boolean;
  }> {
    const plan = planEpisodeClips({
      runKey: input.runKey,
      targetDurationSeconds: input.targetDurationSeconds,
      exportResolution: input.exportResolution,
      generationResolution: input.generationResolution,
      aspectRatio: input.aspectRatio,
      preferredClipSeconds: input.preferredClipSeconds,
      scenes: input.scenes,
    });

    const estimate = estimatePhase4ProductionCosts({
      clips: plan.clips,
      exportResolution: input.exportResolution,
      generationResolution: plan.generationResolution,
      audioMode: input.audioMode,
    });

    const idempotencyKey = `prod-run:${input.projectId}:${input.runKey.trim()}`;
    const approval = await this.store.getLatestStage5Approval(ownerId, input.projectId);
    const approvalValid =
      approval && approval.status === "approved"
        ? validateProductionApprovalGate(approval).approved
        : false;

    const { run, clips, created } = await this.store.createRunWithClips(
      {
        userId: ownerId,
        projectId: input.projectId,
        episodeId: input.episodeId ?? null,
        approvalId: approvalValid && approval ? approval.id : null,
        idempotencyKey,
        title: input.title.trim(),
        storySummary: input.storySummary.trim(),
        targetDurationSeconds: input.targetDurationSeconds,
        plannedDurationSeconds: plan.plannedDurationSeconds,
        exportResolution: input.exportResolution,
        nativeResolution: plan.nativeResolution,
        resolutionDisclosure: estimate.resolutionDisclosure,
        aspectRatio: input.aspectRatio,
        fps: PHASE4_DEFAULT_FPS,
        dialogueLanguage: input.dialogueLanguage,
        audioMode: input.audioMode,
        estimatedCostUsd: estimate.usd.subtotalUsd,
        estimatedCostIdr: estimate.idr.subtotalWhenFallbackActiveIdr,
        totalClips: plan.clips.length,
        isMockRun: Boolean(input.isMockRun),
      },
      plan.clips
    );

    // Ensure parent job record exists for queue traceability (never mutate an already-completed run)
    let finalRun = run;
    if (!run.parentJobId && run.status !== "completed") {
      const parent = await this.store.enqueueJob({
        userId: ownerId,
        projectId: run.projectId,
        episodeId: run.episodeId,
        approvalId: run.approvalId,
        productionRunId: run.id,
        jobType: "parent_production",
        idempotencyKey: `parent-job:${run.id}`,
        provider: "local_ffmpeg",
        status: "queued",
        progress: 0,
        requestPayload: {
          runId: run.id,
          totalClips: clips.length,
          exportResolution: run.exportResolution,
          nativeResolution: run.nativeResolution,
          aspectRatio: run.aspectRatio,
          ...(input.providerSnapshot
            ? {
                videoProvider: input.providerSnapshot.videoProvider,
                videoModel: input.providerSnapshot.videoModel,
                videoCurrency:
                  input.providerSnapshot.videoProvider === "kiosapi" ? "USD" : "IDR",
              }
            : {}),
          ...(input.informationalSelection
            ? { informationalSelection: input.informationalSelection }
            : {}),
          isMockRun: run.isMockRun,
        },
      });
      finalRun = await this.store.updateRun(ownerId, run.id, {
        parentJobId: parent.job.id,
        stage: approvalValid ? "approved" : "planning",
        ...(input.providerSnapshot && !run.diagnostics?.providerSnapshot
          ? {
              diagnostics: {
                ...(run.diagnostics ?? {}),
                providerSnapshot: input.providerSnapshot,
              },
            }
          : {}),
      });
    } else if (
      input.providerSnapshot &&
      finalRun.status !== "completed" &&
      !finalRun.diagnostics?.providerSnapshot
    ) {
      finalRun = await this.store.updateRun(ownerId, run.id, {
        diagnostics: {
          ...(finalRun.diagnostics ?? {}),
          providerSnapshot: input.providerSnapshot,
        },
      });
    }

    const existingTimeline = await this.store.getTimelineByRunId(ownerId, finalRun.id);
    const defaultTimeline = buildDefaultProductionTimeline({
      ownerId,
      productionRunId: finalRun.id,
      projectId: finalRun.projectId,
      clips,
      fps: finalRun.fps,
    });
    const timeline =
      existingTimeline ??
      (await this.store.saveTimeline({
        userId: ownerId,
        productionRunId: finalRun.id,
        projectId: finalRun.projectId,
        fps: defaultTimeline.fps,
        totalDurationMs: defaultTimeline.totalDurationMs,
        tracks: defaultTimeline.tracks,
        inspectorNotes: "",
      }));

    return { run: finalRun, clips, timeline, created };
  }

  /**
   * Dispatches video clip generation jobs via Phase 3 `VideoProviderRouter` with:
   *   - Server-side Stage 5 Approval Gate check
   *   - Server-side `PAID_VIDEO_GENERATION_ENABLED` & `PAID_VOICE_GENERATION_ENABLED` gate check
   *   - Skipping already-`completed` clips (resume without regenerating!)
   *   - Blocking duplicate submit for `processing` / `needs_reconciliation` clips
   *   - Optional `onlyFailed: true` for partial retry of failed clips only
   */
  async dispatchClips(
    ownerId: string,
    runId: string,
    options: {
      characterRegistry: CharacterReferenceSummary[];
      onlyFailed?: boolean;
      visualProfile?: ResolvedVisualProfileConfig | null;
      motionMode?: AnimeMotionMode | null;
      maxBudgetUsd?: number;
      maxBudgetIdr?: number;
      maxClipAttempts?: number;
      maxConsecutiveFailures?: number;
      stopOnCapExceeded?: boolean;
      stopOnReconciliation?: boolean;
      resolveReferenceSignedUrls?: (clip: ProductionClipRecord) => Promise<{
        lastFrameSignedUrl?: string | null;
        characterReferenceSignedUrls?: string[];
        singleFallbackImageBytes?: Uint8Array | null;
      }>;
    }
  ): Promise<{ run: ProductionRunRecord; outcomes: ClipDispatchOutcome[] }> {
    const run = await this.store.getRunById(ownerId, runId);
    if (!run) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Production run '${runId}' not found.`,
      });
    }

    // Completed runs are immutable terminal states: never reopen, retry, or revert status.
    if (run.status === "completed") {
      await this.logCompletedRunGuard(ownerId, run, "completed_run_dispatch_blocked", {
        onlyFailed: Boolean(options.onlyFailed),
      });
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Production run '${run.id}' is already completed and immutable (${run.completedAt ?? "terminal"}). Create a new production run with a new ID instead of dispatching or retrying a completed run.`,
      });
    }

    // 1. Server-side persistent Stage 5 Approval Gate
    const approval = await this.assertServerApprovalGate(ownerId, run.projectId);

    // 2. Server-side HARD PAID GENERATION BOUNDARY
    //    (Approval NEVER automatically enables paid generation!)
    if (!this.allowPaidVideoGeneration) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "UNSUPPORTED_CAPABILITY",
        retryable: false,
        message:
          "Paid video generation is disabled at the server execution boundary (PAID_VIDEO_GENERATION_ENABLED=false). Stage 5 approval is saved, and clip dispatch remains locked until paid video generation is explicitly enabled.",
      });
    }

    if (run.audioMode === "voice_bible_tts_mix" && !this.allowPaidVoiceGeneration) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "UNSUPPORTED_CAPABILITY",
        retryable: false,
        message:
          "Paid voice TTS generation is disabled at the server execution boundary (PAID_VOICE_GENERATION_ENABLED=false).",
      });
    }

    const nowIso = this.now().toISOString();
    await this.store.updateRun(ownerId, run.id, {
      approvalId: approval.id,
      status: options.onlyFailed ? "retrying" : "processing",
      stage: "generating_clips",
      startedAt: run.startedAt ?? nowIso,
      errorCode: null,
      errorMessage: null,
    });

    const clips = await this.store.listClipsForRun(ownerId, run.id);
    const outcomes: ClipDispatchOutcome[] = [];

    const maxClipAttempts = Math.max(
      1,
      options.maxClipAttempts ?? approval.maxClipAttempts ?? 3
    );
    const maxConsecutiveFailures = Math.max(
      1,
      options.maxConsecutiveFailures ?? approval.maxConsecutiveFailures ?? 3
    );
    const stopOnReconciliation =
      options.stopOnReconciliation ?? approval.stopOnReconciliation ?? false;

    // Track already-committed USD and IDR separately for cost reporting (never summed across currencies;
    // owner spending caps are removed so dispatch never halts on budget caps).
    let committedUsd = 0;
    let committedIdr = 0;
    for (const existing of clips) {
      if (existing.status === "completed" || existing.status === "processing") {
        if (existing.boundProvider === "kiosapi_id") {
          committedIdr += existing.actualCostIdr ?? existing.estimatedCostIdr;
        } else {
          committedUsd += existing.actualCostUsd ?? existing.estimatedCostUsd;
        }
      }
    }

    let consecutiveFailures = 0;
    let haltReason: string | null = null;
    let haltAction: "halted_stop_condition" | null = null;

    for (const clip of clips) {
      // NEVER regenerate completed clips!
      if (clip.status === "completed") {
        outcomes.push({
          clipId: clip.id,
          clipOrder: clip.clipOrder,
          action: "skipped_completed",
          provider: clip.boundProvider,
          fallbackTriggered: false,
          videoProviderJobId: clip.videoProviderJobId,
        });
        continue;
      }

      // Partial retry mode: strictly skip everything except failed clips
      if (options.onlyFailed && clip.status !== "failed") {
        outcomes.push({
          clipId: clip.id,
          clipOrder: clip.clipOrder,
          action:
            clip.status === "needs_reconciliation"
              ? "needs_reconciliation"
              : "deduplicated_in_flight",
          provider: clip.boundProvider,
          fallbackTriggered: false,
          videoProviderJobId: clip.videoProviderJobId,
        });
        continue;
      }

      // Ambiguous timeout state: NEVER submit a second provider job!
      if (clip.status === "needs_reconciliation") {
        outcomes.push({
          clipId: clip.id,
          clipOrder: clip.clipOrder,
          action: "needs_reconciliation",
          provider: clip.boundProvider,
          fallbackTriggered: false,
          videoProviderJobId: clip.videoProviderJobId,
        });
        if (stopOnReconciliation && !haltReason) {
          haltReason = `Stopped on clip #${clip.clipOrder} needing reconciliation.`;
          haltAction = "halted_stop_condition";
        }
        continue;
      }

      // Already in-flight with a provider job ID: deduplicate!
      if (clip.status === "processing" && clip.videoProviderJobId) {
        outcomes.push({
          clipId: clip.id,
          clipOrder: clip.clipOrder,
          action: "deduplicated_in_flight",
          provider: clip.boundProvider,
          fallbackTriggered: false,
          videoProviderJobId: clip.videoProviderJobId,
        });
        continue;
      }

      // Hard stop if a prior clip tripped a consecutive-failure or reconciliation stop condition
      if (haltReason && haltAction) {
        outcomes.push({
          clipId: clip.id,
          clipOrder: clip.clipOrder,
          action: haltAction,
          provider: clip.boundProvider,
          fallbackTriggered: false,
          videoProviderJobId: clip.videoProviderJobId,
          errorCode: "STOP_CONDITION_TRIGGERED",
          errorMessage: haltReason,
        });
        continue;
      }

      // Bounded retry guard: never retry a clip beyond maxClipAttempts
      if (clip.attemptCount >= maxClipAttempts) {
        outcomes.push({
          clipId: clip.id,
          clipOrder: clip.clipOrder,
          action: "max_attempts_reached",
          provider: clip.boundProvider,
          fallbackTriggered: false,
          videoProviderJobId: clip.videoProviderJobId,
          errorCode: "MAX_ATTEMPTS_REACHED",
          errorMessage: `Clip #${clip.clipOrder} reached bounded retry limit (${clip.attemptCount}/${maxClipAttempts}).`,
        });
        continue;
      }

      const providerState = await this.videoRouter.getProviderState(ownerId);
      const runProviderSnapshot = parsePersistedProviderSnapshot(
        run.diagnostics?.providerSnapshot
      );
      const targetProvider: VideoProviderId =
        clip.boundProvider ??
        runProviderSnapshot?.videoProvider ??
        providerState.activeProvider;
      const targetModelId =
        runProviderSnapshot && runProviderSnapshot.videoProvider === targetProvider
          ? runProviderSnapshot.videoModel
          : undefined;

      // Owner spending is unlimited (no per-job, monthly, or per-run spending cap halts).
      // Cost tracking, idempotency, bounded retries, and reconciliation remain active.

      // Failed clips get an attempt-scoped dispatch key so bounded retries can execute
      // without regenerating completed/in-flight/reconciliation clips.
      const dispatchIdempotencyKey =
        clip.status === "failed" && clip.attemptCount > 0
          ? `${clip.idempotencyKey}:retry-${clip.attemptCount + 1}`
          : clip.idempotencyKey;

      const childJobRes = await this.store.enqueueJob({
        userId: ownerId,
        projectId: run.projectId,
        episodeId: run.episodeId,
        sceneId: clip.sceneId,
        approvalId: approval.id,
        parentJobId: run.parentJobId,
        productionRunId: run.id,
        clipIndex: clip.clipOrder,
        jobType: "clip_video",
        idempotencyKey: `child-clip:${dispatchIdempotencyKey}`,
        provider: targetProvider,
        status: options.onlyFailed ? "retrying" : "processing",
        progress: 10,
        maxAttempts: maxClipAttempts,
        requestPayload: {
          clipId: clip.id,
          clipOrder: clip.clipOrder,
          durationSeconds: clip.durationSeconds,
          continuityMode: clip.continuityMode,
          attemptNumber: clip.attemptCount + 1,
          videoProvider: targetProvider,
          videoModel:
            targetModelId ??
            (targetProvider === "kiosapi" ? "MiniMax-H3" : "minimax/h3"),
        },
      });

      const refMedia = options.resolveReferenceSignedUrls
        ? await options.resolveReferenceSignedUrls(clip)
        : {};

      const plannedShape: PlannedClipSpec = {
        clipOrder: clip.clipOrder,
        sceneId: clip.sceneId ?? run.projectId,
        sceneNumber: clip.clipOrder,
        sceneTitle: clip.sceneTitle,
        idempotencyKey: dispatchIdempotencyKey,
        durationSeconds: clip.durationSeconds,
        startOffsetSeconds: 0,
        endOffsetSeconds: clip.durationSeconds,
        promptVisual: clip.promptVisual,
        cameraDirection: clip.cameraDirection,
        environmentLock: clip.environmentLock,
        continuityMode: clip.continuityMode,
        continuityFromClipOrder: clip.continuityFromClipId ? clip.clipOrder - 1 : null,
        characterSlugs: clip.characterSlugs,
        referenceImagePaths: clip.referenceImagePaths,
        dialogueCues: clip.dialogueCues,
        audioDirection: clip.audioDirection,
        subtitleDirection: clip.subtitleDirection,
        estimatedCostUsd: clip.estimatedCostUsd,
        estimatedCostIdr: clip.estimatedCostIdr,
      };

      const shouldGenerateNativeAudio =
        run.audioMode === "voice_bible_tts_mix"
          ? false
          : (clip.audioDirection?.nativeAudioEnabled ?? true);

      const unifiedInput = buildProviderAwareVideoInput({
        targetProvider,
        clip: plannedShape,
        registry: options.characterRegistry,
        nativeResolution: run.nativeResolution,
        aspectRatio: run.aspectRatio,
        generateAudio: shouldGenerateNativeAudio,
        projectId: run.projectId,
        productionJobId: childJobRes.job.id,
        lastFrameSignedUrl: refMedia.lastFrameSignedUrl ?? null,
        characterReferenceSignedUrls: refMedia.characterReferenceSignedUrls ?? [],
        singleFallbackImageBytes: refMedia.singleFallbackImageBytes ?? null,
        visualProfile: options.visualProfile ?? null,
        motionMode: options.motionMode ?? null,
      });

      try {
        const submitted = await this.videoRouter.submitVideoJob(ownerId, {
          ...unifiedInput,
          selectedProvider: targetProvider,
          ...(targetModelId ? { selectedModelId: targetModelId } : {}),
        });

        if (submitted.reconciliationRequired) {
          await this.store.updateClip(ownerId, clip.id, {
            status: "needs_reconciliation",
            childJobId: childJobRes.job.id,
            videoProviderJobId: submitted.job.id,
            boundProvider: clip.boundProvider ?? submitted.job.provider,
            errorCode: "RECONCILIATION_REQUIRED",
            errorMessage: "Submission outcome uncertain; reconcile before retrying.",
          });
          await this.store.updateJob(ownerId, childJobRes.job.id, {
            status: "needs_reconciliation",
            videoProviderJobId: submitted.job.id,
          });
          outcomes.push({
            clipId: clip.id,
            clipOrder: clip.clipOrder,
            action: "needs_reconciliation",
            provider: submitted.job.provider,
            modelId: submitted.job.modelId,
            fallbackTriggered: submitted.fallbackTriggered,
            videoProviderJobId: submitted.job.id,
          });
          if (stopOnReconciliation) {
            haltReason = `Stopped on clip #${clip.clipOrder} needing reconciliation.`;
            haltAction = "halted_stop_condition";
          }
          continue;
        }

        consecutiveFailures = 0;
        if (!submitted.deduplicated) {
          if (submitted.job.provider === "kiosapi_id") {
            committedIdr = roundIdr(committedIdr + clip.estimatedCostIdr);
          } else {
            committedUsd = roundUsd(committedUsd + clip.estimatedCostUsd);
          }
        }

        await this.store.updateClip(ownerId, clip.id, {
          status: "processing",
          childJobId: childJobRes.job.id,
          videoProviderJobId: submitted.job.id,
          boundProvider: clip.boundProvider ?? submitted.job.provider,
          attemptCount: clip.attemptCount + (submitted.deduplicated ? 0 : 1),
          errorCode: null,
          errorMessage: null,
        });
        await this.store.updateJob(ownerId, childJobRes.job.id, {
          status: "processing",
          progress: 25,
          videoProviderJobId: submitted.job.id,
          attemptCount: childJobRes.job.attemptCount + (submitted.deduplicated ? 0 : 1),
        });

        outcomes.push({
          clipId: clip.id,
          clipOrder: clip.clipOrder,
          action: submitted.deduplicated ? "deduplicated_in_flight" : "submitted",
          provider: submitted.job.provider,
          modelId: submitted.job.modelId,
          fallbackTriggered: submitted.fallbackTriggered,
          videoProviderJobId: submitted.job.id,
        });
      } catch (err) {
        const providerErr =
          err instanceof ProviderError
            ? err
            : new ProviderError({
                provider: targetProvider,
                code: "UNKNOWN_ERROR",
                retryable: false,
                message: err instanceof Error ? err.message : "Clip dispatch failed",
              });

        const needsReconcile =
          providerErr.code === "TIMEOUT" || providerErr.code === "NETWORK_ERROR";
        const nextStatus: ProductionJobState = needsReconcile
          ? "needs_reconciliation"
          : "failed";

        consecutiveFailures += 1;

        await this.store.updateClip(ownerId, clip.id, {
          status: nextStatus,
          childJobId: childJobRes.job.id,
          attemptCount: clip.attemptCount + 1,
          errorCode: providerErr.code,
          errorMessage: providerErr.message,
        });
        await this.store.updateJob(ownerId, childJobRes.job.id, {
          status: nextStatus,
          errorCode: providerErr.code,
          errorMessage: providerErr.message,
          attemptCount: childJobRes.job.attemptCount + 1,
        });

        outcomes.push({
          clipId: clip.id,
          clipOrder: clip.clipOrder,
          action: needsReconcile ? "needs_reconciliation" : "failed",
          provider: clip.boundProvider ?? targetProvider,
          modelId:
            targetModelId ??
            ((clip.boundProvider ?? targetProvider) === "kiosapi"
              ? "MiniMax-H3"
              : "minimax/h3"),
          fallbackTriggered: false,
          videoProviderJobId: clip.videoProviderJobId,
          errorCode: providerErr.code,
          errorMessage: providerErr.message,
        });

        if (needsReconcile && stopOnReconciliation) {
          haltReason = `Stopped on clip #${clip.clipOrder} needing reconciliation (${providerErr.code}).`;
          haltAction = "halted_stop_condition";
        } else if (consecutiveFailures >= maxConsecutiveFailures) {
          haltReason = `Halted dispatch after ${consecutiveFailures} consecutive clip failure(s).`;
          haltAction = "halted_stop_condition";
        }
      }
    }

    const latestRun = await this.store.getRunById(ownerId, run.id);
    if (latestRun?.status === "completed") {
      await this.logCompletedRunGuard(
        ownerId,
        latestRun,
        "completed_run_post_dispatch_rollup_skipped"
      );
      return { run: latestRun, outcomes };
    }

    const refreshedClips = await this.store.listClipsForRun(ownerId, run.id);
    const rollup = computeRunProgressRollup(refreshedClips);
    const updatedRun = await this.store.updateRun(ownerId, run.id, {
      completedClips: rollup.completedClips,
      failedClips: rollup.failedClips,
      reconcilingClips: rollup.reconcilingClips,
      status: rollup.status,
      stage: rollup.stage,
      progress: rollup.progress,
      actualCostUsd: run.isMockRun ? 0 : rollup.actualCostUsd,
      actualCostIdr: run.isMockRun ? 0 : rollup.actualCostIdr,
      diagnostics: haltReason
        ? {
            ...(run.diagnostics ?? {}),
            haltReason,
            haltAction,
            committedUsd,
            committedIdr,
            maxClipAttempts,
            maxConsecutiveFailures,
          }
        : run.diagnostics,
    });

    return { run: updatedRun, outcomes };
  }

  /**
   * Polls an in-flight clip via its ORIGINATING provider (through Phase 3 `VideoProviderRouter`)
   * and immediately archives completed MP4 bytes into private Supabase Storage (`clips` bucket)
   * BEFORE temporary provider assets (especially Kiosapi.id) expire!
   */
  async pollAndArchiveClip(
    ownerId: string,
    runId: string,
    clipId: string
  ): Promise<{
    clip: ProductionClipRecord;
    run: ProductionRunRecord;
    archivedAsset: VideoAssetRecord | null;
    providerUsed: VideoProviderId | null;
  }> {
    const run = await this.store.getRunById(ownerId, runId);
    if (!run) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Production run '${runId}' not found.`,
      });
    }

    const clips = await this.store.listClipsForRun(ownerId, runId);
    const clip = clips.find((c) => c.id === clipId);
    if (!clip) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Clip '${clipId}' not found on run '${runId}'.`,
      });
    }

    // Stale poll on an already-completed run is harmless and never reverts terminal run status.
    if (run.status === "completed") {
      await this.logCompletedRunGuard(ownerId, run, "completed_run_late_clip_poll_ignored", {
        clipId: clip.id,
        clipOrder: clip.clipOrder,
      });
      const existingAsset = clip.videoAssetId
        ? await this.store.getVideoAssetById(ownerId, clip.videoAssetId)
        : null;
      return {
        clip,
        run,
        archivedAsset: existingAsset,
        providerUsed: clip.boundProvider,
      };
    }

    // Completed & archived clip: idempotent return with ZERO upstream calls
    if (clip.status === "completed" && clip.storagePath) {
      const existingAsset = clip.videoAssetId
        ? await this.store.getVideoAssetById(ownerId, clip.videoAssetId)
        : null;
      return {
        clip,
        run,
        archivedAsset: existingAsset,
        providerUsed: clip.boundProvider,
      };
    }

    if (!clip.videoProviderJobId) {
      throw new ProviderError({
        provider: clip.boundProvider ?? "kiosapi",
        code: "TASK_NOT_READY",
        retryable: false,
        message: `Clip #${clip.clipOrder} does not have a bound video_provider_job_id yet.`,
      });
    }

    const poll = await this.videoRouter.pollVideoJob(ownerId, clip.videoProviderJobId);
    let updatedClip = clip;
    let archivedAsset: VideoAssetRecord | null = null;

    if (poll.job.status === "completed") {
      // Download STRICTLY from originating provider and archive immediately into private Storage!
      const downloaded = await this.videoRouter.downloadVideoJob(
        ownerId,
        clip.videoProviderJobId
      );
      const storagePath = buildClipArchivePath({
        ownerId,
        runId: run.id,
        clipOrder: clip.clipOrder,
        provider: downloaded.providerUsed,
      });

      const uploaded = await this.storage.upload({
        ownerId,
        bucket: "clips",
        path: storagePath,
        bytes: downloaded.bytes,
        contentType: downloaded.contentType || "video/mp4",
        upsert: true,
      });

      const nowIso = this.now().toISOString();
      archivedAsset = await this.store.recordVideoAsset({
        userId: ownerId,
        projectId: run.projectId,
        episodeId: run.episodeId,
        sceneId: clip.sceneId,
        productionJobId: clip.childJobId,
        videoProviderJobId: clip.videoProviderJobId,
        assetType: "raw_clip",
        sourceProvider: downloaded.providerUsed,
        storageBucket: "clips",
        storagePath: uploaded.path,
        nativeResolution: run.nativeResolution,
        exportResolution: run.exportResolution,
        resolutionDisclosure: run.resolutionDisclosure,
        aspectRatio: run.aspectRatio,
        fps: run.fps,
        durationSeconds: clip.durationSeconds,
        fileSizeBytes: uploaded.byteLength,
        hasNativeAudio: clip.audioDirection?.nativeAudioEnabled ?? true,
        brandingApplied: false,
        sourceExpiresAt: null,
        archivedAt: nowIso,
        sha256Checksum: uploaded.sha256Checksum,
      });

      // Strictly separate USD (kiosapi) vs IDR (kiosapi_id) and never assign actual cost to mock runs
      const actualUsd =
        !run.isMockRun && downloaded.providerUsed === "kiosapi"
          ? (poll.job.actualCost ?? poll.job.estimatedCost)
          : null;
      const actualIdr =
        !run.isMockRun && downloaded.providerUsed === "kiosapi_id"
          ? (poll.job.actualCost ?? poll.job.estimatedCost)
          : null;

      updatedClip = await this.store.updateClip(ownerId, clip.id, {
        status: "completed",
        boundProvider: clip.boundProvider ?? downloaded.providerUsed,
        videoAssetId: archivedAsset.id,
        storagePath: uploaded.path,
        archivedFromSecondary: downloaded.providerUsed === "kiosapi_id",
        actualCostUsd: actualUsd,
        actualCostIdr: actualIdr,
        errorCode: null,
        errorMessage: null,
        completedAt: nowIso,
      });

      if (clip.childJobId) {
        await this.store.updateJob(ownerId, clip.childJobId, {
          status: "completed",
          progress: 100,
          resultPayload: {
            videoAssetId: archivedAsset.id,
            storagePath: uploaded.path,
            sha256Checksum: uploaded.sha256Checksum,
            archivedFromSecondary: downloaded.providerUsed === "kiosapi_id",
          },
          completedAt: nowIso,
        });
      }
    } else if (poll.job.status === "failed") {
      updatedClip = await this.store.updateClip(ownerId, clip.id, {
        status: "failed",
        errorCode: poll.job.errorCode ?? "TASK_FAILED",
        errorMessage: poll.job.errorMessage ?? "Upstream video task failed.",
      });
      if (clip.childJobId) {
        await this.store.updateJob(ownerId, clip.childJobId, {
          status: "failed",
          errorCode: updatedClip.errorCode,
          errorMessage: updatedClip.errorMessage,
        });
      }
    }

    const latestRun = await this.store.getRunById(ownerId, run.id);
    if (latestRun?.status === "completed") {
      await this.logCompletedRunGuard(
        ownerId,
        latestRun,
        "completed_run_late_poll_rollup_skipped",
        { clipId: clip.id }
      );
      return {
        clip: updatedClip,
        run: latestRun,
        archivedAsset,
        providerUsed: poll.providerUsed,
      };
    }

    const refreshed = await this.store.listClipsForRun(ownerId, run.id);
    const rollup = computeRunProgressRollup(refreshed);
    const updatedRun = await this.store.updateRun(ownerId, run.id, {
      completedClips: rollup.completedClips,
      failedClips: rollup.failedClips,
      reconcilingClips: rollup.reconcilingClips,
      status: rollup.status,
      stage: rollup.stage,
      progress: rollup.progress,
      actualCostUsd: run.isMockRun ? 0 : rollup.actualCostUsd,
      actualCostIdr: run.isMockRun ? 0 : rollup.actualCostIdr,
    });

    return {
      clip: updatedClip,
      run: updatedRun,
      archivedAsset,
      providerUsed: poll.providerUsed,
    };
  }

  /**
   * Polls every in-flight clip of a run (asynchronous task polling) and archives completed MP4s.
   *
   * - Only touches clips that already have a bound `video_provider_job_id` (i.e. already submitted
   *   and already billed/reserved); it NEVER submits a new task, so it cannot create a new charge.
   * - `needs_reconciliation` clips are skipped (they require the explicit reconcile flow).
   * - Completed + archived clips are skipped with ZERO upstream calls.
   * - A failure on one clip is isolated and reported; the rest of the batch still proceeds.
   */
  async pollInFlightClips(
    ownerId: string,
    runId: string,
    options?: { maxClips?: number }
  ): Promise<{
    runId: string;
    polled: number;
    completed: number;
    stillRunning: number;
    failed: number;
    allClipsCompleted: boolean;
    readyForAssembly: boolean;
    clips: Array<{
      clipId: string;
      clipOrder: number;
      status: ProductionClipRecord["status"];
      archived: boolean;
      errorCode: string | null;
      pollError: string | null;
    }>;
  }> {
    const run = await this.store.getRunById(ownerId, runId);
    if (!run) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Production run '${runId}' not found.`,
      });
    }

    if (run.status === "completed") {
      const existingClips = [...(await this.store.listClipsForRun(ownerId, run.id))].sort(
        (a, b) => a.clipOrder - b.clipOrder
      );
      const staleInFlightCount = existingClips.filter(
        (c) => c.status === "processing" || c.status === "retrying"
      ).length;
      if (staleInFlightCount > 0) {
        await this.logCompletedRunGuard(ownerId, run, "completed_run_stale_batch_poll_ignored", {
          staleInFlightCount,
        });
      }
      const completedList = existingClips.filter(
        (c) => c.status === "completed" && Boolean(c.storagePath)
      );
      const failedList = existingClips.filter((c) => c.status === "failed");
      return {
        runId: run.id,
        polled: 0,
        completed: completedList.length,
        stillRunning: 0,
        failed: failedList.length,
        allClipsCompleted:
          existingClips.length > 0 && completedList.length === existingClips.length,
        readyForAssembly: false,
        clips: existingClips.map((c) => ({
          clipId: c.id,
          clipOrder: c.clipOrder,
          status: c.status,
          archived: c.status === "completed" && Boolean(c.storagePath),
          errorCode: c.errorCode ?? null,
          pollError: null,
        })),
      };
    }

    const maxClips = Math.max(1, Math.min(options?.maxClips ?? 12, 24));
    const before = await this.store.listClipsForRun(ownerId, run.id);
    const targets = before
      .filter(
        (c) =>
          Boolean(c.videoProviderJobId) &&
          (c.status === "processing" || c.status === "retrying")
      )
      .sort((a, b) => a.clipOrder - b.clipOrder)
      .slice(0, maxClips);

    const pollErrors = new Map<string, string>();
    for (const target of targets) {
      try {
        await this.pollAndArchiveClip(ownerId, run.id, target.id);
      } catch (err) {
        pollErrors.set(
          target.id,
          err instanceof Error ? err.message.slice(0, 240) : "Polling failed."
        );
      }
    }

    const after = await this.store.listClipsForRun(ownerId, run.id);
    const sorted = [...after].sort((a, b) => a.clipOrder - b.clipOrder);
    const completed = sorted.filter((c) => c.status === "completed" && Boolean(c.storagePath));
    const failed = sorted.filter((c) => c.status === "failed");
    const stillRunning = sorted.filter(
      (c) => c.status === "processing" || c.status === "retrying" || c.status === "queued"
    );
    const allClipsCompleted = sorted.length > 0 && completed.length === sorted.length;

    return {
      runId: run.id,
      polled: targets.length,
      completed: completed.length,
      stillRunning: stillRunning.length,
      failed: failed.length,
      allClipsCompleted,
      readyForAssembly: allClipsCompleted,
      clips: sorted.map((c) => ({
        clipId: c.id,
        clipOrder: c.clipOrder,
        status: c.status,
        archived: c.status === "completed" && Boolean(c.storagePath),
        errorCode: c.errorCode ?? null,
        pollError: pollErrors.get(c.id) ?? null,
      })),
    };
  }

  /**
   * Enqueues the `video_assembly` job for the separate local modular FFmpeg worker
   * (never runs FFmpeg inside Vercel HTTP handlers!).
   *
   * Subtitles are STRICTLY OFF by default (`includeSubtitles: false`).
   * Only when the owner explicitly passes `includeSubtitles: true` will `.ass` subtitles
   * be generated, uploaded to private `subtitles` bucket, and burned into the final video.
   * Existing historical subtitle files/records are NEVER deleted.
   */
  async prepareSubtitlesAndEnqueueAssembly(
    ownerId: string,
    runId: string,
    options?: {
      audioPaths?: AssemblyAudioPathPayload[];
      framingMode?: "pad" | "crop_fill";
      includeNativeClipAudio?: boolean;
      nativeAudioVolume?: number;
      /** Explicit owner opt-in to generate & burn `.ass` subtitles. STRICTLY `false` by default! */
      includeSubtitles?: boolean;
      visualProfile?: ResolvedVisualProfileConfig | null;
      motionConfig?: Partial<AnimeMotionConfig> | null;
      informationalSelection?: InformationalContentSelection | null;
    }
  ): Promise<{
    run: ProductionRunRecord;
    subtitlesEnabled: boolean;
    subtitleStoragePath: string | null;
    subtitleCueCount: number;
    assemblyJob: PersistedProductionJobRecord;
    created: boolean;
  }> {
    const includeSubtitles = options?.includeSubtitles === true;
    const run = await this.store.getRunById(ownerId, runId);
    if (!run) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Production run '${runId}' not found.`,
      });
    }

    if (run.status === "completed") {
      const existingAssemblyJob = this.store.getJobByIdempotencyKey
        ? await this.store.getJobByIdempotencyKey(ownerId, `assembly:${run.id}:v1`)
        : null;
      if (existingAssemblyJob) {
        await this.logCompletedRunGuard(ownerId, run, "completed_run_late_assemble_ignored", {
          assemblyJobId: existingAssemblyJob.id,
          assemblyJobStatus: existingAssemblyJob.status,
        });
        return {
          run,
          subtitlesEnabled: includeSubtitles,
          subtitleStoragePath: includeSubtitles
            ? `${ownerId}/runs/${run.id}/subtitles-${run.dialogueLanguage}.ass`
            : null,
          subtitleCueCount: 0,
          assemblyJob: existingAssemblyJob,
          created: false,
        };
      }
      await this.logCompletedRunGuard(ownerId, run, "completed_run_late_assemble_blocked");
      throw new ProviderError({
        provider: "ffmpeg",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Production run '${run.id}' is already completed and immutable. Create a new production run with a new ID for further production work.`,
      });
    }

    const clips = await this.store.listClipsForRun(ownerId, run.id);
    const incomplete = clips.filter((c) => c.status !== "completed" || !c.storagePath);
    if (clips.length === 0 || incomplete.length > 0) {
      throw new ProviderError({
        provider: "ffmpeg",
        code: "TASK_NOT_READY",
        retryable: false,
        message: `Cannot enqueue assembly: ${incomplete.length} clip(s) are not completed and archived in private Storage yet.`,
      });
    }
    if (run.totalClips > 0 && clips.length < run.totalClips) {
      throw new ProviderError({
        provider: "ffmpeg",
        code: "TASK_NOT_READY",
        retryable: false,
        message: `Cannot enqueue assembly: only ${clips.length}/${run.totalClips} planned clips exist for run '${run.id}'.`,
      });
    }
    const seenOrders = new Set<number>();
    for (const clip of clips) {
      if (seenOrders.has(clip.clipOrder)) {
        throw new ProviderError({
          provider: "ffmpeg",
          code: "VALIDATION_ERROR",
          retryable: false,
          message: `Cannot enqueue assembly: duplicate clipOrder ${clip.clipOrder} detected on run '${run.id}'.`,
        });
      }
      seenOrders.add(clip.clipOrder);
    }

    let uploadedSubPath: string | null = null;
    let subtitleCueCount = 0;
    let subRowId: string | null = null;

    if (includeSubtitles) {
      // Offset calculation for global subtitle alignment (ONLY on explicit owner opt-in!)
      let cursor = 0;
      const offsetClips = [...clips]
        .sort((a, b) => a.clipOrder - b.clipOrder)
        .map((c) => {
          const entry = {
            startOffsetSeconds: cursor,
            durationSeconds: c.durationSeconds,
            dialogueCues: c.dialogueCues,
          };
          cursor += c.durationSeconds;
          return entry;
        });

      const cues = extractGlobalSubtitleCuesFromClips(offsetClips, run.dialogueLanguage);
      const generated = generateAnimeAssSubtitle({
        ownerId,
        runId: run.id,
        title: run.title,
        language: run.dialogueLanguage,
        aspectRatio: run.aspectRatio,
        cues,
      });

      const uploadedSub = await this.storage.upload({
        ownerId,
        bucket: "subtitles",
        path: generated.suggestedStoragePath,
        bytes: new Uint8Array(Buffer.from(generated.content, "utf8")),
        contentType: "text/plain; charset=utf-8",
        upsert: true,
      });

      const subRow = await this.store.saveSubtitleMetadata({
        userId: ownerId,
        projectId: run.projectId,
        episodeId: run.episodeId,
        productionRunId: run.id,
        language: run.dialogueLanguage,
        storagePath: uploadedSub.path,
        cueCount: generated.cueCount,
        cuesJson: generated.cues,
        styleConfig: {
          stylePreset: generated.stylePreset,
          playResX: generated.playResX,
          playResY: generated.playResY,
          aspectRatio: generated.aspectRatio,
        },
      });
      uploadedSubPath = uploadedSub.path;
      subtitleCueCount = generated.cueCount;
      subRowId = subRow.id;
    }

    const validAudioPaths = (options?.audioPaths ?? []).filter((a) => {
      if (!a || a.muted || typeof a.path !== "string" || a.path.trim().length === 0) {
        return false;
      }
      // In `minimax_h3_native` mode, MiniMax-H3 already renders synchronized dialogue + BGM + SFX
      // directly inside each clip. Strictly exclude external Voice Studio `voice` tracks so they
      // NEVER double-voice over native audio (and are never accidentally cleaned up).
      if (run.audioMode === "minimax_h3_native" && a.kind === "voice") {
        return false;
      }
      return true;
    });
    const hasExternalVoiceTrack = validAudioPaths.some((a) => a.kind === "voice");
    // In `voice_bible_tts_mix` mode with external Grok TTS voice tracks, mute native clip audio
    // by default so garbled/mismatched MiniMax-H3 speech NEVER bleeds underneath clean Grok TTS!
    const defaultIncludeNativeAudio =
      run.audioMode === "voice_bible_tts_mix" && hasExternalVoiceTrack ? false : true;
    const defaultNativeVol =
      run.audioMode === "voice_bible_tts_mix" && hasExternalVoiceTrack ? 0 : 1.0;

    let clipCursorSec = 0;
    const sortedForAssembly = [...clips]
      .sort((a, b) => a.clipOrder - b.clipOrder)
      .map((c) => {
        const entry = {
          clipOrder: c.clipOrder,
          startOffsetSeconds: clipCursorSec,
          durationSeconds: c.durationSeconds,
          dialogueCues: c.dialogueCues ?? [],
          sceneTitle: c.sceneTitle,
          promptVisual: c.promptVisual,
        };
        clipCursorSec += c.durationSeconds;
        return entry;
      });
    const intentionalPauseWindows =
      extractIntentionalPauseWindowsFromClips(sortedForAssembly);

    const assemblyProviderSnapshot = parsePersistedProviderSnapshot(
      run.diagnostics?.providerSnapshot
    );
    const assemblyJobRes = await this.store.enqueueJob({
      userId: ownerId,
      projectId: run.projectId,
      episodeId: run.episodeId,
      approvalId: run.approvalId,
      parentJobId: run.parentJobId,
      productionRunId: run.id,
      jobType: "video_assembly",
      idempotencyKey: `assembly:${run.id}:v1`,
      provider: "local_ffmpeg",
      status: "queued",
      progress: 0,
      maxAttempts: 3,
      requestPayload: {
        runId: run.id,
        projectId: run.projectId,
        episodeId: run.episodeId,
        title: run.title,
        audioMode: run.audioMode,
        ...(assemblyProviderSnapshot
          ? {
              videoProvider: assemblyProviderSnapshot.videoProvider,
              videoModel: assemblyProviderSnapshot.videoModel,
            }
          : {}),
        clipPaths: clips
          .sort((a, b) => a.clipOrder - b.clipOrder)
          .map((c) => {
            const dialogueWordCount = (c.dialogueCues ?? []).reduce(
              (sum, cue) =>
                sum + (cue.text ? cue.text.trim().split(/\s+/).filter(Boolean).length : 0),
              0
            );
            return {
              clipOrder: c.clipOrder,
              bucket: c.storageBucket,
              path: c.storagePath!,
              durationSeconds: c.durationSeconds,
              cameraDirection: c.cameraDirection,
              promptVisual: c.promptVisual,
              hasSpokenDialogue: dialogueWordCount > 0,
              dialogueWordCount,
            };
          }),
        audioPaths: validAudioPaths,
        includeSubtitles,
        subtitleBucket: includeSubtitles ? "subtitles" : null,
        subtitlePath: uploadedSubPath,
        exportResolution: run.exportResolution,
        nativeResolution: run.nativeResolution,
        aspectRatio: run.aspectRatio,
        framingMode: options?.framingMode === "crop_fill" ? "crop_fill" : "pad",
        fps: run.fps,
        requestedTargetDurationSeconds: run.targetDurationSeconds,
        expectedClipCount: Math.max(run.totalClips || 0, clips.length),
        requestedVideoCount: 1,
        includeNativeClipAudio:
          options?.includeNativeClipAudio ?? defaultIncludeNativeAudio,
        nativeAudioVolume: options?.nativeAudioVolume ?? defaultNativeVol,
        intentionalPauseWindows,
        trimTechnicalTrailingSilence: true,
        ...(options?.visualProfile ? { visualProfile: options.visualProfile } : {}),
        ...(options?.motionConfig ? { motionConfig: options.motionConfig } : {}),
        ...(options?.informationalSelection
          ? { informationalSelection: options.informationalSelection }
          : {}),
        branding: {
          cornerWatermarkText: "ShaaProduction",
          endingCenterText: "ShaaProduction",
          endingWindowSeconds: 3.5,
          separateEndCard: false,
        },
      },
    });

    // Re-read latest DB state so an async completion during subtitle/job enqueue NEVER reverts `completed`!
    const latestRun = (await this.store.getRunById(ownerId, run.id)) ?? run;
    const alreadyCompleted =
      latestRun.status === "completed" ||
      (!assemblyJobRes.created && assemblyJobRes.job.status === "completed");

    if (latestRun.status === "completed") {
      await this.logCompletedRunGuard(
        ownerId,
        latestRun,
        "completed_run_concurrent_assemble_skipped",
        { assemblyJobId: assemblyJobRes.job.id }
      );
    }

    const updatedRun = alreadyCompleted
      ? latestRun
      : await this.store.updateRun(ownerId, run.id, {
          ...(subRowId ? { subtitleId: subRowId } : {}),
          stage: "assembling",
          status: "processing",
          progress: 85,
        });

    return {
      run: updatedRun,
      subtitlesEnabled: includeSubtitles,
      subtitleStoragePath: uploadedSubPath,
      subtitleCueCount,
      assemblyJob: assemblyJobRes.job,
      created: assemblyJobRes.created,
    };
  }

  /**
   * Enqueues a separate ~30-second vertical `9:16` TikTok promotional teaser assembly job
   * derived strictly from already-completed & archived clips of a production run (ZERO new
   * paid video generation calls!).
   *
   * Subtitles are strictly OFF by default (`includeSubtitles: false`) unless explicitly opted in.
   * Uses `framingMode: "crop_fill"` when reframing a 16:9 YouTube episode to 9:16 TikTok,
   * and enforces exact `ShaaProduction` corner watermark + 2–5s centered ending text
   * (`separateEndCard: false`).
   */
  async enqueueTikTokTeaserAssembly(
    ownerId: string,
    runId: string,
    options?: {
      clipOrders?: number[];
      maxTeaserSeconds?: number;
      genres?: string[];
      /** Explicit owner opt-in to generate & burn `.ass` subtitles. STRICTLY `false` by default! */
      includeSubtitles?: boolean;
      visualProfile?: ResolvedVisualProfileConfig | null;
      motionConfig?: Partial<AnimeMotionConfig> | null;
      informationalSelection?: InformationalContentSelection | null;
    }
  ): Promise<{
    run: ProductionRunRecord;
    subtitlesEnabled: boolean;
    teaserSubtitlePath: string | null;
    teaserSubtitleCueCount: number;
    selectedClipOrders: number[];
    selectedDurationSeconds: number;
    teaserJob: PersistedProductionJobRecord;
    created: boolean;
  }> {
    const includeSubtitles = options?.includeSubtitles === true;
    const run = await this.store.getRunById(ownerId, runId);
    if (!run) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Production run '${runId}' not found.`,
      });
    }

    const allClips = (await this.store.listClipsForRun(ownerId, run.id)).sort(
      (a, b) => a.clipOrder - b.clipOrder
    );
    if (allClips.length === 0) {
      throw new ProviderError({
        provider: "ffmpeg",
        code: "TASK_NOT_READY",
        retryable: false,
        message: "Cannot enqueue TikTok teaser: production run has no planned clips.",
      });
    }

    const pkg = buildPublishingPackage({
      productionRunId: run.id,
      projectId: run.projectId,
      projectTitle: run.title,
      storySummary: run.storySummary,
      genres: options?.genres ?? [],
      informationalSelection: options?.informationalSelection ?? null,
      presenterSlug: null,
      language: run.dialogueLanguage,
      clips: allClips,
    });

    const requestedOrders =
      options?.clipOrders && options.clipOrders.length > 0
        ? options.clipOrders
        : pkg.tiktokTeaser30s.clipOrders;
    const maxSec = Math.max(6, Math.min(35, options?.maxTeaserSeconds ?? 30));

    const selectedClips: ProductionClipRecord[] = [];
    let selectedDurationSeconds = 0;
    for (const order of requestedOrders) {
      const hit = allClips.find((c) => c.clipOrder === order);
      if (!hit) continue;
      if (
        selectedClips.length > 0 &&
        selectedDurationSeconds + hit.durationSeconds > maxSec
      ) {
        break;
      }
      selectedClips.push(hit);
      selectedDurationSeconds += hit.durationSeconds;
    }

    const incomplete = selectedClips.filter(
      (c) => c.status !== "completed" || !c.storagePath
    );
    if (selectedClips.length === 0 || incomplete.length > 0) {
      throw new ProviderError({
        provider: "ffmpeg",
        code: "TASK_NOT_READY",
        retryable: false,
        message: `Cannot enqueue TikTok 30s teaser: ${incomplete.length} selected teaser clip(s) are not completed and archived in private Storage yet.`,
      });
    }

    let uploadedTeaserSubPath: string | null = null;
    let teaserSubCueCount = 0;

    if (includeSubtitles) {
      let cursor = 0;
      const offsetClips = selectedClips.map((c) => {
        const entry = {
          startOffsetSeconds: cursor,
          durationSeconds: c.durationSeconds,
          dialogueCues: c.dialogueCues,
        };
        cursor += c.durationSeconds;
        return entry;
      });

      const cues = extractGlobalSubtitleCuesFromClips(offsetClips, run.dialogueLanguage);
      const generated = generateAnimeAssSubtitle({
        ownerId,
        runId: run.id,
        title: `${run.title} — 30s Teaser`,
        language: run.dialogueLanguage,
        aspectRatio: "9:16",
        cues,
      });

      const teaserSubPath = `${ownerId}/runs/${run.id}/teaser-30s-${run.dialogueLanguage}.ass`;
      const uploadedSub = await this.storage.upload({
        ownerId,
        bucket: "subtitles",
        path: teaserSubPath,
        bytes: new Uint8Array(Buffer.from(generated.content, "utf8")),
        contentType: "text/plain; charset=utf-8",
        upsert: true,
      });
      uploadedTeaserSubPath = uploadedSub.path;
      teaserSubCueCount = generated.cueCount;
    }

    const teaserProviderSnapshot = parsePersistedProviderSnapshot(
      run.diagnostics?.providerSnapshot
    );
    const teaserJobRes = await this.store.enqueueJob({
      userId: ownerId,
      projectId: run.projectId,
      episodeId: run.episodeId,
      approvalId: run.approvalId,
      parentJobId: run.parentJobId,
      productionRunId: run.id,
      jobType: "teaser_assembly",
      idempotencyKey: `teaser:${run.id}:v1`,
      provider: "local_ffmpeg",
      status: "queued",
      progress: 0,
      maxAttempts: 3,
      requestPayload: {
        runId: run.id,
        projectId: run.projectId,
        episodeId: run.episodeId,
        title: pkg.tiktokTeaser30s.hookTitle,
        ...(teaserProviderSnapshot
          ? {
              videoProvider: teaserProviderSnapshot.videoProvider,
              videoModel: teaserProviderSnapshot.videoModel,
            }
          : {}),
        clipPaths: selectedClips.map((c) => {
          const dialogueWordCount = (c.dialogueCues ?? []).reduce(
            (sum, cue) =>
              sum + (cue.text ? cue.text.trim().split(/\s+/).filter(Boolean).length : 0),
            0
          );
          return {
            clipOrder: c.clipOrder,
            bucket: c.storageBucket,
            path: c.storagePath!,
            durationSeconds: c.durationSeconds,
            cameraDirection: c.cameraDirection,
            promptVisual: c.promptVisual,
            hasSpokenDialogue: dialogueWordCount > 0,
            dialogueWordCount,
          };
        }),
        includeSubtitles,
        subtitleBucket: includeSubtitles ? "subtitles" : null,
        subtitlePath: uploadedTeaserSubPath,
        exportResolution: run.exportResolution,
        nativeResolution: run.nativeResolution,
        aspectRatio: "9:16",
        framingMode: run.aspectRatio === "16:9" ? "crop_fill" : "pad",
        fps: run.fps,
        ...(options?.visualProfile ? { visualProfile: options.visualProfile } : {}),
        ...(options?.motionConfig ? { motionConfig: options.motionConfig } : {}),
        ...(options?.informationalSelection
          ? { informationalSelection: options.informationalSelection }
          : {}),
        branding: {
          cornerWatermarkText: "ShaaProduction",
          endingCenterText: "ShaaProduction",
          endingWindowSeconds: 3,
          separateEndCard: false,
        },
      },
    });

    const updatedRun = await this.store.updateRun(ownerId, run.id, {
      diagnostics: {
        ...(run.diagnostics ?? {}),
        teaserJobId: teaserJobRes.job.id,
        teaserClipOrders: selectedClips.map((c) => c.clipOrder),
        teaserDurationSeconds: selectedDurationSeconds,
      },
    });

    return {
      run: updatedRun,
      subtitlesEnabled: includeSubtitles,
      teaserSubtitlePath: uploadedTeaserSubPath,
      teaserSubtitleCueCount: teaserSubCueCount,
      selectedClipOrders: selectedClips.map((c) => c.clipOrder),
      selectedDurationSeconds,
      teaserJob: teaserJobRes.job,
      created: teaserJobRes.created,
    };
  }
}
