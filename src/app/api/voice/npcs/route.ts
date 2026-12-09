import { NextResponse, type NextRequest } from "next/server";
import { ProviderError } from "@/lib/providers";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import {
  assertNoClientUserIdOverride,
  type CreateNpcVoiceAssignmentInput,
} from "@/lib/voice";
import {
  createAndPersistNpcVoiceAssignment,
  loadVoiceStudioState,
  removeNpcVoiceAssignment,
} from "@/lib/voice/voice-repository";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

export async function GET() {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const snapshot = await loadVoiceStudioState(auth.ownerId);
  return NextResponse.json(
    {
      npcAssignments: snapshot.npcAssignments,
      mascotBible: snapshot.mascotBible,
      voiceTablesReady: snapshot.voiceTablesReady,
    },
    { headers: SECURITY_HEADERS }
  );
}

export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  let body: CreateNpcVoiceAssignmentInput;
  try {
    body = (await request.json()) as CreateNpcVoiceAssignmentInput;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    assertNoClientUserIdOverride(body);
    const result = await createAndPersistNpcVoiceAssignment(auth.ownerId, body);
    return NextResponse.json(result, { status: 201, headers: SECURITY_HEADERS });
  } catch (err) {
    if (err instanceof ProviderError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 400, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to save NPC voice assignment." },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const id = request.nextUrl.searchParams.get("id");
  if (!id || id.trim().length < 4) {
    return NextResponse.json(
      { error: "Missing NPC assignment id query parameter." },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const result = await removeNpcVoiceAssignment(auth.ownerId, id);
  return NextResponse.json(result, { headers: SECURITY_HEADERS });
}
