import { NextResponse, type NextRequest } from "next/server";
import { ProviderError } from "@/lib/providers";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import {
  assertNoClientUserIdOverride,
  PAID_VOICE_GENERATION_ENABLED,
  type RunAuditionInput,
} from "@/lib/voice";
import {
  loadVoiceStudioState,
  runAndPersistVoiceAudition,
} from "@/lib/voice/voice-repository";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

export async function GET() {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const snapshot = await loadVoiceStudioState(auth.ownerId);
  return NextResponse.json(snapshot, { headers: SECURITY_HEADERS });
}

export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const rate = checkApiRouteRateLimit(
    `voice-audition:${auth.ownerId}`,
    STUDIO_RATE_LIMITS.voiceAudition
  );
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Terlalu banyak permintaan audisi suara. Coba lagi dalam ${rate.retryAfterSec} detik.`,
        code: "RATE_LIMITED",
      },
      {
        status: 429,
        headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) },
      }
    );
  }

  let body: RunAuditionInput;
  try {
    body = (await request.json()) as RunAuditionInput;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request payload." },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  // Reject any client attempt to pass or tamper with `user_id`
  try {
    assertNoClientUserIdOverride(body);
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "user_id cannot be set by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  // Extra top-level guard guaranteeing ZERO accidental paid voice charges
  if (body?.executionMode === "live_paid" && !PAID_VOICE_GENERATION_ENABLED) {
    return NextResponse.json(
      {
        error:
          "Live paid Kiosapi.id audio generation is disabled at the server execution boundary (PAID_VOICE_GENERATION_ENABLED=false) until explicit studio owner approval. Use mock_preview mode for Rp 0 testing.",
        code: "UNSUPPORTED_CAPABILITY",
      },
      { status: 403, headers: SECURITY_HEADERS }
    );
  }

  try {
    const result = await runAndPersistVoiceAudition(auth.ownerId, body);
    return NextResponse.json(result, { status: 201, headers: SECURITY_HEADERS });
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "UNSUPPORTED_CAPABILITY"
          ? 403
          : err.code === "VALIDATION_ERROR"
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
      { error: "Failed to run voice audition sample." },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
