import { z } from "zod";
import { sanitizeSecrets } from "@/lib/env";
import { ProviderError } from "@/lib/providers/errors";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export const cancelProductionRunSchema = z
  .object({
    productionRunId: z.string().uuid(),
    reason: z.string().trim().min(3).max(500).default("Cancelled manually by studio owner."),
    ownerConfirmed: z.boolean(),
  })
  .strict();

export const recoverProductionRunSchema = z
  .object({
    productionRunId: z.string().uuid(),
    action: z
      .enum(["resume_incomplete", "release_stale_leases"])
      .default("resume_incomplete"),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

export interface LifecycleRunSnapshot {
  id: string;
  userId: string;
  projectId: string;
  status: string;
  stage: string;
  approvalId: string | null;
  totalClips: number;
  completedClips: number;
  failedClips: number;
  reconcilingClips: number;
  completedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  diagnostics: Record<string, unknown>;
}

export interface LifecycleClipSnapshot {
  id: string;
  status: string;
  storagePath: string | null;
  videoAssetId: string | null;
  videoProviderJobId: string | null;
  boundProvider?: string | null;
  attemptCount?: number;
}

export interface LifecycleJobSnapshot {
  id: string;
  jobType: string;
  status: string;
  leaseExpiresAt: string | null;
}

export interface ProductionLifecycleStore {
  getRun(ownerId: string, runId: string): Promise<LifecycleRunSnapshot | null>;
  listClips(ownerId: string, runId: string): Promise<LifecycleClipSnapshot[]>;
  listJobs(ownerId: string, runId: string): Promise<LifecycleJobSnapshot[]>;
  cancelNonTerminalJobs(ownerId: string, runId: string, reason: string): Promise<number>;
  markNonCompletedClipsCancelled(
    ownerId: string,
    runId: string,
    reason: string
  ): Promise<number>;
  updateNonCompletedRun(
    ownerId: string,
    runId: string,
    patch: {
      status: string;
      stage: string;
      failedClips?: number;
      reconcilingClips?: number;
      errorCode: string | null;
      errorMessage: string | null;
      diagnostics: Record<string, unknown>;
    }
  ): Promise<boolean>;
  requeueRecoverableClips(ownerId: string, runId: string, clipIds: string[]): Promise<number>;
  releaseStaleWorkerLeases(ownerId: string, runId: string, nowIso: string): Promise<number>;
}

export interface CancelProductionRunResult {
  cancelled: true;
  productionRunId: string;
  projectId: string;
  cancelledJobsCount: number;
  cancelledClipsCount: number;
  preservedCompletedClipsCount: number;
  cancelledAt: string;
  billedCostUsd: 0;
  billedCostIdr: 0;
}

export interface RecoverProductionRunResult {
  recovered: true;
  action: "resume_incomplete" | "release_stale_leases";
  productionRunId: string;
  projectId: string;
  requeuedClipsCount: number;
  preservedCompletedClipsCount: number;
  releasedLeasesCount: number;
  nextStatus: string;
  nextStage: string;
  recoveredAt: string;
  billedCostUsd: 0;
  billedCostIdr: 0;
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

export class SupabaseProductionLifecycleStore implements ProductionLifecycleStore {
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

  async getRun(ownerId: string, runId: string): Promise<LifecycleRunSnapshot | null> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("production_runs")
      .select(
        "id, user_id, project_id, status, stage, approval_id, total_clips, completed_clips, failed_clips, reconciling_clips, completed_at, error_code, error_message, diagnostics"
      )
      .eq("id", runId)
      .eq("user_id", ownerId)
      .maybeSingle();

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to read production run: ${sanitizeSecrets(error.message)}`,
      });
    }
    if (!data) return null;
    const row = data as Record<string, unknown>;
    return {
      id: String(row.id),
      userId: String(row.user_id),
      projectId: String(row.project_id),
      status: String(row.status),
      stage: String(row.stage),
      approvalId: typeof row.approval_id === "string" ? row.approval_id : null,
      totalClips: Number(row.total_clips ?? 0),
      completedClips: Number(row.completed_clips ?? 0),
      failedClips: Number(row.failed_clips ?? 0),
      reconcilingClips: Number(row.reconciling_clips ?? 0),
      completedAt: typeof row.completed_at === "string" ? row.completed_at : null,
      errorCode: typeof row.error_code === "string" ? row.error_code : null,
      errorMessage: typeof row.error_message === "string" ? row.error_message : null,
      diagnostics: asObj(row.diagnostics),
    };
  }

  async listClips(ownerId: string, runId: string): Promise<LifecycleClipSnapshot[]> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("production_clip_plans")
      .select(
        "id, status, storage_path, video_asset_id, video_provider_job_id, bound_provider, attempt_count"
      )
      .eq("production_run_id", runId)
      .eq("user_id", ownerId);

    if (error || !Array.isArray(data)) return [];
    return (data as Array<Record<string, unknown>>).map((r) => ({
      id: String(r.id),
      status: String(r.status),
      storagePath: typeof r.storage_path === "string" ? r.storage_path : null,
      videoAssetId: typeof r.video_asset_id === "string" ? r.video_asset_id : null,
      videoProviderJobId:
        typeof r.video_provider_job_id === "string" ? r.video_provider_job_id : null,
      boundProvider:
        typeof r.bound_provider === "string" ? r.bound_provider : null,
      attemptCount:
        typeof r.attempt_count === "number" && Number.isFinite(r.attempt_count)
          ? Math.max(0, Math.round(r.attempt_count))
          : 0,
    }));
  }

  async listJobs(ownerId: string, runId: string): Promise<LifecycleJobSnapshot[]> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("production_jobs")
      .select("id, job_type, status, lease_expires_at")
      .eq("production_run_id", runId)
      .eq("user_id", ownerId);

    if (error || !Array.isArray(data)) return [];
    return (data as Array<Record<string, unknown>>).map((r) => ({
      id: String(r.id),
      jobType: String(r.job_type),
      status: String(r.status),
      leaseExpiresAt: typeof r.lease_expires_at === "string" ? r.lease_expires_at : null,
    }));
  }

  async cancelNonTerminalJobs(
    ownerId: string,
    runId: string,
    reason: string
  ): Promise<number> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("production_jobs")
      .update({
        status: "cancelled",
        worker_id: null,
        lease_token: null,
        lease_expires_at: null,
        error_code: "OWNER_CANCELLED",
        error_message: sanitizeSecrets(reason),
      })
      .eq("production_run_id", runId)
      .eq("user_id", ownerId)
      .in("status", ["queued", "processing", "retrying", "needs_reconciliation"])
      .select("id");

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to cancel production_jobs: ${sanitizeSecrets(error.message)}`,
      });
    }
    return Array.isArray(data) ? data.length : 0;
  }

  async markNonCompletedClipsCancelled(
    ownerId: string,
    runId: string,
    reason: string
  ): Promise<number> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("production_clip_plans")
      .update({
        status: "failed",
        error_code: "OWNER_CANCELLED",
        error_message: sanitizeSecrets(reason),
      })
      .eq("production_run_id", runId)
      .eq("user_id", ownerId)
      .neq("status", "completed")
      .select("id");

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to cancel clip plans: ${sanitizeSecrets(error.message)}`,
      });
    }
    return Array.isArray(data) ? data.length : 0;
  }

  async updateNonCompletedRun(
    ownerId: string,
    runId: string,
    patch: {
      status: string;
      stage: string;
      failedClips?: number;
      reconcilingClips?: number;
      errorCode: string | null;
      errorMessage: string | null;
      diagnostics: Record<string, unknown>;
    }
  ): Promise<boolean> {
    const admin = this.requireAdmin();
    const payload: Record<string, unknown> = {
      status: patch.status,
      stage: patch.stage,
      error_code: patch.errorCode,
      error_message: patch.errorMessage ? sanitizeSecrets(patch.errorMessage) : null,
      diagnostics: patch.diagnostics,
    };
    if (patch.failedClips !== undefined) payload.failed_clips = patch.failedClips;
    if (patch.reconcilingClips !== undefined) {
      payload.reconciling_clips = patch.reconcilingClips;
    }

    // Strict conditional update protects `completed` terminal state at SQL boundary too
    const { data, error } = await admin
      .from("production_runs")
      .update(payload)
      .eq("id", runId)
      .eq("user_id", ownerId)
      .neq("status", "completed")
      .select("id")
      .maybeSingle();

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to update production run lifecycle: ${sanitizeSecrets(error.message)}`,
      });
    }
    return Boolean(data);
  }

  async requeueRecoverableClips(
    ownerId: string,
    runId: string,
    clipIds: string[]
  ): Promise<number> {
    if (clipIds.length === 0) return 0;
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("production_clip_plans")
      .update({
        status: "queued",
        error_code: null,
        error_message: null,
      })
      .eq("production_run_id", runId)
      .eq("user_id", ownerId)
      .in("id", clipIds)
      .neq("status", "completed")
      .select("id");

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to requeue clips for recovery: ${sanitizeSecrets(error.message)}`,
      });
    }

    // For unsubmitted clips (never assigned an upstream provider job or bound provider -> $0 / Rp 0),
    // also reset `attempt_count = 0` so recovery actually unlocks dispatch instead of staying stuck at 3/3.
    await admin
      .from("production_clip_plans")
      .update({ attempt_count: 0 })
      .eq("production_run_id", runId)
      .eq("user_id", ownerId)
      .in("id", clipIds)
      .neq("status", "completed")
      .is("video_provider_job_id", null)
      .is("bound_provider", null);

    return Array.isArray(data) ? data.length : 0;
  }

  async releaseStaleWorkerLeases(
    ownerId: string,
    runId: string,
    nowIso: string
  ): Promise<number> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("production_jobs")
      .update({
        status: "queued",
        worker_id: null,
        lease_token: null,
        lease_expires_at: null,
        next_retry_at: null,
      })
      .eq("production_run_id", runId)
      .eq("user_id", ownerId)
      .in("status", ["processing", "retrying", "needs_reconciliation"])
      .lt("lease_expires_at", nowIso)
      .select("id");

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to release stale worker leases: ${sanitizeSecrets(error.message)}`,
      });
    }
    return Array.isArray(data) ? data.length : 0;
  }
}

/**
 * Safely cancels an active / queued / processing / retrying production run.
 * - STRICTLY enforces Completed Run Protection: NEVER mutates a `completed` run.
 * - Preserves ALL completed clips, video_assets, audio_assets, and cost_records.
 * - Zero paid API calls ($0.00 / Rp 0).
 */
export async function cancelProductionRun(
  store: ProductionLifecycleStore,
  ownerId: string,
  input: z.infer<typeof cancelProductionRunSchema>,
  nowIso = new Date().toISOString()
): Promise<CancelProductionRunResult> {
  if (!input.ownerConfirmed) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Owner confirmation (`ownerConfirmed: true`) is required to cancel a production run.",
    });
  }

  const run = await store.getRun(ownerId, input.productionRunId);
  if (!run) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Production run '${input.productionRunId}' not found for verified studio owner.`,
    });
  }

  if (run.status === "completed") {
    throw new ProviderError({
      provider: "supabase",
      code: "UNSUPPORTED_CAPABILITY",
      retryable: false,
      message:
        "Completed Run Protection: production run yang sudah 'completed' bersifat immutable dan tidak dapat dibatalkan.",
    });
  }

  const clips = await store.listClips(ownerId, run.id);
  const preservedCompletedClipsCount = clips.filter((c) => c.status === "completed").length;

  const cancelledJobsCount = await store.cancelNonTerminalJobs(
    ownerId,
    run.id,
    input.reason
  );
  const cancelledClipsCount = await store.markNonCompletedClipsCancelled(
    ownerId,
    run.id,
    input.reason
  );

  const nextDiagnostics: Record<string, unknown> = {
    ...run.diagnostics,
    cancellation: {
      cancelledAt: nowIso,
      reason: sanitizeSecrets(input.reason),
      cancelledJobsCount,
      cancelledClipsCount,
      preservedCompletedClipsCount,
    },
  };

  const updated = await store.updateNonCompletedRun(ownerId, run.id, {
    status: "failed",
    stage: "failed",
    failedClips: Math.min(run.totalClips - preservedCompletedClipsCount, cancelledClipsCount),
    reconcilingClips: 0,
    errorCode: "OWNER_CANCELLED",
    errorMessage: input.reason,
    diagnostics: nextDiagnostics,
  });

  if (!updated) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNSUPPORTED_CAPABILITY",
      retryable: false,
      message:
        "Completed Run Protection: run transitioned to 'completed' concurrently and was NOT mutated.",
    });
  }

  return {
    cancelled: true,
    productionRunId: run.id,
    projectId: run.projectId,
    cancelledJobsCount,
    cancelledClipsCount,
    preservedCompletedClipsCount,
    cancelledAt: nowIso,
    billedCostUsd: 0,
    billedCostIdr: 0,
  };
}

/**
 * Safely recovers a failed, cancelled (`OWNER_CANCELLED`), or stuck production run.
 * - STRICTLY enforces Completed Run Protection: NEVER reopens a `completed` run.
 * - Preserves ALL completed clips & assets (ONLY requeues clips without completed storage assets).
 * - Zero paid API calls ($0.00 / Rp 0); owner still explicitly dispatches paid generation later.
 */
export async function recoverProductionRun(
  store: ProductionLifecycleStore,
  ownerId: string,
  input: z.infer<typeof recoverProductionRunSchema>,
  nowIso = new Date().toISOString()
): Promise<RecoverProductionRunResult> {
  const run = await store.getRun(ownerId, input.productionRunId);
  if (!run) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Production run '${input.productionRunId}' not found for verified studio owner.`,
    });
  }

  if (run.status === "completed") {
    throw new ProviderError({
      provider: "supabase",
      code: "UNSUPPORTED_CAPABILITY",
      retryable: false,
      message:
        "Completed Run Protection: production run yang sudah 'completed' tidak boleh dibuka ulang. Buat plan/run versi baru dari Production Room.",
    });
  }

  const clips = await store.listClips(ownerId, run.id);
  const preservedCompletedClipsCount = clips.filter(
    (c) => c.status === "completed" || Boolean(c.storagePath && c.videoAssetId)
  ).length;

  const releasedLeasesCount = await store.releaseStaleWorkerLeases(
    ownerId,
    run.id,
    nowIso
  );

  let requeuedClipsCount = 0;
  if (input.action === "resume_incomplete") {
    // ONLY reset clips that are NOT completed and have NO archived asset yet (zero double billing!).
    // Also includes queued unsubmitted clips whose `attemptCount > 0` so previously exhausted
    // pre-submission validation failures (e.g. before switching provider) can be dispatched cleanly.
    const recoverableIds = clips
      .filter(
        (c) =>
          c.status !== "completed" &&
          !c.storagePath &&
          !c.videoAssetId &&
          (c.status === "failed" ||
            c.status === "retrying" ||
            c.status === "needs_reconciliation" ||
            (c.status === "queued" &&
              !c.videoProviderJobId &&
              (c.attemptCount ?? 0) > 0))
      )
      .map((c) => c.id);

    requeuedClipsCount = await store.requeueRecoverableClips(
      ownerId,
      run.id,
      recoverableIds
    );
  }

  const nextStatus = "queued";
  const nextStage = run.approvalId ? "approved" : "planning";
  const prevHistory = Array.isArray(run.diagnostics.recoveryHistory)
    ? run.diagnostics.recoveryHistory
    : [];

  const cleanedDiagnostics: Record<string, unknown> = { ...run.diagnostics };
  delete cleanedDiagnostics.haltReason;
  delete cleanedDiagnostics.haltAction;

  const nextDiagnostics: Record<string, unknown> = {
    ...cleanedDiagnostics,
    recoveryHistory: [
      ...prevHistory.slice(-9),
      {
        recoveredAt: nowIso,
        action: input.action,
        note: input.note ? sanitizeSecrets(input.note) : null,
        requeuedClipsCount,
        preservedCompletedClipsCount,
        releasedLeasesCount,
      },
    ],
  };

  const updated = await store.updateNonCompletedRun(ownerId, run.id, {
    status: nextStatus,
    stage: nextStage,
    failedClips: 0,
    reconcilingClips: 0,
    errorCode: null,
    errorMessage: null,
    diagnostics: nextDiagnostics,
  });

  if (!updated) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNSUPPORTED_CAPABILITY",
      retryable: false,
      message:
        "Completed Run Protection: run transitioned to 'completed' concurrently and was NOT mutated.",
    });
  }

  return {
    recovered: true,
    action: input.action,
    productionRunId: run.id,
    projectId: run.projectId,
    requeuedClipsCount,
    preservedCompletedClipsCount,
    releasedLeasesCount,
    nextStatus,
    nextStage,
    recoveredAt: nowIso,
    billedCostUsd: 0,
    billedCostIdr: 0,
  };
}
