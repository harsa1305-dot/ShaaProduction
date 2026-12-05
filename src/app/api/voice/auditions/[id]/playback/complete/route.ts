import { NextResponse, type NextRequest } from "next/server";
import { ProviderError } from "@/lib/providers";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { completeAuditionPlaybackSession } from "@/lib/voice/voice-repository";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Step 3 of Verified Playback Lifecycle (Server-Validated Completion):
 * Called by frontend after `<audio>` fires `ended`.
 * Server validates session ownership, token hash, expiry, prior `audio_accessed_at`,
 * and minimum elapsed playback duration before stamping `playback_completed_at` & `listened_at`.
 * Never accepts raw `listened_at` or `completed_at` from the browser.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "Supabase configuration is incomplete." },
      { status: 503, headers: SECURITY_HEADERS }
    );
  }

  const { data: userData, error: userErr } = await supabase.auth.getUser();
  if (userErr || !userData.user) {
    return NextResponse.json(
      { error: "Unauthorized — studio owner session required." },
      { status: 401, headers: SECURITY_HEADERS }
    );
  }

  const { id } = await context.params;
  if (!id || id.trim().length < 4) {
    return NextResponse.json(
      { error: "Invalid audition ID." },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    const result = await completeAuditionPlaybackSession(
      userData.user.id,
      id,
      body
    );
    return NextResponse.json(result, { status: 200, headers: SECURITY_HEADERS });
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "CONFIG_ERROR"
          ? 503
          : err.code === "AUTH_ERROR"
            ? 403
            : err.code === "VALIDATION_ERROR"
              ? 400
              : 500;
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to complete audition playback session." },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
