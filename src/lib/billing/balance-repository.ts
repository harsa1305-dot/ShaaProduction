import { getKiosApiIdConfig, sanitizeSecrets } from "@/lib/env";
import { createKiosApiIdAdapter } from "@/lib/providers/kiosapi-id";
import { ProviderError } from "@/lib/providers/errors";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import {
  ProviderBalanceMonitorService,
  type ProviderBalanceMonitorSnapshot,
  type ProviderBalanceSnapshotStore,
  type StoredBalanceSnapshotRow,
  type SumopodCostHistoryStats,
} from "./balance-monitor";

function isMissingTableError(err: { code?: unknown; message?: unknown } | null): boolean {
  if (!err) return false;
  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    /does not exist|could not find the table/i.test(msg)
  );
}

function asNullableNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function mapSnapshotRow(r: Record<string, unknown>): StoredBalanceSnapshotRow {
  const provider =
    r.provider === "kiosapi_id" || r.provider === "sumopod" ? r.provider : "kiosapi";
  const sourceType = r.source_type === "live_cache" ? "live_cache" : "manual_snapshot";
  return {
    provider,
    sourceType,
    currency: r.currency === "IDR" ? "IDR" : "USD",
    balanceUsd: asNullableNum(r.balance_usd),
    balanceIdr: asNullableNum(r.balance_idr),
    aiBalanceUsd: asNullableNum(r.ai_balance_usd),
    mainBillingCreditUsd: asNullableNum(r.main_billing_credit_usd),
    apiKeySpendingLimitUsd: asNullableNum(r.api_key_spending_limit_usd),
    tierName: typeof r.tier_name === "string" ? r.tier_name : null,
    discountPct: asNullableNum(r.discount_pct),
    monthSpendIdr: asNullableNum(r.month_spend_idr),
    bonusTokens: asNullableNum(r.bonus_tokens),
    monthlyCapIdr: asNullableNum(r.monthly_cap_idr),
    notes: typeof r.notes === "string" ? r.notes : "",
    lastError: typeof r.last_error === "string" ? r.last_error : null,
    capturedAt:
      typeof r.captured_at === "string" ? r.captured_at : new Date().toISOString(),
    metadata:
      r.metadata && typeof r.metadata === "object"
        ? (r.metadata as Record<string, unknown>)
        : {},
  };
}

/**
 * Server-only Supabase store for `public.provider_balance_snapshots` & Sumopod `cost_records`.
 * Degrades cleanly pre-migration (`000008` not applied) without crashing Settings or Usage.
 */
export class SupabaseBalanceSnapshotStore implements ProviderBalanceSnapshotStore {
  async loadLatestSnapshots(ownerId: string): Promise<{
    tableReady: boolean;
    snapshots: StoredBalanceSnapshotRow[];
  }> {
    const supabase = await createSupabaseServerClient();
    if (!supabase) return { tableReady: false, snapshots: [] };

    const { data, error } = await supabase
      .from("provider_balance_snapshots")
      .select("*")
      .eq("user_id", ownerId)
      .order("captured_at", { ascending: false })
      .limit(12);

    if (error) {
      if (isMissingTableError(error)) {
        return { tableReady: false, snapshots: [] };
      }
      return { tableReady: false, snapshots: [] };
    }

    return {
      tableReady: true,
      snapshots: Array.isArray(data)
        ? data.map((r) => mapSnapshotRow(r as Record<string, unknown>))
        : [],
    };
  }

  async upsertSnapshot(
    ownerId: string,
    row: StoredBalanceSnapshotRow
  ): Promise<{ persisted: boolean; tableReady: boolean }> {
    const admin = createSupabaseAdminClient();
    if (!admin) {
      return { persisted: false, tableReady: false };
    }

    const { error } = await admin.from("provider_balance_snapshots").upsert(
      {
        user_id: ownerId,
        provider: row.provider,
        source_type: row.sourceType,
        currency: row.currency,
        balance_usd: row.balanceUsd,
        balance_idr: row.balanceIdr,
        ai_balance_usd: row.aiBalanceUsd,
        main_billing_credit_usd: row.mainBillingCreditUsd,
        api_key_spending_limit_usd: row.apiKeySpendingLimitUsd,
        tier_name: row.tierName,
        discount_pct: row.discountPct,
        month_spend_idr: row.monthSpendIdr,
        bonus_tokens: row.bonusTokens,
        monthly_cap_idr: row.monthlyCapIdr,
        notes: row.notes,
        last_error: row.lastError,
        captured_at: row.capturedAt,
        metadata: row.metadata,
      },
      { onConflict: "user_id,provider,source_type" }
    );

    if (error) {
      if (isMissingTableError(error)) {
        return { persisted: false, tableReady: false };
      }
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to save balance snapshot: ${sanitizeSecrets(error.message)}`,
      });
    }

    return { persisted: true, tableReady: true };
  }

  async loadSumopodCostHistory(ownerId: string): Promise<SumopodCostHistoryStats> {
    const empty: SumopodCostHistoryStats = {
      actualCallCount: 0,
      totalHistoricalSpendUsd: 0,
      totalHistoricalTokens: 0,
      averageCostPerCallUsd: null,
    };

    const supabase = await createSupabaseServerClient();
    if (!supabase) return empty;

    const { data, error } = await supabase
      .from("cost_records")
      .select("total_cost_usd, units")
      .eq("user_id", ownerId)
      .eq("provider", "sumopod")
      .eq("category", "llm_brain")
      .eq("record_type", "actual")
      .eq("currency", "USD")
      .limit(500);

    if (error || !Array.isArray(data) || data.length === 0) return empty;

    let totalSpend = 0;
    let totalTokens = 0;
    let validCalls = 0;
    for (const r of data) {
      const cost = Number(r.total_cost_usd ?? 0);
      const units = Number(r.units ?? 0);
      if (Number.isFinite(cost) && cost >= 0) {
        totalSpend += cost;
        validCalls += 1;
      }
      if (Number.isFinite(units) && units > 0) {
        totalTokens += Math.round(units);
      }
    }

    return {
      actualCallCount: validCalls,
      totalHistoricalSpendUsd: totalSpend,
      totalHistoricalTokens: totalTokens,
      averageCostPerCallUsd: validCalls > 0 && totalSpend > 0 ? totalSpend / validCalls : null,
    };
  }
}

export function createServerBalanceMonitorService(): ProviderBalanceMonitorService {
  return new ProviderBalanceMonitorService({
    store: new SupabaseBalanceSnapshotStore(),
    createKiosApiIdClient: () => {
      if (!getKiosApiIdConfig()) return null;
      return createKiosApiIdAdapter();
    },
  });
}

/**
 * Loads the initial balance monitor snapshot safely for `/settings` and `/usage` SSR.
 * Defaults to `skipLiveFetch: true` so SSR never blocks on external API timeouts or triggers
 * surprise network requests; owner clicks `Refresh Now` (GET `/api/billing/balances?refresh=1`)
 * for live read-only Kiosapi.id balance, tier, and usage history (Rp 0).
 */
export async function loadProviderBalanceMonitorSnapshot(
  ownerId: string,
  options: { skipLiveFetch?: boolean; forceRefresh?: boolean; days?: number } = {}
): Promise<ProviderBalanceMonitorSnapshot> {
  const svc = createServerBalanceMonitorService();
  return svc.getSnapshot(ownerId, {
    skipLiveFetch: options.skipLiveFetch ?? true,
    forceRefresh: options.forceRefresh ?? false,
    days: options.days ?? 7,
  });
}
