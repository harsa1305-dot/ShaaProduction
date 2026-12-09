import { z } from "zod";
import { roundIdr, roundUsd } from "@/lib/providers/cost-calculator";

export type SpendingCurrency = "USD" | "IDR";
export type SpendingDecision = "allow" | "warn" | "block";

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
});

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

// Per-owner runtime store (zero SQL migrations required; resets safely to strict defaults on cold start)
const ownerControlsCache = new Map<string, SpendingControlConfig>();

export function getOwnerSpendingControls(ownerId: string): SpendingControlConfig {
  return ownerControlsCache.get(ownerId) ?? { ...DEFAULT_SPENDING_CONTROLS };
}

export function setOwnerSpendingControls(
  ownerId: string,
  input: SpendingControlUpdateInput,
  nowIso = new Date().toISOString()
): SpendingControlConfig {
  const validated = spendingControlInputSchema.parse(input);
  const next: SpendingControlConfig = {
    perJobCapUsd: roundUsd(validated.perJobCapUsd),
    monthlyCapUsd: roundUsd(validated.monthlyCapUsd),
    perJobCapIdr: roundIdr(validated.perJobCapIdr),
    monthlyCapIdr: roundIdr(validated.monthlyCapIdr),
    warningThresholdPct: validated.warningThresholdPct,
    hardStopEnabled: validated.hardStopEnabled,
    updatedAt: nowIso,
    source: "owner_override",
  };
  ownerControlsCache.set(ownerId, next);
  return next;
}

export function resetSpendingControlsCache(): void {
  ownerControlsCache.clear();
}
