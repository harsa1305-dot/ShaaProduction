import { NextResponse, type NextRequest } from "next/server";
import { ProviderError } from "@/lib/providers";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";
import { createAuditionPlaybackSession } from "@/lib/voice/voice-repository";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Step 1 of Verified Playback Lifecycle:
 * Creates a server-managed playback session bound strictly to the authenticated owner
 * and requested audition after confirming the private audio object exists in Storage.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!id || id.trim().length < 4) {
    return NextResponse.json(
      { error: "Invalid audition ID." },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  // Optional body check: reject any attempt to inject user_id
  const rawText = await request.text().catch(() => "");
  if (rawText.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawText) as unknown;
      assertNoClientUserIdOverride(parsed);
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error ? err.message : "Invalid playback session request payload.",
          code: "VALIDATION_ERROR",
        },
        { status: 400, headers: SECURITY_HEADERS }
      );
    }
  }

  try {
    const session = await createAuditionPlaybackSession(auth.ownerId, id);
    return NextResponse.json(session, { status: 201, headers: SECURITY_HEADERS });
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "CONFIG_ERROR"
          ? 503
          : err.code === "VALIDATION_ERROR"
            ? 404
            : 500;
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to initialize audition playback session." },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
