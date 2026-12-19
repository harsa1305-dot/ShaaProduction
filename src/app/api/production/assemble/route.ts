import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  entertainmentPaletteInputSchema,
  visualEffectFlagsPatchSchema,
  visualIntensityInputSchema,
} from "@/lib/creative/types";
import { loadAssemblyContextForRun } from "@/lib/production/assembly-context";
import { createServerProductionOrchestrator } from "@/lib/production/production-repository";
import { ProviderError } from "@/lib/providers/errors";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

export const maxDuration = 300;

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const assembleRequestSchema = z
  .object({
    runId: z.string().uuid(),
    framingMode: z.enum(["pad", "crop_fill"]).optional(),
    includeNativeClipAudio: z.boolean().optional(),
    nativeAudioVolume: z.number().min(0).max(2).optional(),
    /** Explicit owner opt-in for burned-in `.ass` subtitles (STRICTLY `false` by default). */
    includeSubtitles: z.boolean().optional().default(false),
    visualIntensity: visualIntensityInputSchema.optional(),
    entertainmentPalette: entertainmentPaletteInputSchema.nullable().optional(),
    visualEffectFlags: visualEffectFlagsPatchSchema.optional(),
    motionMode: z
      .enum(["auto_smart", "animate_on_twos_12_in_24", "smooth_24fps"])
      .optional(),
  })
  .strict();

/**
 * Owner-only zero-cost endpoint ($0.00 / Rp 0) that generates the synchronized anime `.ass`
 * subtitle file, collects active owner-scoped private `audio` bucket tracks (`voice`, `bgm`, `sfx`),
 * and idempotently enqueues a `video_assembly` job for the decoupled Local Modular FFmpeg Worker.
 *
 * Strictly NEVER runs paid AI/voice/video generation and NEVER executes FFmpeg inside Vercel Serverless.
 */
export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const rate = checkApiRouteRateLimit(
    `assemble:${auth.ownerId}`,
    STUDIO_RATE_LIMITS.productionStart
  );
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Terlalu banyak permintaan antrean render. Coba lagi dalam ${rate.retryAfterSec} detik.`,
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
        error:
          err instanceof Error
            ? err.message
            : "user_id cannot be supplied by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const parsed = assembleRequestSchema.safeParse(json);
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
    const { audioPaths, visualProfile, motionConfig, informationalSelection } =
      await loadAssemblyContextForRun(auth.ownerId, parsed.data.runId, {
        visualIntensity: parsed.data.visualIntensity,
        entertainmentPalette: parsed.data.entertainmentPalette,
        visualEffectFlags: parsed.data.visualEffectFlags,
        motionMode: parsed.data.motionMode,
      });
    const orchestrator = createServerProductionOrchestrator();
    const result = await orchestrator.prepareSubtitlesAndEnqueueAssembly(
      auth.ownerId,
      parsed.data.runId,
      {
        audioPaths,
        framingMode: parsed.data.framingMode,
        includeNativeClipAudio: parsed.data.includeNativeClipAudio,
        nativeAudioVolume: parsed.data.nativeAudioVolume,
        includeSubtitles: parsed.data.includeSubtitles === true,
        visualProfile,
        motionConfig,
        informationalSelection,
      }
    );

    return NextResponse.json(
      {
        ok: true,
        ...result,
        audioTrackCount: audioPaths.length,
        billedCostUsd: 0,
        billedCostIdr: 0,
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "VALIDATION_ERROR"
          ? 400
          : err.code === "TASK_NOT_READY"
            ? 409
            : err.code === "CONFIG_ERROR"
              ? 503
              : 500;
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to enqueue full episode FFmpeg assembly.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
