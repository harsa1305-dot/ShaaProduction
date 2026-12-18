import {
  calculateKiosApiIdVideoCostIdr,
  calculateMiniMaxClipCostUsd,
  ProviderError,
  type CreateKiosApiIdVideoInput,
  type CreateMiniMaxVideoInput,
  type CreateMiniMaxVideoResult,
  type DownloadedVideoResult,
  type KiosApiIdDownloadedVideo,
  type KiosApiIdJobStatusResult,
  type KiosApiIdVideoJobAccepted,
  type KiosApiVerificationResult,
  type KiosApiVideoTask,
} from "@/lib/providers";
import {
  getCurrencyForVideoProvider,
  mapUnifiedInputToKiosApiIdRequest,
  mapUnifiedInputToKiosApiRequest,
  VIDEO_PROVIDER_SPECS,
} from "./provider-capabilities";
import {
  PAID_VIDEO_GENERATION_ENABLED,
  type MediaProviderStateRecord,
  type MediaProviderStatus,
  type UnifiedVideoJobInput,
  type VideoCurrency,
  type VideoJobRecord,
  type VideoJobStatus,
  type VideoProviderId,
} from "./types";

export interface PrimaryVideoAdapter {
  verifyConnection(timeoutMs?: number): Promise<KiosApiVerificationResult>;
  createVideoTask(
    input: CreateMiniMaxVideoInput,
    options?: { timeoutMs?: number; retry?: { maxAttempts?: number } }
  ): Promise<CreateMiniMaxVideoResult>;
  getVideoTaskStatus(taskId: string): Promise<KiosApiVideoTask>;
  downloadVideoContent(taskId: string): Promise<DownloadedVideoResult>;
}

export interface SecondaryVideoAdapter {
  createVideoJob(
    input: CreateKiosApiIdVideoInput,
    options?: { timeoutMs?: number; retry?: { maxAttempts?: number } }
  ): Promise<KiosApiIdVideoJobAccepted>;
  getVideoJobStatus(jobId: string): Promise<KiosApiIdJobStatusResult>;
  downloadVideo(jobId: string): Promise<KiosApiIdDownloadedVideo>;
}

export interface VideoRouterCostLedgerEntry {
  userId: string;
  projectId?: string | null;
  productionJobId?: string | null;
  videoProviderJobId: string;
  billingIdempotencyKey: string;
  provider: VideoProviderId;
  modelId: string;
  recordType: "estimate" | "actual" | "refund";
  currency: VideoCurrency;
  units: number;
  unitType: "seconds";
  unitPrice: number;
  totalCost: number;
  metadata?: Record<string, unknown>;
}

export interface VideoRouterProviderLogEntry {
  userId: string;
  projectId?: string | null;
  productionJobId?: string | null;
  provider: VideoProviderId;
  endpoint: string;
  httpMethod: "GET" | "POST";
  httpStatus?: number | null;
  modelId?: string | null;
  durationMs: number;
  success: boolean;
  errorMessage?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ReserveVideoJobInput {
  userId: string;
  projectId: string | null;
  productionJobId: string | null;
  sceneId: string | null;
  idempotencyKey: string;
  provider: VideoProviderId;
  modelId: string;
  currency: VideoCurrency;
  estimatedCost: number;
  requestPayload: Record<string, unknown>;
}

/**
 * Strictly omits `provider`, `modelId`, and `currency` because those binding columns
 * are permanently immutable on `video_provider_jobs` from row creation.
 */
export interface UpdateVideoJobPatch {
  providerTaskId?: string | null;
  status?: VideoJobStatus;
  estimatedCost?: number;
  actualCost?: number | null;
  outputUrl?: string | null;
  storagePath?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  billingRecorded?: boolean;
  attemptCount?: number;
  completedAt?: string | null;
}

export interface UpsertProviderStatePatch {
  activeProvider: VideoProviderId;
  status: MediaProviderStatus;
  fallbackReason: string | null;
  activatedAt: string | null;
  lastVerifiedAt?: string | null;
  manualReactivatedAt?: string | null;
}

/**
 * Persistent storage contract for VideoProviderRouter.
 * Guarantees provider state and job provider bindings survive restarts/refreshes/deployments.
 */
export interface VideoRouterStore {
  getOrInitProviderState(userId: string): Promise<MediaProviderStateRecord>;
  saveProviderState(
    userId: string,
    patch: UpsertProviderStatePatch
  ): Promise<MediaProviderStateRecord>;
  getJobById(userId: string, jobId: string): Promise<VideoJobRecord | null>;
  getJobByIdempotencyKey(
    userId: string,
    idempotencyKey: string
  ): Promise<VideoJobRecord | null>;
  reserveJob(
    input: ReserveVideoJobInput
  ): Promise<{ job: VideoJobRecord; created: boolean }>;
  updateJob(
    userId: string,
    jobId: string,
    patch: UpdateVideoJobPatch
  ): Promise<VideoJobRecord>;
  recordCost(entry: VideoRouterCostLedgerEntry): Promise<void>;
  recordLog(entry: VideoRouterProviderLogEntry): Promise<void>;
}

export interface SubmitVideoJobResult {
  job: VideoJobRecord;
  providerState: MediaProviderStateRecord;
  deduplicated: boolean;
  fallbackTriggered: boolean;
  reconciliationRequired: boolean;
}

export interface PollVideoJobResult {
  job: VideoJobRecord;
  providerUsed: VideoProviderId;
  billingRecordedNow: boolean;
  skippedUpstreamPoll: boolean;
}

export interface DownloadVideoJobResult {
  job: VideoJobRecord;
  providerUsed: VideoProviderId;
  contentType: string;
  contentLength: number;
  bytes: Uint8Array;
  durationMs: number;
}

export interface ReactivatePrimaryResult {
  reactivated: boolean;
  failureReason: string | null;
  providerState: MediaProviderStateRecord;
  verification: KiosApiVerificationResult;
  billedCostUsd: 0;
  billedCostIdr: 0;
}

export interface VideoProviderRouterOptions {
  store: VideoRouterStore;
  primaryAdapter: PrimaryVideoAdapter | (() => PrimaryVideoAdapter);
  secondaryAdapter: SecondaryVideoAdapter | (() => SecondaryVideoAdapter);
  /**
   * Explicit gate to prevent accidental paid video generation.
   * Defaults strictly to `PAID_VIDEO_GENERATION_ENABLED` (`false`).
   * May be set to `true` ONLY in isolated mock tests or future approved production workers.
   */
  allowPaidVideoGeneration?: boolean;
  now?: () => Date;
}

function resolveAdapter<T>(provider: T | (() => T)): T {
  return typeof provider === "function" ? (provider as () => T)() : provider;
}

function assertValidIdempotencyKey(raw: string): string {
  const clean = raw.trim();
  if (clean.length < 8 || clean.length > 160) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Video job idempotencyKey must be between 8 and 160 non-whitespace characters.",
    });
  }
  return clean;
}

export interface SelectVideoProviderResult {
  selected: boolean;
  provider: VideoProviderId;
  failureReason: string | null;
  providerState: MediaProviderStateRecord;
  verification: KiosApiVerificationResult | null;
  billedCostUsd: 0;
  billedCostIdr: 0;
}

function computePrimaryEstimate(input: UnifiedVideoJobInput): {
  modelId: string;
  estimatedCost: number;
  unitPrice: number;
} {
  const modelId = input.selectedModelId?.trim() || "MiniMax-H3";
  if (!VIDEO_PROVIDER_SPECS.kiosapi.models.includes(modelId)) {
    throw new ProviderError({
      provider: "kiosapi",
      code: "VALIDATION_ERROR",
      retryable: false,
      endpoint: "https://kiosapi.com/v1/videos",
      message: `Model '${modelId}' tidak kompatibel dengan provider KiosAPI.com. Didukung: ${VIDEO_PROVIDER_SPECS.kiosapi.models.join(", ")}.`,
    });
  }
  const estimatedCost = calculateMiniMaxClipCostUsd(input.seconds, input.resolution);
  return {
    modelId,
    estimatedCost,
    unitPrice: Math.round((estimatedCost / input.seconds) * 1_000_000) / 1_000_000,
  };
}

function computeSecondaryEstimate(input: UnifiedVideoJobInput): {
  modelId: "minimax/h3" | "minimax/h3-i2v";
  estimatedCost: number;
  unitPrice: number;
} {
  const explicitModel = input.selectedModelId?.trim();
  if (explicitModel && !VIDEO_PROVIDER_SPECS.kiosapi_id.models.includes(explicitModel)) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      endpoint: "https://api.kiosapi.id/v1/videos/generations",
      message: `Model '${explicitModel}' tidak kompatibel dengan provider Kiosapi.id. Didukung: ${VIDEO_PROVIDER_SPECS.kiosapi_id.models.join(", ")}.`,
    });
  }
  const option: "768p" | "2k" = input.resolution === "768P" ? "768p" : "2k";
  const calc = calculateKiosApiIdVideoCostIdr({
    durationSeconds: input.seconds,
    option,
  });
  const modelId: "minimax/h3" | "minimax/h3-i2v" =
    explicitModel === "minimax/h3"
      ? "minimax/h3"
      : explicitModel === "minimax/h3-i2v"
        ? "minimax/h3-i2v"
        : Boolean(input.fallbackImageBase64 && input.fallbackImageMime)
          ? "minimax/h3-i2v"
          : "minimax/h3";
  return {
    modelId,
    estimatedCost: calc.netIdr,
    unitPrice: calc.unitPriceIdr,
  };
}

/**
 * Owner-Controlled Video Provider Router:
 * - KiosAPI.com (`kiosapi` — MiniMax-H3, USD billing)
 * - Kiosapi.id  (`kiosapi_id` — minimax/h3 & minimax/h3-i2v, IDR billing)
 *
 * Guarantees:
 *   1. NO primary/backup hierarchy and NO automatic fallback or automatic provider switching.
 *   2. Executes STRICTLY the owner-selected provider (per-job `selectedProvider` or persisted
 *      `media_provider_state.activeProvider`) and owner-selected model.
 *   3. On ANY upstream error (including `INSUFFICIENT_BALANCE`), fails cleanly without switching
 *      providers so the owner retains 100% billing & provider control.
 *   4. Every job permanently binds to its creating provider for polling & download.
 *   5. Completed jobs are never recreated; duplicate idempotency keys and timeouts never cause duplicate billing.
 */
export class VideoProviderRouter {
  private readonly store: VideoRouterStore;
  private readonly primaryAdapterProvider: PrimaryVideoAdapter | (() => PrimaryVideoAdapter);
  private readonly secondaryAdapterProvider:
    | SecondaryVideoAdapter
    | (() => SecondaryVideoAdapter);
  private readonly allowPaidVideoGeneration: boolean;
  private readonly now: () => Date;

  constructor(options: VideoProviderRouterOptions) {
    this.store = options.store;
    this.primaryAdapterProvider = options.primaryAdapter;
    this.secondaryAdapterProvider = options.secondaryAdapter;
    this.allowPaidVideoGeneration =
      options.allowPaidVideoGeneration ?? PAID_VIDEO_GENERATION_ENABLED;
    this.now = options.now ?? (() => new Date());
  }

  async getProviderState(ownerId: string): Promise<MediaProviderStateRecord> {
    return this.store.getOrInitProviderState(ownerId);
  }

  /**
   * Submits a new video generation job with strict idempotency, persistent provider routing,
   * exact insufficient-balance fallback, and zero duplicate billing.
   */
  async submitVideoJob(
    ownerId: string,
    input: UnifiedVideoJobInput
  ): Promise<SubmitVideoJobResult> {
    if (!this.allowPaidVideoGeneration) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "UNSUPPORTED_CAPABILITY",
        retryable: false,
        message:
          "Paid video generation is disabled (PAID_VIDEO_GENERATION_ENABLED=false). Explicit studio owner approval is required before live video submission.",
      });
    }

    const idempotencyKey = assertValidIdempotencyKey(input.idempotencyKey);
    const providerState = await this.store.getOrInitProviderState(ownerId);

    // 1. Strict Idempotency & Duplicate Billing Protection BEFORE any upstream network call
    const existing = await this.store.getJobByIdempotencyKey(ownerId, idempotencyKey);
    if (existing) {
      if (
        existing.status === "completed" ||
        existing.status === "queued" ||
        existing.status === "in_progress"
      ) {
        return {
          job: existing,
          providerState,
          deduplicated: true,
          fallbackTriggered: false,
          reconciliationRequired: false,
        };
      }

      if (existing.status === "submitting" || existing.status === "reconciling") {
        // Ambiguous timeout or concurrent in-flight submission: NEVER submit again blindly!
        return {
          job: existing,
          providerState,
          deduplicated: true,
          fallbackTriggered: false,
          reconciliationRequired: true,
        };
      }

      if (existing.status === "failed" && existing.providerTaskId) {
        // Upstream had already created a task that failed; require a new idempotencyKey to start a fresh job
        throw new ProviderError({
          provider: existing.provider,
          code: "VALIDATION_ERROR",
          retryable: false,
          message: `Idempotency key '${idempotencyKey}' already bound to failed upstream task '${existing.providerTaskId}'. Use a new idempotency key to create a replacement job.`,
        });
      }
    }

    // Determine target provider strictly from owner selection (per-job override or persisted state)
    const activeProvider = input.selectedProvider ?? providerState.activeProvider;
    const initialEstimate =
      activeProvider === "kiosapi"
        ? computePrimaryEstimate(input)
        : computeSecondaryEstimate(input);

    // 2. Reserve persistent job row BEFORE invoking upstream provider.
    //    `provider`, `modelId`, and `currency` are immutable from row creation:
    //    reuse a clean pre-submission failed row ONLY when provider & model match;
    //    otherwise insert a fresh immutable row for the active provider.
    let reservedJob: VideoJobRecord;
    if (
      existing &&
      existing.status === "failed" &&
      !existing.providerTaskId &&
      existing.provider === activeProvider &&
      existing.modelId === initialEstimate.modelId
    ) {
      reservedJob = await this.store.updateJob(ownerId, existing.id, {
        estimatedCost: initialEstimate.estimatedCost,
        status: "submitting",
        errorCode: null,
        errorMessage: null,
        attemptCount: existing.attemptCount + 1,
      });
    } else {
      const reservation = await this.store.reserveJob({
        userId: ownerId,
        projectId: input.projectId ?? null,
        productionJobId: input.productionJobId ?? null,
        sceneId: input.sceneId ?? null,
        idempotencyKey,
        provider: activeProvider,
        modelId: initialEstimate.modelId,
        currency: getCurrencyForVideoProvider(activeProvider),
        estimatedCost: initialEstimate.estimatedCost,
        requestPayload: {
          prompt: input.prompt,
          seconds: input.seconds,
          resolution: input.resolution,
          aspectRatio: input.aspectRatio,
          generateAudio: input.generateAudio ?? true,
        },
      });

      if (!reservation.created) {
        // Concurrent request won the unique idempotency constraint — NEVER bill twice!
        return {
          job: reservation.job,
          providerState,
          deduplicated: true,
          fallbackTriggered: false,
          reconciliationRequired:
            reservation.job.status === "submitting" ||
            reservation.job.status === "reconciling",
        };
      }
      reservedJob = reservation.job;
    }

    // 3. Route according to persistent active_provider
    if (activeProvider === "kiosapi_id") {
      // Fallback already active -> NEVER auto-revert to KiosAPI.com
      const boundJob = await this.submitToSecondaryKiosApiId(ownerId, reservedJob, input);
      return {
        job: boundJob,
        providerState,
        deduplicated: false,
        fallbackTriggered: false,
        reconciliationRequired: false,
      };
    }

    // Primary active -> submit to KiosAPI.com (`POST /v1/videos`)
    const primaryReq = mapUnifiedInputToKiosApiRequest(input);
    const primary = resolveAdapter(this.primaryAdapterProvider);

    try {
      // Strict maxAttempts: 1 on POST prevents hidden adapter retries from creating duplicate video billing
      const res = await primary.createVideoTask(primaryReq, { retry: { maxAttempts: 1 } });

      // Write-once providerTaskId (NULL -> valid non-empty value); provider/model/currency stay immutable
      const boundJob = await this.store.updateJob(ownerId, reservedJob.id, {
        providerTaskId: res.task.id,
        status: res.task.status,
        estimatedCost: res.reservedCostUsd,
        errorCode: null,
        errorMessage: null,
        completedAt:
          res.task.status === "completed" ? this.now().toISOString() : null,
      });

      await this.store.recordLog({
        userId: ownerId,
        projectId: boundJob.projectId,
        productionJobId: boundJob.productionJobId,
        provider: "kiosapi",
        endpoint: "https://kiosapi.com/v1/videos",
        httpMethod: "POST",
        httpStatus: 200,
        modelId: boundJob.modelId,
        durationMs: res.durationMs,
        success: true,
        metadata: {
          jobId: boundJob.id,
          providerTaskId: boundJob.providerTaskId,
          idempotencyKey,
          reservedCostUsd: res.reservedCostUsd,
        },
      });

      await this.store.recordCost({
        userId: ownerId,
        projectId: boundJob.projectId,
        productionJobId: boundJob.productionJobId,
        videoProviderJobId: boundJob.id,
        billingIdempotencyKey: `video_job:${boundJob.id}:estimate`,
        provider: "kiosapi",
        modelId: boundJob.modelId,
        recordType: "estimate",
        currency: "USD",
        units: input.seconds,
        unitType: "seconds",
        unitPrice:
          Math.round((res.reservedCostUsd / Math.max(1, input.seconds)) * 1_000_000) /
          1_000_000,
        totalCost: res.reservedCostUsd,
        metadata: {
          videoJobId: boundJob.id,
          providerTaskId: boundJob.providerTaskId,
          idempotencyKey,
        },
      });

      return {
        job: boundJob,
        providerState,
        deduplicated: false,
        fallbackTriggered: false,
        reconciliationRequired: false,
      };
    } catch (err) {
      const providerErr =
        err instanceof ProviderError
          ? err
          : new ProviderError({
              provider: "kiosapi",
              code: "UNKNOWN_ERROR",
              retryable: false,
              message: err instanceof Error ? err.message : "Primary video submit failed",
              cause: err,
            });

      await this.store.recordLog({
        userId: ownerId,
        projectId: reservedJob.projectId,
        productionJobId: reservedJob.productionJobId,
        provider: "kiosapi",
        endpoint: "https://kiosapi.com/v1/videos",
        httpMethod: "POST",
        httpStatus: providerErr.httpStatus ?? null,
        modelId: reservedJob.modelId,
        durationMs: 0,
        success: false,
        errorMessage: providerErr.message,
        metadata: {
          jobId: reservedJob.id,
          idempotencyKey,
          errorCode: providerErr.code,
        },
      });

      // STRICT OWNER-CONTROLLED INVARIANT:
      // NEVER auto-switch provider and NEVER trigger automatic fallback on ANY error
      // (including INSUFFICIENT_BALANCE, 401, 402, 403, 429, 502, 504, timeout, or network error).
      // Ambiguous timeout/network enters `reconciling` and locks out re-routing; all other errors
      // mark this job `failed` with actualCost = 0 on confirmed insufficient balance so the owner
      // can top up or manually select another provider.
      const isAmbiguousNetworkOutcome =
        providerErr.code === "TIMEOUT" || providerErr.code === "NETWORK_ERROR";

      await this.store.updateJob(ownerId, reservedJob.id, {
        status: isAmbiguousNetworkOutcome ? "reconciling" : "failed",
        ...(providerErr.code === "INSUFFICIENT_BALANCE" ? { actualCost: 0 } : {}),
        errorCode: providerErr.code,
        errorMessage: providerErr.message,
      });

      throw providerErr;
    }
  }

  private async submitToSecondaryKiosApiId(
    ownerId: string,
    reservedJob: VideoJobRecord,
    input: UnifiedVideoJobInput
  ): Promise<VideoJobRecord> {
    let secondaryReq: CreateKiosApiIdVideoInput;
    try {
      secondaryReq = mapUnifiedInputToKiosApiIdRequest(input);
    } catch (validationErr) {
      const mappedErr =
        validationErr instanceof ProviderError
          ? validationErr
          : new ProviderError({
              provider: "kiosapi_id",
              code: "VALIDATION_ERROR",
              retryable: false,
              message:
                validationErr instanceof Error
                  ? validationErr.message
                  : "Invalid Kiosapi.id fallback request",
            });
      await this.store.updateJob(ownerId, reservedJob.id, {
        status: "failed",
        errorCode: mappedErr.code,
        errorMessage: mappedErr.message,
      });
      throw mappedErr;
    }

    const estimate = computeSecondaryEstimate(input);
    const secondary = resolveAdapter(this.secondaryAdapterProvider);

    try {
      // Strict maxAttempts: 1 protects against duplicate IDR billing on ambiguous timeouts
      const accepted = await secondary.createVideoJob(secondaryReq, {
        retry: { maxAttempts: 1 },
      });

      // Write-once providerTaskId (NULL -> accepted.jobId); provider/model/currency stay immutable
      const boundJob = await this.store.updateJob(ownerId, reservedJob.id, {
        providerTaskId: accepted.jobId,
        status: "in_progress",
        estimatedCost: accepted.estimateRupiah,
        errorCode: null,
        errorMessage: null,
      });

      await this.store.recordLog({
        userId: ownerId,
        projectId: boundJob.projectId,
        productionJobId: boundJob.productionJobId,
        provider: "kiosapi_id",
        endpoint: "https://api.kiosapi.id/v1/videos/generations",
        httpMethod: "POST",
        httpStatus: 202,
        modelId: boundJob.modelId,
        durationMs: accepted.durationMs,
        success: true,
        metadata: {
          jobId: boundJob.id,
          providerTaskId: boundJob.providerTaskId,
          idempotencyKey: boundJob.idempotencyKey,
          estimateRupiah: accepted.estimateRupiah,
        },
      });

      await this.store.recordCost({
        userId: ownerId,
        projectId: boundJob.projectId,
        productionJobId: boundJob.productionJobId,
        videoProviderJobId: boundJob.id,
        billingIdempotencyKey: `video_job:${boundJob.id}:estimate`,
        provider: "kiosapi_id",
        modelId: boundJob.modelId,
        recordType: "estimate",
        currency: "IDR",
        units: accepted.durationSeconds,
        unitType: "seconds",
        unitPrice: estimate.unitPrice,
        totalCost: accepted.estimateRupiah,
        metadata: {
          videoJobId: boundJob.id,
          providerTaskId: boundJob.providerTaskId,
          idempotencyKey: boundJob.idempotencyKey,
        },
      });

      return boundJob;
    } catch (err) {
      const providerErr =
        err instanceof ProviderError
          ? err
          : new ProviderError({
              provider: "kiosapi_id",
              code: "UNKNOWN_ERROR",
              retryable: false,
              message: err instanceof Error ? err.message : "Kiosapi.id video submit failed",
              cause: err,
            });

      const isAmbiguous =
        providerErr.code === "TIMEOUT" || providerErr.code === "NETWORK_ERROR";

      await this.store.updateJob(ownerId, reservedJob.id, {
        status: isAmbiguous ? "reconciling" : "failed",
        ...(providerErr.code === "INSUFFICIENT_BALANCE" ? { actualCost: 0 } : {}),
        errorCode: providerErr.code,
        errorMessage: providerErr.message,
      });

      await this.store.recordLog({
        userId: ownerId,
        projectId: reservedJob.projectId,
        productionJobId: reservedJob.productionJobId,
        provider: "kiosapi_id",
        endpoint: "https://api.kiosapi.id/v1/videos/generations",
        httpMethod: "POST",
        httpStatus: providerErr.httpStatus ?? null,
        modelId: estimate.modelId,
        durationMs: 0,
        success: false,
        errorMessage: providerErr.message,
        metadata: {
          jobId: reservedJob.id,
          idempotencyKey: reservedJob.idempotencyKey,
          errorCode: providerErr.code,
        },
      });

      throw providerErr;
    }
  }

  /**
   * Polls a video job STRICTLY via the provider bound to `job.provider` (NEVER `active_provider`).
   * Completed jobs return immediately without calling upstream or re-recording billing.
   */
  async pollVideoJob(ownerId: string, jobId: string): Promise<PollVideoJobResult> {
    const job = await this.store.getJobById(ownerId, jobId);
    if (!job) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Video job '${jobId}' not found for studio owner.`,
      });
    }

    // Completed jobs are terminal — never poll upstream or re-bill
    if (job.status === "completed") {
      return {
        job,
        providerUsed: job.provider,
        billingRecordedNow: false,
        skippedUpstreamPoll: true,
      };
    }

    if (!job.providerTaskId) {
      throw new ProviderError({
        provider: job.provider,
        code: "TASK_NOT_READY",
        retryable: false,
        message: `Video job '${job.id}' does not have an upstream provider_task_id yet (status=${job.status}).`,
      });
    }

    if (job.provider === "kiosapi") {
      const primary = resolveAdapter(this.primaryAdapterProvider);
      const task = await primary.getVideoTaskStatus(job.providerTaskId);

      const isCompleted = task.status === "completed";
      const isFailed = task.status === "failed";
      const actualCost = job.billingRecorded
        ? job.actualCost
        : isCompleted
          ? job.estimatedCost
          : isFailed
            ? 0
            : null;
      const shouldRecordBilling = isCompleted && !job.billingRecorded;
      const shouldRecordRefund = isFailed && task.quotaRefunded && !job.billingRecorded;

      const updated = await this.store.updateJob(ownerId, job.id, {
        status: task.status,
        actualCost,
        outputUrl: isCompleted
          ? `https://kiosapi.com/v1/videos/${encodeURIComponent(job.providerTaskId)}/content`
          : job.outputUrl,
        errorCode: isFailed ? "TASK_FAILED" : null,
        errorMessage: task.errorMessage,
        completedAt: isCompleted ? this.now().toISOString() : null,
        billingRecorded:
          job.billingRecorded || shouldRecordBilling || shouldRecordRefund,
      });

      await this.store.recordLog({
        userId: ownerId,
        projectId: updated.projectId,
        productionJobId: updated.productionJobId,
        provider: "kiosapi",
        endpoint: `https://kiosapi.com/v1/videos/${encodeURIComponent(job.providerTaskId)}`,
        httpMethod: "GET",
        httpStatus: 200,
        modelId: updated.modelId,
        durationMs: 0,
        success: !isFailed,
        errorMessage: task.errorMessage,
        metadata: {
          videoJobId: updated.id,
          status: task.status,
          progress: task.progress,
        },
      });

      if (shouldRecordBilling && actualCost !== null) {
        await this.store.recordCost({
          userId: ownerId,
          projectId: updated.projectId,
          productionJobId: updated.productionJobId,
          videoProviderJobId: updated.id,
          billingIdempotencyKey: `video_job:${updated.id}:actual`,
          provider: "kiosapi",
          modelId: updated.modelId,
          recordType: "actual",
          currency: "USD",
          units: 1,
          unitType: "seconds",
          unitPrice: actualCost,
          totalCost: actualCost,
          metadata: {
            videoJobId: updated.id,
            providerTaskId: updated.providerTaskId,
            idempotencyKey: updated.idempotencyKey,
          },
        });
      } else if (shouldRecordRefund) {
        await this.store.recordCost({
          userId: ownerId,
          projectId: updated.projectId,
          productionJobId: updated.productionJobId,
          videoProviderJobId: updated.id,
          billingIdempotencyKey: `video_job:${updated.id}:refund`,
          provider: "kiosapi",
          modelId: updated.modelId,
          recordType: "refund",
          currency: "USD",
          units: 0,
          unitType: "seconds",
          unitPrice: 0,
          totalCost: 0,
          metadata: {
            videoJobId: updated.id,
            providerTaskId: updated.providerTaskId,
            quotaRefunded: true,
          },
        });
      }

      return {
        job: updated,
        providerUsed: "kiosapi",
        billingRecordedNow: shouldRecordBilling,
        skippedUpstreamPoll: false,
      };
    }

    // Bound to secondary Kiosapi.id (`GET /v1/jobs/{id}`)
    const secondary = resolveAdapter(this.secondaryAdapterProvider);
    const poll = await secondary.getVideoJobStatus(job.providerTaskId);

    const mappedStatus: VideoJobStatus =
      poll.status === "succeeded"
        ? "completed"
        : poll.status === "failed"
          ? "failed"
          : "in_progress";
    const isCompleted = mappedStatus === "completed";
    const isFailed = mappedStatus === "failed";
    const actualCost = job.billingRecorded
      ? job.actualCost
      : isCompleted
        ? (poll.costRupiah ?? job.estimatedCost)
        : isFailed
          ? 0
          : null;
    const shouldRecordBilling = isCompleted && !job.billingRecorded;

    const updated = await this.store.updateJob(ownerId, job.id, {
      status: mappedStatus,
      actualCost,
      outputUrl:
        poll.videoUrl ??
        (isCompleted
          ? `https://api.kiosapi.id/v1/jobs/${encodeURIComponent(job.providerTaskId)}/video`
          : job.outputUrl),
      errorCode: isFailed ? "TASK_FAILED" : null,
      errorMessage: poll.errorMessage,
      completedAt: isCompleted ? this.now().toISOString() : null,
      billingRecorded: job.billingRecorded || shouldRecordBilling,
    });

    await this.store.recordLog({
      userId: ownerId,
      projectId: updated.projectId,
      productionJobId: updated.productionJobId,
      provider: "kiosapi_id",
      endpoint: `https://api.kiosapi.id/v1/jobs/${encodeURIComponent(job.providerTaskId)}`,
      httpMethod: "GET",
      httpStatus: 200,
      modelId: updated.modelId,
      durationMs: poll.durationMs,
      success: !isFailed,
      errorMessage: poll.errorMessage,
      metadata: {
        videoJobId: updated.id,
        upstreamStatus: poll.status,
        costRupiah: poll.costRupiah,
      },
    });

    if (shouldRecordBilling && actualCost !== null) {
      await this.store.recordCost({
        userId: ownerId,
        projectId: updated.projectId,
        productionJobId: updated.productionJobId,
        videoProviderJobId: updated.id,
        billingIdempotencyKey: `video_job:${updated.id}:actual`,
        provider: "kiosapi_id",
        modelId: updated.modelId,
        recordType: "actual",
        currency: "IDR",
        units: 1,
        unitType: "seconds",
        unitPrice: actualCost,
        totalCost: actualCost,
        metadata: {
          videoJobId: updated.id,
          providerTaskId: updated.providerTaskId,
          idempotencyKey: updated.idempotencyKey,
        },
      });
    }

    return {
      job: updated,
      providerUsed: "kiosapi_id",
      billingRecordedNow: shouldRecordBilling,
      skippedUpstreamPoll: false,
    };
  }

  /**
   * Downloads a completed video STRICTLY via the provider bound to `job.provider`
   * (KiosAPI.com `GET /v1/videos/{id}/content` OR Kiosapi.id `GET /v1/jobs/{id}/video`).
   */
  async downloadVideoJob(
    ownerId: string,
    jobId: string
  ): Promise<DownloadVideoJobResult> {
    const job = await this.store.getJobById(ownerId, jobId);
    if (!job) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Video job '${jobId}' not found for studio owner.`,
      });
    }

    if (job.status !== "completed" || !job.providerTaskId) {
      throw new ProviderError({
        provider: job.provider,
        code: "TASK_NOT_READY",
        retryable: false,
        message: `Video job '${job.id}' is not ready for download (status=${job.status}).`,
      });
    }

    if (job.provider === "kiosapi") {
      const primary = resolveAdapter(this.primaryAdapterProvider);
      const downloaded = await primary.downloadVideoContent(job.providerTaskId);

      await this.store.recordLog({
        userId: ownerId,
        projectId: job.projectId,
        productionJobId: job.productionJobId,
        provider: "kiosapi",
        endpoint: `https://kiosapi.com/v1/videos/${encodeURIComponent(job.providerTaskId)}/content`,
        httpMethod: "GET",
        httpStatus: 200,
        modelId: job.modelId,
        durationMs: downloaded.durationMs,
        success: true,
        metadata: {
          videoJobId: job.id,
          contentLength: downloaded.contentLength,
        },
      });

      return {
        job,
        providerUsed: "kiosapi",
        contentType: downloaded.contentType,
        contentLength: downloaded.contentLength,
        bytes: downloaded.bytes,
        durationMs: downloaded.durationMs,
      };
    }

    const secondary = resolveAdapter(this.secondaryAdapterProvider);
    const downloaded = await secondary.downloadVideo(job.providerTaskId);

    await this.store.recordLog({
      userId: ownerId,
      projectId: job.projectId,
      productionJobId: job.productionJobId,
      provider: "kiosapi_id",
      endpoint: `https://api.kiosapi.id/v1/jobs/${encodeURIComponent(job.providerTaskId)}/video`,
      httpMethod: "GET",
      httpStatus: 200,
      modelId: job.modelId,
      durationMs: downloaded.durationMs,
      success: true,
      metadata: {
        videoJobId: job.id,
        contentLength: downloaded.contentLength,
      },
    });

    return {
      job,
      providerUsed: "kiosapi_id",
      contentType: downloaded.contentType,
      contentLength: downloaded.contentLength,
      bytes: downloaded.bytes,
      durationMs: downloaded.durationMs,
    };
  }

  /**
   * Explicit timeout reconciliation for jobs left in `reconciling` after an ambiguous submit timeout.
   * Either attaches an upstream-verified task ID (so polling resumes without double-billing)
   * OR confirms the upstream never created the task (marking `failed` cleanly).
   */
  async reconcileTimedOutJob(
    ownerId: string,
    jobId: string,
    resolution:
      | { outcome: "attach_upstream_task"; providerTaskId: string }
      | { outcome: "confirmed_not_created"; reason?: string }
  ): Promise<VideoJobRecord> {
    const job = await this.store.getJobById(ownerId, jobId);
    if (!job) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Video job '${jobId}' not found.`,
      });
    }

    if (job.status !== "reconciling") {
      throw new ProviderError({
        provider: job.provider,
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Video job '${job.id}' is in status '${job.status}', not 'reconciling'.`,
      });
    }

    if (resolution.outcome === "attach_upstream_task") {
      const cleanTaskId = resolution.providerTaskId.trim();
      if (!cleanTaskId) {
        throw new ProviderError({
          provider: job.provider,
          code: "VALIDATION_ERROR",
          retryable: false,
          message: "providerTaskId is required to attach a reconciled upstream task.",
        });
      }
      return this.store.updateJob(ownerId, job.id, {
        providerTaskId: cleanTaskId,
        status: "in_progress",
        errorCode: null,
        errorMessage: null,
      });
    }

    return this.store.updateJob(ownerId, job.id, {
      status: "failed",
      providerTaskId: null,
      errorCode: "RECONCILED_NOT_CREATED",
      errorMessage:
        resolution.reason ??
        "Confirmed upstream provider did not create a task during timeout.",
    });
  }

  /**
   * Explicit owner-controlled video provider selection (`kiosapi` or `kiosapi_id`).
   * - NO primary/backup hierarchy; owner may switch freely in either direction.
   * - Optional `verifyFirst` runs ONLY free `GET /v1/models` ($0.00 / Rp 0).
   * - NEVER creates paid video jobs and NEVER mutates existing bound jobs.
   */
  async selectVideoProvider(
    ownerId: string,
    params: {
      provider: VideoProviderId;
      ownerConfirmed: boolean;
      verifyFirst?: boolean;
      reason?: string | null;
    }
  ): Promise<SelectVideoProviderResult> {
    if (!params.ownerConfirmed) {
      throw new ProviderError({
        provider: params.provider,
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "Explicit owner confirmation is required to change the selected video provider.",
      });
    }

    if (params.provider === "kiosapi") {
      if (params.verifyFirst !== false) {
        const res = await this.reactivatePrimaryProvider(ownerId, {
          ownerConfirmed: true,
        });
        return {
          selected: res.reactivated,
          provider: "kiosapi",
          failureReason: res.failureReason,
          providerState: res.providerState,
          verification: res.verification,
          billedCostUsd: 0,
          billedCostIdr: 0,
        };
      }

      const nowIso = this.now().toISOString();
      const updatedState = await this.store.saveProviderState(ownerId, {
        activeProvider: "kiosapi",
        status: "primary_active",
        fallbackReason: null,
        activatedAt: null,
        lastVerifiedAt: nowIso,
        manualReactivatedAt: nowIso,
      });

      return {
        selected: true,
        provider: "kiosapi",
        failureReason: null,
        providerState: updatedState,
        verification: null,
        billedCostUsd: 0,
        billedCostIdr: 0,
      };
    }

    // Owner explicitly selected Kiosapi.id (`kiosapi_id`).
    // Persists cleanly into `media_provider_state` respecting `chk_media_provider_state_alignment`
    // while recording an unambiguous owner-selection audit reason (zero auto-fallback).
    const currentState = await this.store.getOrInitProviderState(ownerId);
    const nowIso = this.now().toISOString();
    const updatedState = await this.store.saveProviderState(ownerId, {
      activeProvider: "kiosapi_id",
      status: "fallback_active",
      fallbackReason:
        params.reason?.trim() ||
        "Owner manually selected Kiosapi.id (owner-controlled selection; automatic fallback disabled).",
      activatedAt: nowIso,
      lastVerifiedAt: nowIso,
      manualReactivatedAt: currentState.manualReactivatedAt,
    });

    await this.store.recordLog({
      userId: ownerId,
      provider: "kiosapi_id",
      endpoint: "internal://owner-provider-selection",
      httpMethod: "POST",
      httpStatus: 200,
      modelId: "minimax/h3",
      durationMs: 0,
      success: true,
      metadata: {
        action: "owner_manual_provider_selection",
        selectedProvider: "kiosapi_id",
        autoFallbackEnabled: false,
        billedCostUsd: 0,
        billedCostIdr: 0,
      },
    });

    return {
      selected: true,
      provider: "kiosapi_id",
      failureReason: null,
      providerState: updatedState,
      verification: null,
      billedCostUsd: 0,
      billedCostIdr: 0,
    };
  }

  /**
   * Owner-confirmed selection & verification of KiosAPI.com (`MiniMax-H3`).
   * - Requires explicit `ownerConfirmed: true`.
   * - Verifies API key configuration AND calls ONLY free `GET /v1/models` ($0.00 / Rp 0).
   * - NEVER selects KiosAPI.com solely because `/v1/models` returned HTTP 200; explicitly verifies
   *   that `MiniMax-H3` is present and accessible by the configured token.
   * - NEVER invokes `createVideoTask` or creates any paid video job.
   * - Never alters existing running/completed jobs bound to Kiosapi.id.
   */
  async reactivatePrimaryProvider(
    ownerId: string,
    params: { ownerConfirmed: boolean }
  ): Promise<ReactivatePrimaryResult> {
    if (!params.ownerConfirmed) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "VALIDATION_ERROR",
        retryable: false,
        message:
          "Manual reactivation of KiosAPI.com requires explicit owner confirmation.",
      });
    }

    const currentState = await this.store.getOrInitProviderState(ownerId);
    const nowIso = this.now().toISOString();

    let primary: PrimaryVideoAdapter;
    try {
      primary = resolveAdapter(this.primaryAdapterProvider);
    } catch (err) {
      const configMsg =
        err instanceof Error
          ? err.message
          : "Primary KiosAPI.com API key is not configured.";
      const failedVerification: KiosApiVerificationResult = {
        ok: false,
        provider: "kiosapi",
        baseUrl: "https://kiosapi.com/v1",
        configuredModel: "MiniMax-H3",
        configuredModelFound: false,
        totalModelsAvailable: 0,
        availableVideoModels: [],
        availableImageModels: [],
        autoGroupImageCapable: false,
        tokenGroupHint: null,
        durationMs: 0,
        error: { code: "CONFIG_ERROR", message: configMsg, httpStatus: null },
      };

      const updatedState = await this.store.saveProviderState(ownerId, {
        activeProvider: currentState.activeProvider,
        status: currentState.status,
        fallbackReason: currentState.fallbackReason,
        activatedAt: currentState.activatedAt,
        lastVerifiedAt: nowIso,
        manualReactivatedAt: currentState.manualReactivatedAt,
      });

      return {
        reactivated: false,
        failureReason: configMsg,
        providerState: updatedState,
        verification: failedVerification,
        billedCostUsd: 0,
        billedCostIdr: 0,
      };
    }

    const verification = await primary.verifyConnection();
    const miniMaxH3ExplicitlyAccessible =
      verification.ok &&
      verification.configuredModelFound &&
      verification.availableVideoModels.includes("MiniMax-H3");

    await this.store.recordLog({
      userId: ownerId,
      provider: "kiosapi",
      endpoint: "https://kiosapi.com/v1/models",
      httpMethod: "GET",
      httpStatus: verification.ok ? 200 : verification.error?.httpStatus ?? null,
      modelId: "MiniMax-H3",
      durationMs: verification.durationMs,
      success: miniMaxH3ExplicitlyAccessible,
      errorMessage: miniMaxH3ExplicitlyAccessible
        ? null
        : verification.error?.message ??
          verification.tokenGroupHint ??
          "Model 'MiniMax-H3' is not accessible on this KiosAPI.com token.",
      metadata: {
        action: "manual_primary_reactivation_verify",
        configuredModelFound: verification.configuredModelFound,
        miniMaxH3ExplicitlyAccessible,
        availableVideoModelsCount: verification.availableVideoModels.length,
        billedCostUsd: 0,
      },
    });

    if (!miniMaxH3ExplicitlyAccessible) {
      const failureReason = !verification.ok
        ? (verification.error?.message ??
          "KiosAPI.com API key verification failed on GET /v1/models.")
        : (verification.tokenGroupHint ??
          "KiosAPI.com returned HTTP 200 on GET /v1/models, but model 'MiniMax-H3' is not available or accessible for this API key token.");

      const updatedState = await this.store.saveProviderState(ownerId, {
        activeProvider: currentState.activeProvider,
        status: currentState.status,
        fallbackReason: currentState.fallbackReason,
        activatedAt: currentState.activatedAt,
        lastVerifiedAt: nowIso,
        manualReactivatedAt: currentState.manualReactivatedAt,
      });

      return {
        reactivated: false,
        failureReason,
        providerState: updatedState,
        verification,
        billedCostUsd: 0,
        billedCostIdr: 0,
      };
    }

    const reactivatedState = await this.store.saveProviderState(ownerId, {
      activeProvider: "kiosapi",
      status: "primary_active",
      fallbackReason: null,
      activatedAt: null,
      lastVerifiedAt: nowIso,
      manualReactivatedAt: nowIso,
    });

    return {
      reactivated: true,
      failureReason: null,
      providerState: reactivatedState,
      verification,
      billedCostUsd: 0,
      billedCostIdr: 0,
    };
  }
}
