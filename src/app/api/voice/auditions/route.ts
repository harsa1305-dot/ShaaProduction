import { NextResponse, type NextRequest } from "next/server";
import { ProviderError } from "@/lib/providers";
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

export async function GET() {
  const auth = await requireVerifiedOwnerApi();
  if (!auth.ok) return auth.response;

  const snapshot = await loadVoiceStudioState(auth.ownerId);
  return NextResponse.json(snapshot);
}

export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi();
  if (!auth.ok) return auth.response;

  let body: RunAuditionInput;
  try {
    body = (await request.json()) as RunAuditionInput;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request payload." },
      { status: 400 }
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
      { status: 400 }
    );
  }

  // Extra top-level guard guaranteeing ZERO accidental paid voice charges in Phase 2
  if (body?.executionMode === "live_paid" && !PAID_VOICE_GENERATION_ENABLED) {
    return NextResponse.json(
      {
        error:
          "Live paid Kiosapi.id audio generation is disabled in Phase 2 until explicit studio owner approval. Use mock_preview mode for Rp 0 testing.",
        code: "UNSUPPORTED_CAPABILITY",
      },
      { status: 403 }
    );
  }

  try {
    const result = await runAndPersistVoiceAudition(auth.ownerId, body);
    return NextResponse.json(result, { status: 201 });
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
        { status }
      );
    }
    return NextResponse.json(
      { error: "Failed to run voice audition sample." },
      { status: 500 }
    );
  }
}
