import { z } from "zod";
import {
  classifyProviderConnectionStatus,
  diagnoseKiosApiIdEnvKey,
  sanitizeSecrets,
  shouldPersistOperationalWrites,
  type ProviderConnectionStatus,
  type ProviderEnvKeyDiagnosis,
  type RuntimeEnvironmentKind,
} from "@/lib/env";
import {
  CENTRALIZED_VIDEO_PRICING,
  roundIdr,
  roundUsd,
  type VideoGenerationResolution,
} from "@/lib/providers/cost-calculator";
import { ProviderError } from "@/lib/providers/errors";
import type {
  KiosApiIdBalanceResult,
  KiosApiIdTierResult,
  KiosApiIdUsageHistoryResult,
} from "@/lib/providers/kiosapi-id";

export type BalanceTruthStatus = "live" | "manual_snapshot" | "stale" | "unavailable";

export const BALANCE_CACHE_TTL_MS = 60_000;
export const LIVE_BALANCE_STALE_MS = 15 * 60 * 1000;
export const MANUAL_SNAPSHOT_STALE_MS = 7 * 24 * 60 * 60 * 1000;

export const UNAVAILABLE_PUBLIC_BALANCE_MESSAGE_ID =
  "Saldo tidak tersedia melalui API publik terverifikasi";

export const BUDGET_FORECAST_DISCLAIMER_ID =
  "Estimasi dapat berbeda dari biaya aktual karena retry, diskon tier, durasi klip aktual (4–12s), dan tagihan aktual provider.";

export const BUDGET_FORECAST_DURATIONS = [
  { seconds: 30, label: "30s" },
  { seconds: 60, label: "1m" },
  { seconds: 180, label: "3m" },
  { seconds: 300, label: "5m" },
  { seconds: 600, label: "10m" },
] as const;

export const PROVIDER_DASHBOARD_URLS = {
  kiosapi: "https://kiosapi.com",
  kiosapi_id: "https://kiosapi.id",
  sumopod: "https://sumopod.com",
} as const;

export const manualBalanceSnapshotInputSchema = z.discriminatedUnion("provider", [
  z
    .object({
      provider: z.literal("kiosapi"),
      balanceUsd: z.number().finite().min(0).max(1_000_000),
      notes: z.string().trim().max(400).optional().default(""),
    })
    .strict(),
  z
    .object({
      provider: z.literal("sumopod"),
      aiBalanceUsd: z.number().finite().min(0).max(1_000_000).nullable(),
      mainBillingCreditUsd: z.number().finite().min(0).max(1_000_000).nullable().optional(),
      apiKeySpendingLimitUsd: z.number().finite().min(0).max(1_000_000).nullable().optional(),
      notes: z.string().trim().max(400).optional().default(""),
    })
    .strict(),
]);

export type ManualBalanceSnapshotInput = z.infer<typeof manualBalanceSnapshotInputSchema>;

export interface StoredBalanceSnapshotRow {
  provider: "kiosapi" | "kiosapi_id" | "sumopod";
  sourceType: "live_cache" | "manual_snapshot";
  currency: "USD" | "IDR";
  balanceUsd: number | null;
  balanceIdr: number | null;
  /** Strictly separated Sumopod USD credit fields. */
  aiBalanceUsd: number | null;
  mainBillingCreditUsd: number | null;
  apiKeySpendingLimitUsd: number | null;
  tierName: string | null;
  discountPct: number | null;
  monthSpendIdr: number | null;
  bonusTokens: number | null;
  monthlyCapIdr: number | null;
  notes: string;
  lastError: string | null;
  capturedAt: string;
  metadata: Record<string, unknown>;
}

export interface SumopodCostHistoryStats {
  actualCallCount: number;
  totalHistoricalSpendUsd: number;
  totalHistoricalTokens: number;
  averageCostPerCallUsd: number | null;
  loadedRowCount?: number;
  totalRowCount?: number | null;
  isTruncated?: boolean;
  isComplete?: boolean;
}

export interface ProviderBalanceSnapshotStore {
  loadLatestSnapshots(ownerId: string): Promise<{
    tableReady: boolean;
    snapshots: StoredBalanceSnapshotRow[];
  }>;
  upsertSnapshot(
    ownerId: string,
    row: StoredBalanceSnapshotRow
  ): Promise<{ persisted: boolean; tableReady: boolean }>;
  loadSumopodCostHistory(ownerId: string): Promise<SumopodCostHistoryStats>;
}

export interface KiosApiIdBalanceClient {
  getBalance(timeoutMs?: number): Promise<KiosApiIdBalanceResult>;
  getTier(timeoutMs?: number): Promise<KiosApiIdTierResult>;
  getUsageHistory(days?: number, timeoutMs?: number): Promise<KiosApiIdUsageHistoryResult>;
}

export interface VideoResolutionBudgetForecast {
  generationResolution: VideoGenerationResolution;
  baseRatePerSec: number;
  effectiveRatePerSec: number;
  discountPct: number;
  maxGenerationSeconds: number;
  formattedMaxDuration: string;
  estimatedClipsRange: {
    minClips12s: number;
    avgClips6s: number;
    maxClips4s: number;
  };
  scenarios: Array<{
    label: string;
    durationSeconds: number;
    estimatedCost: number;
    estimatedClipsAvg6s: number;
    affordable: boolean;
    remainingAfter: number | null;
  }>;
}

export interface ProviderBudgetForecast {
  provider: "kiosapi" | "kiosapi_id";
  currency: "USD" | "IDR";
  availableBalance: number | null;
  sourceStatus: BalanceTruthStatus;
  byResolution: Record<VideoGenerationResolution, VideoResolutionBudgetForecast>;
  disclaimer: string;
}

export interface SumopodUsageEstimate {
  sufficientHistory: boolean;
  isIncompleteHistory?: boolean;
  loadedRowCount?: number;
  totalRowCount?: number | null;
  statusText: string;
  sampleCount: number;
  totalHistoricalSpendUsd: number;
  totalHistoricalTokens: number;
  averageCostPerCallUsd: number | null;
  estimatedRemainingCallsFromAiBalance: number | null;
  note: string;
}

export interface ProviderBalanceMonitorSnapshot {
  generatedAt: string;
  cached: boolean;
  cacheTtlSeconds: number;
  runtimeEnvironment: RuntimeEnvironmentKind;
  snapshotTableReady: boolean;
  billedCostUsd: 0;
  billedCostIdr: 0;
  /** Strictly never mutates `media_provider_state` during balance refresh. */
  providerStateMutated: false;
  kiosapiIdDiagnosis: ProviderEnvKeyDiagnosis;
  kiosapi: {
    provider: "kiosapi";
    displayName: "KiosAPI.com";
    roleLabel: "Provider Utama — Video MiniMax H3";
    currency: "USD";
    publicBalanceApiSupported: false;
    publicApiNotice: string;
    dashboardUrl: string;
    connectionStatus: ProviderConnectionStatus;
    truthStatus: BalanceTruthStatus;
    manualBalanceUsd: number | null;
    lastManualUpdatedAt: string | null;
    notes: string;
  };
  kiosapiId: {
    provider: "kiosapi_id";
    displayName: "Kiosapi.id";
    roleLabel: "Provider Cadangan Video & Primary Voice Engine";
    currency: "IDR";
    publicBalanceApiSupported: true;
    dashboardUrl: string;
    connectionStatus: ProviderConnectionStatus;
    truthStatus: BalanceTruthStatus;
    balanceRupiah: number | null;
    bonusTokens: number | null;
    monthSpendRupiah: number | null;
    monthlyCapRupiah: number | null;
    tier: {
      name: string;
      discountPct: number;
      effectiveDiscountPct: number;
      prevMonthSpendRupiah: number;
      nextTier: KiosApiIdTierResult["nextTier"];
    } | null;
    usageHistory: KiosApiIdUsageHistoryResult | null;
    usageDays: number;
    lastUpdatedAt: string | null;
    lastError: string | null;
  };
  sumopod: {
    provider: "sumopod";
    displayName: "Sumopod";
    roleLabel: "AI Brain — DeepSeek V4.1 Flash";
    currency: "USD";
    publicBalanceApiSupported: false;
    publicApiNotice: string;
    dashboardUrl: string;
    connectionStatus: ProviderConnectionStatus;
    truthStatus: BalanceTruthStatus;
    /** Strictly separated credit buckets per official Sumopod documentation. */
    aiBalanceUsd: number | null;
    mainBillingCreditUsd: number | null;
    apiKeySpendingLimitUsd: number | null;
    lastManualUpdatedAt: string | null;
    notes: string;
    usageEstimate: SumopodUsageEstimate;
  };
  forecasts: {
    kiosapiUsd: ProviderBudgetForecast;
    kiosapiIdIdr: ProviderBudgetForecast;
    /** Always false: balances & forecasts across USD and IDR providers are NEVER summed. */
    summedAcrossProviders: false;
    separationNote: string;
    disclaimer: string;
  };
}

export function formatDurationCompact(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  if (safe === 0) return "0s";
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
  if (mins > 0) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  return `${secs}s`;
}

/**
 * Computes strictly single-currency video budget forecast for BOTH `768P` and `2K`
 * using `CENTRALIZED_VIDEO_PRICING`. NEVER combines USD + IDR or sums across providers.
 */
export function computeVideoBudgetForecast(params: {
  provider: "kiosapi" | "kiosapi_id";
  balanceAmount: number | null;
  sourceStatus: BalanceTruthStatus;
  discountPct?: number;
}): ProviderBudgetForecast {
  const isUsd = params.provider === "kiosapi";
  const currency: "USD" | "IDR" = isUsd ? "USD" : "IDR";
  const safeDiscount =
    !isUsd && typeof params.discountPct === "number" && Number.isFinite(params.discountPct)
      ? Math.max(0, Math.min(20, params.discountPct))
      : 0;
  const hasBalance =
    typeof params.balanceAmount === "number" &&
    Number.isFinite(params.balanceAmount) &&
    params.balanceAmount >= 0;
  const bal = hasBalance ? params.balanceAmount! : null;

  const buildRes = (genRes: VideoGenerationResolution): VideoResolutionBudgetForecast => {
    const baseRate = isUsd
      ? CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond[genRes]
      : CENTRALIZED_VIDEO_PRICING.kiosapi_id.perSecond[genRes];
    const effectiveRate = isUsd
      ? baseRate
      : roundIdr(baseRate * (1 - safeDiscount / 100));
    const maxSec =
      bal !== null && effectiveRate > 0 ? Math.floor((bal + 1e-9) / effectiveRate) : 0;

    return {
      generationResolution: genRes,
      baseRatePerSec: baseRate,
      effectiveRatePerSec: effectiveRate,
      discountPct: safeDiscount,
      maxGenerationSeconds: maxSec,
      formattedMaxDuration: formatDurationCompact(maxSec),
      estimatedClipsRange: {
        minClips12s: maxSec >= 4 ? Math.ceil(maxSec / 12) : 0,
        avgClips6s: maxSec >= 4 ? Math.floor(maxSec / 6) : 0,
        maxClips4s: maxSec >= 4 ? Math.floor(maxSec / 4) : 0,
      },
      scenarios: BUDGET_FORECAST_DURATIONS.map((d) => {
        const rawCost = d.seconds * effectiveRate;
        const estimatedCost = isUsd ? roundUsd(rawCost) : roundIdr(rawCost);
        const affordable = bal !== null ? bal + 1e-9 >= estimatedCost : false;
        const remainingAfter =
          bal !== null
            ? isUsd
              ? roundUsd(Math.max(0, bal - estimatedCost))
              : roundIdr(Math.max(0, bal - estimatedCost))
            : null;
        return {
          label: d.label,
          durationSeconds: d.seconds,
          estimatedCost,
          estimatedClipsAvg6s: Math.ceil(d.seconds / 6),
          affordable,
          remainingAfter,
        };
      }),
    };
  };

  return {
    provider: params.provider,
    currency,
    availableBalance: bal,
    sourceStatus: params.sourceStatus,
    byResolution: {
      "768P": buildRes("768P"),
      "2K": buildRes("2K"),
    },
    disclaimer: BUDGET_FORECAST_DISCLAIMER_ID,
  };
}

/**
 * Estimates Sumopod DeepSeek remaining runs strictly from persisted actual `cost_records`.
 * NEVER fabricates token pricing — returns `"Insufficient usage history"` if no records exist.
 */
export function computeSumopodUsageEstimate(params: {
  aiBalanceUsd: number | null;
  history: SumopodCostHistoryStats;
}): SumopodUsageEstimate {
  const { history, aiBalanceUsd } = params;
  const loadedRows = history.loadedRowCount ?? history.actualCallCount;
  const totalRows = history.totalRowCount ?? null;

  // Never compute remaining-run predictions from incomplete or truncated Sumopod history.
  if (history.isTruncated === true || history.isComplete === false) {
    const scopeLabel =
      totalRows !== null
        ? `${loadedRows.toLocaleString("id-ID")} dari ${totalRows.toLocaleString("id-ID")} baris`
        : `${loadedRows.toLocaleString("id-ID")} baris (total tidak diketahui)`;
    return {
      sufficientHistory: false,
      isIncompleteHistory: true,
      loadedRowCount: loadedRows,
      totalRowCount: totalRows,
      statusText: "Insufficient usage history",
      sampleCount: history.actualCallCount,
      totalHistoricalSpendUsd: roundUsd(history.totalHistoricalSpendUsd),
      totalHistoricalTokens: history.totalHistoricalTokens,
      averageCostPerCallUsd: null,
      estimatedRemainingCallsFromAiBalance: null,
      note: `Parsial (${scopeLabel}): histori aktual DeepSeek di \`cost_records\` belum lengkap. Estimasi sisa generasi dinonaktifkan agar tidak menampilkan prediksi yang seolah akurat.`,
    };
  }

  if (
    history.actualCallCount < 1 ||
    !history.averageCostPerCallUsd ||
    history.averageCostPerCallUsd <= 0
  ) {
    return {
      sufficientHistory: false,
      isIncompleteHistory: false,
      loadedRowCount: loadedRows,
      totalRowCount: totalRows ?? loadedRows,
      statusText: "Insufficient usage history",
      sampleCount: history.actualCallCount,
      totalHistoricalSpendUsd: roundUsd(history.totalHistoricalSpendUsd),
      totalHistoricalTokens: history.totalHistoricalTokens,
      averageCostPerCallUsd: null,
      estimatedRemainingCallsFromAiBalance: null,
      note: "Belum ada histori transaksi aktual DeepSeek di `cost_records` untuk menghitung estimasi pemakaian. Saldo Main Billing Credit dan API Key Spending Limit dipisahkan dari AI Balance.",
    };
  }

  const remaining =
    aiBalanceUsd !== null && aiBalanceUsd >= 0
      ? Math.floor(aiBalanceUsd / history.averageCostPerCallUsd)
      : null;

  return {
    sufficientHistory: true,
    isIncompleteHistory: false,
    loadedRowCount: loadedRows,
    totalRowCount: totalRows ?? loadedRows,
    statusText: `Rata-rata $${history.averageCostPerCallUsd.toFixed(6)}/generasi (${history.actualCallCount} call aktual)`,
    sampleCount: history.actualCallCount,
    totalHistoricalSpendUsd: roundUsd(history.totalHistoricalSpendUsd),
    totalHistoricalTokens: history.totalHistoricalTokens,
    averageCostPerCallUsd: roundUsd(history.averageCostPerCallUsd),
    estimatedRemainingCallsFromAiBalance: remaining,
    note: "Estimasi berdasarkan histori aktual lengkap `cost_records` DeepSeek (AI Balance saja; tidak menghitung Main Billing Credit VPS/domain).",
  };
}

function isOlderThan(iso: string | null | undefined, thresholdMs: number, nowMs: number): boolean {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return false;
  return nowMs - t > thresholdMs;
}

interface CacheEntry {
  expiresAtMs: number;
  snapshot: ProviderBalanceMonitorSnapshot;
}

const sharedServerCache = new Map<string, CacheEntry>();

export function clearBalanceMonitorCache(ownerId?: string): void {
  if (!ownerId) {
    sharedServerCache.clear();
    return;
  }
  for (const key of sharedServerCache.keys()) {
    if (key.startsWith(`${ownerId}:`)) {
      sharedServerCache.delete(key);
    }
  }
}

export class ProviderBalanceMonitorService {
  private readonly store: ProviderBalanceSnapshotStore;
  private readonly createKiosApiIdClient?: () => KiosApiIdBalanceClient | null;
  private readonly envSource: Record<string, string | undefined>;
  private readonly cache: Map<string, CacheEntry>;
  private readonly cacheTtlMs: number;
  private readonly now: () => Date;

  constructor(options: {
    store: ProviderBalanceSnapshotStore;
    createKiosApiIdClient?: () => KiosApiIdBalanceClient | null;
    envSource?: Record<string, string | undefined>;
    cache?: Map<string, CacheEntry>;
    cacheTtlMs?: number;
    now?: () => Date;
  }) {
    this.store = options.store;
    this.createKiosApiIdClient = options.createKiosApiIdClient;
    this.envSource = options.envSource ?? process.env;
    this.cache = options.cache ?? sharedServerCache;
    this.cacheTtlMs = options.cacheTtlMs ?? BALANCE_CACHE_TTL_MS;
    this.now = options.now ?? (() => new Date());
  }

  async getSnapshot(
    ownerId: string,
    options: {
      forceRefresh?: boolean;
      skipLiveFetch?: boolean;
      days?: number;
      timeoutMs?: number;
    } = {}
  ): Promise<ProviderBalanceMonitorSnapshot> {
    const safeDays = Math.max(1, Math.min(90, Math.round(options.days ?? 7)));
    const cacheKey = `${ownerId}:${safeDays}`;
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    if (!options.forceRefresh && !options.skipLiveFetch) {
      const hit = this.cache.get(cacheKey);
      if (hit && hit.expiresAtMs > nowMs) {
        return { ...hit.snapshot, cached: true };
      }
    }

    const kiosapiIdDiagnosis = diagnoseKiosApiIdEnvKey(this.envSource);
    const deepseekConfigured = (this.envSource.DEEPSEEK_API_KEY ?? "").trim().length >= 12;
    const minimaxConfigured = (this.envSource.MINIMAX_API_KEY ?? "").trim().length >= 12;

    const [{ tableReady, snapshots }, sumopodHistory] = await Promise.all([
      this.store.loadLatestSnapshots(ownerId),
      this.store.loadSumopodCostHistory(ownerId),
    ]);

    const latestByKey = new Map<string, StoredBalanceSnapshotRow>();
    for (const s of snapshots) {
      const k = `${s.provider}:${s.sourceType}`;
      if (!latestByKey.has(k)) latestByKey.set(k, s);
    }

    const kiosapiManual = latestByKey.get("kiosapi:manual_snapshot") ?? null;
    const sumopodManual = latestByKey.get("sumopod:manual_snapshot") ?? null;
    const cachedKiosIdEntry = this.cache.get(cacheKey)?.snapshot.kiosapiId ?? null;
    const storedKiosId = latestByKey.get("kiosapi_id:live_cache") ?? null;

    // Last known Kiosapi.id IDR balance (NEVER reset to 0 on API failure!)
    const lastKnownBalanceIdr =
      cachedKiosIdEntry?.balanceRupiah ?? storedKiosId?.balanceIdr ?? null;
    const lastKnownBonusTokens =
      cachedKiosIdEntry?.bonusTokens ?? storedKiosId?.bonusTokens ?? null;
    const lastKnownMonthSpendIdr =
      cachedKiosIdEntry?.monthSpendRupiah ?? storedKiosId?.monthSpendIdr ?? null;
    const lastKnownMonthlyCapIdr =
      cachedKiosIdEntry?.monthlyCapRupiah ?? storedKiosId?.monthlyCapIdr ?? null;
    const lastKnownTier =
      cachedKiosIdEntry?.tier ??
      (storedKiosId?.tierName
        ? {
            name: storedKiosId.tierName,
            discountPct: storedKiosId.discountPct ?? 0,
            effectiveDiscountPct: storedKiosId.discountPct ?? 0,
            prevMonthSpendRupiah: 0,
            nextTier: null,
          }
        : null);
    const lastKnownUsageHistory = cachedKiosIdEntry?.usageHistory ?? null;
    const lastKnownUpdatedAt =
      cachedKiosIdEntry?.lastUpdatedAt ?? storedKiosId?.capturedAt ?? null;

    let kiosIdBlock: ProviderBalanceMonitorSnapshot["kiosapiId"];

    if (!kiosapiIdDiagnosis.configured || !kiosapiIdDiagnosis.validFormat) {
      kiosIdBlock = {
        provider: "kiosapi_id",
        displayName: "Kiosapi.id",
        roleLabel: "Provider Cadangan Video & Primary Voice Engine",
        currency: "IDR",
        publicBalanceApiSupported: true,
        dashboardUrl: PROVIDER_DASHBOARD_URLS.kiosapi_id,
        connectionStatus: "not_configured",
        truthStatus: lastKnownBalanceIdr !== null ? "stale" : "unavailable",
        balanceRupiah: lastKnownBalanceIdr,
        bonusTokens: lastKnownBonusTokens,
        monthSpendRupiah: lastKnownMonthSpendIdr,
        monthlyCapRupiah: lastKnownMonthlyCapIdr,
        tier: lastKnownTier,
        usageHistory: lastKnownUsageHistory,
        usageDays: safeDays,
        lastUpdatedAt: lastKnownUpdatedAt,
        lastError: kiosapiIdDiagnosis.summary,
      };
    } else if (options.skipLiveFetch) {
      const isStale =
        lastKnownBalanceIdr !== null &&
        isOlderThan(lastKnownUpdatedAt, LIVE_BALANCE_STALE_MS, nowMs);
      kiosIdBlock = {
        provider: "kiosapi_id",
        displayName: "Kiosapi.id",
        roleLabel: "Provider Cadangan Video & Primary Voice Engine",
        currency: "IDR",
        publicBalanceApiSupported: true,
        dashboardUrl: PROVIDER_DASHBOARD_URLS.kiosapi_id,
        connectionStatus:
          lastKnownBalanceIdr !== null ? "configured_not_verified" : "configured_not_verified",
        truthStatus:
          lastKnownBalanceIdr === null ? "unavailable" : isStale ? "stale" : "live",
        balanceRupiah: lastKnownBalanceIdr,
        bonusTokens: lastKnownBonusTokens,
        monthSpendRupiah: lastKnownMonthSpendIdr,
        monthlyCapRupiah: lastKnownMonthlyCapIdr,
        tier: lastKnownTier,
        usageHistory: lastKnownUsageHistory,
        usageDays: safeDays,
        lastUpdatedAt: lastKnownUpdatedAt,
        lastError: storedKiosId?.lastError ?? null,
      };
    } else {
      const client = this.createKiosApiIdClient?.() ?? null;
      if (!client) {
        kiosIdBlock = {
          provider: "kiosapi_id",
          displayName: "Kiosapi.id",
          roleLabel: "Provider Cadangan Video & Primary Voice Engine",
          currency: "IDR",
          publicBalanceApiSupported: true,
          dashboardUrl: PROVIDER_DASHBOARD_URLS.kiosapi_id,
          connectionStatus: "not_configured",
          truthStatus: lastKnownBalanceIdr !== null ? "stale" : "unavailable",
          balanceRupiah: lastKnownBalanceIdr,
          bonusTokens: lastKnownBonusTokens,
          monthSpendRupiah: lastKnownMonthSpendIdr,
          monthlyCapRupiah: lastKnownMonthlyCapIdr,
          tier: lastKnownTier,
          usageHistory: lastKnownUsageHistory,
          usageDays: safeDays,
          lastUpdatedAt: lastKnownUpdatedAt,
          lastError: "Kiosapi.id client unavailable.",
        };
      } else {
        const timeoutMs = options.timeoutMs ?? 10_000;
        const [saldoRes, tierRes, usageRes] = await Promise.allSettled([
          client.getBalance(timeoutMs),
          client.getTier(timeoutMs),
          client.getUsageHistory(safeDays, timeoutMs),
        ]);

        if (saldoRes.status === "fulfilled") {
          const saldo = saldoRes.value;
          const tierVal = tierRes.status === "fulfilled" ? tierRes.value : null;
          const usageVal = usageRes.status === "fulfilled" ? usageRes.value : lastKnownUsageHistory;
          const partialErrors: string[] = [];
          if (tierRes.status === "rejected") {
            partialErrors.push(
              `tier: ${sanitizeSecrets(tierRes.reason instanceof Error ? tierRes.reason.message : "unavailable")}`
            );
          }
          if (usageRes.status === "rejected") {
            partialErrors.push(
              `pemakaian: ${sanitizeSecrets(usageRes.reason instanceof Error ? usageRes.reason.message : "unavailable")}`
            );
          }

          const resolvedTier = tierVal
            ? {
                name: tierVal.tier,
                discountPct: tierVal.discountPct,
                effectiveDiscountPct: tierVal.effectiveDiscountPct,
                prevMonthSpendRupiah: tierVal.prevMonthSpendRupiah,
                nextTier: tierVal.nextTier,
              }
            : lastKnownTier;

          // Fail-closed isolation: skip DB live_cache mutation in Vercel Preview
          // so Preview balance refreshes never write to the shared Production Supabase DB.
          if (shouldPersistOperationalWrites(this.envSource)) {
            await this.store
              .upsertSnapshot(ownerId, {
                provider: "kiosapi_id",
                sourceType: "live_cache",
                currency: "IDR",
                balanceUsd: null,
                balanceIdr: saldo.balanceRupiah,
                aiBalanceUsd: null,
                mainBillingCreditUsd: null,
                apiKeySpendingLimitUsd: null,
                tierName: resolvedTier?.name ?? null,
                discountPct: resolvedTier?.effectiveDiscountPct ?? null,
                monthSpendIdr: saldo.monthSpendRupiah,
                bonusTokens: saldo.bonusTokens,
                monthlyCapIdr: saldo.monthlyCapRupiah,
                notes: "",
                lastError: partialErrors.length > 0 ? partialErrors.join(" | ") : null,
                capturedAt: nowIso,
                metadata: { usageDays: safeDays },
              })
              .catch(() => null);
          }

          kiosIdBlock = {
            provider: "kiosapi_id",
            displayName: "Kiosapi.id",
            roleLabel: "Provider Cadangan Video & Primary Voice Engine",
            currency: "IDR",
            publicBalanceApiSupported: true,
            dashboardUrl: PROVIDER_DASHBOARD_URLS.kiosapi_id,
            connectionStatus: "verified",
            truthStatus: "live",
            balanceRupiah: saldo.balanceRupiah,
            bonusTokens: saldo.bonusTokens,
            monthSpendRupiah: saldo.monthSpendRupiah,
            monthlyCapRupiah: saldo.monthlyCapRupiah,
            tier: resolvedTier,
            usageHistory: usageVal,
            usageDays: safeDays,
            lastUpdatedAt: nowIso,
            lastError: partialErrors.length > 0 ? partialErrors.join(" | ") : null,
          };
        } else {
          // CRITICAL: On timeout/error/401, PRESERVE last known balance — NEVER overwrite with 0!
          const reason = saldoRes.reason;
          const httpStatus = reason instanceof ProviderError ? (reason.httpStatus ?? null) : null;
          const errorCode = reason instanceof ProviderError ? reason.code : "NETWORK_ERROR";
          const safeErr = sanitizeSecrets(
            reason instanceof Error ? reason.message : "Failed to fetch Kiosapi.id balance."
          );
          const connStatus = classifyProviderConnectionStatus({
            configured: true,
            verifiedAttempted: true,
            ok: false,
            httpStatus,
            errorCode,
          });

          kiosIdBlock = {
            provider: "kiosapi_id",
            displayName: "Kiosapi.id",
            roleLabel: "Provider Cadangan Video & Primary Voice Engine",
            currency: "IDR",
            publicBalanceApiSupported: true,
            dashboardUrl: PROVIDER_DASHBOARD_URLS.kiosapi_id,
            connectionStatus: connStatus,
            truthStatus: lastKnownBalanceIdr !== null ? "stale" : "unavailable",
            balanceRupiah: lastKnownBalanceIdr,
            bonusTokens: lastKnownBonusTokens,
            monthSpendRupiah: lastKnownMonthSpendIdr,
            monthlyCapRupiah: lastKnownMonthlyCapIdr,
            tier: lastKnownTier,
            usageHistory: lastKnownUsageHistory,
            usageDays: safeDays,
            lastUpdatedAt: lastKnownUpdatedAt,
            lastError: safeErr,
          };
        }
      }
    }

    const kiosapiBalanceUsd = kiosapiManual?.balanceUsd ?? null;
    const kiosapiTruth: BalanceTruthStatus =
      kiosapiBalanceUsd === null
        ? "unavailable"
        : isOlderThan(kiosapiManual?.capturedAt, MANUAL_SNAPSHOT_STALE_MS, nowMs)
          ? "stale"
          : "manual_snapshot";

    const sumopodAiUsd = sumopodManual?.aiBalanceUsd ?? null;
    const sumopodMainUsd = sumopodManual?.mainBillingCreditUsd ?? null;
    const sumopodLimitUsd = sumopodManual?.apiKeySpendingLimitUsd ?? null;
    const hasAnySumopodManual =
      sumopodAiUsd !== null || sumopodMainUsd !== null || sumopodLimitUsd !== null;
    const sumopodTruth: BalanceTruthStatus = !hasAnySumopodManual
      ? "unavailable"
      : isOlderThan(sumopodManual?.capturedAt, MANUAL_SNAPSHOT_STALE_MS, nowMs)
        ? "stale"
        : "manual_snapshot";

    const snapshot: ProviderBalanceMonitorSnapshot = {
      generatedAt: nowIso,
      cached: false,
      cacheTtlSeconds: Math.round(this.cacheTtlMs / 1000),
      runtimeEnvironment: kiosapiIdDiagnosis.environment,
      snapshotTableReady: tableReady,
      billedCostUsd: 0,
      billedCostIdr: 0,
      providerStateMutated: false,
      kiosapiIdDiagnosis,
      kiosapi: {
        provider: "kiosapi",
        displayName: "KiosAPI.com",
        roleLabel: "Provider Utama — Video MiniMax H3",
        currency: "USD",
        publicBalanceApiSupported: false,
        publicApiNotice: UNAVAILABLE_PUBLIC_BALANCE_MESSAGE_ID,
        dashboardUrl: PROVIDER_DASHBOARD_URLS.kiosapi,
        connectionStatus: minimaxConfigured ? "configured_not_verified" : "not_configured",
        truthStatus: kiosapiTruth,
        manualBalanceUsd: kiosapiBalanceUsd,
        lastManualUpdatedAt: kiosapiManual?.capturedAt ?? null,
        notes: kiosapiManual?.notes ?? "",
      },
      kiosapiId: kiosIdBlock,
      sumopod: {
        provider: "sumopod",
        displayName: "Sumopod",
        roleLabel: "AI Brain — DeepSeek V4.1 Flash",
        currency: "USD",
        publicBalanceApiSupported: false,
        publicApiNotice: UNAVAILABLE_PUBLIC_BALANCE_MESSAGE_ID,
        dashboardUrl: PROVIDER_DASHBOARD_URLS.sumopod,
        connectionStatus: deepseekConfigured ? "configured_not_verified" : "not_configured",
        truthStatus: sumopodTruth,
        aiBalanceUsd: sumopodAiUsd,
        mainBillingCreditUsd: sumopodMainUsd,
        apiKeySpendingLimitUsd: sumopodLimitUsd,
        lastManualUpdatedAt: sumopodManual?.capturedAt ?? null,
        notes: sumopodManual?.notes ?? "",
        usageEstimate: computeSumopodUsageEstimate({
          aiBalanceUsd: sumopodAiUsd,
          history: sumopodHistory,
        }),
      },
      forecasts: {
        kiosapiUsd: computeVideoBudgetForecast({
          provider: "kiosapi",
          balanceAmount: kiosapiBalanceUsd,
          sourceStatus: kiosapiTruth,
        }),
        kiosapiIdIdr: computeVideoBudgetForecast({
          provider: "kiosapi_id",
          balanceAmount: kiosIdBlock.balanceRupiah,
          sourceStatus: kiosIdBlock.truthStatus,
          discountPct: kiosIdBlock.tier?.effectiveDiscountPct ?? 0,
        }),
        summedAcrossProviders: false,
        separationNote:
          "Saldo dan proyeksi budget USD (KiosAPI.com / Sumopod) dan IDR (Kiosapi.id) ditampilkan terpisah dan tidak pernah dijumlahkan lintas provider.",
        disclaimer: BUDGET_FORECAST_DISCLAIMER_ID,
      },
    };

    if (!options.skipLiveFetch) {
      this.cache.set(cacheKey, {
        expiresAtMs: nowMs + this.cacheTtlMs,
        snapshot,
      });
    }

    return snapshot;
  }

  async saveManualSnapshot(
    ownerId: string,
    input: ManualBalanceSnapshotInput
  ): Promise<{ persisted: boolean; tableReady: boolean; savedAt: string }> {
    const parsed = manualBalanceSnapshotInputSchema.parse(input);
    const savedAt = this.now().toISOString();

    const row: StoredBalanceSnapshotRow =
      parsed.provider === "kiosapi"
        ? {
            provider: "kiosapi",
            sourceType: "manual_snapshot",
            currency: "USD",
            balanceUsd: roundUsd(parsed.balanceUsd),
            balanceIdr: null,
            aiBalanceUsd: null,
            mainBillingCreditUsd: null,
            apiKeySpendingLimitUsd: null,
            tierName: null,
            discountPct: null,
            monthSpendIdr: null,
            bonusTokens: null,
            monthlyCapIdr: null,
            notes: parsed.notes,
            lastError: null,
            capturedAt: savedAt,
            metadata: { manual: true },
          }
        : {
            provider: "sumopod",
            sourceType: "manual_snapshot",
            currency: "USD",
            balanceUsd: parsed.aiBalanceUsd !== null ? roundUsd(parsed.aiBalanceUsd) : null,
            balanceIdr: null,
            aiBalanceUsd:
              parsed.aiBalanceUsd !== null ? roundUsd(parsed.aiBalanceUsd) : null,
            mainBillingCreditUsd:
              parsed.mainBillingCreditUsd !== undefined &&
              parsed.mainBillingCreditUsd !== null
                ? roundUsd(parsed.mainBillingCreditUsd)
                : null,
            apiKeySpendingLimitUsd:
              parsed.apiKeySpendingLimitUsd !== undefined &&
              parsed.apiKeySpendingLimitUsd !== null
                ? roundUsd(parsed.apiKeySpendingLimitUsd)
                : null,
            tierName: null,
            discountPct: null,
            monthSpendIdr: null,
            bonusTokens: null,
            monthlyCapIdr: null,
            notes: parsed.notes,
            lastError: null,
            capturedAt: savedAt,
            metadata: { manual: true, separatedBuckets: true },
          };

    const res = await this.store.upsertSnapshot(ownerId, row);
    for (const key of this.cache.keys()) {
      if (key.startsWith(`${ownerId}:`)) this.cache.delete(key);
    }
    return { ...res, savedAt };
  }
}
