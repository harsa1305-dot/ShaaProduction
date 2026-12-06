import { NextResponse, type NextRequest } from "next/server";
import { SupabaseProductionStore } from "@/lib/production/production-repository";
import {
  computeTimelineTotalDurationMs,
  saveProductionTimelineSchema,
} from "@/lib/production/timeline-service";
import { ProviderError } from "@/lib/providers/errors";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only endpoint persisting Timeline Editor edits to `public.production_timelines`.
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

  const parsed = saveProductionTimelineSchema.safeParse(json);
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
    const store = new SupabaseProductionStore();
    const run = await store.getRunById(auth.ownerId, parsed.data.productionRunId);
    if (!run || run.projectId !== parsed.data.projectId) {
      return NextResponse.json(
        { error: "Production run not found for studio owner.", code: "VALIDATION_ERROR" },
        { status: 404, headers: SECURITY_HEADERS }
      );
    }

    const totalDurationMs = computeTimelineTotalDurationMs(parsed.data.tracks);
    const saved = await store.saveTimeline({
      userId: auth.ownerId,
      productionRunId: parsed.data.productionRunId,
      projectId: parsed.data.projectId,
      fps: parsed.data.fps,
      totalDurationMs,
      tracks: parsed.data.tracks,
      inspectorNotes: parsed.data.inspectorNotes,
    });

    return NextResponse.json({ saved: true, timeline: saved }, { status: 200, headers: SECURITY_HEADERS });
  } catch (err) {
    if (err instanceof ProviderError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.code === "CONFIG_ERROR" ? 503 : 500, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to save production timeline.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
