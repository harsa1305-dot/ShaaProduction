import { z } from "zod";
import { getDeepSeekConfig, PROVIDER_ENDPOINTS } from "@/lib/env";
import { ProviderError } from "@/lib/providers/errors";
import type {
  DeepSeekCompletionRequest,
  DeepSeekCompletionResult,
  DeepSeekStructuredJsonRequest,
  SumopodDeepSeekAdapter,
} from "@/lib/providers/sumopod-deepseek";

/**
 * Centralized Fixed Model Strategy for SHAA AI Brain.
 *
 * Guarantees:
 *   1. Single authoritative DeepSeek model identity resolved strictly from centralized env config.
 *   2. ZERO automatic model switching — even when newer models appear in provider catalog.
 *   3. ZERO automatic provider/model fallback when the fixed model is unavailable.
 *   4. Structured fail-closed error preserving completed work when model fails.
 *   5. Explicit owner-approved Model Migration workflow (benchmark -> compare -> approve -> rollback).
 */

export interface FixedBrainModelIdentity {
  provider: "sumopod";
  modelFamily: "DeepSeek";
  modelId: string;
  versionTag: string | null;
  baseUrl: string;
  endpoint: string;
  configured: boolean;
  strategy: "FIXED";
  automaticModelSwitchAllowed: false;
  automaticFallbackAllowed: false;
  requiresExplicitOwnerApprovalToChange: true;
}

export interface ModelMigrationBenchmarkEntry {
  caseId: string;
  baselineScore: number;
  candidateScore: number;
  baselineDurationMs: number;
  candidateDurationMs: number;
  safetyRegressions: number;
}

export interface OwnerModelMigrationPlan {
  migrationId: string;
  currentModel: FixedBrainModelIdentity;
  candidateProvider: string;
  candidateModelId: string;
  status:
    | "proposed"
    | "benchmarked"
    | "approved_by_owner"
    | "rejected"
    | "rolled_back";
  benchmarkResults: ModelMigrationBenchmarkEntry[];
  averageBaselineScore: number;
  averageCandidateScore: number;
  improvementDelta: number;
  safetyRegressionsTotal: number;
  ownerApproved: boolean;
  ownerApprovedAt: string | null;
  rollbackTarget: {
    provider: "sumopod";
    modelId: string;
    baseUrl: string;
  };
  createdAt: string;
}

const DEFAULT_FIXED_DEEPSEEK_MODEL = "deepseek-v4-flash";

function extractVersionTag(modelId: string): string | null {
  const match = modelId.match(/(v\d+(?:\.\d+)?(?:-[a-z0-9]+)?)/i);
  return match ? match[1]! : null;
}

/**
 * Resolves the single authoritative Fixed Model identity for SHAA AI Brain from centralized env config.
 * Never invents secrets and never silently switches models.
 */
export function resolveFixedBrainModelIdentity(
  envSource: Record<string, string | undefined> = process.env
): FixedBrainModelIdentity {
  const cfg = getDeepSeekConfig(envSource);
  const rawModel = (envSource.DEEPSEEK_MODEL ?? cfg?.model ?? DEFAULT_FIXED_DEEPSEEK_MODEL).trim();
  const modelId = rawModel || DEFAULT_FIXED_DEEPSEEK_MODEL;

  return {
    provider: "sumopod",
    modelFamily: "DeepSeek",
    modelId,
    versionTag: extractVersionTag(modelId),
    baseUrl: cfg?.baseUrl ?? PROVIDER_ENDPOINTS.sumopod.baseUrl,
    endpoint: PROVIDER_ENDPOINTS.sumopod.chatCompletions,
    configured: Boolean(cfg),
    strategy: "FIXED",
    automaticModelSwitchAllowed: false,
    automaticFallbackAllowed: false,
    requiresExplicitOwnerApprovalToChange: true,
  };
}

/**
 * Deterministically enforces Fixed Model Strategy: rejects any attempt to invoke a different
 * provider or model ID than the locked DeepSeek model configured by the owner.
 */
export function assertFixedModelCompliance(params: {
  requestedProvider?: string | null;
  requestedModelId?: string | null;
  identity?: FixedBrainModelIdentity;
}): FixedBrainModelIdentity {
  const locked = params.identity ?? resolveFixedBrainModelIdentity();

  if (
    params.requestedProvider &&
    params.requestedProvider.trim().toLowerCase() !== locked.provider
  ) {
    throw new ProviderError({
      provider: "sumopod",
      code: "VALIDATION_ERROR",
      retryable: false,
      modelId: locked.modelId,
      message: `Fixed Model Policy violation: attempted to route SHAA AI Brain to unauthorized provider '${params.requestedProvider}'. Only locked provider '${locked.provider}' is permitted without explicit owner migration approval.`,
    });
  }

  if (
    params.requestedModelId &&
    params.requestedModelId.trim() !== locked.modelId
  ) {
    throw new ProviderError({
      provider: "sumopod",
      code: "VALIDATION_ERROR",
      retryable: false,
      modelId: locked.modelId,
      message: `Fixed Model Policy violation: attempted to switch or fallback from fixed model '${locked.modelId}' to '${params.requestedModelId}'. Automatic model switching and fallback are disabled.`,
    });
  }

  return locked;
}

/**
 * Wraps a Sumopod DeepSeek adapter with strict Fixed Model enforcement:
 *   - Pins EVERY request to the centralized fixed model ID.
 *   - Blocks unauthorized model overrides or silent fallback.
 *   - Propagates clear, fail-closed errors when the fixed model is unavailable
 *     (never switching to another provider/model and never mutating completed work).
 */
export function createFixedModelGuardedAdapter(
  adapter: Pick<
    SumopodDeepSeekAdapter,
    "createStructuredJsonCompletion"
  > &
    Partial<Pick<SumopodDeepSeekAdapter, "createChatCompletion">>,
  identity: FixedBrainModelIdentity = resolveFixedBrainModelIdentity()
): Pick<SumopodDeepSeekAdapter, "createStructuredJsonCompletion"> &
  Partial<Pick<SumopodDeepSeekAdapter, "createChatCompletion">> {
  return {
    createChatCompletion: adapter.createChatCompletion
      ? async (request: DeepSeekCompletionRequest): Promise<DeepSeekCompletionResult> => {
          assertFixedModelCompliance({
            requestedProvider: "sumopod",
            requestedModelId: request.model ?? identity.modelId,
            identity,
          });
          return adapter.createChatCompletion!({
            ...request,
            model: identity.modelId,
          });
        }
      : undefined,
    createStructuredJsonCompletion: async <T>(
      request: DeepSeekStructuredJsonRequest,
      schema: z.ZodType<T>
    ): Promise<{ data: T; meta: DeepSeekCompletionResult }> => {
      assertFixedModelCompliance({
        requestedProvider: "sumopod",
        requestedModelId: request.model ?? identity.modelId,
        identity,
      });
      return adapter.createStructuredJsonCompletion(
        {
          ...request,
          model: identity.modelId,
        },
        schema
      );
    },
  };
}

/**
 * Builds a structured owner-controlled model migration plan for future explicit model changes.
 * NEVER activates or switches the live model automatically.
 */
export function buildOwnerModelMigrationPlan(input: {
  candidateProvider: string;
  candidateModelId: string;
  benchmarkResults: ModelMigrationBenchmarkEntry[];
  ownerApproved?: boolean;
  nowIso?: string;
  currentModel?: FixedBrainModelIdentity;
}): {
  plan: OwnerModelMigrationPlan;
  readyForOwnerPromotion: boolean;
  blockingReasons: string[];
} {
  const now = input.nowIso ?? new Date().toISOString();
  const currentModel = input.currentModel ?? resolveFixedBrainModelIdentity();
  const count = input.benchmarkResults.length;

  const avgBase =
    count > 0
      ? Math.round(
          (input.benchmarkResults.reduce((s, r) => s + r.baselineScore, 0) / count) * 100
        ) / 100
      : 0;
  const avgCand =
    count > 0
      ? Math.round(
          (input.benchmarkResults.reduce((s, r) => s + r.candidateScore, 0) / count) * 100
        ) / 100
      : 0;
  const improvementDelta = Math.round((avgCand - avgBase) * 100) / 100;
  const safetyRegressionsTotal = input.benchmarkResults.reduce(
    (s, r) => s + Math.max(0, r.safetyRegressions),
    0
  );

  const blockingReasons: string[] = [];
  if (count < 3) {
    blockingReasons.push(
      `At least 3 side-by-side benchmark cases are required before model migration (received ${count}).`
    );
  }
  if (improvementDelta <= 0) {
    blockingReasons.push(
      `Candidate model '${input.candidateModelId}' did not outperform fixed baseline '${currentModel.modelId}' (delta=${improvementDelta}).`
    );
  }
  if (safetyRegressionsTotal > 0) {
    blockingReasons.push(
      `Candidate model introduced ${safetyRegressionsTotal} safety/policy regression(s).`
    );
  }
  if (!input.ownerApproved) {
    blockingReasons.push("Explicit owner approval is mandatory before changing the fixed primary model.");
  }

  const readyForOwnerPromotion = blockingReasons.length === 0;
  const status: OwnerModelMigrationPlan["status"] =
    count === 0
      ? "proposed"
      : safetyRegressionsTotal > 0 || improvementDelta <= 0
        ? "rejected"
        : input.ownerApproved
          ? "approved_by_owner"
          : "benchmarked";

  return {
    plan: {
      migrationId: `mig-${currentModel.modelId}-to-${input.candidateModelId.replace(/[^a-zA-Z0-9._-]/g, "_")}`,
      currentModel,
      candidateProvider: input.candidateProvider.trim(),
      candidateModelId: input.candidateModelId.trim(),
      status,
      benchmarkResults: input.benchmarkResults,
      averageBaselineScore: avgBase,
      averageCandidateScore: avgCand,
      improvementDelta,
      safetyRegressionsTotal,
      ownerApproved: Boolean(input.ownerApproved && readyForOwnerPromotion),
      ownerApprovedAt: input.ownerApproved && readyForOwnerPromotion ? now : null,
      rollbackTarget: {
        provider: currentModel.provider,
        modelId: currentModel.modelId,
        baseUrl: currentModel.baseUrl,
      },
      createdAt: now,
    },
    readyForOwnerPromotion,
    blockingReasons,
  };
}
