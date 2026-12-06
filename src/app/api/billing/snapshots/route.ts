import { NextResponse, type NextRequest } from "next/server";
import {
  createServerBalanceMonitorService,
  manualBalanceSnapshotInputSchema,
} from "@/lib/billing";
import { ProviderError } from "@/lib/providers/errors";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only endpoint to record manual USD balance snapshots for providers without
 * verified public balance APIs (`kiosapi` and `sumopod`).
 * Zero paid API calls ($0.00 / Rp 0).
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

  const parsed = manualBalanceSnapshotInputSchema.safeParse(json);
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
    const service = createServerBalanceMonitorService();
    const saveResult = await service.saveManualSnapshot(auth.ownerId, parsed.data);
    if (!saveResult.tableReady) {
      return NextResponse.json(
        {
          saved: false,
          tableReady: false,
          code: "MIGRATION_PENDING",
          error:
            "Tabel `public.provider_balance_snapshots` belum tersedia. Jalankan migration `20261206000008_phase4_master_enhancements.sql` di Supabase untuk menyimpan snapshot manual secara persisten.",
        },
        { status: 503, headers: SECURITY_HEADERS }
      );
    }

    const updatedSnapshot = await service.getSnapshot(auth.ownerId, {
      skipLiveFetch: true,
    });

    return NextResponse.json(
      {
        saved: true,
        tableReady: true,
        savedAt: saveResult.savedAt,
        snapshot: updatedSnapshot,
        billedCostUsd: 0,
        billedCostIdr: 0,
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 500, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to save manual balance snapshot.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
