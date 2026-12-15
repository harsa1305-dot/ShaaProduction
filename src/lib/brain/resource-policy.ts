import crypto from "node:crypto";
import {
  evaluateSpendingGuardrail,
  UNLIMITED_OWNER_SPENDING_CONTROLS,
  type SpendingControlConfig,
} from "@/lib/billing";
import { ProviderError } from "@/lib/providers/errors";
import type { BrainInternalModeId } from "./brain-identity";

/**
 * Maximum Intelligence Resource Policy for SHAA AI Brain.
 *
 * Prioritizes reasoning depth, multi-source research, thorough retrieval,
 * multi-layer evaluation, and semantic revision WITHOUT cutting corners just
 * to save tokens — while strictly enforcing:
 *   1. Owner spending authorization respect (never creates unauthorized paid calls).
 *   2. Finite reasoning/revision loop limits (zero infinite loops).
 *   3. Duplicate-analysis prevention (halts if identical input/state is repeated with zero new value).
 *   4. Full per-stage token, estimated/actual cost, and duration telemetry.
 *   5. Preserves existing Unlimited Owner Spending policy and paid flags untouched.
 */

export interface MaximumIntelligencePolicyConfig {
  readonly policyName: "MAXIMUM_INTELLIGENCE";
  readonly prioritizeQualityOverTokenMinimization: true;
  /** Maximum total LLM mode invocations within a single Brain run (prevents infinite loops). */
  maxTotalModeInvocations: number;
  /** Maximum automatic script rewrite passes after Critic evaluation. */
  maxRevisionPasses: number;
  /** Maximum automatic storyboard Style Lock repair passes. */
  maxStyleRepairPasses: number;
  /** Maximum research loop steps when risk-adaptive research triggers. */
  maxResearchIterations: number;
  /** Optional explicit per-run USD authorization ceiling (null under unlimited owner policy). */
  sessionAuthorizedMaxUsd: number | null;
  /** Optional explicit per-run token safety guard (null unless caller explicitly bounds it). */
  sessionMaxTotalTokens: number | null;
  /** Existing owner spending controls snapshot (read-only; never mutated by AI). */
  spendingPolicy: SpendingControlConfig;
}

export const DEFAULT_MAXIMUM_INTELLIGENCE_POLICY: Readonly<MaximumIntelligencePolicyConfig> =
  Object.freeze({
    policyName: "MAXIMUM_INTELLIGENCE",
    prioritizeQualityOverTokenMinimization: true,
    maxTotalModeInvocations: 12,
    maxRevisionPasses: 2,
    maxStyleRepairPasses: 1,
    maxResearchIterations: 5,
    sessionAuthorizedMaxUsd: null,
    sessionMaxTotalTokens: null,
    spendingPolicy: UNLIMITED_OWNER_SPENDING_CONTROLS,
  });

export interface ModeResourceUsageRecord {
  sequence: number;
  mode: BrainInternalModeId;
  stage: string;
  attempt: number;
  modelId: string;
  promptTokens: number;
  cachedPromptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  actualCostUsd: number | null;
  durationMs: number;
  analysisFingerprint: string;
  recordedAt: string;
}

export interface ResourceLedgerSummary {
  policyName: "MAXIMUM_INTELLIGENCE";
  ownerSpendingMode: SpendingControlConfig["mode"];
  ownerAuthorizationConfirmed: boolean;
  totalInvocations: number;
  maxTotalModeInvocations: number;
  totalPromptTokens: number;
  totalCachedPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  totalEstimatedCostUsd: number;
  totalActualCostUsd: number | null;
  totalDurationMs: number;
  duplicateAnalysisBlockedCount: number;
  budgetStopTriggered: boolean;
  budgetStopReason: string | null;
  perModeBreakdown: Record<
    BrainInternalModeId,
    { invocations: number; totalTokens: number; estimatedCostUsd: number; durationMs: number }
  >;
  records: ModeResourceUsageRecord[];
}

export function computeAnalysisFingerprint(
  mode: BrainInternalModeId,
  stage: string,
  normalizedPayload: string
): string {
  return crypto
    .createHash("sha256")
    .update(`${mode}:${stage}:${normalizedPayload.replace(/\s+/g, " ").trim()}`)
    .digest("hex")
    .slice(0, 24);
}

export class BrainResourceLedger {
  private readonly config: MaximumIntelligencePolicyConfig;
  private readonly ownerAuthorizationConfirmed: boolean;
  private readonly seenFingerprints = new Set<string>();
  private readonly records: ModeResourceUsageRecord[] = [];
  private duplicateAnalysisBlockedCount = 0;
  private budgetStopTriggered = false;
  private budgetStopReason: string | null = null;

  constructor(params: {
    ownerAuthorizationConfirmed: boolean;
    config?: Partial<MaximumIntelligencePolicyConfig>;
  }) {
    this.ownerAuthorizationConfirmed = params.ownerAuthorizationConfirmed;
    this.config = {
      ...DEFAULT_MAXIMUM_INTELLIGENCE_POLICY,
      ...(params.config ?? {}),
      maxTotalModeInvocations: Math.max(
        1,
        Math.min(
          20,
          params.config?.maxTotalModeInvocations ??
            DEFAULT_MAXIMUM_INTELLIGENCE_POLICY.maxTotalModeInvocations
        )
      ),
      maxRevisionPasses: Math.max(
        0,
        Math.min(
          3,
          params.config?.maxRevisionPasses ??
            DEFAULT_MAXIMUM_INTELLIGENCE_POLICY.maxRevisionPasses
        )
      ),
      maxStyleRepairPasses: Math.max(
        0,
        Math.min(
          2,
          params.config?.maxStyleRepairPasses ??
            DEFAULT_MAXIMUM_INTELLIGENCE_POLICY.maxStyleRepairPasses
        )
      ),
      spendingPolicy:
        params.config?.spendingPolicy ?? UNLIMITED_OWNER_SPENDING_CONTROLS,
    };
  }

  get policy(): MaximumIntelligencePolicyConfig {
    return this.config;
  }

  /**
   * Pre-invocation safety gate preventing:
   *   - Unauthorized paid calls
   *   - Infinite reasoning loops
   *   - Duplicate identical analysis with zero new information
   *   - Exceeding an explicit session authorization ceiling (if configured)
   */
  assertCanExecuteStep(params: {
    mode: BrainInternalModeId;
    stage: string;
    analysisFingerprint: string;
    projectedAdditionalUsd?: number;
    allowSameFingerprintRetry?: boolean;
  }): { allowed: true; guardrailMessage: string } {
    if (!this.ownerAuthorizationConfirmed) {
      this.budgetStopTriggered = true;
      this.budgetStopReason =
        "Owner spending authorization not confirmed for live DeepSeek AI Brain call.";
      throw new ProviderError({
        provider: "sumopod",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: this.budgetStopReason,
      });
    }

    if (this.records.length >= this.config.maxTotalModeInvocations) {
      this.budgetStopTriggered = true;
      this.budgetStopReason = `Maximum Intelligence loop guard reached (${this.records.length}/${this.config.maxTotalModeInvocations} mode invocations). Stopping cleanly to prevent infinite reasoning loop.`;
      throw new ProviderError({
        provider: "sumopod",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: this.budgetStopReason,
      });
    }

    if (
      !params.allowSameFingerprintRetry &&
      this.seenFingerprints.has(params.analysisFingerprint)
    ) {
      this.duplicateAnalysisBlockedCount += 1;
      throw new ProviderError({
        provider: "sumopod",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Duplicate analysis blocked in ${params.mode}/${params.stage}: identical state would be re-analyzed without new evidence or changed strategy.`,
      });
    }

    const spentSoFarUsd = this.records.reduce((s, r) => s + r.estimatedCostUsd, 0);
    const projectedUsd = spentSoFarUsd + Math.max(0, params.projectedAdditionalUsd ?? 0);

    if (
      this.config.sessionAuthorizedMaxUsd !== null &&
      projectedUsd > this.config.sessionAuthorizedMaxUsd
    ) {
      this.budgetStopTriggered = true;
      this.budgetStopReason = `Session authorization ceiling reached ($${projectedUsd.toFixed(4)} > $${this.config.sessionAuthorizedMaxUsd.toFixed(4)}). Stopping additional resource usage cleanly.`;
      throw new ProviderError({
        provider: "sumopod",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: this.budgetStopReason,
      });
    }

    const totalTokensSoFar = this.records.reduce((s, r) => s + r.totalTokens, 0);
    if (
      this.config.sessionMaxTotalTokens !== null &&
      totalTokensSoFar >= this.config.sessionMaxTotalTokens
    ) {
      this.budgetStopTriggered = true;
      this.budgetStopReason = `Session token ceiling reached (${totalTokensSoFar}/${this.config.sessionMaxTotalTokens} tokens). Stopping additional resource usage cleanly.`;
      throw new ProviderError({
        provider: "sumopod",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: this.budgetStopReason,
      });
    }

    // Consult existing studio spending guardrail without mutating spending policy
    const guardrail = evaluateSpendingGuardrail({
      config: this.config.spendingPolicy,
      currency: "USD",
      projectedJobCost: projectedUsd,
      currentMonthSpend: 0,
    });

    return { allowed: true, guardrailMessage: guardrail.message };
  }

  recordUsage(entry: Omit<ModeResourceUsageRecord, "sequence" | "recordedAt">): void {
    this.seenFingerprints.add(entry.analysisFingerprint);
    this.records.push({
      ...entry,
      sequence: this.records.length + 1,
      recordedAt: new Date().toISOString(),
    });
  }

  summarize(): ResourceLedgerSummary {
    const emptyMode = () => ({
      invocations: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      durationMs: 0,
    });
    const perModeBreakdown: ResourceLedgerSummary["perModeBreakdown"] = {
      research: emptyMode(),
      reasoning: emptyMode(),
      writing: emptyMode(),
      director: emptyMode(),
      critic: emptyMode(),
      learning: emptyMode(),
    };

    let totalPromptTokens = 0;
    let totalCachedPromptTokens = 0;
    let totalCompletionTokens = 0;
    let totalTokens = 0;
    let totalEstimatedCostUsd = 0;
    let actualSum = 0;
    let hasActual = false;
    let totalDurationMs = 0;

    for (const rec of this.records) {
      totalPromptTokens += rec.promptTokens;
      totalCachedPromptTokens += rec.cachedPromptTokens;
      totalCompletionTokens += rec.completionTokens;
      totalTokens += rec.totalTokens;
      totalEstimatedCostUsd += rec.estimatedCostUsd;
      if (typeof rec.actualCostUsd === "number") {
        actualSum += rec.actualCostUsd;
        hasActual = true;
      }
      totalDurationMs += rec.durationMs;

      const bucket = perModeBreakdown[rec.mode];
      bucket.invocations += 1;
      bucket.totalTokens += rec.totalTokens;
      bucket.estimatedCostUsd =
        Math.round((bucket.estimatedCostUsd + rec.estimatedCostUsd) * 1_000_000) / 1_000_000;
      bucket.durationMs += rec.durationMs;
    }

    return {
      policyName: "MAXIMUM_INTELLIGENCE",
      ownerSpendingMode: this.config.spendingPolicy.mode,
      ownerAuthorizationConfirmed: this.ownerAuthorizationConfirmed,
      totalInvocations: this.records.length,
      maxTotalModeInvocations: this.config.maxTotalModeInvocations,
      totalPromptTokens,
      totalCachedPromptTokens,
      totalCompletionTokens,
      totalTokens,
      totalEstimatedCostUsd: Math.round(totalEstimatedCostUsd * 1_000_000) / 1_000_000,
      totalActualCostUsd: hasActual ? Math.round(actualSum * 1_000_000) / 1_000_000 : null,
      totalDurationMs,
      duplicateAnalysisBlockedCount: this.duplicateAnalysisBlockedCount,
      budgetStopTriggered: this.budgetStopTriggered,
      budgetStopReason: this.budgetStopReason,
      perModeBreakdown,
      records: [...this.records],
    };
  }
}
