import type { MiniMaxNativeResolution } from "@/lib/providers/cost-calculator";

export type VideoProviderId = "kiosapi" | "kiosapi_id";

/**
 * HARD ARCHITECTURAL INVARIANT:
 * Owner selects video provider & model independently.
 * There is NO primary/backup hierarchy and NO automatic fallback or automatic provider switching.
 */
export const AUTOMATIC_VIDEO_FALLBACK_ENABLED = false as const;

/**
 * @deprecated Kept only for backward-compatible DB column mapping (`media_provider_state`).
 * Runtime selection is strictly owner-controlled with zero primary/backup hierarchy.
 */
export const PRIMARY_VIDEO_PROVIDER: VideoProviderId = "kiosapi";
/**
 * @deprecated Kept only for backward-compatible DB column mapping (`media_provider_state`).
 * Runtime selection is strictly owner-controlled with zero automatic fallback.
 */
export const FALLBACK_VIDEO_PROVIDER: VideoProviderId = "kiosapi_id";

/**
 * HARD SAFETY GUARD (Phase 3):
 * Paid video generation defaults strictly OFF (`false`) until explicit owner opt-in AND
 * Stage 5 server approval.
 * All Phase 3 tests use mock providers; manual reactivation calls ONLY free `GET /v1/models`.
 */
export const PAID_VIDEO_GENERATION_ENABLED = false as const;

/**
 * Runtime fail-closed server gate for paid video generation (`KiosAPI.com` / `Kiosapi.id`).
 * Returns `true` ONLY when `SHAA_ENABLE_PAID_VIDEO_GENERATION` is explicitly set to `"true"`.
 * Even when enabled, `POST /api/production/start` STILL enforces owner authentication,
 * persistent Stage 5 cost-estimate approval, spending guardrails, and per-clip idempotency.
 */
export function isPaidVideoGenerationEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env.SHAA_ENABLE_PAID_VIDEO_GENERATION?.trim() === "true";
}

export type MediaProviderStatus = "primary_active" | "fallback_active" | "degraded";

export type VideoJobStatus =
  | "submitting"
  | "queued"
  | "in_progress"
  | "completed"
  | "failed"
  | "reconciling";

export type VideoCurrency = "USD" | "IDR";

export interface MediaProviderStateRecord {
  id: string;
  userId: string;
  domain: "video";
  activeProvider: VideoProviderId;
  primaryProvider: "kiosapi";
  fallbackProvider: "kiosapi_id";
  fallbackReason: string | null;
  activatedAt: string | null;
  lastVerifiedAt: string | null;
  manualReactivatedAt: string | null;
  status: MediaProviderStatus;
  createdAt: string;
  updatedAt: string;
}

export interface VideoJobRecord {
  id: string;
  userId: string;
  projectId: string | null;
  productionJobId: string | null;
  sceneId: string | null;
  idempotencyKey: string;
  provider: VideoProviderId;
  modelId: string;
  providerTaskId: string | null;
  status: VideoJobStatus;
  currency: VideoCurrency;
  estimatedCost: number;
  actualCost: number | null;
  outputUrl: string | null;
  storageBucket: string | null;
  storagePath: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  billingRecorded: boolean;
  attemptCount: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface UnifiedVideoJobInput {
  idempotencyKey: string;
  prompt: string;
  seconds: number;
  resolution: MiniMaxNativeResolution;
  aspectRatio: "16:9" | "9:16" | "1:1" | "4:3" | "3:4" | "3:2" | "2:3" | "21:9";
  /**
   * Optional explicit owner-selected provider for this job.
   * When omitted, uses the owner's persisted selection from `media_provider_state`.
   * NEVER auto-switched on error.
   */
  selectedProvider?: VideoProviderId;
  /**
   * Optional explicit owner-selected video model ID for the chosen provider
   * (e.g. `MiniMax-H3` on `kiosapi`, or `minimax/h3` / `minimax/h3-i2v` on `kiosapi_id`).
   */
  selectedModelId?: string;
  generateAudio?: boolean;
  /** KiosAPI.com first-frame URL (mutually exclusive with `images`). */
  inputReference?: string;
  /** KiosAPI.com up to 9 visual reference URLs (not supported directly by Kiosapi.id). */
  images?: string[];
  /** Kiosapi.id I2V single base64 image + MIME (used ONLY when routed to Kiosapi.id I2V). */
  fallbackImageBase64?: string;
  fallbackImageMime?: "image/png" | "image/jpeg" | "image/webp";
  projectId?: string | null;
  productionJobId?: string | null;
  sceneId?: string | null;
}

export interface VideoProviderCostCompletenessMeta {
  loadedRowCount: number;
  totalRowCount: number | null;
  isTruncated: boolean;
  isComplete: boolean;
  source: "rpc_aggregate" | "paginated_scan" | "unavailable";
  /** True when `jobCount` comes from exact database `COUNT(*)` rather than capped `recentJobs` (25). */
  jobCountIsExact: boolean;
}

export interface VideoProviderCostSummary {
  usd: {
    totalActualUsd: number;
    totalEstimatedUsd: number;
    videoActualUsd: number;
    /** Exact lifetime USD video job count (or capped `recentJobCount` when `meta.jobCountIsExact === false`). */
    jobCount: number;
    recentJobCount?: number;
  };
  idr: {
    totalActualIdr: number;
    totalEstimatedIdr: number;
    videoActualIdr: number;
    voiceActualIdr: number;
    /** Exact lifetime IDR video job count (or capped `recentJobCount` when `meta.jobCountIsExact === false`). */
    jobCount: number;
    recentJobCount?: number;
  };
  meta?: VideoProviderCostCompletenessMeta;
}

export interface VideoProviderDashboardSnapshot {
  paidVideoGenerationEnabled: boolean;
  providerStateTableReady: boolean;
  videoJobsTableReady: boolean;
  state: MediaProviderStateRecord;
  recentJobs: VideoJobRecord[];
  costs: VideoProviderCostSummary;
}

export function buildDefaultMediaProviderState(
  userId: string,
  nowIso = new Date().toISOString()
): MediaProviderStateRecord {
  return {
    id: "default-video-provider-state",
    userId,
    domain: "video",
    activeProvider: "kiosapi",
    primaryProvider: "kiosapi",
    fallbackProvider: "kiosapi_id",
    fallbackReason: null,
    activatedAt: null,
    lastVerifiedAt: null,
    manualReactivatedAt: null,
    status: "primary_active",
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}
