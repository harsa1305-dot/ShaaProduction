import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ProviderError } from "@/lib/providers";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";
import { approveMascotVoiceInBible } from "@/lib/voice/voice-repository";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const approveRequestSchema = z
  .object({
    targetMascot: z.enum(["neoz", "vara", "yuji"]),
    auditionId: z.string().uuid(),
    candidateVoiceId: z.string().trim().min(1),
    candidateModelId: z.enum([
      "xai/grok-tts",
      "minimax/speech-2.8-turbo",
      "minimax/speech-2.8-hd",
    ]),
    ownerExplicitlyApproved: z.boolean(),
    approvedSpeed: z.number().min(0.75).max(1.35).optional(),
    projectId: z.string().uuid().nullable().optional(),
    voiceProfileId: z.string().uuid().nullable().optional(),
    requireUnlocked: z.boolean().optional(),
  })
  .strict();

export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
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

  const parsed = approveRequestSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join("; ") },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    const result = await approveMascotVoiceInBible(auth.ownerId, parsed.data);
    return NextResponse.json(result, { headers: SECURITY_HEADERS });
  } catch (err) {
    if (err instanceof ProviderError) {
      const isDistinctVoiceConflict =
        err.code === "VALIDATION_ERROR" &&
        /already locked to|already assigned to active npc|conflicts with/i.test(err.message);
      const isProfileLockedConflict =
        err.code === "VALIDATION_ERROR" &&
        /sudah terkunci \(LOCKED\)/i.test(err.message);
      const status =
        isDistinctVoiceConflict || isProfileLockedConflict
          ? 409
          : err.code === "VALIDATION_ERROR"
            ? 400
            : err.code === "CONFIG_ERROR"
              ? 503
              : 500;
      return NextResponse.json(
        {
          error: err.message,
          code: isProfileLockedConflict
            ? "VOICE_PROFILE_LOCKED"
            : isDistinctVoiceConflict
              ? "VOICE_ID_CONFLICT"
              : err.code,
        },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to approve Voice Identity Bible entry." },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
