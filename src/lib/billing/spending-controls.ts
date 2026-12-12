import { z } from "zod";
import { sanitizeSecrets, shouldPersistOperationalWrites } from "@/lib/env";
import { roundIdr, roundUsd } from "@/lib/providers/cost-calculator";

export type SpendingCurrency = "USD" | "IDR";
export type SpendingDecision = "allow" | "warn" | "block";

export type SpendingControlsPersistenceStatus =
  | "persisted"
  | "default"
  | "migration_required"
  | "unavailable";

export interface SpendingControlConfig {
  /** Maximum permitted single-job cost in USD (KiosAPI.com / Sumopod). */
  perJobCapUsd: number;
  /** Maximum permitted monthly cumulative spend in USD. */
  monthlyCapUsd: number;
  /** Maximum permitted single-job cost in IDR (Kiosapi.id Voice / Fallback Video). */
  perJobCapIdr: number;
  /** Maximum permitted monthly cumulative spend in IDR. */
  monthlyCapIdr: number;
  /** Percentage of monthly or per-job cap at which a warning is surfaced (50..99). */
  warningThresholdPct: number;
  /** When true, exceeding either per-job or monthly cap hard-blocks execution. */
  hardStopEnabled: boolean;
  /** ISO timestamp of last owner update (null when using safe defaults). */
  updatedAt: string | null;
  source: "default" | "owner_override";
  /** Honest storage provenance — NEVER claims in-memory state is persisted. */
  persistenceStatus: SpendingControlsPersistenceStatus;
}

export const DEFAULT_SPENDING_CONTROLS: Readonly<SpendingControlConfig> = Object.freeze({
  perJobCapUsd: 10,
  monthlyCapUsd: 100,
  perJobCapIdr: 250_000,
  monthlyCapIdr: 2_500_000,
  warningThresholdPct: 80,
  hardStopEnabled: true,
  updatedAt: null,
  source: "default",
  persistenceStatus: "default",
});

export const SPENDING_CONTROLS_MIGRATION_FILE =
  "supabase/migrations/20261206000011_owner_spending_controls.sql" as const;

export const spendingControlInputSchema = z
  .object({
    perJobCapUsd: z.number().finite().min(0.1).max(10_000),
    monthlyCapUsd: z.number().finite().min(0.5).max(100_000),
    perJobCapIdr: z.number().finite().min(1_000).max(100_000_000),
    monthlyCapIdr: z.number().finite().min(5_000).max(500_000_000),
    warningThresholdPct: z.number().int().min(50).max(99).default(80),
    hardStopEnabled: z.boolean().default(true),
  })
  .strict()
  .refine((v) => v.monthlyCapUsd >= v.perJobCapUsd, {
    message: "Monthly USD cap must be >= per-job USD cap.",
    path: ["monthlyCapUsd"],
  })
  .refine((v) => v.monthlyCapIdr >= v.perJobCapIdr, {
    message: "Monthly IDR cap must be >= per-job IDR cap.",
    path: ["monthlyCapIdr"],
  });

export type SpendingControlUpdateInput = z.infer<typeof spendingControlInputSchema>;

export interface SpendingGuardrailEvaluation {
  currency: SpendingCurrency;
  decision: SpendingDecision;
  reasonCode:
    | "WITHIN_LIMITS"
    | "NEAR_JOB_CAP"
    | "NEAR_MONTHLY_CAP"
    | "PER_JOB_CAP_EXCEEDED"
    | "MONTHLY_CAP_EXCEEDED";
  projectedJobCost: number;
  currentMonthSpend: number;
  projectedMonthlySpend: number;
  perJobCap: number;
  monthlyCap: number;
  monthlyUtilizationPct: number;
  hardStopEnforced: boolean;
  message: string;
}

/**
 * Evaluates a projected operation cost strictly inside its own currency (`USD` OR `IDR`)
 * against the studio's per-job and monthly spending guardrails.
 * NEVER mixes USD and IDR or invents exchange rates.
 */
export function evaluateSpendingGuardrail(params: {
  config: SpendingControlConfig;
  currency: SpendingCurrency;
  projectedJobCost: number;
  currentMonthSpend: number;
}): SpendingGuardrailEvaluation {
  const isUsd = params.currency === "USD";
  const round = isUsd ? roundUsd : roundIdr;
  const fmt = (n: number) =>
    isUsd ? `$${n.toFixed(2)}` : `Rp ${Math.round(n).toLocaleString("id-ID")}`;

  const projectedJobCost = round(Math.max(0, params.projectedJobCost));
  const currentMonthSpend = round(Math.max(0, params.currentMonthSpend));
  const projectedMonthlySpend = round(currentMonthSpend + projectedJobCost);

  const perJobCap = isUsd ? params.config.perJobCapUsd : params.config.perJobCapIdr;
  const monthlyCap = isUsd ? params.config.monthlyCapUsd : params.config.monthlyCapIdr;
  const monthlyUtilizationPct =
    monthlyCap > 0 ? Math.round((projectedMonthlySpend / monthlyCap) * 1000) / 10 : 100;
  const jobUtilizationPct =
    perJobCap > 0 ? Math.round((projectedJobCost / perJobCap) * 1000) / 10 : 100;

  if (projectedJobCost > perJobCap) {
    const decision: SpendingDecision = params.config.hardStopEnabled ? "block" : "warn";
    return {
      currency: params.currency,
      decision,
      reasonCode: "PER_JOB_CAP_EXCEEDED",
      projectedJobCost,
      currentMonthSpend,
      projectedMonthlySpend,
      perJobCap,
      monthlyCap,
      monthlyUtilizationPct,
      hardStopEnforced: params.config.hardStopEnabled,
      message: `Projected ${params.currency} job cost (${fmt(projectedJobCost)}) exceeds per-job cap (${fmt(perJobCap)}).`,
    };
  }

  if (projectedMonthlySpend > monthlyCap) {
    const decision: SpendingDecision = params.config.hardStopEnabled ? "block" : "warn";
    return {
      currency: params.currency,
      decision,
      reasonCode: "MONTHLY_CAP_EXCEEDED",
      projectedJobCost,
      currentMonthSpend,
      projectedMonthlySpend,
      perJobCap,
      monthlyCap,
      monthlyUtilizationPct,
      hardStopEnforced: params.config.hardStopEnabled,
      message: `Projected monthly ${params.currency} spend (${fmt(projectedMonthlySpend)}) exceeds monthly cap (${fmt(monthlyCap)}).`,
    };
  }

  if (monthlyUtilizationPct >= params.config.warningThresholdPct) {
    return {
      currency: params.currency,
      decision: "warn",
      reasonCode: "NEAR_MONTHLY_CAP",
      projectedJobCost,
      currentMonthSpend,
      projectedMonthlySpend,
      perJobCap,
      monthlyCap,
      monthlyUtilizationPct,
      hardStopEnforced: params.config.hardStopEnabled,
      message: `Projected monthly ${params.currency} spend reaches ${monthlyUtilizationPct}% of monthly cap (${fmt(projectedMonthlySpend)} / ${fmt(monthlyCap)}).`,
    };
  }

  if (jobUtilizationPct >= params.config.warningThresholdPct) {
    return {
      currency: params.currency,
      decision: "warn",
      reasonCode: "NEAR_JOB_CAP",
      projectedJobCost,
      currentMonthSpend,
      projectedMonthlySpend,
      perJobCap,
      monthlyCap,
      monthlyUtilizationPct,
      hardStopEnforced: params.config.hardStopEnabled,
      message: `Projected ${params.currency} job cost reaches ${jobUtilizationPct}% of per-job cap (${fmt(projectedJobCost)} / ${fmt(perJobCap)}).`,
    };
  }

  return {
    currency: params.currency,
    decision: "allow",
    reasonCode: "WITHIN_LIMITS",
    projectedJobCost,
    currentMonthSpend,
    projectedMonthlySpend,
    perJobCap,
    monthlyCap,
    monthlyUtilizationPct,
    hardStopEnforced: params.config.hardStopEnabled,
    message: `Projected ${params.currency} cost (${fmt(projectedJobCost)}) is within per-job (${fmt(perJobCap)}) and monthly (${fmt(monthlyCap)}) limits.`,
  };
}

/**
 * Validates and normalizes an owner spending-control update into a canonical
 * `SpendingControlConfig` record ready for persistent storage.
 */
export function normalizeSpendingControlUpdate(
  input: SpendingControlUpdateInput,
  nowIso = new Date().toISOString()
): SpendingControlConfig {
  const validated = spendingControlInputSchema.parse(input);
  return {
    perJobCapUsd: roundUsd(validated.perJobCapUsd),
    monthlyCapUsd: roundUsd(validated.monthlyCapUsd),
    perJobCapIdr: roundIdr(validated.perJobCapIdr),
    monthlyCapIdr: roundIdr(validated.monthlyCapIdr),
    warningThresholdPct: validated.warningThresholdPct,
    hardStopEnabled: validated.hardStopEnabled,
    updatedAt: nowIso,
    source: "owner_override",
    persistenceStatus: "persisted",
  };
}

export interface UserSettingsSpendingRow {
  spending_per_job_cap_usd?: number | string | null;
  spending_monthly_cap_usd?: number | string | null;
  spending_per_job_cap_idr?: number | string | null;
  spending_monthly_cap_idr?: number | string | null;
  spending_warning_threshold_pct?: number | string | null;
  spending_hard_stop_enabled?: boolean | null;
  spending_controls_updated_at?: string | null;
}

function asNullableFiniteNum(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parses `public.user_settings` spending-control columns strictly.
 * - All-NULL row -> returns `{ kind: "default" }` (never customized yet).
 * - Complete & schema-valid row -> returns `{ kind: "persisted", config }`.
 * - Partial or malformed row -> returns `{ kind: "invalid" }` so callers fail CLOSED!
 */
export function parseUserSettingsSpendingRow(
  row: UserSettingsSpendingRow | null | undefined
):
  | { kind: "default" }
  | { kind: "persisted"; config: SpendingControlConfig }
  | { kind: "invalid"; reason: string } {
  if (!row) return { kind: "default" };

  const perJobUsd = asNullableFiniteNum(row.spending_per_job_cap_usd);
  const monthlyUsd = asNullableFiniteNum(row.spending_monthly_cap_usd);
  const perJobIdr = asNullableFiniteNum(row.spending_per_job_cap_idr);
  const monthlyIdr = asNullableFiniteNum(row.spending_monthly_cap_idr);
  const warningPct = asNullableFiniteNum(row.spending_warning_threshold_pct);
  const hardStop =
    typeof row.spending_hard_stop_enabled === "boolean"
      ? row.spending_hard_stop_enabled
      : null;
  const updatedAt =
    typeof row.spending_controls_updated_at === "string" &&
    row.spending_controls_updated_at.trim().length > 0
      ? row.spending_controls_updated_at.trim()
      : null;

  const allNull =
    perJobUsd === null &&
    monthlyUsd === null &&
    perJobIdr === null &&
    monthlyIdr === null &&
    warningPct === null &&
    hardStop === null &&
    updatedAt === null;

  if (allNull) {
    return { kind: "default" };
  }

  const parsed = spendingControlInputSchema.safeParse({
    perJobCapUsd: perJobUsd,
    monthlyCapUsd: monthlyUsd,
    perJobCapIdr: perJobIdr,
    monthlyCapIdr: monthlyIdr,
    warningThresholdPct: warningPct !== null ? Math.round(warningPct) : null,
    hardStopEnabled: hardStop,
  });

  if (!parsed.success) {
    return {
      kind: "invalid",
      reason: parsed.error.issues.map((i) => i.message).join("; "),
    };
  }

  return {
    kind: "persisted",
    config: {
      perJobCapUsd: roundUsd(parsed.data.perJobCapUsd),
      monthlyCapUsd: roundUsd(parsed.data.monthlyCapUsd),
      perJobCapIdr: roundIdr(parsed.data.perJobCapIdr),
      monthlyCapIdr: roundIdr(parsed.data.monthlyCapIdr),
      warningThresholdPct: parsed.data.warningThresholdPct,
      hardStopEnabled: parsed.data.hardStopEnabled,
      updatedAt: updatedAt ?? new Date().toISOString(),
      source: "owner_override",
      persistenceStatus: "persisted",
    },
  };
}

/**
 * Decoupled persistent storage port for owner spending controls.
 * Backed by `public.user_settings` in production (ZERO in-memory Map source of truth!).
 */
export interface SpendingControlsStore {
  loadForOwner(ownerId: string): Promise<{
    schemaReady: boolean;
    available: boolean;
    row: UserSettingsSpendingRow | null;
    errorMessage?: string | null;
  }>;
  saveForOwner(
    ownerId: string,
    config: SpendingControlConfig
  ): Promise<{
    persisted: boolean;
    schemaReady: boolean;
    row: UserSettingsSpendingRow | null;
    errorMessage?: string | null;
  }>;
}

export interface SaveSpendingControlsResult {
  saved: boolean;
  code:
    | "OK"
    | "PREVIEW_WRITE_ISOLATED"
    | "MIGRATION_PENDING"
    | "PERSISTENCE_UNAVAILABLE";
  schemaReady: boolean;
  controls: SpendingControlConfig | null;
  error?: string;
}

/**
 * Persistent, fail-closed Spending Controls Service.
 * - NEVER relies on an in-memory Map as source of truth.
 * - Always reads directly from the persistent store so cold starts, restarts,
 *   and redeployments honor owner-configured USD/IDR limits.
 * - Fails closed on missing schema migration, Preview shared-DB write isolation,
 *   or database outage.
 */
export class SpendingControlsService {
  private readonly store: SpendingControlsStore;
  private readonly envSource: Record<string, string | undefined>;
  private readonly now: () => Date;

  constructor(options: {
    store: SpendingControlsStore;
    envSource?: Record<string, string | undefined>;
    now?: () => Date;
  }) {
    this.store = options.store;
    this.envSource = options.envSource ?? process.env;
    this.now = options.now ?? (() => new Date());
  }

  async load(ownerId: string): Promise<SpendingControlConfig> {
    try {
      const res = await this.store.loadForOwner(ownerId);
      if (!res.schemaReady) {
        return {
          ...DEFAULT_SPENDING_CONTROLS,
          persistenceStatus: "migration_required",
        };
      }
      if (!res.available) {
        return {
          ...DEFAULT_SPENDING_CONTROLS,
          persistenceStatus: "unavailable",
        };
      }

      const parsed = parseUserSettingsSpendingRow(res.row);
      if (parsed.kind === "persisted") {
        return parsed.config;
      }
      if (parsed.kind === "default") {
        return {
          ...DEFAULT_SPENDING_CONTROLS,
          persistenceStatus: "default",
        };
      }

      // Corrupt/partial persisted row -> fail closed to strict hard-stop defaults
      return {
        ...DEFAULT_SPENDING_CONTROLS,
        persistenceStatus: "unavailable",
      };
    } catch {
      return {
        ...DEFAULT_SPENDING_CONTROLS,
        persistenceStatus: "unavailable",
      };
    }
  }

  async save(
    ownerId: string,
    input: SpendingControlUpdateInput
  ): Promise<SaveSpendingControlsResult> {
    const normalized = normalizeSpendingControlUpdate(input, this.now().toISOString());

    // Fail-closed Preview isolation: prevent Vercel Preview from mutating
    // shared Production `public.user_settings` spending caps.
    if (!shouldPersistOperationalWrites(this.envSource)) {
      return {
        saved: false,
        code: "PREVIEW_WRITE_ISOLATED",
        schemaReady: true,
        controls: null,
        error:
          "Penyimpanan spending controls dinonaktifkan pada lingkungan Preview/non-otoritatif agar tidak mengubah batas belanja Production di database bersama (fail-closed).",
      };
    }

    try {
      const res = await this.store.saveForOwner(ownerId, normalized);
      if (!res.schemaReady) {
        return {
          saved: false,
          code: "MIGRATION_PENDING",
          schemaReady: false,
          controls: null,
          error: `Kolom persistensi spending controls pada public.user_settings belum tersedia. Tinjau dan jalankan migrasi ${SPENDING_CONTROLS_MIGRATION_FILE} di Supabase terlebih dahulu (tidak disimpan ke memori sementara).`,
        };
      }
      if (!res.persisted) {
        return {
          saved: false,
          code: "PERSISTENCE_UNAVAILABLE",
          schemaReady: true,
          controls: null,
          error: res.errorMessage
            ? sanitizeSecrets(res.errorMessage)
            : "Gagal menyimpan spending controls secara persisten ke Supabase (fail-closed).",
        };
      }

      const parsed = parseUserSettingsSpendingRow(res.row);
      if (parsed.kind !== "persisted") {
        return {
          saved: false,
          code: "PERSISTENCE_UNAVAILABLE",
          schemaReady: true,
          controls: null,
          error:
            "Gagal memverifikasi hasil penyimpanan spending controls dari Supabase (fail-closed).",
        };
      }

      return {
        saved: true,
        code: "OK",
        schemaReady: true,
        controls: parsed.config,
      };
    } catch (err) {
      return {
        saved: false,
        code: "PERSISTENCE_UNAVAILABLE",
        schemaReady: true,
        controls: null,
        error: sanitizeSecrets(
          err instanceof Error
            ? err.message
            : "Gagal menyimpan spending controls ke Supabase."
        ),
      };
    }
  }
}
