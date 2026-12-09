import { NextResponse } from "next/server";
import { getStudioConfigStatus } from "@/lib/env";

const HEALTH_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

export async function GET() {
  const status = getStudioConfigStatus();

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
        endpoints: status.endpoints,
      },
      timestamp: new Date().toISOString(),
    },
    { headers: HEALTH_HEADERS }
  );
}
