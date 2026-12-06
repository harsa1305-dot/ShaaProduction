import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ProviderError } from "@/lib/providers";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";
import { reactivatePrimaryVideoProvider } from "@/lib/video/video-repository";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const reactivateRequestSchema = z
  .object({
    ownerConfirmed: z.boolean(),
  })
  .strict();

/**
 * Owner-only manual reactivation endpoint for PRIMARY video provider (KiosAPI.com).
 * - Requires verified single owner via `requireVerifiedOwnerApi()`.
 * - Requires explicit `ownerConfirmed: true`.
 * - Calls ONLY free `GET /v1/models` verification ($0.00 / Rp 0).
 * - NEVER creates a paid video generation job.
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
        error: err instanceof Error ? err.message : "user_id cannot be set by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const parsed = reactivateRequestSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues.map((i) => i.message).join("; "),
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  if (!parsed.data.ownerConfirmed) {
    return NextResponse.json(
      {
        error:
          "Manual reactivation of KiosAPI.com requires explicit owner confirmation (`ownerConfirmed: true`).",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    const result = await reactivatePrimaryVideoProvider(auth.ownerId, {
      ownerConfirmed: true,
    });
    return NextResponse.json(result, {
      status: result.reactivated ? 200 : 409,
      headers: SECURITY_HEADERS,
    });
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
      { error: "Failed to reactivate primary video provider." },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
