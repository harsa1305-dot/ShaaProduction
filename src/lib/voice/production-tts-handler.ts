import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { shouldPersistOperationalWrites } from "@/lib/env";
import {
  classifyVoiceProviderError,
  KiosApiIdAdapter,
  PRIMARY_TTS_MODEL_ID,
  ProviderError,
  recordProviderLog,
  type KiosApiIdTtsModelId,
} from "@/lib/providers";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import {
  requireVerifiedOwnerApi,
  type VerifiedOwnerApiResult,
} from "@/lib/supabase/owner-auth";
import {
  assertNoClientUserIdOverride,
  isPaidVoiceGenerationEnabled,
  synthesizeOrReuseAudioTake,
  type AudioTakeStore,
} from "@/lib/voice";
import {
  buildFfmpegVoiceTrackPayload,
  resolveApprovedVoiceForProductionSynthesis,
  SupabaseAudioTakeStore,
  type ResolvedApprovedProductionVoice,
} from "@/lib/voice/supabase-audio-take-store";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const expressiveCueSchema = z
  .object({
    emotion: z.string().trim().min(1).max(60).optional(),
    speed: z.number().min(0.25).max(4.0).optional(),
    pauseBeforeMs: z.number().int().min(0).max(5000).optional(),
    pauseAfterMs: z.number().int().min(0).max(5000).optional(),
    interruptionMode: z.enum(["none", "tight_turn", "overlap_interrupt"]).optional(),
  })
  .strict();

/**
 * Strict production TTS synthesis payload schema.
 * Rejects unknown fields (including `executionMode`, `isMockPreview`, `user_id`, `userId`)
 * so mock/test flags can NEVER impersonate approved production voice audio.
 */
export const productionVoiceSynthesizeSchema = z
  .object({
    projectId: z.string().uuid(),
    episodeId: z.string().uuid().nullable().optional(),
    sceneId: z.string().uuid().nullable().optional(),
    dialogueLineId: z.string().trim().min(1).max(120),
    characterSlug: z.string().trim().min(1).max(60),
    npcAssignmentId: z.string().uuid().nullable().optional(),
    text: z.string().trim().min(1).max(8000),
    language: z.enum(["id", "en"]).default("id"),
    /** Independent TTS provider selection (`kiosapi_id` or `kiosapi`); never auto-switches. */
    provider: z.enum(["kiosapi_id", "kiosapi"]).optional(),
    modelId: z.string().trim().min(1).max(120).optional(),
    /** Optional verification voiceId: must match the already-locked Voice Identity Bible entry. */
    voiceId: z.string().trim().min(1).optional(),
    /** Locked to `"mp3"` matching actual Kiosapi.id TTS gateway output. */
    responseFormat: z.literal("mp3").default("mp3"),
    startOffsetSeconds: z.number().min(0).max(7200).default(0),
    offsetMs: z.number().int().min(-5000).max(30_000).optional(),
    expressive: expressiveCueSchema.optional(),
    maxCapIdr: z.number().nonnegative().optional(),
    discountPct: z.number().min(0).max(100).default(0),
    regenerate: z.boolean().default(false),
  })
  .strict();

export interface ProductionVoiceSynthesizeDeps {
  requireOwner?: typeof requireVerifiedOwnerApi;
  checkRateLimit?: typeof checkApiRouteRateLimit;
  allowPaidVoiceGeneration?: boolean;
  resolveApprovedVoice?: (params: {
    ownerId: string;
    projectId: string;
    episodeId?: string | null;
    sceneId?: string | null;
    characterSlug: string;
    npcAssignmentId?: string | null;
    requestedVoiceId?: string | null;
    requestedModelId?: KiosApiIdTtsModelId | null;
  }) => Promise<ResolvedApprovedProductionVoice>;
  createStore?: () => AudioTakeStore;
  createAdapter?: () => KiosApiIdAdapter;
  getSpendingCapIdr?: (ownerId: string) => number | null | Promise<number | null>;
  recordLog?: typeof recordProviderLog;
  shouldPersistLogs?: () => boolean;
}

function resolveEffectiveMaxCapIdr(
  requestedCap: number | undefined,
  spendingControlCap: number | null
): number | null {
  const candidates: number[] = [];
  if (typeof requestedCap === "number" && Number.isFinite(requestedCap) && requestedCap >= 0) {
    candidates.push(requestedCap);
  }
  if (
    typeof spendingControlCap === "number" &&
    Number.isFinite(spendingControlCap) &&
    spendingControlCap >= 0
  ) {
    candidates.push(spendingControlCap);
  }
  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

/**
 * Owner-only Production TTS synthesis handler (`POST /api/production/voice/synthesize`).
 *
 * Provider Policy (Owner-Approved):
 *   - Exclusively uses Kiosapi.id (`minimax/speech-2.8-turbo` & `minimax/speech-2.8-hd`).
 *   - NEVER uses MiniMax Official Direct API, Fish Audio, Cartesia, or ElevenLabs.
 *
 * Security Guarantees:
 *   - Owner-only via `requireVerifiedOwnerApi()` (401/403/503).
 *   - Fail-closed HTTP 403 when `PAID_VOICE_GENERATION_ENABLED === false` (zero DB/Storage/TTS calls).
 *   - Strictly bound to owner-approved & locked Voice Identity Bible (`voice_profiles` / `npc_voice_assignments`).
 *   - Enforces SHA-256 idempotency reuse (Rp 0), hard `maxCapIdr`, and `maxAttempts = 1` (no double billing).
 *   - Persists verified MP3 bytes into private Supabase Storage bucket `audio` & `public.audio_assets`
 *     compatible with `POST /api/production/assemble` and Local Manual FFmpeg Worker.
 */
export async function handleProductionVoiceSynthesize(
  request: NextRequest,
  deps: ProductionVoiceSynthesizeDeps = {}
): Promise<NextResponse> {
  const requireOwner = deps.requireOwner ?? requireVerifiedOwnerApi;
  const auth: VerifiedOwnerApiResult = await requireOwner({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const rateCheck = deps.checkRateLimit ?? checkApiRouteRateLimit;
  const rate = rateCheck(
    `production-voice-synth:${auth.ownerId}`,
    STUDIO_RATE_LIMITS.voiceAudition
  );
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Terlalu banyak permintaan sintesis suara produksi. Coba lagi dalam ${rate.retryAfterSec} detik.`,
        code: "RATE_LIMITED",
        retryAfterSec: rate.retryAfterSec,
      },
      {
        status: 429,
        headers: {
          ...SECURITY_HEADERS,
          "Retry-After": String(rate.retryAfterSec),
        },
      }
    );
  }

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
        error: err instanceof Error ? err.message : "user_id cannot be set by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const parsed = productionVoiceSynthesizeSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues
          .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
          .join("; "),
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  // HARD FAIL-CLOSED PAID VOICE GATE — strictly blocks BEFORE any DB lookup, Storage write, or Kiosapi.id call
  const paidVoiceEnabled =
    deps.allowPaidVoiceGeneration ?? isPaidVoiceGenerationEnabled();
  if (!paidVoiceEnabled) {
    return NextResponse.json(
      {
        error:
          "Paid production voice synthesis via Kiosapi.id is disabled at the server execution boundary (PAID_VOICE_GENERATION_ENABLED=false). No TTS call, Storage upload, or billing occurred.",
        code: "UNSUPPORTED_CAPABILITY",
        paidVoiceGenerationEnabled: false,
      },
      { status: 403, headers: SECURITY_HEADERS }
    );
  }

  const data = parsed.data;
  const startedAt = Date.now();
  const logProvider = deps.recordLog ?? recordProviderLog;
  const persistLogs = deps.shouldPersistLogs ?? shouldPersistOperationalWrites;

  // Fail-closed Multi-Provider Guard: NEVER route an explicit KiosAPI.com TTS request to Kiosapi.id!
  if (
    data.provider === "kiosapi" ||
    (data.modelId &&
      data.modelId !== "xai/grok-tts" &&
      data.modelId !== "minimax/speech-2.8-turbo" &&
      data.modelId !== "minimax/speech-2.8-hd")
  ) {
    const requestedProvider = data.provider ?? (data.modelId?.includes("/") ? "kiosapi_id" : "kiosapi");
    const requestedModel = data.modelId ?? (requestedProvider === "kiosapi" ? "grok-tts" : PRIMARY_TTS_MODEL_ID);
    return NextResponse.json(
      {
        error: `Execution blocked (fail-closed, no automatic fallback): '${requestedProvider}:${requestedModel}' is not yet verified for live paid synthesis. Official endpoint/schema documentation and verified pricing are required before live execution.`,
        code: "UNSUPPORTED_CAPABILITY",
        errorCategory: "shaa_validation",
        diagnostics: {
          provider: requestedProvider,
          endpoint:
            requestedProvider === "kiosapi"
              ? "https://kiosapi.com/v1/audio/speech"
              : "https://api.kiosapi.id/v1/audio/speech",
          modelId: requestedModel,
          httpStatus: 403,
          upstreamCode: null,
          requestId: null,
          cfRay: null,
          responseOrigin: "shaa_validation",
          billedCostIdrHeader: null,
          remainingBalanceIdrHeader: null,
          durationMs: Date.now() - startedAt,
          characterSlug: data.characterSlug,
          voiceId: data.voiceId ?? null,
          labelId: "Model TTS Belum Terverifikasi (Fail-Closed)",
          labelEn: "Unverified TTS Model (Fail-Closed)",
          hintId:
            "SHAA tidak pernah berpindah otomatis ke provider lain. Pilih model terverifikasi (kiosapi_id:xai/grok-tts) atau tunggu verifikasi dokumentasi resmi model ini.",
          hintEn:
            "SHAA never silently falls back to another provider. Choose a verified model (kiosapi_id:xai/grok-tts) or wait until official schema verification completes.",
        },
      },
      { status: 403, headers: SECURITY_HEADERS }
    );
  }

  const typedRequestedModelId: KiosApiIdTtsModelId | null =
    data.modelId === "xai/grok-tts" ||
    data.modelId === "minimax/speech-2.8-turbo" ||
    data.modelId === "minimax/speech-2.8-hd"
      ? data.modelId
      : null;

  try {
    const resolveVoice =
      deps.resolveApprovedVoice ?? resolveApprovedVoiceForProductionSynthesis;
    const approvedVoice = await resolveVoice({
      ownerId: auth.ownerId,
      projectId: data.projectId,
      episodeId: data.episodeId ?? null,
      sceneId: data.sceneId ?? null,
      characterSlug: data.characterSlug,
      npcAssignmentId: data.npcAssignmentId ?? null,
      requestedVoiceId: data.voiceId ?? null,
      requestedModelId: typedRequestedModelId,
    });

    // Owner spending caps are removed by default (`null` = unlimited).
    // Honors an explicit caller-supplied `maxCapIdr` or test override only if provided.
    const spendingCapIdr: number | null = deps.getSpendingCapIdr
      ? await deps.getSpendingCapIdr(auth.ownerId)
      : null;
    const effectiveMaxCapIdr = resolveEffectiveMaxCapIdr(data.maxCapIdr, spendingCapIdr);

    const store = deps.createStore ? deps.createStore() : new SupabaseAudioTakeStore();
    const adapter = deps.createAdapter ? deps.createAdapter() : new KiosApiIdAdapter();

    const result = await synthesizeOrReuseAudioTake(
      {
        userId: auth.ownerId,
        projectId: data.projectId,
        episodeId: data.episodeId ?? null,
        sceneId: data.sceneId ?? null,
        dialogueLineId: data.dialogueLineId,
        characterSlug: approvedVoice.speakerSlug,
        voiceProfileId: approvedVoice.voiceProfileId,
        voiceProfileVersion: approvedVoice.voiceProfileVersion,
        voiceId: approvedVoice.voiceId,
        modelId: approvedVoice.modelId,
        language: data.language,
        text: data.text,
        expressive: data.expressive,
        baselineSpeed: approvedVoice.baselineSpeed,
        startOffsetSeconds: data.startOffsetSeconds,
        offsetMs: data.offsetMs,
        responseFormat: "mp3",
        executionMode: "live_paid",
        regenerate: data.regenerate,
        maxCapIdr: effectiveMaxCapIdr,
        discountPct: data.discountPct,
      },
      {
        store,
        kiosApiIdAdapter: adapter,
        allowLivePaidOverride: paidVoiceEnabled,
      }
    );

    if (!result.deduplicated && persistLogs()) {
      await logProvider({
        userId: auth.ownerId,
        projectId: data.projectId,
        provider: "kiosapi_id",
        endpoint: "https://api.kiosapi.id/v1/audio/speech",
        httpMethod: "POST",
        httpStatus: 200,
        modelId: result.take.modelId,
        durationMs: Date.now() - startedAt,
        success: true,
        metadata: {
          event: "production_voice_tts_succeeded",
          dialogueLineId: result.take.dialogueLineId,
          characterSlug: result.take.characterSlug,
          voiceId: result.take.voiceId,
          language: result.take.language,
          takeVersion: result.take.takeVersion,
          billedCostIdr: result.billedCostIdr,
          remainingBalanceIdr: result.remainingBalanceIdr,
          costHeaderVerified: result.costHeaderVerified,
          requestId: result.requestId ?? null,
          cfRay: result.cfRay ?? null,
          responseFormat: "mp3",
        },
      });
    }

    return NextResponse.json(
      {
        ok: true,
        provider: "kiosapi_id",
        deduplicated: result.deduplicated,
        audioAssetId: result.take.id,
        storageBucket: result.take.storageBucket,
        storagePath: result.take.storagePath,
        contentType: result.take.contentType,
        characterSlug: result.take.characterSlug,
        speakerName: approvedVoice.speakerName,
        voiceId: result.take.voiceId,
        modelId: result.take.modelId,
        voiceProfileId: result.take.voiceProfileId,
        voiceProfileVersion: approvedVoice.voiceProfileVersion,
        language: result.take.language,
        spokenLanguageCode: result.take.spokenLanguageCode,
        takeVersion: result.take.takeVersion,
        isActiveTake: result.take.isActiveTake,
        isMockPreview: false,
        idempotencyHash: result.take.idempotencyHash,
        contentSha256: result.take.contentSha256,
        durationSeconds: result.take.durationSeconds,
        durationMs: result.take.durationMs,
        sampleRateHz: result.take.sampleRateHz,
        startOffsetSeconds: result.take.startOffsetSeconds ?? 0,
        offsetMs: result.take.offsetMs ?? 0,
        volumeGain: result.take.volumeGain ?? 1,
        estimatedCostIdr: result.take.estimatedCostIdr,
        billedCostIdr: result.billedCostIdr,
        remainingBalanceIdr: result.remainingBalanceIdr,
        costHeaderVerified: result.costHeaderVerified,
        billingRecorded: result.billingRecorded,
        expressive: result.take.expressive,
        approvedSpeed: approvedVoice.approvedSpeed,
        baselineSpeed: approvedVoice.baselineSpeed,
        emotionNormalizationWarning: result.take.expressive.warning,
        ffmpegAudioTrackPayload: buildFfmpegVoiceTrackPayload(result.take),
      },
      {
        status: result.deduplicated ? 200 : 201,
        headers: SECURITY_HEADERS,
      }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      const classified = classifyVoiceProviderError(err);
      const shouldLogProviderFailure =
        err.code === "UPSTREAM_UNAVAILABLE" ||
        err.code === "TIMEOUT" ||
        err.code === "NETWORK_ERROR" ||
        err.code === "INVALID_AUDIO_RESPONSE" ||
        err.code === "RATE_LIMITED" ||
        err.code === "INSUFFICIENT_BALANCE" ||
        err.code === "PAYMENT_REQUIRED" ||
        err.code === "SPEND_CAP_REACHED" ||
        err.code === "MODERATION_BLOCKED" ||
        err.code === "MODEL_NOT_FOUND" ||
        err.code === "INVALID_VOICE_ID" ||
        err.code === "AUTH_ERROR" ||
        (err.provider === "kiosapi_id" && err.responseOrigin === "provider_gateway") ||
        (err.provider === "supabase" && err.code === "UNKNOWN_ERROR");

      if (persistLogs() && shouldLogProviderFailure) {
        await logProvider({
          userId: auth.ownerId,
          projectId: data.projectId,
          provider: err.provider === "supabase" ? "supabase" : "kiosapi_id",
          endpoint: err.endpoint ?? "https://api.kiosapi.id/v1/audio/speech",
          httpMethod: "POST",
          httpStatus: err.httpStatus ?? null,
          modelId: err.modelId ?? data.modelId ?? PRIMARY_TTS_MODEL_ID,
          durationMs: err.durationMs ?? Date.now() - startedAt,
          success: false,
          errorMessage: err.message,
          metadata: {
            event: "production_voice_tts_failed",
            code: err.code,
            errorCategory: classified.category,
            responseOrigin: err.responseOrigin ?? null,
            upstreamCode: err.upstreamCode ?? null,
            upstreamBodySnippet: err.upstreamBodySnippet ?? null,
            requestId: err.requestId ?? null,
            cfRay: err.cfRay ?? null,
            billedCostIdrHeader: err.billedCostIdrHeader ?? null,
            remainingBalanceIdrHeader: err.remainingBalanceIdrHeader ?? null,
            dialogueLineId: data.dialogueLineId,
            characterSlug: data.characterSlug,
            voiceId: data.voiceId ?? null,
            language: data.language,
            inputChars: data.text.length,
          },
        });
      }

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
              : err.code === "MODEL_NOT_FOUND" || err.httpStatus === 404
                ? 404
                : err.code === "VALIDATION_ERROR" || err.code === "INVALID_VOICE_ID"
                  ? 400
                  : err.code === "TASK_NOT_READY"
                    ? 409
                    : err.code === "MODERATION_BLOCKED"
                      ? 422
                      : err.code === "RATE_LIMITED"
                        ? 429
                        : err.code === "TIMEOUT"
                          ? 504
                          : err.code === "CONFIG_ERROR"
                            ? 503
                            : err.code === "UPSTREAM_UNAVAILABLE" ||
                                err.code === "INVALID_AUDIO_RESPONSE" ||
                                err.code === "NETWORK_ERROR"
                              ? 502
                              : 500;

      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          errorCategory: classified.category,
          diagnostics: {
            provider: err.provider,
            endpoint: err.endpoint ?? "https://api.kiosapi.id/v1/audio/speech",
            modelId: err.modelId ?? data.modelId ?? PRIMARY_TTS_MODEL_ID,
            httpStatus: err.httpStatus ?? status,
            upstreamCode: err.upstreamCode ?? null,
            requestId: err.requestId ?? null,
            cfRay: err.cfRay ?? null,
            responseOrigin: err.responseOrigin ?? null,
            billedCostIdrHeader: err.billedCostIdrHeader ?? null,
            remainingBalanceIdrHeader: err.remainingBalanceIdrHeader ?? null,
            durationMs: err.durationMs ?? Date.now() - startedAt,
            characterSlug: data.characterSlug,
            voiceId: data.voiceId ?? null,
            labelId: classified.labelId,
            labelEn: classified.labelEn,
            hintId: classified.hintId,
            hintEn: classified.hintEn,
          },
        },
        { status, headers: SECURITY_HEADERS }
      );
    }

    if (persistLogs()) {
      await logProvider({
        userId: auth.ownerId,
        projectId: data.projectId,
        provider: "supabase",
        endpoint: "/api/production/voice/synthesize",
        httpMethod: "POST",
        httpStatus: 500,
        modelId: data.modelId ?? PRIMARY_TTS_MODEL_ID,
        durationMs: Date.now() - startedAt,
        success: false,
        errorMessage:
          err instanceof Error ? err.message : "Failed to synthesize production voice dialogue.",
        metadata: {
          event: "production_voice_tts_internal_error",
          errorCategory: "internal_application_error",
          responseOrigin: "shaa_application",
          dialogueLineId: data.dialogueLineId,
          characterSlug: data.characterSlug,
        },
      });
    }

    return NextResponse.json(
      {
        error: "Failed to synthesize production voice dialogue.",
        code: "UNKNOWN_ERROR",
        errorCategory: "internal_application_error",
        diagnostics: {
          provider: "supabase",
          endpoint: "/api/production/voice/synthesize",
          modelId: data.modelId ?? PRIMARY_TTS_MODEL_ID,
          httpStatus: 500,
          upstreamCode: null,
          requestId: null,
          cfRay: null,
          responseOrigin: "shaa_application",
          billedCostIdrHeader: null,
          remainingBalanceIdrHeader: null,
          durationMs: Date.now() - startedAt,
          characterSlug: data.characterSlug,
          voiceId: data.voiceId ?? null,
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
