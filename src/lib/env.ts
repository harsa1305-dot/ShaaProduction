import { z } from "zod";

/**
 * Verified official provider endpoints hardcoded in backend (Bagian 4).
 * Users NEVER need to enter Sumopod or KiosAPI base URLs.
 */
export const PROVIDER_ENDPOINTS = {
  sumopod: {
    baseUrl: "https://ai.sumopod.com/v1",
    chatCompletions: "https://ai.sumopod.com/v1/chat/completions",
    models: "https://ai.sumopod.com/v1/models",
  },
  kiosapi: {
    baseUrl: "https://kiosapi.com/v1",
    videos: "https://kiosapi.com/v1/videos",
    imagesGenerations: "https://kiosapi.com/v1/images/generations",
    imagesEdits: "https://kiosapi.com/v1/images/edits",
    models: "https://kiosapi.com/v1/models",
  },
  kiosapiId: {
    baseUrl: "https://api.kiosapi.id/v1",
    models: "https://api.kiosapi.id/v1/models",
    saldo: "https://api.kiosapi.id/v1/saldo",
    tier: "https://api.kiosapi.id/v1/tier",
    pemakaian: "https://api.kiosapi.id/v1/pemakaian",
    audioSpeech: "https://api.kiosapi.id/v1/audio/speech",
    videosGenerations: "https://api.kiosapi.id/v1/videos/generations",
    jobs: "https://api.kiosapi.id/v1/jobs",
  },
} as const;

export const REQUIRED_ENV_KEYS = [
  "SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_SECRET_KEY",
  "DEEPSEEK_API_KEY",
  "DEEPSEEK_MODEL",
  "MINIMAX_API_KEY",
  "MINIMAX_MODEL",
] as const;

export type RequiredEnvKey = (typeof REQUIRED_ENV_KEYS)[number];

/**
 * Normalizes SUPABASE_URL in case a user pastes the REST endpoint suffix
 * (e.g., https://xxx.supabase.co/rest/v1/ -> https://xxx.supabase.co).
 */
export function normalizeSupabaseUrl(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  return trimmed.replace(/\/rest\/v1\/?$/i, "").replace(/\/+$/, "");
}

const supabaseUrlSchema = z
  .string()
  .min(1, "SUPABASE_URL is required")
  .url("SUPABASE_URL must be a valid URL")
  .refine(
    (val) => val.startsWith("https://") || val.startsWith("http://localhost") || val.startsWith("http://127.0.0.1"),
    "SUPABASE_URL must use HTTPS (or localhost for local development)"
  );

const nonEmptySchema = z.string().trim().min(1);

export const KIOSAPI_ID_DEFAULTS = {
  baseUrl: PROVIDER_ENDPOINTS.kiosapiId.baseUrl,
  ttsModel: "minimax/speech-2.8-turbo",
  ttsHdModel: "minimax/speech-2.8-hd",
  videoModel: "minimax/h3",
  videoI2vModel: "minimax/h3-i2v",
} as const;

export interface EnvItemStatus {
  key: RequiredEnvKey | "KIOS_ID_API_KEY";
  group: "supabase" | "deepseek" | "minimax" | "kiosapi_id";
  configured: boolean;
  valid: boolean;
  isSecret: boolean;
  /** Safe display value ONLY for non-secret fields (URL host or model ID). Never exposes keys. */
  safePreview: string | null;
  issue?: string;
}

export interface StudioConfigStatus {
  allReady: boolean;
  supabaseReady: boolean;
  deepseekReady: boolean;
  minimaxReady: boolean;
  kiosapiIdReady: boolean;
  items: EnvItemStatus[];
  endpoints: {
    sumopodBaseUrl: string;
    kiosapiBaseUrl: string;
    kiosapiIdBaseUrl: string;
  };
}

function getRawEnv(source: Record<string, string | undefined> = process.env) {
  return {
    SUPABASE_URL: normalizeSupabaseUrl(source.SUPABASE_URL),
    SUPABASE_PUBLISHABLE_KEY: (source.SUPABASE_PUBLISHABLE_KEY ?? "").trim(),
    SUPABASE_SECRET_KEY: (source.SUPABASE_SECRET_KEY ?? "").trim(),
    DEEPSEEK_API_KEY: (source.DEEPSEEK_API_KEY ?? "").trim(),
    DEEPSEEK_MODEL: (source.DEEPSEEK_MODEL ?? "deepseek-v4.1-flash-1017").trim(),
    MINIMAX_API_KEY: (source.MINIMAX_API_KEY ?? "").trim(),
    MINIMAX_MODEL: (source.MINIMAX_MODEL ?? "MiniMax-H3").trim(),
    /** Preserves existing KIOS_ID_API_KEY variable without duplicating API key env vars. */
    KIOS_ID_API_KEY: (source.KIOS_ID_API_KEY ?? "").trim(),
    KIOSAPI_ID_BASE_URL: (
      source.KIOSAPI_ID_BASE_URL ?? KIOSAPI_ID_DEFAULTS.baseUrl
    )
      .trim()
      .replace(/\/+$/, ""),
    KIOSAPI_ID_TTS_MODEL: (
      source.KIOSAPI_ID_TTS_MODEL ?? KIOSAPI_ID_DEFAULTS.ttsModel
    ).trim(),
    KIOSAPI_ID_TTS_HD_MODEL: (
      source.KIOSAPI_ID_TTS_HD_MODEL ?? KIOSAPI_ID_DEFAULTS.ttsHdModel
    ).trim(),
    KIOSAPI_ID_VIDEO_MODEL: (
      source.KIOSAPI_ID_VIDEO_MODEL ?? KIOSAPI_ID_DEFAULTS.videoModel
    ).trim(),
    KIOSAPI_ID_VIDEO_I2V_MODEL: (
      source.KIOSAPI_ID_VIDEO_I2V_MODEL ?? KIOSAPI_ID_DEFAULTS.videoI2vModel
    ).trim(),
  };
}

export function getSupabasePublicConfig(
  source: Record<string, string | undefined> = process.env
): { url: string; publishableKey: string } | null {
  const raw = getRawEnv(source);
  const urlCheck = supabaseUrlSchema.safeParse(raw.SUPABASE_URL);
  const keyCheck = nonEmptySchema.safeParse(raw.SUPABASE_PUBLISHABLE_KEY);
  if (!urlCheck.success || !keyCheck.success) return null;
  return {
    url: urlCheck.data,
    publishableKey: keyCheck.data,
  };
}

/**
 * Server-only Supabase admin config. NEVER call or pass this to client components.
 */
export function getSupabaseAdminConfig(
  source: Record<string, string | undefined> = process.env
): { url: string; secretKey: string } | null {
  const raw = getRawEnv(source);
  const urlCheck = supabaseUrlSchema.safeParse(raw.SUPABASE_URL);
  const keyCheck = nonEmptySchema.safeParse(raw.SUPABASE_SECRET_KEY);
  if (!urlCheck.success || !keyCheck.success) return null;
  return {
    url: urlCheck.data,
    secretKey: keyCheck.data,
  };
}

export function getDeepSeekConfig(
  source: Record<string, string | undefined> = process.env
): { apiKey: string; model: string; baseUrl: string } | null {
  const raw = getRawEnv(source);
  if (!raw.DEEPSEEK_API_KEY || !raw.DEEPSEEK_MODEL) return null;
  return {
    apiKey: raw.DEEPSEEK_API_KEY,
    model: raw.DEEPSEEK_MODEL,
    baseUrl: PROVIDER_ENDPOINTS.sumopod.baseUrl,
  };
}

export function getMiniMaxConfig(
  source: Record<string, string | undefined> = process.env
): { apiKey: string; model: string; baseUrl: string } | null {
  const raw = getRawEnv(source);
  if (!raw.MINIMAX_API_KEY || !raw.MINIMAX_MODEL) return null;
  return {
    apiKey: raw.MINIMAX_API_KEY,
    model: raw.MINIMAX_MODEL,
    baseUrl: PROVIDER_ENDPOINTS.kiosapi.baseUrl,
  };
}

export interface KiosApiIdResolvedConfig {
  apiKey: string;
  baseUrl: string;
  ttsModel: string;
  ttsHdModel: string;
  videoModel: string;
  videoI2vModel: string;
}

/**
 * Server-side Kiosapi.id configuration using the preserved `KIOS_ID_API_KEY` env var.
 * NEVER exposes secret keys to the client.
 */
export function getKiosApiIdConfig(
  source: Record<string, string | undefined> = process.env
): KiosApiIdResolvedConfig | null {
  const raw = getRawEnv(source);
  if (!raw.KIOS_ID_API_KEY) return null;
  return {
    apiKey: raw.KIOS_ID_API_KEY,
    baseUrl: raw.KIOSAPI_ID_BASE_URL || KIOSAPI_ID_DEFAULTS.baseUrl,
    ttsModel: raw.KIOSAPI_ID_TTS_MODEL || KIOSAPI_ID_DEFAULTS.ttsModel,
    ttsHdModel: raw.KIOSAPI_ID_TTS_HD_MODEL || KIOSAPI_ID_DEFAULTS.ttsHdModel,
    videoModel: raw.KIOSAPI_ID_VIDEO_MODEL || KIOSAPI_ID_DEFAULTS.videoModel,
    videoI2vModel: raw.KIOSAPI_ID_VIDEO_I2V_MODEL || KIOSAPI_ID_DEFAULTS.videoI2vModel,
  };
}

/**
 * Returns a sanitized configuration status suitable for displaying in Settings / Dashboard.
 * Strictly NEVER includes secret values, API keys, or key prefixes/suffixes.
 */
export function getStudioConfigStatus(
  source: Record<string, string | undefined> = process.env
): StudioConfigStatus {
  const raw = getRawEnv(source);

  const urlParsed = supabaseUrlSchema.safeParse(raw.SUPABASE_URL);
  let safeSupabaseHost: string | null = null;
  if (urlParsed.success) {
    try {
      safeSupabaseHost = new URL(urlParsed.data).origin;
    } catch {
      safeSupabaseHost = null;
    }
  }

  const hasRawDeepseekModel = Boolean((source.DEEPSEEK_MODEL ?? "").trim());
  const hasRawMinimaxModel = Boolean((source.MINIMAX_MODEL ?? "").trim());

  const items: EnvItemStatus[] = [
    {
      key: "SUPABASE_URL",
      group: "supabase",
      configured: Boolean(raw.SUPABASE_URL),
      valid: urlParsed.success,
      isSecret: false,
      safePreview: safeSupabaseHost,
      issue: urlParsed.success ? undefined : "Invalid or missing Supabase Project URL",
    },
    {
      key: "SUPABASE_PUBLISHABLE_KEY",
      group: "supabase",
      configured: Boolean(raw.SUPABASE_PUBLISHABLE_KEY),
      valid: raw.SUPABASE_PUBLISHABLE_KEY.length >= 16,
      isSecret: true,
      safePreview: null,
      issue:
        raw.SUPABASE_PUBLISHABLE_KEY.length >= 16
          ? undefined
          : "Missing or malformed Supabase Publishable Key",
    },
    {
      key: "SUPABASE_SECRET_KEY",
      group: "supabase",
      configured: Boolean(raw.SUPABASE_SECRET_KEY),
      valid: raw.SUPABASE_SECRET_KEY.length >= 16,
      isSecret: true,
      safePreview: null,
      issue:
        raw.SUPABASE_SECRET_KEY.length >= 16
          ? undefined
          : "Missing or malformed Supabase Secret Key (server-only)",
    },
    {
      key: "DEEPSEEK_API_KEY",
      group: "deepseek",
      configured: Boolean(raw.DEEPSEEK_API_KEY),
      valid: raw.DEEPSEEK_API_KEY.length >= 12,
      isSecret: true,
      safePreview: null,
      issue:
        raw.DEEPSEEK_API_KEY.length >= 12 ? undefined : "Missing Sumopod API Key",
    },
    {
      key: "DEEPSEEK_MODEL",
      group: "deepseek",
      configured: hasRawDeepseekModel,
      valid: Boolean(raw.DEEPSEEK_MODEL),
      isSecret: false,
      safePreview: raw.DEEPSEEK_MODEL || null,
      issue: hasRawDeepseekModel ? undefined : "Using default model ID (deepseek-v4.1-flash-1017)",
    },
    {
      key: "MINIMAX_API_KEY",
      group: "minimax",
      configured: Boolean(raw.MINIMAX_API_KEY),
      valid: raw.MINIMAX_API_KEY.length >= 12,
      isSecret: true,
      safePreview: null,
      issue:
        raw.MINIMAX_API_KEY.length >= 12 ? undefined : "Missing KiosAPI Key",
    },
    {
      key: "MINIMAX_MODEL",
      group: "minimax",
      configured: hasRawMinimaxModel,
      valid: Boolean(raw.MINIMAX_MODEL),
      isSecret: false,
      safePreview: raw.MINIMAX_MODEL || null,
      issue: hasRawMinimaxModel ? undefined : "Set MINIMAX_MODEL=MiniMax-H3",
    },
    {
      key: "KIOS_ID_API_KEY",
      group: "kiosapi_id",
      configured: Boolean(raw.KIOS_ID_API_KEY),
      valid: raw.KIOS_ID_API_KEY.length >= 12,
      isSecret: true,
      safePreview: null,
      issue:
        raw.KIOS_ID_API_KEY.length >= 12
          ? undefined
          : "Missing Kiosapi.id API Key (KIOS_ID_API_KEY)",
    },
  ];

  const supabaseReady = items
    .filter((i) => i.group === "supabase")
    .every((i) => i.configured && i.valid);
  const deepseekReady = items
    .filter((i) => i.group === "deepseek")
    .every((i) => i.valid && (i.key !== "DEEPSEEK_API_KEY" || i.configured));
  const minimaxReady = items
    .filter((i) => i.group === "minimax")
    .every((i) => i.valid && (i.key !== "MINIMAX_API_KEY" || i.configured));
  const kiosapiIdReady = items
    .filter((i) => i.group === "kiosapi_id")
    .every((i) => i.configured && i.valid);

  return {
    allReady: supabaseReady && deepseekReady && minimaxReady,
    supabaseReady,
    deepseekReady,
    minimaxReady,
    kiosapiIdReady,
    items,
    endpoints: {
      sumopodBaseUrl: PROVIDER_ENDPOINTS.sumopod.baseUrl,
      kiosapiBaseUrl: PROVIDER_ENDPOINTS.kiosapi.baseUrl,
      kiosapiIdBaseUrl: raw.KIOSAPI_ID_BASE_URL || KIOSAPI_ID_DEFAULTS.baseUrl,
    },
  };
}

/**
 * Redacts potential secrets/API keys from strings before logging or error display.
 */
export function sanitizeSecrets(input: string): string {
  return input
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_API_KEY]")
    .replace(/\bkios_(?:live|test)_[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_KIOSAPI_ID_KEY]")
    .replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_SUPABASE_KEY]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
}
