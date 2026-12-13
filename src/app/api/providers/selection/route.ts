import { NextResponse, type NextRequest } from "next/server";
import { ProviderError } from "@/lib/providers/errors";
import {
  loadOwnerProviderSelection,
  saveOwnerProviderSelection,
  updateOwnerProviderSelectionSchema,
} from "@/lib/providers/owner-selection-repository";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only independent provider & model selection endpoint.
 * - NO primary/backup provider hierarchy.
 * - NO automatic fallback or automatic provider switching.
 * - Zero paid API calls ($0.00 / Rp 0).
 */
export async function GET() {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const selection = await loadOwnerProviderSelection(auth.ownerId);
  return NextResponse.json(
    {
      selection,
      billedCostUsd: 0,
      billedCostIdr: 0,
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
}

export async function PUT(request: NextRequest) {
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
        error: err instanceof Error ? err.message : "user_id cannot be set by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const parsed = updateOwnerProviderSelectionSchema.safeParse(json);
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
    const result = await saveOwnerProviderSelection(auth.ownerId, parsed.data);
    if (result.videoVerificationFailure) {
      return NextResponse.json(
        {
          error: result.videoVerificationFailure,
          code: "PROVIDER_VERIFICATION_FAILED",
          ...result,
        },
        { status: 409, headers: SECURITY_HEADERS }
      );
    }

    return NextResponse.json(result, { status: 200, headers: SECURITY_HEADERS });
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
      { error: "Failed to save owner provider selection." },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
