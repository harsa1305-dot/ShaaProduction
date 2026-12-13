import { z } from "zod";
import { roundIdr, roundUsd } from "@/lib/providers/cost-calculator";

export type SpendingCurrency = "USD" | "IDR";
export type SpendingDecision = "allow";

export type SpendingControlsPersistenceStatus = "unlimited";

export interface SpendingControlConfig {
  /** Unlimited owner spending mode — no artificial per-job or monthly caps enforced. */
  mode: "unlimited";
  /** Strictly false: owner spending caps are removed while cost tracking remains active. */
  capsEnforced: false;
  perJobCapUsd: null;
  monthlyCapUsd: null;
  perJobCapIdr: null;
  monthlyCapIdr: null;
  warningThresholdPct: null;
  hardStopEnabled: false;
  updatedAt: string | null;
  source: "unlimited_owner";
  persistenceStatus: SpendingControlsPersistenceStatus;
}

export const UNLIMITED_OWNER_SPENDING_CONTROLS: Readonly<SpendingControlConfig> = Object.freeze({
  mode: "unlimited",
  capsEnforced: false,
  perJobCapUsd: null,
  monthlyCapUsd: null,
  perJobCapIdr: null,
  monthlyCapIdr: null,
  warningThresholdPct: null,
  hardStopEnabled: false,
  updatedAt: null,
  source: "unlimited_owner",
  persistenceStatus: "unlimited",
});

/**
 * Canonical default owner spending policy: unlimited (zero hidden fallback caps).
 */
export const DEFAULT_SPENDING_CONTROLS: Readonly<SpendingControlConfig> =
  UNLIMITED_OWNER_SPENDING_CONTROLS;

export const SPENDING_CONTROLS_MIGRATION_FILE =
  "supabase/migrations/20261206000011_owner_spending_controls.sql" as const;

export const spendingControlInputSchema = z
  .object({
    perJobCapUsd: z.number().finite().nullable().optional(),
    monthlyCapUsd: z.number().finite().nullable().optional(),
    perJobCapIdr: z.number().finite().nullable().optional(),
    monthlyCapIdr: z.number().finite().nullable().optional(),
    warningThresholdPct: z.number().int().nullable().optional(),
    hardStopEnabled: z.boolean().optional(),
  })
  .strict();

export type SpendingControlUpdateInput = z.infer<typeof spendingControlInputSchema>;

export interface SpendingGuardrailEvaluation {
  currency: SpendingCurrency;
  decision: SpendingDecision;
  reasonCode: "UNLIMITED_OWNER_SPENDING";
  projectedJobCost: number;
  currentMonthSpend: number;
  projectedMonthlySpend: number;
  perJobCap: null;
  monthlyCap: null;
  monthlyUtilizationPct: null;
  hardStopEnforced: false;
  message: string;
}

/**
 * Evaluates projected single-currency cost for transparent reporting without enforcing
 * any owner spending caps, warning thresholds, or spending hard-stops.
 * Strictly preserves USD vs IDR separation (zero invented FX rates).
 */
export function evaluateSpendingGuardrail(params: {
  config?: SpendingControlConfig;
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

  return {
    currency: params.currency,
    decision: "allow",
    reasonCode: "UNLIMITED_OWNER_SPENDING",
    projectedJobCost,
    currentMonthSpend,
    projectedMonthlySpend,
    perJobCap: null,
    monthlyCap: null,
    monthlyUtilizationPct: null,
    hardStopEnforced: false,
    message: `Unlimited owner spending active. Projected ${params.currency} job cost (${fmt(projectedJobCost)}) and monthly total (${fmt(projectedMonthlySpend)}) are tracked without spending caps.`,
  };
}

/**
 * Returns the canonical uncapped owner spending policy (ignores legacy cap overrides).
 */
export function normalizeSpendingControlUpdate(
  _input?: SpendingControlUpdateInput,
  nowIso: string | null = null
): SpendingControlConfig {
  return {
    ...UNLIMITED_OWNER_SPENDING_CONTROLS,
    updatedAt: nowIso,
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

/**
 * Legacy row parser retained for schema compatibility.
 * Always resolves to unlimited owner spending so historical DB values never re-impose caps.
 */
export function parseUserSettingsSpendingRow(
  row: UserSettingsSpendingRow | null | undefined
): { kind: "unlimited"; config: SpendingControlConfig } {
  void row;
  return {
    kind: "unlimited",
    config: { ...UNLIMITED_OWNER_SPENDING_CONTROLS },
  };
}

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
  code: "UNLIMITED_POLICY_ACTIVE";
  schemaReady: true;
  controls: SpendingControlConfig;
  error?: string;
}

/**
 * Unlimited single-owner Spending Policy Service.
 * - Enforces ZERO per-job caps, monthly caps, warning thresholds, or spending hard-stops.
 * - Never injects hidden fallback limits ($10, $100, Rp250.000, Rp2.500.000) or blocks
 *   production runs due to spending cap checks.
 * - Actual cost tracking, cost estimation, provider billing IDs, reconciliation, and
 *   idempotency remain active across `public.cost_records` and `VideoProviderRouter`.
 */
export class SpendingControlsService {
  private readonly now: () => Date;

  constructor(options?: {
    store?: SpendingControlsStore;
    envSource?: Record<string, string | undefined>;
    now?: () => Date;
  }) {
    this.now = options?.now ?? (() => new Date());
  }

  async load(ownerId: string): Promise<SpendingControlConfig> {
    void ownerId;
    return { ...UNLIMITED_OWNER_SPENDING_CONTROLS };
  }

  async save(
    ownerId: string,
    input?: SpendingControlUpdateInput
  ): Promise<SaveSpendingControlsResult> {
    void ownerId;
    void input;
    return {
      saved: true,
      code: "UNLIMITED_POLICY_ACTIVE",
      schemaReady: true,
      controls: {
        ...UNLIMITED_OWNER_SPENDING_CONTROLS,
        updatedAt: this.now().toISOString(),
      },
    };
  }
}
