import { NextResponse, type NextRequest } from "next/server";
import { createServerBalanceMonitorService } from "@/lib/billing";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only READ-ONLY Provider Balance & Budget Monitor endpoint (`$0.00 / Rp 0`).
 * - Queries Kiosapi.id official read-only endpoints (`GET /v1/saldo`, `GET /v1/tier`,
 *   `GET /v1/pemakaian?hari=N`) strictly on the server using `KIOS_ID_API_KEY`.
 * - Reads persisted manual USD snapshots for KiosAPI.com & Sumopod.
 * - Uses 60-second short server cache unless `?refresh=1` is supplied.
 * - NEVER makes paid calls, NEVER mutates `media_provider_state`, NEVER exposes API keys.
 */
export async function GET(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const rate = checkApiRouteRateLimit(
    `balance-refresh:${auth.ownerId}`,
    STUDIO_RATE_LIMITS.balanceRefresh
  );
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Terlalu banyak permintaan refresh saldo. Coba lagi dalam ${rate.retryAfterSec} detik.`,
        code: "RATE_LIMITED",
      },
      {
        status: 429,
        headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) },
      }
    );
  }

  const url = request.nextUrl;
  const refreshParam = url.searchParams.get("refresh");
  const forceRefresh = refreshParam === "1" || refreshParam === "true";
  const rawDays = Number(url.searchParams.get("days") ?? "7");
  const days = Number.isFinite(rawDays)
    ? Math.max(1, Math.min(90, Math.round(rawDays)))
    : 7;

  try {
    const service = createServerBalanceMonitorService();
    const snapshot = await service.getSnapshot(auth.ownerId, {
      forceRefresh,
      skipLiveFetch: false,
      days,
      timeoutMs: 12_000,
    });
    return NextResponse.json(snapshot, { status: 200, headers: SECURITY_HEADERS });
  } catch {
    return NextResponse.json(
      {
        error: "Failed to load provider balance monitor snapshot.",
        code: "UNKNOWN_ERROR",
      },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
