import { loadOwnerSpendingControls } from "@/lib/billing";
import { resolvePermanentAnimeStyleLock } from "@/lib/brain/permanent-style-lock";
import {
  normalizePresenterSlugs,
  resolveInformationalSelectionFromRecord,
  type InformationalContentSelection,
  type InformationalPresentationStyle,
  type InformationalResearchRecord,
  type ProductionWorkflowMode,
  type ShortFormTargetPlatform,
} from "@/lib/creative/types";
import { sanitizeSecrets } from "@/lib/env";
import { OFFICIAL_MASCOTS, type MascotSlug } from "@/lib/mascots/official-mascots";
import { isAnimeMotionMode, type AnimeMotionMode } from "./anime-motion";
import {
  normalizeEntertainmentPaletteId,
  normalizeVisualIntensityId,
  resolveProjectVisualProfileConfig,
  type CompositingEffectFlags,
} from "./visual-profiles";
import {
  normalizeGenerationResolution,
  normalizeKiosApiIdTtsModelId,
  PRIMARY_TTS_MODEL_ID,
  type KiosApiIdTtsModelId,
  type VideoGenerationResolution,
} from "@/lib/providers/cost-calculator";
import { ProviderError } from "@/lib/providers/errors";
import { parsePersistedProviderSnapshot } from "@/lib/providers/owner-selection-types";
import { recordProviderLog } from "@/lib/providers/provider-logger";
import { listConfiguredVideoProviders } from "@/lib/video/provider-registry";
import { listConfiguredVoiceProviders } from "@/lib/voice/provider-registry";
import {
  buildProductionRunUpdatePayload,
  partitionCompletedRunPatch,
} from "./completed-run-guard";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import { getOfficialMascotsWithReferences } from "@/lib/supabase/studio-service";
import { createServerVideoProviderRouter } from "@/lib/video/video-repository";
import { loadVoiceBindingsForProduction } from "@/lib/voice/voice-repository";
import { checkFfmpegAvailability, FFMPEG_WINDOWS_INSTALL_HINT } from "@/lib/worker/ffmpeg-assembler";
import { buildAudioSyncPlan } from "./audio-sync";
import { estimatePhase4ProductionCosts, planEpisodeClips } from "./clip-planner";
import {
  ProductionOrchestrator,
  type CreateProductionRunStoreInput,
  type EnqueueProductionJobInput,
  type PersistedProductionJobRecord,
  type ProductionClipPatch,
  type ProductionRunPatch,
  type ProductionStore,
} from "./orchestrator";
import {
  applySocialMetadataToPublishingPackage,
  buildPublishingPackage,
  extractSocialMetadataFromPublishingRow,
} from "./publishing-package";
import { SupabaseProductionStorage } from "./storage-service";
import { buildDefaultProductionTimeline } from "./timeline-service";
import {
  isPaidVideoGenerationEnabled,
  isPaidVoiceGenerationEnabled,
  PHASE4_DEFAULT_AUDIO_LUFS,
  PHASE4_DEFAULT_FPS,
  type CharacterReferenceSummary,
  type CreativeSceneInput,
  type DialogueCueInput,
  type PlannedClipSpec,
  type ProductionApprovalGateInput,
  type ProductionApprovalRecord,
  type ProductionAspectRatio,
  type ProductionAudioAssetTakeSummary,
  type ProductionAudioMode,
  type ProductionClipRecord,
  type ProductionJobState,
  type ProductionLanguage,
  type ProductionRoomSnapshot,
  type ProductionRunRecord,
  type ProductionRunStage,
  type ProductionTimelineRecord,
  type ProductionVoiceBudgetControlSummary,
  type PublishingPackageRecord,
  type TimelineTrack,
  type VideoAssetRecord,
} from "./types";
import { buildSceneVoiceTimeline } from "./voice-integration";

function toNum(val: unknown, fallback = 0): number {
  const n = typeof val === "number" ? val : Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function isUniqueViolation(err: { code?: unknown; message?: unknown } | null): boolean {
  if (!err) return false;
  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  return code === "23505" || /duplicate key|unique constraint/i.test(msg);
}

function asJobState(val: unknown): ProductionJobState {
  if (
    val === "queued" ||
    val === "processing" ||
    val === "retrying" ||
    val === "completed" ||
    val === "failed" ||
    val === "needs_reconciliation"
  ) {
    return val;
  }
  return "queued";
}

function asRunStage(val: unknown): ProductionRunStage {
  if (
    val === "planning" ||
    val === "approved" ||
    val === "generating_clips" ||
    val === "syncing_audio" ||
    val === "generating_subtitles" ||
    val === "assembling" ||
    val === "completed" ||
    val === "failed" ||
    val === "needs_reconciliation"
  ) {
    return val;
  }
  return "planning";
}

function mapApprovalRow(row: Record<string, unknown>): ProductionApprovalRecord {
  const nowIso = new Date().toISOString();
  const snap =
    row.snapshot_json && typeof row.snapshot_json === "object"
      ? (row.snapshot_json as Record<string, unknown>)
      : {};
  const optNum = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  return {
    id: String(row.id ?? ""),
    userId: String(row.user_id ?? ""),
    projectId: String(row.project_id ?? ""),
    approvalType: "stage5_production_start",
    status:
      row.status === "approved" ||
      row.status === "revision_requested" ||
      row.status === "rejected"
        ? row.status
        : "pending",
    creativeApproved: Boolean(row.creative_approved),
    characterDesignApproved: Boolean(row.character_design_approved),
    voiceAssignmentApproved: Boolean(row.voice_assignment_approved),
    productionPlanApproved: Boolean(row.production_plan_approved),
    costEstimateApproved: Boolean(row.cost_estimate_approved),
    estimatedCostUsd: toNum(row.estimated_cost_usd, 0),
    estimatedCostIdr: toNum(row.estimated_cost_idr, 0),
    maxBudgetUsd: optNum(snap.maxBudgetUsd),
    maxBudgetIdr: optNum(snap.maxBudgetIdr),
    maxClipAttempts: optNum(snap.maxClipAttempts),
    maxConsecutiveFailures: optNum(snap.maxConsecutiveFailures),
    stopOnCapExceeded:
      typeof snap.stopOnCapExceeded === "boolean" ? snap.stopOnCapExceeded : undefined,
    stopOnReconciliation:
      typeof snap.stopOnReconciliation === "boolean" ? snap.stopOnReconciliation : undefined,
    approvedByUserId:
      typeof row.approved_by_user_id === "string" ? row.approved_by_user_id : null,
    feedbackNotes: typeof row.feedback_notes === "string" ? row.feedback_notes : "",
    decidedAt: typeof row.decided_at === "string" ? row.decided_at : null,
    createdAt: typeof row.created_at === "string" ? row.created_at : nowIso,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : nowIso,
  };
}

function mapRunRow(row: Record<string, unknown>): ProductionRunRecord {
  const nowIso = new Date().toISOString();
  return {
    id: String(row.id ?? ""),
    userId: String(row.user_id ?? ""),
    projectId: String(row.project_id ?? ""),
    episodeId: typeof row.episode_id === "string" ? row.episode_id : null,
    approvalId: typeof row.approval_id === "string" ? row.approval_id : null,
    parentJobId: typeof row.parent_job_id === "string" ? row.parent_job_id : null,
    idempotencyKey: String(row.idempotency_key ?? ""),
    title: String(row.title ?? ""),
    storySummary: typeof row.story_summary === "string" ? row.story_summary : "",
    status: asJobState(row.status),
    stage: asRunStage(row.stage),
    targetDurationSeconds: Math.max(4, Math.round(toNum(row.target_duration_seconds, 24))),
    plannedDurationSeconds: Math.max(4, Math.round(toNum(row.planned_duration_seconds, 24))),
    exportResolution: row.export_resolution === "720p" ? "720p" : "1080p",
    nativeResolution: row.native_resolution === "768P" ? "768P" : "2K",
    resolutionDisclosure:
      typeof row.resolution_disclosure === "string" ? row.resolution_disclosure : "",
    aspectRatio: row.aspect_ratio === "9:16" ? "9:16" : "16:9",
    fps: toNum(row.fps, PHASE4_DEFAULT_FPS),
    dialogueLanguage: row.dialogue_language === "en" ? "en" : "id",
    audioMode:
      row.audio_mode === "voice_bible_tts_mix"
        ? "voice_bible_tts_mix"
        : "minimax_h3_native",
    estimatedCostUsd: toNum(row.estimated_cost_usd, 0),
    estimatedCostIdr: toNum(row.estimated_cost_idr, 0),
    actualCostUsd: toNum(row.actual_cost_usd, 0),
    actualCostIdr: toNum(row.actual_cost_idr, 0),
    totalClips: Math.max(0, Math.round(toNum(row.total_clips, 0))),
    completedClips: Math.max(0, Math.round(toNum(row.completed_clips, 0))),
    failedClips: Math.max(0, Math.round(toNum(row.failed_clips, 0))),
    reconcilingClips: Math.max(0, Math.round(toNum(row.reconciling_clips, 0))),
    progress: Math.max(0, Math.min(100, Math.round(toNum(row.progress, 0)))),
    finalVideoAssetId:
      typeof row.final_video_asset_id === "string" ? row.final_video_asset_id : null,
    teaserVideoAssetId:
      typeof row.teaser_video_asset_id === "string" ? row.teaser_video_asset_id : null,
    subtitleId: typeof row.subtitle_id === "string" ? row.subtitle_id : null,
    isMockRun: Boolean(row.is_mock_run),
    diagnostics:
      row.diagnostics && typeof row.diagnostics === "object"
        ? (row.diagnostics as Record<string, unknown>)
        : {},
    errorCode: typeof row.error_code === "string" ? row.error_code : null,
    errorMessage: typeof row.error_message === "string" ? row.error_message : null,
    startedAt: typeof row.started_at === "string" ? row.started_at : null,
    completedAt: typeof row.completed_at === "string" ? row.completed_at : null,
    createdAt: typeof row.created_at === "string" ? row.created_at : nowIso,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : nowIso,
  };
}

function mapClipRow(row: Record<string, unknown>): ProductionClipRecord {
  const nowIso = new Date().toISOString();
  const audioDir =
    row.audio_direction && typeof row.audio_direction === "object"
      ? (row.audio_direction as Record<string, unknown>)
      : {};
  const subDir =
    row.subtitle_direction && typeof row.subtitle_direction === "object"
      ? (row.subtitle_direction as Record<string, unknown>)
      : {};
  return {
    id: String(row.id ?? ""),
    userId: String(row.user_id ?? ""),
    productionRunId: String(row.production_run_id ?? ""),
    projectId: String(row.project_id ?? ""),
    sceneId: typeof row.scene_id === "string" ? row.scene_id : null,
    clipOrder: Math.max(1, Math.round(toNum(row.clip_order, 1))),
    idempotencyKey: String(row.idempotency_key ?? ""),
    sceneTitle: typeof row.scene_title === "string" ? row.scene_title : "",
    promptVisual: typeof row.prompt_visual === "string" ? row.prompt_visual : "",
    cameraDirection: typeof row.camera_direction === "string" ? row.camera_direction : "",
    environmentLock: typeof row.environment_lock === "string" ? row.environment_lock : "",
    durationSeconds: Math.max(4, Math.min(12, Math.round(toNum(row.duration_seconds, 6)))),
    continuityMode:
      row.continuity_mode === "last_frame_i2v" || row.continuity_mode === "text_only"
        ? row.continuity_mode
        : "reference_images",
    continuityFromClipId:
      typeof row.continuity_from_clip_id === "string"
        ? row.continuity_from_clip_id
        : null,
    lastFrameStoragePath:
      typeof row.last_frame_storage_path === "string"
        ? row.last_frame_storage_path
        : null,
    characterSlugs: Array.isArray(row.character_slugs)
      ? row.character_slugs.map(String)
      : [],
    referenceImagePaths: Array.isArray(row.reference_image_paths)
      ? row.reference_image_paths.map(String)
      : [],
    dialogueCues: Array.isArray(row.dialogue_cues)
      ? (row.dialogue_cues as DialogueCueInput[])
      : [],
    audioDirection: {
      mood: typeof audioDir.mood === "string" ? audioDir.mood : "cinematic",
      bgmCue: typeof audioDir.bgmCue === "string" ? audioDir.bgmCue : "",
      sfxCues: Array.isArray(audioDir.sfxCues) ? audioDir.sfxCues.map(String) : [],
      ambientCue: typeof audioDir.ambientCue === "string" ? audioDir.ambientCue : "",
      targetLufs: toNum(audioDir.targetLufs, PHASE4_DEFAULT_AUDIO_LUFS),
      nativeAudioEnabled: audioDir.nativeAudioEnabled !== false,
    },
    subtitleDirection: {
      enabled: subDir.enabled === true,
      language: subDir.language === "en" ? "en" : "id",
      secondaryLanguage:
        subDir.secondaryLanguage === "en" || subDir.secondaryLanguage === "id"
          ? subDir.secondaryLanguage
          : null,
      position: subDir.position === "top_safe" ? "top_safe" : "bottom_safe",
      speakerStyled: subDir.speakerStyled !== false,
      notes: typeof subDir.notes === "string" ? subDir.notes : "",
    },
    status: asJobState(row.status),
    boundProvider:
      row.bound_provider === "kiosapi" || row.bound_provider === "kiosapi_id"
        ? row.bound_provider
        : null,
    videoProviderJobId:
      typeof row.video_provider_job_id === "string" ? row.video_provider_job_id : null,
    childJobId: typeof row.child_job_id === "string" ? row.child_job_id : null,
    videoAssetId: typeof row.video_asset_id === "string" ? row.video_asset_id : null,
    storageBucket: "clips",
    storagePath: typeof row.storage_path === "string" ? row.storage_path : null,
    archivedFromSecondary: Boolean(row.archived_from_secondary),
    estimatedCostUsd: toNum(row.estimated_cost_usd, 0),
    estimatedCostIdr: toNum(row.estimated_cost_idr, 0),
    actualCostUsd:
      row.actual_cost_usd !== null && row.actual_cost_usd !== undefined
        ? toNum(row.actual_cost_usd, 0)
        : null,
    actualCostIdr:
      row.actual_cost_idr !== null && row.actual_cost_idr !== undefined
        ? toNum(row.actual_cost_idr, 0)
        : null,
    attemptCount: Math.max(0, Math.round(toNum(row.attempt_count, 0))),
    errorCode: typeof row.error_code === "string" ? row.error_code : null,
    errorMessage: typeof row.error_message === "string" ? row.error_message : null,
    createdAt: typeof row.created_at === "string" ? row.created_at : nowIso,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : nowIso,
    completedAt: typeof row.completed_at === "string" ? row.completed_at : null,
  };
}

function mapVideoAssetRow(row: Record<string, unknown>): VideoAssetRecord {
  const nowIso = new Date().toISOString();
  const bucket =
    row.storage_bucket === "exports" ||
    row.storage_bucket === "audio" ||
    row.storage_bucket === "subtitles" ||
    row.storage_bucket === "mascots" ||
    row.storage_bucket === "references"
      ? row.storage_bucket
      : "clips";

  return {
    id: String(row.id ?? ""),
    userId: String(row.user_id ?? ""),
    projectId: String(row.project_id ?? ""),
    episodeId: typeof row.episode_id === "string" ? row.episode_id : null,
    sceneId: typeof row.scene_id === "string" ? row.scene_id : null,
    productionJobId:
      typeof row.production_job_id === "string" ? row.production_job_id : null,
    videoProviderJobId:
      typeof row.video_provider_job_id === "string" ? row.video_provider_job_id : null,
    assetType:
      row.asset_type === "assembled_episode" ||
      row.asset_type === "teaser_clip" ||
      row.asset_type === "short_export" ||
      row.asset_type === "continuity_frame"
        ? row.asset_type
        : "raw_clip",
    sourceProvider:
      row.source_provider === "kiosapi" ||
      row.source_provider === "kiosapi_id" ||
      row.source_provider === "local_ffmpeg" ||
      row.source_provider === "cloud_ffmpeg"
        ? row.source_provider
        : null,
    storageBucket: bucket,
    storagePath: String(row.storage_path ?? ""),
    nativeResolution: String(row.native_resolution ?? "2K"),
    exportResolution: String(row.export_resolution ?? "1080p"),
    resolutionDisclosure:
      typeof row.resolution_disclosure === "string" ? row.resolution_disclosure : "",
    aspectRatio: row.aspect_ratio === "9:16" ? "9:16" : "16:9",
    fps: toNum(row.fps, PHASE4_DEFAULT_FPS),
    durationSeconds: toNum(row.duration_seconds, 0),
    fileSizeBytes: Math.max(0, Math.round(toNum(row.file_size_bytes, 0))),
    hasNativeAudio: row.has_native_audio !== false,
    brandingApplied: Boolean(row.branding_applied),
    sourceExpiresAt:
      typeof row.source_expires_at === "string" ? row.source_expires_at : null,
    archivedAt: typeof row.archived_at === "string" ? row.archived_at : null,
    sha256Checksum:
      typeof row.sha256_checksum === "string" ? row.sha256_checksum : null,
    createdAt: typeof row.created_at === "string" ? row.created_at : nowIso,
  };
}

function mapJobRow(row: Record<string, unknown>): PersistedProductionJobRecord {
  const nowIso = new Date().toISOString();
  return {
    id: String(row.id ?? ""),
    userId: String(row.user_id ?? ""),
    projectId: String(row.project_id ?? ""),
    productionRunId:
      typeof row.production_run_id === "string" ? row.production_run_id : null,
    parentJobId: typeof row.parent_job_id === "string" ? row.parent_job_id : null,
    videoProviderJobId:
      typeof row.video_provider_job_id === "string" ? row.video_provider_job_id : null,
    clipIndex:
      row.clip_index !== null && row.clip_index !== undefined
        ? Math.round(toNum(row.clip_index, 1))
        : null,
    jobType: (typeof row.job_type === "string"
      ? row.job_type
      : "clip_video") as EnqueueProductionJobInput["jobType"],
    idempotencyKey: String(row.idempotency_key ?? ""),
    provider: (typeof row.provider === "string"
      ? row.provider
      : "local_ffmpeg") as EnqueueProductionJobInput["provider"],
    status: asJobState(row.status),
    progress: Math.max(0, Math.min(100, Math.round(toNum(row.progress, 0)))),
    attemptCount: Math.max(0, Math.round(toNum(row.attempt_count, 0))),
    maxAttempts: Math.max(1, Math.round(toNum(row.max_attempts, 3))),
    nextRetryAt: typeof row.next_retry_at === "string" ? row.next_retry_at : null,
    workerId: typeof row.worker_id === "string" ? row.worker_id : null,
    leaseToken: typeof row.lease_token === "string" ? row.lease_token : null,
    leaseExpiresAt:
      typeof row.lease_expires_at === "string" ? row.lease_expires_at : null,
    requestPayload:
      row.request_payload && typeof row.request_payload === "object"
        ? (row.request_payload as Record<string, unknown>)
        : {},
    resultPayload:
      row.result_payload && typeof row.result_payload === "object"
        ? (row.result_payload as Record<string, unknown>)
        : {},
    errorCode: typeof row.error_code === "string" ? row.error_code : null,
    errorMessage: typeof row.error_message === "string" ? row.error_message : null,
    createdAt: typeof row.created_at === "string" ? row.created_at : nowIso,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : nowIso,
    completedAt: typeof row.completed_at === "string" ? row.completed_at : null,
  };
}

function mapTimelineRow(row: Record<string, unknown>): ProductionTimelineRecord {
  const nowIso = new Date().toISOString();
  return {
    id: String(row.id ?? ""),
    userId: String(row.user_id ?? ""),
    productionRunId: String(row.production_run_id ?? ""),
    projectId: String(row.project_id ?? ""),
    version: Math.max(1, Math.round(toNum(row.version, 1))),
    fps: toNum(row.fps, PHASE4_DEFAULT_FPS),
    totalDurationMs: Math.max(0, Math.round(toNum(row.total_duration_ms, 0))),
    tracks: Array.isArray(row.tracks_json) ? (row.tracks_json as TimelineTrack[]) : [],
    inspectorNotes: typeof row.inspector_notes === "string" ? row.inspector_notes : "",
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : nowIso,
  };
}

/**
 * Server-only persistent Supabase store for Phase 4 Anime Production Pipeline.
 * Uses `service_role` strictly after route-level `requireVerifiedOwnerApi()` validation.
 */
export class SupabaseProductionStore implements ProductionStore {
  private requireAdmin() {
    const admin = createSupabaseAdminClient();
    if (!admin) {
      throw new ProviderError({
        provider: "supabase",
        code: "CONFIG_ERROR",
        retryable: false,
        message: "Supabase server admin client is not configured.",
      });
    }
    return admin;
  }

  async getLatestStage5Approval(
    ownerId: string,
    projectId: string
  ): Promise<ProductionApprovalRecord | null> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("approvals")
      .select("*")
      .eq("user_id", ownerId)
      .eq("project_id", projectId)
      .eq("approval_type", "stage5_production_start")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to read Stage 5 approval: ${sanitizeSecrets(error.message)}`,
      });
    }
    return data ? mapApprovalRow(data as Record<string, unknown>) : null;
  }

  async saveStage5Approval(
    ownerId: string,
    input: ProductionApprovalGateInput,
    decidedAtIso: string
  ): Promise<ProductionApprovalRecord> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("approvals")
      .insert({
        user_id: ownerId,
        project_id: input.projectId,
        approval_type: "stage5_production_start",
        status: "approved",
        estimated_cost_usd: input.estimatedCostUsd,
        estimated_cost_idr: input.estimatedCostIdr,
        creative_approved: input.creativeApproved,
        character_design_approved: input.characterDesignApproved,
        voice_assignment_approved: input.voiceAssignmentApproved,
        production_plan_approved: input.productionPlanApproved,
        cost_estimate_approved: input.costEstimateApproved,
        approved_by_user_id: ownerId,
        feedback_notes: input.feedbackNotes ?? "",
        snapshot_json: {
          productionRunId: input.productionRunId ?? null,
          maxBudgetUsd: input.maxBudgetUsd ?? null,
          maxBudgetIdr: input.maxBudgetIdr ?? null,
          maxClipAttempts: input.maxClipAttempts ?? null,
          maxConsecutiveFailures: input.maxConsecutiveFailures ?? null,
          stopOnCapExceeded: input.stopOnCapExceeded ?? true,
          stopOnReconciliation: input.stopOnReconciliation ?? false,
          paidVideoGenerationEnabled: isPaidVideoGenerationEnabled(),
          paidVoiceGenerationEnabled: isPaidVoiceGenerationEnabled(),
        },
        decided_at: decidedAtIso,
      })
      .select("*")
      .single();

    if (error || !data) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to persist Stage 5 approval: ${sanitizeSecrets(error?.message ?? "No row returned")}`,
      });
    }
    return mapApprovalRow(data as Record<string, unknown>);
  }

  async getRunById(ownerId: string, runId: string): Promise<ProductionRunRecord | null> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("production_runs")
      .select("*")
      .eq("user_id", ownerId)
      .eq("id", runId)
      .maybeSingle();

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to read production run: ${sanitizeSecrets(error.message)}`,
      });
    }
    return data ? mapRunRow(data as Record<string, unknown>) : null;
  }

  async getRunByIdempotencyKey(
    ownerId: string,
    idempotencyKey: string
  ): Promise<ProductionRunRecord | null> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("production_runs")
      .select("*")
      .eq("user_id", ownerId)
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to look up production run: ${sanitizeSecrets(error.message)}`,
      });
    }
    return data ? mapRunRow(data as Record<string, unknown>) : null;
  }

  async createRunWithClips(
    run: CreateProductionRunStoreInput,
    clips: PlannedClipSpec[]
  ): Promise<{ run: ProductionRunRecord; clips: ProductionClipRecord[]; created: boolean }> {
    const admin = this.requireAdmin();
    const { data: runRow, error: runErr } = await admin
      .from("production_runs")
      .insert({
        user_id: run.userId,
        project_id: run.projectId,
        episode_id: run.episodeId,
        approval_id: run.approvalId,
        idempotency_key: run.idempotencyKey,
        title: run.title,
        story_summary: run.storySummary,
        target_duration_seconds: run.targetDurationSeconds,
        planned_duration_seconds: run.plannedDurationSeconds,
        export_resolution: run.exportResolution,
        native_resolution: run.nativeResolution,
        resolution_disclosure: run.resolutionDisclosure,
        aspect_ratio: run.aspectRatio,
        fps: run.fps,
        dialogue_language: run.dialogueLanguage,
        audio_mode: run.audioMode,
        estimated_cost_usd: run.estimatedCostUsd,
        estimated_cost_idr: run.estimatedCostIdr,
        total_clips: run.totalClips,
        is_mock_run: run.isMockRun,
      })
      .select("*")
      .single();

    if (runErr) {
      if (isUniqueViolation(runErr)) {
        const existing = await this.getRunByIdempotencyKey(run.userId, run.idempotencyKey);
        if (existing) {
          const existingClips = await this.listClipsForRun(run.userId, existing.id);
          return { run: existing, clips: existingClips, created: false };
        }
      }
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to create production run: ${sanitizeSecrets(runErr.message)}`,
      });
    }

    const mappedRun = mapRunRow(runRow as Record<string, unknown>);
    const insertedClips: ProductionClipRecord[] = [];
    const clipIdByOrder = new Map<number, string>();

    for (const c of clips) {
      const prevId =
        c.continuityFromClipOrder !== null
          ? (clipIdByOrder.get(c.continuityFromClipOrder) ?? null)
          : null;
      const isUuidScene =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(c.sceneId);

      const { data: clipData, error: clipErr } = await admin
        .from("production_clip_plans")
        .insert({
          user_id: run.userId,
          production_run_id: mappedRun.id,
          project_id: run.projectId,
          scene_id: isUuidScene ? c.sceneId : null,
          clip_order: c.clipOrder,
          idempotency_key: c.idempotencyKey,
          scene_title: c.sceneTitle,
          prompt_visual: c.promptVisual,
          camera_direction: c.cameraDirection,
          environment_lock: c.environmentLock,
          duration_seconds: c.durationSeconds,
          continuity_mode: c.continuityMode,
          continuity_from_clip_id: prevId,
          character_slugs: c.characterSlugs,
          reference_image_paths: c.referenceImagePaths,
          dialogue_cues: c.dialogueCues,
          audio_direction: c.audioDirection,
          subtitle_direction: c.subtitleDirection,
          estimated_cost_usd: c.estimatedCostUsd,
          estimated_cost_idr: c.estimatedCostIdr,
        })
        .select("*")
        .single();

      if (clipErr || !clipData) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: false,
          message: `Failed to persist clip plan #${c.clipOrder}: ${sanitizeSecrets(clipErr?.message ?? "No row")}`,
        });
      }
      const mapped = mapClipRow(clipData as Record<string, unknown>);
      clipIdByOrder.set(mapped.clipOrder, mapped.id);
      insertedClips.push(mapped);
    }

    return { run: mappedRun, clips: insertedClips, created: true };
  }

  async recordOperationalLog(entry: {
    ownerId: string;
    projectId?: string | null;
    productionJobId?: string | null;
    endpoint: string;
    message?: string | null;
    metadata?: Record<string, unknown>;
    success?: boolean;
    provider?: "supabase" | "ffmpeg";
  }): Promise<void> {
    await recordProviderLog({
      userId: entry.ownerId,
      projectId: entry.projectId ?? null,
      productionJobId: entry.productionJobId ?? null,
      provider: entry.provider ?? "supabase",
      endpoint: entry.endpoint,
      httpMethod: "PUT",
      httpStatus: 200,
      durationMs: 0,
      success: entry.success ?? true,
      errorMessage: entry.message ?? null,
      metadata: entry.metadata,
    });
  }

  async getJobByIdempotencyKey(
    ownerId: string,
    idempotencyKey: string
  ): Promise<PersistedProductionJobRecord | null> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("production_jobs")
      .select("*")
      .eq("user_id", ownerId)
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to read production job by idempotency key: ${sanitizeSecrets(error.message)}`,
      });
    }
    return data ? mapJobRow(data as Record<string, unknown>) : null;
  }

  async updateRun(
    ownerId: string,
    runId: string,
    patch: ProductionRunPatch
  ): Promise<ProductionRunRecord> {
    const admin = this.requireAdmin();
    const current = await this.getRunById(ownerId, runId);
    if (!current) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to update production run '${runId}': Not found`,
      });
    }

    if (current.status === "completed") {
      const { safePatch, skippedFields, attemptedConflictingMutation } =
        partitionCompletedRunPatch(current, patch);

      if (attemptedConflictingMutation) {
        await this.recordOperationalLog({
          ownerId,
          projectId: current.projectId,
          productionJobId: current.parentJobId,
          endpoint: "production_runs.updateRun",
          message: `Skipped conflicting update on completed run '${runId}': ${skippedFields.join(", ")}`,
          metadata: {
            event: "completed_run_late_update_skipped",
            productionRunId: runId,
            currentStatus: current.status,
            currentCompletedAt: current.completedAt,
            currentFinalVideoAssetId: current.finalVideoAssetId,
            skippedFields,
            attemptedStatus: patch.status ?? null,
            attemptedStage: patch.stage ?? null,
          },
        });
      }

      const safePayload = buildProductionRunUpdatePayload(safePatch, sanitizeSecrets);
      if (Object.keys(safePayload).length === 0) {
        return current;
      }

      const { data: safeUpdated, error: safeErr } = await admin
        .from("production_runs")
        .update(safePayload)
        .eq("user_id", ownerId)
        .eq("id", runId)
        .eq("status", "completed")
        .select("*")
        .maybeSingle();

      if (safeErr || !safeUpdated) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: false,
          message: `Failed to apply non-conflicting post-completion update to run '${runId}': ${sanitizeSecrets(safeErr?.message ?? "Conditional update affected 0 rows")}`,
        });
      }
      return mapRunRow(safeUpdated as Record<string, unknown>);
    }

    const payload = buildProductionRunUpdatePayload(patch, sanitizeSecrets);
    if (Object.keys(payload).length === 0) {
      return current;
    }

    // Conditional update prevents racing an async completion callback back into `processing`/`failed`.
    const { data, error } = await admin
      .from("production_runs")
      .update(payload)
      .eq("user_id", ownerId)
      .eq("id", runId)
      .neq("status", "completed")
      .select("*")
      .maybeSingle();

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to update production run '${runId}': ${sanitizeSecrets(error.message)}`,
      });
    }

    if (!data) {
      const latest = await this.getRunById(ownerId, runId);
      if (!latest) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: false,
          message: `Failed to update production run '${runId}': Not found`,
        });
      }

      if (latest.status === "completed") {
        const { safePatch, skippedFields } = partitionCompletedRunPatch(latest, patch);
        await this.recordOperationalLog({
          ownerId,
          projectId: latest.projectId,
          productionJobId: latest.parentJobId,
          endpoint: "production_runs.updateRun",
          message: `Skipped concurrent update on newly completed run '${runId}': ${skippedFields.join(", ") || "no-op"}`,
          metadata: {
            event: "completed_run_concurrent_update_skipped",
            productionRunId: runId,
            currentStatus: latest.status,
            currentCompletedAt: latest.completedAt,
            currentFinalVideoAssetId: latest.finalVideoAssetId,
            skippedFields,
            attemptedStatus: patch.status ?? null,
            attemptedStage: patch.stage ?? null,
          },
        });

        const safePayload = buildProductionRunUpdatePayload(safePatch, sanitizeSecrets);
        if (Object.keys(safePayload).length > 0) {
          const { data: safeUpdated, error: safeErr } = await admin
            .from("production_runs")
            .update(safePayload)
            .eq("user_id", ownerId)
            .eq("id", runId)
            .eq("status", "completed")
            .select("*")
            .maybeSingle();

          if (safeErr || !safeUpdated) {
            throw new ProviderError({
              provider: "supabase",
              code: "UNKNOWN_ERROR",
              retryable: false,
              message: `Failed to apply non-conflicting post-completion update to run '${runId}': ${sanitizeSecrets(safeErr?.message ?? "Conditional update affected 0 rows")}`,
            });
          }
          return mapRunRow(safeUpdated as Record<string, unknown>);
        }

        return latest;
      }

      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to update production run '${runId}': Conditional update matched 0 rows (current status: '${latest.status}')`,
      });
    }

    return mapRunRow(data as Record<string, unknown>);
  }

  async listClipsForRun(ownerId: string, runId: string): Promise<ProductionClipRecord[]> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("production_clip_plans")
      .select("*")
      .eq("user_id", ownerId)
      .eq("production_run_id", runId)
      .order("clip_order", { ascending: true });

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to read clips for run '${runId}': ${sanitizeSecrets(error.message)}`,
      });
    }
    return (data ?? []).map((r) => mapClipRow(r as Record<string, unknown>));
  }

  async updateClip(
    ownerId: string,
    clipId: string,
    patch: ProductionClipPatch
  ): Promise<ProductionClipRecord> {
    const admin = this.requireAdmin();
    const payload: Record<string, unknown> = {};
    if (patch.status !== undefined) payload.status = patch.status;
    if (patch.boundProvider !== undefined) payload.bound_provider = patch.boundProvider;
    if (patch.videoProviderJobId !== undefined)
      payload.video_provider_job_id = patch.videoProviderJobId;
    if (patch.childJobId !== undefined) payload.child_job_id = patch.childJobId;
    if (patch.videoAssetId !== undefined) payload.video_asset_id = patch.videoAssetId;
    if (patch.storagePath !== undefined) payload.storage_path = patch.storagePath;
    if (patch.lastFrameStoragePath !== undefined)
      payload.last_frame_storage_path = patch.lastFrameStoragePath;
    if (patch.archivedFromSecondary !== undefined)
      payload.archived_from_secondary = patch.archivedFromSecondary;
    if (patch.actualCostUsd !== undefined) payload.actual_cost_usd = patch.actualCostUsd;
    if (patch.actualCostIdr !== undefined) payload.actual_cost_idr = patch.actualCostIdr;
    if (patch.attemptCount !== undefined) payload.attempt_count = patch.attemptCount;
    if (patch.errorCode !== undefined) payload.error_code = patch.errorCode;
    if (patch.errorMessage !== undefined) {
      payload.error_message = patch.errorMessage
        ? sanitizeSecrets(patch.errorMessage)
        : null;
    }
    if (patch.completedAt !== undefined) payload.completed_at = patch.completedAt;

    const { data, error } = await admin
      .from("production_clip_plans")
      .update(payload)
      .eq("user_id", ownerId)
      .eq("id", clipId)
      .select("*")
      .single();

    if (error || !data) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to update clip plan '${clipId}': ${sanitizeSecrets(error?.message ?? "Not found")}`,
      });
    }
    return mapClipRow(data as Record<string, unknown>);
  }

  async enqueueJob(
    input: EnqueueProductionJobInput
  ): Promise<{ job: PersistedProductionJobRecord; created: boolean }> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("production_jobs")
      .insert({
        user_id: input.userId,
        project_id: input.projectId,
        episode_id: input.episodeId ?? null,
        scene_id: input.sceneId ?? null,
        approval_id: input.approvalId ?? null,
        parent_job_id: input.parentJobId ?? null,
        production_run_id: input.productionRunId ?? null,
        video_provider_job_id: input.videoProviderJobId ?? null,
        clip_index: input.clipIndex ?? null,
        job_type: input.jobType,
        idempotency_key: input.idempotencyKey,
        provider: input.provider,
        status: input.status ?? "queued",
        progress: input.progress ?? 0,
        max_attempts: input.maxAttempts ?? 3,
        request_payload: input.requestPayload,
      })
      .select("*")
      .single();

    if (error) {
      if (isUniqueViolation(error)) {
        const { data: existing } = await admin
          .from("production_jobs")
          .select("*")
          .eq("user_id", input.userId)
          .eq("idempotency_key", input.idempotencyKey)
          .single();
        if (existing) {
          return { job: mapJobRow(existing as Record<string, unknown>), created: false };
        }
      }
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to enqueue production job: ${sanitizeSecrets(error.message)}`,
      });
    }
    return { job: mapJobRow(data as Record<string, unknown>), created: true };
  }

  async updateJob(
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
  ): Promise<PersistedProductionJobRecord> {
    const admin = this.requireAdmin();
    const payload: Record<string, unknown> = {};
    if (patch.status !== undefined) payload.status = patch.status;
    if (patch.progress !== undefined) payload.progress = patch.progress;
    if (patch.attemptCount !== undefined) payload.attempt_count = patch.attemptCount;
    if (patch.nextRetryAt !== undefined) payload.next_retry_at = patch.nextRetryAt;
    if (patch.videoProviderJobId !== undefined)
      payload.video_provider_job_id = patch.videoProviderJobId;
    if (patch.resultPayload !== undefined) payload.result_payload = patch.resultPayload;
    if (patch.errorCode !== undefined) payload.error_code = patch.errorCode;
    if (patch.errorMessage !== undefined) {
      payload.error_message = patch.errorMessage
        ? sanitizeSecrets(patch.errorMessage)
        : null;
    }
    if (patch.completedAt !== undefined) payload.completed_at = patch.completedAt;

    const { data, error } = await admin
      .from("production_jobs")
      .update(payload)
      .eq("user_id", ownerId)
      .eq("id", jobId)
      .select("*")
      .single();

    if (error || !data) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to update job '${jobId}': ${sanitizeSecrets(error?.message ?? "Not found")}`,
      });
    }
    return mapJobRow(data as Record<string, unknown>);
  }

  async recordVideoAsset(
    asset: Omit<VideoAssetRecord, "id" | "createdAt">
  ): Promise<VideoAssetRecord> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("video_assets")
      .insert({
        user_id: asset.userId,
        project_id: asset.projectId,
        episode_id: asset.episodeId,
        scene_id: asset.sceneId,
        production_job_id: asset.productionJobId,
        video_provider_job_id: asset.videoProviderJobId,
        asset_type: asset.assetType,
        source_provider: asset.sourceProvider,
        storage_bucket: asset.storageBucket,
        storage_path: asset.storagePath,
        native_resolution: asset.nativeResolution,
        export_resolution: asset.exportResolution,
        resolution_disclosure: asset.resolutionDisclosure,
        aspect_ratio: asset.aspectRatio,
        fps: asset.fps,
        duration_seconds: asset.durationSeconds,
        file_size_bytes: asset.fileSizeBytes,
        has_native_audio: asset.hasNativeAudio,
        branding_applied: asset.brandingApplied,
        source_expires_at: asset.sourceExpiresAt,
        archived_at: asset.archivedAt,
        sha256_checksum: asset.sha256Checksum,
      })
      .select("*")
      .single();

    if (error || !data) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to persist video asset metadata: ${sanitizeSecrets(error?.message ?? "No row")}`,
      });
    }
    return mapVideoAssetRow(data as Record<string, unknown>);
  }

  async getVideoAssetById(
    ownerId: string,
    assetId: string
  ): Promise<VideoAssetRecord | null> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("video_assets")
      .select("*")
      .eq("user_id", ownerId)
      .eq("id", assetId)
      .maybeSingle();

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to read video asset: ${sanitizeSecrets(error.message)}`,
      });
    }
    return data ? mapVideoAssetRow(data as Record<string, unknown>) : null;
  }

  async saveSubtitleMetadata(params: {
    userId: string;
    projectId: string;
    episodeId: string | null;
    productionRunId: string;
    language: ProductionLanguage;
    storagePath: string;
    cueCount: number;
    cuesJson: unknown[];
    styleConfig: Record<string, unknown>;
  }): Promise<{ id: string }> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("subtitles")
      .insert({
        user_id: params.userId,
        project_id: params.projectId,
        episode_id: params.episodeId,
        production_run_id: params.productionRunId,
        language: params.language,
        format: "ass",
        style_preset: "shaa_anime_default",
        cues_json: params.cuesJson,
        storage_bucket: "subtitles",
        storage_path: params.storagePath,
        style_config: params.styleConfig,
        cue_count: params.cueCount,
      })
      .select("id")
      .single();

    if (error || !data) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to persist subtitle metadata: ${sanitizeSecrets(error?.message ?? "No row")}`,
      });
    }
    return { id: String(data.id) };
  }

  async saveTimeline(timeline: {
    userId: string;
    productionRunId: string;
    projectId: string;
    fps: number;
    totalDurationMs: number;
    tracks: ProductionTimelineRecord["tracks"];
    inspectorNotes: string;
  }): Promise<ProductionTimelineRecord> {
    const admin = this.requireAdmin();
    const existing = await this.getTimelineByRunId(
      timeline.userId,
      timeline.productionRunId
    );
    const nextVersion = existing ? existing.version + 1 : 1;

    const { data, error } = await admin
      .from("production_timelines")
      .upsert(
        {
          user_id: timeline.userId,
          production_run_id: timeline.productionRunId,
          project_id: timeline.projectId,
          version: nextVersion,
          fps: timeline.fps,
          total_duration_ms: timeline.totalDurationMs,
          tracks_json: timeline.tracks,
          inspector_notes: timeline.inspectorNotes,
          updated_by_user_id: timeline.userId,
        },
        { onConflict: "production_run_id" }
      )
      .select("*")
      .single();

    if (error || !data) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to persist production timeline: ${sanitizeSecrets(error?.message ?? "No row")}`,
      });
    }
    return mapTimelineRow(data as Record<string, unknown>);
  }

  async getTimelineByRunId(
    ownerId: string,
    runId: string
  ): Promise<ProductionTimelineRecord | null> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("production_timelines")
      .select("*")
      .eq("user_id", ownerId)
      .eq("production_run_id", runId)
      .maybeSingle();

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to read production timeline: ${sanitizeSecrets(error.message)}`,
      });
    }
    return data ? mapTimelineRow(data as Record<string, unknown>) : null;
  }

  async savePublishingPackage(
    ownerId: string,
    pkg: PublishingPackageRecord
  ): Promise<PublishingPackageRecord> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("production_publishing_packages")
      .upsert(
        {
          user_id: ownerId,
          production_run_id: pkg.productionRunId,
          project_id: pkg.projectId,
          language: pkg.language,
          video_title: pkg.videoTitle,
          description: pkg.description,
          caption: pkg.caption,
          hashtags: pkg.hashtags,
          thumbnail_frame_bucket: pkg.thumbnail.frameBucket,
          thumbnail_frame_path: pkg.thumbnail.frameStoragePath,
          thumbnail_typography_json: pkg.thumbnail,
          tiktok_teaser_spec: pkg.tiktokTeaser30s,
          short_form_bundle: {
            ...pkg.shortFormBundle,
            ...(pkg.socialMetadata ? { aiSocialMetadata: pkg.socialMetadata } : {}),
          },
        },
        { onConflict: "production_run_id" }
      )
      .select("id")
      .single();

    if (error || !data) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to persist publishing package: ${sanitizeSecrets(error?.message ?? "No row")}`,
      });
    }
    return { ...pkg, id: String(data.id) };
  }
}

export function createServerProductionOrchestrator(): ProductionOrchestrator {
  return new ProductionOrchestrator({
    store: new SupabaseProductionStore(),
    videoRouter: createServerVideoProviderRouter(),
    storage: new SupabaseProductionStorage(),
    allowPaidVideoGeneration: isPaidVideoGenerationEnabled(),
    allowPaidVoiceGeneration: isPaidVoiceGenerationEnabled(),
  });
}

/**
 * Loads the complete Stage 5–7 Production Room snapshot using authenticated SELECT-only queries.
 * Gracefully degrades with zero errors before `20261206000006_phase4_anime_production.sql`
 * is applied OR when the owner has not created a project yet. Never runs paid calls or creates jobs.
 */
const PROD_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function loadProductionRoomSnapshot(
  verifiedOwnerId: string,
  requestedProjectId?: string | null
): Promise<ProductionRoomSnapshot> {
  const supabase = await createSupabaseServerClient();
  const hasValidRequestedId = Boolean(
    requestedProjectId && PROD_UUID_PATTERN.test(requestedProjectId)
  );

  // Merge FFmpeg check, mascot refs, lightweight voice bindings, AND primary DB queries
  // into ONE parallel round-trip (eliminating a full serial Supabase RTT).
  const [
    ffmpegInfo,
    mascotsWithRefs,
    voiceSnap,
    ownerSpendingCtrl,
    primaryQueries,
    prefetchedProjectQueries,
  ] = await Promise.all([
    checkFfmpegAvailability(),
    getOfficialMascotsWithReferences(verifiedOwnerId),
    loadVoiceBindingsForProduction(verifiedOwnerId),
    loadOwnerSpendingControls(verifiedOwnerId),
    supabase
      ? Promise.all([
          supabase
            .from("media_provider_state")
            .select("active_provider, status")
            .eq("user_id", verifiedOwnerId)
            .eq("domain", "video")
            .maybeSingle(),
          supabase
            .from("projects")
            .select("*")
            .eq("user_id", verifiedOwnerId)
            .order("updated_at", { ascending: false })
            .limit(25),
          supabase
            .from("episodes")
            .select("id, project_id, episode_number, title, synopsis")
            .eq("user_id", verifiedOwnerId)
            .order("episode_number", { ascending: true })
            .limit(60),
          supabase
            .from("production_runs")
            .select("*")
            .eq("user_id", verifiedOwnerId)
            .order("created_at", { ascending: false })
            .limit(25),
        ])
      : Promise.resolve(null),
    supabase && hasValidRequestedId && requestedProjectId
      ? Promise.all([
          supabase
            .from("scenes")
            .select(
              "id, scene_number, title, duration_seconds, environment_id, prompt_visual, camera_direction, acting_direction, dialogue_lines, audio_direction, continuity_notes"
            )
            .eq("user_id", verifiedOwnerId)
            .eq("project_id", requestedProjectId)
            .order("scene_number", { ascending: true }),
          supabase
            .from("storyboards")
            .select("scene_id, panel_order, shot_type, framing_notes, action_description")
            .eq("user_id", verifiedOwnerId)
            .eq("project_id", requestedProjectId)
            .order("panel_order", { ascending: true }),
          supabase
            .from("environments")
            .select("id, name")
            .eq("user_id", verifiedOwnerId)
            .eq("project_id", requestedProjectId),
          supabase
            .from("approvals")
            .select("*")
            .eq("user_id", verifiedOwnerId)
            .eq("project_id", requestedProjectId)
            .in("approval_type", ["stage3_creative", "stage5_production_start"])
            .order("created_at", { ascending: false })
            .limit(15),
        ])
      : Promise.resolve(null),
  ]);

  const refBySlug = new Map(mascotsWithRefs.map((m) => [m.slug, m]));
  const voiceBySlug = new Map(
    voiceSnap.mascotBible.map((v) => [v.characterSlug.toLowerCase(), v])
  );

  const characters: CharacterReferenceSummary[] = OFFICIAL_MASCOTS.map((m) => {
    const ref = refBySlug.get(m.slug);
    const voice = voiceBySlug.get(m.slug);
    const voiceApproved = Boolean(
      voice &&
        voice.approvedStatus === "approved" &&
        voice.isLocked &&
        voice.approvedVoiceId
    );
    return {
      slug: m.slug,
      name: m.name,
      isOfficialMascot: true,
      officialMascotSlug: m.slug,
      identityLocked: ref?.identityLocked ?? true,
      visualSummary: `${m.visual.hair} · ${m.visual.outfit}`,
      accentHex: m.accentHex,
      referenceStoragePath: ref?.referencePath ?? null,
      referenceSignedUrl: ref?.referenceSignedUrl ?? null,
      voiceApproved,
      voiceProfileId: voice ? `${voice.characterSlug}:v${voice.voiceVersion}` : null,
      voiceVersion: voice?.voiceVersion ?? null,
      npcAssignmentId: null,
      providerVoiceId: voice?.approvedVoiceId ?? null,
      voiceModelId: voice?.modelId ?? null,
      approvedSpeed: voice?.approvedSpeed ?? null,
      baselineSpeed: voice?.baselineSpeed,
      voiceVersionHistory: voice?.versionHistory ?? [],
      bilingualStatus: voice?.bilingualStatus,
    };
  });

  const voiceBudgetControl: ProductionVoiceBudgetControlSummary = {
    perJobCapIdr: ownerSpendingCtrl.perJobCapIdr,
    monthlyCapIdr: ownerSpendingCtrl.monthlyCapIdr,
    hardStopEnabled: ownerSpendingCtrl.hardStopEnabled,
    capsEnforced: ownerSpendingCtrl.capsEnforced,
    source: ownerSpendingCtrl.source,
  };

  const [configuredVideoProviders, configuredVoiceProviders] = await Promise.all([
    listConfiguredVideoProviders(verifiedOwnerId, {
      verifyConnections: false,
      includeBalances: true,
    }).catch(() => []),
    listConfiguredVoiceProviders(verifiedOwnerId, {
      verifyConnections: false,
      includeBalances: true,
    }).catch(() => []),
  ]);

  const baseEmpty: ProductionRoomSnapshot = {
    paidVideoGenerationEnabled: isPaidVideoGenerationEnabled(),
    paidVoiceGenerationEnabled: isPaidVoiceGenerationEnabled(),
    phase4TablesReady: false,
    activeVideoProvider: "kiosapi",
    activeVideoProviderStatus: "primary_active",
    activeRunVideoProvider: null,
    activeRunVideoModel: null,
    configuredVideoProviders,
    activeVoiceProvider: configuredVoiceProviders[0]?.id ?? "kiosapi_id",
    activeRunVoiceProvider: null,
    activeRunVoiceModel: null,
    configuredVoiceProviders,
    ffmpegAvailable: ffmpegInfo.available,
    ffmpegVersion: ffmpegInfo.versionLine,
    ffmpegInstallHint: ffmpegInfo.installHint || FFMPEG_WINDOWS_INSTALL_HINT,
    availableProjects: [],
    stage3CreativeApprovalStatus: "pending",
    stage4CharactersApproved: true,
    project: null,
    scenes: [],
    characters,
    approval: null,
    estimate: null,
    activeRun: null,
    clips: [],
    timeline: null,
    finalVideoAsset: null,
    teaserVideoAsset: null,
    subtitleStoragePath: null,
    publishingPackage: null,
    voiceAudioTakes: [],
    voiceBudgetControl,
    voicePresetConflicts: voiceSnap.presetConflicts ?? [],
    voiceReadiness: {
      ready: characters.every((c) => c.voiceApproved),
      status: characters.every((c) => c.voiceApproved)
        ? "ready"
        : "voice_approval_required",
      missingSpeakers: characters.filter((c) => !c.voiceApproved).map((c) => c.name),
    },
    audioSyncDiagnostics: {
      targetLufs: PHASE4_DEFAULT_AUDIO_LUFS,
      warnings: [],
      errors: [],
      lipSyncStatus: "data_unavailable",
    },
  };

  if (!supabase || !primaryQueries) return baseEmpty;

  const [providerStateRes, projectsListRes, allEpisodesRes, runsRes] = primaryQueries;

  const phase4TablesReady = !runsRes.error;
  const activeVideoProvider =
    !providerStateRes.error && providerStateRes.data?.active_provider === "kiosapi_id"
      ? "kiosapi_id"
      : "kiosapi";
  const activeVideoProviderStatus =
    !providerStateRes.error &&
    (providerStateRes.data?.status === "fallback_active" ||
      providerStateRes.data?.status === "degraded")
      ? providerStateRes.data.status
      : "primary_active";

  const rawProjects =
    !projectsListRes.error && Array.isArray(projectsListRes.data)
      ? (projectsListRes.data as Array<Record<string, unknown>>)
      : [];

  const epByProjectId = new Map<string, Record<string, unknown>>();
  if (!allEpisodesRes.error && Array.isArray(allEpisodesRes.data)) {
    for (const row of allEpisodesRes.data as Array<Record<string, unknown>>) {
      const pid = typeof row.project_id === "string" ? row.project_id : null;
      if (pid && !epByProjectId.has(pid)) {
        epByProjectId.set(pid, row);
      }
    }
  }

  const availableProjects: ProductionRoomSnapshot["availableProjects"] = rawProjects.map(
    (row) => {
      const pid = String(row.id);
      const ep = epByProjectId.get(pid);
      const exportRes = row.target_resolution === "720p" ? "720p" : "1080p";
      const pkg =
        row.packaging && typeof row.packaging === "object"
          ? (row.packaging as Record<string, unknown>)
          : {};
      const genRes: VideoGenerationResolution = normalizeGenerationResolution(
        row.generation_resolution ?? pkg.generationResolution,
        exportRes
      );
      return {
        id: pid,
        title: String(row.title ?? ""),
        stage: String(row.stage ?? "create"),
        episodeNumber:
          ep && ep.episode_number !== undefined && ep.episode_number !== null
            ? Math.round(toNum(ep.episode_number, 1))
            : null,
        generationResolution: genRes,
        targetResolution: exportRes,
        targetDurationSeconds: Math.max(4, Math.round(toNum(row.target_duration_seconds, 24))),
      };
    }
  );

  const selectedRawProject =
    (requestedProjectId
      ? rawProjects.find((r) => String(r.id) === requestedProjectId)
      : null) ??
    rawProjects[0] ??
    null;

  if (!selectedRawProject) {
    return {
      ...baseEmpty,
      availableProjects,
      phase4TablesReady,
      activeVideoProvider,
      activeVideoProviderStatus,
    };
  }

  const pRow = selectedRawProject;
  const projectId = String(pRow.id);
  const seriesId = typeof pRow.series_id === "string" ? pRow.series_id : null;
  const pPkg =
    pRow.packaging && typeof pRow.packaging === "object"
      ? (pRow.packaging as Record<string, unknown>)
      : {};
  const noPresenterFlag =
    pPkg.presenterMode === "none" ||
    (Array.isArray(pPkg.presenterSlugs) && pPkg.presenterSlugs.length === 0) ||
    (pPkg.presenterSlug === null && !Array.isArray(pPkg.presenterSlugs));
  const rawPresenter =
    pRow.presenter_slug === "neoz" ||
    pRow.presenter_slug === "vara" ||
    pRow.presenter_slug === "yuji"
      ? pRow.presenter_slug
      : null;
  const presenterSlugs: MascotSlug[] = noPresenterFlag
    ? []
    : normalizePresenterSlugs({
        presenterSlug: rawPresenter,
        presenterSlugs: Array.isArray(pPkg.presenterSlugs)
          ? (pPkg.presenterSlugs as string[])
          : undefined,
      });
  const presenterSlug: MascotSlug | null = presenterSlugs[0] ?? null;
  const rawMainCast = Array.isArray(pRow.main_cast_slugs) && pRow.main_cast_slugs.length > 0
    ? pRow.main_cast_slugs.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
    : Array.isArray(pPkg.mainCastSlugs) && pPkg.mainCastSlugs.length > 0
      ? pPkg.mainCastSlugs.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
      : [presenterSlug ?? "neoz"];
  const mainCastSlugs = [...new Set(rawMainCast)];
  const dialogueLanguage: ProductionLanguage =
    pRow.dialogue_language === "en" ? "en" : "id";
  const aspectRatio: ProductionAspectRatio =
    pRow.aspect_ratio === "9:16" ? "9:16" : "16:9";
  const targetResolution = pRow.target_resolution === "720p" ? "720p" : "1080p";
  const generationResolution: VideoGenerationResolution = normalizeGenerationResolution(
    pRow.generation_resolution ?? pPkg.generationResolution,
    targetResolution
  );
  const targetDurationSeconds = Math.max(
    4,
    Math.round(toNum(pRow.target_duration_seconds, 24))
  );

  const reusedProjectPrefetch = Boolean(
    prefetchedProjectQueries && requestedProjectId && projectId === requestedProjectId
  );

  const [scenesRes, storyboardsRes, environmentsRes, approvalsRes, seriesCharsRes] =
    reusedProjectPrefetch && prefetchedProjectQueries
      ? [
          prefetchedProjectQueries[0],
          prefetchedProjectQueries[1],
          prefetchedProjectQueries[2],
          prefetchedProjectQueries[3],
          seriesId
            ? await supabase
                .from("characters")
                .select(
                  "slug, name, is_official_mascot, hair_spec, outfit_spec, accent_color, design_status, identity_locked"
                )
                .eq("user_id", verifiedOwnerId)
                .eq("series_id", seriesId)
                .eq("is_official_mascot", false)
            : { data: [], error: null },
        ]
      : await Promise.all([
          supabase
            .from("scenes")
            .select(
              "id, scene_number, title, duration_seconds, environment_id, prompt_visual, camera_direction, acting_direction, dialogue_lines, audio_direction, continuity_notes"
            )
            .eq("user_id", verifiedOwnerId)
            .eq("project_id", projectId)
            .order("scene_number", { ascending: true }),
          supabase
            .from("storyboards")
            .select("scene_id, panel_order, shot_type, framing_notes, action_description")
            .eq("user_id", verifiedOwnerId)
            .eq("project_id", projectId)
            .order("panel_order", { ascending: true }),
          supabase
            .from("environments")
            .select("id, name")
            .eq("user_id", verifiedOwnerId)
            .eq("project_id", projectId),
          supabase
            .from("approvals")
            .select("*")
            .eq("user_id", verifiedOwnerId)
            .eq("project_id", projectId)
            .in("approval_type", ["stage3_creative", "stage5_production_start"])
            .order("created_at", { ascending: false })
            .limit(15),
          seriesId
            ? supabase
                .from("characters")
                .select(
                  "slug, name, is_official_mascot, hair_spec, outfit_spec, accent_color, design_status, identity_locked"
                )
                .eq("user_id", verifiedOwnerId)
                .eq("series_id", seriesId)
                .eq("is_official_mascot", false)
            : Promise.resolve({ data: [], error: null }),
        ]);

  const epRow = epByProjectId.get(projectId) ?? null;

  const envNameById = new Map<string, string>();
  if (!environmentsRes.error && Array.isArray(environmentsRes.data)) {
    for (const e of environmentsRes.data as Array<Record<string, unknown>>) {
      envNameById.set(String(e.id), String(e.name ?? ""));
    }
  }

  const storyboardsBySceneId = new Map<
    string,
    NonNullable<CreativeSceneInput["storyboards"]>
  >();
  if (!storyboardsRes.error && Array.isArray(storyboardsRes.data)) {
    for (const p of storyboardsRes.data as Array<Record<string, unknown>>) {
      const sid = String(p.scene_id);
      const list = storyboardsBySceneId.get(sid) ?? [];
      list.push({
        panelOrder: Math.max(1, Math.round(toNum(p.panel_order, 1))),
        shotType: String(p.shot_type ?? ""),
        framingNotes: String(p.framing_notes ?? ""),
        actionDescription: String(p.action_description ?? ""),
      });
      storyboardsBySceneId.set(sid, list);
    }
  }

  const approvalRows =
    !approvalsRes.error && Array.isArray(approvalsRes.data)
      ? (approvalsRes.data as Array<Record<string, unknown>>)
      : [];
  const latestStage5ApprovalRow =
    approvalRows.find((r) => r.approval_type === "stage5_production_start") ?? null;
  const latestStage3ApprovalRow =
    approvalRows.find((r) => r.approval_type === "stage3_creative") ?? null;
  const stage3CreativeApprovalStatus: ProductionRoomSnapshot["stage3CreativeApprovalStatus"] =
    latestStage3ApprovalRow?.status === "approved" ||
    latestStage3ApprovalRow?.status === "revision_requested" ||
    latestStage3ApprovalRow?.status === "rejected"
      ? latestStage3ApprovalRow.status
      : "pending";

  const seriesNonMascotRows =
    !seriesCharsRes.error && Array.isArray(seriesCharsRes.data)
      ? (seriesCharsRes.data as Array<Record<string, unknown>>)
      : [];
  const stage4CharactersApproved = seriesNonMascotRows.every(
    (c) => c.design_status === "approved" && Boolean(c.identity_locked)
  );

  const scenes: CreativeSceneInput[] =
    !scenesRes.error && Array.isArray(scenesRes.data)
      ? scenesRes.data.map((raw) => {
          const s = raw as Record<string, unknown>;
          const sceneId = String(s.id);
          const rawCues = Array.isArray(s.dialogue_lines) ? s.dialogue_lines : [];
          const dialogueCues: DialogueCueInput[] = rawCues.map((c, idx) => {
            const obj =
              c && typeof c === "object" ? (c as Record<string, unknown>) : {};
            const speaker = String(
              obj.speaker ?? obj.speakerSlug ?? presenterSlug ?? mainCastSlugs[0] ?? "neoz"
            );
            const rawPauseBefore =
              typeof obj.pauseBeforeMs === "number" && Number.isFinite(obj.pauseBeforeMs)
                ? Math.max(0, Math.min(5000, Math.round(obj.pauseBeforeMs)))
                : undefined;
            const rawPauseAfter =
              typeof obj.pauseAfterMs === "number" && Number.isFinite(obj.pauseAfterMs)
                ? Math.max(0, Math.min(5000, Math.round(obj.pauseAfterMs)))
                : undefined;
            const rawSpeed =
              typeof obj.speed === "number" && Number.isFinite(obj.speed)
                ? obj.speed
                : undefined;
            const rawInterrupt =
              obj.interruptionMode === "tight_turn" ||
              obj.interruptionMode === "overlap_interrupt"
                ? obj.interruptionMode
                : obj.interruptionMode === "none"
                  ? "none"
                  : undefined;
            return {
              id: String(obj.id ?? `s${s.scene_number}-line-${idx + 1}`),
              speakerSlug: speaker.toLowerCase(),
              speakerName: String(obj.speakerName ?? speaker),
              text: String(obj.text ?? obj.line ?? ""),
              language: dialogueLanguage,
              startSec: toNum(obj.startSec, idx * 2),
              endSec: toNum(obj.endSec, idx * 2 + 1.8),
              emotion: typeof obj.emotion === "string" ? obj.emotion : undefined,
              speed: rawSpeed,
              pauseBeforeMs: rawPauseBefore,
              pauseAfterMs: rawPauseAfter,
              interruptionMode: rawInterrupt,
              faceSafeZone:
                obj.faceSafeZone === "lower_occupied" ? "lower_occupied" : "bottom_safe",
            };
          });
          const ad =
            s.audio_direction && typeof s.audio_direction === "object"
              ? (s.audio_direction as Record<string, unknown>)
              : {};
          const acting =
            s.acting_direction && typeof s.acting_direction === "object"
              ? (s.acting_direction as Record<string, unknown>)
              : {};
          const subDir =
            acting.subtitleDirection && typeof acting.subtitleDirection === "object"
              ? (acting.subtitleDirection as Record<string, unknown>)
              : {};
          const envId = typeof s.environment_id === "string" ? s.environment_id : null;
          const envLock =
            (envId ? envNameById.get(envId) : "") ||
            (typeof acting.environmentName === "string" ? acting.environmentName : "");
          const explicitSlugs = Array.isArray(acting.characterSlugs)
            ? acting.characterSlugs.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
            : [];
          const assignmentSlugs = Array.isArray(acting.characterAssignments)
            ? (acting.characterAssignments as Array<Record<string, unknown>>)
                .map((a) => String(a.characterSlug ?? "").trim().toLowerCase())
                .filter(Boolean)
            : [];
          const dialogueSlugs = dialogueCues
            .map((d) => d.speakerSlug.trim().toLowerCase())
            .filter(Boolean);
          const resolvedSceneSlugs =
            explicitSlugs.length > 0 || assignmentSlugs.length > 0 || dialogueSlugs.length > 0
              ? [...new Set([...explicitSlugs, ...assignmentSlugs, ...dialogueSlugs])]
              : [presenterSlug ?? mainCastSlugs[0] ?? "neoz"];
          const refPathBySlug = new Map(
            characters
              .filter((c) => Boolean(c.referenceStoragePath))
              .map((c) => [c.slug.toLowerCase(), c.referenceStoragePath!])
          );
          const sceneRefPaths = resolvedSceneSlugs
            .map((slug) => refPathBySlug.get(slug))
            .filter((p): p is string => Boolean(p));
          return {
            sceneId,
            sceneNumber: Math.max(1, Math.round(toNum(s.scene_number, 1))),
            title: String(s.title ?? `Scene ${s.scene_number}`),
            durationSeconds: Math.max(4, Math.round(toNum(s.duration_seconds, 6))),
            promptVisual: String(s.prompt_visual ?? pRow.idea_prompt ?? ""),
            cameraDirection: String(s.camera_direction ?? ""),
            environmentLock: envLock,
            continuityNotes: String(s.continuity_notes ?? ""),
            characterSlugs: resolvedSceneSlugs,
            referenceImagePaths: sceneRefPaths,
            storyboards: storyboardsBySceneId.get(sceneId) ?? [],
            dialogueCues,
            audioDirection: {
              mood: typeof ad.mood === "string" ? ad.mood : "cinematic",
              bgmCue: typeof ad.bgmCue === "string" ? ad.bgmCue : "",
              sfxCues: Array.isArray(ad.sfxCues) ? ad.sfxCues.map(String) : [],
              ambientCue: typeof ad.ambientCue === "string" ? ad.ambientCue : "",
              targetLufs: PHASE4_DEFAULT_AUDIO_LUFS,
              nativeAudioEnabled: ad.nativeAudioEnabled !== false,
            },
            subtitleDirection: {
              enabled: subDir.enabled === true,
              language: dialogueLanguage,
              position: subDir.position === "top_safe" ? "top_safe" : "bottom_safe",
              speakerStyled: subDir.speakerStyled !== false,
              notes: typeof subDir.notes === "string" ? subDir.notes : "",
            },
          };
        })
      : [];

  const matchedRunRow =
    phase4TablesReady && Array.isArray(runsRes.data)
      ? ((runsRes.data as Array<Record<string, unknown>>).find(
          (r) => String(r.project_id) === projectId
        ) ?? null)
      : null;
  const activeRun = matchedRunRow ? mapRunRow(matchedRunRow) : null;

  let clips: ProductionClipRecord[] = [];
  let timeline: ProductionTimelineRecord | null = null;
  let finalVideoAsset: VideoAssetRecord | null = null;
  let teaserVideoAsset: VideoAssetRecord | null = null;
  let subtitleStoragePath: string | null = null;

  if (activeRun && phase4TablesReady) {
    const [clipsRes, timelineRes, finalAssetRes, teaserAssetRes, subRes] =
      await Promise.all([
        supabase
          .from("production_clip_plans")
          .select("*")
          .eq("user_id", verifiedOwnerId)
          .eq("production_run_id", activeRun.id)
          .order("clip_order", { ascending: true }),
        supabase
          .from("production_timelines")
          .select("*")
          .eq("user_id", verifiedOwnerId)
          .eq("production_run_id", activeRun.id)
          .maybeSingle(),
        activeRun.finalVideoAssetId
          ? supabase
              .from("video_assets")
              .select("*")
              .eq("user_id", verifiedOwnerId)
              .eq("id", activeRun.finalVideoAssetId)
              .maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        activeRun.teaserVideoAssetId
          ? supabase
              .from("video_assets")
              .select("*")
              .eq("user_id", verifiedOwnerId)
              .eq("id", activeRun.teaserVideoAssetId)
              .maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        activeRun.subtitleId
          ? supabase
              .from("subtitles")
              .select("storage_path")
              .eq("user_id", verifiedOwnerId)
              .eq("id", activeRun.subtitleId)
              .maybeSingle()
          : Promise.resolve({ data: null, error: null }),
      ]);

    if (!clipsRes.error && Array.isArray(clipsRes.data)) {
      clips = clipsRes.data.map((r) => mapClipRow(r as Record<string, unknown>));
    }
    if (!timelineRes.error && timelineRes.data) {
      timeline = mapTimelineRow(timelineRes.data as Record<string, unknown>);
    } else if (clips.length > 0) {
      timeline = buildDefaultProductionTimeline({
        ownerId: verifiedOwnerId,
        productionRunId: activeRun.id,
        projectId,
        clips,
        fps: activeRun.fps,
      });
    }
    if (!finalAssetRes.error && finalAssetRes.data) {
      finalVideoAsset = mapVideoAssetRow(finalAssetRes.data as Record<string, unknown>);
    }
    if (!teaserAssetRes.error && teaserAssetRes.data) {
      teaserVideoAsset = mapVideoAssetRow(teaserAssetRes.data as Record<string, unknown>);
    }
    if (!subRes.error && subRes.data && typeof subRes.data.storage_path === "string") {
      subtitleStoragePath = subRes.data.storage_path;
    }
  }

  const effectiveGenerationResolution: VideoGenerationResolution =
    activeRun?.nativeResolution ?? generationResolution;
  const audioMode: ProductionAudioMode =
    activeRun?.audioMode ??
    (isPaidVoiceGenerationEnabled() ? "voice_bible_tts_mix" : "minimax_h3_native");
  const plannedForEstimate: PlannedClipSpec[] =
    scenes.length > 0
      ? planEpisodeClips({
          runKey: activeRun?.id ?? projectId,
          targetDurationSeconds,
          exportResolution: targetResolution,
          generationResolution: effectiveGenerationResolution,
          scenes,
        }).clips
      : [];

  const estimate =
    plannedForEstimate.length > 0
      ? estimatePhase4ProductionCosts({
          clips: plannedForEstimate,
          exportResolution: targetResolution,
          generationResolution: effectiveGenerationResolution,
          audioMode,
        })
      : null;

  const voicePlan = buildSceneVoiceTimeline({
    scenes,
    mascotBible: voiceSnap.mascotBible,
    npcAssignments: voiceSnap.npcAssignments,
    audioMode,
    allowPaidVoiceGeneration: isPaidVoiceGenerationEnabled(),
  });

  const combinedCharacters: CharacterReferenceSummary[] = [
    ...characters,
    ...seriesNonMascotRows.map((c) => {
      const slug = String(c.slug ?? "").toLowerCase();
      const binding = voicePlan.lockedBindings[slug];
      return {
        slug,
        name: String(c.name ?? slug),
        isOfficialMascot: false,
        identityLocked: c.design_status === "approved" && Boolean(c.identity_locked),
        visualSummary: `${String(c.hair_spec ?? "")} · ${String(c.outfit_spec ?? "")}`,
        accentHex: String(c.accent_color ?? "#38BDF8"),
        referenceStoragePath: null,
        referenceSignedUrl: null,
        voiceApproved: Boolean(binding),
        voiceProfileId: binding?.voiceProfileId ?? null,
        voiceVersion: binding?.version ?? null,
        npcAssignmentId: binding?.isNpc ? binding.voiceProfileId : null,
        providerVoiceId: binding?.providerVoiceId ?? null,
        voiceModelId: binding?.modelId ?? null,
      };
    }),
  ];

  // Include active NPC assignments that may speak in scenes even when not yet in `seriesNonMascotRows`
  const knownCharSlugs = new Set(combinedCharacters.map((c) => c.slug.toLowerCase()));
  for (const binding of Object.values(voicePlan.lockedBindings)) {
    if (!binding.isNpc) continue;
    const slug = binding.speakerSlug.toLowerCase();
    if (knownCharSlugs.has(slug)) continue;
    knownCharSlugs.add(slug);
    combinedCharacters.push({
      slug,
      name: binding.speakerName,
      isOfficialMascot: false,
      identityLocked: true,
      visualSummary: "Recurring NPC (Voice Bible Assignment)",
      accentHex: "#38BDF8",
      referenceStoragePath: null,
      referenceSignedUrl: null,
      voiceApproved: true,
      voiceProfileId: binding.voiceProfileId,
      voiceVersion: binding.version,
      npcAssignmentId: binding.voiceProfileId,
      providerVoiceId: binding.providerVoiceId,
      voiceModelId: binding.modelId,
    });
  }

  const { data: audioAssetRows } = await supabase
    .from("audio_assets")
    .select(
      "id, asset_type, scene_id, voice_profile_id, speaker_slug, dialogue_line_id, language, duration_seconds, offset_ms, volume_gain, storage_bucket, storage_path, metadata, created_at"
    )
    .eq("user_id", verifiedOwnerId)
    .eq("project_id", projectId)
    .order("created_at", { ascending: true })
    .limit(200);

  const nonMockAudioRows = Array.isArray(audioAssetRows)
    ? (audioAssetRows as Array<Record<string, unknown>>).filter((row) => {
        const meta =
          row.metadata && typeof row.metadata === "object"
            ? (row.metadata as Record<string, unknown>)
            : {};
        return meta.isMockPreview !== true && meta.provider !== "mock_preview";
      })
    : [];

  // Count append-only take versions per dialogue line across all real persisted voice_track rows
  const versionCountByDialogueLine = new Map<string, number>();
  for (const row of nonMockAudioRows) {
    if (row.asset_type && row.asset_type !== "voice_track") continue;
    const meta =
      row.metadata && typeof row.metadata === "object"
        ? (row.metadata as Record<string, unknown>)
        : {};
    const lineId = String(row.dialogue_line_id ?? meta.dialogueLineId ?? "").trim();
    if (!lineId) continue;
    versionCountByDialogueLine.set(lineId, (versionCountByDialogueLine.get(lineId) ?? 0) + 1);
  }

  const activeVoiceTakeByLine = new Map<string, ProductionAudioAssetTakeSummary>();
  for (const row of nonMockAudioRows) {
    if (row.asset_type && row.asset_type !== "voice_track") continue;
    const meta =
      row.metadata && typeof row.metadata === "object"
        ? (row.metadata as Record<string, unknown>)
        : {};
    if (meta.isActiveTake === false) continue;
    const lineId = String(row.dialogue_line_id ?? meta.dialogueLineId ?? "").trim();
    const storagePath = typeof row.storage_path === "string" ? row.storage_path.trim() : "";
    if (!lineId || !storagePath) continue;

    const takeVersion = Math.max(1, Math.round(toNum(meta.takeVersion, 1)));
    const modelId: KiosApiIdTtsModelId = normalizeKiosApiIdTtsModelId(
      meta.modelId,
      PRIMARY_TTS_MODEL_ID
    );
    const summary: ProductionAudioAssetTakeSummary = {
      id: String(row.id ?? ""),
      sceneId: typeof row.scene_id === "string" ? row.scene_id : null,
      dialogueLineId: lineId,
      speakerSlug: String(row.speaker_slug ?? meta.characterSlug ?? "").trim().toLowerCase(),
      storageBucket: "audio",
      storagePath,
      voiceProfileId: typeof row.voice_profile_id === "string" ? row.voice_profile_id : null,
      voiceProfileVersion:
        meta.voiceProfileVersion !== null && meta.voiceProfileVersion !== undefined
          ? Math.max(1, Math.round(toNum(meta.voiceProfileVersion, 1)))
          : null,
      voiceId: typeof meta.voiceId === "string" && meta.voiceId.trim() ? meta.voiceId.trim() : null,
      modelId,
      language: row.language === "en" ? "en" : "id",
      takeVersion,
      totalTakeVersions: Math.max(takeVersion, versionCountByDialogueLine.get(lineId) ?? 1),
      isActiveTake: true,
      idempotencyHash:
        typeof meta.idempotencyHash === "string" && meta.idempotencyHash.trim()
          ? meta.idempotencyHash.trim()
          : null,
      durationSeconds: Math.max(0, toNum(row.duration_seconds, 0)),
      startOffsetSeconds: Math.max(0, toNum(meta.startOffsetSeconds, 0)),
      offsetMs: Math.round(toNum(row.offset_ms, 0)),
      volumeGain: toNum(row.volume_gain, 1),
      estimatedCostIdr: Math.max(0, toNum(meta.estimatedCostIdr, 0)),
      billedCostIdr: Math.max(0, toNum(meta.billedCostIdr, toNum(meta.estimatedCostIdr, 0))),
      createdAt: typeof row.created_at === "string" ? row.created_at : null,
    };

    const existing = activeVoiceTakeByLine.get(lineId);
    if (!existing || summary.takeVersion >= existing.takeVersion) {
      activeVoiceTakeByLine.set(lineId, summary);
    }
  }

  const voiceAudioTakes: ProductionAudioAssetTakeSummary[] = [...activeVoiceTakeByLine.values()];

  // Hydrate persisted active audio_assets metadata back onto scene dialogue cues
  const hydratedScenes: CreativeSceneInput[] = scenes.map((scene) => ({
    ...scene,
    dialogueCues: scene.dialogueCues.map((cue) => {
      const take = activeVoiceTakeByLine.get(cue.id);
      if (!take) return cue;
      return {
        ...cue,
        audioAssetId: take.id,
        takeVersion: take.takeVersion,
        actualAudioDurationSec: take.durationSeconds > 0 ? take.durationSeconds : cue.actualAudioDurationSec,
        voiceProfileId: take.voiceProfileId ?? cue.voiceProfileId,
        providerVoiceId: take.voiceId ?? cue.providerVoiceId,
      };
    }),
  }));

  const audioSegments = nonMockAudioRows
    .filter((row) => {
      const meta =
        row.metadata && typeof row.metadata === "object"
          ? (row.metadata as Record<string, unknown>)
          : {};
      return meta.isActiveTake !== false;
    })
    .map((row, idx) => {
      const meta =
        row.metadata && typeof row.metadata === "object"
          ? (row.metadata as Record<string, unknown>)
          : {};
      const lipSync =
        meta.lipSync && typeof meta.lipSync === "object"
          ? (meta.lipSync as Record<string, unknown>)
          : null;
      const dur = toNum(row.duration_seconds, 0);
      return {
        id: String(row.id ?? `audio-${idx + 1}`),
        kind: "voice" as const,
        sceneId: typeof row.scene_id === "string" ? row.scene_id : null,
        speakerSlug: typeof row.speaker_slug === "string" ? row.speaker_slug : null,
        label: `${String(row.speaker_slug ?? "Voice")} · ${String(row.dialogue_line_id ?? `Cue ${idx + 1}`)}`,
        startSec: Math.max(0, toNum(meta.startOffsetSeconds, 0)),
        expectedDurationSec: dur > 0 ? dur : 1,
        actualAudioDurationSec: dur > 0 ? dur : null,
        hasAudioStream: Boolean(row.storage_path),
        offsetMs: Math.round(toNum(row.offset_ms, 0)),
        volume: toNum(row.volume_gain, 1),
        muted: false,
        hasVisemeTimestamps:
          lipSync?.status === "audio_derived_ready" &&
          Array.isArray(lipSync.visemeTimestamps) &&
          lipSync.visemeTimestamps.length > 0,
      };
    });

  const syncPlan = buildAudioSyncPlan({
    audioMode,
    clips: plannedForEstimate,
    segments: audioSegments,
  });

  const storySummary =
    typeof epRow?.synopsis === "string" && epRow.synopsis.trim().length > 0
      ? epRow.synopsis
      : String(pRow.idea_prompt ?? "");

  const genres = Array.isArray(pRow.genres) ? pRow.genres.map(String) : [];
  const contentType: "entertainment" | "informational" =
    pRow.content_type === "informational" ? "informational" : "entertainment";
  const workflowMode: ProductionWorkflowMode =
    pPkg.workflowMode === "post_youtube" || pPkg.workflowMode === "post_short"
      ? pPkg.workflowMode
      : String(pRow.platform ?? "youtube") === "youtube"
        ? "post_youtube"
        : "post_short";
  const shortFormPlatforms: ShortFormTargetPlatform[] | undefined = Array.isArray(
    pPkg.shortFormPlatforms
  )
    ? pPkg.shortFormPlatforms.filter(
        (p): p is ShortFormTargetPlatform =>
          p === "tiktok" || p === "youtube_shorts"
      )
    : undefined;
  const informationalSelection: InformationalContentSelection | null =
    resolveInformationalSelectionFromRecord({
      contentType,
      packaging: pPkg,
      informationalCategory:
        typeof pPkg.informationalCategory === "string" ? pPkg.informationalCategory : null,
      presentationStyle:
        typeof pPkg.presentationStyle === "string" ? pPkg.presentationStyle : null,
      genres,
    });
  const informationalCategory =
    informationalSelection?.primaryCategory ??
    (typeof pPkg.informationalCategory === "string" && pPkg.informationalCategory.trim()
      ? pPkg.informationalCategory.trim()
      : null);
  const presentationStyle: InformationalPresentationStyle | null =
    informationalSelection?.primaryPresentationStyle ??
    (pPkg.presentationStyle === "documentary" ||
    pPkg.presentationStyle === "explainer" ||
    pPkg.presentationStyle === "storytelling" ||
    pPkg.presentationStyle === "investigative" ||
    pPkg.presentationStyle === "timeline" ||
    pPkg.presentationStyle === "case_study"
      ? pPkg.presentationStyle
      : null);
  const narratorSlug: MascotSlug | null =
    pPkg.narratorSlug === "neoz" ||
    pPkg.narratorSlug === "vara" ||
    pPkg.narratorSlug === "yuji"
      ? pPkg.narratorSlug
      : null;
  // Permanent Anime Style Lock: contentType strictly binds the visual profile
  // across video generation and assembly (never drifted by stale metadata).
  const styleLock = resolvePermanentAnimeStyleLock({
    contentType,
    genres,
    informationalCategory,
    presentationStyle,
    informationalSelection,
    ideaPrompt: String(pRow.idea_prompt ?? ""),
    aspectRatio,
    visualIntensity:
      typeof pPkg.visualIntensity === "string"
        ? normalizeVisualIntensityId(pPkg.visualIntensity)
        : null,
    entertainmentPalette:
      typeof pPkg.entertainmentPalette === "string"
        ? normalizeEntertainmentPaletteId(pPkg.entertainmentPalette)
        : null,
  });
  const visualProfileConfig = resolveProjectVisualProfileConfig({
    contentType,
    genres,
    informationalCategory,
    presentationStyle,
    informationalSelection,
    ideaPrompt: String(pRow.idea_prompt ?? ""),
    overrideProfile: styleLock.lockedProfile,
    overrideIntensity:
      typeof pPkg.visualIntensity === "string"
        ? normalizeVisualIntensityId(pPkg.visualIntensity)
        : null,
    overridePalette:
      styleLock.lockedProfile === "entertainment_anime" &&
      typeof pPkg.entertainmentPalette === "string"
        ? normalizeEntertainmentPaletteId(pPkg.entertainmentPalette)
        : null,
    overrideFlags:
      pPkg.visualEffectFlags && typeof pPkg.visualEffectFlags === "object"
        ? (pPkg.visualEffectFlags as Partial<CompositingEffectFlags>)
        : null,
    aspectRatio,
  });
  const motionMode: AnimeMotionMode = isAnimeMotionMode(pPkg.motionMode)
    ? pPkg.motionMode
    : "smooth_24fps";
  const researchRecord: InformationalResearchRecord | null =
    pPkg.researchRecord && typeof pPkg.researchRecord === "object" && !Array.isArray(pPkg.researchRecord)
      ? (pPkg.researchRecord as InformationalResearchRecord)
      : null;

  let publishingPackage =
    clips.length > 0 || plannedForEstimate.length > 0
      ? buildPublishingPackage({
          productionRunId: activeRun?.id ?? projectId,
          projectId,
          projectTitle: String(pRow.title ?? "SHAA Anime"),
          seriesId: typeof pRow.series_id === "string" ? pRow.series_id : null,
          episodeTitle: typeof epRow?.title === "string" ? epRow.title : null,
          episodeNumber:
            epRow?.episode_number !== undefined && epRow?.episode_number !== null
              ? Math.round(toNum(epRow.episode_number, 1))
              : null,
          contentType,
          platform: String(pRow.platform ?? "youtube"),
          aspectRatio,
          storySummary,
          genres,
          informationalSelection,
          presenterSlug,
          language: dialogueLanguage,
          clips: clips.length > 0 ? clips : plannedForEstimate,
          finalExportStoragePath: finalVideoAsset?.storagePath ?? null,
          teaserExportStoragePath: teaserVideoAsset?.storagePath ?? null,
        })
      : null;

  if (publishingPackage && supabase && activeRun?.id) {
    const { data: savedPkgRow } = await supabase
      .from("production_publishing_packages")
      .select("*")
      .eq("user_id", verifiedOwnerId)
      .eq("production_run_id", activeRun.id)
      .maybeSingle();
    const persistedSocial = extractSocialMetadataFromPublishingRow(
      (savedPkgRow as Record<string, unknown> | null) ?? null
    );
    if (persistedSocial) {
      publishingPackage = {
        ...applySocialMetadataToPublishingPackage(publishingPackage, persistedSocial),
        id: String((savedPkgRow as Record<string, unknown>).id ?? ""),
      };
    }
  }

  const projectProviderSnapshot = parsePersistedProviderSnapshot(
    pPkg.providerConfigSnapshot
  );
  const activeRunProviderSnapshot = parsePersistedProviderSnapshot(
    activeRun?.diagnostics?.providerSnapshot
  );

  return {
    paidVideoGenerationEnabled: isPaidVideoGenerationEnabled(),
    paidVoiceGenerationEnabled: isPaidVoiceGenerationEnabled(),
    phase4TablesReady,
    activeVideoProvider,
    activeVideoProviderStatus,
    activeRunVideoProvider: activeRunProviderSnapshot?.videoProvider ?? null,
    activeRunVideoModel: activeRunProviderSnapshot?.videoModel ?? null,
    configuredVideoProviders,
    activeVoiceProvider:
      projectProviderSnapshot?.ttsProvider ??
      configuredVoiceProviders[0]?.id ??
      "kiosapi_id",
    activeRunVoiceProvider: activeRunProviderSnapshot?.ttsProvider ?? null,
    activeRunVoiceModel: activeRunProviderSnapshot?.ttsModel ?? null,
    configuredVoiceProviders,
    ffmpegAvailable: ffmpegInfo.available,
    ffmpegVersion: ffmpegInfo.versionLine,
    ffmpegInstallHint: ffmpegInfo.installHint || FFMPEG_WINDOWS_INSTALL_HINT,
    availableProjects,
    stage3CreativeApprovalStatus,
    stage4CharactersApproved,
    project: {
      id: projectId,
      episodeId: typeof epRow?.id === "string" ? epRow.id : null,
      title: String(pRow.title ?? ""),
      episodeTitle: typeof epRow?.title === "string" ? epRow.title : null,
      episodeNumber:
        epRow?.episode_number !== undefined && epRow?.episode_number !== null
          ? Math.round(toNum(epRow.episode_number, 1))
          : null,
      storySummary,
      contentType,
      genres,
      platform: String(pRow.platform ?? "youtube"),
      workflowMode,
      shortFormPlatforms,
      informationalCategory,
      presentationStyle,
      informationalSelection,
      presenterSlug,
      presenterSlugs,
      narratorSlug,
      mainCastSlugs,
      dialogueLanguage,
      aspectRatio,
      generationResolution: effectiveGenerationResolution,
      targetResolution,
      targetDurationSeconds,
      visualProfileConfig,
      motionMode,
      videoProvider: projectProviderSnapshot?.videoProvider ?? null,
      videoModel: projectProviderSnapshot?.videoModel ?? null,
      voiceProvider: projectProviderSnapshot?.ttsProvider ?? null,
      voiceModel: projectProviderSnapshot?.ttsModel ?? null,
      researchRecord,
    },
    scenes: hydratedScenes,
    characters: combinedCharacters,
    approval: latestStage5ApprovalRow
      ? mapApprovalRow(latestStage5ApprovalRow)
      : null,
    estimate,
    activeRun,
    clips,
    timeline,
    finalVideoAsset,
    teaserVideoAsset,
    subtitleStoragePath,
    publishingPackage,
    voiceAudioTakes,
    voiceBudgetControl,
    voicePresetConflicts: voiceSnap.presetConflicts ?? [],
    voiceReadiness: {
      ready: voicePlan.ready,
      status: voicePlan.status,
      missingSpeakers: voicePlan.missingSpeakers,
    },
    audioSyncDiagnostics: {
      targetLufs: syncPlan.profile.targetIntegratedLufs,
      warnings: syncPlan.diagnostics.warnings,
      errors: syncPlan.diagnostics.errors,
      lipSyncStatus: syncPlan.diagnostics.lipSyncStatus,
    },
  };
}
