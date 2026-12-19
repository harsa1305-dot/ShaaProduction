import { NextResponse, type NextRequest } from "next/server";
import { getRun, start } from "workflow/api";
import { z } from "zod";
import { PRIMARY_TTS_MODEL_ID, ProviderError } from "@/lib/providers";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import {
  createDurableJobId,
  SupabaseDurableJobStore,
  toPublicVoiceBatchJob,
  type DurableExecutionEngine,
  type PersistedVoiceBatchJob,
  type VoiceBatchLineSpec,
} from "@/lib/studio/durable-job-store";
import { executeVoiceBatchSingleLineStep } from "@/lib/studio/durable-step-executors";
import { sanitizeStudioErrorText } from "@/lib/studio/error-classification";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import {
  assertNoClientUserIdOverride,
  isPaidVoiceGenerationEnabled,
} from "@/lib/voice";
import { assertValidConfiguredVoiceSelection } from "@/lib/voice/provider-registry";
import { voiceBatchSynthesisWorkflow } from "@/workflows/voice-batch-workflow";

export const maxDuration = 300;

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const lineSpecSchema = z
  .object({
    projectId: z.string().uuid(),
    episodeId: z.string().uuid().nullable().optional(),
    sceneId: z.string().uuid(),
    sceneNumber: z.number().int().min(1),
    productionRunId: z.string().uuid().nullable().optional(),
    dialogueLineId: z.string().trim().min(1).max(120),
    characterSlug: z.string().trim().min(1).max(60),
    npcAssignmentId: z.string().uuid().nullable().optional(),
    text: z.string().trim().min(1).max(8000),
    language: z.enum(["id", "en"]).default("id"),
    provider: z.enum(["kiosapi_id", "kiosapi"]).default("kiosapi_id"),
    modelId: z.string().trim().min(1).max(120).default(PRIMARY_TTS_MODEL_ID),
    voiceId: z.string().trim().min(1).optional(),
    startOffsetSeconds: z.number().min(0).max(7200).default(0),
    offsetMs: z.number().int().min(-5000).max(30_000).optional(),
    expressive: z
      .object({
        emotion: z.string().trim().min(1).max(60).optional(),
        speed: z.number().min(0.25).max(4.0).optional(),
        pauseBeforeMs: z.number().int().min(0).max(5000).optional(),
        pauseAfterMs: z.number().int().min(0).max(5000).optional(),
        interruptionMode: z
          .enum(["none", "tight_turn", "overlap_interrupt"])
          .optional(),
      })
      .strict()
      .optional(),
    maxCapIdr: z.number().nonnegative().optional(),
    discountPct: z.number().min(0).max(100).optional(),
    regenerate: z.boolean().optional(),
  })
  .strict();

const voiceBatchPostSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("start"),
      projectId: z.string().uuid(),
      scope: z.enum(["scene", "episode"]).default("scene"),
      targetSceneId: z.string().uuid().nullable().optional(),
      provider: z.enum(["kiosapi_id", "kiosapi"]).default("kiosapi_id"),
      modelId: z.string().trim().min(1).max(120).default(PRIMARY_TTS_MODEL_ID),
      lines: z.array(lineSpecSchema).min(1).max(200),
    })
    .strict(),
  z
    .object({
      action: z.literal("resume"),
      projectId: z.string().uuid(),
      jobId: z.string().trim().min(4).max(80).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("step"),
      projectId: z.string().uuid(),
      jobId: z.string().trim().min(4).max(80),
    })
    .strict(),
]);

export async function GET(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const projectId = request.nextUrl.searchParams.get("projectId")?.trim() ?? "";
  const requestedJobId = request.nextUrl.searchParams.get("jobId")?.trim() ?? "";
  if (!projectId) {
    return NextResponse.json(
      { error: "projectId query parameter is required.", code: "VALIDATION_ERROR" },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    const jobStore = new SupabaseDurableJobStore();
    let job = await jobStore.readJob<PersistedVoiceBatchJob>(
      auth.ownerId,
      projectId,
      "voiceBatchJob"
    );
    if (!job || (requestedJobId && job.jobId !== requestedJobId)) {
      return NextResponse.json(
        { ok: true, found: false, job: null },
        { status: 200, headers: SECURITY_HEADERS }
      );
    }

    if (
      job.status === "running" &&
      job.executionEngine === "vercel_workflow" &&
      job.workflowRunId
    ) {
      try {
        const wfRun = getRun(job.workflowRunId);
        if (await wfRun.exists) {
          const wfStatus = await wfRun.status;
          if (wfStatus === "failed" || wfStatus === "cancelled") {
            const latest = await jobStore.readJob<PersistedVoiceBatchJob>(
              auth.ownerId,
              projectId,
              "voiceBatchJob"
            );
            if (
              latest &&
              latest.jobId === job.jobId &&
              latest.status === "running" &&
              latest.workflowRunId === job.workflowRunId
            ) {
              const reconciled: PersistedVoiceBatchJob = {
                ...latest,
                status: "failed",
                error: latest.error ?? {
                  message:
                    "Workflow batch sintesis suara terhenti. Baris yang sudah selesai tersimpan permanen di audio_assets dan tidak akan ditagih ulang saat dilanjutkan.",
                  code: "UPSTREAM_UNAVAILABLE",
                  errorCategory: "upstream_unavailable",
                  provider: latest.provider,
                  modelId: latest.modelId,
                  httpStatus: 502,
                  failedStage: `line_${latest.nextLineIndex + 1}`,
                  resumable: true,
                },
                updatedAt: new Date().toISOString(),
              };
              await jobStore.writeJob(auth.ownerId, projectId, "voiceBatchJob", reconciled);
              job = reconciled;
            } else if (latest) {
              job = latest;
            }
          }
        }
      } catch (reconcileErr) {
        console.warn(
          "[SHAA Durable] Unable to inspect voice batch workflow status:",
          reconcileErr instanceof Error ? reconcileErr.message : String(reconcileErr)
        );
      }
    }

    return NextResponse.json(
      { ok: true, found: true, job: toPublicVoiceBatchJob(job) },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    console.error("[SHAA Durable] GET /api/production/voice/jobs failed:", err);
    return NextResponse.json(
      {
        error: sanitizeStudioErrorText(
          err instanceof Error ? err.message : "Failed to load voice batch job."
        ),
        code: "UNKNOWN_ERROR",
      },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  if (!isPaidVoiceGenerationEnabled()) {
    return NextResponse.json(
      {
        error:
          "Paid production voice synthesis is disabled at the server execution boundary (PAID_VOICE_GENERATION_ENABLED=false).",
        code: "UNSUPPORTED_CAPABILITY",
      },
      { status: 403, headers: SECURITY_HEADERS }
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

  const parsed = voiceBatchPostSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues.map((i) => i.message).join("; "),
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const body = parsed.data;
  if (body.action === "start" || body.action === "resume") {
    const rate = checkApiRouteRateLimit(
      `voice-batch:${auth.ownerId}`,
      STUDIO_RATE_LIMITS.voiceAudition
    );
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: `Terlalu banyak permintaan batch suara. Coba lagi dalam ${rate.retryAfterSec} detik.`,
          code: "RATE_LIMITED",
        },
        {
          status: 429,
          headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) },
        }
      );
    }
  }

  const jobStore = new SupabaseDurableJobStore();

  try {
    if (body.action === "start") {
      // Authoritative fail-closed voice provider & model check (ZERO silent fallback)
      assertValidConfiguredVoiceSelection({
        provider: body.provider,
        modelId: body.modelId,
        language: body.lines[0]?.language ?? "id",
        responseFormat: "mp3",
        requireExecutable: true,
        requireConfiguredCredentials: true,
      });

      const normalizedSpecs: VoiceBatchLineSpec[] = body.lines.map((l) => ({
        ...l,
        projectId: body.projectId,
        provider: body.provider,
        modelId: body.modelId,
      }));

      const jobId = createDurableJobId("voice");
      const nowIso = new Date().toISOString();
      let job: PersistedVoiceBatchJob = {
        version: 1,
        jobId,
        projectId: body.projectId,
        ownerId: auth.ownerId,
        scope: body.scope,
        targetSceneId: body.targetSceneId ?? null,
        executionEngine: "step_checkpoint",
        workflowRunId: null,
        status: "running",
        provider: body.provider,
        modelId: body.modelId,
        totalLines: normalizedSpecs.length,
        nextLineIndex: 0,
        completedCount: 0,
        reusedCount: 0,
        failedCount: 0,
        totalBilledCostIdr: 0,
        progressPercent: 0,
        startedAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
        lineSpecs: normalizedSpecs,
        outcomes: normalizedSpecs.map((s) => ({
          sceneId: s.sceneId,
          sceneNumber: s.sceneNumber,
          dialogueLineId: s.dialogueLineId,
          characterSlug: s.characterSlug,
          status: "pending",
          audioAssetId: null,
          reusedExisting: false,
          billedCostIdr: 0,
          durationSeconds: null,
          errorMessage: null,
          errorCode: null,
        })),
        error: null,
      };

      await jobStore.writeJob(auth.ownerId, body.projectId, "voiceBatchJob", job);

      let executionEngine: DurableExecutionEngine = "step_checkpoint";
      let workflowRunId: string | null = null;
      try {
        const wfRun = await start(voiceBatchSynthesisWorkflow, [
          {
            ownerId: auth.ownerId,
            projectId: body.projectId,
            jobId,
            totalLines: normalizedSpecs.length,
          },
        ]);
        workflowRunId = wfRun.runId;
        executionEngine = "vercel_workflow";
      } catch (wfErr) {
        console.warn(
          "[SHAA Durable] voiceBatchSynthesisWorkflow start() unavailable; using step_checkpoint fallback:",
          wfErr instanceof Error ? wfErr.message : String(wfErr)
        );
      }

      const latestAfterStart =
        (await jobStore.readJob<PersistedVoiceBatchJob>(
          auth.ownerId,
          body.projectId,
          "voiceBatchJob"
        )) ?? job;
      job = {
        ...(latestAfterStart.jobId === job.jobId ? latestAfterStart : job),
        executionEngine,
        workflowRunId,
        updatedAt: new Date().toISOString(),
      };
      await jobStore.writeJob(auth.ownerId, body.projectId, "voiceBatchJob", job);

      return NextResponse.json(
        { ok: true, started: true, job: toPublicVoiceBatchJob(job) },
        { status: 202, headers: SECURITY_HEADERS }
      );
    }

    if (body.action === "resume") {
      const existing = await jobStore.readJob<PersistedVoiceBatchJob>(
        auth.ownerId,
        body.projectId,
        "voiceBatchJob"
      );
      if (!existing || (body.jobId && existing.jobId !== body.jobId)) {
        return NextResponse.json(
          { error: "No resumable voice batch job found.", code: "NOT_FOUND" },
          { status: 404, headers: SECURITY_HEADERS }
        );
      }
      if (existing.status === "completed") {
        return NextResponse.json(
          { ok: true, resumed: false, job: toPublicVoiceBatchJob(existing) },
          { status: 200, headers: SECURITY_HEADERS }
        );
      }

      let resumed: PersistedVoiceBatchJob = {
        ...existing,
        status: "running",
        workflowRunId: null,
        error: null,
        updatedAt: new Date().toISOString(),
      };
      await jobStore.writeJob(auth.ownerId, body.projectId, "voiceBatchJob", resumed);

      let executionEngine: DurableExecutionEngine = "step_checkpoint";
      let workflowRunId: string | null = null;
      try {
        const wfRun = await start(voiceBatchSynthesisWorkflow, [
          {
            ownerId: auth.ownerId,
            projectId: body.projectId,
            jobId: existing.jobId,
            totalLines: existing.totalLines,
          },
        ]);
        workflowRunId = wfRun.runId;
        executionEngine = "vercel_workflow";
      } catch (wfErr) {
        console.warn(
          "[SHAA Durable] voice batch resume start() unavailable; resuming via step_checkpoint:",
          wfErr instanceof Error ? wfErr.message : String(wfErr)
        );
      }

      const latestAfterResume =
        (await jobStore.readJob<PersistedVoiceBatchJob>(
          auth.ownerId,
          body.projectId,
          "voiceBatchJob"
        )) ?? resumed;
      resumed = {
        ...(latestAfterResume.jobId === resumed.jobId ? latestAfterResume : resumed),
        executionEngine,
        workflowRunId,
        updatedAt: new Date().toISOString(),
      };
      await jobStore.writeJob(auth.ownerId, body.projectId, "voiceBatchJob", resumed);

      return NextResponse.json(
        { ok: true, resumed: true, job: toPublicVoiceBatchJob(resumed) },
        { status: 202, headers: SECURITY_HEADERS }
      );
    }

    // action === "step"
    const res = await executeVoiceBatchSingleLineStep({
      ownerId: auth.ownerId,
      projectId: body.projectId,
      jobId: body.jobId,
    });
    return NextResponse.json(
      { ok: true, done: res.done, job: toPublicVoiceBatchJob(res.job) },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    console.error("[SHAA Durable] POST /api/production/voice/jobs failed:", err);
    if (err instanceof ProviderError) {
      const status =
        err.httpStatus ??
        (err.code === "UNSUPPORTED_CAPABILITY"
          ? 403
          : err.code === "CONFIG_ERROR"
            ? 503
            : err.code === "VALIDATION_ERROR"
              ? 400
              : 502);
      return NextResponse.json(
        { error: sanitizeStudioErrorText(err.message), code: err.code },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      {
        error: sanitizeStudioErrorText(
          err instanceof Error ? err.message : "Failed to run voice batch job."
        ),
        code: "UNKNOWN_ERROR",
      },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
