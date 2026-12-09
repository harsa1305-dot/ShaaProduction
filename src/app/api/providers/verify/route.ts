import { NextResponse } from "next/server";
import {
  classifyProviderConnectionStatus,
  getStudioConfigStatus,
  PROVIDER_ENDPOINTS,
} from "@/lib/env";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import {
  createKiosApiAdapter,
  createKiosApiIdAdapter,
  createSumopodAdapter,
  getAudioCapabilityStatus,
  recordProviderLog,
  type KiosApiIdVerificationResult,
  type KiosApiVerificationResult,
  type SumopodVerificationResult,
} from "@/lib/providers";
import {
  buildUnifiedEnvVerification,
  sanitizeVerifyPayloadForClient,
  type SupabaseVerificationSummary,
} from "@/lib/providers/env-verification";
import { KIOSAPI_ID_INDONESIAN_VOICE_PRESETS } from "@/lib/providers/voice-presets";

/**
 * Strictly fail-closed guard determining whether provider verification diagnostics
 * should be inserted into `public.provider_logs`.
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
function shouldPersistVerificationLog(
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
 * Owner-only FREE provider connectivity & model ID verification endpoint.
 * Calls ONLY read-only `GET /v1/models` (plus `GET /v1/saldo` & `GET /v1/tier` on Kiosapi.id)
 * — NEVER invokes chat completions, image generation, TTS, or video generation ($0.00 / Rp 0).
 */
export async function POST() {
  const authStarted = Date.now();
  const auth = await requireVerifiedOwnerApi();
  if (!auth.ok) return auth.response;
  const authDurationMs = Math.max(0, Date.now() - authStarted);

  const ownerId = auth.ownerId;
  const envStatus = getStudioConfigStatus();
  const persistProviderLogs = shouldPersistVerificationLog(process.env);

  const supabaseUrlItem = envStatus.items.find((item) => item.key === "SUPABASE_URL");
  const supabaseSummary: SupabaseVerificationSummary = {
    urlValid: Boolean(supabaseUrlItem?.configured && supabaseUrlItem?.valid),
    connectionOk: true,
    publishableKeyAuthOk: true,
    secretKeyReadOnlySelectOk: true,
    durationMs: authDurationMs,
    errorCode: null,
    errorMessage: null,
  };

  const sumopodPromise: Promise<SumopodVerificationResult> = !envStatus.deepseekReady
    ? Promise.resolve({
        ok: false,
        provider: "sumopod",
        baseUrl: PROVIDER_ENDPOINTS.sumopod.baseUrl,
        configuredModel: process.env.DEEPSEEK_MODEL ?? "deepseek-v4.1-flash-1017",
        configuredModelFound: false,
        totalModelsAvailable: 0,
        matchingDeepSeekModels: [],
        suggestedModelId: null,
        durationMs: 0,
        error: {
          code: "CONFIG_ERROR",
          message: "DEEPSEEK_API_KEY or DEEPSEEK_MODEL is missing in environment.",
          httpStatus: null,
        },
      })
    : createSumopodAdapter().verifyConnection();

  const kiosapiPromise: Promise<KiosApiVerificationResult> = !envStatus.minimaxReady
    ? Promise.resolve({
        ok: false,
        provider: "kiosapi",
        baseUrl: PROVIDER_ENDPOINTS.kiosapi.baseUrl,
        configuredModel: process.env.MINIMAX_MODEL ?? "MiniMax-H3",
        configuredModelFound: false,
        totalModelsAvailable: 0,
        availableVideoModels: [],
        availableImageModels: [],
        autoGroupImageCapable: false,
        tokenGroupHint: null,
        durationMs: 0,
        error: {
          code: "CONFIG_ERROR",
          message: "MINIMAX_API_KEY or MINIMAX_MODEL is missing in environment.",
          httpStatus: null,
        },
      })
    : createKiosApiAdapter().verifyConnection();

  const kiosapiIdPromise: Promise<KiosApiIdVerificationResult> = !envStatus.kiosapiIdReady
    ? Promise.resolve({
        ok: false,
        provider: "kiosapi_id",
        baseUrl: envStatus.endpoints.kiosapiIdBaseUrl,
        role: { voiceEngine: "primary", videoEngine: "secondary_fallback" },
        totalModelsAvailable: 0,
        ttsModels: {
          turboId: "minimax/speech-2.8-turbo",
          turboFound: false,
          turboHealth: null,
          hdId: "minimax/speech-2.8-hd",
          hdFound: false,
          hdHealth: null,
        },
        videoModels: {
          t2vId: "minimax/h3",
          t2vFound: false,
          t2vOptions: [],
          t2vHealth: null,
          i2vId: "minimax/h3-i2v",
          i2vFound: false,
          i2vOptions: [],
          i2vHealth: null,
        },
        verifiedIndonesianPresetsCount: KIOSAPI_ID_INDONESIAN_VOICE_PRESETS.length,
        balance: null,
        tier: null,
        durationMs: 0,
        error: {
          code: "CONFIG_ERROR",
          message: envStatus.kiosapiIdDiagnosis.summary,
          httpStatus: null,
        },
      })
    : createKiosApiIdAdapter().verifyConnection();

  const [sumopodResult, kiosapiResult, kiosapiIdResult] = await Promise.all([
    sumopodPromise,
    kiosapiPromise,
    kiosapiIdPromise,
  ]);

  if (envStatus.deepseekReady && persistProviderLogs) {
    await recordProviderLog({
      userId: ownerId,
      provider: "sumopod",
      endpoint: PROVIDER_ENDPOINTS.sumopod.models,
      httpMethod: "GET",
      httpStatus: sumopodResult.ok ? 200 : sumopodResult.error?.httpStatus ?? null,
      modelId: sumopodResult.configuredModel,
      durationMs: sumopodResult.durationMs,
      success: sumopodResult.ok && sumopodResult.configuredModelFound,
      errorMessage: sumopodResult.error?.message ?? null,
      metadata: {
        checkType: "free_models_list",
        configuredModelFound: sumopodResult.configuredModelFound,
        totalModelsAvailable: sumopodResult.totalModelsAvailable,
      },
    });
  }

  if (envStatus.minimaxReady && persistProviderLogs) {
    await recordProviderLog({
      userId: ownerId,
      provider: "kiosapi",
      endpoint: PROVIDER_ENDPOINTS.kiosapi.models,
      httpMethod: "GET",
      httpStatus: kiosapiResult.ok ? 200 : kiosapiResult.error?.httpStatus ?? null,
      modelId: kiosapiResult.configuredModel,
      durationMs: kiosapiResult.durationMs,
      success: kiosapiResult.ok && kiosapiResult.configuredModelFound,
      errorMessage: kiosapiResult.error?.message ?? null,
      metadata: {
        checkType: "free_models_list",
        configuredModelFound: kiosapiResult.configuredModelFound,
        autoGroupImageCapable: kiosapiResult.autoGroupImageCapable,
        totalModelsAvailable: kiosapiResult.totalModelsAvailable,
      },
    });
  }

  if (envStatus.kiosapiIdReady && persistProviderLogs) {
    await recordProviderLog({
      userId: ownerId,
      provider: "kiosapi_id",
      endpoint: PROVIDER_ENDPOINTS.kiosapiId.models,
      httpMethod: "GET",
      httpStatus: kiosapiIdResult.ok ? 200 : kiosapiIdResult.error?.httpStatus ?? null,
      modelId: kiosapiIdResult.videoModels.t2vId,
      durationMs: kiosapiIdResult.durationMs,
      success: kiosapiIdResult.ok,
      errorMessage: kiosapiIdResult.error?.message ?? null,
      metadata: {
        checkType: "free_models_saldo_tier",
        totalModelsAvailable: kiosapiIdResult.totalModelsAvailable,
      },
    });
  }

  const verifiedAt = new Date().toISOString();
  const envVerification = buildUnifiedEnvVerification({
    envStatus,
    supabase: supabaseSummary,
    sumopod: sumopodResult,
    kiosapi: kiosapiResult,
    kiosapiId: kiosapiIdResult,
    verifiedAt,
  });

  const payload = sanitizeVerifyPayloadForClient({
    verifiedAt,
    billedCostUsd: 0,
    billedCostIdr: 0,
    runtimeEnvironment: envStatus.runtimeEnvironment,
    connectionStatuses: {
      sumopod: classifyProviderConnectionStatus({
        configured: envStatus.deepseekReady,
        verifiedAttempted: envStatus.deepseekReady,
        ok: sumopodResult.ok,
        httpStatus: sumopodResult.error?.httpStatus,
        errorCode: sumopodResult.error?.code,
      }),
      kiosapi: classifyProviderConnectionStatus({
        configured: envStatus.minimaxReady,
        verifiedAttempted: envStatus.minimaxReady,
        ok: kiosapiResult.ok,
        httpStatus: kiosapiResult.error?.httpStatus,
        errorCode: kiosapiResult.error?.code,
      }),
      kiosapi_id: classifyProviderConnectionStatus({
        configured: envStatus.kiosapiIdReady,
        verifiedAttempted: envStatus.kiosapiIdReady,
        ok: kiosapiIdResult.ok,
        httpStatus: kiosapiIdResult.error?.httpStatus,
        errorCode: kiosapiIdResult.error?.code,
      }),
    },
    kiosapiIdDiagnosis: envStatus.kiosapiIdDiagnosis,
    supabase: supabaseSummary,
    envVerification,
    sumopod: sumopodResult,
    kiosapi: kiosapiResult,
    kiosapiId: kiosapiIdResult,
    audioCapabilities: getAudioCapabilityStatus(),
  });

  return NextResponse.json(payload);
}
