import { NextResponse, type NextRequest } from "next/server";
import { fetchDynamicProviderCatalog } from "@/lib/providers/catalog-service";
import { loadOwnerProviderSelection } from "@/lib/providers/owner-selection-repository";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only Dynamic Provider Intelligence & Model Catalog endpoint.
 * Calls strictly FREE, read-only GET endpoints across KiosAPI.com, Kiosapi.id, and Sumopod
 * ($0.00 / Rp 0). Never exposes API keys or secrets.
 */
export async function GET(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const forceRefresh = request.nextUrl.searchParams.get("refresh") === "true";
  const [catalog, selection] = await Promise.all([
    fetchDynamicProviderCatalog({
      forceRefresh,
      ownerIdForPersistence: auth.ownerId,
    }),
    loadOwnerProviderSelection(auth.ownerId),
  ]);

  return NextResponse.json(
    {
      catalog,
      selection,
      billedCostUsd: 0,
      billedCostIdr: 0,
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
}
