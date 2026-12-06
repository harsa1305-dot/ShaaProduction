import { NextResponse } from "next/server";
import { loadProductionRoomSnapshot } from "@/lib/production/production-repository";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only read-only endpoint returning the Phase 4 Stage 5–7 Production Room snapshot.
 * Strictly NEVER creates jobs or invokes paid external APIs.
 */
export async function GET() {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const snapshot = await loadProductionRoomSnapshot(auth.ownerId);
  return NextResponse.json(snapshot, { status: 200, headers: SECURITY_HEADERS });
}
