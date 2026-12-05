import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ProviderError } from "@/lib/providers";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { assertNoClientUserIdOverride } from "@/lib/voice";
import { approveMascotVoiceInBible } from "@/lib/voice/voice-repository";

const approveRequestSchema = z
  .object({
    targetMascot: z.enum(["neoz", "vara", "yuji"]),
    auditionId: z.string().uuid(),
    candidateVoiceId: z.string().trim().min(1),
    candidateModelId: z.enum(["minimax/speech-2.8-turbo", "minimax/speech-2.8-hd"]),
    ownerExplicitlyApproved: z.boolean(),
  })
  .strict();

export async function POST(request: NextRequest) {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "Supabase configuration is incomplete." },
      { status: 503 }
    );
  }

  const { data: userData, error: userErr } = await supabase.auth.getUser();
  if (userErr || !userData.user) {
    return NextResponse.json(
      { error: "Unauthorized — studio owner session required." },
      { status: 401 }
    );
  }

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  try {
    assertNoClientUserIdOverride(json);
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "user_id cannot be set by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400 }
    );
  }

  const parsed = approveRequestSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join("; ") },
      { status: 400 }
    );
  }

  try {
    const result = await approveMascotVoiceInBible(userData.user.id, parsed.data);
    return NextResponse.json(result);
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
        { status }
      );
    }
    return NextResponse.json(
      { error: "Failed to approve Voice Identity Bible entry." },
      { status: 500 }
    );
  }
}
