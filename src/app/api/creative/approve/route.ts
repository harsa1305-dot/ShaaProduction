import { NextResponse, type NextRequest } from "next/server";
import {
  creativeApprovalRequestSchema,
  SupabaseCreativeStore,
} from "@/lib/creative";
import { ProviderError } from "@/lib/providers/errors";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only Stage 3 Creative Review Approval endpoint (`stage3_creative`).
 * Supports `approved`, `revision_requested`, or `rejected`, persisted in Supabase.
 */
export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload.", code: "VALIDATION_ERROR" },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    assertNoClientUserIdOverride(json);
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "user_id cannot be supplied by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const parsed = creativeApprovalRequestSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues.map((i) => i.message).join("; "),
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    const store = new SupabaseCreativeStore();
    const project = await store.getProjectById(auth.ownerId, parsed.data.projectId);
    if (!project) {
      return NextResponse.json(
        { error: "Project not found for verified studio owner.", code: "NOT_FOUND" },
        { status: 404, headers: SECURITY_HEADERS }
      );
    }

    const approval = await store.recordCreativeApproval({
      ownerId: auth.ownerId,
      projectId: parsed.data.projectId,
      decision: parsed.data.decision,
      feedbackNotes: parsed.data.feedbackNotes,
    });

    return NextResponse.json(
      { saved: true, approval },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.code === "CONFIG_ERROR" ? 503 : 500, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to persist Stage 3 Creative Approval.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
