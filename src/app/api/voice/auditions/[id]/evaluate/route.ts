import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { ProviderError } from "@/lib/providers";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { saveAuditionEvaluation } from "@/lib/voice/voice-repository";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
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

  const { id } = await context.params;
  if (!id || id.trim().length < 4) {
    return NextResponse.json({ error: "Invalid audition ID." }, { status: 400 });
  }

  let body: {
    scores: Record<string, number>;
    notes?: string;
    decision?: "pending" | "shortlisted" | "rejected";
    listened?: boolean;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  try {
    const result = await saveAuditionEvaluation(userData.user.id, id, body);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof ProviderError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 400 }
      );
    }
    if (err instanceof ZodError) {
      return NextResponse.json(
        { error: err.issues.map((i) => i.message).join("; ") },
        { status: 400 }
      );
    }
    return NextResponse.json(
      { error: "Failed to save audition evaluation." },
      { status: 500 }
    );
  }
}
