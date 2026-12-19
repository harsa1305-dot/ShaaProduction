import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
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

/** Hard ceiling per request so a single HTTP handler never fans out unbounded provider calls. */
const MAX_CLIPS_PER_POLL = 12;

const pollRequestSchema = z
  .object({
    productionRunId: z.string().uuid(),
    /**
     * When `true` (default), once EVERY clip of the run finishes and is archived to private
     * Storage, automatically binds active audio/visual/motion settings (with subtitles OFF by
     * default) and idempotently enqueues the FFmpeg `video_assembly` job ($0.00).
     */
    autoEnqueueAssembly: z.boolean().optional().default(true),
    /** Explicit owner opt-in to burn subtitles during auto-assembly (strictly `false` by default). */
    includeSubtitles: z.boolean().optional().default(false),
  })
  .strict();

/**
 * Owner-only asynchronous task polling endpoint.
 *
 * Polls every in-flight clip of a run through the existing Phase 3 `VideoProviderRouter`
 * (originating provider only), immediately archives completed MP4 bytes to the private
 * `clips` bucket via `ProductionOrchestrator.pollAndArchiveClip()`, and — when all clips
 * have finished — idempotently prepares `.ass` subtitles and enqueues the FFmpeg assembly job.
 *
 * - NEVER submits a new video task, so it can never create a new charge.
 * - Idempotent: completed/archived clips short-circuit with ZERO upstream calls, and
 *   assembly uses idempotency key `assembly:${runId}:v1` so no duplicate FFmpeg jobs are created.
 * - Per-clip failures are isolated and reported; they never abort the rest of the batch.
 */
export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const rate = checkApiRouteRateLimit(
    `production-poll:${auth.ownerId}`,
    STUDIO_RATE_LIMITS.productionPoll
  );
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Terlalu banyak permintaan polling. Coba lagi dalam ${rate.retryAfterSec} detik.`,
        code: "RATE_LIMITED",
      },
      {
        status: 429,
        headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) },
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
        error: err instanceof Error ? err.message : "user_id cannot be supplied by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const parsed = pollRequestSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues.map((i) => i.message).join("; "),
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const { productionRunId, autoEnqueueAssembly, includeSubtitles } = parsed.data;

  try {
    const orchestrator = createServerProductionOrchestrator();
    const outcome = await orchestrator.pollInFlightClips(auth.ownerId, productionRunId, {
      maxClips: MAX_CLIPS_PER_POLL,
    });

    let assemblyAutoEnqueued = false;
    let assemblyCreated = false;
    let assemblyJobId: string | null = null;
    let subtitleStoragePath: string | null = null;
    let assemblyError: string | null = null;

    if (
      autoEnqueueAssembly &&
      outcome.allClipsCompleted &&
      outcome.readyForAssembly !== false &&
      typeof orchestrator.prepareSubtitlesAndEnqueueAssembly === "function"
    ) {
      try {
        const ctx = await loadAssemblyContextForRun(auth.ownerId, productionRunId);
        const assembled = await orchestrator.prepareSubtitlesAndEnqueueAssembly(
          auth.ownerId,
          productionRunId,
          {
            audioPaths: ctx.audioPaths,
            includeSubtitles: includeSubtitles === true,
            visualProfile: ctx.visualProfile,
            motionConfig: ctx.motionConfig,
            informationalSelection: ctx.informationalSelection,
          }
        );
        assemblyAutoEnqueued = true;
        assemblyCreated = assembled.created;
        assemblyJobId = assembled.assemblyJob.id;
        subtitleStoragePath = assembled.subtitleStoragePath;
      } catch (asmErr) {
        assemblyError =
          asmErr instanceof Error
            ? asmErr.message.slice(0, 240)
            : "Auto-enqueue FFmpeg assembly failed.";
      }
    }

    return NextResponse.json(
      {
        ...outcome,
        assemblyAutoEnqueued,
        assemblyCreated,
        assemblyJobId,
        subtitleStoragePath,
        assemblyError,
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "VALIDATION_ERROR"
          ? 404
          : err.code === "CONFIG_ERROR"
            ? 503
            : 500;
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to poll production clips.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
