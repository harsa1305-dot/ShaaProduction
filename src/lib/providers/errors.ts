import { sanitizeSecrets } from "@/lib/env";

export type ProviderName = "sumopod" | "kiosapi" | "supabase" | "ffmpeg";

export type ProviderErrorCode =
  | "CONFIG_ERROR"
  | "AUTH_ERROR"
  | "TOKEN_GROUP_MISMATCH"
  | "MODEL_NOT_FOUND"
  | "VALIDATION_ERROR"
  | "RATE_LIMITED"
  | "INSUFFICIENT_BALANCE"
  | "UPSTREAM_UNAVAILABLE"
  | "TIMEOUT"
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

  if (status === 401) {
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

  if (status === 402 || lower.includes("insufficient") || lower.includes("quota") || lower.includes("balance")) {
    return new ProviderError({
      provider,
      code: "INSUFFICIENT_BALANCE",
      httpStatus: status,
      retryable: false,
      endpoint,
      modelId,
      upstreamCode,
      message: `${provider} balance or quota error (${status}): ${sanitizedMsg}`,
    });
  }

  if (
    status === 403 ||
    lower.includes("group") ||
    lower.includes("no channel") ||
    lower.includes("not allowed for this token")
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

  if (status === 404 || lower.includes("model_not_found") || lower.includes("does not exist")) {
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
