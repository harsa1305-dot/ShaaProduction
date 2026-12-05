import { NextResponse, type NextRequest } from "next/server";
import { ProviderError } from "@/lib/providers";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { streamAndVerifyAuditionAudio } from "@/lib/voice/voice-repository";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
} as const;

function extractBearerToken(authHeader: string | null): string {
  if (!authHeader) return "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

/**
 * Step 2 of Verified Playback Lifecycle (Audio Access ONLY — NOT Completion):
 * - Verifies owner session via Supabase Auth (`getUser()`).
 * - Requires playback credentials strictly via HTTP headers (`X-SHAA-Playback-Session` +
 *   `X-SHAA-Playback-Token` or `Authorization: Bearer <token>`), NEVER via query string.
 * - Downloads the real audio bytes from private Supabase Storage bucket `audio`.
 * - Records ONLY `audio_accessed_at` server-side via `service_role`.
 * - Responds with `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer`.
 */
export async function GET(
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

  // Strictly forbid transmitting playback tokens or session IDs in URL query strings
  if (
    request.nextUrl.searchParams.has("token") ||
    request.nextUrl.searchParams.has("session")
  ) {
    return NextResponse.json(
      {
        error:
          "Playback session credentials must not be sent in query strings. Send X-SHAA-Playback-Session and X-SHAA-Playback-Token (or Authorization: Bearer) via HTTP headers.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const playbackSessionId =
    request.headers.get("x-shaa-playback-session")?.trim() ?? "";
  const playbackToken =
    request.headers.get("x-shaa-playback-token")?.trim() ||
    extractBearerToken(request.headers.get("authorization"));

  if (!playbackSessionId || !playbackToken) {
    return NextResponse.json(
      {
        error:
          "Missing playback session headers (`X-SHAA-Playback-Session` and `X-SHAA-Playback-Token`). Initialize a playback session first via POST /api/voice/auditions/[id]/playback.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    const streamed = await streamAndVerifyAuditionAudio(
      userData.user.id,
      id,
      playbackSessionId,
      playbackToken
    );
    return new NextResponse(Buffer.from(streamed.bytes), {
      status: 200,
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": streamed.contentType,
        "Content-Length": String(streamed.bytes.byteLength),
        "X-SHAA-Audio-Accessed": "true",
        "X-SHAA-Audio-Accessed-At": streamed.audioAccessedAt,
        "X-SHAA-Playback-Completed": "false",
      },
    });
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
      { error: "Failed to stream private audition audio." },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
