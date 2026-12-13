import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ProviderError } from "@/lib/providers";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";
import { unlockMascotVoiceForChange } from "@/lib/voice/voice-repository";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const unlockRequestSchema = z
  .object({
    targetMascot: z.enum(["neoz", "vara", "yuji"]),
    reason: z.string().trim().min(3, "Alasan buka kunci minimal 3 karakter.").max(300),
    projectId: z.string().uuid().nullable().optional(),
    ownerExplicitlyRequestedUnlock: z.literal(true),
  })
  .strict();

/**
 * Owner-only explicit Unlock / Change Voice ID endpoint.
 * Preserves full-row immutability of prior locked versions by creating a new unlocked
 * `auditioning` version (`v + 1`) and verifying the persisted row via DB re-read.
 */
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

  const parsed = unlockRequestSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join("; ") },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    const result = await unlockMascotVoiceForChange(auth.ownerId, parsed.data);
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
      { error: "Failed to unlock Voice Identity Bible entry for change." },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
