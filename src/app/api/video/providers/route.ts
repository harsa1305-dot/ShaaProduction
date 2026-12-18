import { NextResponse, type NextRequest } from "next/server";
import { isPaidVideoGenerationEnabled } from "@/lib/production/types";
import { loadOwnerProviderSelection } from "@/lib/providers/owner-selection-repository";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { listConfiguredVideoProviders } from "@/lib/video/provider-registry";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only endpoint listing genuinely configured AI video providers & verified models.
 *
 * Guarantees:
 * - Returns ONLY providers whose server API credentials are actually configured.
 * - NEVER exposes API keys or secrets to the browser.
 * - Optional `?verify=1` runs $0.00 `GET /v1/models` connectivity verification per configured provider.
 */
export async function GET(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const rate = checkApiRouteRateLimit(
    `video-providers-get:${auth.ownerId}`,
    STUDIO_RATE_LIMITS.providerVerify
  );
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Terlalu banyak permintaan pemeriksaan provider. Coba lagi dalam ${rate.retryAfterSec} detik.`,
        code: "RATE_LIMITED",
      },
      {
        status: 429,
        headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) },
      }
    );
  }

  const verify =
    request.nextUrl.searchParams.get("verify") === "1" ||
    request.nextUrl.searchParams.get("verify") === "true";

  try {
    const [providers, currentSelection] = await Promise.all([
      listConfiguredVideoProviders(auth.ownerId, {
        verifyConnections: verify,
        includeBalances: true,
      }),
      loadOwnerProviderSelection(auth.ownerId),
    ]);

    return NextResponse.json(
      {
        ok: true,
        verifiedLive: verify,
        providers,
        currentSelection: {
          videoProvider: currentSelection.videoProvider,
          videoModel: currentSelection.videoModel,
          llmProvider: currentSelection.llmProvider,
          llmModel: currentSelection.llmModel,
          ttsProvider: currentSelection.ttsProvider,
          ttsModel: currentSelection.ttsModel,
        },
        paidVideoGenerationEnabled: isPaidVideoGenerationEnabled(),
        billedCostUsd: 0,
        billedCostIdr: 0,
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal memuat daftar provider video terkonfigurasi.",
        code: "UNKNOWN_ERROR",
      },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
