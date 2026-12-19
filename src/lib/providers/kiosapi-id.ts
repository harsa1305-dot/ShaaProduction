import crypto from "node:crypto";
import { z } from "zod";
import { getKiosApiIdConfig, KIOSAPI_ID_DEFAULTS } from "@/lib/env";
import {
  calculateKiosApiIdTtsCostIdr,
  calculateKiosApiIdVideoCostIdr,
  PRIMARY_TTS_MODEL_ID,
  type KiosApiIdTtsModelId,
  type KiosApiIdVideoOption,
} from "./cost-calculator";
import { mapHttpErrorToProviderError, ProviderError } from "./errors";
import { executeWithRetry, type RetryPolicyOptions } from "./retry";
import { AI_SOCKET_TIMEOUT_MS } from "./timeout-policy";

import {
  isGrokVoiceId,
  isLegacyMiniMaxVoiceId,
  isVerifiedKiosApiIdVoiceId,
  isVoiceIdCompatibleWithModel,
  KIOSAPI_ID_GROK_VOICE_PRESETS,
  KIOSAPI_ID_INDONESIAN_VOICE_PRESETS,
  type KiosApiIdGrokVoiceId,
  type KiosApiIdIndonesianVoiceId,
  type KiosApiIdLegacyMiniMaxVoiceId,
  type KiosApiIdVoiceId,
} from "./voice-presets";

export {
  isGrokVoiceId,
  isLegacyMiniMaxVoiceId,
  isVerifiedKiosApiIdVoiceId,
  isVoiceIdCompatibleWithModel,
  KIOSAPI_ID_GROK_VOICE_PRESETS,
  KIOSAPI_ID_INDONESIAN_VOICE_PRESETS,
  type KiosApiIdGrokVoiceId,
  type KiosApiIdIndonesianVoiceId,
  type KiosApiIdLegacyMiniMaxVoiceId,
  type KiosApiIdVoiceId,
};

export interface KiosApiIdModelEntry {
  id: string;
  kind: "text" | "embedding" | "transcription" | "image" | "video" | "music" | "audio" | string;
  provider: string;
  tier: string;
  health: string;
  media?: {
    unit: string;
    options: string[];
  };
}

export interface KiosApiIdBalanceResult {
  balanceRupiah: number;
  bonusTokens: number;
  monthlyCapRupiah: number | null;
  monthSpendRupiah: number;
  durationMs: number;
}

export interface KiosApiIdTierResult {
  tier: string;
  discountPct: number;
  effectiveDiscountPct: number;
  monthSpendRupiah: number;
  prevMonthSpendRupiah: number;
  nextTier: {
    tier: string;
    discountPct: number;
    minMonthSpendRupiah: number;
    remainingRupiah: number;
  } | null;
  durationMs: number;
}

export interface KiosApiIdUsageEntry {
  date: string;
  model: string | null;
  requests: number;
  costRupiah: number;
  tokens: number;
}

export interface KiosApiIdUsageHistoryResult {
  days: number;
  totalRupiah: number;
  totalRequests: number;
  entries: KiosApiIdUsageEntry[];
  durationMs: number;
}

export interface KiosApiIdVerificationResult {
  ok: boolean;
  provider: "kiosapi_id";
  baseUrl: string;
  role: {
    voiceEngine: "primary";
    videoEngine: "secondary_fallback";
  };
  totalModelsAvailable: number;
  ttsModels: {
    primaryId?: string;
    primaryFound?: boolean;
    primaryHealth?: string | null;
    turboId: string;
    turboFound: boolean;
    turboHealth: string | null;
    hdId: string;
    hdFound: boolean;
    hdHealth: string | null;
  };
  videoModels: {
    t2vId: string;
    t2vFound: boolean;
    t2vOptions: string[];
    t2vHealth: string | null;
    i2vId: string;
    i2vFound: boolean;
    i2vOptions: string[];
    i2vHealth: string | null;
  };
  verifiedGrokVoicesCount?: number;
  verifiedIndonesianPresetsCount: number;
  balance: KiosApiIdBalanceResult | null;
  tier: KiosApiIdTierResult | null;
  durationMs: number;
  error?: {
    code: string;
    message: string;
    httpStatus: number | null;
  };
}

/**
 * Verified OpenAPI 3.1 `SpeechRequest` + `llms.txt` schema for `POST /v1/audio/speech`.
 * Active primary model: `xai/grok-tts` (voices: leo | ara | rex | eve | sal; native Indonesian via `language: "id"`).
 * Legacy restorable models: `minimax/speech-2.8-turbo`, `minimax/speech-2.8-hd` (never auto-fallback).
 */
export const kiosApiIdSpeechRequestSchema = z.object({
  input: z
    .string()
    .trim()
    .min(1, "Speech input text is required")
    .max(8000, "Kiosapi.id TTS supports up to 8,000 characters per request"),
  voice: z.string().trim().min(1, "Verified voice preset ID is required"),
  model: z
    .enum(["xai/grok-tts", "minimax/speech-2.8-turbo", "minimax/speech-2.8-hd"])
    .default(PRIMARY_TTS_MODEL_ID),
  language: z.enum(["id", "en"]).optional(),
  option: z.literal("standard").default("standard"),
  responseFormat: z.enum(["mp3", "wav", "opus", "aac", "flac"]).default("mp3"),
  speed: z.number().min(0.25).max(4.0).default(1.0),
});

export type SynthesizeKiosApiIdSpeechInput = z.input<typeof kiosApiIdSpeechRequestSchema>;

export interface SynthesizeKiosApiIdSpeechResult {
  model: string;
  voice: string;
  contentType: string;
  bytes: Uint8Array;
  byteLength: number;
  inputChars: number;
  /** Exact billed Rupiah from `X-Kiosapi-Cost-IDR` header (or null if omitted by upstream). */
  actualCostIdr: number | null;
  /** Remaining Rupiah balance from `X-Kiosapi-Balance-IDR` header (or null if omitted). */
  remainingBalanceIdr: number | null;
  estimatedCostIdr: number;
  durationMs: number;
  /** Sanitized upstream trace / request ID if supplied by Kiosapi.id headers (`x-request-id`, `cf-ray`, etc.). */
  requestId?: string | null;
  /** Cloudflare Ray ID (`cf-ray`) preserved separately even when `x-request-id` is also present. */
  cfRay?: string | null;
}

/**
 * Verified OpenAPI 3.1 `VideoGenerationRequest` schema for Kiosapi.id MiniMax H3
 * (`minimax/h3` T2V and `minimax/h3-i2v` I2V).
 * IMPORTANT: Secondary fallback video engine only — NEVER activated as primary in Phase 1.
 */
export const kiosApiIdVideoRequestSchema = z
  .object({
    mode: z.enum(["t2v", "i2v"]),
    prompt: z
      .string()
      .trim()
      .min(5, "Video prompt must be at least 5 characters")
      .max(4000, "Kiosapi.id video prompt supports up to 4,000 characters"),
    model: z.enum(["minimax/h3", "minimax/h3-i2v"]).optional(),
    option: z.enum(["768p", "2k"]).default("2k"),
    durationSeconds: z
      .number()
      .int()
      .min(4, "Kiosapi.id MiniMax H3 requires duration between 4 and 12 seconds")
      .max(12, "Kiosapi.id MiniMax H3 maximum duration is 12 seconds")
      .default(5),
    aspectRatio: z.enum(["16:9", "9:16", "1:1", "4:3", "3:4"]).default("16:9"),
    /** Base64 image (raw or data URL) — REQUIRED for `i2v`, FORBIDDEN for `t2v`. */
    imageBase64: z.string().trim().min(16).optional(),
    imageMime: z.enum(["image/png", "image/jpeg", "image/webp"]).optional(),
    /** Optional public HTTPS callback URL signed with X-Kiosapi-Signature. */
    callbackUrl: z
      .string()
      .url()
      .refine((u) => u.startsWith("https://"), "callbackUrl must use HTTPS")
      .optional(),
  })
  .superRefine((val, ctx) => {
    if (val.mode === "i2v") {
      if (!val.imageBase64) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["imageBase64"],
          message: "minimax/h3-i2v requires a base64 reference `imageBase64`.",
        });
      }
      if (!val.imageMime) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["imageMime"],
          message: "minimax/h3-i2v requires `imageMime` (image/png, image/jpeg, or image/webp).",
        });
      }
      if (val.model && val.model !== "minimax/h3-i2v") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["model"],
          message: "mode 'i2v' must use model 'minimax/h3-i2v'.",
        });
      }
    } else {
      if (val.imageBase64) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["imageBase64"],
          message: "mode 't2v' (minimax/h3) does not accept an input image. Use mode 'i2v' instead.",
        });
      }
      if (val.model && val.model !== "minimax/h3") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["model"],
          message: "mode 't2v' must use model 'minimax/h3'.",
        });
      }
    }
  });

export type CreateKiosApiIdVideoInput = z.input<typeof kiosApiIdVideoRequestSchema>;

export interface KiosApiIdVideoJobAccepted {
  jobId: string;
  model: "minimax/h3" | "minimax/h3-i2v";
  mode: "t2v" | "i2v";
  status: "running";
  pollUrl: string;
  estimateRupiah: number;
  option: KiosApiIdVideoOption;
  durationSeconds: number;
  durationMs: number;
}

export interface KiosApiIdJobStatusResult {
  jobId: string;
  status: "running" | "succeeded" | "failed";
  videoUrl: string | null;
  audioUrl: string | null;
  expiresAt: string | null;
  costRupiah: number | null;
  errorMessage: string | null;
  durationMs: number;
}

export interface KiosApiIdDownloadedVideo {
  jobId: string;
  contentType: string;
  contentLength: number;
  bytes: Uint8Array;
  durationMs: number;
}

export interface KiosApiIdClientOptions {
  apiKey?: string;
  baseUrl?: string;
  ttsModel?: string;
  ttsHdModel?: string;
  videoModel?: string;
  videoI2vModel?: string;
  fetchImpl?: typeof fetch;
}

function parseOptionalHeaderNumber(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function extractUpstreamRequestId(headers: Headers): string | null {
  const candidates = [
    headers.get("x-kiosapi-request-id"),
    headers.get("x-request-id"),
    headers.get("request-id"),
    headers.get("cf-ray"),
  ];
  for (const c of candidates) {
    if (c && c.trim().length > 0) return c.trim().slice(0, 128);
  }
  return null;
}

function extractCfRay(headers: Headers): string | null {
  const cfRay = headers.get("cf-ray");
  return cfRay && cfRay.trim().length > 0 ? cfRay.trim().slice(0, 128) : null;
}

function validateSynthesizedAudioPayload(params: {
  bytes: Uint8Array;
  contentType: string;
  responseFormat: "mp3" | "wav" | "opus" | "aac" | "flac";
  endpoint: string;
  modelId: string;
  requestId: string | null;
  cfRay: string | null;
  billedCostIdrHeader: number | null;
  remainingBalanceIdrHeader: number | null;
  durationMs: number;
}): void {
  const {
    bytes,
    contentType,
    responseFormat,
    endpoint,
    modelId,
    requestId,
    cfRay,
    billedCostIdrHeader,
    remainingBalanceIdrHeader,
    durationMs,
  } = params;
  const normalizedType = contentType.toLowerCase();
  const diagFields = {
    endpoint,
    modelId,
    requestId: requestId ?? undefined,
    cfRay: cfRay ?? undefined,
    billedCostIdrHeader,
    remainingBalanceIdrHeader,
    responseOrigin: "shaa_validation" as const,
    durationMs,
  };

  if (bytes.byteLength === 0) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "INVALID_AUDIO_RESPONSE",
      retryable: false,
      httpStatus: 502,
      ...diagFields,
      message: "Kiosapi.id TTS returned an empty audio stream.",
    });
  }

  // Reject JSON/HTML/text upstream responses accidentally served with HTTP 200
  const looksNonAudioContentType =
    normalizedType.includes("application/json") ||
    normalizedType.includes("text/html") ||
    normalizedType.includes("text/plain") ||
    normalizedType.includes("application/xml");

  let firstNonSpace = -1;
  for (let i = 0; i < Math.min(32, bytes.byteLength); i += 1) {
    const ch = bytes[i]!;
    if (ch !== 0x20 && ch !== 0x09 && ch !== 0x0a && ch !== 0x0d) {
      firstNonSpace = ch;
      break;
    }
  }
  const looksTextBody =
    firstNonSpace === 0x7b || firstNonSpace === 0x5b || firstNonSpace === 0x3c;

  if (looksNonAudioContentType || looksTextBody) {
    const textPreview = Buffer.from(bytes.subarray(0, Math.min(240, bytes.byteLength)))
      .toString("utf8")
      .replace(/\s+/g, " ")
      .trim();
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "INVALID_AUDIO_RESPONSE",
      retryable: false,
      httpStatus: 502,
      ...diagFields,
      upstreamBodySnippet: textPreview || undefined,
      message: `Kiosapi.id TTS returned non-audio payload (${contentType || "unknown"}): ${textPreview || "unreadable body"}`,
    });
  }

  if (responseFormat === "mp3") {
    const hasId3 =
      bytes.byteLength >= 3 &&
      bytes[0] === 0x49 &&
      bytes[1] === 0x44 &&
      bytes[2] === 0x33;
    const hasMpegSync =
      bytes.byteLength >= 2 &&
      bytes[0] === 0xff &&
      (bytes[1]! & 0xe0) === 0xe0;

    if (!hasId3 && !hasMpegSync) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "INVALID_AUDIO_RESPONSE",
        retryable: false,
        httpStatus: 502,
        ...diagFields,
        message: `Kiosapi.id TTS returned invalid MP3 audio bytes (${bytes.byteLength} bytes, missing ID3/MPEG frame header).`,
      });
    }
  } else if (responseFormat === "wav") {
    const isRiffWave =
      bytes.byteLength >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x41 &&
      bytes[10] === 0x56 &&
      bytes[11] === 0x45;
    if (!isRiffWave) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "INVALID_AUDIO_RESPONSE",
        retryable: false,
        httpStatus: 502,
        ...diagFields,
        message: `Kiosapi.id TTS returned invalid WAV audio bytes (${bytes.byteLength} bytes, missing RIFF/WAVE header).`,
      });
    }
  }
}

function stripDataUrlPrefix(input: string): string {
  return input.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/i, "").trim();
}

/**
 * Verifies Kiosapi.id webhook signature (`X-Kiosapi-Signature: sha256=<hex>`).
 * Per official Kiosapi.id OpenAPI spec:
 * HMAC-SHA256 of raw request body using `secret = hex SHA-256 of API key`.
 */
export function verifyKiosApiIdWebhookSignature(params: {
  rawBody: string | Buffer;
  signatureHeader: string | null | undefined;
  apiKey: string;
}): boolean {
  if (!params.signatureHeader || !params.apiKey) return false;
  const cleanedHeader = params.signatureHeader.trim();
  const providedHex = cleanedHeader.startsWith("sha256=")
    ? cleanedHeader.slice("sha256=".length)
    : cleanedHeader;

  if (!/^[a-f0-9]{64}$/i.test(providedHex)) return false;

  const secret = crypto.createHash("sha256").update(params.apiKey).digest("hex");
  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(params.rawBody)
    .digest("hex");

  const providedBuf = Buffer.from(providedHex.toLowerCase(), "hex");
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), "hex");
  if (providedBuf.length !== expectedBuf.length) return false;

  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * Core server-side adapter for Kiosapi.id (`https://api.kiosapi.id/v1`).
 * Uses preserved `KIOS_ID_API_KEY` env var (never creates duplicate API key variables).
 * Role:
 * - Primary Voice Engine: Grok TTS (`xai/grok-tts`, Rp 500/1k chars; legacy MiniMax Speech 2.8 preserved without auto-fallback)
 * - Secondary Fallback Video Engine (`minimax/h3`, `minimax/h3-i2v`) — NOT activated as primary.
 */
export class KiosApiIdAdapter {
  private readonly apiKey: string;
  public readonly baseUrl: string;
  public readonly ttsModel: string;
  public readonly legacyTtsTurboModel: string;
  public readonly ttsHdModel: string;
  public readonly videoModel: string;
  public readonly videoI2vModel: string;
  public readonly videoEngineRole = "secondary_fallback" as const;
  private readonly fetchImpl: typeof fetch;

  constructor(options: KiosApiIdClientOptions = {}) {
    const envCfg = getKiosApiIdConfig();
    const apiKey = (options.apiKey ?? envCfg?.apiKey ?? "").trim();

    if (!apiKey) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "CONFIG_ERROR",
        retryable: false,
        message: "KIOS_ID_API_KEY is not configured in environment variables.",
      });
    }

    this.apiKey = apiKey;
    this.baseUrl = (options.baseUrl ?? envCfg?.baseUrl ?? KIOSAPI_ID_DEFAULTS.baseUrl)
      .trim()
      .replace(/\/+$/, "");
    this.ttsModel = (options.ttsModel ?? envCfg?.ttsModel ?? KIOSAPI_ID_DEFAULTS.ttsModel).trim();
    this.legacyTtsTurboModel = KIOSAPI_ID_DEFAULTS.legacyTtsTurboModel;
    this.ttsHdModel = (
      options.ttsHdModel ??
      envCfg?.ttsHdModel ??
      KIOSAPI_ID_DEFAULTS.ttsHdModel
    ).trim();
    this.videoModel = (
      options.videoModel ??
      envCfg?.videoModel ??
      KIOSAPI_ID_DEFAULTS.videoModel
    ).trim();
    this.videoI2vModel = (
      options.videoI2vModel ??
      envCfg?.videoI2vModel ??
      KIOSAPI_ID_DEFAULTS.videoI2vModel
    ).trim();
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private url(path: string): string {
    return `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  }

  /**
   * Free read-only model catalog discovery (`GET /v1/models`). Costs Rp 0.
   */
  async listModels(timeoutMs = 15_000): Promise<KiosApiIdModelEntry[]> {
    const endpoint = this.url("/models");

    return executeWithRetry(
      async () => {
        let response: Response;
        try {
          response = await this.fetchImpl(endpoint, {
            method: "GET",
            headers: {
              Authorization: `Bearer ${this.apiKey}`,
              Accept: "application/json",
            },
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (err) {
          const isTimeout = err instanceof Error && err.name === "TimeoutError";
          throw new ProviderError({
            provider: "kiosapi_id",
            code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
            endpoint,
            retryable: true,
            message:
              err instanceof Error
                ? `Kiosapi.id model discovery network failure: ${err.message}`
                : "Kiosapi.id model discovery network failure",
            cause: err,
          });
        }

        const bodyText = await response.text();
        if (!response.ok) {
          throw mapHttpErrorToProviderError({
            provider: "kiosapi_id",
            status: response.status,
            bodyText,
            endpoint,
            retryAfterHeader: response.headers.get("retry-after"),
          });
        }

        const parsed = JSON.parse(bodyText) as { data?: KiosApiIdModelEntry[] };
        return Array.isArray(parsed.data) ? parsed.data : [];
      },
      { maxAttempts: 2 }
    );
  }

  /**
   * Free read-only Rupiah balance check (`GET /v1/saldo`). Costs Rp 0.
   */
  async getBalance(timeoutMs = 15_000): Promise<KiosApiIdBalanceResult> {
    const endpoint = this.url("/saldo");
    const started = Date.now();

    return executeWithRetry(
      async () => {
        let response: Response;
        try {
          response = await this.fetchImpl(endpoint, {
            method: "GET",
            headers: {
              Authorization: `Bearer ${this.apiKey}`,
              Accept: "application/json",
            },
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (err) {
          const isTimeout = err instanceof Error && err.name === "TimeoutError";
          throw new ProviderError({
            provider: "kiosapi_id",
            code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
            endpoint,
            retryable: true,
            message:
              err instanceof Error
                ? `Kiosapi.id balance check failed: ${err.message}`
                : "Kiosapi.id balance check failed",
            cause: err,
          });
        }

        const bodyText = await response.text();
        if (!response.ok) {
          throw mapHttpErrorToProviderError({
            provider: "kiosapi_id",
            status: response.status,
            bodyText,
            endpoint,
            retryAfterHeader: response.headers.get("retry-after"),
          });
        }

        const raw = JSON.parse(bodyText) as {
          balance_rupiah?: number;
          bonus_tokens?: number;
          monthly_cap_rupiah?: number | null;
          month_spend_rupiah?: number;
        };

        return {
          balanceRupiah: Number(raw.balance_rupiah ?? 0),
          bonusTokens: Number(raw.bonus_tokens ?? 0),
          monthlyCapRupiah:
            raw.monthly_cap_rupiah === undefined ? null : raw.monthly_cap_rupiah,
          monthSpendRupiah: Number(raw.month_spend_rupiah ?? 0),
          durationMs: Date.now() - started,
        };
      },
      { maxAttempts: 2 }
    );
  }

  /**
   * Free read-only volume discount tier check (`GET /v1/tier`). Costs Rp 0.
   */
  async getTier(timeoutMs = 15_000): Promise<KiosApiIdTierResult> {
    const endpoint = this.url("/tier");
    const started = Date.now();

    return executeWithRetry(
      async () => {
        let response: Response;
        try {
          response = await this.fetchImpl(endpoint, {
            method: "GET",
            headers: {
              Authorization: `Bearer ${this.apiKey}`,
              Accept: "application/json",
            },
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (err) {
          const isTimeout = err instanceof Error && err.name === "TimeoutError";
          throw new ProviderError({
            provider: "kiosapi_id",
            code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
            endpoint,
            retryable: true,
            message:
              err instanceof Error
                ? `Kiosapi.id tier check failed: ${err.message}`
                : "Kiosapi.id tier check failed",
            cause: err,
          });
        }

        const bodyText = await response.text();
        if (!response.ok) {
          throw mapHttpErrorToProviderError({
            provider: "kiosapi_id",
            status: response.status,
            bodyText,
            endpoint,
            retryAfterHeader: response.headers.get("retry-after"),
          });
        }

        const raw = JSON.parse(bodyText) as {
          tier?: string;
          discount_pct?: number;
          effective_discount_pct?: number;
          month_spend_rupiah?: number;
          prev_month_spend_rupiah?: number;
          next_tier?: {
            tier?: string;
            discount_pct?: number;
            min_month_spend_rupiah?: number;
            remaining_rupiah?: number;
          } | null;
        };

        return {
          tier: raw.tier ?? "Reguler",
          discountPct: Number(raw.discount_pct ?? 0),
          effectiveDiscountPct: Number(raw.effective_discount_pct ?? raw.discount_pct ?? 0),
          monthSpendRupiah: Number(raw.month_spend_rupiah ?? 0),
          prevMonthSpendRupiah: Number(raw.prev_month_spend_rupiah ?? 0),
          nextTier: raw.next_tier
            ? {
                tier: raw.next_tier.tier ?? "",
                discountPct: Number(raw.next_tier.discount_pct ?? 0),
                minMonthSpendRupiah: Number(raw.next_tier.min_month_spend_rupiah ?? 0),
                remainingRupiah: Number(raw.next_tier.remaining_rupiah ?? 0),
              }
            : null,
          durationMs: Date.now() - started,
        };
      },
      { maxAttempts: 2 }
    );
  }

  /**
   * Free read-only usage history check (`GET /v1/pemakaian?hari=N`). Costs Rp 0.
   * NEVER mutates `media_provider_state` or invokes paid generation.
   */
  async getUsageHistory(
    days = 7,
    timeoutMs = 15_000
  ): Promise<KiosApiIdUsageHistoryResult> {
    const safeDays = Math.max(1, Math.min(90, Math.round(days || 7)));
    const endpoint = this.url(`/pemakaian?hari=${safeDays}`);
    const started = Date.now();

    return executeWithRetry(
      async () => {
        let response: Response;
        try {
          response = await this.fetchImpl(endpoint, {
            method: "GET",
            headers: {
              Authorization: `Bearer ${this.apiKey}`,
              Accept: "application/json",
            },
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (err) {
          const isTimeout = err instanceof Error && err.name === "TimeoutError";
          throw new ProviderError({
            provider: "kiosapi_id",
            code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
            endpoint,
            retryable: true,
            message:
              err instanceof Error
                ? `Kiosapi.id usage history check failed: ${err.message}`
                : "Kiosapi.id usage history check failed",
            cause: err,
          });
        }

        const bodyText = await response.text();
        if (!response.ok) {
          throw mapHttpErrorToProviderError({
            provider: "kiosapi_id",
            status: response.status,
            bodyText,
            endpoint,
            retryAfterHeader: response.headers.get("retry-after"),
          });
        }

        const raw = JSON.parse(bodyText) as Record<string, unknown>;
        const rawList = Array.isArray(raw.data)
          ? raw.data
          : Array.isArray(raw.items)
            ? raw.items
            : Array.isArray(raw.daily)
              ? raw.daily
              : Array.isArray(raw.pemakaian)
                ? raw.pemakaian
                : Array.isArray(raw.usage)
                  ? raw.usage
                  : [];

        const entries: KiosApiIdUsageEntry[] = rawList
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
          .map((item) => ({
            date: String(item.date ?? item.tanggal ?? item.day ?? item.period ?? "—"),
            model:
              typeof item.model === "string"
                ? item.model
                : typeof item.model_id === "string"
                  ? item.model_id
                  : null,
            requests: Math.max(
              0,
              Math.round(Number(item.requests ?? item.request_count ?? item.jumlah ?? item.count ?? 0) || 0)
            ),
            costRupiah: Math.max(
              0,
              Number(
                item.cost_rupiah ??
                  item.spend_rupiah ??
                  item.total_rupiah ??
                  item.biaya_rupiah ??
                  item.amount_idr ??
                  0
              ) || 0
            ),
            tokens: Math.max(
              0,
              Math.round(Number(item.tokens ?? item.total_tokens ?? 0) || 0)
            ),
          }));

        const summedRupiah = entries.reduce((acc, e) => acc + e.costRupiah, 0);
        const summedReq = entries.reduce((acc, e) => acc + e.requests, 0);
        const explicitTotalRupiah = Number(
          raw.total_rupiah ?? raw.total_spend_rupiah ?? raw.total_cost_rupiah ?? Number.NaN
        );
        const explicitTotalReq = Number(
          raw.total_requests ?? raw.total_count ?? Number.NaN
        );

        return {
          days: safeDays,
          totalRupiah: Number.isFinite(explicitTotalRupiah)
            ? explicitTotalRupiah
            : Math.round(summedRupiah * 100) / 100,
          totalRequests: Number.isFinite(explicitTotalReq)
            ? Math.round(explicitTotalReq)
            : summedReq,
          entries,
          durationMs: Date.now() - started,
        };
      },
      { maxAttempts: 2 }
    );
  }

  /**
   * Free comprehensive connection, model discovery, balance, and tier check. Costs Rp 0.
   */
  async verifyConnection(timeoutMs = 15_000): Promise<KiosApiIdVerificationResult> {
    const started = Date.now();
    try {
      const [models, balance, tier] = await Promise.all([
        this.listModels(timeoutMs),
        this.getBalance(timeoutMs),
        this.getTier(timeoutMs),
      ]);

      const byId = new Map(models.map((m) => [m.id, m]));
      const primaryTts = byId.get(this.ttsModel);
      const turbo = byId.get(this.legacyTtsTurboModel);
      const hd = byId.get(this.ttsHdModel);
      const t2v = byId.get(this.videoModel);
      const i2v = byId.get(this.videoI2vModel);

      return {
        ok: true,
        provider: "kiosapi_id",
        baseUrl: this.baseUrl,
        role: {
          voiceEngine: "primary",
          videoEngine: "secondary_fallback",
        },
        totalModelsAvailable: models.length,
        ttsModels: {
          primaryId: this.ttsModel,
          primaryFound: Boolean(primaryTts),
          primaryHealth: primaryTts?.health ?? null,
          turboId: this.legacyTtsTurboModel,
          turboFound: Boolean(turbo),
          turboHealth: turbo?.health ?? null,
          hdId: this.ttsHdModel,
          hdFound: Boolean(hd),
          hdHealth: hd?.health ?? null,
        },
        videoModels: {
          t2vId: this.videoModel,
          t2vFound: Boolean(t2v),
          t2vOptions: t2v?.media?.options ?? [],
          t2vHealth: t2v?.health ?? null,
          i2vId: this.videoI2vModel,
          i2vFound: Boolean(i2v),
          i2vOptions: i2v?.media?.options ?? [],
          i2vHealth: i2v?.health ?? null,
        },
        verifiedGrokVoicesCount: KIOSAPI_ID_GROK_VOICE_PRESETS.length,
        verifiedIndonesianPresetsCount: KIOSAPI_ID_INDONESIAN_VOICE_PRESETS.length,
        balance,
        tier,
        durationMs: Date.now() - started,
      };
    } catch (err) {
      const mapped =
        err instanceof ProviderError
          ? err
          : new ProviderError({
              provider: "kiosapi_id",
              code: "NETWORK_ERROR",
              message:
                err instanceof Error ? err.message : "Kiosapi.id verification failed",
              cause: err,
            });

      return {
        ok: false,
        provider: "kiosapi_id",
        baseUrl: this.baseUrl,
        role: {
          voiceEngine: "primary",
          videoEngine: "secondary_fallback",
        },
        totalModelsAvailable: 0,
        ttsModels: {
          primaryId: this.ttsModel,
          primaryFound: false,
          primaryHealth: null,
          turboId: this.legacyTtsTurboModel,
          turboFound: false,
          turboHealth: null,
          hdId: this.ttsHdModel,
          hdFound: false,
          hdHealth: null,
        },
        videoModels: {
          t2vId: this.videoModel,
          t2vFound: false,
          t2vOptions: [],
          t2vHealth: null,
          i2vId: this.videoI2vModel,
          i2vFound: false,
          i2vOptions: [],
          i2vHealth: null,
        },
        verifiedGrokVoicesCount: KIOSAPI_ID_GROK_VOICE_PRESETS.length,
        verifiedIndonesianPresetsCount: KIOSAPI_ID_INDONESIAN_VOICE_PRESETS.length,
        balance: null,
        tier: null,
        durationMs: Date.now() - started,
        error: {
          code: mapped.code,
          message: mapped.message,
          httpStatus: mapped.httpStatus ?? null,
        },
      };
    }
  }

  /**
   * Validates and builds a `POST /v1/audio/speech` request payload without network I/O.
   * Enforces strict model-to-voice preset compatibility (NEVER sends MiniMax presets to Grok TTS
   * and NEVER performs automatic fallback to MiniMax).
   */
  buildSpeechRequestPayload(input: SynthesizeKiosApiIdSpeechInput): {
    payload: {
      model: KiosApiIdTtsModelId;
      input: string;
      voice: string;
      language?: "id" | "en";
      option: "standard";
      response_format: "mp3" | "wav" | "opus" | "aac" | "flac";
      speed: number;
    };
    inputChars: number;
    estimatedCostIdr: number;
  } {
    const parsed = kiosApiIdSpeechRequestSchema.safeParse({
      ...input,
      model: input.model ?? this.ttsModel,
    });
    if (!parsed.success) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "VALIDATION_ERROR",
        retryable: false,
        endpoint: this.url("/audio/speech"),
        modelId: input.model ?? this.ttsModel,
        message: parsed.error.issues
          .map((i) => `${i.path.join(".") || "payload"}: ${i.message}`)
          .join("; "),
      });
    }

    const v = parsed.data;
    if (!isVoiceIdCompatibleWithModel(v.voice, v.model)) {
      const expectedList =
        v.model === "xai/grok-tts"
          ? KIOSAPI_ID_GROK_VOICE_PRESETS.map((p) => p.id).join(", ")
          : KIOSAPI_ID_INDONESIAN_VOICE_PRESETS.map((p) => p.id).join(", ");
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "INVALID_VOICE_ID",
        upstreamCode: "invalid_voice_id",
        retryable: false,
        endpoint: this.url("/audio/speech"),
        modelId: v.model,
        message: `Voice ID '${v.voice}' is not compatible with model '${v.model}'. Verified voices for '${v.model}': ${expectedList}.`,
      });
    }

    const cost = calculateKiosApiIdTtsCostIdr({
      inputChars: v.input.length,
      modelId: v.model,
    });

    const payload: {
      model: KiosApiIdTtsModelId;
      input: string;
      voice: string;
      language?: "id" | "en";
      option: "standard";
      response_format: "mp3" | "wav" | "opus" | "aac" | "flac";
      speed: number;
    } = {
      model: v.model,
      input: v.input,
      voice: v.voice,
      ...(v.model === "xai/grok-tts" ? { language: v.language ?? "id" } : {}),
      option: v.option,
      response_format: v.responseFormat,
      speed: v.speed,
    };

    return {
      payload,
      inputChars: v.input.length,
      estimatedCostIdr: cost.netIdr,
    };
  }

  /**
   * Synchronous TTS generation (`POST /v1/audio/speech`), returning raw MP3 bytes
   * and exact billed IDR from `X-Kiosapi-Cost-IDR` / `X-Kiosapi-Balance-IDR`.
   * Paid operation — invoke ONLY for approved audition or approved production steps.
   */
  async synthesizeSpeech(
    input: SynthesizeKiosApiIdSpeechInput,
    options: { timeoutMs?: number; retry?: RetryPolicyOptions } = {}
  ): Promise<SynthesizeKiosApiIdSpeechResult> {
    const built = this.buildSpeechRequestPayload(input);
    const endpoint = this.url("/audio/speech");
    const timeoutMs = options.timeoutMs ?? AI_SOCKET_TIMEOUT_MS.voiceTtsSynthesize;
    const started = Date.now();

    const retryConfig: RetryPolicyOptions = {
      // Never auto-retry paid POST /v1/audio/speech on timeout/5xx to prevent duplicate IDR billing
      maxAttempts: options.retry?.maxAttempts ?? 1,
      ...options.retry,
    };

    const mimeByFormat: Record<string, string> = {
      mp3: "audio/mpeg",
      wav: "audio/wav",
      opus: "audio/ogg",
      aac: "audio/aac",
      flac: "audio/flac",
    };
    const expectedMime = mimeByFormat[built.payload.response_format] ?? "audio/mpeg";

    return executeWithRetry(async () => {
      let response: Response;
      try {
        response = await this.fetchImpl(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Content-Type": "application/json",
            Accept: `${expectedMime}, application/json`,
          },
          body: JSON.stringify(built.payload),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const isTimeout =
          err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
        throw new ProviderError({
          provider: "kiosapi_id",
          code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
          httpStatus: isTimeout ? 504 : 502,
          endpoint,
          modelId: built.payload.model,
          responseOrigin: "network_transport",
          durationMs: Date.now() - started,
          retryable: true,
          message:
            err instanceof Error
              ? `Kiosapi.id TTS ${isTimeout ? "timeout" : "network failure"}: ${err.message}`
              : "Kiosapi.id TTS network failure",
          cause: err,
        });
      }

      const requestId = extractUpstreamRequestId(response.headers);
      const cfRay = extractCfRay(response.headers);
      const headerCostIdr = parseOptionalHeaderNumber(
        response.headers.get("x-kiosapi-cost-idr")
      );
      const headerBalanceIdr = parseOptionalHeaderNumber(
        response.headers.get("x-kiosapi-balance-idr")
      );
      const elapsedMs = Date.now() - started;

      if (!response.ok) {
        const bodyText = await response.text();
        throw mapHttpErrorToProviderError({
          provider: "kiosapi_id",
          status: response.status,
          bodyText,
          endpoint,
          modelId: built.payload.model,
          retryAfterHeader: response.headers.get("retry-after"),
          requestId,
          cfRay,
          billedCostIdrHeader: headerCostIdr,
          remainingBalanceIdrHeader: headerBalanceIdr,
          durationMs: elapsedMs,
        });
      }

      const contentType = response.headers.get("content-type") ?? expectedMime;
      const buffer = await response.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      validateSynthesizedAudioPayload({
        bytes,
        contentType,
        responseFormat: built.payload.response_format,
        endpoint,
        modelId: built.payload.model,
        requestId,
        cfRay,
        billedCostIdrHeader: headerCostIdr,
        remainingBalanceIdrHeader: headerBalanceIdr,
        durationMs: elapsedMs,
      });

      return {
        model: built.payload.model,
        voice: built.payload.voice,
        contentType,
        bytes,
        byteLength: bytes.byteLength,
        inputChars: built.inputChars,
        actualCostIdr: headerCostIdr,
        remainingBalanceIdr: headerBalanceIdr,
        estimatedCostIdr: built.estimatedCostIdr,
        durationMs: elapsedMs,
        requestId,
        cfRay,
      };
    }, retryConfig);
  }

  /**
   * Validates and builds a Kiosapi.id MiniMax H3 T2V/I2V payload without network I/O.
   * Enforces: duration 4..12s, option `768p` | `2k`, base64 image required on I2V and forbidden on T2V.
   */
  buildVideoRequestPayload(input: CreateKiosApiIdVideoInput): {
    payload: Record<string, unknown>;
    model: "minimax/h3" | "minimax/h3-i2v";
    mode: "t2v" | "i2v";
    option: KiosApiIdVideoOption;
    durationSeconds: number;
    estimatedCostIdr: number;
  } {
    const parsed = kiosApiIdVideoRequestSchema.safeParse(input);
    if (!parsed.success) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "VALIDATION_ERROR",
        retryable: false,
        endpoint: this.url("/videos/generations"),
        modelId: input.model ?? (input.mode === "i2v" ? this.videoI2vModel : this.videoModel),
        message: parsed.error.issues
          .map((i) => `${i.path.join(".") || "payload"}: ${i.message}`)
          .join("; "),
      });
    }

    const v = parsed.data;
    const model: "minimax/h3" | "minimax/h3-i2v" =
      v.model ?? (v.mode === "i2v" ? "minimax/h3-i2v" : "minimax/h3");

    const payload: Record<string, unknown> = {
      model,
      prompt: v.prompt,
      option: v.option,
      duration_seconds: v.durationSeconds,
      aspect_ratio: v.aspectRatio,
    };

    if (v.mode === "i2v" && v.imageBase64 && v.imageMime) {
      payload.image = stripDataUrlPrefix(v.imageBase64);
      payload.image_mime = v.imageMime;
    }

    if (v.callbackUrl) {
      payload.callback_url = v.callbackUrl;
    }

    const cost = calculateKiosApiIdVideoCostIdr({
      durationSeconds: v.durationSeconds,
      option: v.option,
    });

    return {
      payload,
      model,
      mode: v.mode,
      option: v.option,
      durationSeconds: v.durationSeconds,
      estimatedCostIdr: cost.netIdr,
    };
  }

  /**
   * Submits an asynchronous MiniMax H3 video job on Kiosapi.id (`POST /v1/videos/generations`).
   * SECONDARY FALLBACK ONLY — called by VideoProviderRouter ONLY after KiosAPI.com balance is exhausted.
   * Default `maxAttempts: 1` protects strictly against duplicate video billing on ambiguous timeouts.
   */
  async createVideoJob(
    input: CreateKiosApiIdVideoInput,
    options: { timeoutMs?: number; retry?: RetryPolicyOptions } = {}
  ): Promise<KiosApiIdVideoJobAccepted> {
    const built = this.buildVideoRequestPayload(input);
    const endpoint = this.url("/videos/generations");
    const timeoutMs = options.timeoutMs ?? AI_SOCKET_TIMEOUT_MS.videoTaskSubmit;
    const started = Date.now();

    // Strict duplicate-billing protection: never auto-resubmit POST video creation by default
    const retryConfig: RetryPolicyOptions = {
      maxAttempts: options.retry?.maxAttempts ?? 1,
      ...options.retry,
    };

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
          body: JSON.stringify(built.payload),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const isTimeout = err instanceof Error && err.name === "TimeoutError";
        throw new ProviderError({
          provider: "kiosapi_id",
          code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
          endpoint,
          modelId: built.model,
          retryable: false, // Ambiguous submit outcome: reconcile before re-submitting to prevent double billing
          message:
            err instanceof Error
              ? `Kiosapi.id video submit network error: ${err.message}`
              : "Kiosapi.id video submit network error",
          cause: err,
        });
      }

      const bodyText = await response.text();
      if (!response.ok) {
        throw mapHttpErrorToProviderError({
          provider: "kiosapi_id",
          status: response.status,
          bodyText,
          endpoint,
          modelId: built.model,
          retryAfterHeader: response.headers.get("retry-after"),
        });
      }

      const raw = JSON.parse(bodyText) as {
        job_id?: string;
        status?: string;
        poll_url?: string;
        estimate_rupiah?: number;
      };

      if (!raw.job_id) {
        throw new ProviderError({
          provider: "kiosapi_id",
          code: "UPSTREAM_UNAVAILABLE",
          retryable: false,
          endpoint,
          modelId: built.model,
          message: "Kiosapi.id accepted video request without returning a job_id.",
        });
      }

      return {
        jobId: raw.job_id,
        model: built.model,
        mode: built.mode,
        status: "running",
        pollUrl: raw.poll_url ?? this.url(`/jobs/${raw.job_id}`),
        estimateRupiah:
          typeof raw.estimate_rupiah === "number"
            ? raw.estimate_rupiah
            : built.estimatedCostIdr,
        option: built.option,
        durationSeconds: built.durationSeconds,
        durationMs: Date.now() - started,
      };
    }, retryConfig);
  }

  /**
   * Polls an asynchronous Kiosapi.id job (`GET /v1/jobs/{id}`).
   */
  async getVideoJobStatus(
    jobId: string,
    options: { timeoutMs?: number; retry?: RetryPolicyOptions } = {}
  ): Promise<KiosApiIdJobStatusResult> {
    const cleanId = jobId.trim();
    if (!cleanId) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "VALIDATION_ERROR",
        retryable: false,
        endpoint: this.url("/jobs"),
        message: "Kiosapi.id jobId is required to poll status.",
      });
    }

    const endpoint = this.url(`/jobs/${encodeURIComponent(cleanId)}`);
    const timeoutMs = options.timeoutMs ?? AI_SOCKET_TIMEOUT_MS.videoTaskPoll;
    const started = Date.now();

    return executeWithRetry(async () => {
      let response: Response;
      try {
        response = await this.fetchImpl(endpoint, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const isTimeout = err instanceof Error && err.name === "TimeoutError";
        throw new ProviderError({
          provider: "kiosapi_id",
          code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
          endpoint,
          retryable: true,
          message:
            err instanceof Error
              ? `Kiosapi.id poll network error: ${err.message}`
              : "Kiosapi.id poll network error",
          cause: err,
        });
      }

      const bodyText = await response.text();
      if (!response.ok) {
        throw mapHttpErrorToProviderError({
          provider: "kiosapi_id",
          status: response.status,
          bodyText,
          endpoint,
          retryAfterHeader: response.headers.get("retry-after"),
        });
      }

      const raw = JSON.parse(bodyText) as {
        status?: string;
        video_url?: string;
        audio_url?: string;
        expires_at?: string;
        cost_rupiah?: number;
        error?: string;
      };

      const status: "running" | "succeeded" | "failed" =
        raw.status === "succeeded" || raw.status === "failed" ? raw.status : "running";

      return {
        jobId: cleanId,
        status,
        videoUrl: raw.video_url ?? null,
        audioUrl: raw.audio_url ?? null,
        expiresAt: raw.expires_at ?? null,
        costRupiah: typeof raw.cost_rupiah === "number" ? raw.cost_rupiah : null,
        errorMessage: raw.error ?? null,
        durationMs: Date.now() - started,
      };
    }, options.retry);
  }

  /**
   * Downloads finished MP4 bytes from Kiosapi.id (`GET /v1/jobs/{id}/video`).
   * Maps HTTP 410 cleanly to EXPIRED_ASSET so caller knows clip expired before archiving.
   */
  async downloadVideo(
    jobId: string,
    options: { timeoutMs?: number; retry?: RetryPolicyOptions } = {}
  ): Promise<KiosApiIdDownloadedVideo> {
    const cleanId = jobId.trim();
    if (!cleanId) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "VALIDATION_ERROR",
        retryable: false,
        endpoint: this.url("/jobs"),
        message: "Kiosapi.id jobId is required to download MP4.",
      });
    }

    const endpoint = this.url(`/jobs/${encodeURIComponent(cleanId)}/video`);
    const timeoutMs = options.timeoutMs ?? AI_SOCKET_TIMEOUT_MS.videoContentDownload;
    const started = Date.now();

    return executeWithRetry(async () => {
      let response: Response;
      try {
        response = await this.fetchImpl(endpoint, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const isTimeout = err instanceof Error && err.name === "TimeoutError";
        throw new ProviderError({
          provider: "kiosapi_id",
          code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
          endpoint,
          retryable: true,
          message:
            err instanceof Error
              ? `Kiosapi.id download network error: ${err.message}`
              : "Kiosapi.id download network error",
          cause: err,
        });
      }

      if (!response.ok) {
        const bodyText = await response.text();
        throw mapHttpErrorToProviderError({
          provider: "kiosapi_id",
          status: response.status,
          bodyText,
          endpoint,
          retryAfterHeader: response.headers.get("retry-after"),
        });
      }

      const arrayBuf = await response.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      return {
        jobId: cleanId,
        contentType: response.headers.get("content-type") ?? "video/mp4",
        contentLength: bytes.byteLength,
        bytes,
        durationMs: Date.now() - started,
      };
    }, options.retry);
  }
}

export function createKiosApiIdAdapter(
  options?: KiosApiIdClientOptions
): KiosApiIdAdapter {
  return new KiosApiIdAdapter(options);
}
