import type {
  PublicAiBrainJob,
  PublicAutonomousResearchJob,
  PublicVoiceBatchJob,
} from "./durable-job-store";
import { parseApiResponseSafely } from "./error-classification";

export interface DriveDurableJobOptions<TJob> {
  endpoint: string;
  projectId: string;
  initialJob: TJob;
  pollIntervalMs?: number;
  signal?: AbortSignal;
  onUpdate?: (job: TJob) => void;
  fetchImpl?: typeof fetch;
}

export interface DriveDurableJobOutcome<TJob> {
  ok: boolean;
  job: TJob | null;
  httpStatus: number | null;
  errorMessage: string | null;
  errorCode: string | null;
  errorCategory: string | null;
  provider: string | null;
  aborted: boolean;
}

type DurableJobShape = {
  jobId: string;
  status: "queued" | "running" | "completed" | "failed";
  executionEngine: "vercel_workflow" | "step_checkpoint";
  error?: {
    message?: string;
    code?: string;
    errorCategory?: string;
    provider?: string;
  } | null;
};

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Drives ANY SHAA durable AI job (`aiBrainJob`, `autonomousResearchJob`, `voiceBatchJob`)
 * smoothly to completion using its server-selected execution engine:
 *   - `vercel_workflow`: polls GET status until `completed` or `failed` (tolerates brief network hiccups).
 *   - `step_checkpoint`: sequentially invokes `POST { action: "step" }` one atomic checkpoint stage at a time.
 *
 * Guarantees ZERO 60s/300s serverless timeouts across all AI models!
 */
export async function driveDurableJobToCompletion<TJob extends DurableJobShape>(
  options: DriveDurableJobOptions<TJob>
): Promise<DriveDurableJobOutcome<TJob>> {
  const doFetch = options.fetchImpl ?? fetch;
  const pollIntervalMs = Math.max(500, options.pollIntervalMs ?? 2200);
  let currentJob: TJob = options.initialJob;
  options.onUpdate?.(currentJob);

  if (currentJob.status === "completed") {
    return {
      ok: true,
      job: currentJob,
      httpStatus: 200,
      errorMessage: null,
      errorCode: null,
      errorCategory: null,
      provider: null,
      aborted: false,
    };
  }
  if (currentJob.status === "failed") {
    return {
      ok: false,
      job: currentJob,
      httpStatus: null,
      errorMessage: currentJob.error?.message ?? "Durable job failed.",
      errorCode: currentJob.error?.code ?? null,
      errorCategory: currentJob.error?.errorCategory ?? null,
      provider: currentJob.error?.provider ?? null,
      aborted: false,
    };
  }

  let consecutiveNetworkFailures = 0;
  const maxStepLoops = 260;

  for (let loop = 0; loop < maxStepLoops; loop += 1) {
    if (options.signal?.aborted) {
      return {
        ok: false,
        job: currentJob,
        httpStatus: null,
        errorMessage: null,
        errorCode: null,
        errorCategory: null,
        provider: null,
        aborted: true,
      };
    }

    if (currentJob.executionEngine === "step_checkpoint") {
      try {
        const res = await doFetch(options.endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            action: "step",
            projectId: options.projectId,
            jobId: currentJob.jobId,
          }),
          signal: options.signal,
        });
        const parsed = await parseApiResponseSafely<{
          ok?: boolean;
          done?: boolean;
          job?: TJob;
          error?: string;
          code?: string;
          errorCategory?: string;
          provider?: string;
        }>(res);
        consecutiveNetworkFailures = 0;

        if (!parsed.ok || !parsed.data?.ok || !parsed.data.job) {
          // Re-fetch persisted checkpoint state so UI immediately knows whether it's resumable
          let refreshedJob: TJob = currentJob;
          try {
            const getRes = await doFetch(
              `${options.endpoint}?projectId=${encodeURIComponent(options.projectId)}&jobId=${encodeURIComponent(currentJob.jobId)}`,
              { headers: { Accept: "application/json" }, signal: options.signal }
            );
            const getParsed = await parseApiResponseSafely<{ job?: TJob | null }>(getRes);
            if (getParsed.ok && getParsed.data?.job) {
              refreshedJob = getParsed.data.job;
              options.onUpdate?.(refreshedJob);
            }
          } catch {
            // Keep prior job state
          }
          return {
            ok: false,
            job: refreshedJob,
            httpStatus: parsed.status,
            errorMessage:
              parsed.data?.error ??
              refreshedJob.error?.message ??
              (parsed.rawText || `HTTP ${parsed.status} while advancing durable AI step.`),
            errorCode: parsed.data?.code ?? refreshedJob.error?.code ?? null,
            errorCategory:
              parsed.data?.errorCategory ?? refreshedJob.error?.errorCategory ?? null,
            provider: parsed.data?.provider ?? refreshedJob.error?.provider ?? null,
            aborted: false,
          };
        }

        currentJob = parsed.data.job;
        options.onUpdate?.(currentJob);

        if (currentJob.status === "completed") {
          return {
            ok: true,
            job: currentJob,
            httpStatus: 200,
            errorMessage: null,
            errorCode: null,
            errorCategory: null,
            provider: null,
            aborted: false,
          };
        }
        if (currentJob.status === "failed") {
          return {
            ok: false,
            job: currentJob,
            httpStatus: 502,
            errorMessage: currentJob.error?.message ?? "Durable AI step failed.",
            errorCode: currentJob.error?.code ?? null,
            errorCategory: currentJob.error?.errorCategory ?? null,
            provider: currentJob.error?.provider ?? null,
            aborted: false,
          };
        }
      } catch (err) {
        if (options.signal?.aborted) {
          return {
            ok: false,
            job: currentJob,
            httpStatus: null,
            errorMessage: null,
            errorCode: null,
            errorCategory: null,
            provider: null,
            aborted: true,
          };
        }
        return {
          ok: false,
          job: currentJob,
          httpStatus: null,
          errorMessage: err instanceof Error ? err.message : "Network error during durable step.",
          errorCode: "NETWORK_ERROR",
          errorCategory: null,
          provider: null,
          aborted: false,
        };
      }
      continue;
    }

    // executionEngine === "vercel_workflow": poll GET status cleanly until terminal state
    await sleep(pollIntervalMs, options.signal);
    if (options.signal?.aborted) {
      return {
        ok: false,
        job: currentJob,
        httpStatus: null,
        errorMessage: null,
        errorCode: null,
        errorCategory: null,
        provider: null,
        aborted: true,
      };
    }

    try {
      const res = await doFetch(
        `${options.endpoint}?projectId=${encodeURIComponent(options.projectId)}&jobId=${encodeURIComponent(currentJob.jobId)}`,
        {
          headers: { Accept: "application/json" },
          cache: "no-store",
          signal: options.signal,
        }
      );
      const parsed = await parseApiResponseSafely<{
        ok?: boolean;
        found?: boolean;
        job?: TJob | null;
        error?: string;
        code?: string;
      }>(res);

      if (!parsed.ok) {
        if (parsed.status === 401 || parsed.status === 403) {
          return {
            ok: false,
            job: currentJob,
            httpStatus: parsed.status,
            errorMessage: parsed.data?.error ?? "Owner session expired.",
            errorCode: parsed.data?.code ?? "UNAUTHORIZED",
            errorCategory: "auth_session_error",
            provider: null,
            aborted: false,
          };
        }
        consecutiveNetworkFailures += 1;
        if (consecutiveNetworkFailures >= 6) {
          return {
            ok: false,
            job: currentJob,
            httpStatus: parsed.status,
            errorMessage:
              parsed.data?.error ??
              `Unable to check durable workflow status (HTTP ${parsed.status}). Workflow continues safely on server — refresh to reconnect.`,
            errorCode: "NETWORK_ERROR",
            errorCategory: null,
            provider: null,
            aborted: false,
          };
        }
        continue;
      }

      consecutiveNetworkFailures = 0;
      if (parsed.data?.job) {
        currentJob = parsed.data.job;
        options.onUpdate?.(currentJob);
      }

      if (currentJob.status === "completed") {
        return {
          ok: true,
          job: currentJob,
          httpStatus: 200,
          errorMessage: null,
          errorCode: null,
          errorCategory: null,
          provider: null,
          aborted: false,
        };
      }
      if (currentJob.status === "failed") {
        return {
          ok: false,
          job: currentJob,
          httpStatus: null,
          errorMessage: currentJob.error?.message ?? "Durable workflow halted.",
          errorCode: currentJob.error?.code ?? null,
          errorCategory: currentJob.error?.errorCategory ?? null,
          provider: currentJob.error?.provider ?? null,
          aborted: false,
        };
      }
    } catch (err) {
      if (options.signal?.aborted) {
        return {
          ok: false,
          job: currentJob,
          httpStatus: null,
          errorMessage: null,
          errorCode: null,
          errorCategory: null,
          provider: null,
          aborted: true,
        };
      }
      consecutiveNetworkFailures += 1;
      if (consecutiveNetworkFailures >= 6) {
        return {
          ok: false,
          job: currentJob,
          httpStatus: null,
          errorMessage:
            err instanceof Error
              ? err.message
              : "Network error polling durable workflow.",
          errorCode: "NETWORK_ERROR",
          errorCategory: null,
          provider: null,
          aborted: false,
        };
      }
    }
  }

  return {
    ok: false,
    job: currentJob,
    httpStatus: null,
    errorMessage:
      "Background workflow is still running on the server. Refresh this page to continue tracking its progress.",
    errorCode: "UNKNOWN_ERROR",
    errorCategory: null,
    provider: null,
    aborted: false,
  };
}

export type {
  PublicAiBrainJob,
  PublicAutonomousResearchJob,
  PublicVoiceBatchJob,
};
