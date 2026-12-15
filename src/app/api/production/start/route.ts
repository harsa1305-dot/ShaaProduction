import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { buildClipReferenceResolver } from "@/lib/production/character-continuity";
import {
  createServerProductionOrchestrator,
  loadProductionRoomSnapshot,
} from "@/lib/production/production-repository";
import { SupabaseProductionStorage } from "@/lib/production/storage-service";
import {
  isPaidVideoGenerationEnabled,
  isPaidVoiceGenerationEnabled,
} from "@/lib/production/types";
import { ProviderError } from "@/lib/providers/errors";
import { loadOwnerProviderSelection } from "@/lib/providers/owner-selection-repository";
import { toImmutableProjectProviderSnapshot } from "@/lib/providers/owner-selection-types";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const startRequestSchema = z
  .object({
    projectId: z.string().uuid(),
    productionRunId: z.string().uuid().optional().nullable(),
    mode: z.enum(["plan_only", "dispatch_live", "retry_failed"]).default("plan_only"),
    audioMode: z
      .enum(["minimax_h3_native", "voice_bible_tts_mix"])
      .default("minimax_h3_native"),
    runKey: z.string().trim().min(4).max(80).optional(),
  })
  .strict();

/**
 * Owner-only Production Orchestrator start endpoint.
 * - `plan_only`: creates persistent parent run, 4–12s clip plans, and timeline ($0.00 / Rp 0).
 * - `dispatch_live` / `retry_failed`: STRICTLY verifies server-side Stage 5 approval AND
 *   hard paid generation flags (`PAID_VIDEO_GENERATION_ENABLED=false` blocks live paid calls!).
 */
export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const rate = checkApiRouteRateLimit(
    `production-start:${auth.ownerId}`,
    STUDIO_RATE_LIMITS.productionStart
  );
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Terlalu banyak permintaan produksi. Coba lagi dalam ${rate.retryAfterSec} detik.`,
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

  const parsed = startRequestSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues.map((i) => i.message).join("; "),
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const { projectId, productionRunId, mode, audioMode, runKey } = parsed.data;

  const paidVideoEnabled = isPaidVideoGenerationEnabled();
  const paidVoiceEnabled = isPaidVoiceGenerationEnabled();

  // Hard server-side execution boundary before dispatching any paid provider job
  if (mode !== "plan_only" && !paidVideoEnabled) {
    return NextResponse.json(
      {
        error:
          "Paid video generation is locked OFF at the server execution boundary (PAID_VIDEO_GENERATION_ENABLED=false; set SHAA_ENABLE_PAID_VIDEO_GENERATION=true after owner approval to enable). No KiosAPI.com or Kiosapi.id call was made.",
        code: "PAID_GENERATION_DISABLED",
        paidVideoGenerationEnabled: paidVideoEnabled,
        paidVoiceGenerationEnabled: paidVoiceEnabled,
      },
      { status: 409, headers: SECURITY_HEADERS }
    );
  }

  if (
    mode !== "plan_only" &&
    audioMode === "voice_bible_tts_mix" &&
    !paidVoiceEnabled
  ) {
    return NextResponse.json(
      {
        error:
          "Paid voice TTS generation is locked OFF at the server execution boundary (PAID_VOICE_GENERATION_ENABLED=false; set SHAA_ENABLE_PAID_VOICE_GENERATION=true after owner approval to enable).",
        code: "PAID_GENERATION_DISABLED",
        paidVideoGenerationEnabled: paidVideoEnabled,
        paidVoiceGenerationEnabled: paidVoiceEnabled,
      },
      { status: 409, headers: SECURITY_HEADERS }
    );
  }

  // Owner spending is unlimited (no per-job or monthly cap rejections);
  // server-side owner auth, Stage 5 approval, paid gates, idempotency, retry protection,
  // and actual cost tracking remain strictly enforced.

  try {
    const orchestrator = createServerProductionOrchestrator();
    // Paid dispatch modes ALWAYS require persistent Stage 5 Production Approval on server;
    // $0.00 `plan_only` is allowed before paid sign-off so the owner can inspect the clip plan & itemized costs first.
    if (mode !== "plan_only") {
      await orchestrator.assertServerApprovalGate(auth.ownerId, projectId);
    }

    const snapshot = await loadProductionRoomSnapshot(auth.ownerId, projectId);
    if (!snapshot.project || snapshot.project.id !== projectId) {
      return NextResponse.json(
        { error: "Project not found for verified studio owner.", code: "VALIDATION_ERROR" },
        { status: 404, headers: SECURITY_HEADERS }
      );
    }

    if (snapshot.scenes.length === 0) {
      return NextResponse.json(
        {
          error: "Project has no Creative Flow scenes yet. Complete Stages 1–4 first.",
          code: "VALIDATION_ERROR",
        },
        { status: 400, headers: SECURITY_HEADERS }
      );
    }

    if (mode === "plan_only") {
      // Completed runs are immutable: when initiating a new plan without an explicit runKey
      // and the active run is already completed, automatically allocate a fresh versioned key
      // so further production work gets a brand-new production run ID.
      const resolvePlanRunKey = (): string => {
        if (runKey) return runKey;
        const prefix = `plan-${projectId.slice(0, 8)}`;
        const active = snapshot.activeRun;
        if (!active || active.status !== "completed") {
          return `${prefix}-v1`;
        }
        const match = active.idempotencyKey.match(/-v(\d+)(?:-[a-z0-9]+)?$/i);
        const nextVersion = match ? Number(match[1]) + 1 : 2;
        const suffix = Date.now().toString(36).slice(-4);
        return `${prefix}-v${nextVersion}-${suffix}`;
      };

      const currentSelection = await loadOwnerProviderSelection(auth.ownerId);
      const runProviderSnapshot = toImmutableProjectProviderSnapshot(currentSelection);

      const planned = await orchestrator.createPlannedRun(auth.ownerId, {
        projectId,
        episodeId: snapshot.project.episodeId ?? null,
        runKey: resolvePlanRunKey(),
        title: snapshot.project.title,
        storySummary: snapshot.project.storySummary,
        targetDurationSeconds: snapshot.project.targetDurationSeconds,
        exportResolution: snapshot.project.targetResolution,
        generationResolution: snapshot.project.generationResolution,
        aspectRatio: snapshot.project.aspectRatio,
        dialogueLanguage: snapshot.project.dialogueLanguage,
        audioMode,
        scenes: snapshot.scenes,
        informationalSelection: snapshot.project.informationalSelection ?? null,
        providerSnapshot: runProviderSnapshot,
        isMockRun: false,
      });

      return NextResponse.json(
        {
          ...planned,
          mode: "plan_only",
          paidVideoGenerationEnabled: paidVideoEnabled,
          paidVoiceGenerationEnabled: paidVoiceEnabled,
          billedCostUsd: 0,
          billedCostIdr: 0,
        },
        { status: 200, headers: SECURITY_HEADERS }
      );
    }

    if (!productionRunId) {
      return NextResponse.json(
        { error: "productionRunId is required for clip dispatch.", code: "VALIDATION_ERROR" },
        { status: 400, headers: SECURITY_HEADERS }
      );
    }

    const result = await orchestrator.dispatchClips(auth.ownerId, productionRunId, {
      characterRegistry: snapshot.characters,
      onlyFailed: mode === "retry_failed",
      visualProfile: snapshot.project.visualProfileConfig ?? null,
      motionMode: snapshot.project.motionMode ?? null,
      // Attach owner-approved Neoz/Vara/Yuji reference images (KiosAPI.com `images` + Kiosapi.id fallback I2V).
      resolveReferenceSignedUrls: buildClipReferenceResolver(snapshot.characters, {
        ownerId: auth.ownerId,
        storage: new SupabaseProductionStorage(),
      }),
    });

    return NextResponse.json(result, { status: 200, headers: SECURITY_HEADERS });
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "VALIDATION_ERROR"
          ? 400
          : err.code === "UNSUPPORTED_CAPABILITY"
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
      { error: "Failed to start production plan.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
