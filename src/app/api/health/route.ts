import { NextResponse } from "next/server";
import {
  resolveFixedBrainModelIdentity,
  SHAA_AI_BRAIN_IDENTITY,
} from "@/lib/brain";
import { getStudioConfigStatus } from "@/lib/env";
import {
  isPaidVideoGenerationEnabled,
  isPaidVoiceGenerationEnabled,
} from "@/lib/production/types";

const HEALTH_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

export async function GET() {
  const status = getStudioConfigStatus();
  const fixedBrainModel = resolveFixedBrainModelIdentity();

  return NextResponse.json(
    {
      service: "SHAA Productions",
      tagline: "Ideas into Extraordinary Stories.",
      phase: "Phase 7 — Hardened Anime Production Studio",
      environment: status.runtimeEnvironment,
      config: {
        allReady: status.allReady,
        supabaseReady: status.supabaseReady,
        deepseekReady: status.deepseekReady,
        minimaxReady: status.minimaxReady,
        kiosapiIdReady: status.kiosapiIdReady,
        kiosapiIdConnectionStatus: status.kiosapiIdDiagnosis.connectionStatus,
        kiosapiIdWrongAliasesDetected: status.kiosapiIdDiagnosis.wrongAliasesDetected,
        paidVideoGenerationEnabled: isPaidVideoGenerationEnabled(),
        paidVoiceGenerationEnabled: isPaidVoiceGenerationEnabled(),
        spendingPolicy: "unlimited_owner",
        spendingCapsEnforced: false,
        providerSelectionMode: "owner_controlled_independent",
        autoFallbackEnabled: false,
        primaryBackupHierarchy: "none",
        voiceCloningKiosapiStatus: "unverified_provider_schema",
        defaultVideoProvider: "kiosapi",
        defaultVideoModel: process.env.MINIMAX_MODEL?.trim() || "MiniMax-H3",
        primaryVideoProvider: "kiosapi",
        primaryVideoModel: process.env.MINIMAX_MODEL?.trim() || "MiniMax-H3",
        fallbackVideoProviderConfigured: status.kiosapiIdReady,
        primaryVoiceProvider: "kiosapi_id",
        primaryVoiceModel: process.env.KIOSAPI_ID_TTS_MODEL?.trim() || "xai/grok-tts",
        primaryVoiceRateIdrPer1kChars: 500,
        autonomousResearch: {
          enabled: status.deepseekReady,
          searxngConfigured: Boolean(process.env.SEARXNG_BASE_URL?.trim()),
          fallbackOpenSearchReady: true,
        },
        aiBrain: {
          system: SHAA_AI_BRAIN_IDENTITY.system,
          version: SHAA_AI_BRAIN_IDENTITY.version,
          modelStrategy: SHAA_AI_BRAIN_IDENTITY.modelStrategy,
          fixedModelProvider: fixedBrainModel.provider,
          fixedModelId: fixedBrainModel.modelId,
          automaticFallbackAllowed: fixedBrainModel.automaticFallbackAllowed,
          resourceManagement: SHAA_AI_BRAIN_IDENTITY.resourceManagement,
          specialization: SHAA_AI_BRAIN_IDENTITY.specialization,
          internalModesCount: SHAA_AI_BRAIN_IDENTITY.internalModes.length,
        },
        endpoints: status.endpoints,
      },
      timestamp: new Date().toISOString(),
    },
    { headers: HEALTH_HEADERS }
  );
}
