import { NextResponse, type NextRequest } from "next/server";
import {
  PAID_VIDEO_GENERATION_ENABLED,
  PAID_VOICE_GENERATION_ENABLED,
  productionApprovalGateSchema,
} from "@/lib/production/types";
import { createServerProductionOrchestrator } from "@/lib/production/production-repository";
import { ProviderError } from "@/lib/providers/errors";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only endpoint persisting the 5-checkpoint Stage 5 Production Approval Gate.
 * IMPORTANT: Saving approval NEVER automatically activates `PAID_VIDEO_GENERATION_ENABLED`
 * or `PAID_VOICE_GENERATION_ENABLED`.
 */
export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload.", code: "VALIDATION_ERROR" },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    assertNoClientUserIdOverride(json);
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "user_id cannot be supplied by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const parsed = productionApprovalGateSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues.map((i) => i.message).join("; "),
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    const orchestrator = createServerProductionOrchestrator();
    const approval = await orchestrator.recordStage5Approval(auth.ownerId, parsed.data);
    return NextResponse.json(
      {
        approved: true,
        approval,
        paidVideoGenerationEnabled: PAID_VIDEO_GENERATION_ENABLED,
        paidVoiceGenerationEnabled: PAID_VOICE_GENERATION_ENABLED,
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "VALIDATION_ERROR"
          ? 400
          : err.code === "CONFIG_ERROR"
            ? 503
            : 500;
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to persist Stage 5 Production Approval.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
