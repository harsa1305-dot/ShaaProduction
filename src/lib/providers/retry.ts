import { ProviderError } from "./errors";

export interface RetryPolicyOptions {
  /** Maximum number of attempts including the initial attempt (bounded 1..6). */
  maxAttempts?: number;
  /** Initial backoff delay in ms before attempt 2. */
  baseDelayMs?: number;
  /** Maximum cap on backoff delay in ms. */
  maxDelayMs?: number;
  /** Jitter ratio (0..1) applied to avoid thundering herd retries. */
  jitterRatio?: number;
  /** Custom sleep implementation (injectable for fast deterministic unit tests). */
  sleep?: (ms: number) => Promise<void>;
  /** Optional random source 0..1 (injectable for deterministic unit tests). */
  random?: () => number;
  /** Optional abort signal to cancel pending retries immediately. */
  signal?: AbortSignal;
  /** Optional hook fired right before waiting to retry. */
  onRetry?: (info: {
    attempt: number;
    maxAttempts: number;
    delayMs: number;
    error: unknown;
  }) => void;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export function computeBackoffDelayMs(params: {
  attempt: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitterRatio: number;
  retryAfterMs?: number;
  random?: () => number;
}): number {
  const { attempt, baseDelayMs, maxDelayMs, jitterRatio, retryAfterMs, random = Math.random } =
    params;

  if (retryAfterMs !== undefined && retryAfterMs >= 0) {
    return Math.min(retryAfterMs, maxDelayMs);
  }

  const exponential = Math.min(baseDelayMs * Math.pow(2, Math.max(0, attempt - 1)), maxDelayMs);
  const jitterRange = exponential * Math.max(0, Math.min(1, jitterRatio));
  const jitterOffset = (random() * 2 - 1) * jitterRange;
  return Math.max(0, Math.round(exponential + jitterOffset));
}

export function isErrorRetryable(error: unknown): boolean {
  if (error instanceof ProviderError) {
    return error.retryable;
  }
  if (error instanceof Error) {
    if (error.name === "AbortError") return false;
    const msg = error.message.toLowerCase();
    return (
      msg.includes("timeout") ||
      msg.includes("econnreset") ||
      msg.includes("econnrefused") ||
      msg.includes("etimedout") ||
      msg.includes("fetch failed")
    );
  }
  return false;
}

/**
 * Executes an async provider call with strictly bounded exponential backoff.
 * Never retries infinitely and never retries non-retryable validation/auth errors.
 */
export async function executeWithRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryPolicyOptions = {}
): Promise<T> {
  const maxAttempts = Math.min(Math.max(options.maxAttempts ?? 3, 1), 6);
  const baseDelayMs = options.baseDelayMs ?? 1_000;
  const maxDelayMs = options.maxDelayMs ?? 15_000;
  const jitterRatio = options.jitterRatio ?? 0.2;
  const sleep = options.sleep ?? defaultSleep;

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options.signal?.aborted) {
      throw options.signal.reason ?? new Error("Operation aborted");
    }

    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;

      const shouldRetry = attempt < maxAttempts && isErrorRetryable(error);
      if (!shouldRetry) {
        throw error;
      }

      const retryAfterMs =
        error instanceof ProviderError ? error.retryAfterMs : undefined;

      const delayMs = computeBackoffDelayMs({
        attempt,
        baseDelayMs,
        maxDelayMs,
        jitterRatio,
        retryAfterMs,
        random: options.random,
      });

      options.onRetry?.({
        attempt,
        maxAttempts,
        delayMs,
        error,
      });

      await sleep(delayMs);
    }
  }

  throw lastError;
}
