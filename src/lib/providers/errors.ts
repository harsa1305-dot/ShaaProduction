import { sanitizeSecrets } from "@/lib/env";

export type ProviderName = "sumopod" | "kiosapi" | "kiosapi_id" | "supabase" | "ffmpeg";

export type ProviderErrorCode =
  | "CONFIG_ERROR"
  | "AUTH_ERROR"
  | "TOKEN_GROUP_MISMATCH"
  | "MODEL_NOT_FOUND"
  | "INVALID_VOICE_ID"
  | "INVALID_AUDIO_RESPONSE"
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

export type VoiceErrorCategory =
  | "invalid_api_key"
  | "invalid_model"
  | "invalid_voice_id"
  | "invalid_request_payload"
  | "insufficient_balance"
  | "provider_unavailable"
  | "timeout"
  | "invalid_audio_response"
  | "rate_limited"
  | "moderation_blocked"
  | "feature_disabled"
  | "unknown_error";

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
  requestId?: string;
  durationMs?: number;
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
  public readonly requestId?: string;
  public readonly durationMs?: number;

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
    this.requestId = options.requestId ? sanitizeSecrets(options.requestId) : undefined;
    this.durationMs =
      typeof options.durationMs === "number" && Number.isFinite(options.durationMs)
        ? Math.max(0, Math.round(options.durationMs))
        : undefined;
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
      requestId: this.requestId ?? null,
      durationMs: this.durationMs ?? null,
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
  requestId?: string | null;
  durationMs?: number;
}): ProviderError {
  const { provider, status, bodyText, endpoint, modelId, retryAfterHeader, durationMs } = params;

  let extractedMessage = bodyText.trim();
  let upstreamCode: string | undefined;
  let bodyRequestId: string | undefined;

  try {
    const parsed = JSON.parse(bodyText) as {
      error?:
        | { message?: string; code?: string | number; type?: string; request_id?: string }
        | string;
      message?: string;
      detail?: string;
      request_id?: string;
      requestId?: string;
    };
    if (typeof parsed.request_id === "string" && parsed.request_id.trim()) {
      bodyRequestId = parsed.request_id.trim();
    } else if (typeof parsed.requestId === "string" && parsed.requestId.trim()) {
      bodyRequestId = parsed.requestId.trim();
    }
    if (typeof parsed.error === "string") {
      extractedMessage = parsed.error;
    } else if (parsed.error && typeof parsed.error === "object") {
      extractedMessage = parsed.error.message || extractedMessage;
      upstreamCode =
        parsed.error.code !== undefined
          ? String(parsed.error.code)
          : parsed.error.type;
      if (!bodyRequestId && typeof parsed.error.request_id === "string") {
        bodyRequestId = parsed.error.request_id.trim();
      }
    } else if (parsed.message) {
      extractedMessage = parsed.message;
    } else if (parsed.detail) {
      extractedMessage = parsed.detail;
    }
  } catch {
    // Keep raw text snippet
  }

  const resolvedRequestId = params.requestId?.trim() || bodyRequestId || undefined;
  const meta = {
    endpoint,
    modelId,
    upstreamCode,
    requestId: resolvedRequestId,
    durationMs,
  };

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
      ...meta,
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
      ...meta,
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
      ...meta,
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
      ...meta,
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
      ...meta,
      message: `${provider} moderation/safety block (${status}): ${sanitizedMsg}`,
    });
  }

  if (status === 410) {
    return new ProviderError({
      provider,
      code: "EXPIRED_ASSET",
      httpStatus: status,
      retryable: false,
      ...meta,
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
      ...meta,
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
      ...meta,
      message: `${provider} route or model not found (${status}): ${sanitizedMsg}`,
    });
  }

  if (status === 409) {
    return new ProviderError({
      provider,
      code: "TASK_NOT_READY",
      httpStatus: status,
      retryable: true,
      ...meta,
      message: `${provider} task is not completed yet (409): ${sanitizedMsg}`,
    });
  }

  if (
    (status === 400 || status === 422) &&
    (codeLower === "invalid_voice" ||
      codeLower === "invalid_voice_id" ||
      codeLower === "voice_not_found" ||
      lower.includes("invalid voice") ||
      lower.includes("unknown voice") ||
      lower.includes("unsupported voice") ||
      lower.includes("voice_id") ||
      lower.includes("voice not found"))
  ) {
    return new ProviderError({
      provider,
      code: "INVALID_VOICE_ID",
      httpStatus: status,
      retryable: false,
      ...meta,
      message: `${provider} rejected voice ID (${status}): ${sanitizedMsg}`,
    });
  }

  if (status === 400 || status === 422) {
    return new ProviderError({
      provider,
      code: "VALIDATION_ERROR",
      httpStatus: status,
      retryable: false,
      ...meta,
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
      ...meta,
      message: `${provider} rate limited (429): ${sanitizedMsg}`,
    });
  }

  if (status === 504 || codeLower === "generation_timeout") {
    return new ProviderError({
      provider,
      code: "TIMEOUT",
      httpStatus: status,
      retryable: true,
      ...meta,
      message: `${provider} generation timeout (${status}): ${sanitizedMsg}`,
    });
  }

  if (status >= 500) {
    return new ProviderError({
      provider,
      code: "UPSTREAM_UNAVAILABLE",
      httpStatus: status,
      retryable: true,
      ...meta,
      message: `${provider} upstream error (${status}): ${sanitizedMsg}`,
    });
  }

  return new ProviderError({
    provider,
    code: "UNKNOWN_ERROR",
    httpStatus: status,
    retryable: false,
    ...meta,
    message: `${provider} unexpected HTTP ${status}: ${sanitizedMsg}`,
  });
}

/**
 * Classifies a `ProviderError` into an actionable voice-synthesis diagnostic category
 * distinguishing invalid API key, invalid model, invalid voice ID, invalid payload,
 * insufficient balance, provider unavailable, timeout, and invalid audio response.
 */
export function classifyVoiceProviderError(err: ProviderError): {
  category: VoiceErrorCategory;
  labelId: string;
  labelEn: string;
  hintId: string;
  hintEn: string;
} {
  const codeLower = (err.upstreamCode ?? "").toLowerCase();
  const msgLower = err.message.toLowerCase();

  if (err.code === "AUTH_ERROR" || err.code === "CONFIG_ERROR") {
    return {
      category: "invalid_api_key",
      labelId: "API Key Tidak Valid / Belum Terkonfigurasi",
      labelEn: "Invalid or Missing API Key",
      hintId:
        "Periksa KIOS_ID_API_KEY (wajib key live `kios_live_*`) pada environment Vercel Production dan pastikan belum dicabut.",
      hintEn:
        "Verify KIOS_ID_API_KEY (must be a live `kios_live_*` key) in Vercel Production env vars and ensure it is active.",
    };
  }

  if (
    err.code === "MODEL_NOT_FOUND" ||
    codeLower === "model_disabled" ||
    (err.code === "TOKEN_GROUP_MISMATCH" && msgLower.includes("model"))
  ) {
    return {
      category: "invalid_model",
      labelId: "Model TTS Tidak Valid / Dinonaktifkan",
      labelEn: "Invalid or Disabled TTS Model",
      hintId:
        "Pastikan model `minimax/speech-2.8-turbo` atau `minimax/speech-2.8-hd` masih aktif di katalog GET /v1/models Kiosapi.id.",
      hintEn:
        "Verify `minimax/speech-2.8-turbo` or `minimax/speech-2.8-hd` is active in Kiosapi.id GET /v1/models.",
    };
  }

  if (
    err.code === "INVALID_VOICE_ID" ||
    (err.code === "VALIDATION_ERROR" &&
      (codeLower === "invalid_voice_id" ||
        msgLower.includes("unverified voice_id") ||
        msgLower.includes("invalid voice")))
  ) {
    return {
      category: "invalid_voice_id",
      labelId: "Voice ID / Preset Tidak Valid",
      labelEn: "Invalid Voice ID / Preset",
      hintId:
        "Gunakan hanya salah satu dari 9 preset resmi bahasa Indonesia MiniMax pada Kiosapi.id.",
      hintEn:
        "Use only one of the 9 verified native Indonesian MiniMax presets supported by Kiosapi.id.",
    };
  }

  if (err.code === "VALIDATION_ERROR") {
    return {
      category: "invalid_request_payload",
      labelId: "Payload Request Ditolak Provider",
      labelEn: "Invalid Request Payload",
      hintId:
        "Periksa format teks, kecepatan (speed 0.25–4.0), response_format (mp3), dan parameter request sesuai OpenAPI Kiosapi.id.",
      hintEn:
        "Verify input text, speed (0.25–4.0), response_format (mp3), and request parameters against the Kiosapi.id OpenAPI spec.",
    };
  }

  if (
    err.code === "INSUFFICIENT_BALANCE" ||
    err.code === "PAYMENT_REQUIRED" ||
    err.code === "SPEND_CAP_REACHED"
  ) {
    return {
      category: "insufficient_balance",
      labelId: "Saldo / Batas Pengeluaran Kiosapi.id Tidak Cukup",
      labelEn: "Insufficient Balance or Spend Cap Reached",
      hintId:
        "Periksa saldo Rupiah (`GET /v1/saldo`) dan monthly cap di dashboard Kiosapi.id sebelum mencoba lagi.",
      hintEn:
        "Check Rupiah balance (`GET /v1/saldo`) and monthly cap in the Kiosapi.id dashboard before retrying.",
    };
  }

  if (err.code === "INVALID_AUDIO_RESPONSE") {
    return {
      category: "invalid_audio_response",
      labelId: "Respons Audio MP3 Tidak Valid",
      labelEn: "Invalid Audio Response",
      hintId:
        "Server mengembalikan respons kosong atau bukan file MP3 yang valid (bisa berupa HTML/JSON error). Audisi tidak disimpan.",
      hintEn:
        "Provider returned empty or non-MP3 bytes (such as HTML/JSON error text). Audition was not saved.",
    };
  }

  if (err.code === "TIMEOUT") {
    return {
      category: "timeout",
      labelId: "Timeout Sintesis Suara",
      labelEn: "Voice Synthesis Timeout",
      hintId:
        "Permintaan TTS melebihi batas waktu tunggu. Tidak ada retry otomatis untuk mencegah tagihan ganda; coba 1 kali lagi nanti.",
      hintEn:
        "TTS request timed out. Auto-retry is disabled to prevent duplicate charges; try once more later.",
    };
  }

  if (err.code === "UPSTREAM_UNAVAILABLE" || err.code === "NETWORK_ERROR") {
    return {
      category: "provider_unavailable",
      labelId: "Upstream Provider Sedang Bermasalah (HTTP 5xx)",
      labelEn: "Upstream Provider Unavailable (HTTP 5xx)",
      hintId:
        "Kiosapi.id melaporkan error upstream dari layanan model MiniMax (tidak ditagih bila gagal). Periksa log diagnostik & coba kembali atau bandingkan model HD/Turbo setelah layanan pulih.",
      hintEn:
        "Kiosapi.id reported an upstream MiniMax model error (failed requests are not billed). Check diagnostics and retry once upstream recovers.",
    };
  }

  if (err.code === "RATE_LIMITED") {
    return {
      category: "rate_limited",
      labelId: "Terkena Rate Limit Provider (429)",
      labelEn: "Provider Rate Limited (429)",
      hintId: "Tunggu beberapa detik sebelum mengirim satu permintaan audisi lagi.",
      hintEn: "Wait a few seconds before submitting another single audition request.",
    };
  }

  if (err.code === "MODERATION_BLOCKED") {
    return {
      category: "moderation_blocked",
      labelId: "Naskah Ditolak Filter Moderasi (422)",
      labelEn: "Script Rejected by Moderation Filter (422)",
      hintId: "Ubah kalimat naskah audisi agar sesuai kebijakan penggunaan Kiosapi.id.",
      hintEn: "Adjust the audition script text to comply with Kiosapi.id moderation policies.",
    };
  }

  if (err.code === "UNSUPPORTED_CAPABILITY") {
    return {
      category: "feature_disabled",
      labelId: "Paid Voice Generation Belum Aktif",
      labelEn: "Paid Voice Generation Disabled",
      hintId: "Aktifkan SHAA_ENABLE_PAID_VOICE_GENERATION=true setelah persetujuan owner.",
      hintEn: "Enable SHAA_ENABLE_PAID_VOICE_GENERATION=true after owner approval.",
    };
  }

  return {
    category: "unknown_error",
    labelId: "Kesalahan Tidak Dikenal pada Provider Suara",
    labelEn: "Unknown Voice Provider Error",
    hintId: "Periksa detail diagnostik pada provider_logs di Supabase.",
    hintEn: "Inspect sanitized diagnostics in Supabase provider_logs.",
  };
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
