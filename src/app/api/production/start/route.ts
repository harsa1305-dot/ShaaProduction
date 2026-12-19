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
import {
  buildClientSafeDefaultSelection,
  parsePersistedProviderSnapshot,
  toImmutableProjectProviderSnapshot,
} from "@/lib/providers/owner-selection-types";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { getDefaultVideoModelDescriptor } from "@/lib/video/manual-selection";
import { assertValidConfiguredVideoSelection } from "@/lib/video/provider-registry";
import type { VideoProviderId } from "@/lib/video/types";
import { assertNoClientUserIdOverride } from "@/lib/voice";
import {
  getDefaultVoiceModelDescriptor,
  type VoiceProviderId,
} from "@/lib/voice/manual-selection";
import { assertValidConfiguredVoiceSelection } from "@/lib/voice/provider-registry";

export const maxDuration = 300;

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
      .optional(),
    runKey: z.string().trim().min(4).max(80).optional(),
    /** Explicit owner-selected AI video provider & model (re-validated strictly on server). */
    videoProvider: z.enum(["kiosapi", "kiosapi_id"]).optional(),
    videoModel: z.string().trim().min(1).max(120).optional(),
    /** Independent owner-selected AI voice provider & model (re-validated strictly on server). */
    voiceProvider: z.enum(["kiosapi_id", "kiosapi"]).optional(),
    voiceModel: z.string().trim().min(1).max(120).optional(),
    /** Explicit owner confirmation required to dispatch a brand-new paid run on an already-completed project. */
    confirmDuplicatePaidRun: z.boolean().optional(),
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

  const {
    projectId,
    productionRunId,
    mode,
    audioMode: requestedAudioMode,
    runKey,
    videoProvider,
    videoModel,
    voiceProvider,
    voiceModel,
    confirmDuplicatePaidRun,
  } = parsed.data;

  const paidVideoEnabled = isPaidVideoGenerationEnabled();
  const paidVoiceEnabled = isPaidVoiceGenerationEnabled();
  // Default cleanly to Voice Bible Grok TTS (`voice_bible_tts_mix`) whenever paid voice is enabled,
  // preserving explicit owner selection and falling back to native audio when paid voice gate is OFF.
  const audioMode =
    requestedAudioMode ??
    (paidVoiceEnabled ? "voice_bible_tts_mix" : "minimax_h3_native");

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

      const hasExplicitVideoSelection = Boolean(videoProvider || videoModel);
      const hasExplicitVoiceSelection = Boolean(voiceProvider || voiceModel);
      const currentSelection = await loadOwnerProviderSelection(auth.ownerId).catch(() =>
        buildClientSafeDefaultSelection(
          auth.ownerId,
          snapshot.activeVideoProvider ?? "kiosapi",
          "kiosapi_id"
        )
      );
      const chosenProvider: VideoProviderId =
        videoProvider ??
        snapshot.project.videoProvider ??
        currentSelection.videoProvider;
      const chosenModel: string =
        videoModel?.trim() ||
        (videoProvider
          ? getDefaultVideoModelDescriptor(videoProvider).modelId
          : snapshot.project.videoProvider === chosenProvider && snapshot.project.videoModel
            ? snapshot.project.videoModel
            : currentSelection.videoProvider === chosenProvider
              ? currentSelection.videoModel
              : getDefaultVideoModelDescriptor(chosenProvider).modelId);

      // Authoritative server-side validation: verifies model compatibility, resolution,
      // aspect ratio, and (when explicitly selected) configured server credentials.
      const validated = assertValidConfiguredVideoSelection({
        provider: chosenProvider,
        modelId: chosenModel,
        generationResolution: snapshot.project.generationResolution,
        aspectRatio: snapshot.project.aspectRatio,
        requireConfiguredCredentials: hasExplicitVideoSelection,
      });

      // Independent server-side validation for Voice Provider & Model (never alters Video selection!)
      const chosenVoiceProvider: VoiceProviderId =
        voiceProvider ??
        snapshot.project.voiceProvider ??
        currentSelection.ttsProvider ??
        "kiosapi_id";
      const chosenVoiceModel: string =
        voiceModel?.trim() ||
        (voiceProvider
          ? getDefaultVoiceModelDescriptor(voiceProvider).modelId
          : snapshot.project.voiceProvider === chosenVoiceProvider && snapshot.project.voiceModel
            ? snapshot.project.voiceModel
            : currentSelection.ttsProvider === chosenVoiceProvider && currentSelection.ttsModel
              ? currentSelection.ttsModel
              : getDefaultVoiceModelDescriptor(chosenVoiceProvider).modelId);

      let finalVoiceProvider: VoiceProviderId = chosenVoiceProvider;
      let finalVoiceModel: string = chosenVoiceModel;
      if (hasExplicitVoiceSelection) {
        const validatedVoice = assertValidConfiguredVoiceSelection({
          provider: chosenVoiceProvider,
          modelId: chosenVoiceModel,
          language: snapshot.project.dialogueLanguage,
          requireExecutable: true,
          requireConfiguredCredentials: true,
        });
        finalVoiceProvider = validatedVoice.provider;
        finalVoiceModel = validatedVoice.modelId;
      }

      const runProviderSnapshot = toImmutableProjectProviderSnapshot({
        ...currentSelection,
        videoProvider: validated.provider,
        videoModel: validated.modelId,
        ttsProvider: finalVoiceProvider,
        ttsModel: finalVoiceModel,
      });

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

      // If an existing non-completed run had 0 dispatched clips and owner explicitly switched
      // provider/model on Stage 5, update its locked diagnostics snapshot before any clip starts.
      let finalPlannedRun = planned.run;
      const existingSnap = parsePersistedProviderSnapshot(
        finalPlannedRun.diagnostics?.providerSnapshot
      );
      const hasBoundClips = (planned.clips ?? []).some(
        (c) =>
          Boolean(c.boundProvider || c.videoProviderJobId) &&
          (c.status === "completed" ||
            c.status === "processing" ||
            c.status === "needs_reconciliation")
      );
      if (
        (hasExplicitVideoSelection || hasExplicitVoiceSelection) &&
        finalPlannedRun.status !== "completed" &&
        !hasBoundClips &&
        (!existingSnap ||
          existingSnap.videoProvider !== runProviderSnapshot.videoProvider ||
          existingSnap.videoModel !== runProviderSnapshot.videoModel ||
          existingSnap.ttsProvider !== runProviderSnapshot.ttsProvider ||
          existingSnap.ttsModel !== runProviderSnapshot.ttsModel)
      ) {
        const admin = createSupabaseAdminClient();
        if (admin) {
          const nextDiagnostics = {
            ...(finalPlannedRun.diagnostics ?? {}),
            providerSnapshot: runProviderSnapshot,
          };
          const { error: updErr } = await admin
            .from("production_runs")
            .update({ diagnostics: nextDiagnostics })
            .eq("user_id", auth.ownerId)
            .eq("id", finalPlannedRun.id)
            .neq("status", "completed");
          if (!updErr) {
            finalPlannedRun = {
              ...finalPlannedRun,
              diagnostics: nextDiagnostics,
            };
          }
        }
      }

      // Persist owner's explicit project-level video/voice provider snapshot (best-effort)
      if (hasExplicitVideoSelection || hasExplicitVoiceSelection) {
        const admin = createSupabaseAdminClient();
        if (admin) {
          const { data: projRow } = await admin
            .from("projects")
            .select("packaging")
            .eq("user_id", auth.ownerId)
            .eq("id", projectId)
            .maybeSingle();
          const currentPkg =
            projRow?.packaging &&
            typeof projRow.packaging === "object" &&
            !Array.isArray(projRow.packaging)
              ? (projRow.packaging as Record<string, unknown>)
              : {};
          await admin
            .from("projects")
            .update({
              packaging: {
                ...currentPkg,
                providerConfigSnapshot: runProviderSnapshot,
              },
            })
            .eq("user_id", auth.ownerId)
            .eq("id", projectId);
        }
      }

      return NextResponse.json(
        {
          ...planned,
          run: finalPlannedRun,
          selectedVideoProvider: validated.provider,
          selectedVideoModel: validated.modelId,
          selectedVoiceProvider: finalVoiceProvider,
          selectedVoiceModel: finalVoiceModel,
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

    // Re-validate provider & model on the server AND enforce single-provider consistency across a run
    const hasExplicitDispatchSelection = Boolean(videoProvider || videoModel);
    const matchedSnapshotRun =
      snapshot.activeRun?.id === productionRunId ? snapshot.activeRun : null;
    const admin = createSupabaseAdminClient();
    let existingRunStatus: string | null = matchedSnapshotRun?.status ?? null;
    let existingRunDiagnostics: Record<string, unknown> =
      matchedSnapshotRun?.diagnostics ?? {};
    let existingClips = matchedSnapshotRun ? (snapshot.clips ?? []) : [];

    if (!matchedSnapshotRun && admin) {
      const [runRes, clipsRes] = await Promise.all([
        admin
          .from("production_runs")
          .select("id, status, diagnostics")
          .eq("user_id", auth.ownerId)
          .eq("id", productionRunId)
          .maybeSingle(),
        admin
          .from("production_clip_plans")
          .select("bound_provider, status")
          .eq("user_id", auth.ownerId)
          .eq("production_run_id", productionRunId),
      ]);
      if (runRes.data) {
        const r = runRes.data as Record<string, unknown>;
        existingRunStatus = typeof r.status === "string" ? r.status : null;
        existingRunDiagnostics =
          r.diagnostics && typeof r.diagnostics === "object" && !Array.isArray(r.diagnostics)
            ? (r.diagnostics as Record<string, unknown>)
            : {};
      }
      if (Array.isArray(clipsRes.data)) {
        existingClips = (clipsRes.data as Array<Record<string, unknown>>).map((c) => ({
          boundProvider:
            c.bound_provider === "kiosapi" || c.bound_provider === "kiosapi_id"
              ? c.bound_provider
              : null,
          status: String(c.status ?? "queued"),
        })) as typeof existingClips;
      }
    }

    // Hard server-side anti-double-billing guard:
    // If this project ALREADY has a completed production run, refuse starting a brand-new
    // paid dispatch (`boundProviders.size === 0`) unless the owner explicitly passed `confirmDuplicatePaidRun: true`.
    const existingHasBoundClips = existingClips.some(
      (c) =>
        Boolean(c.boundProvider) &&
        (c.status === "completed" ||
          c.status === "processing" ||
          c.status === "needs_reconciliation")
    );
    if (
      mode === "dispatch_live" &&
      confirmDuplicatePaidRun !== true &&
      !existingHasBoundClips
    ) {
      let hasPriorCompletedRunForProject =
        snapshot.activeRun?.status === "completed";
      if (!hasPriorCompletedRunForProject && admin) {
        const { data: priorCompleted } = await admin
          .from("production_runs")
          .select("id")
          .eq("user_id", auth.ownerId)
          .eq("project_id", projectId)
          .eq("status", "completed")
          .limit(1);
        hasPriorCompletedRunForProject =
          Array.isArray(priorCompleted) && priorCompleted.length > 0;
      }
      if (hasPriorCompletedRunForProject) {
        return NextResponse.json(
          {
            error:
              "Proyek ini sudah memiliki Production Run yang selesai (completed). Untuk mencegah pembuatan & tagihan ganda tanpa sengaja, centang konfirmasi pembuatan versi baru berbayar sebelum mengirim ulang ke provider video.",
            code: "PROJECT_ALREADY_COMPLETED",
            billedCostUsd: 0,
            billedCostIdr: 0,
          },
          { status: 409, headers: SECURITY_HEADERS }
        );
      }
    }

    const lockedRunSnap = parsePersistedProviderSnapshot(
      existingRunDiagnostics.providerSnapshot
    );
    const currentSelection = await loadOwnerProviderSelection(auth.ownerId).catch(() =>
      buildClientSafeDefaultSelection(
        auth.ownerId,
        snapshot.activeVideoProvider ?? "kiosapi",
        "kiosapi_id"
      )
    );

    const boundProviders = new Set<VideoProviderId>(
      existingClips
        .filter(
          (c) =>
            c.boundProvider &&
            (c.status === "completed" ||
              c.status === "processing" ||
              c.status === "needs_reconciliation")
        )
        .map((c) => c.boundProvider!)
    );

    const effectiveProvider: VideoProviderId =
      videoProvider ??
      lockedRunSnap?.videoProvider ??
      snapshot.project.videoProvider ??
      currentSelection.videoProvider;
    const effectiveModel: string =
      videoModel?.trim() ||
      (videoProvider
        ? getDefaultVideoModelDescriptor(videoProvider).modelId
        : lockedRunSnap && lockedRunSnap.videoProvider === effectiveProvider
          ? lockedRunSnap.videoModel
          : snapshot.project.videoProvider === effectiveProvider &&
              snapshot.project.videoModel
            ? snapshot.project.videoModel
            : currentSelection.videoProvider === effectiveProvider
              ? currentSelection.videoModel
              : getDefaultVideoModelDescriptor(effectiveProvider).modelId);

    const validatedDispatch = assertValidConfiguredVideoSelection({
      provider: effectiveProvider,
      modelId: effectiveModel,
      generationResolution: snapshot.project.generationResolution,
      aspectRatio: snapshot.project.aspectRatio,
      requireConfiguredCredentials: hasExplicitDispatchSelection,
    });

    if (boundProviders.size > 0 && !boundProviders.has(validatedDispatch.provider)) {
      return NextResponse.json(
        {
          error:
            "Tidak dapat mengganti provider di tengah production run yang sudah memproses klip. Buat Production Run baru untuk mengganti provider video agar seluruh scene tetap konsisten.",
          code: "VALIDATION_ERROR",
        },
        { status: 409, headers: SECURITY_HEADERS }
      );
    }

    const effectiveVoiceProvider: VoiceProviderId =
      voiceProvider ??
      lockedRunSnap?.ttsProvider ??
      snapshot.project.voiceProvider ??
      currentSelection.ttsProvider ??
      "kiosapi_id";
    const effectiveVoiceModel: string =
      voiceModel?.trim() ||
      (voiceProvider
        ? getDefaultVoiceModelDescriptor(voiceProvider).modelId
        : lockedRunSnap && lockedRunSnap.ttsProvider === effectiveVoiceProvider
          ? lockedRunSnap.ttsModel
          : snapshot.project.voiceProvider === effectiveVoiceProvider &&
              snapshot.project.voiceModel
            ? snapshot.project.voiceModel
            : currentSelection.ttsProvider === effectiveVoiceProvider &&
                currentSelection.ttsModel
              ? currentSelection.ttsModel
              : getDefaultVoiceModelDescriptor(effectiveVoiceProvider).modelId);

    const hasExplicitDispatchVoice = Boolean(voiceProvider || voiceModel);
    if (hasExplicitDispatchVoice) {
      assertValidConfiguredVoiceSelection({
        provider: effectiveVoiceProvider,
        modelId: effectiveVoiceModel,
        language: snapshot.project.dialogueLanguage,
        requireExecutable: true,
        requireConfiguredCredentials: true,
      });
    }

    if (
      (hasExplicitDispatchSelection || hasExplicitDispatchVoice) &&
      admin &&
      existingRunStatus !== "completed" &&
      boundProviders.size === 0 &&
      (!lockedRunSnap ||
        lockedRunSnap.videoProvider !== validatedDispatch.provider ||
        lockedRunSnap.videoModel !== validatedDispatch.modelId ||
        lockedRunSnap.ttsProvider !== effectiveVoiceProvider ||
        lockedRunSnap.ttsModel !== effectiveVoiceModel)
    ) {
      const updatedSnapshot = toImmutableProjectProviderSnapshot({
        ...currentSelection,
        videoProvider: validatedDispatch.provider,
        videoModel: validatedDispatch.modelId,
        ttsProvider: effectiveVoiceProvider,
        ttsModel: effectiveVoiceModel,
      });
      await admin
        .from("production_runs")
        .update({
          diagnostics: {
            ...existingRunDiagnostics,
            providerSnapshot: updatedSnapshot,
          },
        })
        .eq("user_id", auth.ownerId)
        .eq("id", productionRunId)
        .neq("status", "completed");

      // Also keep project-level `packaging.providerConfigSnapshot` synchronized so future loads
      // and Stage 5 never revert to an outdated provider (e.g. stale `kiosapi_id`).
      const { data: projRow } = await admin
        .from("projects")
        .select("packaging")
        .eq("user_id", auth.ownerId)
        .eq("id", projectId)
        .maybeSingle();
      if (projRow) {
        const currentPkg =
          projRow.packaging &&
          typeof projRow.packaging === "object" &&
          !Array.isArray(projRow.packaging)
            ? (projRow.packaging as Record<string, unknown>)
            : {};
        await admin
          .from("projects")
          .update({
            packaging: {
              ...currentPkg,
              providerConfigSnapshot: updatedSnapshot,
            },
          })
          .eq("user_id", auth.ownerId)
          .eq("id", projectId);
      }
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

    return NextResponse.json(
      {
        ...result,
        selectedVideoProvider: validatedDispatch.provider,
        selectedVideoModel: validatedDispatch.modelId,
        selectedVoiceProvider: effectiveVoiceProvider,
        selectedVoiceModel: effectiveVoiceModel,
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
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
