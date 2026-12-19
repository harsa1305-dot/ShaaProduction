import { FatalError } from "workflow";
import { executeCreativeBrainSingleStep } from "@/lib/studio/durable-step-executors";

export interface CreativeBrainWorkflowInput {
  ownerId: string;
  projectId: string;
  jobId: string;
}

async function runSingleAiBrainStageStep(
  input: CreativeBrainWorkflowInput,
  stepIndex: number
): Promise<{ done: boolean; currentStage: string; status: string }> {
  "use step";

  console.log(
    `[SHAA Workflow] CreativeBrain step #${stepIndex} starting (job=${input.jobId}, project=${input.projectId})`
  );

  try {
    const res = await executeCreativeBrainSingleStep(input);
    console.log(
      `[SHAA Workflow] CreativeBrain step #${stepIndex} finished (job=${input.jobId}, done=${res.done}, nextStage=${res.job.currentStage})`
    );
    return {
      done: res.done,
      currentStage: res.job.currentStage,
      status: res.job.status,
    };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "SHAA AI Brain stage failed.";
    console.error(
      `[SHAA Workflow] CreativeBrain step #${stepIndex} halted without auto-retry to protect paid balance (job=${input.jobId}): ${msg}`
    );
    // CRITICAL: Wrap in FatalError so Vercel Workflow NEVER silently auto-retries a paid DeepSeek step.
    // Completed stages remain safely persisted in Supabase checkpoint for safe manual Resume ($0.00 re-cost).
    throw new FatalError(msg);
  }
}

/**
 * Durable Vercel Workflow for SHAA AI Brain (Research + 8-Stage DeepSeek Story & Storyboard).
 *
 * Each stage executes in its own isolated `"use step"` with a fresh Fluid Compute 300s window,
 * giving the complete multi-stage pipeline ZERO total serverless timeout, crash safety across
 * browser reloads, and checkpointed resume without double-billing.
 */
export async function creativeStoryBrainWorkflow(
  input: CreativeBrainWorkflowInput
): Promise<{ jobId: string; status: string; stepsExecuted: number }> {
  "use workflow";

  console.log(
    `[SHAA Workflow] Starting durable creativeStoryBrainWorkflow (job=${input.jobId}, project=${input.projectId})`
  );

  const MAX_WORKFLOW_STEPS = 16;
  let stepsExecuted = 0;

  for (let i = 1; i <= MAX_WORKFLOW_STEPS; i += 1) {
    stepsExecuted = i;
    const outcome = await runSingleAiBrainStageStep(input, i);
    if (outcome.done || outcome.status === "completed") {
      console.log(
        `[SHAA Workflow] Completed creativeStoryBrainWorkflow (job=${input.jobId}, steps=${stepsExecuted})`
      );
      return {
        jobId: input.jobId,
        status: "completed",
        stepsExecuted,
      };
    }
  }

  console.error(
    `[SHAA Workflow] Reached safety step ceiling without completion (job=${input.jobId})`
  );
  return {
    jobId: input.jobId,
    status: "failed",
    stepsExecuted,
  };
}
