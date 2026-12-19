import { FatalError } from "workflow";
import { executeVoiceBatchSingleLineStep } from "@/lib/studio/durable-step-executors";

export interface VoiceBatchWorkflowInput {
  ownerId: string;
  projectId: string;
  jobId: string;
  totalLines: number;
}

async function runSingleVoiceLineStep(
  input: { ownerId: string; projectId: string; jobId: string },
  stepNumber: number
): Promise<{
  done: boolean;
  status: string;
  completedCount: number;
  failedCount: number;
}> {
  "use step";

  console.log(
    `[SHAA Workflow] VoiceBatch line step #${stepNumber} starting (job=${input.jobId})`
  );

  try {
    const res = await executeVoiceBatchSingleLineStep(input);
    console.log(
      `[SHAA Workflow] VoiceBatch line step #${stepNumber} finished (job=${input.jobId}, done=${res.done}, ok=${res.job.completedCount}, failed=${res.job.failedCount})`
    );
    return {
      done: res.done,
      status: res.job.status,
      completedCount: res.job.completedCount,
      failedCount: res.job.failedCount,
    };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Voice synthesis batch step failed.";
    console.error(
      `[SHAA Workflow] VoiceBatch halted without auto-retry (job=${input.jobId}): ${msg}`
    );
    throw new FatalError(msg);
  }
}

/**
 * Durable Vercel Workflow for Scene or Full-Episode Batch Voice TTS Synthesis.
 *
 * Synthesizes one dialogue line per `"use step"` (each line receives its own fresh
 * 300s Fluid Compute window, SHA-256 Rp 0 idempotency reuse, isolated per-line error
 * handling, and zero double-billing). Total episode batch duration is unbounded!
 */
export async function voiceBatchSynthesisWorkflow(
  input: VoiceBatchWorkflowInput
): Promise<{
  jobId: string;
  status: string;
  completedCount: number;
  failedCount: number;
}> {
  "use workflow";

  console.log(
    `[SHAA Workflow] Starting durable voiceBatchSynthesisWorkflow (job=${input.jobId}, totalLines=${input.totalLines})`
  );

  const maxSteps = Math.max(1, Math.min(250, input.totalLines + 2));
  let lastStatus = "running";
  let lastCompleted = 0;
  let lastFailed = 0;

  for (let i = 1; i <= maxSteps; i += 1) {
    const outcome = await runSingleVoiceLineStep(
      {
        ownerId: input.ownerId,
        projectId: input.projectId,
        jobId: input.jobId,
      },
      i
    );
    lastStatus = outcome.status;
    lastCompleted = outcome.completedCount;
    lastFailed = outcome.failedCount;
    if (outcome.done || outcome.status === "completed") {
      break;
    }
  }

  console.log(
    `[SHAA Workflow] Completed voiceBatchSynthesisWorkflow (job=${input.jobId}, status=${lastStatus}, completed=${lastCompleted}, failed=${lastFailed})`
  );

  return {
    jobId: input.jobId,
    status: lastStatus,
    completedCount: lastCompleted,
    failedCount: lastFailed,
  };
}
