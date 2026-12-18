import { ProviderError } from "@/lib/providers/errors";

/**
 * Autonomous Bounded Failure Recovery Manager for SHAA AI Brain.
 *
 * Enforces:
 *   1. Explicit root-cause diagnosis before any retry.
 *   2. Mandatory strategy mutation between attempts (NEVER blindly repeats identical call!).
 *   3. Strict retry ceiling (`maxAttempts`).
 *   4. Zero automatic model/provider fallback (Fixed Model Strategy preserved!).
 *   5. Preserves completed assets & logs; avoids redundant paid regeneration.
 *   6. Stops immediately on non-recoverable / protected-control / authorization failures.
 */

export type BrainFailureCategory =
  | "duration_overflow"
  | "style_drift"
  | "script_quality_defect"
  | "schema_malformed"
  | "provider_transient"
  | "model_unavailable"
  | "protected_control_violation"
  | "spending_authorization_denied"
  | "unknown_error";

export interface RecoveryStrategyPlan {
  category: BrainFailureCategory;
  recoverable: boolean;
  strategyMutationId: string;
  mutatedParameters: {
    temperatureDelta: number;
    tightenConstraintsPrompt: string;
    backoffDelayMs: number;
    increaseMaxTokensBy: number;
  };
  preservesCompletedAssets: true;
  avoidsPaidRegenerationOfCompletedWork: true;
  explanation: string;
}

export interface RecoveryAttemptRecord {
  attempt: number;
  category: BrainFailureCategory;
  strategyMutationId: string;
  errorMessage: string;
  outcome: "recovered" | "retrying_with_mutated_strategy" | "halted_non_recoverable" | "halted_max_attempts" | "halted_duplicate_strategy";
  timestamp: string;
}

export interface BoundedRecoveryResult<T> {
  recovered: boolean;
  value: T | null;
  attemptsUsed: number;
  maxAttempts: number;
  preservedCompletedAssetIds: string[];
  attempts: RecoveryAttemptRecord[];
  finalError: Error | null;
}

/**
 * Diagnoses the exact root failure cause from an Error/ProviderError so recovery
 * selects a targeted strategy mutation rather than blind repetition.
 */
export function diagnoseFailureCause(err: unknown): BrainFailureCategory {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  const lower = msg.toLowerCase();

  if (/fixed model policy|unauthorized provider|switch or fallback/i.test(msg)) {
    return "protected_control_violation";
  }
  if (/protected owner control|owner preference|cannot be mutated autonomously/i.test(msg)) {
    return "protected_control_violation";
  }
  if (
    (err instanceof ProviderError && err.upstreamCode === "FINISH_REASON_LENGTH") ||
    /finish_reason=length|max_tokens|partial json discarded|truncated at output limit/i.test(lower)
  ) {
    return "schema_malformed";
  }
  if (/owner confirmation|authorization|spending|budget|ceiling reached|401|403/i.test(lower)) {
    return "spending_authorization_denied";
  }
  if (/deepseek_api_key|not configured|model.*not found|invalid_api_key/i.test(lower)) {
    return "model_unavailable";
  }
  if (/permanent anime style lock|style_drift|copyright_copy|generic_backdrop/i.test(lower)) {
    return "style_drift";
  }
  if (/duration|unnatural.*speed|wpm|too long|overflow/i.test(lower)) {
    return "duration_overflow";
  }
  if (/pre-storyboard|script quality|repetition|bloated intro/i.test(lower)) {
    return "script_quality_defect";
  }
  if (/valid json|schema validation|max_tokens|malformed json|finish_reason=length|truncated/i.test(lower)) {
    return "schema_malformed";
  }
  if (
    err instanceof ProviderError &&
    (err.code === "TIMEOUT" ||
      err.code === "NETWORK_ERROR" ||
      err.code === "RATE_LIMITED" ||
      err.code === "UPSTREAM_UNAVAILABLE")
  ) {
    return "provider_transient";
  }
  if (/timeout|network|econnreset|502|503|504|429/i.test(lower)) {
    return "provider_transient";
  }
  return "unknown_error";
}

/**
 * Computes a distinct mutated recovery strategy for the given failure category & attempt number.
 * Never mutates the fixed primary DeepSeek model or switches providers.
 */
export function buildRecoveryStrategy(
  category: BrainFailureCategory,
  attemptNumber: number
): RecoveryStrategyPlan {
  switch (category) {
    case "duration_overflow":
      return {
        category,
        recoverable: true,
        strategyMutationId: `condense_dialogue_and_rebalance_attempt_${attemptNumber}`,
        mutatedParameters: {
          temperatureDelta: -0.15 * attemptNumber,
          tightenConstraintsPrompt:
            "RECOVERY MUTATION: Condense dialogue semantically by 20% while keeping core thesis & facts intact; NEVER speed up spoken WPM.",
          backoffDelayMs: 0,
          increaseMaxTokensBy: 0,
        },
        preservesCompletedAssets: true,
        avoidsPaidRegenerationOfCompletedWork: true,
        explanation: "Condensing dialogue phrasing and rebalancing scene timing beats.",
      };
    case "style_drift":
      return {
        category,
        recoverable: true,
        strategyMutationId: `reinforce_permanent_style_lock_attempt_${attemptNumber}`,
        mutatedParameters: {
          temperatureDelta: -0.2 * attemptNumber,
          tightenConstraintsPrompt:
            "RECOVERY MUTATION: Enforce Permanent Anime Style Lock explicitly in every scene promptVisual; strip all cross-genre, 3D/photoreal, observatory, and copyrighted references.",
          backoffDelayMs: 0,
          increaseMaxTokensBy: 0,
        },
        preservesCompletedAssets: true,
        avoidsPaidRegenerationOfCompletedWork: true,
        explanation: "Tightening Permanent Anime Style Lock directives and lowering temperature.",
      };
    case "script_quality_defect":
      return {
        category,
        recoverable: true,
        strategyMutationId: `targeted_critic_rewrite_attempt_${attemptNumber}`,
        mutatedParameters: {
          temperatureDelta: -0.15 * attemptNumber,
          tightenConstraintsPrompt:
            "RECOVERY MUTATION: Resolve every deterministic Script Quality Validator defect (immediate hook, zero duplicates, grounded conclusion).",
          backoffDelayMs: 0,
          increaseMaxTokensBy: 0,
        },
        preservesCompletedAssets: true,
        avoidsPaidRegenerationOfCompletedWork: true,
        explanation: "Applying targeted editorial rewrite with lowered temperature.",
      };
    case "schema_malformed":
      return {
        category,
        recoverable: true,
        strategyMutationId: `strict_json_headroom_attempt_${attemptNumber}`,
        mutatedParameters: {
          temperatureDelta: -0.2 * attemptNumber,
          tightenConstraintsPrompt:
            "RECOVERY MUTATION: Keep internal reasoning brief and emit STRICT minified JSON matching every required schema field with zero markdown fences or trailing prose.",
          backoffDelayMs: 0,
          increaseMaxTokensBy: 4096 * attemptNumber,
        },
        preservesCompletedAssets: true,
        avoidsPaidRegenerationOfCompletedWork: true,
        explanation: "Lowering temperature and increasing output token headroom for strict JSON.",
      };
    case "provider_transient":
      return {
        category,
        recoverable: true,
        strategyMutationId: `bounded_fixed_model_backoff_attempt_${attemptNumber}`,
        mutatedParameters: {
          temperatureDelta: 0,
          tightenConstraintsPrompt:
            "RECOVERY MUTATION: Retry same fixed DeepSeek model after bounded backoff (zero fallback to alternative models/providers).",
          backoffDelayMs: Math.min(4000, 400 * Math.pow(2, attemptNumber - 1)),
          increaseMaxTokensBy: 0,
        },
        preservesCompletedAssets: true,
        avoidsPaidRegenerationOfCompletedWork: true,
        explanation: "Transient upstream/network error — retrying same fixed model after bounded backoff.",
      };
    case "model_unavailable":
    case "protected_control_violation":
    case "spending_authorization_denied":
    case "unknown_error":
    default:
      return {
        category,
        recoverable: false,
        strategyMutationId: `halt_${category}`,
        mutatedParameters: {
          temperatureDelta: 0,
          tightenConstraintsPrompt: "",
          backoffDelayMs: 0,
          increaseMaxTokensBy: 0,
        },
        preservesCompletedAssets: true,
        avoidsPaidRegenerationOfCompletedWork: true,
        explanation: `Non-recoverable failure '${category}': halting cleanly while preserving all completed assets and audit logs.`,
      };
  }
}

/**
 * Executes an operation under Autonomous Bounded Recovery:
 *   - Diagnoses each error
 *   - Requires a NEW mutated strategy on every retry (rejects identical blind retries)
 *   - Stops cleanly on non-recoverable errors or once `maxAttempts` is reached
 *   - Always preserves `preservedCompletedAssetIds` untouched
 */
export async function executeWithAutonomousBoundedRecovery<T>(params: {
  maxAttempts?: number;
  preservedCompletedAssetIds?: string[];
  sleepFn?: (ms: number) => Promise<void>;
  operation: (context: {
    attempt: number;
    activeStrategy: RecoveryStrategyPlan | null;
  }) => Promise<T>;
}): Promise<BoundedRecoveryResult<T>> {
  const maxAttempts = Math.max(1, Math.min(4, params.maxAttempts ?? 3));
  const preservedCompletedAssetIds = [...(params.preservedCompletedAssetIds ?? [])];
  const sleep =
    params.sleepFn ??
    ((ms: number) =>
      ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve());

  const attempts: RecoveryAttemptRecord[] = [];
  const usedStrategyIds = new Set<string>();
  let activeStrategy: RecoveryStrategyPlan | null = null;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const value = await params.operation({ attempt, activeStrategy });
      if (attempt > 1 && activeStrategy) {
        attempts.push({
          attempt,
          category: activeStrategy.category,
          strategyMutationId: activeStrategy.strategyMutationId,
          errorMessage: "",
          outcome: "recovered",
          timestamp: new Date().toISOString(),
        });
      }
      return {
        recovered: true,
        value,
        attemptsUsed: attempt,
        maxAttempts,
        preservedCompletedAssetIds,
        attempts,
        finalError: null,
      };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      const category = diagnoseFailureCause(err);
      const nextStrategy = buildRecoveryStrategy(category, attempt);

      if (!nextStrategy.recoverable) {
        attempts.push({
          attempt,
          category,
          strategyMutationId: nextStrategy.strategyMutationId,
          errorMessage: lastError.message,
          outcome: "halted_non_recoverable",
          timestamp: new Date().toISOString(),
        });
        break;
      }

      if (attempt >= maxAttempts) {
        attempts.push({
          attempt,
          category,
          strategyMutationId: nextStrategy.strategyMutationId,
          errorMessage: lastError.message,
          outcome: "halted_max_attempts",
          timestamp: new Date().toISOString(),
        });
        break;
      }

      if (usedStrategyIds.has(nextStrategy.strategyMutationId)) {
        attempts.push({
          attempt,
          category,
          strategyMutationId: nextStrategy.strategyMutationId,
          errorMessage: lastError.message,
          outcome: "halted_duplicate_strategy",
          timestamp: new Date().toISOString(),
        });
        break;
      }

      usedStrategyIds.add(nextStrategy.strategyMutationId);
      attempts.push({
        attempt,
        category,
        strategyMutationId: nextStrategy.strategyMutationId,
        errorMessage: lastError.message,
        outcome: "retrying_with_mutated_strategy",
        timestamp: new Date().toISOString(),
      });

      if (nextStrategy.mutatedParameters.backoffDelayMs > 0) {
        await sleep(nextStrategy.mutatedParameters.backoffDelayMs);
      }
      activeStrategy = nextStrategy;
    }
  }

  return {
    recovered: false,
    value: null,
    attemptsUsed: attempts.length,
    maxAttempts,
    preservedCompletedAssetIds,
    attempts,
    finalError: lastError,
  };
}
