import { NextResponse } from "next/server";
import { getStudioConfigStatus } from "@/lib/env";

export async function GET() {
  const status = getStudioConfigStatus();

  return NextResponse.json({
    service: "SHAA Productions",
    tagline: "Ideas into Extraordinary Stories.",
    phase: "Phase 4 — Anime Production & Master Enhancements",
    environment: status.runtimeEnvironment,
    config: {
      allReady: status.allReady,
      supabaseReady: status.supabaseReady,
      deepseekReady: status.deepseekReady,
      minimaxReady: status.minimaxReady,
      kiosapiIdReady: status.kiosapiIdReady,
      kiosapiIdConnectionStatus: status.kiosapiIdDiagnosis.connectionStatus,
      kiosapiIdWrongAliasesDetected: status.kiosapiIdDiagnosis.wrongAliasesDetected,
      endpoints: status.endpoints,
    },
    timestamp: new Date().toISOString(),
  });
}
