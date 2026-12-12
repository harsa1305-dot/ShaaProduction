import crypto from "node:crypto";
import { sanitizeSecrets } from "@/lib/env";
import { ProviderError } from "@/lib/providers/errors";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import type { ClaimedAssemblyJob, WorkerQueuePort } from "./types";

/**
 * Server-only Supabase persistent queue adapter implementing optimistic lease-locking
 * over `public.production_jobs` (`worker_id`, `lease_token`, `lease_expires_at`, `heartbeat_at`).
 * Prevents two worker processes from claiming or rendering the same assembly job concurrently.
 */
export class SupabaseWorkerQueue implements WorkerQueuePort {
  private readonly injectedAdmin?: ReturnType<typeof createSupabaseAdminClient>;

  constructor(adminClient?: ReturnType<typeof createSupabaseAdminClient>) {
    this.injectedAdmin = adminClient;
  }

  private requireAdmin() {
    const admin = this.injectedAdmin ?? createSupabaseAdminClient();
    if (!admin) {
      throw new ProviderError({
        provider: "supabase",
        code: "CONFIG_ERROR",
        retryable: false,
        message: "Supabase server admin client is not configured for worker queue.",
      });
    }
    return admin;
  }

  async claimNextAssemblyJob(params: {
    workerId: string;
    leaseDurationMs: number;
    nowIso: string;
  }): Promise<ClaimedAssemblyJob | null> {
    const admin = this.requireAdmin();

    // Find oldest eligible `video_assembly` or `teaser_assembly` job:
    //   - queued or retrying whose retry window passed (or null)
    //   - OR stale processing job whose previous worker lease expired
    const { data: candidates, error } = await admin
      .from("production_jobs")
      .select("*")
      .in("job_type", ["video_assembly", "teaser_assembly"])
      .in("status", ["queued", "retrying", "processing"])
      .order("created_at", { ascending: true })
      .limit(10);

    if (error || !Array.isArray(candidates) || candidates.length === 0) {
      return null;
    }

    const nowMs = Date.parse(params.nowIso);
    const eligible = candidates.find((row) => {
      const r = row as Record<string, unknown>;
      const status = String(r.status);
      const nextRetry =
        typeof r.next_retry_at === "string" ? Date.parse(r.next_retry_at) : null;
      const leaseExp =
        typeof r.lease_expires_at === "string" ? Date.parse(r.lease_expires_at) : null;

      if (status === "queued") return true;
      if (status === "retrying") return nextRetry === null || nextRetry <= nowMs;
      if (status === "processing") return leaseExp !== null && leaseExp <= nowMs;
      return false;
    }) as Record<string, unknown> | undefined;

    if (!eligible) return null;

    const jobId = String(eligible.id);
    const prevUpdatedAt = String(eligible.updated_at);
    const leaseToken = crypto.randomUUID();
    const leaseExpiresAt = new Date(nowMs + params.leaseDurationMs).toISOString();
    const nextAttempt = Math.max(0, Number(eligible.attempt_count ?? 0)) + 1;

    // Compare-and-swap claim guard on `(id, status, updated_at)`
    const { data: claimed, error: claimErr } = await admin
      .from("production_jobs")
      .update({
        status: "processing",
        worker_id: params.workerId,
        lease_token: leaseToken,
        lease_expires_at: leaseExpiresAt,
        heartbeat_at: params.nowIso,
        started_at: eligible.started_at ?? params.nowIso,
        attempt_count: nextAttempt,
      })
      .eq("id", jobId)
      .eq("status", String(eligible.status))
      .eq("updated_at", prevUpdatedAt)
      .select("*")
      .maybeSingle();

    if (claimErr || !claimed) {
      // Another worker won the atomic claim race
      return null;
    }

    const row = claimed as Record<string, unknown>;
    return {
      id: String(row.id),
      userId: String(row.user_id),
      projectId: String(row.project_id),
      episodeId: typeof row.episode_id === "string" ? row.episode_id : null,
      productionRunId: String(row.production_run_id ?? ""),
      jobType:
        row.job_type === "teaser_assembly" ? "teaser_assembly" : "video_assembly",
      attemptCount: Number(row.attempt_count ?? nextAttempt),
      maxAttempts: Math.max(1, Number(row.max_attempts ?? 3)),
      workerId: params.workerId,
      leaseToken,
      leaseExpiresAt,
      payload: (row.request_payload ?? {}) as ClaimedAssemblyJob["payload"],
    };
  }

  async renewLeaseAndProgress(params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    progress: number;
    leaseExpiresAt: string;
    heartbeatAt: string;
  }): Promise<boolean> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("production_jobs")
      .update({
        progress: params.progress,
        lease_expires_at: params.leaseExpiresAt,
        heartbeat_at: params.heartbeatAt,
      })
      .eq("id", params.jobId)
      .eq("worker_id", params.workerId)
      .eq("lease_token", params.leaseToken)
      .eq("status", "processing")
      .select("id")
      .maybeSingle();

    return !error && Boolean(data?.id);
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
  }): Promise<{ videoAssetId: string }> {
    const admin = this.requireAdmin();
    const isTeaser = params.job.jobType === "teaser_assembly";
    const assetType = isTeaser ? "teaser_clip" : "assembled_episode";

    // Lease ownership pre-check BEFORE inserting video_assets so a stale worker never writes orphan assets
    const { data: activeLease, error: leaseCheckErr } = await admin
      .from("production_jobs")
      .select("id")
      .eq("id", params.job.id)
      .eq("worker_id", params.job.workerId)
      .eq("lease_token", params.job.leaseToken)
      .eq("status", "processing")
      .maybeSingle();

    if (leaseCheckErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: true,
        message: `Failed to verify active job lease before completion: ${sanitizeSecrets(leaseCheckErr.message)}`,
      });
    }

    if (!activeLease?.id) {
      throw new ProviderError({
        provider: "supabase",
        code: "LEASE_LOST",
        retryable: false,
        message: `Stale worker lease detected for job '${params.job.id}'; skipping video_assets insert and completion.`,
      });
    }

    // Idempotency guard: reuse existing video_assets row for this job if retry recovered after insert
    const { data: existingAsset, error: existingErr } = await admin
      .from("video_assets")
      .select("id")
      .eq("user_id", params.job.userId)
      .eq("production_job_id", params.job.id)
      .eq("asset_type", assetType)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (existingErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: true,
        message: `Failed to check existing video asset for idempotency: ${sanitizeSecrets(existingErr.message)}`,
      });
    }

    let videoAssetId: string;
    if (existingAsset?.id) {
      videoAssetId = String(existingAsset.id);
    } else {
      const { data: assetRow, error: assetErr } = await admin
        .from("video_assets")
        .insert({
          user_id: params.job.userId,
          project_id: params.job.projectId,
          episode_id: params.job.episodeId,
          production_job_id: params.job.id,
          asset_type: assetType,
          source_provider: "local_ffmpeg",
          storage_bucket: params.asset.storageBucket,
          storage_path: params.asset.storagePath,
          native_resolution: params.asset.nativeResolution,
          export_resolution: params.asset.exportResolution,
          resolution_disclosure: params.asset.resolutionDisclosure,
          aspect_ratio: params.asset.aspectRatio,
          fps: params.asset.fps,
          duration_seconds: params.asset.durationSeconds,
          file_size_bytes: params.asset.fileSizeBytes,
          has_native_audio: true,
          branding_applied: params.asset.brandingApplied,
          archived_at: params.completedAt,
          sha256_checksum: params.asset.sha256Checksum,
        })
        .select("id")
        .single();

      if (assetErr || !assetRow?.id) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: true,
          message: `Failed to insert assembled video asset: ${sanitizeSecrets(assetErr?.message ?? "No row")}`,
        });
      }

      videoAssetId = String(assetRow.id);
    }

    // Verified CAS completion on production_jobs: MUST return updated row before mutating production_runs
    const { data: completedJob, error: jobErr } = await admin
      .from("production_jobs")
      .update({
        status: "completed",
        progress: 100,
        lease_token: null,
        lease_expires_at: null,
        completed_at: params.completedAt,
        result_payload: {
          videoAssetId,
          storagePath: params.asset.storagePath,
          sha256Checksum: params.asset.sha256Checksum,
          engine: params.asset.engine,
        },
      })
      .eq("id", params.job.id)
      .eq("worker_id", params.job.workerId)
      .eq("lease_token", params.job.leaseToken)
      .eq("status", "processing")
      .select("id")
      .maybeSingle();

    if (jobErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: true,
        message: `Failed to mark assembly job completed: ${sanitizeSecrets(jobErr.message)}`,
      });
    }

    if (!completedJob?.id) {
      throw new ProviderError({
        provider: "supabase",
        code: "LEASE_LOST",
        retryable: false,
        message: `Stale worker lease on job '${params.job.id}' during completion CAS update; production_runs left untouched.`,
      });
    }

    if (params.job.productionRunId) {
      const runPatch: Record<string, unknown> = isTeaser
        ? { teaser_video_asset_id: videoAssetId }
        : {
            final_video_asset_id: videoAssetId,
            status: "completed",
            stage: "completed",
            progress: 100,
            completed_at: params.completedAt,
          };

      const { error: runErr } = await admin
        .from("production_runs")
        .update(runPatch)
        .eq("user_id", params.job.userId)
        .eq("id", params.job.productionRunId);

      if (runErr) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: true,
          message: `Failed to update production run after assembly completion: ${sanitizeSecrets(runErr.message)}`,
        });
      }
    }

    return { videoAssetId };
  }

  async failAssemblyJob(params: {
    job: ClaimedAssemblyJob;
    nextStatus: "retrying" | "failed";
    nextRetryAt: string | null;
    errorCode: string;
    errorMessage: string;
  }): Promise<void> {
    const admin = this.requireAdmin();
    // Guard with lease_token + status <> 'completed' AND verify updated row so stale workers NEVER overwrite active/completed runs!
    const { data: failedJob } = await admin
      .from("production_jobs")
      .update({
        status: params.nextStatus,
        next_retry_at: params.nextRetryAt,
        lease_token: null,
        lease_expires_at: null,
        error_code: params.errorCode,
        error_message: sanitizeSecrets(params.errorMessage),
      })
      .eq("id", params.job.id)
      .eq("lease_token", params.job.leaseToken)
      .neq("status", "completed")
      .select("id")
      .maybeSingle();

    // Teaser failures, stale leases, or preflight errors must NEVER overwrite an active or completed production run!
    if (
      failedJob?.id &&
      params.job.productionRunId &&
      params.nextStatus === "failed" &&
      params.job.jobType !== "teaser_assembly"
    ) {
      await admin
        .from("production_runs")
        .update({
          status: "failed",
          stage: "failed",
          error_code: params.errorCode,
          error_message: sanitizeSecrets(params.errorMessage),
        })
        .eq("user_id", params.job.userId)
        .eq("id", params.job.productionRunId)
        .neq("status", "completed")
        .is("final_video_asset_id", null);
    }
  }
}
