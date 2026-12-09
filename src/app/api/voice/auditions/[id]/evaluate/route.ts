import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { ProviderError } from "@/lib/providers";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";
import { saveAuditionEvaluation } from "@/lib/voice/voice-repository";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

export async function PATCH(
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
    assertNoClientUserIdOverride(body);
    const result = await saveAuditionEvaluation(auth.ownerId, id, body);
    return NextResponse.json(result, { headers: SECURITY_HEADERS });
  } catch (err) {
    if (err instanceof ProviderError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 400, headers: SECURITY_HEADERS }
      );
    }
    if (err instanceof ZodError) {
      return NextResponse.json(
        { error: err.issues.map((i) => i.message).join("; ") },
        { status: 400, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to save audition evaluation." },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
