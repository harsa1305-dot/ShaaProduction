import {
  createKiosApiAdapter,
  createKiosApiIdAdapter,
  ProviderError,
} from "@/lib/providers";
import { sanitizeSecrets } from "@/lib/env";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import {
  loadOwnerCostLedgerSummary,
  type OwnerCostLedgerSummary,
} from "@/lib/supabase/studio-service";
import {
  buildDefaultMediaProviderState,
  isPaidVideoGenerationEnabled,
  type MediaProviderStateRecord,
  type MediaProviderStatus,
  type VideoCurrency,
  type VideoJobRecord,
  type VideoJobStatus,
  type VideoProviderCostSummary,
  type VideoProviderDashboardSnapshot,
  type VideoProviderId,
} from "./types";
import {
  VideoProviderRouter,
  type ReactivatePrimaryResult,
  type ReserveVideoJobInput,
  type UpdateVideoJobPatch,
  type UpsertProviderStatePatch,
  type VideoRouterCostLedgerEntry,
  type VideoRouterProviderLogEntry,
  type VideoRouterStore,
} from "./video-router";

function toNumber(val: unknown, fallback = 0): number {
  const n = typeof val === "number" ? val : Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function asProvider(val: unknown): VideoProviderId {
  return val === "kiosapi_id" ? "kiosapi_id" : "kiosapi";
}

function asProviderStatus(val: unknown): MediaProviderStatus {
  if (val === "fallback_active" || val === "degraded") return val;
  return "primary_active";
}

function asJobStatus(val: unknown): VideoJobStatus {
  if (
    val === "submitting" ||
    val === "queued" ||
    val === "in_progress" ||
    val === "completed" ||
    val === "failed" ||
    val === "reconciling"
  ) {
    return val;
  }
  return "queued";
}

function asCurrency(val: unknown, provider: VideoProviderId): VideoCurrency {
  if (val === "USD" || val === "IDR") return val;
  return provider === "kiosapi_id" ? "IDR" : "USD";
}

function mapProviderStateRow(row: Record<string, unknown>): MediaProviderStateRecord {
  const nowIso = new Date().toISOString();
  return {
    id: String(row.id ?? ""),
    userId: String(row.user_id ?? ""),
    domain: "video",
    activeProvider: asProvider(row.active_provider),
    primaryProvider: "kiosapi",
    fallbackProvider: "kiosapi_id",
    fallbackReason:
      typeof row.fallback_reason === "string" && row.fallback_reason.length > 0
        ? row.fallback_reason
        : null,
    activatedAt: typeof row.activated_at === "string" ? row.activated_at : null,
    lastVerifiedAt:
      typeof row.last_verified_at === "string" ? row.last_verified_at : null,
    manualReactivatedAt:
      typeof row.manual_reactivated_at === "string" ? row.manual_reactivated_at : null,
    status: asProviderStatus(row.status),
    createdAt: typeof row.created_at === "string" ? row.created_at : nowIso,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : nowIso,
  };
}

function mapVideoJobRow(row: Record<string, unknown>): VideoJobRecord {
  const provider = asProvider(row.provider);
  const nowIso = new Date().toISOString();
  return {
    id: String(row.id ?? ""),
    userId: String(row.user_id ?? ""),
    projectId: typeof row.project_id === "string" ? row.project_id : null,
    productionJobId:
      typeof row.production_job_id === "string" ? row.production_job_id : null,
    sceneId: typeof row.scene_id === "string" ? row.scene_id : null,
    idempotencyKey: String(row.idempotency_key ?? ""),
    provider,
    modelId: String(row.model_id ?? (provider === "kiosapi" ? "MiniMax-H3" : "minimax/h3")),
    providerTaskId:
      typeof row.provider_task_id === "string" ? row.provider_task_id : null,
    status: asJobStatus(row.status),
    currency: asCurrency(row.currency, provider),
    estimatedCost: toNumber(row.estimated_cost, 0),
    actualCost:
      row.actual_cost !== null && row.actual_cost !== undefined
        ? toNumber(row.actual_cost, 0)
        : null,
    outputUrl: typeof row.output_url === "string" ? row.output_url : null,
    storageBucket: typeof row.storage_bucket === "string" ? row.storage_bucket : null,
    storagePath: typeof row.storage_path === "string" ? row.storage_path : null,
    errorCode: typeof row.error_code === "string" ? row.error_code : null,
    errorMessage: typeof row.error_message === "string" ? row.error_message : null,
    billingRecorded: Boolean(row.billing_recorded),
    attemptCount: Math.max(1, toNumber(row.attempt_count, 1)),
    createdAt: typeof row.created_at === "string" ? row.created_at : nowIso,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : nowIso,
    completedAt: typeof row.completed_at === "string" ? row.completed_at : null,
  };
}

function isUniqueViolation(err: { code?: unknown; message?: unknown } | null): boolean {
  if (!err) return false;
  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  return code === "23505" || /duplicate key|unique constraint/i.test(msg);
}

/**
 * Server-only Supabase persistent store for Phase 3 VideoProviderRouter.
 * Uses `service_role` strictly after route-level `requireVerifiedOwnerApi()` validation.
 */
export class SupabaseVideoRouterStore implements VideoRouterStore {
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

  async getOrInitProviderState(userId: string): Promise<MediaProviderStateRecord> {
    const admin = this.requireAdmin();

    const { data: existing, error: fetchErr } = await admin
      .from("media_provider_state")
      .select("*")
      .eq("user_id", userId)
      .eq("domain", "video")
      .maybeSingle();

    if (fetchErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to read media_provider_state: ${sanitizeSecrets(fetchErr.message)}`,
      });
    }

    if (existing) {
      return mapProviderStateRow(existing as Record<string, unknown>);
    }

    const { data: inserted, error: insertErr } = await admin
      .from("media_provider_state")
      .insert({
        user_id: userId,
        domain: "video",
        active_provider: "kiosapi",
        primary_provider: "kiosapi",
        fallback_provider: "kiosapi_id",
        fallback_reason: null,
        activated_at: null,
        last_verified_at: null,
        manual_reactivated_at: null,
        status: "primary_active",
      })
      .select("*")
      .single();

    if (insertErr) {
      if (isUniqueViolation(insertErr)) {
        const { data: retryRow, error: retryErr } = await admin
          .from("media_provider_state")
          .select("*")
          .eq("user_id", userId)
          .eq("domain", "video")
          .single();
        if (!retryErr && retryRow) {
          return mapProviderStateRow(retryRow as Record<string, unknown>);
        }
      }
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to initialize media_provider_state: ${sanitizeSecrets(insertErr.message)}`,
      });
    }

    return mapProviderStateRow(inserted as Record<string, unknown>);
  }

  async saveProviderState(
    userId: string,
    patch: UpsertProviderStatePatch
  ): Promise<MediaProviderStateRecord> {
    const admin = this.requireAdmin();
    await this.getOrInitProviderState(userId);

    const payload: Record<string, unknown> = {
      active_provider: patch.activeProvider,
      status: patch.status,
      fallback_reason: patch.fallbackReason,
      activated_at: patch.activatedAt,
    };

    if (patch.lastVerifiedAt !== undefined) {
      payload.last_verified_at = patch.lastVerifiedAt;
    }
    if (patch.manualReactivatedAt !== undefined) {
      payload.manual_reactivated_at = patch.manualReactivatedAt;
    }

    const { data, error } = await admin
      .from("media_provider_state")
      .update(payload)
      .eq("user_id", userId)
      .eq("domain", "video")
      .select("*")
      .single();

    if (error || !data) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to persist media_provider_state: ${sanitizeSecrets(error?.message ?? "No row returned")}`,
      });
    }

    return mapProviderStateRow(data as Record<string, unknown>);
  }

  async getJobById(userId: string, jobId: string): Promise<VideoJobRecord | null> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("video_provider_jobs")
      .select("*")
      .eq("user_id", userId)
      .eq("id", jobId)
      .maybeSingle();

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to read video job: ${sanitizeSecrets(error.message)}`,
      });
    }

    return data ? mapVideoJobRow(data as Record<string, unknown>) : null;
  }

  async getJobByIdempotencyKey(
    userId: string,
    idempotencyKey: string
  ): Promise<VideoJobRecord | null> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("video_provider_jobs")
      .select("*")
      .eq("user_id", userId)
      .eq("idempotency_key", idempotencyKey)
      .order("created_at", { ascending: false })
      .limit(5);

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to lookup video job by idempotency key: ${sanitizeSecrets(error.message)}`,
      });
    }

    const rows = Array.isArray(data)
      ? data.map((row) => mapVideoJobRow(row as Record<string, unknown>))
      : [];
    if (rows.length === 0) return null;

    // Prefer active, reconciling, or completed row over an earlier failed primary attempt
    const activeOrCompleted = rows.find((r) => r.status !== "failed");
    return activeOrCompleted ?? rows[0] ?? null;
  }

  async reserveJob(
    input: ReserveVideoJobInput
  ): Promise<{ job: VideoJobRecord; created: boolean }> {
    const admin = this.requireAdmin();

    const { data, error } = await admin
      .from("video_provider_jobs")
      .insert({
        user_id: input.userId,
        project_id: input.projectId,
        production_job_id: input.productionJobId,
        scene_id: input.sceneId,
        idempotency_key: input.idempotencyKey,
        provider: input.provider,
        model_id: input.modelId,
        provider_task_id: null,
        status: "submitting",
        currency: input.currency,
        estimated_cost: input.estimatedCost,
        actual_cost: null,
        output_url: null,
        error_code: null,
        error_message: null,
        request_payload: input.requestPayload,
        billing_recorded: false,
        attempt_count: 1,
      })
      .select("*")
      .single();

    if (error) {
      if (isUniqueViolation(error)) {
        const winner = await this.getJobByIdempotencyKey(
          input.userId,
          input.idempotencyKey
        );
        if (winner) {
          return { job: winner, created: false };
        }
      }
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to reserve video job: ${sanitizeSecrets(error.message)}`,
      });
    }

    return { job: mapVideoJobRow(data as Record<string, unknown>), created: true };
  }

  async updateJob(
    userId: string,
    jobId: string,
    patch: UpdateVideoJobPatch
  ): Promise<VideoJobRecord> {
    const admin = this.requireAdmin();
    const payload: Record<string, unknown> = {};

    // provider, model_id, and currency are immutable from creation and never updated here.
    if (patch.providerTaskId !== undefined) payload.provider_task_id = patch.providerTaskId;
    if (patch.status !== undefined) payload.status = patch.status;
    if (patch.estimatedCost !== undefined) payload.estimated_cost = patch.estimatedCost;
    if (patch.actualCost !== undefined) payload.actual_cost = patch.actualCost;
    if (patch.outputUrl !== undefined) payload.output_url = patch.outputUrl;
    if (patch.storagePath !== undefined) payload.storage_path = patch.storagePath;
    if (patch.errorCode !== undefined) payload.error_code = patch.errorCode;
    if (patch.errorMessage !== undefined) {
      payload.error_message = patch.errorMessage ? sanitizeSecrets(patch.errorMessage) : null;
    }
    if (patch.billingRecorded !== undefined) payload.billing_recorded = patch.billingRecorded;
    if (patch.attemptCount !== undefined) payload.attempt_count = patch.attemptCount;
    if (patch.completedAt !== undefined) payload.completed_at = patch.completedAt;

    const { data, error } = await admin
      .from("video_provider_jobs")
      .update(payload)
      .eq("user_id", userId)
      .eq("id", jobId)
      .select("*")
      .single();

    if (error || !data) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to update video job '${jobId}': ${sanitizeSecrets(error?.message ?? "Not found")}`,
      });
    }

    return mapVideoJobRow(data as Record<string, unknown>);
  }

  async recordCost(entry: VideoRouterCostLedgerEntry): Promise<void> {
    try {
      const admin = createSupabaseAdminClient();
      if (!admin) return;

      // Enforce strict provider-currency pairing before persisting
      const expectedCurrency: VideoCurrency =
        entry.provider === "kiosapi_id" ? "IDR" : "USD";
      if (entry.currency !== expectedCurrency) {
        throw new ProviderError({
          provider: entry.provider,
          code: "VALIDATION_ERROR",
          retryable: false,
          message: `Currency mismatch: provider '${entry.provider}' requires '${expectedCurrency}', received '${entry.currency}'.`,
        });
      }

      const isUsd = entry.currency === "USD";
      const { error } = await admin.from("cost_records").insert({
        user_id: entry.userId,
        project_id: entry.projectId ?? null,
        production_job_id: entry.productionJobId ?? null,
        video_provider_job_id: entry.videoProviderJobId,
        billing_idempotency_key: entry.billingIdempotencyKey,
        category: "video_generation",
        record_type: entry.recordType,
        provider: entry.provider,
        model_id: entry.modelId,
        units: entry.units,
        unit_type: entry.unitType,
        currency: entry.currency,
        unit_price_usd: isUsd ? entry.unitPrice : 0,
        total_cost_usd: isUsd ? entry.totalCost : 0,
        unit_price_idr: isUsd ? 0 : entry.unitPrice,
        total_cost_idr: isUsd ? 0 : entry.totalCost,
        metadata: entry.metadata ?? {},
      });

      // PostgreSQL unique index 23505 (idx_cost_records_billing_idempotency_unique /
      // idx_cost_records_one_actual_per_video_job) guarantees idempotent replay without double billing
      if (error && isUniqueViolation(error)) {
        return;
      }

      // Section L rule: billing write errors MUST NEVER be silently ignored.
      if (error) {
        const sanitizedMsg = sanitizeSecrets(error.message ?? "Unknown cost_records insert error");
        console.error(
          `[SHAA Billing] Failed to persist ${entry.recordType} cost record (${entry.provider}/${entry.currency}): ${sanitizedMsg}`
        );
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: false,
          message: `Failed to record ${entry.recordType} cost (${entry.provider} ${entry.currency}): ${sanitizedMsg}`,
        });
      }
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      const sanitizedMsg = sanitizeSecrets(
        err instanceof Error ? err.message : "Unexpected cost_records persistence error"
      );
      console.error(`[SHAA Billing] Unexpected error recording cost: ${sanitizedMsg}`);
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to record ${entry.recordType} cost: ${sanitizedMsg}`,
        cause: err,
      });
    }
  }

  async recordLog(entry: VideoRouterProviderLogEntry): Promise<void> {
    try {
      const admin = createSupabaseAdminClient();
      if (!admin) return;

      await admin.from("provider_logs").insert({
        user_id: entry.userId,
        project_id: entry.projectId ?? null,
        production_job_id: entry.productionJobId ?? null,
        provider: entry.provider,
        endpoint: entry.endpoint,
        http_method: entry.httpMethod,
        http_status: entry.httpStatus ?? null,
        model_id: entry.modelId ?? null,
        duration_ms: Math.max(0, Math.round(entry.durationMs)),
        success: entry.success,
        error_message: entry.errorMessage ? sanitizeSecrets(entry.errorMessage) : null,
        sanitized_metadata: entry.metadata ?? {},
      });
    } catch {
      // Non-fatal diagnostics guard
    }
  }
}

export function createServerVideoProviderRouter(): VideoProviderRouter {
  return new VideoProviderRouter({
    store: new SupabaseVideoRouterStore(),
    primaryAdapter: () => createKiosApiAdapter(),
    secondaryAdapter: () => createKiosApiIdAdapter(),
    allowPaidVideoGeneration: isPaidVideoGenerationEnabled(),
  });
}

/**
 * Loads persistent Video Provider Router state, recent provider-bound jobs,
 * and separated USD / IDR cost summaries using authenticated SELECT-only RLS queries.
 * Gracefully degrades to safe primary_active defaults before Phase 3 SQL is applied.
 */
/**
 * Pure aggregator transforming an `OwnerCostLedgerSummary` + exact database video job counts
 * into `VideoProviderCostSummary` using integer-scaled micro-USD (`1e6`) & IDR cents (`1e2`).
 * Preserves existing booking semantics (`refund` subtracts, `estimate` separated from `actual`).
 */
export function summarizeVideoProviderCosts(
  summary: OwnerCostLedgerSummary,
  jobCounts: {
    usdExactCount: number | null;
    idrExactCount: number | null;
    usdRecentCount: number;
    idrRecentCount: number;
  }
): VideoProviderCostSummary {
  const jobCountIsExact =
    typeof jobCounts.usdExactCount === "number" &&
    Number.isFinite(jobCounts.usdExactCount) &&
    jobCounts.usdExactCount >= 0 &&
    typeof jobCounts.idrExactCount === "number" &&
    Number.isFinite(jobCounts.idrExactCount) &&
    jobCounts.idrExactCount >= 0;

  let usdActualMicro = 0;
  let usdEstimatedMicro = 0;
  let usdVideoActualMicro = 0;
  let idrActualCents = 0;
  let idrEstimatedCents = 0;
  let idrVideoActualCents = 0;
  let idrVoiceActualCents = 0;

  for (const bucket of summary.buckets) {
    const sign = bucket.recordType === "refund" ? -1 : 1;

    if (bucket.currency === "USD") {
      const micro = Math.round(toNumber(bucket.totalCostUsd, 0) * 1_000_000) * sign;
      if (bucket.recordType === "estimate") {
        usdEstimatedMicro += micro;
      } else {
        usdActualMicro += micro;
        if (bucket.category === "video_generation") {
          usdVideoActualMicro += micro;
        }
      }
    } else {
      const cents = Math.round(toNumber(bucket.totalCostIdr, 0) * 100) * sign;
      if (bucket.recordType === "estimate") {
        idrEstimatedCents += cents;
      } else {
        idrActualCents += cents;
        if (bucket.category === "video_generation") {
          idrVideoActualCents += cents;
        } else if (bucket.category === "voice_generation") {
          idrVoiceActualCents += cents;
        }
      }
    }
  }

  return {
    usd: {
      totalActualUsd: Math.max(0, Math.round(usdActualMicro) / 1_000_000),
      totalEstimatedUsd: Math.max(0, Math.round(usdEstimatedMicro) / 1_000_000),
      videoActualUsd: Math.max(0, Math.round(usdVideoActualMicro) / 1_000_000),
      jobCount: jobCountIsExact
        ? Math.round(jobCounts.usdExactCount as number)
        : jobCounts.usdRecentCount,
      recentJobCount: jobCounts.usdRecentCount,
    },
    idr: {
      totalActualIdr: Math.max(0, Math.round(idrActualCents) / 100),
      totalEstimatedIdr: Math.max(0, Math.round(idrEstimatedCents) / 100),
      videoActualIdr: Math.max(0, Math.round(idrVideoActualCents) / 100),
      voiceActualIdr: Math.max(0, Math.round(idrVoiceActualCents) / 100),
      jobCount: jobCountIsExact
        ? Math.round(jobCounts.idrExactCount as number)
        : jobCounts.idrRecentCount,
      recentJobCount: jobCounts.idrRecentCount,
    },
    meta: {
      loadedRowCount: summary.loadedRowCount,
      totalRowCount: summary.totalRowCount,
      isTruncated: summary.isTruncated,
      isComplete: summary.isComplete,
      source: summary.source,
      jobCountIsExact,
    },
  };
}

export async function loadVideoProviderDashboardSnapshot(
  verifiedOwnerId: string
): Promise<VideoProviderDashboardSnapshot> {
  const defaultState = buildDefaultMediaProviderState(verifiedOwnerId);
  const emptyCosts: VideoProviderCostSummary = {
    usd: {
      totalActualUsd: 0,
      totalEstimatedUsd: 0,
      videoActualUsd: 0,
      jobCount: 0,
      recentJobCount: 0,
    },
    idr: {
      totalActualIdr: 0,
      totalEstimatedIdr: 0,
      videoActualIdr: 0,
      voiceActualIdr: 0,
      jobCount: 0,
      recentJobCount: 0,
    },
    meta: {
      loadedRowCount: 0,
      totalRowCount: null,
      isTruncated: false,
      isComplete: false,
      source: "unavailable",
      jobCountIsExact: false,
    },
  };

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return {
      paidVideoGenerationEnabled: isPaidVideoGenerationEnabled(),
      providerStateTableReady: false,
      videoJobsTableReady: false,
      state: defaultState,
      recentJobs: [],
      costs: emptyCosts,
    };
  }

  const VIDEO_JOB_DASHBOARD_SELECT =
    "id, user_id, project_id, production_job_id, scene_id, idempotency_key, provider, model_id, provider_task_id, status, currency, estimated_cost, actual_cost, output_url, storage_bucket, storage_path, error_code, error_message, billing_recorded, attempt_count, created_at, updated_at, completed_at";

  const [stateRes, jobsRes, usdJobCountRes, idrJobCountRes, costSummary] =
    await Promise.all([
      supabase
        .from("media_provider_state")
        .select(
          "id, user_id, domain, active_provider, primary_provider, fallback_provider, fallback_reason, activated_at, last_verified_at, manual_reactivated_at, status, created_at, updated_at"
        )
        .eq("user_id", verifiedOwnerId)
        .eq("domain", "video")
        .maybeSingle(),
      supabase
        .from("video_provider_jobs")
        .select(VIDEO_JOB_DASHBOARD_SELECT)
        .eq("user_id", verifiedOwnerId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(25),
      supabase
        .from("video_provider_jobs")
        .select("id", { head: true, count: "exact" })
        .eq("user_id", verifiedOwnerId)
        .eq("currency", "USD"),
      supabase
        .from("video_provider_jobs")
        .select("id", { head: true, count: "exact" })
        .eq("user_id", verifiedOwnerId)
        .eq("currency", "IDR"),
      loadOwnerCostLedgerSummary(verifiedOwnerId),
    ]);

  const providerStateTableReady = !stateRes.error;
  const videoJobsTableReady = !jobsRes.error;

  const state =
    !stateRes.error && stateRes.data
      ? mapProviderStateRow(stateRes.data as Record<string, unknown>)
      : defaultState;

  const recentJobs =
    !jobsRes.error && Array.isArray(jobsRes.data)
      ? jobsRes.data.map((row) => mapVideoJobRow(row as Record<string, unknown>))
      : [];

  let usdRecentCount = 0;
  let idrRecentCount = 0;
  for (const job of recentJobs) {
    if (job.currency === "USD") usdRecentCount += 1;
    else idrRecentCount += 1;
  }

  const usdExactCount =
    !usdJobCountRes.error && typeof usdJobCountRes.count === "number"
      ? usdJobCountRes.count
      : null;
  const idrExactCount =
    !idrJobCountRes.error && typeof idrJobCountRes.count === "number"
      ? idrJobCountRes.count
      : null;

  const costs = summarizeVideoProviderCosts(costSummary, {
    usdExactCount,
    idrExactCount,
    usdRecentCount,
    idrRecentCount,
  });

  return {
    paidVideoGenerationEnabled: isPaidVideoGenerationEnabled(),
    providerStateTableReady,
    videoJobsTableReady,
    state,
    recentJobs,
    costs,
  };
}

/**
 * Owner-confirmed manual reactivation of PRIMARY KiosAPI.com via server-only VideoProviderRouter.
 * Calls ONLY free `GET /v1/models` verification ($0.00 / Rp 0) — NEVER creates paid video jobs.
 */
export async function reactivatePrimaryVideoProvider(
  verifiedOwnerId: string,
  params: { ownerConfirmed: boolean }
): Promise<ReactivatePrimaryResult> {
  const router = createServerVideoProviderRouter();
  return router.reactivatePrimaryProvider(verifiedOwnerId, params);
}

export async function selectOwnerVideoProvider(
  verifiedOwnerId: string,
  params: {
    provider: VideoProviderId;
    ownerConfirmed: boolean;
    verifyFirst?: boolean;
    reason?: string | null;
  }
) {
  const router = createServerVideoProviderRouter();
  return router.selectVideoProvider(verifiedOwnerId, params);
}
