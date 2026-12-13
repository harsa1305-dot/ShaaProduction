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
  ttsModel: "xai/grok-tts",
  legacyTtsTurboModel: "minimax/speech-2.8-turbo",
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

export type RuntimeEnvironmentKind =
  | "local"
  | "vercel_preview"
  | "vercel_production"
  | "unknown";

export type ProviderConnectionStatus =
  | "not_configured"
  | "configured_not_verified"
  | "verified"
  | "unauthorized"
  | "provider_unavailable";

export const KIOS_ID_WRONG_ENV_ALIASES = [
  "KIOSAPI_API_KEY",
  "KIOSAPI_ID_API_KEY",
  "KIOS_API_KEY",
] as const;

export interface ProviderEnvKeyDiagnosis {
  expectedKey: "KIOS_ID_API_KEY";
  configured: boolean;
  validFormat: boolean;
  connectionStatus: "not_configured" | "configured_not_verified";
  environment: RuntimeEnvironmentKind;
  /** Misnamed env var keys present in runtime (names only — NEVER values, NEVER used as fallback!). */
  wrongAliasesDetected: string[];
  summary: string;
  ownerActionHint: string | null;
}

export function detectRuntimeEnvironment(
  source: Record<string, string | undefined> = process.env
): RuntimeEnvironmentKind {
  const vercelEnv = (source.VERCEL_ENV ?? "").trim().toLowerCase();
  if (vercelEnv === "production") return "vercel_production";
  if (vercelEnv === "preview") return "vercel_preview";
  if (vercelEnv === "development") return "local";
  if ((source.VERCEL ?? "").trim() === "1") return "unknown";
  return "local";
}

/**
 * Strictly fail-closed guard determining whether operational diagnostic/cache writes
 * (e.g. `provider_logs` verification inserts, `provider_balance_snapshots` live cache)
 * should mutate the shared Supabase database.
 *
 * Returns `true` ONLY under two explicit, non-contradictory conditions:
 *   A. Explicit Production:
 *      - `VERCEL_ENV === "production"`
 *      - `VERCEL_TARGET_ENV` is empty or `"production"`
 *   B. Explicit local development:
 *      - `VERCEL !== "1"`
 *      - `NODE_ENV !== "production"`
 *      - `VERCEL_ENV` is empty or `"development"`
 *      - `VERCEL_TARGET_ENV` is empty or `"development"`
 *
 * Every other condition (Preview, missing System Environment Variables under
 * `NODE_ENV="production"`, `VERCEL="1"` without explicit Production, unknown/custom
 * environments like `"staging"`/`"qa"`/`"custom"`, or conflicting indicators)
 * fails CLOSED (`false`). Never relies on Git branch names.
 */
export function shouldPersistOperationalWrites(
  source: Record<string, string | undefined> = process.env
): boolean {
  const vercel = (source.VERCEL ?? "").trim();
  const vercelEnv = (source.VERCEL_ENV ?? "").trim().toLowerCase();
  const vercelTargetEnv = (source.VERCEL_TARGET_ENV ?? "").trim().toLowerCase();
  const nodeEnv = (source.NODE_ENV ?? "").trim().toLowerCase();

  if (vercelEnv === "preview" || vercelTargetEnv === "preview") {
    return false;
  }

  if (
    vercelEnv === "production" &&
    (vercelTargetEnv === "" || vercelTargetEnv === "production")
  ) {
    return true;
  }

  const isLocalVercelEnv = vercelEnv === "" || vercelEnv === "development";
  const isLocalTargetEnv = vercelTargetEnv === "" || vercelTargetEnv === "development";
  if (
    vercel !== "1" &&
    nodeEnv !== "production" &&
    isLocalVercelEnv &&
    isLocalTargetEnv
  ) {
    return true;
  }

  return false;
}

/**
 * Classifies provider connectivity strictly into the 5 canonical states:
 * `not_configured` | `configured_not_verified` | `verified` | `unauthorized` | `provider_unavailable`.
 */
export function classifyProviderConnectionStatus(params: {
  configured: boolean;
  verifiedAttempted?: boolean;
  ok?: boolean;
  httpStatus?: number | null;
  errorCode?: string | null;
}): ProviderConnectionStatus {
  if (!params.configured) return "not_configured";
  if (!params.verifiedAttempted) return "configured_not_verified";
  if (params.ok) return "verified";
  if (
    params.httpStatus === 401 ||
    params.httpStatus === 403 ||
    params.errorCode === "AUTH_ERROR"
  ) {
    return "unauthorized";
  }
  return "provider_unavailable";
}

/**
 * Audits canonical `KIOS_ID_API_KEY` availability without ever exposing key values
 * or silently falling back to misnamed aliases like `KIOSAPI_API_KEY` / `KIOSAPI_ID_API_KEY`.
 */
export function diagnoseKiosApiIdEnvKey(
  source: Record<string, string | undefined> = process.env
): ProviderEnvKeyDiagnosis {
  const environment = detectRuntimeEnvironment(source);
  const rawVal = (source.KIOS_ID_API_KEY ?? "").trim();
  const configured = rawVal.length > 0;
  const validFormat = rawVal.length >= 12;

  const wrongAliasesDetected: string[] = [];
  for (const alias of KIOS_ID_WRONG_ENV_ALIASES) {
    if ((source[alias] ?? "").trim().length > 0) {
      wrongAliasesDetected.push(alias);
    }
  }

  if (configured && validFormat) {
    const aliasNote =
      wrongAliasesDetected.length > 0
        ? ` Catatan: terdeteksi variabel tidak terpakai (${wrongAliasesDetected.join(", ")}); aplikasi hanya membaca KIOS_ID_API_KEY.`
        : "";
    return {
      expectedKey: "KIOS_ID_API_KEY",
      configured: true,
      validFormat: true,
      connectionStatus: "configured_not_verified",
      environment,
      wrongAliasesDetected,
      summary: `KIOS_ID_API_KEY terkonfigurasi di ${environment} (belum diverifikasi ke API Kiosapi.id).${aliasNote}`,
      ownerActionHint:
        "Klik tombol 'Uji Koneksi' atau 'Refresh Now' (gratis Rp 0) untuk memverifikasi status aktif key.",
    };
  }

  if (configured && !validFormat) {
    return {
      expectedKey: "KIOS_ID_API_KEY",
      configured: true,
      validFormat: false,
      connectionStatus: "not_configured",
      environment,
      wrongAliasesDetected,
      summary: `KIOS_ID_API_KEY terdeteksi di ${environment}, namun format/panjang terlalu pendek (< 12 karakter).`,
      ownerActionHint:
        environment === "local"
          ? "Periksa nilai KIOS_ID_API_KEY di file .env.local lalu restart server lokal."
          : "Perbarui nilai KIOS_ID_API_KEY di Vercel Project Settings → Environment Variables lalu redeploy.",
    };
  }

  const aliasHint =
    wrongAliasesDetected.length > 0
      ? ` Ditemukan variabel dengan nama berbeda: ${wrongAliasesDetected.join(", ")}. Aplikasi mempertahankan nama resmi KIOS_ID_API_KEY dan tidak pernah memakai alias.`
      : "";

  if (environment === "vercel_preview") {
    return {
      expectedKey: "KIOS_ID_API_KEY",
      configured: false,
      validFormat: false,
      connectionStatus: "not_configured",
      environment,
      wrongAliasesDetected,
      summary: `KIOS_ID_API_KEY belum tersedia pada runtime Vercel Preview.${aliasHint}`,
      ownerActionHint:
        "Buka Vercel Project Settings → Environment Variables → tambahkan KIOS_ID_API_KEY dengan target Preview (dan Production saat siap), lalu lakukan Redeploy Preview agar runtime membaca variabel baru.",
    };
  }

  if (environment === "vercel_production") {
    return {
      expectedKey: "KIOS_ID_API_KEY",
      configured: false,
      validFormat: false,
      connectionStatus: "not_configured",
      environment,
      wrongAliasesDetected,
      summary: `KIOS_ID_API_KEY belum tersedia pada runtime Vercel Production.${aliasHint}`,
      ownerActionHint:
        "Buka Vercel Project Settings → Environment Variables → tambahkan KIOS_ID_API_KEY untuk Production lalu redeploy.",
    };
  }

  return {
    expectedKey: "KIOS_ID_API_KEY",
    configured: false,
    validFormat: false,
    connectionStatus: "not_configured",
    environment,
    wrongAliasesDetected,
    summary: `KIOS_ID_API_KEY belum dikonfigurasi pada environment lokal (.env.local).${aliasHint}`,
    ownerActionHint:
      "Tambahkan KIOS_ID_API_KEY=<kunci_kiosapi_id> di .env.local (dan di Vercel Project Settings → Environment Variables → Preview untuk deployment Preview) lalu restart/redeploy.",
  };
}

export interface StudioConfigStatus {
  allReady: boolean;
  supabaseReady: boolean;
  deepseekReady: boolean;
  minimaxReady: boolean;
  kiosapiIdReady: boolean;
  runtimeEnvironment: RuntimeEnvironmentKind;
  kiosapiIdDiagnosis: ProviderEnvKeyDiagnosis;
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
    DEEPSEEK_MODEL: (source.DEEPSEEK_MODEL ?? "deepseek-v4-flash").trim(),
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
      issue: hasRawDeepseekModel ? undefined : "Using default model ID (deepseek-v4-flash)",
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

  const runtimeEnvironment = detectRuntimeEnvironment(source);
  const kiosapiIdDiagnosis = diagnoseKiosApiIdEnvKey(source);

  return {
    allReady: supabaseReady && deepseekReady && minimaxReady,
    supabaseReady,
    deepseekReady,
    minimaxReady,
    kiosapiIdReady,
    runtimeEnvironment,
    kiosapiIdDiagnosis,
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
