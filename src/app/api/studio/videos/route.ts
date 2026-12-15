import { NextResponse } from "next/server";
import { listOwnerFinalVideoLibrary } from "@/lib/studio/final-video-library";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only Final Video Library endpoint.
 * Returns all truly completed final exports (`assembled_episode`, `teaser_clip`, `short_export`)
 * backed by persisted `exports` bucket MP4 files and `completed` `production_runs`.
 * Never returns failed or incomplete runs and never exposes raw credentials.
 */
export async function GET() {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const videos = await listOwnerFinalVideoLibrary(auth.ownerId);

  return NextResponse.json(
    {
      ok: true,
      videos,
      total: videos.length,
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
}
