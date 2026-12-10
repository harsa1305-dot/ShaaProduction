import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const mockGetServerClient = vi.fn<() => Promise<SupabaseClient | null>>();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => mockGetServerClient(),
  createSupabaseAdminClient: () => null,
}));

import {
  computeSumopodUsageEstimate,
  type ProviderBalanceMonitorSnapshot,
} from "@/lib/billing/balance-monitor";
import { SupabaseBalanceSnapshotStore } from "@/lib/billing/balance-repository";
import {
  aggregateCostRecordRowsToBuckets,
  fetchPaginatedCostRecords,
  loadOwnerCostLedgerSummary,
  summarizeUsdActualCostsByCategory,
  type OwnerCostRecordRow,
} from "@/lib/supabase/studio-service";
import { loadVideoProviderDashboardSnapshot } from "@/lib/video/video-repository";
import {
  buildDefaultMediaProviderState,
  type VideoProviderDashboardSnapshot,
} from "@/lib/video/types";
import { VideoProviderRouterCard } from "@/components/VideoProviderRouterCard";
import { ProviderBalanceMonitorCard } from "@/components/ProviderBalanceMonitorCard";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_USER_ID = "99999999-9999-4999-8999-999999999999";

interface FullCostRow extends OwnerCostRecordRow {
  id: string;
  user_id: string;
  created_at: string;
}

interface MockVideoJobRow {
  id: string;
  user_id: string;
  idempotency_key: string;
  provider: "kiosapi" | "kiosapi_id";
  model_id: string;
  status: "completed";
  currency: "USD" | "IDR";
  estimated_cost: number;
  actual_cost: number;
  billing_recorded: boolean;
  attempt_count: number;
  created_at: string;
  updated_at: string;
}

interface RecordedQuery {
  table: string;
  filters: Array<{ op: "eq" | "in"; col: string; val: unknown }>;
  orders: Array<{ col: string; ascending: boolean }>;
  range: [number, number] | null;
  limit: number | null;
  head: boolean;
  count: string | undefined;
}

/**
 * Builds 2,650 deterministic owner `cost_records` (+ 200 other-owner records)
 * with Sumopod DeepSeek calls placed strictly AFTER 2,400 non-Sumopod records,
 * plus intentional identical timestamps to exercise the `id` ordering tie-breaker.
 */
function buildLargeCostLedgerFixture(): {
  allRows: FullCostRow[];
  ownerCount: number;
  expected: {
    usdVideoActual: number;
    usdVoiceActual: number;
    usdMusicActual: number;
    usdSfxActual: number;
    usdProcessingActual: number;
    usdTotalActual: number;
    usdTotalEstimated: number;
    idrVideoActual: number;
    idrVoiceActual: number;
    idrTotalActual: number;
    idrTotalEstimated: number;
    sumopodActualCalls: number;
    sumopodActualSpendUsd: number;
    sumopodActualTokens: number;
    sumopodAvgCostUsd: number;
  };
} {
  const rows: FullCostRow[] = [];
  const baseMs = Date.parse("2026-11-01T00:00:00.000Z");
  let seq = 0;

  const pushRow = (
    userId: string,
    spec: Omit<FullCostRow, "id" | "user_id" | "created_at">,
    sameTimestampBucket = false
  ) => {
    seq += 1;
    const padded = String(seq).padStart(6, "0");
    const tsMs = sameTimestampBucket ? baseMs + Math.floor(seq / 10) * 1000 : baseMs + seq * 1000;
    rows.push({
      id: `00000000-0000-4000-8000-000000${padded}`,
      user_id: userId,
      created_at: new Date(tsMs).toISOString(),
      ...spec,
    });
  };

  // 1) 700 KiosAPI.com USD video actual ($0.576 each = $403.200000)
  for (let i = 0; i < 700; i++) {
    pushRow(
      OWNER_ID,
      {
        provider: "kiosapi",
        category: "video_generation",
        record_type: "actual",
        currency: "USD",
        total_cost_usd: 0.576,
        total_cost_idr: 0,
        units: 6,
      },
      true
    );
  }

  // 2) 400 KiosAPI.com USD video estimate ($0.936 each = $374.400000) — must NOT enter actual totals
  for (let i = 0; i < 400; i++) {
    pushRow(OWNER_ID, {
      provider: "kiosapi",
      category: "video_generation",
      record_type: "estimate",
      currency: "USD",
      total_cost_usd: 0.936,
      total_cost_idr: 0,
      units: 6,
    });
  }

  // 3) 50 KiosAPI.com USD video refunds ($0.576 each = -$28.800000)
  for (let i = 0; i < 50; i++) {
    pushRow(OWNER_ID, {
      provider: "kiosapi",
      category: "video_generation",
      record_type: "refund",
      currency: "USD",
      total_cost_usd: 0.576,
      total_cost_idr: 0,
      units: 6,
    });
  }

  // 4) 600 Kiosapi.id IDR video actual (Rp 15,000.50 each = Rp 9,000,300.00)
  for (let i = 0; i < 600; i++) {
    pushRow(OWNER_ID, {
      provider: "kiosapi_id",
      category: "video_generation",
      record_type: "actual",
      currency: "IDR",
      total_cost_usd: 0,
      total_cost_idr: 15000.5,
      units: 6,
    });
  }

  // 5) 30 Kiosapi.id IDR video refund (Rp 15,000.50 each = -Rp 450,015.00)
  for (let i = 0; i < 30; i++) {
    pushRow(OWNER_ID, {
      provider: "kiosapi_id",
      category: "video_generation",
      record_type: "refund",
      currency: "IDR",
      total_cost_usd: 0,
      total_cost_idr: 15000.5,
      units: 6,
    });
  }

  // 6) 400 Kiosapi.id IDR voice actual (Rp 425.25 each = Rp 170,100.00)
  for (let i = 0; i < 400; i++) {
    pushRow(OWNER_ID, {
      provider: "kiosapi_id",
      category: "voice_generation",
      record_type: "actual",
      currency: "IDR",
      total_cost_usd: 0,
      total_cost_idr: 425.25,
      units: 170,
    });
  }

  // 7) 180 Kiosapi.id IDR voice estimate (Rp 1,000.00 each = Rp 180,000.00)
  for (let i = 0; i < 180; i++) {
    pushRow(OWNER_ID, {
      provider: "kiosapi_id",
      category: "voice_generation",
      record_type: "estimate",
      currency: "IDR",
      total_cost_usd: 0,
      total_cost_idr: 1000,
      units: 400,
    });
  }

  // 8) 40 mixed USD categories (10 voice actual $0.10, 10 music actual $0.25, 10 sfx actual $0.05, 5 processing actual $0.20, 5 music refund $0.05)
  for (let i = 0; i < 10; i++) {
    pushRow(OWNER_ID, {
      provider: "kiosapi",
      category: "voice_generation",
      record_type: "actual",
      currency: "USD",
      total_cost_usd: 0.1,
      total_cost_idr: 0,
      units: 1,
    });
    pushRow(OWNER_ID, {
      provider: "kiosapi",
      category: "music",
      record_type: "actual",
      currency: "USD",
      total_cost_usd: 0.25,
      total_cost_idr: 0,
      units: 1,
    });
    pushRow(OWNER_ID, {
      provider: "kiosapi",
      category: "sfx",
      record_type: "actual",
      currency: "USD",
      total_cost_usd: 0.05,
      total_cost_idr: 0,
      units: 1,
    });
  }
  for (let i = 0; i < 5; i++) {
    pushRow(OWNER_ID, {
      provider: "cloud_ffmpeg",
      category: "processing",
      record_type: "actual",
      currency: "USD",
      total_cost_usd: 0.2,
      total_cost_idr: 0,
      units: 1,
    });
    pushRow(OWNER_ID, {
      provider: "kiosapi",
      category: "music",
      record_type: "refund",
      currency: "USD",
      total_cost_usd: 0.05,
      total_cost_idr: 0,
      units: 1,
    });
  }

  // Subtotal before Sumopod = 700+400+50+600+30+400+180+40 = 2,400 rows (ALL past the old 2,000 limit!)

  // 9) 200 Sumopod DeepSeek USD llm_brain actual ($0.002500 each = $0.500000, 1,250 tokens each = 250,000 tokens)
  for (let i = 0; i < 200; i++) {
    pushRow(OWNER_ID, {
      provider: "sumopod",
      category: "llm_brain",
      record_type: "actual",
      currency: "USD",
      total_cost_usd: 0.0025,
      total_cost_idr: 0,
      units: 1250,
    });
  }

  // 10) 40 Sumopod USD estimate ($0.005 each = $0.200000) + 10 Sumopod USD refund ($0.0025 each = -$0.025000)
  for (let i = 0; i < 40; i++) {
    pushRow(OWNER_ID, {
      provider: "sumopod",
      category: "llm_brain",
      record_type: "estimate",
      currency: "USD",
      total_cost_usd: 0.005,
      total_cost_idr: 0,
      units: 2000,
    });
  }
  for (let i = 0; i < 10; i++) {
    pushRow(OWNER_ID, {
      provider: "sumopod",
      category: "llm_brain",
      record_type: "refund",
      currency: "USD",
      total_cost_usd: 0.0025,
      total_cost_idr: 0,
      units: 1250,
    });
  }

  const ownerCount = rows.length; // 2,650 rows

  // 11) 200 OTHER_USER_ID rows that must NEVER leak into owner totals
  for (let i = 0; i < 200; i++) {
    pushRow(OTHER_USER_ID, {
      provider: "sumopod",
      category: "llm_brain",
      record_type: "actual",
      currency: "USD",
      total_cost_usd: 99.99,
      total_cost_idr: 0,
      units: 999999,
    });
  }

  const usdVideoActual = 374.4; // (700 - 50) * 0.576
  const usdVoiceActual = 1.0; // 10 * 0.10
  const usdMusicActual = 2.25; // 10 * 0.25 - 5 * 0.05
  const usdSfxActual = 0.5; // 10 * 0.05
  // processing bucket includes processing + llm_brain: (5 * 0.20) + (200 * 0.0025) - (10 * 0.0025) = 1.475
  const usdProcessingActual = 1.475;
  const usdTotalActual = 379.625; // 374.4 + 1 + 2.25 + 0.5 + 1.475
  const usdTotalEstimated = 374.6; // 400 * 0.936 + 40 * 0.005

  const idrVideoActual = 8_550_285; // (600 - 30) * 15000.5
  const idrVoiceActual = 170_100; // 400 * 425.25
  const idrTotalActual = 8_720_385; // 8550285 + 170100
  const idrTotalEstimated = 180_000; // 180 * 1000

  return {
    allRows: rows,
    ownerCount,
    expected: {
      usdVideoActual,
      usdVoiceActual,
      usdMusicActual,
      usdSfxActual,
      usdProcessingActual,
      usdTotalActual,
      usdTotalEstimated,
      idrVideoActual,
      idrVoiceActual,
      idrTotalActual,
      idrTotalEstimated,
      sumopodActualCalls: 200,
      sumopodActualSpendUsd: 0.5,
      sumopodActualTokens: 250_000,
      sumopodAvgCostUsd: 0.0025,
    },
  };
}

function buildMockVideoJobs(usdCount: number, idrCount: number): MockVideoJobRow[] {
  const jobs: MockVideoJobRow[] = [];
  const base = Date.parse("2026-12-01T00:00:00.000Z");
  let idx = 0;
  for (let i = 0; i < usdCount; i++) {
    idx += 1;
    const ts = new Date(base + idx * 1000).toISOString();
    jobs.push({
      id: `job-usd-${String(idx).padStart(4, "0")}`,
      user_id: OWNER_ID,
      idempotency_key: `idem-usd-${idx}`,
      provider: "kiosapi",
      model_id: "MiniMax-H3",
      status: "completed",
      currency: "USD",
      estimated_cost: 0.576,
      actual_cost: 0.576,
      billing_recorded: true,
      attempt_count: 1,
      created_at: ts,
      updated_at: ts,
    });
  }
  for (let i = 0; i < idrCount; i++) {
    idx += 1;
    const ts = new Date(base + idx * 1000).toISOString();
    jobs.push({
      id: `job-idr-${String(idx).padStart(4, "0")}`,
      user_id: OWNER_ID,
      idempotency_key: `idem-idr-${idx}`,
      provider: "kiosapi_id",
      model_id: "minimax/h3",
      status: "completed",
      currency: "IDR",
      estimated_cost: 15000,
      actual_cost: 15000,
      billing_recorded: true,
      attempt_count: 1,
      created_at: ts,
      updated_at: ts,
    });
  }
  // Other-owner job that must be excluded
  jobs.push({
    id: "job-other-owner",
    user_id: OTHER_USER_ID,
    idempotency_key: "idem-other",
    provider: "kiosapi",
    model_id: "MiniMax-H3",
    status: "completed",
    currency: "USD",
    estimated_cost: 5,
    actual_cost: 5,
    billing_recorded: true,
    attempt_count: 1,
    created_at: new Date(base + 999_999).toISOString(),
    updated_at: new Date(base + 999_999).toISOString(),
  });
  return jobs;
}

function createMockSupabase(opts: {
  costRows: FullCostRow[];
  videoJobs?: MockVideoJobRow[];
  serverMaxRows?: number;
  duplicateOverlapOnPage?: number;
  failCostPageNumber?: number;
  failJobCountQueries?: boolean;
  enableRpc?: boolean;
  rpcOwnerId?: string;
}) {
  const recorded: RecordedQuery[] = [];
  let costPageCounter = 0;
  let rpcCalls = 0;
  const serverMaxRows = opts.serverMaxRows ?? 1000;

  const client = {
    rpc: async (fnName: string) => {
      rpcCalls += 1;
      if (fnName !== "get_owner_cost_ledger_summary" || !opts.enableRpc) {
        return {
          data: null,
          error: {
            code: "PGRST202",
            message: `Could not find the function public.${fnName} in the schema cache`,
          },
        };
      }
      const ownerId = opts.rpcOwnerId ?? OWNER_ID;
      const owned = opts.costRows.filter((r) => r.user_id === ownerId);
      const buckets = aggregateCostRecordRowsToBuckets(owned);
      return {
        data: buckets.map((b) => ({
          provider: b.provider,
          category: b.category,
          record_type: b.recordType,
          currency: b.currency,
          row_count: b.rowCount,
          valid_usd_row_count: b.validUsdRowCount,
          total_cost_usd: b.totalCostUsd,
          total_cost_idr: b.totalCostIdr,
          total_units: b.totalUnits,
          total_rounded_positive_units: b.totalRoundedPositiveUnits,
        })),
        error: null,
      };
    },
    from: (table: string) => {
      const q: RecordedQuery = {
        table,
        filters: [],
        orders: [],
        range: null,
        limit: null,
        head: false,
        count: undefined,
      };

      const execute = async () => {
        recorded.push({
          ...q,
          filters: [...q.filters],
          orders: [...q.orders],
        });

        if (table === "media_provider_state") {
          return { data: null, error: null };
        }

        if (table === "cost_records") {
          costPageCounter += 1;
          if (opts.failCostPageNumber && costPageCounter === opts.failCostPageNumber) {
            return {
              data: null,
              error: { code: "57014", message: "statement timeout on page fetch" },
              count: null,
            };
          }

          let list = [...opts.costRows] as unknown as Array<Record<string, unknown>>;
          for (const f of q.filters) {
            if (f.op === "eq") {
              list = list.filter((r) => r[f.col] === f.val);
            } else if (f.op === "in" && Array.isArray(f.val)) {
              const allowed = new Set(f.val);
              list = list.filter((r) => allowed.has(r[f.col]));
            }
          }

          const totalMatched = list.length;

          if (q.orders.length > 0) {
            list.sort((a, b) => {
              for (const o of q.orders) {
                const av = String(a[o.col] ?? "");
                const bv = String(b[o.col] ?? "");
                if (av < bv) return o.ascending ? -1 : 1;
                if (av > bv) return o.ascending ? 1 : -1;
              }
              return 0;
            });
          }

          let slice: Array<Record<string, unknown>>;
          if (q.range) {
            const [from, to] = q.range;
            const cappedEnd = Math.min(to + 1, from + serverMaxRows);
            slice = list.slice(from, cappedEnd);
            if (
              opts.duplicateOverlapOnPage &&
              costPageCounter === opts.duplicateOverlapOnPage &&
              from > 0
            ) {
              // Simulate a duplicate boundary record returned alongside the new page
              slice = [list[from - 1], ...slice.slice(0, Math.max(0, slice.length - 1))];
            }
          } else if (q.limit !== null) {
            slice = list.slice(0, Math.min(q.limit, serverMaxRows));
          } else {
            slice = list.slice(0, serverMaxRows);
          }

          return {
            data: q.head ? null : slice,
            error: null,
            count: q.count === "exact" ? totalMatched : null,
          };
        }

        if (table === "video_provider_jobs") {
          if (q.head && opts.failJobCountQueries) {
            return {
              data: null,
              error: { code: "50000", message: "count query failed" },
              count: null,
            };
          }
          let list = [...(opts.videoJobs ?? [])] as unknown as Array<
            Record<string, unknown>
          >;
          for (const f of q.filters) {
            if (f.op === "eq") {
              list = list.filter((r) => r[f.col] === f.val);
            }
          }
          const totalMatched = list.length;
          if (q.orders.length > 0) {
            list.sort((a, b) => {
              for (const o of q.orders) {
                const av = String(a[o.col] ?? "");
                const bv = String(b[o.col] ?? "");
                if (av < bv) return o.ascending ? -1 : 1;
                if (av > bv) return o.ascending ? 1 : -1;
              }
              return 0;
            });
          }
          const slice =
            q.limit !== null
              ? list.slice(0, Math.min(q.limit, serverMaxRows))
              : list.slice(0, serverMaxRows);
          return {
            data: q.head ? null : slice,
            error: null,
            count: q.count === "exact" ? totalMatched : null,
          };
        }

        return { data: [], error: null, count: 0 };
      };

      const builder: Record<string, unknown> = {
        select: (_cols: string, selectOpts?: { head?: boolean; count?: string }) => {
          q.head = Boolean(selectOpts?.head);
          q.count = selectOpts?.count;
          return builder;
        },
        eq: (col: string, val: unknown) => {
          q.filters.push({ op: "eq", col, val });
          return builder;
        },
        in: (col: string, val: unknown[]) => {
          q.filters.push({ op: "in", col, val });
          return builder;
        },
        order: (col: string, orderOpts?: { ascending?: boolean }) => {
          q.orders.push({ col, ascending: orderOpts?.ascending !== false });
          return builder;
        },
        range: (from: number, to: number) => {
          q.range = [from, to];
          return execute();
        },
        limit: (n: number) => {
          q.limit = n;
          return execute();
        },
        maybeSingle: () => execute(),
        then: (
          resolve: (value: unknown) => unknown,
          reject?: (reason: unknown) => unknown
        ) => execute().then(resolve, reject),
      };

      return builder;
    },
  };

  return {
    client: client as unknown as SupabaseClient,
    recorded,
    getRpcCalls: () => rpcCalls,
  };
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\r\n]*/g, "");
}

describe("Phase 4 Cost Ledger Exact Lifetime Accuracy (> 2,000 records)", () => {
  beforeEach(() => {
    mockGetServerClient.mockReset();
  });

  it("paginates all 2,650 mixed owner records past PostgREST 500/1000 max_rows with exact USD/IDR/refund totals and deterministic ordering", async () => {
    const { allRows, ownerCount, expected } = buildLargeCostLedgerFixture();
    // Simulate a strict PostgREST max_rows = 600 even when caller requests pageSize = 1000
    const { client, recorded } = createMockSupabase({
      costRows: allRows,
      serverMaxRows: 600,
    });
    mockGetServerClient.mockResolvedValue(client);

    const summary = await loadOwnerCostLedgerSummary(OWNER_ID);
    expect(summary.source).toBe("paginated_scan");
    expect(summary.isComplete).toBe(true);
    expect(summary.isTruncated).toBe(false);
    expect(summary.loadedRowCount).toBe(ownerCount);
    expect(summary.totalRowCount).toBe(ownerCount);
    expect(summary.pagesFetched).toBe(5); // ceil(2650 / 600)
    expect(summary.deduplicatedCount).toBe(0);

    // Verify deterministic tie-breaker ordering & owner isolation on every cost_records page
    const costQueries = recorded.filter((q) => q.table === "cost_records");
    expect(costQueries.length).toBe(5);
    for (const q of costQueries) {
      expect(q.filters).toContainEqual({ op: "eq", col: "user_id", val: OWNER_ID });
      expect(q.orders).toEqual([
        { col: "created_at", ascending: true },
        { col: "id", ascending: true },
      ]);
    }
    expect(costQueries[0].count).toBe("exact");
    expect(costQueries[1].count).toBeUndefined();

    // Verify exact USD category totals (actual - refund, estimate excluded, zero float drift)
    const usdByCategory = summarizeUsdActualCostsByCategory(summary);
    expect(usdByCategory.video).toBe(expected.usdVideoActual);
    expect(usdByCategory.voice).toBe(expected.usdVoiceActual);
    expect(usdByCategory.music).toBe(expected.usdMusicActual);
    expect(usdByCategory.sfx).toBe(expected.usdSfxActual);
    expect(usdByCategory.processing).toBe(expected.usdProcessingActual);
    expect(usdByCategory.total).toBe(expected.usdTotalActual);
    expect(usdByCategory.isComplete).toBe(true);
    expect(usdByCategory.isTruncated).toBe(false);
  });

  it("prevents double counting when overlapping boundary IDs appear across pages", async () => {
    const { allRows } = buildLargeCostLedgerFixture();
    // Slice to 25 owner rows and inject a duplicate row on page 2
    const subset = allRows.filter((r) => r.user_id === OWNER_ID).slice(0, 25);
    const { client } = createMockSupabase({
      costRows: subset,
      serverMaxRows: 10,
      duplicateOverlapOnPage: 2,
    });

    const pageRes = await fetchPaginatedCostRecords(client, OWNER_ID, {
      pageSize: 10,
      maxPages: 10,
    });

    expect(pageRes.deduplicatedCount).toBe(1);
    const ids = pageRes.rows.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("filters Sumopod DeepSeek directly in PostgreSQL BEFORE pagination even after 2,400 non-Sumopod records", async () => {
    const { allRows, expected } = buildLargeCostLedgerFixture();
    const { client, recorded } = createMockSupabase({
      costRows: allRows,
      serverMaxRows: 1000,
    });
    mockGetServerClient.mockResolvedValue(client);

    const store = new SupabaseBalanceSnapshotStore();
    const history = await store.loadSumopodCostHistory(OWNER_ID);

    expect(history.isComplete).toBe(true);
    expect(history.isTruncated).toBe(false);
    expect(history.loadedRowCount).toBe(expected.sumopodActualCalls);
    expect(history.totalRowCount).toBe(expected.sumopodActualCalls);
    expect(history.actualCallCount).toBe(expected.sumopodActualCalls);
    expect(history.totalHistoricalSpendUsd).toBe(expected.sumopodActualSpendUsd);
    expect(history.totalHistoricalTokens).toBe(expected.sumopodActualTokens);
    expect(history.averageCostPerCallUsd).toBe(expected.sumopodAvgCostUsd);

    // Must execute ONLY 1 filtered DB query (200 rows <= 1000 page size), NOT pull 2,650 rows!
    const costQueries = recorded.filter((q) => q.table === "cost_records");
    expect(costQueries.length).toBe(1);
    expect(costQueries[0].filters).toEqual([
      { op: "eq", col: "user_id", val: OWNER_ID },
      { op: "eq", col: "provider", val: "sumopod" },
      { op: "eq", col: "category", val: "llm_brain" },
      { op: "eq", col: "currency", val: "USD" },
      { op: "eq", col: "record_type", val: "actual" },
    ]);

    const est = computeSumopodUsageEstimate({ aiBalanceUsd: 1.0, history });
    expect(est.sufficientHistory).toBe(true);
    expect(est.isIncompleteHistory).toBe(false);
    expect(est.estimatedRemainingCallsFromAiBalance).toBe(400);
  });

  it("disables Sumopod remaining-calls prediction and returns 'Insufficient usage history' when history is truncated", async () => {
    const { allRows } = buildLargeCostLedgerFixture();
    const { client } = createMockSupabase({
      costRows: allRows,
      serverMaxRows: 50,
    });
    mockGetServerClient.mockResolvedValue(client);

    const store = new SupabaseBalanceSnapshotStore();
    // Cap maxPages = 2 (100 of 200 Sumopod rows loaded) -> MUST report incomplete/truncated!
    const partialHistory = await store.loadSumopodCostHistory(OWNER_ID, {
      pageSize: 50,
      maxPages: 2,
    });

    expect(partialHistory.isTruncated).toBe(true);
    expect(partialHistory.isComplete).toBe(false);
    expect(partialHistory.loadedRowCount).toBe(100);
    expect(partialHistory.totalRowCount).toBe(200);
    expect(partialHistory.averageCostPerCallUsd).toBeNull();

    const est = computeSumopodUsageEstimate({
      aiBalanceUsd: 10.0,
      history: partialHistory,
    });
    expect(est.sufficientHistory).toBe(false);
    expect(est.isIncompleteHistory).toBe(true);
    expect(est.statusText).toBe("Insufficient usage history");
    expect(est.averageCostPerCallUsd).toBeNull();
    expect(est.estimatedRemainingCallsFromAiBalance).toBeNull();
    expect(est.note).toContain("Parsial");
    expect(est.note).toContain("100");
    expect(est.note).toContain("200");
  });

  it("marks paginated scan honestly as truncated on mid-pagination DB timeout", async () => {
    const { allRows, ownerCount } = buildLargeCostLedgerFixture();
    const { client } = createMockSupabase({
      costRows: allRows,
      serverMaxRows: 1000,
      failCostPageNumber: 2,
    });

    const pageRes = await fetchPaginatedCostRecords(client, OWNER_ID, {
      pageSize: 1000,
    });
    expect(pageRes.isTruncated).toBe(true);
    expect(pageRes.isComplete).toBe(false);
    expect(pageRes.loadedRowCount).toBe(1000);
    expect(pageRes.totalRowCount).toBe(ownerCount);
    expect(pageRes.queryError).toContain("statement timeout");
  });

  it("uses database-side RPC get_owner_cost_ledger_summary when available (1 query, identical exact lifetime totals)", async () => {
    const { allRows, ownerCount, expected } = buildLargeCostLedgerFixture();
    const { client, recorded, getRpcCalls } = createMockSupabase({
      costRows: allRows,
      enableRpc: true,
    });
    mockGetServerClient.mockResolvedValue(client);

    const summary = await loadOwnerCostLedgerSummary(OWNER_ID);
    expect(summary.source).toBe("rpc_aggregate");
    expect(summary.isComplete).toBe(true);
    expect(summary.isTruncated).toBe(false);
    expect(summary.loadedRowCount).toBe(ownerCount);
    expect(summary.totalRowCount).toBe(ownerCount);
    expect(getRpcCalls()).toBe(1);
    expect(recorded.filter((q) => q.table === "cost_records").length).toBe(0);

    const usd = summarizeUsdActualCostsByCategory(summary);
    expect(usd.total).toBe(expected.usdTotalActual);

    const store = new SupabaseBalanceSnapshotStore();
    const sumopod = await store.loadSumopodCostHistory(OWNER_ID);
    expect(sumopod.actualCallCount).toBe(expected.sumopodActualCalls);
    expect(sumopod.totalHistoricalSpendUsd).toBe(expected.sumopodActualSpendUsd);
    expect(sumopod.totalHistoricalTokens).toBe(expected.sumopodActualTokens);
    expect(sumopod.isComplete).toBe(true);
    expect(sumopod.isTruncated).toBe(false);
  });

  it("computes exact lifetime jobCount (> 25) via COUNT(*) separately from recentJobs limit 25, and exact USD/IDR totals", async () => {
    const { allRows, expected } = buildLargeCostLedgerFixture();
    const jobs = buildMockVideoJobs(64, 41); // 105 owner jobs (+ 1 other-owner job)
    const { client } = createMockSupabase({
      costRows: allRows,
      videoJobs: jobs,
      serverMaxRows: 1000,
    });
    mockGetServerClient.mockResolvedValue(client);

    const snap = await loadVideoProviderDashboardSnapshot(OWNER_ID);
    expect(snap.recentJobs.length).toBe(25);
    expect(snap.costs.usd.jobCount).toBe(64);
    expect(snap.costs.idr.jobCount).toBe(41);
    expect(snap.costs.meta?.jobCountIsExact).toBe(true);
    expect(snap.costs.meta?.isComplete).toBe(true);
    expect(snap.costs.meta?.isTruncated).toBe(false);

    expect(snap.costs.usd.totalActualUsd).toBe(expected.usdTotalActual);
    expect(snap.costs.usd.videoActualUsd).toBe(expected.usdVideoActual);
    expect(snap.costs.usd.totalEstimatedUsd).toBe(expected.usdTotalEstimated);
    expect(snap.costs.idr.totalActualIdr).toBe(expected.idrTotalActual);
    expect(snap.costs.idr.videoActualIdr).toBe(expected.idrVideoActual);
    expect(snap.costs.idr.voiceActualIdr).toBe(expected.idrVoiceActual);
    expect(snap.costs.idr.totalEstimatedIdr).toBe(expected.idrTotalEstimated);
  });

  it("marks jobCountIsExact=false honestly when COUNT(*) query fails", async () => {
    const { allRows } = buildLargeCostLedgerFixture();
    const jobs = buildMockVideoJobs(40, 20);
    const { client } = createMockSupabase({
      costRows: allRows.slice(0, 10),
      videoJobs: jobs,
      failJobCountQueries: true,
    });
    mockGetServerClient.mockResolvedValue(client);

    const snap = await loadVideoProviderDashboardSnapshot(OWNER_ID);
    expect(snap.recentJobs.length).toBe(25);
    expect(snap.costs.meta?.jobCountIsExact).toBe(false);
    expect(snap.costs.usd.jobCount + snap.costs.idr.jobCount).toBe(25);
  });

  it("never presents partial totals as Lifetime in VideoProviderRouterCard or ProviderBalanceMonitorCard", () => {
    const partialVideoSnap: VideoProviderDashboardSnapshot = {
      paidVideoGenerationEnabled: false,
      providerStateTableReady: true,
      videoJobsTableReady: true,
      state: buildDefaultMediaProviderState(OWNER_ID),
      recentJobs: [],
      costs: {
        usd: {
          totalActualUsd: 12.3456,
          totalEstimatedUsd: 20,
          videoActualUsd: 10,
          jobCount: 15,
          recentJobCount: 15,
        },
        idr: {
          totalActualIdr: 50000,
          totalEstimatedIdr: 100000,
          videoActualIdr: 30000,
          voiceActualIdr: 20000,
          jobCount: 10,
          recentJobCount: 10,
        },
        meta: {
          loadedRowCount: 1000,
          totalRowCount: 2650,
          isTruncated: true,
          isComplete: false,
          source: "paginated_scan",
          jobCountIsExact: false,
        },
      },
    };

    const partialHtml = renderToStaticMarkup(
      React.createElement(VideoProviderRouterCard, {
        lang: "id",
        initialSnapshot: partialVideoSnap,
      })
    );
    expect(partialHtml).toContain("Parsial");
    expect(partialHtml).toContain("1.000 dari 2.650 baris");
    expect(partialHtml).toContain("bukan Total Lifetime");
    expect(partialHtml).toContain("maks 25");

    const exactVideoSnap: VideoProviderDashboardSnapshot = {
      ...partialVideoSnap,
      costs: {
        ...partialVideoSnap.costs,
        usd: { ...partialVideoSnap.costs.usd, jobCount: 64 },
        idr: { ...partialVideoSnap.costs.idr, jobCount: 41 },
        meta: {
          loadedRowCount: 2650,
          totalRowCount: 2650,
          isTruncated: false,
          isComplete: true,
          source: "rpc_aggregate",
          jobCountIsExact: true,
        },
      },
    };
    const exactHtml = renderToStaticMarkup(
      React.createElement(VideoProviderRouterCard, {
        lang: "id",
        initialSnapshot: exactVideoSnap,
      })
    );
    expect(exactHtml).toContain("Lifetime");
    expect(exactHtml).toContain("64 job total");
    expect(exactHtml).toContain("41 job total");
    expect(exactHtml).not.toContain("bukan Total Lifetime");

    const incompleteEstimate = computeSumopodUsageEstimate({
      aiBalanceUsd: 25,
      history: {
        actualCallCount: 100,
        totalHistoricalSpendUsd: 0.25,
        totalHistoricalTokens: 125_000,
        averageCostPerCallUsd: null,
        loadedRowCount: 100,
        totalRowCount: 200,
        isTruncated: true,
        isComplete: false,
      },
    });

    const partialBalanceSnap = {
      generatedAt: "2026-12-07T00:00:00.000Z",
      cached: false,
      cacheTtlSeconds: 60,
      runtimeEnvironment: "local",
      snapshotTableReady: true,
      billedCostUsd: 0,
      billedCostIdr: 0,
      providerStateMutated: false,
      kiosapiIdDiagnosis: {
        expectedEnvKey: "KIOS_ID_API_KEY",
        presentInProcessEnv: false,
        nonEmpty: false,
        source: "missing",
        connectionStatus: "missing_env_var",
        wrongAliasesDetected: [],
        runtimeEnvironment: "local",
        guidanceId: "Missing",
        guidanceEn: "Missing",
      },
      kiosapi: {
        provider: "kiosapi",
        displayName: "KiosAPI.com",
        roleLabel: "Provider Utama — Video MiniMax H3",
        currency: "USD",
        publicBalanceApiSupported: false,
        publicApiNotice: "Manual USD",
        dashboardUrl: "https://kiosapi.com",
        connectionStatus: "configured_not_verified",
        truthStatus: "unavailable",
        manualBalanceUsd: null,
        lastManualUpdatedAt: null,
        notes: "",
      },
      kiosapiId: {
        provider: "kiosapi_id",
        displayName: "Kiosapi.id",
        roleLabel: "Provider Cadangan Video & Primary Voice Engine",
        currency: "IDR",
        publicBalanceApiSupported: true,
        dashboardUrl: "https://kiosapi.id",
        connectionStatus: "missing_env_var",
        truthStatus: "unavailable",
        balanceRupiah: null,
        bonusTokens: null,
        monthSpendRupiah: null,
        monthlyCapRupiah: null,
        tierName: null,
        discountPct: null,
        usageHistory: null,
        usageDays: 7,
        lastLiveUpdatedAt: null,
        lastError: null,
      },
      sumopod: {
        provider: "sumopod",
        displayName: "Sumopod",
        roleLabel: "AI Brain — DeepSeek V4.1 Flash",
        currency: "USD",
        publicBalanceApiSupported: false,
        publicApiNotice: "Manual USD",
        dashboardUrl: "https://sumopod.com",
        connectionStatus: "configured_not_verified",
        truthStatus: "manual_snapshot",
        aiBalanceUsd: 25,
        mainBillingCreditUsd: 0,
        apiKeySpendingLimitUsd: 50,
        lastManualUpdatedAt: "2026-12-07T00:00:00.000Z",
        notes: "",
        usageEstimate: incompleteEstimate,
      },
      forecasts: {
        kiosapiUsd: {
          provider: "kiosapi",
          currency: "USD",
          availableBalance: null,
          sourceStatus: "unavailable",
          byResolution: {
            "768P": {
              generationResolution: "768P",
              baseRatePerSec: 0.096,
              effectiveRatePerSec: 0.096,
              discountPct: 0,
              maxGenerationSeconds: 0,
              formattedMaxDuration: "0s",
              estimatedClipsRange: { minClips12s: 0, avgClips6s: 0, maxClips4s: 0 },
              scenarios: [],
            },
            "2K": {
              generationResolution: "2K",
              baseRatePerSec: 0.156,
              effectiveRatePerSec: 0.156,
              discountPct: 0,
              maxGenerationSeconds: 0,
              formattedMaxDuration: "0s",
              estimatedClipsRange: { minClips12s: 0, avgClips6s: 0, maxClips4s: 0 },
              scenarios: [],
            },
          },
          disclaimer: "",
        },
        kiosapiIdIdr: {
          provider: "kiosapi_id",
          currency: "IDR",
          availableBalance: null,
          sourceStatus: "unavailable",
          byResolution: {
            "768P": {
              generationResolution: "768P",
              baseRatePerSec: 2500,
              effectiveRatePerSec: 2500,
              discountPct: 0,
              maxGenerationSeconds: 0,
              formattedMaxDuration: "0s",
              estimatedClipsRange: { minClips12s: 0, avgClips6s: 0, maxClips4s: 0 },
              scenarios: [],
            },
            "2K": {
              generationResolution: "2K",
              baseRatePerSec: 4000,
              effectiveRatePerSec: 4000,
              discountPct: 0,
              maxGenerationSeconds: 0,
              formattedMaxDuration: "0s",
              estimatedClipsRange: { minClips12s: 0, avgClips6s: 0, maxClips4s: 0 },
              scenarios: [],
            },
          },
          disclaimer: "",
        },
      },
      warnings: [],
    } as unknown as ProviderBalanceMonitorSnapshot;

    const balanceHtml = renderToStaticMarkup(
      React.createElement(ProviderBalanceMonitorCard, {
        lang: "id",
        initialSnapshot: partialBalanceSnap,
      })
    );
    expect(balanceHtml).toContain("Insufficient usage history");
    expect(balanceHtml).toContain("Parsial");
    expect(balanceHtml).toContain("100/200");
    expect(balanceHtml).not.toContain("generasi tersisa");

    // Static check that /usage page explicitly gates Total Cost label with Parsial
    const usageSource = fs.readFileSync(
      path.join(process.cwd(), "src/app/(studio)/usage/page.tsx"),
      "utf8"
    );
    expect(usageSource).toContain("BUKAN Total Lifetime penuh");
    expect(usageSource).toContain("Parsial");
  });

  it("enforces consistent aggregation parity across whitespace provider/category and ignores anomalous negative USD/IDR amounts", () => {
    const edgeRows: OwnerCostRecordRow[] = [
      {
        id: "edge-1",
        provider: " sumopod ",
        category: " llm_brain ",
        record_type: "actual",
        currency: "USD",
        total_cost_usd: 0.125,
        total_cost_idr: 0,
        units: 500.4,
        created_at: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "edge-2",
        provider: "sumopod",
        category: "llm_brain",
        record_type: "actual",
        currency: "USD",
        total_cost_usd: -9.5, // anomalous negative USD row must be excluded from both sum and validUsdRowCount
        total_cost_idr: 0,
        units: 100,
        created_at: "2026-12-01T00:01:00.000Z",
      },
      {
        id: "edge-3",
        provider: "kiosapi_id",
        category: "voice_generation",
        record_type: "actual",
        currency: "IDR",
        total_cost_usd: 0,
        total_cost_idr: 4500.5,
        units: 1,
        created_at: "2026-12-01T00:02:00.000Z",
      },
      {
        id: "edge-4",
        provider: " kiosapi_id ",
        category: " voice_generation ",
        record_type: "actual",
        currency: "IDR",
        total_cost_usd: 0,
        total_cost_idr: -1000, // anomalous negative IDR row must be excluded from sum
        units: 1,
        created_at: "2026-12-01T00:03:00.000Z",
      },
    ];

    const buckets = aggregateCostRecordRowsToBuckets(edgeRows);
    expect(buckets).toHaveLength(2);

    const sumopodBucket = buckets.find((b) => b.provider === "sumopod");
    expect(sumopodBucket).toBeDefined();
    expect(sumopodBucket?.rowCount).toBe(2);
    expect(sumopodBucket?.validUsdRowCount).toBe(1);
    expect(sumopodBucket?.totalCostUsd).toBe(0.125);
    expect(sumopodBucket?.totalRoundedPositiveUnits).toBe(600);

    const kiosIdBucket = buckets.find((b) => b.provider === "kiosapi_id");
    expect(kiosIdBucket).toBeDefined();
    expect(kiosIdBucket?.rowCount).toBe(2);
    expect(kiosIdBucket?.totalCostIdr).toBe(4500.5);
  });

  it("validates optional additive SQL RPC migration 000010 is SECURITY INVOKER, active-owner-scoped, authenticated-only, lock-safe, and non-destructive", () => {
    const rawSql = fs.readFileSync(
      path.join(
        process.cwd(),
        "supabase/migrations/20261206000010_phase4_cost_ledger_summary_rpc.sql"
      ),
      "utf8"
    );
    const sql = stripSqlComments(rawSql).toLowerCase();

    expect(sql).toContain("create or replace function public.get_owner_cost_ledger_summary()");
    expect(sql).toContain("security invoker");
    expect(sql).not.toContain("security definer");
    expect(sql).toContain("set search_path = ''");
    expect(sql).toContain("auth.uid()");

    // Active single-owner verification inside SECURITY INVOKER RPC
    expect(sql).toContain("from public.users u");
    expect(sql).toContain("u.role = 'owner'");
    expect(sql).toContain("u.is_active = true");

    // Strict least-privilege EXECUTE grants: authenticated ONLY (zero public, anon, service_role)
    expect(sql).toContain(
      "revoke all on function public.get_owner_cost_ledger_summary() from public, anon, authenticated, service_role"
    );
    expect(sql).toContain(
      "grant execute on function public.get_owner_cost_ledger_summary() to authenticated;"
    );
    expect(sql).not.toMatch(/grant\s+execute[^;]*\bservice_role\b/);
    expect(sql).not.toMatch(/grant\s+execute[^;]*\banon\b/);
    expect(sql).toContain("has_function_privilege('anon'::name");
    expect(sql).toContain("has_function_privilege('service_role'::name");
    expect(sql).toContain("has_function_privilege('authenticated'::name");

    // Aggregation consistency & PostgREST cache reload
    expect(sql).toContain("btrim(c.provider)");
    expect(sql).toContain("btrim(c.category)");
    expect(sql).toContain("sum(c.total_cost_usd) filter (where c.total_cost_usd is not null and c.total_cost_usd >= 0)");
    expect(sql).toContain("sum(c.total_cost_idr) filter (where c.total_cost_idr is not null and c.total_cost_idr >= 0)");
    expect(sql).toContain("notify pgrst, 'reload schema'");

    // Supporting indexes & isolated lock-safe transactions
    expect(sql).toContain("idx_cost_records_user_created_id");
    expect(sql).toContain("idx_video_provider_jobs_user_currency");
    expect((sql.match(/\bset\s+local\s+lock_timeout\s*=/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect((sql.match(/\bset\s+local\s+statement_timeout\s*=/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect((sql.match(/\bbegin\s*;/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect((sql.match(/\bcommit\s*;/g) ?? []).length).toBeGreaterThanOrEqual(3);

    expect(sql).not.toMatch(/\b(drop\s+table|truncate|alter\s+table|delete\s+from|update\s+public\.)\b/);
  });
});
