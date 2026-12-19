import { FatalError } from "workflow";
import { executeSocialMetadataDurableStep } from "@/lib/studio/durable-step-executors";

export interface SocialMetadataWorkflowInput {
  ownerId: string;
  projectId: string;
  productionRunId: string;
  useAiBrain: boolean;
  forceRegenerate: boolean;
}

async function runSocialMetadataStep(
  input: SocialMetadataWorkflowInput
): Promise<{ ok: true; productionRunId: string; generationSource: string }> {
  "use step";

  console.log(
    `[SHAA Workflow] SocialMetadata step starting (run=${input.productionRunId}, project=${input.projectId})`
  );

  try {
    const res = await executeSocialMetadataDurableStep(input);
    console.log(
      `[SHAA Workflow] SocialMetadata step finished (run=${input.productionRunId}, source=${res.generationSource})`
    );
    return res;
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Social media metadata generation failed.";
    console.error(
      `[SHAA Workflow] SocialMetadata halted without auto-retry (run=${input.productionRunId}): ${msg}`
    );
    throw new FatalError(msg);
  }
}

/**
 * Durable Vercel Workflow for AI Social Media Metadata Generation (DeepSeek V4 Flash).
 * Persists directly to `public.production_publishing_packages` and never auto-publishes.
 */
export async function socialMetadataWorkflow(
  input: SocialMetadataWorkflowInput
): Promise<{ ok: true; productionRunId: string; generationSource: string }> {
  "use workflow";

  console.log(
    `[SHAA Workflow] Starting durable socialMetadataWorkflow (run=${input.productionRunId})`
  );
  return await runSocialMetadataStep(input);
}
