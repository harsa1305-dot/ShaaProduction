import { z } from "zod";
import { getDeepSeekConfig, PROVIDER_ENDPOINTS } from "@/lib/env";
import { calculateDeepSeekTokenCostUsd } from "./cost-calculator";
import { mapHttpErrorToProviderError, ProviderError } from "./errors";
import { AI_SOCKET_TIMEOUT_MS } from "./timeout-policy";
import { executeWithRetry, type RetryPolicyOptions } from "./retry";

export type ChatRole = "system" | "user" | "assistant" | "tool";

export type DeepSeekReasoningEffort = "none" | "low" | "medium" | "high" | "max";

/**
 * Centralized output token budget configuration for Sumopod `deepseek-v4-flash`.
 *
 * `deepseek-v4-flash` is a thinking/reasoning model where `reasoning_content` (internal CoT)
 * and final `content` (JSON answer) SHARE the same `max_tokens` output budget.
 * Giving < 4,096 tokens routinely exhausts the budget inside reasoning before JSON emission.
 */
export const DEEPSEEK_OUTPUT_BUDGETS = {
  /** Safe gateway ceiling well within deepseek-v4-flash's capacity (32K-64K standard, 384K arch). */
  maxSafeOutputTokens: 32_768,
  /** Default output budget when caller omits maxTokens on structured JSON calls (reasoning + JSON). */
  defaultStructuredJsonMaxTokens: 8_192,
  /** Standard reasoning headroom reserved inside SHAA AI Brain multi-stage budgets. */
  brainStageReasoningHeadroomTokens: 4_096,
  /** Hard upper bound on automatic recovery retries when `finish_reason === "length"` (NEVER infinite). */
  maxTruncationRecoveryRetries: 1,
} as const;

const VALID_REASONING_EFFORTS = new Set<DeepSeekReasoningEffort>([
  "none",
  "low",
  "medium",
  "high",
  "max",
]);

/**
 * Computes a stage-calibrated `max_tokens` budget reserving headroom for BOTH
 * `reasoning_content` (chain-of-thought) and structured JSON output tokens.
 */
export function computeBrainStageMaxTokens(params: {
  baseJsonTokens: number;
  perSceneTokens?: number;
  sceneCount?: number;
  reasoningHeadroom?: number;
  maxCeiling?: number;
}): number {
  const ceiling = Math.min(
    DEEPSEEK_OUTPUT_BUDGETS.maxSafeOutputTokens,
    Math.max(2_048, Math.round(params.maxCeiling ?? DEEPSEEK_OUTPUT_BUDGETS.maxSafeOutputTokens))
  );
  const reasoning = Math.max(
    0,
    Math.round(params.reasoningHeadroom ?? DEEPSEEK_OUTPUT_BUDGETS.brainStageReasoningHeadroomTokens)
  );
  const sceneExtra =
    Math.max(0, Math.round(params.perSceneTokens ?? 0)) *
    Math.max(0, Math.round(params.sceneCount ?? 0));
  const raw = Math.round(params.baseJsonTokens) + sceneExtra + reasoning;
  return Math.max(2_048, Math.min(ceiling, raw));
}

function resolveOptionalEnvReasoningEffort(): DeepSeekReasoningEffort | undefined {
  const raw = (process.env.DEEPSEEK_REASONING_EFFORT ?? "").trim().toLowerCase();
  if (VALID_REASONING_EFFORTS.has(raw as DeepSeekReasoningEffort)) {
    return raw as DeepSeekReasoningEffort;
  }
  return undefined;
}

export interface DeepSeekToolFunctionSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface DeepSeekToolDefinition {
  type: "function";
  function: DeepSeekToolFunctionSpec;
}

export interface DeepSeekToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface DeepSeekChatMessage {
  role: ChatRole;
  content: string | null;
  tool_calls?: DeepSeekToolCall[];
  tool_call_id?: string;
  name?: string;
  reasoning_content?: string | null;
}

export interface DeepSeekCompletionRequest {
  messages: DeepSeekChatMessage[];
  /** Overrides configured DEEPSEEK_MODEL only if explicitly needed for testing. */
  model?: string;
  temperature?: number;
  /** Output token ceiling sent as `max_tokens` (proven Sumopod parameter; covers reasoning + content). */
  maxTokens?: number;
  /** Optional OpenAI-compatible `max_completion_tokens` alias (sent instead of `max_tokens` if set). */
  maxCompletionTokens?: number;
  /**
   * Optional reasoning depth control (`none` | `low` | `medium` | `high` | `max`).
   * Sent ONLY when explicitly provided (or via `DEEPSEEK_REASONING_EFFORT` env) so default
   * Sumopod gateway payloads remain 100% compatible without unverified extra fields.
   */
  reasoningEffort?: DeepSeekReasoningEffort;
  /** Request JSON object output from OpenAI-compatible chat completions endpoint. */
  responseFormatJson?: boolean;
  /** Optional OpenAI-compatible function calling tool definitions. */
  tools?: DeepSeekToolDefinition[];
  /** Tool selection policy when `tools` is supplied. */
  toolChoice?: "auto" | "none" | { type: "function"; function: { name: string } };
  /** Request timeout in ms (default 60_000). */
  timeoutMs?: number;
  retry?: RetryPolicyOptions;
}

export interface DeepSeekStructuredJsonRequest
  extends Omit<DeepSeekCompletionRequest, "responseFormatJson"> {
  /**
   * Bounded safe recovery retries when DeepSeek stops with `finish_reason === "length"`
   * (empty content after reasoning OR partial truncated JSON).
   * Hard-clamped strictly to `0..1` to prevent runaway/infinite retries.
   * Defaults to `0` on direct low-level adapter calls; enabled (`1`) in SHAA AI Brain & Creative pipeline.
   */
  maxTruncationRetries?: number;
  /** Maximum `max_tokens` ceiling used during a bounded truncation recovery attempt (default 32_768). */
  truncationRecoveryMaxTokensCeiling?: number;
}

export interface DeepSeekTokenUsage {
  promptTokens: number;
  cachedPromptTokens: number;
  completionTokens: number;
  /** Optional breakdown of internal reasoning tokens inside `completionTokens`, when reported by gateway. */
  reasoningTokens?: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface DeepSeekCompletionResult {
  id: string;
  model: string;
  content: string;
  reasoningContent: string | null;
  toolCalls: DeepSeekToolCall[];
  finishReason: string | null;
  usage: DeepSeekTokenUsage;
  durationMs: number;
}

export interface SumopodVerificationResult {
  ok: boolean;
  provider: "sumopod";
  baseUrl: string;
  configuredModel: string;
  configuredModelFound: boolean;
  totalModelsAvailable: number;
  matchingDeepSeekModels: string[];
  suggestedModelId: string | null;
  durationMs: number;
  error?: {
    code: string;
    message: string;
    httpStatus: number | null;
  };
}

export interface SumopodClientOptions {
  apiKey?: string;
  model?: string;
  fetchImpl?: typeof fetch;
}

interface RawOpenAIChatResponse {
  id?: string;
  model?: string;
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: Array<{
        id?: string;
        type?: string;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    reasoning_tokens?: number;
    prompt_cache_hit_tokens?: number;
    prompt_tokens_details?: {
      cached_tokens?: number;
    };
    completion_tokens_details?: {
      reasoning_tokens?: number;
    };
  };
}

interface RawModelsListResponse {
  data?: Array<{ id?: string; owned_by?: string }>;
}

/**
 * Extracts a clean JSON string from LLM responses that may wrap JSON in markdown fences.
 */
export function extractJsonString(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    return fenceMatch[1].trim();
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  const firstBracket = trimmed.indexOf("[");
  const lastBracket = trimmed.lastIndexOf("]");

  if (firstBrace !== -1 && lastBrace > firstBrace && (firstBracket === -1 || firstBrace < firstBracket)) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    return trimmed.slice(firstBracket, lastBracket + 1);
  }
  return trimmed;
}

/**
 * Builds a deterministic, cache-friendly system prompt prefix for SHAA Productions (Bagian 8).
 * Keeping the static studio constitution first maximizes KV/prefix cache hit rates on DeepSeek V4.1 Flash.
 */
export function buildStudioSystemPrefix(taskDirective: string): string {
  return [
    "You are the Primary AI Brain, Creative Director & Showrunner for SHAA Productions (Private AI Anime Production Studio — 'Ideas into Extraordinary Stories.').",
    "Core creative rules: 2D Japanese TV Anime quality ONLY — strictly NO 3D CGI, NO photorealistic look, NO hybrid 2D/3D anime, and NO static slideshow/Ken-Burns frames. Enforce the active Permanent Anime Style Lock specified in the Active Production Task strictly across story, storyboard, scene visuals, and framing (artistic direction ONLY — NEVER copy copyrighted characters, scenes, frames, or assets).",
    "Official studio mascots (immutable canonical visual & personality identities — NEVER alter hair, eyes, outfit, markings, or gender): NEOZ (male; cold, mysterious, sharp-tongued, protective through actions; black spiky hair, cropped red jacket over black fitted top, red neck tattoo, grey cargo pants, black boots), VARA (female; warm, gentle, mature, wise, expressive; long dark purple hair, purple flower hairpiece, black choker, white floral kimono-top with blue obi sash, black pants), YUJI (male; energetic, cheerful, mischievous, playful; silver spiky hair, bright blue eyes, black T-shirt with white sleeve stripes, grey joggers, sneakers).",
    "Group relationship rule (OWNER-APPROVED FINAL): Neoz, Vara, and Yuji are strictly platonic friends and teammates. ZERO romance, ZERO couple framing, ZERO flirting, ZERO romantic jealousy, ZERO love confessions, and ZERO romantic subtext between Neoz and Vara.",
    "Never invent unverified facts or citations for Informational content. Preserve the owner's chosen presenter, episode count, ending type, and dialogue language.",
    "",
    `Active Production Task:\n${taskDirective.trim()}`,
  ].join("\n");
}

/**
 * Compacts prior episode continuity into a concise structured brief instead of resending full raw transcripts.
 */
export function compactSeriesContinuity(params: {
  seriesTitle: string;
  genres: string[];
  endingType: "complete" | "open";
  dialogueLanguage: "id" | "en";
  previousEpisodeSummaries: string[];
  maxCharacters?: number;
}): string {
  const limit = params.maxCharacters ?? 2400;
  const header = [
    `Series: ${params.seriesTitle}`,
    `Genres: ${params.genres.join(", ")}`,
    `Ending Plan: ${params.endingType}`,
    `Dialogue Language (LOCKED): ${params.dialogueLanguage.toUpperCase()}`,
  ].join(" | ");

  if (params.previousEpisodeSummaries.length === 0) {
    return `${header}\nPrevious Episodes: None (Episode 1).`;
  }

  const lines = params.previousEpisodeSummaries.map(
    (summary, i) => `Ep ${i + 1}: ${summary.trim()}`
  );
  const body = lines.join("\n");
  const combined = `${header}\nContinuity Ledger:\n${body}`;
  return combined.length <= limit
    ? combined
    : `${combined.slice(0, limit - 32)}\n[...older details compacted]`;
}

export class SumopodDeepSeekAdapter {
  private readonly apiKey: string;
  private readonly defaultModel: string;
  private readonly fetchImpl: typeof fetch;
  public readonly baseUrl = PROVIDER_ENDPOINTS.sumopod.baseUrl;

  constructor(options: SumopodClientOptions = {}) {
    const envCfg = getDeepSeekConfig();
    const apiKey = (options.apiKey ?? envCfg?.apiKey ?? "").trim();
    const model = (options.model ?? envCfg?.model ?? "deepseek-v4-flash").trim();

    if (!apiKey) {
      throw new ProviderError({
        provider: "sumopod",
        code: "CONFIG_ERROR",
        retryable: false,
        message: "DEEPSEEK_API_KEY is not configured in environment variables.",
      });
    }

    this.apiKey = apiKey;
    this.defaultModel = model || "deepseek-v4-flash";
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /**
   * Non-billed connectivity & live model catalog verification (`GET /v1/models`).
   * Costs $0.00 — never invokes chat completion or consumes generation tokens.
   */
  async verifyConnection(timeoutMs = 15_000): Promise<SumopodVerificationResult> {
    const started = Date.now();
    const endpoint = PROVIDER_ENDPOINTS.sumopod.models;

    try {
      const response = await this.fetchImpl(endpoint, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      const bodyText = await response.text();
      const durationMs = Date.now() - started;

      if (!response.ok) {
        const mapped = mapHttpErrorToProviderError({
          provider: "sumopod",
          status: response.status,
          bodyText,
          endpoint,
          modelId: this.defaultModel,
          retryAfterHeader: response.headers.get("retry-after"),
        });
        return {
          ok: false,
          provider: "sumopod",
          baseUrl: this.baseUrl,
          configuredModel: this.defaultModel,
          configuredModelFound: false,
          totalModelsAvailable: 0,
          matchingDeepSeekModels: [],
          suggestedModelId: null,
          durationMs,
          error: {
            code: mapped.code,
            message: mapped.message,
            httpStatus: mapped.httpStatus ?? null,
          },
        };
      }

      const parsed = JSON.parse(bodyText) as RawModelsListResponse;
      const ids = (parsed.data ?? [])
        .map((entry) => entry.id)
        .filter((id): id is string => typeof id === "string" && id.length > 0);

      const matchingDeepSeekModels = ids
        .filter((id) => /deepseek/i.test(id))
        .sort((a, b) => a.localeCompare(b));

      const configuredModelFound = ids.includes(this.defaultModel);
      const flashCandidate =
        matchingDeepSeekModels.find((id) => /flash/i.test(id)) ??
        matchingDeepSeekModels[0] ??
        null;

      return {
        ok: true,
        provider: "sumopod",
        baseUrl: this.baseUrl,
        configuredModel: this.defaultModel,
        configuredModelFound,
        totalModelsAvailable: ids.length,
        matchingDeepSeekModels,
        suggestedModelId: configuredModelFound ? this.defaultModel : flashCandidate,
        durationMs,
      };
    } catch (err) {
      const durationMs = Date.now() - started;
      const isTimeout = err instanceof Error && err.name === "TimeoutError";
      const mapped = new ProviderError({
        provider: "sumopod",
        code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
        endpoint,
        modelId: this.defaultModel,
        message:
          err instanceof Error
            ? `Sumopod connection check failed: ${err.message}`
            : "Sumopod connection check failed due to a network error.",
        cause: err,
      });

      return {
        ok: false,
        provider: "sumopod",
        baseUrl: this.baseUrl,
        configuredModel: this.defaultModel,
        configuredModelFound: false,
        totalModelsAvailable: 0,
        matchingDeepSeekModels: [],
        suggestedModelId: null,
        durationMs,
        error: {
          code: mapped.code,
          message: mapped.message,
          httpStatus: null,
        },
      };
    }
  }

  /**
   * Executes a chat completion call via Sumopod OpenAI-compatible API with bounded retry.
   * Note: Only invoke for approved creative/planning steps — consumes Sumopod credits.
   */
  async createChatCompletion(
    request: DeepSeekCompletionRequest
  ): Promise<DeepSeekCompletionResult> {
    if (!request.messages || request.messages.length === 0) {
      throw new ProviderError({
        provider: "sumopod",
        code: "VALIDATION_ERROR",
        retryable: false,
        endpoint: PROVIDER_ENDPOINTS.sumopod.chatCompletions,
        message: "At least one chat message is required for DeepSeek completion.",
      });
    }

    const requestedModel = request.model?.trim();
    if (requestedModel && requestedModel !== this.defaultModel) {
      throw new ProviderError({
        provider: "sumopod",
        code: "VALIDATION_ERROR",
        retryable: false,
        endpoint: PROVIDER_ENDPOINTS.sumopod.chatCompletions,
        modelId: this.defaultModel,
        message: `Fixed Model Policy violation: cannot switch or fallback from configured DeepSeek model '${this.defaultModel}' to '${requestedModel}'.`,
      });
    }

    const model = this.defaultModel;
    const endpoint = PROVIDER_ENDPOINTS.sumopod.chatCompletions;
    const timeoutMs = request.timeoutMs ?? AI_SOCKET_TIMEOUT_MS.deepseekChat;
    const started = Date.now();

    const payload: Record<string, unknown> = {
      model,
      messages: request.messages,
      temperature: request.temperature ?? 0.7,
    };
    if (request.maxCompletionTokens !== undefined) {
      payload.max_completion_tokens = Math.max(
        1,
        Math.min(
          DEEPSEEK_OUTPUT_BUDGETS.maxSafeOutputTokens,
          Math.floor(request.maxCompletionTokens)
        )
      );
    } else if (request.maxTokens !== undefined) {
      payload.max_tokens = Math.max(
        1,
        Math.min(
          DEEPSEEK_OUTPUT_BUDGETS.maxSafeOutputTokens,
          Math.floor(request.maxTokens)
        )
      );
    }
    const effectiveReasoningEffort =
      request.reasoningEffort ?? resolveOptionalEnvReasoningEffort();
    if (effectiveReasoningEffort && VALID_REASONING_EFFORTS.has(effectiveReasoningEffort)) {
      payload.reasoning_effort = effectiveReasoningEffort;
    }
    if (request.responseFormatJson) {
      payload.response_format = { type: "json_object" };
    }
    if (request.tools && request.tools.length > 0) {
      payload.tools = request.tools;
      payload.tool_choice = request.toolChoice ?? "auto";
    }

    return executeWithRetry(async () => {
      let response: Response;
      try {
        response = await this.fetchImpl(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const isTimeout = err instanceof Error && err.name === "TimeoutError";
        throw new ProviderError({
          provider: "sumopod",
          code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
          endpoint,
          modelId: model,
          retryable: true,
          message:
            err instanceof Error
              ? `Sumopod network failure: ${err.message}`
              : "Sumopod network failure",
          cause: err,
        });
      }

      const bodyText = await response.text();
      if (!response.ok) {
        throw mapHttpErrorToProviderError({
          provider: "sumopod",
          status: response.status,
          bodyText,
          endpoint,
          modelId: model,
          retryAfterHeader: response.headers.get("retry-after"),
        });
      }

      let raw: RawOpenAIChatResponse;
      try {
        raw = JSON.parse(bodyText) as RawOpenAIChatResponse;
      } catch (err) {
        throw new ProviderError({
          provider: "sumopod",
          code: "UPSTREAM_UNAVAILABLE",
          httpStatus: response.status,
          retryable: true,
          endpoint,
          modelId: model,
          message: "Sumopod returned malformed JSON in chat completion response.",
          cause: err,
        });
      }

      const choice = raw.choices?.[0];
      const content = choice?.message?.content ?? "";
      const reasoningContent = choice?.message?.reasoning_content ?? null;
      const toolCalls: DeepSeekToolCall[] = Array.isArray(choice?.message?.tool_calls)
        ? choice.message.tool_calls
            .filter(
              (tc) =>
                typeof tc?.id === "string" &&
                typeof tc?.function?.name === "string" &&
                tc.function.name.trim().length > 0
            )
            .map((tc) => ({
              id: tc.id!,
              type: "function" as const,
              function: {
                name: tc.function!.name!.trim(),
                arguments:
                  typeof tc.function?.arguments === "string" ? tc.function.arguments : "{}",
              },
            }))
        : [];

      const promptTokens = raw.usage?.prompt_tokens ?? 0;
      const cachedPromptTokens =
        raw.usage?.prompt_cache_hit_tokens ??
        raw.usage?.prompt_tokens_details?.cached_tokens ??
        0;
      const completionTokens = raw.usage?.completion_tokens ?? 0;
      const reasoningTokens =
        raw.usage?.completion_tokens_details?.reasoning_tokens ??
        raw.usage?.reasoning_tokens;
      const totalTokens = raw.usage?.total_tokens ?? promptTokens + completionTokens;

      const estimatedCostUsd = calculateDeepSeekTokenCostUsd({
        promptTokens,
        cachedPromptTokens,
        completionTokens,
      });

      return {
        id: raw.id ?? `sumopod_${Date.now()}`,
        model: raw.model ?? model,
        content,
        reasoningContent,
        toolCalls,
        finishReason: choice?.finish_reason ?? null,
        usage: {
          promptTokens,
          cachedPromptTokens,
          completionTokens,
          ...(typeof reasoningTokens === "number" ? { reasoningTokens } : {}),
          totalTokens,
          estimatedCostUsd,
        },
        durationMs: Date.now() - started,
      };
    }, request.retry);
  }

  /**
   * Requests a JSON object completion and validates it strictly against a Zod schema.
   *
   * Truncation & Reasoning Safety Guarantees:
   *   1. Reserves sufficient default output budget (`defaultStructuredJsonMaxTokens = 8192`)
   *      when caller omits `maxTokens`/`maxCompletionTokens`.
   *   2. Strictly checks `finishReason === "length"` BEFORE parsing — NEVER accepts or saves
   *      partial/truncated JSON as valid!
   *   3. Supports at most 1 bounded safe recovery retry (`maxTruncationRetries`, hard-clamped `0..1`)
   *      with expanded output token budget and concise reasoning reminder on the exact same
   *      fixed model (ZERO fallback to another model/provider, ZERO infinite retry).
   *   4. Aggregates token usage and USD cost across attempts when bounded recovery runs.
   */
  async createStructuredJsonCompletion<T>(
    request: DeepSeekStructuredJsonRequest,
    schema: z.ZodType<T>
  ): Promise<{ data: T; meta: DeepSeekCompletionResult }> {
    const {
      maxTruncationRetries: rawRetries,
      truncationRecoveryMaxTokensCeiling,
      ...baseRequest
    } = request;

    const maxTruncationRetries = Math.max(
      0,
      Math.min(
        DEEPSEEK_OUTPUT_BUDGETS.maxTruncationRecoveryRetries,
        Math.floor(rawRetries ?? 0)
      )
    );
    const recoveryCeiling = Math.min(
      DEEPSEEK_OUTPUT_BUDGETS.maxSafeOutputTokens,
      Math.max(
        4_096,
        Math.floor(
          truncationRecoveryMaxTokensCeiling ?? DEEPSEEK_OUTPUT_BUDGETS.maxSafeOutputTokens
        )
      )
    );

    const useCompletionTokensAlias = baseRequest.maxCompletionTokens !== undefined;
    let activeBudget = useCompletionTokensAlias
      ? Math.max(1, Math.floor(baseRequest.maxCompletionTokens!))
      : baseRequest.maxTokens !== undefined
        ? Math.max(1, Math.floor(baseRequest.maxTokens))
        : DEEPSEEK_OUTPUT_BUDGETS.defaultStructuredJsonMaxTokens;

    let totalPromptTokens = 0;
    let totalCachedPromptTokens = 0;
    let totalCompletionTokens = 0;
    let totalReasoningTokens = 0;
    let hasReasoningTokens = false;
    let totalTokens = 0;
    let totalEstimatedCostUsd = 0;
    let totalDurationMs = 0;

    for (let attempt = 0; attempt <= maxTruncationRetries; attempt += 1) {
      const attemptMessages: DeepSeekChatMessage[] =
        attempt === 0
          ? baseRequest.messages
          : [
              ...baseRequest.messages,
              {
                role: "user",
                content:
                  "RECOVERY DIRECTIVE: Your previous response hit the output token limit (finish_reason=length). Keep internal reasoning brief and focused, then immediately output ONLY the complete, valid, minified JSON object conforming strictly to the required schema.",
              },
            ];

      const result = await this.createChatCompletion({
        ...baseRequest,
        messages: attemptMessages,
        ...(useCompletionTokensAlias
          ? { maxCompletionTokens: activeBudget, maxTokens: undefined }
          : { maxTokens: activeBudget, maxCompletionTokens: undefined }),
        responseFormatJson: true,
      });

      totalPromptTokens += result.usage.promptTokens;
      totalCachedPromptTokens += result.usage.cachedPromptTokens;
      totalCompletionTokens += result.usage.completionTokens;
      if (typeof result.usage.reasoningTokens === "number") {
        totalReasoningTokens += result.usage.reasoningTokens;
        hasReasoningTokens = true;
      }
      totalTokens += result.usage.totalTokens;
      totalEstimatedCostUsd += result.usage.estimatedCostUsd;
      totalDurationMs += result.durationMs;

      const aggregatedMeta: DeepSeekCompletionResult = {
        ...result,
        durationMs: totalDurationMs,
        usage: {
          promptTokens: totalPromptTokens,
          cachedPromptTokens: totalCachedPromptTokens,
          completionTokens: totalCompletionTokens,
          ...(hasReasoningTokens ? { reasoningTokens: totalReasoningTokens } : {}),
          totalTokens,
          estimatedCostUsd: Math.round(totalEstimatedCostUsd * 1_000_000) / 1_000_000,
        },
      };

      // HARD TRUNCATION GUARD: NEVER parse or accept output when finish_reason === "length"!
      if (result.finishReason === "length") {
        const isEmptyContent = !result.content.trim();
        const canRetryWithExpandedBudget =
          attempt < maxTruncationRetries && activeBudget < recoveryCeiling;

        if (canRetryWithExpandedBudget) {
          activeBudget = Math.min(
            recoveryCeiling,
            Math.max(activeBudget * 2, activeBudget + 4_096)
          );
          continue;
        }

        const diagSuffix = `requested_max_tokens=${activeBudget}, completion_tokens=${result.usage.completionTokens}${
          typeof result.usage.reasoningTokens === "number"
            ? `, reasoning_tokens=${result.usage.reasoningTokens}`
            : ""
        }, attempts=${attempt + 1}`;

        throw new ProviderError({
          provider: "sumopod",
          code: "VALIDATION_ERROR",
          upstreamCode: "FINISH_REASON_LENGTH",
          responseOrigin: "provider_gateway",
          retryable: false,
          endpoint: PROVIDER_ENDPOINTS.sumopod.chatCompletions,
          modelId: result.model,
          durationMs: totalDurationMs,
          message: isEmptyContent
            ? `DeepSeek response hit max_tokens before emitting JSON content (finish_reason=length; reasoning tokens exhausted output budget; ${diagSuffix}).`
            : `DeepSeek JSON response was truncated at output limit and rejected safely (finish_reason=length; partial JSON discarded; ${diagSuffix}).`,
        });
      }

      if (!result.content.trim()) {
        throw new ProviderError({
          provider: "sumopod",
          code: "VALIDATION_ERROR",
          upstreamCode: "EMPTY_JSON_CONTENT",
          responseOrigin: "provider_gateway",
          retryable: false,
          endpoint: PROVIDER_ENDPOINTS.sumopod.chatCompletions,
          modelId: result.model,
          durationMs: totalDurationMs,
          message: `DeepSeek returned empty content in json_object mode (finish_reason=${result.finishReason ?? "unknown"}; completion_tokens=${result.usage.completionTokens}).`,
        });
      }

      const jsonString = extractJsonString(result.content);
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(jsonString);
      } catch (err) {
        throw new ProviderError({
          provider: "sumopod",
          code: "VALIDATION_ERROR",
          upstreamCode: "INVALID_JSON_SYNTAX",
          responseOrigin: "provider_gateway",
          retryable: false,
          endpoint: PROVIDER_ENDPOINTS.sumopod.chatCompletions,
          modelId: result.model,
          durationMs: totalDurationMs,
          message: "DeepSeek response did not contain valid JSON.",
          cause: err,
        });
      }

      const validated = schema.safeParse(parsedJson);
      if (!validated.success) {
        throw new ProviderError({
          provider: "sumopod",
          code: "VALIDATION_ERROR",
          upstreamCode: "SCHEMA_VALIDATION_FAILED",
          responseOrigin: "shaa_validation",
          retryable: false,
          endpoint: PROVIDER_ENDPOINTS.sumopod.chatCompletions,
          modelId: result.model,
          durationMs: totalDurationMs,
          message: `DeepSeek structured JSON failed schema validation: ${validated.error.issues
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; ")}`,
        });
      }

      return {
        data: validated.data,
        meta: aggregatedMeta,
      };
    }

    throw new ProviderError({
      provider: "sumopod",
      code: "VALIDATION_ERROR",
      upstreamCode: "FINISH_REASON_LENGTH",
      responseOrigin: "provider_gateway",
      retryable: false,
      endpoint: PROVIDER_ENDPOINTS.sumopod.chatCompletions,
      modelId: this.defaultModel,
      durationMs: totalDurationMs,
      message:
        "DeepSeek response hit max_tokens before emitting complete valid JSON (finish_reason=length).",
    });
  }
}

export function createSumopodAdapter(
  options?: SumopodClientOptions
): SumopodDeepSeekAdapter {
  return new SumopodDeepSeekAdapter(options);
}
