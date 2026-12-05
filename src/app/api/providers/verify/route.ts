import { NextResponse } from "next/server";
import { getStudioConfigStatus, PROVIDER_ENDPOINTS } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  createKiosApiAdapter,
  createSumopodAdapter,
  getAudioCapabilityStatus,
  recordProviderLog,
  type KiosApiVerificationResult,
  type SumopodVerificationResult,
} from "@/lib/providers";

/**
 * Owner-only FREE provider connectivity & model ID verification endpoint.
 * Calls ONLY `GET /v1/models` on Sumopod and KiosAPI — NEVER invokes chat completions,
 * image generation, or video generation ($0.00 cost).
 */
export async function POST() {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "Supabase configuration is incomplete." },
      { status: 503 }
    );
  }

  const { data: userData, error: userErr } = await supabase.auth.getUser();
  if (userErr || !userData.user) {
    return NextResponse.json(
      { error: "Unauthorized — studio owner session required." },
      { status: 401 }
    );
  }

  const ownerId = userData.user.id;
  const envStatus = getStudioConfigStatus();

  let sumopodResult: SumopodVerificationResult;
  if (!envStatus.deepseekReady) {
    sumopodResult = {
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
        message: "DEEPSEEK_API_KEY or DEEPSEEK_MODEL is missing in .env.local.",
        httpStatus: null,
      },
    };
  } else {
    const adapter = createSumopodAdapter();
    sumopodResult = await adapter.verifyConnection();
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

  let kiosapiResult: KiosApiVerificationResult;
  if (!envStatus.minimaxReady) {
    kiosapiResult = {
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
        message: "MINIMAX_API_KEY or MINIMAX_MODEL is missing in .env.local.",
        httpStatus: null,
      },
    };
  } else {
    const adapter = createKiosApiAdapter();
    kiosapiResult = await adapter.verifyConnection();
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

  return NextResponse.json({
    verifiedAt: new Date().toISOString(),
    billedCostUsd: 0,
    sumopod: sumopodResult,
    kiosapi: kiosapiResult,
    audioCapabilities: getAudioCapabilityStatus(),
  });
}
