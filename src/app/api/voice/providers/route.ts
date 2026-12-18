import { NextResponse, type NextRequest } from "next/server";
import { loadOwnerProviderSelection } from "@/lib/providers/owner-selection-repository";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { isPaidVoiceGenerationEnabled } from "@/lib/voice/presets";
import { listConfiguredVoiceProviders } from "@/lib/voice/provider-registry";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only endpoint listing genuinely configured AI voice providers & verified TTS models.
 *
 * Guarantees (mirroring `GET /api/video/providers`):
 *   - Returns ONLY providers whose server adapter AND API credentials are actually configured.
 *   - NEVER exposes API keys or secrets to the browser.
 *   - Optional `?verify=1` executes free `$0.00` connectivity verification (`GET /v1/models` + `GET /v1/saldo`)
 *     — NEVER invokes paid speech synthesis.
 */
export async function GET(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const rate = checkApiRouteRateLimit(
    `voice-providers-get:${auth.ownerId}`,
    STUDIO_RATE_LIMITS.providerVerify
  );
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Terlalu banyak permintaan pemeriksaan provider suara. Coba lagi dalam ${rate.retryAfterSec} detik.`,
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
      listConfiguredVoiceProviders(auth.ownerId, {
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
          ttsProvider: currentSelection.ttsProvider,
          ttsModel: currentSelection.ttsModel,
          videoProvider: currentSelection.videoProvider,
          videoModel: currentSelection.videoModel,
          llmProvider: currentSelection.llmProvider,
          llmModel: currentSelection.llmModel,
        },
        paidVoiceGenerationEnabled: isPaidVoiceGenerationEnabled(),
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
            : "Gagal memuat daftar provider suara terkonfigurasi.",
        code: "UNKNOWN_ERROR",
      },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
