import { NextResponse, type NextRequest } from "next/server";
import { ProviderError } from "@/lib/providers/errors";
import {
  listOwnerVideoLibrarySnapshot,
  restoreOwnerFinalVideo,
  restoreVideoSchema,
  softDeleteVideoSchema,
  trashOwnerFinalVideo,
} from "@/lib/studio/final-video-library";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

function mapErrorStatus(err: ProviderError): number {
  if (err.code === "TASK_NOT_READY") return 409;
  if (err.code === "VALIDATION_ERROR") return 400;
  if (err.code === "CONFIG_ERROR") return 503;
  return 500;
}

/**
 * GET /api/studio/videos
 * Owner-only Video Library endpoint returning completed final exports (`exports` bucket)
 * joined with persisted Social Media Metadata (zero AI calls on open), optional Trash items,
 * and series/episode organization.
 */
export async function GET(request?: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const includeTrashed = request?.nextUrl?.searchParams.get("includeTrashed") === "1";
  const snapshot = await listOwnerVideoLibrarySnapshot(auth.ownerId);

  return NextResponse.json(
    {
      ok: true,
      videos: snapshot.videos,
      total: snapshot.videos.length,
      ...(includeTrashed
        ? {
            trashedVideos: snapshot.trashedVideos,
            seriesList: snapshot.seriesList,
            trashedSeries: snapshot.trashedSeries,
          }
        : {}),
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
}

/**
 * DELETE /api/studio/videos
 * Owner-only safe soft-delete (Move to Trash) for an individual final video.
 * - Blocks deletion (HTTP 409) if the video/project is currently processing.
 * - Never deletes parent series or sibling episodes.
 * - Never hard-deletes Storage files, audio, subtitles, or shared references.
 */
export async function DELETE(request: NextRequest) {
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

  const parsed = softDeleteVideoSchema.safeParse(json);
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
    const result = await trashOwnerFinalVideo(auth.ownerId, parsed.data);
    return NextResponse.json(
      { ok: true, trashed: true, ...result },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: mapErrorStatus(err), headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to move video to Trash.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}

/**
 * PATCH /api/studio/videos
 * Owner-only restore of a soft-deleted individual video from Trash.
 */
export async function PATCH(request: NextRequest) {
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

  const parsed = restoreVideoSchema.safeParse(json);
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
    const result = await restoreOwnerFinalVideo(auth.ownerId, parsed.data);
    return NextResponse.json(
      { ok: true, ...result },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: mapErrorStatus(err), headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to restore video from Trash.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
