import { FatalError } from "workflow";
import { executeAutonomousResearchDurableStep } from "@/lib/studio/durable-step-executors";

export interface AutonomousResearchWorkflowInput {
  ownerId: string;
  projectId: string;
  jobId: string;
}

async function runAutonomousResearchStep(
  input: AutonomousResearchWorkflowInput
): Promise<{ jobId: string; status: string; sourcesCount: number }> {
  "use step";

  console.log(
    `[SHAA Workflow] AutonomousResearch step starting (job=${input.jobId}, project=${input.projectId})`
  );

  try {
    const completed = await executeAutonomousResearchDurableStep(input);
    console.log(
      `[SHAA Workflow] AutonomousResearch step finished (job=${input.jobId}, sources=${completed.research?.sources.length ?? 0})`
    );
    return {
      jobId: completed.jobId,
      status: completed.status,
      sourcesCount: completed.research?.sources.length ?? 0,
    };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Autonomous DeepSeek research failed.";
    console.error(
      `[SHAA Workflow] AutonomousResearch halted without auto-retry to protect paid balance (job=${input.jobId}): ${msg}`
    );
    throw new FatalError(msg);
  }
}

/**
 * Durable Vercel Workflow for Autonomous DeepSeek Internet Research.
 * Runs cleanly in the background with a full Fluid Compute step window and persists
 * verified citations into `research_sources` + `projects.packaging`.
 */
export async function autonomousResearchWorkflow(
  input: AutonomousResearchWorkflowInput
): Promise<{ jobId: string; status: string; sourcesCount: number }> {
  "use workflow";

  console.log(
    `[SHAA Workflow] Starting durable autonomousResearchWorkflow (job=${input.jobId})`
  );
  return await runAutonomousResearchStep(input);
}
