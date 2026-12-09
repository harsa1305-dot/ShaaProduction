import type {
  EnvItemStatus,
  ProviderConnectionStatus,
  ProviderEnvKeyDiagnosis,
  RuntimeEnvironmentKind,
  StudioConfigStatus,
} from "@/lib/env";
import type { AudioCapabilityStatus } from "./audio-adapter";
import type { KiosApiIdVerificationResult } from "./kiosapi-id";
import type { KiosApiVerificationResult } from "./kiosapi-minimax";
import type { SumopodVerificationResult } from "./sumopod-deepseek";

export type EnvVerificationStatus =
  | "verified"
  | "ready"
  | "configured_not_verified"
  | "not_configured"
  | "failed";

export type TargetEnvVariableKey =
  | "SUPABASE_URL"
  | "SUPABASE_PUBLISHABLE_KEY"
  | "SUPABASE_SECRET_KEY"
  | "DEEPSEEK_API_KEY"
  | "DEEPSEEK_MODEL"
  | "MINIMAX_API_KEY"
  | "MINIMAX_MODEL"
  | "KIOS_ID_API_KEY";

export interface SupabaseVerificationSummary {
  urlValid: boolean;
  connectionOk: boolean;
  publishableKeyAuthOk: boolean;
  secretKeyReadOnlySelectOk: boolean;
  durationMs: number;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface EnvVariableVerificationItem {
  key: TargetEnvVariableKey;
  group: "supabase" | "deepseek" | "minimax" | "kiosapi_id";
  isSecret: boolean;
  configured: boolean;
  valid: boolean;
  /** Safe display value ONLY for non-secret fields (URL origin or model ID). Always null for secrets. */
  safePreview: string | null;
  status: EnvVerificationStatus;
  /** Human-readable verification check source (never contains credentials). */
  verificationSource: string;
  detailId: string;
  detailEn: string;
  latencyMs: number | null;
}

export interface UnifiedEnvVerificationReport {
  verifiedAt: string | null;
  expiresAt: string | null;
  ttlMs: number;
  runtimeEnvironment: RuntimeEnvironmentKind;
  overallStatus: "unverified" | "all_passed" | "partial_failure" | "failed";
  summary: {
    total: number;
    passed: number;
    verified: number;
    ready: number;
    configuredNotVerified: number;
    notConfigured: number;
    failed: number;
  };
  items: EnvVariableVerificationItem[];
}

export interface UnifiedProviderVerifyPayload {
  verifiedAt: string;
  billedCostUsd: number;
  billedCostIdr: number;
  runtimeEnvironment: RuntimeEnvironmentKind;
  connectionStatuses: {
    sumopod: ProviderConnectionStatus;
    kiosapi: ProviderConnectionStatus;
    kiosapi_id: ProviderConnectionStatus;
  };
  kiosapiIdDiagnosis: ProviderEnvKeyDiagnosis;
  supabase: SupabaseVerificationSummary;
  envVerification: UnifiedEnvVerificationReport;
  sumopod: SumopodVerificationResult;
  kiosapi: KiosApiVerificationResult;
  kiosapiId: KiosApiIdVerificationResult;
  audioCapabilities: AudioCapabilityStatus;
}

export const ENV_VERIFICATION_STORAGE_KEY = "shaa.settings.env_verification.v1";
export const ENV_VERIFICATION_SCHEMA_VERSION = 1;
/** Browser session cache TTL for live verification metadata (10 minutes). */
export const ENV_VERIFICATION_TTL_MS = 10 * 60 * 1000;

interface StoredVerificationEnvelope {
  version: number;
  savedAt: string;
  expiresAt: string;
  payload: UnifiedProviderVerifyPayload;
}

export type CachedVerificationReadResult =
  | { state: "empty" }
  | { state: "expired"; lastVerifiedAt: string | null }
  | { state: "fresh"; payload: UnifiedProviderVerifyPayload; remainingMs: number };

const VERIFICATION_SOURCES: Record<TargetEnvVariableKey, string> = {
  SUPABASE_URL: "Valid URL + Supabase connection",
  SUPABASE_PUBLISHABLE_KEY: "Authenticated owner verification",
  SUPABASE_SECRET_KEY: "Service-role read-only SELECT",
  DEEPSEEK_API_KEY: "Sumopod GET /v1/models",
  DEEPSEEK_MODEL: "Sumopod exact catalog model ID",
  MINIMAX_API_KEY: "KiosAPI.com GET /v1/models",
  MINIMAX_MODEL: "KiosAPI.com exact catalog model ID",
  KIOS_ID_API_KEY: "Kiosapi.id GET /v1/models + /v1/saldo + /v1/tier",
};

/**
 * Redacts potential secrets/API keys/JWTs from safe diagnostic strings before
 * returning them to the browser or storing metadata in sessionStorage.
 */
export function redactSecretTokens(input: string): string {
  return input
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_API_KEY]")
    .replace(/\bkios_(?:live|test)_[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_KIOSAPI_ID_KEY]")
    .replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_SUPABASE_KEY]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_JWT]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
}

function summarizeItems(items: EnvVariableVerificationItem[]) {
  let verified = 0;
  let ready = 0;
  let configuredNotVerified = 0;
  let notConfigured = 0;
  let failed = 0;

  for (const item of items) {
    switch (item.status) {
      case "verified":
        verified += 1;
        break;
      case "ready":
        ready += 1;
        break;
      case "configured_not_verified":
        configuredNotVerified += 1;
        break;
      case "not_configured":
        notConfigured += 1;
        break;
      case "failed":
        failed += 1;
        break;
    }
  }

  const total = items.length;
  const passed = verified + ready;

  return {
    total,
    passed,
    verified,
    ready,
    configuredNotVerified,
    notConfigured,
    failed,
  };
}

function computeOverallStatus(
  summary: UnifiedEnvVerificationReport["summary"],
  verifiedAt: string | null
): UnifiedEnvVerificationReport["overallStatus"] {
  if (!verifiedAt) return "unverified";
  if (
    summary.total > 0 &&
    summary.passed === summary.total &&
    summary.failed === 0 &&
    summary.notConfigured === 0 &&
    summary.configuredNotVerified === 0
  ) {
    return "all_passed";
  }
  if (summary.passed > 0) {
    return "partial_failure";
  }
  return "failed";
}

function safePreviewOf(item: EnvItemStatus): string | null {
  return item.isSecret ? null : item.safePreview;
}

/**
 * Builds the honest pre-verification (or post-expiration) Environment Variables report
 * strictly from sanitized static config status. Never marks unverified secrets as green.
 */
export function buildInitialEnvVerification(
  envStatus: Pick<StudioConfigStatus, "items" | "runtimeEnvironment">,
  ttlMs = ENV_VERIFICATION_TTL_MS
): UnifiedEnvVerificationReport {
  const items: EnvVariableVerificationItem[] = envStatus.items.map((item) => {
    const key = item.key as TargetEnvVariableKey;
    const isModelWithDefault =
      (key === "DEEPSEEK_MODEL" || key === "MINIMAX_MODEL") && item.valid;
    const isPresentAndValid = (item.configured && item.valid) || isModelWithDefault;

    if (!isPresentAndValid) {
      return {
        key,
        group: item.group,
        isSecret: item.isSecret,
        configured: item.configured,
        valid: item.valid,
        safePreview: safePreviewOf(item),
        status: "not_configured",
        verificationSource: VERIFICATION_SOURCES[key],
        detailId: item.issue
          ? redactSecretTokens(item.issue)
          : "Variabel wajib belum dikonfigurasi.",
        detailEn: item.issue
          ? redactSecretTokens(item.issue)
          : "Required variable is not configured.",
        latencyMs: null,
      };
    }

    return {
      key,
      group: item.group,
      isSecret: item.isSecret,
      configured: item.configured,
      valid: item.valid,
      safePreview: safePreviewOf(item),
      status: "configured_not_verified",
      verificationSource: VERIFICATION_SOURCES[key],
      detailId: "Terkonfigurasi; klik Uji Koneksi & Model ID untuk verifikasi aktual.",
      detailEn: "Configured; click Verify Connections & Models to run live verification.",
      latencyMs: null,
    };
  });

  const summary = summarizeItems(items);
  return {
    verifiedAt: null,
    expiresAt: null,
    ttlMs,
    runtimeEnvironment: envStatus.runtimeEnvironment,
    overallStatus: "unverified",
    summary,
    items,
  };
}

export interface BuildUnifiedEnvVerificationInput {
  envStatus: Pick<StudioConfigStatus, "items" | "runtimeEnvironment">;
  supabase: SupabaseVerificationSummary;
  sumopod: SumopodVerificationResult;
  kiosapi: KiosApiVerificationResult;
  kiosapiId: KiosApiIdVerificationResult;
  verifiedAt?: string;
  ttlMs?: number;
}

/**
 * Normalizes all 8 target Environment Variables against actual live verification
 * outcomes (Supabase owner auth + read-only service-role SELECT, Sumopod, KiosAPI.com,
 * and Kiosapi.id). Strictly prevents false greens on any partial or total failure.
 */
export function buildUnifiedEnvVerification(
  input: BuildUnifiedEnvVerificationInput
): UnifiedEnvVerificationReport {
  const verifiedAt = input.verifiedAt ?? new Date().toISOString();
  const ttlMs = input.ttlMs ?? ENV_VERIFICATION_TTL_MS;
  const verifiedMs = Date.parse(verifiedAt);
  const expiresAt = new Date(
    (Number.isFinite(verifiedMs) ? verifiedMs : Date.now()) + ttlMs
  ).toISOString();

  const byKey = new Map<string, EnvItemStatus>(
    input.envStatus.items.map((item) => [item.key, item])
  );
  const deepseekKeyReady = Boolean(
    byKey.get("DEEPSEEK_API_KEY")?.configured && byKey.get("DEEPSEEK_API_KEY")?.valid
  );
  const minimaxKeyReady = Boolean(
    byKey.get("MINIMAX_API_KEY")?.configured && byKey.get("MINIMAX_API_KEY")?.valid
  );

  const items: EnvVariableVerificationItem[] = input.envStatus.items.map((item) => {
    const key = item.key as TargetEnvVariableKey;
    const verificationSource = VERIFICATION_SOURCES[key];
    const safePreview = safePreviewOf(item);

    switch (key) {
      case "SUPABASE_URL": {
        if (!item.configured || !item.valid) {
          return {
            key,
            group: item.group,
            isSecret: false,
            configured: item.configured,
            valid: item.valid,
            safePreview,
            status: "not_configured",
            verificationSource,
            detailId: "URL Supabase belum dikonfigurasi atau format tidak valid.",
            detailEn: "Supabase URL is missing or invalid.",
            latencyMs: null,
          };
        }
        if (input.supabase.urlValid && input.supabase.connectionOk) {
          return {
            key,
            group: item.group,
            isSecret: false,
            configured: true,
            valid: true,
            safePreview,
            status: "verified",
            verificationSource,
            detailId: "URL valid dan koneksi Supabase berhasil diverifikasi.",
            detailEn: "Valid URL and live Supabase connection verified.",
            latencyMs: input.supabase.durationMs,
          };
        }
        return {
          key,
          group: item.group,
          isSecret: false,
          configured: true,
          valid: true,
          safePreview,
          status: "failed",
          verificationSource,
          detailId: input.supabase.errorMessage
            ? redactSecretTokens(input.supabase.errorMessage)
            : "Koneksi Supabase gagal diverifikasi.",
          detailEn: input.supabase.errorMessage
            ? redactSecretTokens(input.supabase.errorMessage)
            : "Supabase connection verification failed.",
          latencyMs: input.supabase.durationMs,
        };
      }

      case "SUPABASE_PUBLISHABLE_KEY": {
        if (!item.configured || !item.valid) {
          return {
            key,
            group: item.group,
            isSecret: true,
            configured: item.configured,
            valid: item.valid,
            safePreview: null,
            status: "not_configured",
            verificationSource,
            detailId: "SUPABASE_PUBLISHABLE_KEY belum dikonfigurasi atau tidak valid.",
            detailEn: "SUPABASE_PUBLISHABLE_KEY is missing or malformed.",
            latencyMs: null,
          };
        }
        if (input.supabase.publishableKeyAuthOk) {
          return {
            key,
            group: item.group,
            isSecret: true,
            configured: true,
            valid: true,
            safePreview: null,
            status: "verified",
            verificationSource,
            detailId: "Autentikasi sesi owner Supabase terverifikasi.",
            detailEn: "Authenticated owner session verified via Supabase Auth.",
            latencyMs: input.supabase.durationMs,
          };
        }
        return {
          key,
          group: item.group,
          isSecret: true,
          configured: true,
          valid: true,
          safePreview: null,
          status: "failed",
          verificationSource,
          detailId: "Verifikasi autentikasi owner Supabase gagal.",
          detailEn: "Supabase owner authentication verification failed.",
          latencyMs: input.supabase.durationMs,
        };
      }

      case "SUPABASE_SECRET_KEY": {
        if (!item.configured || !item.valid) {
          return {
            key,
            group: item.group,
            isSecret: true,
            configured: item.configured,
            valid: item.valid,
            safePreview: null,
            status: "not_configured",
            verificationSource,
            detailId: "SUPABASE_SECRET_KEY (server-only) belum dikonfigurasi.",
            detailEn: "SUPABASE_SECRET_KEY (server-only) is missing or malformed.",
            latencyMs: null,
          };
        }
        if (input.supabase.secretKeyReadOnlySelectOk) {
          return {
            key,
            group: item.group,
            isSecret: true,
            configured: true,
            valid: true,
            safePreview: null,
            status: "verified",
            verificationSource,
            detailId: "Pemeriksaan service-role SELECT read-only berhasil (0 tulis).",
            detailEn: "Service-role read-only SELECT verification succeeded (0 writes).",
            latencyMs: input.supabase.durationMs,
          };
        }
        return {
          key,
          group: item.group,
          isSecret: true,
          configured: true,
          valid: true,
          safePreview: null,
          status: "failed",
          verificationSource,
          detailId: "Pemeriksaan service-role SELECT read-only gagal.",
          detailEn: "Service-role read-only SELECT check failed.",
          latencyMs: input.supabase.durationMs,
        };
      }

      case "DEEPSEEK_API_KEY": {
        if (!item.configured || !item.valid) {
          return {
            key,
            group: item.group,
            isSecret: true,
            configured: item.configured,
            valid: item.valid,
            safePreview: null,
            status: "not_configured",
            verificationSource,
            detailId: "DEEPSEEK_API_KEY belum dikonfigurasi.",
            detailEn: "DEEPSEEK_API_KEY is not configured.",
            latencyMs: null,
          };
        }
        if (input.sumopod.ok) {
          return {
            key,
            group: item.group,
            isSecret: true,
            configured: true,
            valid: true,
            safePreview: null,
            status: "verified",
            verificationSource,
            detailId: `Koneksi Sumopod GET /v1/models berhasil (${input.sumopod.totalModelsAvailable} model).`,
            detailEn: `Sumopod GET /v1/models succeeded (${input.sumopod.totalModelsAvailable} models).`,
            latencyMs: input.sumopod.durationMs,
          };
        }
        return {
          key,
          group: item.group,
          isSecret: true,
          configured: true,
          valid: true,
          safePreview: null,
          status: "failed",
          verificationSource,
          detailId: redactSecretTokens(
            input.sumopod.error?.message ?? "Koneksi Sumopod gagal diverifikasi."
          ),
          detailEn: redactSecretTokens(
            input.sumopod.error?.message ?? "Sumopod connection verification failed."
          ),
          latencyMs: input.sumopod.durationMs,
        };
      }

      case "DEEPSEEK_MODEL": {
        if (!item.valid) {
          return {
            key,
            group: item.group,
            isSecret: false,
            configured: item.configured,
            valid: false,
            safePreview,
            status: "not_configured",
            verificationSource,
            detailId: "DEEPSEEK_MODEL belum dikonfigurasi.",
            detailEn: "DEEPSEEK_MODEL is not configured.",
            latencyMs: null,
          };
        }
        if (!deepseekKeyReady) {
          return {
            key,
            group: item.group,
            isSecret: false,
            configured: item.configured,
            valid: true,
            safePreview,
            status: "configured_not_verified",
            verificationSource,
            detailId: "Belum dapat mencocokkan katalog karena DEEPSEEK_API_KEY belum diisi.",
            detailEn: "Cannot match catalog because DEEPSEEK_API_KEY is missing.",
            latencyMs: null,
          };
        }
        if (!input.sumopod.ok) {
          return {
            key,
            group: item.group,
            isSecret: false,
            configured: item.configured,
            valid: true,
            safePreview,
            status: "failed",
            verificationSource,
            detailId: "Gagal memverifikasi model karena koneksi Sumopod bermasalah.",
            detailEn: "Unable to verify model because Sumopod request failed.",
            latencyMs: input.sumopod.durationMs,
          };
        }
        if (input.sumopod.configuredModelFound) {
          return {
            key,
            group: item.group,
            isSecret: false,
            configured: item.configured,
            valid: true,
            safePreview: input.sumopod.configuredModel || safePreview,
            status: "ready",
            verificationSource,
            detailId: `Model "${input.sumopod.configuredModel}" cocok persis dengan katalog Sumopod.`,
            detailEn: `Model "${input.sumopod.configuredModel}" matches live Sumopod catalog.`,
            latencyMs: input.sumopod.durationMs,
          };
        }
        const suggestion = input.sumopod.suggestedModelId;
        return {
          key,
          group: item.group,
          isSecret: false,
          configured: item.configured,
          valid: true,
          safePreview: input.sumopod.configuredModel || safePreview,
          status: "failed",
          verificationSource,
          detailId: suggestion
            ? `Model "${input.sumopod.configuredModel}" tidak ditemukan di katalog Sumopod (saran: ${suggestion}).`
            : `Model "${input.sumopod.configuredModel}" tidak ditemukan di katalog Sumopod.`,
          detailEn: suggestion
            ? `Model "${input.sumopod.configuredModel}" not found in Sumopod catalog (suggested: ${suggestion}).`
            : `Model "${input.sumopod.configuredModel}" not found in Sumopod catalog.`,
          latencyMs: input.sumopod.durationMs,
        };
      }

      case "MINIMAX_API_KEY": {
        if (!item.configured || !item.valid) {
          return {
            key,
            group: item.group,
            isSecret: true,
            configured: item.configured,
            valid: item.valid,
            safePreview: null,
            status: "not_configured",
            verificationSource,
            detailId: "MINIMAX_API_KEY (KiosAPI.com) belum dikonfigurasi.",
            detailEn: "MINIMAX_API_KEY (KiosAPI.com) is not configured.",
            latencyMs: null,
          };
        }
        if (input.kiosapi.ok) {
          return {
            key,
            group: item.group,
            isSecret: true,
            configured: true,
            valid: true,
            safePreview: null,
            status: "verified",
            verificationSource,
            detailId: `Koneksi KiosAPI.com GET /v1/models berhasil (${input.kiosapi.totalModelsAvailable} model).`,
            detailEn: `KiosAPI.com GET /v1/models succeeded (${input.kiosapi.totalModelsAvailable} models).`,
            latencyMs: input.kiosapi.durationMs,
          };
        }
        return {
          key,
          group: item.group,
          isSecret: true,
          configured: true,
          valid: true,
          safePreview: null,
          status: "failed",
          verificationSource,
          detailId: redactSecretTokens(
            input.kiosapi.error?.message ?? "Koneksi KiosAPI.com gagal diverifikasi."
          ),
          detailEn: redactSecretTokens(
            input.kiosapi.error?.message ?? "KiosAPI.com connection verification failed."
          ),
          latencyMs: input.kiosapi.durationMs,
        };
      }

      case "MINIMAX_MODEL": {
        if (!item.valid) {
          return {
            key,
            group: item.group,
            isSecret: false,
            configured: item.configured,
            valid: false,
            safePreview,
            status: "not_configured",
            verificationSource,
            detailId: "MINIMAX_MODEL belum dikonfigurasi.",
            detailEn: "MINIMAX_MODEL is not configured.",
            latencyMs: null,
          };
        }
        if (!minimaxKeyReady) {
          return {
            key,
            group: item.group,
            isSecret: false,
            configured: item.configured,
            valid: true,
            safePreview,
            status: "configured_not_verified",
            verificationSource,
            detailId: "Belum dapat mencocokkan katalog karena MINIMAX_API_KEY belum diisi.",
            detailEn: "Cannot match catalog because MINIMAX_API_KEY is missing.",
            latencyMs: null,
          };
        }
        if (!input.kiosapi.ok) {
          return {
            key,
            group: item.group,
            isSecret: false,
            configured: item.configured,
            valid: true,
            safePreview,
            status: "failed",
            verificationSource,
            detailId: "Gagal memverifikasi model karena koneksi KiosAPI.com bermasalah.",
            detailEn: "Unable to verify model because KiosAPI.com request failed.",
            latencyMs: input.kiosapi.durationMs,
          };
        }
        if (input.kiosapi.configuredModelFound) {
          return {
            key,
            group: item.group,
            isSecret: false,
            configured: item.configured,
            valid: true,
            safePreview: input.kiosapi.configuredModel || safePreview,
            status: "ready",
            verificationSource,
            detailId: `Model "${input.kiosapi.configuredModel}" cocok persis dengan katalog KiosAPI.com.`,
            detailEn: `Model "${input.kiosapi.configuredModel}" matches live KiosAPI.com catalog.`,
            latencyMs: input.kiosapi.durationMs,
          };
        }
        return {
          key,
          group: item.group,
          isSecret: false,
          configured: item.configured,
          valid: true,
          safePreview: input.kiosapi.configuredModel || safePreview,
          status: "failed",
          verificationSource,
          detailId: `Model "${input.kiosapi.configuredModel}" tidak ditemukan pada grup token KiosAPI.com.`,
          detailEn: `Model "${input.kiosapi.configuredModel}" not found in KiosAPI.com token group.`,
          latencyMs: input.kiosapi.durationMs,
        };
      }

      case "KIOS_ID_API_KEY": {
        if (!item.configured || !item.valid) {
          return {
            key,
            group: item.group,
            isSecret: true,
            configured: item.configured,
            valid: item.valid,
            safePreview: null,
            status: "not_configured",
            verificationSource,
            detailId: "KIOS_ID_API_KEY (Kiosapi.id) belum dikonfigurasi pada environment ini.",
            detailEn: "KIOS_ID_API_KEY (Kiosapi.id) is not configured in this environment.",
            latencyMs: null,
          };
        }
        if (input.kiosapiId.ok) {
          return {
            key,
            group: item.group,
            isSecret: true,
            configured: true,
            valid: true,
            safePreview: null,
            status: "verified",
            verificationSource,
            detailId: `Kiosapi.id terverifikasi (/v1/models, /v1/saldo, /v1/tier — ${input.kiosapiId.totalModelsAvailable} model).`,
            detailEn: `Kiosapi.id verified (/v1/models, /v1/saldo, /v1/tier — ${input.kiosapiId.totalModelsAvailable} models).`,
            latencyMs: input.kiosapiId.durationMs,
          };
        }
        return {
          key,
          group: item.group,
          isSecret: true,
          configured: true,
          valid: true,
          safePreview: null,
          status: "failed",
          verificationSource,
          detailId: redactSecretTokens(
            input.kiosapiId.error?.message ?? "Verifikasi Kiosapi.id gagal."
          ),
          detailEn: redactSecretTokens(
            input.kiosapiId.error?.message ?? "Kiosapi.id verification failed."
          ),
          latencyMs: input.kiosapiId.durationMs,
        };
      }
    }
  });

  const summary = summarizeItems(items);
  return {
    verifiedAt,
    expiresAt,
    ttlMs,
    runtimeEnvironment: input.envStatus.runtimeEnvironment,
    overallStatus: computeOverallStatus(summary, verifiedAt),
    summary,
    items,
  };
}

/**
 * Builds an honest failure report on the client when `POST /api/providers/verify`
 * fails at the Supabase owner-auth / service-role gate (HTTP 401, 403, or 503).
 * Guarantees ZERO Supabase rows appear green when authentication or service-role SELECT fails.
 */
export function buildAuthFailureEnvVerification(
  envStatus: Pick<StudioConfigStatus, "items" | "runtimeEnvironment">,
  failure: {
    httpStatus: number;
    errorCode?: string | null;
    errorMessage?: string | null;
    verifiedAt?: string;
    ttlMs?: number;
  }
): UnifiedEnvVerificationReport {
  const verifiedAt = failure.verifiedAt ?? new Date().toISOString();
  const ttlMs = failure.ttlMs ?? ENV_VERIFICATION_TTL_MS;
  const verifiedMs = Date.parse(verifiedAt);
  const expiresAt = new Date(
    (Number.isFinite(verifiedMs) ? verifiedMs : Date.now()) + ttlMs
  ).toISOString();

  const code = (failure.errorCode ?? "").toUpperCase();
  const safeMsg = redactSecretTokens(
    failure.errorMessage ?? `HTTP ${failure.httpStatus}`
  );
  const isAuthError =
    failure.httpStatus === 401 ||
    failure.httpStatus === 403 ||
    code === "UNAUTHORIZED" ||
    code === "OWNER_FORBIDDEN";
  const isServiceRoleError =
    code === "OWNER_VERIFICATION_FAILED" ||
    (failure.httpStatus === 503 && code !== "CONFIG_ERROR");

  const base = buildInitialEnvVerification(envStatus, ttlMs);
  const items: EnvVariableVerificationItem[] = base.items.map((item) => {
    if (item.group !== "supabase") {
      return item;
    }
    if (item.status === "not_configured") {
      return item;
    }
    if (item.key === "SUPABASE_URL") {
      return {
        ...item,
        status: "failed",
        detailId: `Verifikasi koneksi Supabase gagal (${safeMsg}).`,
        detailEn: `Supabase connection verification failed (${safeMsg}).`,
      };
    }
    if (item.key === "SUPABASE_PUBLISHABLE_KEY") {
      if (isAuthError || code === "CONFIG_ERROR") {
        return {
          ...item,
          status: "failed",
          detailId: `Autentikasi owner Supabase gagal (${safeMsg}).`,
          detailEn: `Supabase owner authentication failed (${safeMsg}).`,
        };
      }
      return {
        ...item,
        status: "configured_not_verified",
        detailId: "Belum terverifikasi penuh karena pemeriksaan profil owner gagal.",
        detailEn: "Not fully verified because owner profile verification failed.",
      };
    }
    if (item.key === "SUPABASE_SECRET_KEY") {
      if (isServiceRoleError || code === "CONFIG_ERROR") {
        return {
          ...item,
          status: "failed",
          detailId: `Pemeriksaan service-role SELECT gagal (${safeMsg}).`,
          detailEn: `Service-role SELECT verification failed (${safeMsg}).`,
        };
      }
      return {
        ...item,
        status: "configured_not_verified",
        detailId: "Belum dijalankan karena autentikasi owner gagal terlebih dahulu.",
        detailEn: "Skipped because owner authentication failed first.",
      };
    }
    return item;
  });

  const summary = summarizeItems(items);
  return {
    verifiedAt,
    expiresAt,
    ttlMs,
    runtimeEnvironment: envStatus.runtimeEnvironment,
    overallStatus: computeOverallStatus(summary, verifiedAt),
    summary,
    items,
  };
}

/**
 * Ensures zero secret values or accidental token strings exist anywhere in a
 * verification payload before saving to browser sessionStorage or React state.
 */
export function sanitizeVerifyPayloadForClient(
  payload: UnifiedProviderVerifyPayload
): UnifiedProviderVerifyPayload {
  return {
    ...payload,
    supabase: {
      ...payload.supabase,
      errorMessage: payload.supabase.errorMessage
        ? redactSecretTokens(payload.supabase.errorMessage)
        : payload.supabase.errorMessage,
    },
    sumopod: {
      ...payload.sumopod,
      error: payload.sumopod.error
        ? {
            ...payload.sumopod.error,
            message: redactSecretTokens(payload.sumopod.error.message),
          }
        : undefined,
    },
    kiosapi: {
      ...payload.kiosapi,
      tokenGroupHint: payload.kiosapi.tokenGroupHint
        ? redactSecretTokens(payload.kiosapi.tokenGroupHint)
        : null,
      error: payload.kiosapi.error
        ? {
            ...payload.kiosapi.error,
            message: redactSecretTokens(payload.kiosapi.error.message),
          }
        : undefined,
    },
    kiosapiId: {
      ...payload.kiosapiId,
      error: payload.kiosapiId.error
        ? {
            ...payload.kiosapiId.error,
            message: redactSecretTokens(payload.kiosapiId.error.message),
          }
        : undefined,
    },
    kiosapiIdDiagnosis: {
      ...payload.kiosapiIdDiagnosis,
      summary: redactSecretTokens(payload.kiosapiIdDiagnosis.summary),
      ownerActionHint: payload.kiosapiIdDiagnosis.ownerActionHint
        ? redactSecretTokens(payload.kiosapiIdDiagnosis.ownerActionHint)
        : null,
    },
    envVerification: {
      ...payload.envVerification,
      items: payload.envVerification.items.map((item) => ({
        ...item,
        safePreview: item.isSecret ? null : item.safePreview,
        detailId: redactSecretTokens(item.detailId),
        detailEn: redactSecretTokens(item.detailEn),
      })),
    },
  };
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function writeCachedVerificationPayload(
  storage: StorageLike | null | undefined,
  payload: UnifiedProviderVerifyPayload,
  nowMs = Date.now()
): void {
  if (!storage) return;
  const sanitized = sanitizeVerifyPayloadForClient(payload);
  const ttlMs = sanitized.envVerification.ttlMs || ENV_VERIFICATION_TTL_MS;
  const verifiedMs = Date.parse(sanitized.verifiedAt);
  const baseMs = Number.isFinite(verifiedMs) ? verifiedMs : nowMs;
  const expiresAt =
    sanitized.envVerification.expiresAt ?? new Date(baseMs + ttlMs).toISOString();

  const envelope: StoredVerificationEnvelope = {
    version: ENV_VERIFICATION_SCHEMA_VERSION,
    savedAt: new Date(nowMs).toISOString(),
    expiresAt,
    payload: sanitized,
  };

  try {
    storage.setItem(ENV_VERIFICATION_STORAGE_KEY, JSON.stringify(envelope));
  } catch {
    // Ignore browser quota / private mode storage errors safely
  }
}

export function readCachedVerificationPayload(
  storage: StorageLike | null | undefined,
  options?: {
    nowMs?: number;
    expectedRuntimeEnvironment?: RuntimeEnvironmentKind;
  }
): CachedVerificationReadResult {
  if (!storage) return { state: "empty" };
  const nowMs = options?.nowMs ?? Date.now();

  let raw: string | null = null;
  try {
    raw = storage.getItem(ENV_VERIFICATION_STORAGE_KEY);
  } catch {
    return { state: "empty" };
  }
  if (!raw) return { state: "empty" };

  try {
    const parsed = JSON.parse(raw) as Partial<StoredVerificationEnvelope>;
    if (
      parsed.version !== ENV_VERIFICATION_SCHEMA_VERSION ||
      !parsed.payload ||
      !parsed.payload.envVerification ||
      !Array.isArray(parsed.payload.envVerification.items)
    ) {
      storage.removeItem(ENV_VERIFICATION_STORAGE_KEY);
      return { state: "empty" };
    }

    if (
      options?.expectedRuntimeEnvironment &&
      parsed.payload.runtimeEnvironment !== options.expectedRuntimeEnvironment
    ) {
      storage.removeItem(ENV_VERIFICATION_STORAGE_KEY);
      return { state: "empty" };
    }

    const expiresMs = Date.parse(
      parsed.expiresAt ?? parsed.payload.envVerification.expiresAt ?? ""
    );
    const verifiedMs = Date.parse(parsed.payload.verifiedAt ?? "");
    const ttlMs = parsed.payload.envVerification.ttlMs || ENV_VERIFICATION_TTL_MS;

    const expiredByExpiresAt = !Number.isFinite(expiresMs) || nowMs >= expiresMs;
    const expiredByAge =
      !Number.isFinite(verifiedMs) || nowMs - verifiedMs >= ttlMs || nowMs < verifiedMs - 60_000;

    if (expiredByExpiresAt || expiredByAge) {
      storage.removeItem(ENV_VERIFICATION_STORAGE_KEY);
      return {
        state: "expired",
        lastVerifiedAt: parsed.payload.verifiedAt ?? null,
      };
    }

    return {
      state: "fresh",
      payload: sanitizeVerifyPayloadForClient(parsed.payload),
      remainingMs: Math.max(0, expiresMs - nowMs),
    };
  } catch {
    try {
      storage.removeItem(ENV_VERIFICATION_STORAGE_KEY);
    } catch {
      // ignore
    }
    return { state: "empty" };
  }
}

/**
 * Synchronous single-flight execution lock preventing double-click / concurrent
 * clicks from triggering duplicate `POST /api/providers/verify` requests.
 */
export function createSingleFlightVerifier<T>(execute: () => Promise<T>) {
  let inFlight: Promise<T> | null = null;

  return {
    isRunning(): boolean {
      return inFlight !== null;
    },
    run(): Promise<T> {
      if (inFlight) {
        return inFlight;
      }
      const next = execute().finally(() => {
        inFlight = null;
      });
      inFlight = next;
      return next;
    },
  };
}

export function getEnvVerificationStatusLabel(
  status: EnvVerificationStatus,
  lang: "id" | "en"
): string {
  const isId = lang === "id";
  switch (status) {
    case "verified":
      return isId ? "Terverifikasi" : "Verified";
    case "ready":
      return isId ? "Siap" : "Ready";
    case "configured_not_verified":
      return "Configured, not verified";
    case "not_configured":
      return isId ? "Belum dikonfigurasi" : "Not configured";
    case "failed":
      return isId ? "Verifikasi gagal" : "Verification failed";
  }
}
