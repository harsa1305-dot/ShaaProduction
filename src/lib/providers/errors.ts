import { sanitizeSecrets } from "@/lib/env";

export type ProviderName = "sumopod" | "kiosapi" | "kiosapi_id" | "supabase" | "ffmpeg";

export type ProviderErrorCode =
  | "CONFIG_ERROR"
  | "AUTH_ERROR"
  | "TOKEN_GROUP_MISMATCH"
  | "MODEL_NOT_FOUND"
  | "VALIDATION_ERROR"
  | "RATE_LIMITED"
  | "INSUFFICIENT_BALANCE"
  | "PAYMENT_REQUIRED"
  | "SPEND_CAP_REACHED"
  | "MODERATION_BLOCKED"
  | "EXPIRED_ASSET"
  | "UPSTREAM_UNAVAILABLE"
  | "TIMEOUT"
  | "INSUFFICIENT_RESOURCES"
  | "LEASE_LOST"
  | "TASK_NOT_READY"
  | "TASK_FAILED"
  | "NETWORK_ERROR"
  | "UNSUPPORTED_CAPABILITY"
  | "UNKNOWN_ERROR";

export interface ProviderErrorOptions {
  provider: ProviderName;
  code: ProviderErrorCode;
  message: string;
  httpStatus?: number;
  retryable?: boolean;
  retryAfterMs?: number;
  endpoint?: string;
  modelId?: string;
  upstreamCode?: string;
  cause?: unknown;
}

/**
 * Credential-safe structured error for all external AI & media providers.
 * Always redacts API keys / bearer tokens from messages before storing or throwing.
 */
export class ProviderError extends Error {
  public readonly provider: ProviderName;
  public readonly code: ProviderErrorCode;
  public readonly httpStatus?: number;
  public readonly retryable: boolean;
  public readonly retryAfterMs?: number;
  public readonly endpoint?: string;
  public readonly modelId?: string;
  public readonly upstreamCode?: string;

  constructor(options: ProviderErrorOptions) {
    super(sanitizeSecrets(options.message), { cause: options.cause });
    this.name = "ProviderError";
    this.provider = options.provider;
    this.code = options.code;
    this.httpStatus = options.httpStatus;
    this.retryable = options.retryable ?? isRetryableErrorCode(options.code);
    this.retryAfterMs = options.retryAfterMs;
    this.endpoint = options.endpoint;
    this.modelId = options.modelId;
    this.upstreamCode = options.upstreamCode;
  }

  toSafeJSON() {
    return {
      name: this.name,
      provider: this.provider,
      code: this.code,
      message: this.message,
      httpStatus: this.httpStatus ?? null,
      retryable: this.retryable,
      retryAfterMs: this.retryAfterMs ?? null,
      endpoint: this.endpoint ?? null,
      modelId: this.modelId ?? null,
      upstreamCode: this.upstreamCode ?? null,
    };
  }
}

export function isRetryableErrorCode(code: ProviderErrorCode): boolean {
  return (
    code === "RATE_LIMITED" ||
    code === "UPSTREAM_UNAVAILABLE" ||
    code === "TIMEOUT" ||
    code === "NETWORK_ERROR"
  );
}

/**
 * Parses `Retry-After` HTTP header (seconds or HTTP-date) into milliseconds.
 */
export function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.round(seconds * 1000), 60_000);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    const delta = dateMs - Date.now();
    return delta > 0 ? Math.min(delta, 60_000) : 0;
  }
  return undefined;
}

/**
 * Maps an HTTP error response from Sumopod or KiosAPI into a structured ProviderError.
 */
export function mapHttpErrorToProviderError(params: {
  provider: ProviderName;
  status: number;
  bodyText: string;
  endpoint: string;
  modelId?: string;
  retryAfterHeader?: string | null;
}): ProviderError {
  const { provider, status, bodyText, endpoint, modelId, retryAfterHeader } = params;

  let extractedMessage = bodyText.trim();
  let upstreamCode: string | undefined;

  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: string; code?: string | number; type?: string } | string;
      message?: string;
      detail?: string;
    };
    if (typeof parsed.error === "string") {
      extractedMessage = parsed.error;
    } else if (parsed.error && typeof parsed.error === "object") {
      extractedMessage = parsed.error.message || extractedMessage;
      upstreamCode =
        parsed.error.code !== undefined
          ? String(parsed.error.code)
          : parsed.error.type;
    } else if (parsed.message) {
      extractedMessage = parsed.message;
    } else if (parsed.detail) {
      extractedMessage = parsed.detail;
    }
  } catch {
    // Keep raw text snippet
  }

  const sanitizedMsg = sanitizeSecrets(
    extractedMessage.slice(0, 500) || `HTTP ${status} error from ${provider}`
  );
  const lower = sanitizedMsg.toLowerCase();
  const codeLower = (upstreamCode ?? "").toLowerCase();

  if (status === 401 || codeLower === "authentication_error") {
    return new ProviderError({
      provider,
      code: "AUTH_ERROR",
      httpStatus: status,
      retryable: false,
      endpoint,
      modelId,
      upstreamCode,
      message: `${provider} authentication failed (401): ${sanitizedMsg}`,
    });
  }

  // Distinguish spend_cap / key_budget from true account balance exhaustion
  if (
    codeLower === "spend_cap_reached" ||
    codeLower === "key_budget_reached" ||
    lower.includes("spend_cap_reached") ||
    lower.includes("key_budget_reached")
  ) {
    return new ProviderError({
      provider,
      code: "SPEND_CAP_REACHED",
      httpStatus: status,
      retryable: false,
      endpoint,
      modelId,
      upstreamCode,
      message: `${provider} spend cap or key budget reached (${status}): ${sanitizedMsg}`,
    });
  }

  // Official insufficient balance / exhausted credit signals ONLY.
  // NEVER blindly treat any HTTP 402 as insufficient balance without verifying the official
  // provider error code or balance/quota exhaustion reason.
  const hasOfficialBalanceExhaustedCode =
    codeLower === "insufficient_balance" ||
    codeLower === "insufficient_quota" ||
    codeLower === "insufficient_user_quota" ||
    codeLower === "insufficient_credit" ||
    codeLower === "balance_exhausted";

  const hasOfficialBalanceExhaustedMessage =
    lower.includes("insufficient_balance") ||
    lower.includes("insufficient balance") ||
    lower.includes("insufficient_quota") ||
    lower.includes("insufficient_user_quota") ||
    lower.includes("insufficient quota") ||
    lower.includes("insufficient credit") ||
    lower.includes("not enough balance") ||
    lower.includes("balance exhausted") ||
    lower.includes("credits exhausted") ||
    lower.includes("quota is not enough") ||
    lower.includes("saldo tidak cukup") ||
    lower.includes("saldo tidak mencukupi");

  if (hasOfficialBalanceExhaustedCode || hasOfficialBalanceExhaustedMessage) {
    return new ProviderError({
      provider,
      code: "INSUFFICIENT_BALANCE",
      httpStatus: status,
      retryable: false,
      endpoint,
      modelId,
      upstreamCode,
      message: `${provider} balance or quota exhausted (${status}): ${sanitizedMsg}`,
    });
  }

  // Non-balance HTTP 402 (e.g., card verification, billing hold, invoice/plan issue):
  // explicitly mapped to PAYMENT_REQUIRED so it NEVER triggers insufficient-balance fallback.
  if (status === 402) {
    return new ProviderError({
      provider,
      code: "PAYMENT_REQUIRED",
      httpStatus: status,
      retryable: false,
      endpoint,
      modelId,
      upstreamCode,
      message: `${provider} payment required without insufficient balance signal (402): ${sanitizedMsg}`,
    });
  }

  if (
    status === 422 &&
    (codeLower === "prompt_blocked" ||
      codeLower === "output_blocked" ||
      codeLower === "generation_refused" ||
      lower.includes("blocked") ||
      lower.includes("moderation") ||
      lower.includes("safety"))
  ) {
    return new ProviderError({
      provider,
      code: "MODERATION_BLOCKED",
      httpStatus: status,
      retryable: false,
      endpoint,
      modelId,
      upstreamCode,
      message: `${provider} moderation/safety block (${status}): ${sanitizedMsg}`,
    });
  }

  if (status === 410) {
    return new ProviderError({
      provider,
      code: "EXPIRED_ASSET",
      httpStatus: status,
      retryable: false,
      endpoint,
      modelId,
      upstreamCode,
      message: `${provider} generated asset has expired and been pruned (410): ${sanitizedMsg}`,
    });
  }

  if (
    status === 403 ||
    codeLower === "account_suspended" ||
    codeLower === "model_disabled" ||
    lower.includes("group") ||
    lower.includes("no channel") ||
    lower.includes("not allowed for this token") ||
    lower.includes("no access to model")
  ) {
    return new ProviderError({
      provider,
      code: "TOKEN_GROUP_MISMATCH",
      httpStatus: status,
      retryable: false,
      endpoint,
      modelId,
      upstreamCode,
      message: `${provider} token permission/group mismatch (${status}): ${sanitizedMsg}`,
    });
  }

  if (
    status === 404 ||
    codeLower === "model_not_found" ||
    lower.includes("model_not_found") ||
    lower.includes("does not exist")
  ) {
    return new ProviderError({
      provider,
      code: "MODEL_NOT_FOUND",
      httpStatus: status,
      retryable: false,
      endpoint,
      modelId,
      upstreamCode,
      message: `${provider} route or model not found (${status}): ${sanitizedMsg}`,
    });
  }

  if (status === 409) {
    return new ProviderError({
      provider,
      code: "TASK_NOT_READY",
      httpStatus: status,
      retryable: true,
      endpoint,
      modelId,
      upstreamCode,
      message: `${provider} task is not completed yet (409): ${sanitizedMsg}`,
    });
  }

  if (status === 400 || status === 422) {
    return new ProviderError({
      provider,
      code: "VALIDATION_ERROR",
      httpStatus: status,
      retryable: false,
      endpoint,
      modelId,
      upstreamCode,
      message: `${provider} rejected request parameters (${status}): ${sanitizedMsg}`,
    });
  }

  if (status === 429) {
    return new ProviderError({
      provider,
      code: "RATE_LIMITED",
      httpStatus: status,
      retryable: true,
      retryAfterMs: parseRetryAfterMs(retryAfterHeader ?? null),
      endpoint,
      modelId,
      upstreamCode,
      message: `${provider} rate limited (429): ${sanitizedMsg}`,
    });
  }

  if (status === 504 || codeLower === "generation_timeout") {
    return new ProviderError({
      provider,
      code: "TIMEOUT",
      httpStatus: status,
      retryable: true,
      endpoint,
      modelId,
      upstreamCode,
      message: `${provider} generation timeout (${status}): ${sanitizedMsg}`,
    });
  }

  if (status >= 500) {
    return new ProviderError({
      provider,
      code: "UPSTREAM_UNAVAILABLE",
      httpStatus: status,
      retryable: true,
      endpoint,
      modelId,
      upstreamCode,
      message: `${provider} upstream error (${status}): ${sanitizedMsg}`,
    });
  }

  return new ProviderError({
    provider,
    code: "UNKNOWN_ERROR",
    httpStatus: status,
    retryable: false,
    endpoint,
    modelId,
    upstreamCode,
    message: `${provider} unexpected HTTP ${status}: ${sanitizedMsg}`,
  });
}

/**
 * Strict precision guard for Phase 3 Dual Video Provider Routing:
 * ONLY returns true when a provider reports an official insufficient-balance / exhausted-credit error.
 * Rate limits (429 without balance wording), auth failures (401), forbidden (403),
 * invalid params (400), moderation (422), timeouts (504), and 5xx outages NEVER trigger fallback.
 */
export function isOfficialInsufficientBalanceError(error: unknown): boolean {
  return error instanceof ProviderError && error.code === "INSUFFICIENT_BALANCE";
}
