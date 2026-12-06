import { NextResponse } from "next/server";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { loadVideoProviderDashboardSnapshot } from "@/lib/video/video-repository";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only read endpoint for persistent Phase 3 Video Provider Router state,
 * provider-bound video jobs, and separated USD / IDR cost summaries.
 */
export async function GET() {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const snapshot = await loadVideoProviderDashboardSnapshot(auth.ownerId);
  return NextResponse.json(snapshot, { status: 200, headers: SECURITY_HEADERS });
}
