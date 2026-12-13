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
  | "internal_application_error"
  | "unknown_error";

export type ProviderErrorOrigin =
  | "provider_gateway"
  | "network_transport"
  | "shaa_validation"
  | "shaa_application";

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
  /** Cloudflare Ray ID header (`cf-ray`), preserved separately even when `x-request-id` is also present. */
  cfRay?: string;
  /** Exact `X-Kiosapi-Cost-IDR` header value parsed even on non-2xx responses (null if omitted). */
  billedCostIdrHeader?: number | null;
  /** Exact `X-Kiosapi-Balance-IDR` header value parsed even on non-2xx responses (null if omitted). */
  remainingBalanceIdrHeader?: number | null;
  /** Credential-sanitized raw upstream response body snippet (max 500 chars) for audit forensics. */
  upstreamBodySnippet?: string;
  /** Distinguishes gateway errors from network transport, local validation, or internal SHAA errors. */
  responseOrigin?: ProviderErrorOrigin;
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
  public readonly cfRay?: string;
  public readonly billedCostIdrHeader?: number | null;
  public readonly remainingBalanceIdrHeader?: number | null;
  public readonly upstreamBodySnippet?: string;
  public readonly responseOrigin?: ProviderErrorOrigin;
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
    this.cfRay = options.cfRay ? sanitizeSecrets(options.cfRay).slice(0, 128) : undefined;
    this.billedCostIdrHeader =
      typeof options.billedCostIdrHeader === "number" &&
      Number.isFinite(options.billedCostIdrHeader)
        ? options.billedCostIdrHeader
        : options.billedCostIdrHeader === null
          ? null
          : undefined;
    this.remainingBalanceIdrHeader =
      typeof options.remainingBalanceIdrHeader === "number" &&
      Number.isFinite(options.remainingBalanceIdrHeader)
        ? options.remainingBalanceIdrHeader
        : options.remainingBalanceIdrHeader === null
          ? null
          : undefined;
    this.upstreamBodySnippet = options.upstreamBodySnippet
      ? sanitizeSecrets(options.upstreamBodySnippet).slice(0, 500)
      : undefined;
    this.responseOrigin = options.responseOrigin;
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
      cfRay: this.cfRay ?? null,
      billedCostIdrHeader: this.billedCostIdrHeader ?? null,
      remainingBalanceIdrHeader: this.remainingBalanceIdrHeader ?? null,
      upstreamBodySnippet: this.upstreamBodySnippet ?? null,
      responseOrigin: this.responseOrigin ?? null,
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
  cfRay?: string | null;
  billedCostIdrHeader?: number | null;
  remainingBalanceIdrHeader?: number | null;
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
  const resolvedCfRay = params.cfRay?.trim() || undefined;
  const rawBodySnippet = bodyText.trim()
    ? sanitizeSecrets(bodyText.trim().slice(0, 500))
    : undefined;
  const meta = {
    endpoint,
    modelId,
    upstreamCode,
    requestId: resolvedRequestId,
    cfRay: resolvedCfRay,
    billedCostIdrHeader: params.billedCostIdrHeader,
    remainingBalanceIdrHeader: params.remainingBalanceIdrHeader,
    upstreamBodySnippet: rawBodySnippet,
    responseOrigin: "provider_gateway" as const,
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
  const activeModelLabel = err.modelId || "xai/grok-tts";
  const isLegacyMiniMax = activeModelLabel.startsWith("minimax/speech-2.8");

  if (
    err.responseOrigin === "shaa_application" ||
    (err.provider === "supabase" && err.code !== "VALIDATION_ERROR")
  ) {
    return {
      category: "internal_application_error",
      labelId: "Kesalahan Internal Aplikasi (HTTP 500)",
      labelEn: "Internal Application Error (HTTP 500)",
      hintId:
        "Kesalahan terjadi di sisi aplikasi/storage SHAA Productions (bukan HTTP 502 dari gateway Kiosapi.id). Periksa provider_logs dan verifikasi apakah saldo Kiosapi.id berubah sebelum mencoba ulang.",
      hintEn:
        "The failure originated inside SHAA Productions application/storage handling (not a Kiosapi.id 502 gateway error). Check provider_logs and verify Kiosapi.id balance before retrying.",
    };
  }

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
      hintId: `Pastikan model \`${activeModelLabel}\` masih aktif di katalog GET /v1/models Kiosapi.id (provider suara utama: \`xai/grok-tts\`).`,
      hintEn: `Verify \`${activeModelLabel}\` is active in Kiosapi.id GET /v1/models (primary voice model: \`xai/grok-tts\`).`,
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
      labelId: "Voice ID / Preset Tidak Valid (Invalid Request)",
      labelEn: "Invalid Voice ID / Preset (Invalid Request)",
      hintId: isLegacyMiniMax
        ? "Gunakan salah satu dari 9 preset resmi bahasa Indonesia MiniMax pada Kiosapi.id, atau beralih ke Grok TTS (`xai/grok-tts`: leo, ara, rex, eve, sal)."
        : "Gunakan hanya salah satu dari 5 preset resmi Grok TTS (`xai/grok-tts`): leo, ara, rex, eve, atau sal.",
      hintEn: isLegacyMiniMax
        ? "Use one of the 9 verified MiniMax Indonesian presets on Kiosapi.id, or switch to primary Grok TTS (`xai/grok-tts`: leo, ara, rex, eve, sal)."
        : "Use only one of the 5 verified Grok TTS (`xai/grok-tts`) presets: leo, ara, rex, eve, or sal.",
    };
  }

  if (err.code === "VALIDATION_ERROR") {
    return {
      category: "invalid_request_payload",
      labelId: "Permintaan Tidak Valid (Invalid Request · HTTP 400)",
      labelEn: "Invalid Request Payload (HTTP 400)",
      hintId:
        "Periksa format teks, voice preset, language (`id`/`en`), kecepatan (`speed` 0.25–4.0), dan `response_format` (`mp3`) sesuai OpenAPI Kiosapi.id.",
      hintEn:
        "Verify input text, voice preset, language (`id`/`en`), speed (0.25–4.0), and `response_format` (`mp3`) against the Kiosapi.id OpenAPI spec.",
    };
  }

  if (
    err.code === "INSUFFICIENT_BALANCE" ||
    err.code === "PAYMENT_REQUIRED" ||
    err.code === "SPEND_CAP_REACHED"
  ) {
    return {
      category: "insufficient_balance",
      labelId: "Saldo Kiosapi.id Tidak Cukup (HTTP 402)",
      labelEn: "Insufficient Balance (HTTP 402)",
      hintId:
        "Periksa saldo Rupiah (`GET /v1/saldo`) dan batas pengeluaran bulanan di dashboard Kiosapi.id sebelum mencoba lagi.",
      hintEn:
        "Check Rupiah balance (`GET /v1/saldo`) and monthly cap in the Kiosapi.id dashboard before retrying.",
    };
  }

  if (err.code === "INVALID_AUDIO_RESPONSE") {
    return {
      category: "invalid_audio_response",
      labelId: "Respons Audio MP3 Tidak Valid (Validasi SHAA)",
      labelEn: "Invalid Audio Response (SHAA Validation)",
      hintId:
        "Kiosapi.id mengembalikan respons kosong atau bukan byte MP3 valid (mis. HTML/JSON error). Audisi tidak disimpan; periksa GET /v1/saldo & GET /v1/pemakaian untuk memverifikasi status biaya.",
      hintEn:
        "Kiosapi.id returned empty or non-MP3 bytes (such as HTML/JSON error text). Audition was not saved; verify GET /v1/saldo & GET /v1/pemakaian for billing confirmation.",
    };
  }

  if (err.code === "TIMEOUT") {
    return {
      category: "timeout",
      labelId: "Timeout Sintesis Suara (HTTP 504)",
      labelEn: "Voice Synthesis Timeout (HTTP 504)",
      hintId:
        "Permintaan TTS melebihi batas waktu tunggu (`maxAttempts=1`, tanpa retry otomatis & tanpa fallback MiniMax). Periksa GET /v1/saldo & GET /v1/pemakaian sebelum mencoba ulang agar tidak terjadi tagihan ganda.",
      hintEn:
        "TTS request timed out (`maxAttempts=1`, no auto-retry and no MiniMax fallback). Check GET /v1/saldo & GET /v1/pemakaian before manually retrying to prevent duplicate charges.",
    };
  }

  if (err.code === "UPSTREAM_UNAVAILABLE" || err.code === "NETWORK_ERROR") {
    const costHeaderNoteId =
      typeof err.billedCostIdrHeader === "number"
        ? ` Header X-Kiosapi-Cost-IDR melaporkan Rp ${Math.round(err.billedCostIdrHeader).toLocaleString("id-ID")}.`
        : " Jangan mengasumsikan otomatis gratis — pastikan saldo lewat GET /v1/saldo & GET /v1/pemakaian.";
    const costHeaderNoteEn =
      typeof err.billedCostIdrHeader === "number"
        ? ` Header X-Kiosapi-Cost-IDR reported Rp ${Math.round(err.billedCostIdrHeader).toLocaleString("id-ID")}.`
        : " Do not assume it was unbilled — verify actual balance via GET /v1/saldo & GET /v1/pemakaian.";
    return {
      category: "provider_unavailable",
      labelId:
        err.code === "NETWORK_ERROR"
          ? "Gangguan Jaringan ke Gateway Kiosapi.id (502)"
          : `Provider Upstream Bermasalah (HTTP ${err.httpStatus ?? 502})`,
      labelEn:
        err.code === "NETWORK_ERROR"
          ? "Network Transport Error to Kiosapi.id (502)"
          : `Provider Upstream Unavailable (HTTP ${err.httpStatus ?? 502})`,
      hintId: `Gateway Kiosapi.id melaporkan gangguan upstream pada model \`${activeModelLabel}\` (maxAttempts=1, tanpa retry otomatis & tanpa fallback ke MiniMax).${costHeaderNoteId}`,
      hintEn: `Kiosapi.id gateway reported an upstream error on model \`${activeModelLabel}\` (maxAttempts=1, no auto-retry and no fallback to MiniMax).${costHeaderNoteEn}`,
    };
  }

  if (err.code === "RATE_LIMITED") {
    return {
      category: "rate_limited",
      labelId: "Terkena Rate Limit Provider (429)",
      labelEn: "Provider Rate Limited (429)",
      hintId: "Tunggu beberapa detik sebelum mengirim satu permintaan lagi (`maxAttempts=1`).",
      hintEn: "Wait a few seconds before submitting another single request (`maxAttempts=1`).",
    };
  }

  if (err.code === "MODERATION_BLOCKED") {
    return {
      category: "moderation_blocked",
      labelId: "Naskah Ditolak Filter Moderasi (422)",
      labelEn: "Script Rejected by Moderation Filter (422)",
      hintId: "Ubah kalimat naskah agar sesuai kebijakan moderasi Kiosapi.id.",
      hintEn: "Adjust the script text to comply with Kiosapi.id moderation policies.",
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
    category: "internal_application_error",
    labelId: "Kesalahan Internal Aplikasi (HTTP 500)",
    labelEn: "Internal Application Error (HTTP 500)",
    hintId: "Terjadi kesalahan internal saat memproses permintaan suara. Periksa detail diagnostik pada provider_logs di Supabase.",
    hintEn: "An internal application error occurred while processing the voice request. Inspect sanitized diagnostics in Supabase provider_logs.",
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
