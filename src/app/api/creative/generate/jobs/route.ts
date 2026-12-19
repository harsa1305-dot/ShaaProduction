import { NextResponse, type NextRequest } from "next/server";
import { getRun, start } from "workflow/api";
import { z } from "zod";
import { createInitialAiBrainCheckpoint } from "@/lib/brain";
import { SupabaseCreativeStore } from "@/lib/creative";
import { ProviderError } from "@/lib/providers";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import {
  computeAiBrainProgress,
  createDurableJobId,
  SupabaseDurableJobStore,
  toPublicAiBrainJob,
  type DurableExecutionEngine,
  type PersistedAiBrainJob,
} from "@/lib/studio/durable-job-store";
import { executeCreativeBrainSingleStep } from "@/lib/studio/durable-step-executors";
import {
  classifyStudioError,
  sanitizeStudioErrorText,
} from "@/lib/studio/error-classification";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";
import { creativeStoryBrainWorkflow } from "@/workflows/creative-brain-workflow";

export const maxDuration = 300;

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const startActionSchema = z
  .object({
    action: z.literal("start"),
    projectId: z.string().uuid(),
    confirmDeepSeekCall: z.literal(true),
    enableAutonomousResearch: z.boolean().optional(),
    revisionFeedback: z.string().trim().max(1500).optional().default(""),
  })
  .strict();

const resumeActionSchema = z
  .object({
    action: z.literal("resume"),
    projectId: z.string().uuid(),
    jobId: z.string().trim().min(4).max(80).optional(),
  })
  .strict();

const stepActionSchema = z
  .object({
    action: z.literal("step"),
    projectId: z.string().uuid(),
    jobId: z.string().trim().min(4).max(80),
  })
  .strict();

const creativeJobPostSchema = z.discriminatedUnion("action", [
  startActionSchema,
  resumeActionSchema,
  stepActionSchema,
]);

/**
 * GET /api/creative/generate/jobs?projectId=<uuid>(&jobId=<id>)
 * Returns the latest durable SHAA AI Brain job status, progress, completed stages,
 * accumulated cost, final result, or resumable failure info for a project.
 */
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
    let job = await jobStore.readJob<PersistedAiBrainJob>(
      auth.ownerId,
      projectId,
      "aiBrainJob"
    );
    if (!job || (requestedJobId && job.jobId !== requestedJobId)) {
      return NextResponse.json(
        { ok: true, found: false, job: null },
        { status: 200, headers: SECURITY_HEADERS }
      );
    }

    // Reconcile running Vercel Workflow runs so an unexpected platform crash never polls forever
    if (
      job.status === "running" &&
      job.executionEngine === "vercel_workflow" &&
      job.workflowRunId
    ) {
      try {
        const wfRun = getRun(job.workflowRunId);
        const exists = await wfRun.exists;
        if (exists) {
          const wfStatus = await wfRun.status;
          if (wfStatus === "failed" || wfStatus === "cancelled") {
            // Re-read once to avoid racing a just-finished step write or newly resumed workflowRunId
            const latest = await jobStore.readJob<PersistedAiBrainJob>(
              auth.ownerId,
              projectId,
              "aiBrainJob"
            );
            if (
              latest &&
              latest.jobId === job.jobId &&
              latest.status === "running" &&
              latest.workflowRunId === job.workflowRunId
            ) {
              let realFailureMessage = "";
              if (wfStatus === "failed") {
                try {
                  await wfRun.returnValue;
                } catch (wfErr) {
                  if (wfErr instanceof Error && wfErr.message.trim()) {
                    realFailureMessage = sanitizeStudioErrorText(wfErr.message.trim());
                  }
                }
              }
              const fallbackMessage =
                wfStatus === "cancelled"
                  ? "Workflow generasi dibatalkan sebelum selesai. Tahap yang sudah selesai tersimpan di checkpoint."
                  : realFailureMessage ||
                    "Workflow generasi terhenti sebelum selesai. Tahap yang sudah selesai tersimpan di checkpoint — klik Lanjutkan tanpa membayar ulang tahap sebelumnya.";
              const classified = realFailureMessage
                ? classifyStudioError({
                    error: realFailureMessage,
                    httpStatus: 400,
                    code: "VALIDATION_ERROR",
                    provider: "sumopod",
                    context: "deepseek_generation",
                    lang: "id",
                  })
                : null;
              const reconciled: PersistedAiBrainJob = {
                ...latest,
                status: "failed",
                error: latest.error ?? {
                  message: fallbackMessage,
                  code: realFailureMessage ? "VALIDATION_ERROR" : "WORKFLOW_INTERRUPTED",
                  errorCategory: classified?.category ?? "server_internal_error",
                  provider: "sumopod",
                  modelId: "deepseek-v4-flash",
                  httpStatus: realFailureMessage ? 400 : 500,
                  failedStage: latest.currentStage,
                  resumable: true,
                },
                updatedAt: new Date().toISOString(),
              };
              await jobStore.writeJob(auth.ownerId, projectId, "aiBrainJob", reconciled);
              job = reconciled;
            } else if (latest) {
              job = latest;
            }
          }
        }
      } catch (reconcileErr) {
        console.warn(
          "[SHAA Durable] Unable to inspect Workflow run status (continuing with Supabase checkpoint):",
          reconcileErr instanceof Error ? reconcileErr.message : String(reconcileErr)
        );
      }
    }

    return NextResponse.json(
      { ok: true, found: true, job: toPublicAiBrainJob(job) },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    console.error("[SHAA Durable] GET /api/creative/generate/jobs failed:", err);
    return NextResponse.json(
      {
        error: sanitizeStudioErrorText(
          err instanceof Error ? err.message : "Failed to load durable AI Brain job."
        ),
        code: "UNKNOWN_ERROR",
      },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}

/**
 * POST /api/creative/generate/jobs
 * Dual-engine durable orchestration for SHAA AI Brain (DeepSeek V4 Flash):
 *   - `start`: creates Supabase checkpoint & launches Vercel Workflow (`vercel_workflow`),
 *     falling back automatically to `step_checkpoint` if Workflow runtime is unavailable.
 *   - `resume`: resumes a failed job from its last persisted checkpoint ($0.00 re-cost for finished stages!).
 *   - `step`: executes EXACTLY ONE atomic checkpointed stage (Option 2 engine).
 */
export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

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

  const parsed = creativeJobPostSchema.safeParse(json);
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

  // Rate limit only start/resume (step calls belong to an already-authorized job)
  if (body.action === "start" || body.action === "resume") {
    const rate = checkApiRouteRateLimit(
      `creative-generate:${auth.ownerId}`,
      STUDIO_RATE_LIMITS.creativeGenerate
    );
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: `Terlalu banyak permintaan generate cerita. Coba lagi dalam ${rate.retryAfterSec} detik.`,
          code: "RATE_LIMITED",
        },
        {
          status: 429,
          headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) },
        }
      );
    }
  }

  const creativeStore = new SupabaseCreativeStore();
  const jobStore = new SupabaseDurableJobStore();

  try {
    if (body.action === "start") {
      const project = await creativeStore.getProjectById(auth.ownerId, body.projectId);
      if (!project) {
        return NextResponse.json(
          { error: "Project not found for verified studio owner.", code: "NOT_FOUND" },
          { status: 404, headers: SECURITY_HEADERS }
        );
      }

      const shouldRunResearch =
        (project.contentType === "informational" &&
          body.enableAutonomousResearch !== false) ||
        body.enableAutonomousResearch === true;

      const jobId = createDurableJobId("brain");
      const initialStage = shouldRunResearch ? "research" : "plan";
      const progress = computeAiBrainProgress(initialStage, [], shouldRunResearch);
      const nowIso = new Date().toISOString();

      let job: PersistedAiBrainJob = {
        version: 1,
        jobId,
        projectId: project.id,
        ownerId: auth.ownerId,
        executionEngine: "step_checkpoint",
        workflowRunId: null,
        status: "running",
        currentStage: initialStage,
        ...progress,
        completedStages: [],
        enableAutonomousResearch: shouldRunResearch,
        revisionFeedback: body.revisionFeedback,
        confirmDeepSeekCall: true,
        accumulatedCostUsd: 0,
        startedAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
        checkpoint: createInitialAiBrainCheckpoint(),
        autonomousResearchSummary: null,
        autonomousResearchPayload: null,
        result: null,
        error: null,
      };

      // Persist initial checkpoint BEFORE launching workflow so step #1 always finds it
      await jobStore.writeJob(auth.ownerId, project.id, "aiBrainJob", job);

      let executionEngine: DurableExecutionEngine = "step_checkpoint";
      let workflowRunId: string | null = null;
      try {
        const wfRun = await start(creativeStoryBrainWorkflow, [
          { ownerId: auth.ownerId, projectId: project.id, jobId },
        ]);
        workflowRunId = wfRun.runId;
        executionEngine = "vercel_workflow";
      } catch (wfErr) {
        console.warn(
          "[SHAA Durable] creativeStoryBrainWorkflow start() unavailable; using step_checkpoint fallback:",
          wfErr instanceof Error ? wfErr.message : String(wfErr)
        );
      }

      const latestAfterStart =
        (await jobStore.readJob<PersistedAiBrainJob>(auth.ownerId, project.id, "aiBrainJob")) ??
        job;
      job = {
        ...(latestAfterStart.jobId === job.jobId ? latestAfterStart : job),
        executionEngine,
        workflowRunId,
        updatedAt: new Date().toISOString(),
      };
      await jobStore.writeJob(auth.ownerId, project.id, "aiBrainJob", job);

      return NextResponse.json(
        { ok: true, started: true, job: toPublicAiBrainJob(job) },
        { status: 202, headers: SECURITY_HEADERS }
      );
    }

    if (body.action === "resume") {
      const existing = await jobStore.readJob<PersistedAiBrainJob>(
        auth.ownerId,
        body.projectId,
        "aiBrainJob"
      );
      if (!existing || (body.jobId && existing.jobId !== body.jobId)) {
        return NextResponse.json(
          { error: "No resumable AI Brain checkpoint found for this project.", code: "NOT_FOUND" },
          { status: 404, headers: SECURITY_HEADERS }
        );
      }
      if (existing.status === "completed") {
        return NextResponse.json(
          { ok: true, resumed: false, job: toPublicAiBrainJob(existing) },
          { status: 200, headers: SECURITY_HEADERS }
        );
      }

      // Clear stale workflowRunId BEFORE launching a new run so concurrent GET polls
      // NEVER inspect the previously failed workflowRunId and falsely mark this resume as failed!
      let resumedJob: PersistedAiBrainJob = {
        ...existing,
        status: "running",
        workflowRunId: null,
        error: null,
        updatedAt: new Date().toISOString(),
      };
      await jobStore.writeJob(auth.ownerId, body.projectId, "aiBrainJob", resumedJob);

      let executionEngine: DurableExecutionEngine = "step_checkpoint";
      let workflowRunId: string | null = null;
      try {
        const wfRun = await start(creativeStoryBrainWorkflow, [
          {
            ownerId: auth.ownerId,
            projectId: body.projectId,
            jobId: existing.jobId,
          },
        ]);
        workflowRunId = wfRun.runId;
        executionEngine = "vercel_workflow";
      } catch (wfErr) {
        console.warn(
          "[SHAA Durable] Resume start() unavailable; resuming via step_checkpoint fallback:",
          wfErr instanceof Error ? wfErr.message : String(wfErr)
        );
      }

      const latestAfterResume =
        (await jobStore.readJob<PersistedAiBrainJob>(
          auth.ownerId,
          body.projectId,
          "aiBrainJob"
        )) ?? resumedJob;
      resumedJob = {
        ...(latestAfterResume.jobId === resumedJob.jobId ? latestAfterResume : resumedJob),
        executionEngine,
        workflowRunId,
        updatedAt: new Date().toISOString(),
      };
      await jobStore.writeJob(auth.ownerId, body.projectId, "aiBrainJob", resumedJob);

      return NextResponse.json(
        { ok: true, resumed: true, job: toPublicAiBrainJob(resumedJob) },
        { status: 202, headers: SECURITY_HEADERS }
      );
    }

    // action === "step" (Option 2: Advance exactly ONE checkpointed stage per HTTP request)
    const outcome = await executeCreativeBrainSingleStep({
      ownerId: auth.ownerId,
      projectId: body.projectId,
      jobId: body.jobId,
    });
    return NextResponse.json(
      {
        ok: true,
        done: outcome.done,
        job: toPublicAiBrainJob(outcome.job),
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    console.error("[SHAA Durable] POST /api/creative/generate/jobs failed:", err);
    if (err instanceof ProviderError) {
      const status =
        err.code === "VALIDATION_ERROR"
          ? 400
          : err.code === "AUTH_ERROR"
            ? 401
            : err.code === "CONFIG_ERROR"
              ? 503
              : err.code === "RATE_LIMITED"
                ? 429
                : err.code === "TIMEOUT"
                  ? 504
                  : err.code === "UPSTREAM_UNAVAILABLE" || err.code === "NETWORK_ERROR"
                    ? 502
                    : 500;
      const safeMsg = sanitizeStudioErrorText(err.message);
      const classified = classifyStudioError({
        error: safeMsg,
        httpStatus: status,
        code: err.code,
        provider: err.provider,
        context: "deepseek_generation",
        lang: "id",
      });
      return NextResponse.json(
        {
          error: safeMsg,
          code: err.code,
          errorCategory: classified.category,
          provider: err.provider,
          modelId: err.modelId ?? "deepseek-v4-flash",
        },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      {
        error: sanitizeStudioErrorText(
          err instanceof Error ? err.message : "Failed to run durable AI Brain job."
        ),
        code: "UNKNOWN_ERROR",
        errorCategory: "server_internal_error",
      },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
