import { NextResponse, type NextRequest } from "next/server";
import { classifyVoiceProviderError, ProviderError } from "@/lib/providers";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import {
  assertNoClientUserIdOverride,
  isPaidVoiceGenerationEnabled,
  type RunAuditionInput,
} from "@/lib/voice";
import { assertValidConfiguredVoiceSelection } from "@/lib/voice/provider-registry";
import {
  loadVoiceStudioState,
  runAndPersistVoiceAudition,
} from "@/lib/voice/voice-repository";

export const maxDuration = 300;

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

export async function GET() {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const snapshot = await loadVoiceStudioState(auth.ownerId);
  return NextResponse.json(snapshot, { headers: SECURITY_HEADERS });
}

export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const rate = checkApiRouteRateLimit(
    `voice-audition:${auth.ownerId}`,
    STUDIO_RATE_LIMITS.voiceAudition
  );
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Terlalu banyak permintaan audisi suara. Coba lagi dalam ${rate.retryAfterSec} detik.`,
        code: "RATE_LIMITED",
      },
      {
        status: 429,
        headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) },
      }
    );
  }

  let body: RunAuditionInput;
  try {
    body = (await request.json()) as RunAuditionInput;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request payload." },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  // Reject any client attempt to pass or tamper with `user_id`
  try {
    assertNoClientUserIdOverride(body);
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "user_id cannot be set by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  // Extra top-level guard guaranteeing ZERO accidental paid voice charges
  if (body?.executionMode === "live_paid" && !isPaidVoiceGenerationEnabled()) {
    return NextResponse.json(
      {
        error:
          "Live paid Kiosapi.id audio generation is disabled at the server execution boundary (PAID_VOICE_GENERATION_ENABLED=false) until explicit studio owner approval. Use mock_preview mode for Rp 0 testing.",
        code: "UNSUPPORTED_CAPABILITY",
      },
      { status: 403, headers: SECURITY_HEADERS }
    );
  }

  const startedAt = Date.now();
  try {
    // Authoritative server-side voice provider/model validation for live paid auditions (ZERO silent fallback!)
    if (body?.executionMode === "live_paid") {
      const explicitProvider =
        typeof (body as unknown as Record<string, unknown>).provider === "string" &&
        String((body as unknown as Record<string, unknown>).provider).trim().length > 0
          ? String((body as unknown as Record<string, unknown>).provider).trim()
          : null;
      const requestedProvider = explicitProvider ?? "kiosapi_id";
      const requestedModel =
        typeof body.modelId === "string" && body.modelId.trim()
          ? body.modelId.trim()
          : "xai/grok-tts";
      const enforceStrictLiveChecks = Boolean(explicitProvider) || process.env.NODE_ENV !== "test";
      assertValidConfiguredVoiceSelection({
        provider: requestedProvider,
        modelId: requestedModel,
        language: body.language === "en" ? "en" : "id",
        inputChars: typeof body.scriptText === "string" ? body.scriptText.trim().length : undefined,
        speed: typeof body.speed === "number" ? body.speed : undefined,
        requireExecutable: enforceStrictLiveChecks,
        requireConfiguredCredentials: enforceStrictLiveChecks,
      });
    }
    const result = await runAndPersistVoiceAudition(auth.ownerId, body);
    return NextResponse.json(result, { status: 201, headers: SECURITY_HEADERS });
  } catch (err) {
    if (err instanceof ProviderError) {
      const classified = classifyVoiceProviderError(err);
      const status =
        err.code === "AUTH_ERROR"
          ? 401
          : err.code === "INSUFFICIENT_BALANCE" ||
              err.code === "PAYMENT_REQUIRED" ||
              err.code === "SPEND_CAP_REACHED"
            ? 402
            : err.code === "UNSUPPORTED_CAPABILITY" ||
                err.code === "TOKEN_GROUP_MISMATCH"
              ? 403
              : err.code === "MODEL_NOT_FOUND"
                ? 404
                : err.code === "VALIDATION_ERROR" || err.code === "INVALID_VOICE_ID"
                  ? 400
                  : err.code === "MODERATION_BLOCKED"
                    ? 422
                    : err.code === "RATE_LIMITED"
                      ? 429
                      : err.code === "TIMEOUT"
                        ? 504
                        : err.code === "UPSTREAM_UNAVAILABLE" ||
                            err.code === "INVALID_AUDIO_RESPONSE" ||
                            err.code === "NETWORK_ERROR"
                          ? 502
                          : err.code === "CONFIG_ERROR"
                            ? 503
                            : 500;
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          errorCategory: classified.category,
          diagnostics: {
            provider: err.provider,
            endpoint: err.endpoint ?? "https://api.kiosapi.id/v1/audio/speech",
            modelId: err.modelId ?? body?.modelId ?? "xai/grok-tts",
            httpStatus: err.httpStatus ?? status,
            upstreamCode: err.upstreamCode ?? null,
            requestId: err.requestId ?? null,
            cfRay: err.cfRay ?? null,
            responseOrigin: err.responseOrigin ?? null,
            billedCostIdrHeader: err.billedCostIdrHeader ?? null,
            remainingBalanceIdrHeader: err.remainingBalanceIdrHeader ?? null,
            durationMs: err.durationMs ?? Date.now() - startedAt,
            characterSlug: body?.characterSlug ?? null,
            voiceId: body?.voiceId ?? null,
            labelId: classified.labelId,
            labelEn: classified.labelEn,
            hintId: classified.hintId,
            hintEn: classified.hintEn,
          },
        },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      {
        error: "Failed to run voice audition sample.",
        code: "UNKNOWN_ERROR",
        errorCategory: "internal_application_error",
        diagnostics: {
          provider: "supabase",
          endpoint: "/api/voice/auditions",
          modelId: body?.modelId ?? "xai/grok-tts",
          httpStatus: 500,
          upstreamCode: null,
          requestId: null,
          cfRay: null,
          responseOrigin: "shaa_application",
          billedCostIdrHeader: null,
          remainingBalanceIdrHeader: null,
          durationMs: Date.now() - startedAt,
          characterSlug: body?.characterSlug ?? null,
          voiceId: body?.voiceId ?? null,
          labelId: "Kesalahan Internal Aplikasi (HTTP 500)",
          labelEn: "Internal Application Error (HTTP 500)",
          hintId:
            "Kesalahan internal terjadi di server aplikasi SHAA Productions (bukan HTTP 502 dari Kiosapi.id). Periksa provider_logs dan verifikasi saldo sebelum mencoba ulang.",
          hintEn:
            "An internal error occurred in the SHAA Productions server (not a Kiosapi.id 502). Inspect provider_logs and verify balance before retrying.",
        },
      },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
