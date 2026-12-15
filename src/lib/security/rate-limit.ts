/**
 * Lightweight, bounded in-memory sliding-window rate limiter for single-owner
 * security hygiene (login attempts and sensitive external API endpoints).
 *
 * NOTE: On serverless platforms (Vercel), each warm instance enforces this window locally.
 * It provides zero-dependency abuse protection without adding database write overhead
 * or requiring external Redis infrastructure.
 */

export interface RateLimitPolicy {
  /** Maximum permitted requests within `windowMs`. */
  limit: number;
  /** Sliding window length in milliseconds. */
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSec: number;
}

const MAX_TRACKED_KEYS = 500;
const bucketStore = new Map<string, number[]>();

function pruneStore(nowMs: number, maxWindowMs: number) {
  if (bucketStore.size <= MAX_TRACKED_KEYS) return;
  for (const [k, timestamps] of bucketStore.entries()) {
    const fresh = timestamps.filter((t) => nowMs - t < maxWindowMs);
    if (fresh.length === 0) {
      bucketStore.delete(k);
    } else {
      bucketStore.set(k, fresh);
    }
    if (bucketStore.size <= Math.floor(MAX_TRACKED_KEYS * 0.8)) {
      break;
    }
  }
}

export function checkRateLimit(
  bucketKey: string,
  policy: RateLimitPolicy,
  nowMs = Date.now()
): RateLimitResult {
  const safeLimit = Math.max(1, Math.floor(policy.limit));
  const safeWindow = Math.max(1000, Math.floor(policy.windowMs));
  const key = bucketKey.trim().toLowerCase().slice(0, 160);
  const cutoff = nowMs - safeWindow;

  const existing = bucketStore.get(key) ?? [];
  const active = existing.filter((ts) => ts > cutoff);

  if (active.length >= safeLimit) {
    const oldest = active[0] ?? nowMs;
    const retryAfterMs = Math.max(1000, oldest + safeWindow - nowMs);
    bucketStore.set(key, active);
    return {
      allowed: false,
      limit: safeLimit,
      remaining: 0,
      retryAfterSec: Math.ceil(retryAfterMs / 1000),
    };
  }

  active.push(nowMs);
  bucketStore.set(key, active);
  pruneStore(nowMs, safeWindow);

  return {
    allowed: true,
    limit: safeLimit,
    remaining: Math.max(0, safeLimit - active.length),
    retryAfterSec: 0,
  };
}

export function resetRateLimitStore(): void {
  bucketStore.clear();
}

/**
 * Route-level sliding-window rate-limit check.
 * Skips cross-test state accumulation inside Vitest (`process.env.VITEST === "true"`)
 * unless `enforceInTest: true` is passed explicitly; always active in local dev, Preview, and Production.
 */
export function checkApiRouteRateLimit(
  bucketKey: string,
  policy: RateLimitPolicy,
  options?: { nowMs?: number; enforceInTest?: boolean }
): RateLimitResult {
  if (process.env.VITEST === "true" && !options?.enforceInTest) {
    return {
      allowed: true,
      limit: policy.limit,
      remaining: policy.limit,
      retryAfterSec: 0,
    };
  }
  return checkRateLimit(bucketKey, policy, options?.nowMs);
}

export const STUDIO_RATE_LIMITS = {
  ownerLogin: { limit: 10, windowMs: 60_000 } as const,
  providerVerify: { limit: 30, windowMs: 60_000 } as const,
  balanceRefresh: { limit: 30, windowMs: 60_000 } as const,
  creativeGenerate: { limit: 20, windowMs: 60_000 } as const,
  productionStart: { limit: 20, windowMs: 60_000 } as const,
  /** Free read-only task polling; sized for ~8s UI cadence with headroom. */
  productionPoll: { limit: 40, windowMs: 60_000 } as const,
  voiceAudition: { limit: 30, windowMs: 60_000 } as const,
  brainControl: { limit: 40, windowMs: 60_000 } as const,
} as const;
