import { NextResponse } from "next/server";
import { getStudioConfigStatus } from "@/lib/env";

export async function GET() {
  const status = getStudioConfigStatus();

  return NextResponse.json({
    service: "SHAA Productions",
    tagline: "Ideas into Extraordinary Stories.",
    phase: "Phase 1 — Foundation",
    config: {
      allReady: status.allReady,
      supabaseReady: status.supabaseReady,
      deepseekReady: status.deepseekReady,
      minimaxReady: status.minimaxReady,
      endpoints: status.endpoints,
    },
    timestamp: new Date().toISOString(),
  });
}
