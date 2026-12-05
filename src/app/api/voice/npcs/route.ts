import { NextResponse, type NextRequest } from "next/server";
import { ProviderError } from "@/lib/providers";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  assertNoClientUserIdOverride,
  type CreateNpcVoiceAssignmentInput,
} from "@/lib/voice";
import {
  createAndPersistNpcVoiceAssignment,
  loadVoiceStudioState,
  removeNpcVoiceAssignment,
} from "@/lib/voice/voice-repository";

async function requireAuthenticatedOwner(): Promise<
  { ok: true; ownerId: string } | { ok: false; response: NextResponse }
> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Supabase configuration is incomplete." },
        { status: 503 }
      ),
    };
  }

  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Unauthorized — studio owner session required." },
        { status: 401 }
      ),
    };
  }

  return { ok: true, ownerId: data.user.id };
}

export async function GET() {
  const auth = await requireAuthenticatedOwner();
  if (!auth.ok) return auth.response;

  const snapshot = await loadVoiceStudioState(auth.ownerId);
  return NextResponse.json({
    npcAssignments: snapshot.npcAssignments,
    mascotBible: snapshot.mascotBible,
    voiceTablesReady: snapshot.voiceTablesReady,
  });
}

export async function POST(request: NextRequest) {
  const auth = await requireAuthenticatedOwner();
  if (!auth.ok) return auth.response;

  let body: CreateNpcVoiceAssignmentInput;
  try {
    body = (await request.json()) as CreateNpcVoiceAssignmentInput;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  try {
    assertNoClientUserIdOverride(body);
    const result = await createAndPersistNpcVoiceAssignment(auth.ownerId, body);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof ProviderError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 400 }
      );
    }
    return NextResponse.json(
      { error: "Failed to save NPC voice assignment." },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireAuthenticatedOwner();
  if (!auth.ok) return auth.response;

  const id = request.nextUrl.searchParams.get("id");
  if (!id || id.trim().length < 4) {
    return NextResponse.json(
      { error: "Missing NPC assignment id query parameter." },
      { status: 400 }
    );
  }

  const result = await removeNpcVoiceAssignment(auth.ownerId, id);
  return NextResponse.json(result);
}
