import { NextResponse, type NextRequest } from "next/server";
import { getRun, start } from "workflow/api";
import { z } from "zod";
import { SupabaseCreativeStore } from "@/lib/creative";
import { ProviderError } from "@/lib/providers";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import {
  createDurableJobId,
  SupabaseDurableJobStore,
  toPublicAutonomousResearchJob,
  type DurableExecutionEngine,
  type PersistedAutonomousResearchJob,
} from "@/lib/studio/durable-job-store";
import { executeAutonomousResearchDurableStep } from "@/lib/studio/durable-step-executors";
import {
  classifyStudioError,
  sanitizeStudioErrorText,
} from "@/lib/studio/error-classification";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";
import { autonomousResearchWorkflow } from "@/workflows/autonomous-research-workflow";

export const maxDuration = 300;

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const researchJobPostSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("start"),
      projectId: z.string().uuid(),
      forceResearch: z.boolean().optional().default(true),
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
    let job = await jobStore.readJob<PersistedAutonomousResearchJob>(
      auth.ownerId,
      projectId,
      "autonomousResearchJob"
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
            const latest = await jobStore.readJob<PersistedAutonomousResearchJob>(
              auth.ownerId,
              projectId,
              "autonomousResearchJob"
            );
            if (
              latest &&
              latest.jobId === job.jobId &&
              latest.status === "running" &&
              latest.workflowRunId === job.workflowRunId
            ) {
              const reconciled: PersistedAutonomousResearchJob = {
                ...latest,
                status: "failed",
                stageLabelId: "Riset Internet Otonom terhenti",
                stageLabelEn: "Autonomous Internet Research interrupted",
                error: latest.error ?? {
                  message:
                    "Workflow riset otonom terhenti sebelum selesai. Coba jalankan ulang secara aman.",
                  code: "WORKFLOW_INTERRUPTED",
                  errorCategory: "server_internal_error",
                  provider: "sumopod",
                  modelId: "deepseek-v4-flash",
                  httpStatus: 500,
                  failedStage: "autonomous_research",
                  resumable: true,
                },
                updatedAt: new Date().toISOString(),
              };
              await jobStore.writeJob(
                auth.ownerId,
                projectId,
                "autonomousResearchJob",
                reconciled
              );
              job = reconciled;
            } else if (latest) {
              job = latest;
            }
          }
        }
      } catch (reconcileErr) {
        console.warn(
          "[SHAA Durable] Unable to inspect autonomous research workflow status:",
          reconcileErr instanceof Error ? reconcileErr.message : String(reconcileErr)
        );
      }
    }

    return NextResponse.json(
      { ok: true, found: true, job: toPublicAutonomousResearchJob(job) },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    console.error("[SHAA Durable] GET /api/research/autonomous/jobs failed:", err);
    return NextResponse.json(
      {
        error: sanitizeStudioErrorText(
          err instanceof Error ? err.message : "Failed to load autonomous research job."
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

  const parsed = researchJobPostSchema.safeParse(json);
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
  if (body.action === "start") {
    const rate = checkApiRouteRateLimit(
      `autonomous-research:${auth.ownerId}`,
      STUDIO_RATE_LIMITS.creativeGenerate
    );
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: `Terlalu banyak permintaan riset otonom. Coba lagi dalam ${rate.retryAfterSec} detik.`,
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

      const jobId = createDurableJobId("research");
      const nowIso = new Date().toISOString();
      let job: PersistedAutonomousResearchJob = {
        version: 1,
        jobId,
        projectId: project.id,
        ownerId: auth.ownerId,
        executionEngine: "step_checkpoint",
        workflowRunId: null,
        status: "running",
        forceResearch: body.forceResearch,
        stageLabelId: "Memulai Riset Internet Otonom DeepSeek...",
        stageLabelEn: "Starting Autonomous DeepSeek Internet Research...",
        progressPercent: 15,
        startedAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
        research: null,
        persisted: null,
        error: null,
      };

      await jobStore.writeJob(auth.ownerId, project.id, "autonomousResearchJob", job);

      let executionEngine: DurableExecutionEngine = "step_checkpoint";
      let workflowRunId: string | null = null;
      try {
        const wfRun = await start(autonomousResearchWorkflow, [
          { ownerId: auth.ownerId, projectId: project.id, jobId },
        ]);
        workflowRunId = wfRun.runId;
        executionEngine = "vercel_workflow";
      } catch (wfErr) {
        console.warn(
          "[SHAA Durable] autonomousResearchWorkflow start() unavailable; using step_checkpoint fallback:",
          wfErr instanceof Error ? wfErr.message : String(wfErr)
        );
      }

      const latestAfterStart =
        (await jobStore.readJob<PersistedAutonomousResearchJob>(
          auth.ownerId,
          project.id,
          "autonomousResearchJob"
        )) ?? job;
      job = {
        ...(latestAfterStart.jobId === job.jobId ? latestAfterStart : job),
        executionEngine,
        workflowRunId,
        updatedAt: new Date().toISOString(),
      };
      await jobStore.writeJob(auth.ownerId, project.id, "autonomousResearchJob", job);

      return NextResponse.json(
        { ok: true, started: true, job: toPublicAutonomousResearchJob(job) },
        { status: 202, headers: SECURITY_HEADERS }
      );
    }

    const completed = await executeAutonomousResearchDurableStep({
      ownerId: auth.ownerId,
      projectId: body.projectId,
      jobId: body.jobId,
    });
    return NextResponse.json(
      { ok: true, done: true, job: toPublicAutonomousResearchJob(completed) },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    console.error("[SHAA Durable] POST /api/research/autonomous/jobs failed:", err);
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
                  : 502;
      const safeMsg = sanitizeStudioErrorText(err.message);
      const classified = classifyStudioError({
        error: safeMsg,
        httpStatus: status,
        code: err.code,
        provider: err.provider,
        context: "autonomous_research",
        lang: "id",
      });
      return NextResponse.json(
        {
          error: safeMsg,
          code: err.code,
          errorCategory: classified.category,
          provider: err.provider,
        },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      {
        error: sanitizeStudioErrorText(
          err instanceof Error ? err.message : "Failed to run autonomous research job."
        ),
        code: "UNKNOWN_ERROR",
        errorCategory: "server_internal_error",
      },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
