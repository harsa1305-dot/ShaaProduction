import {
  advanceDeepSeekAiBrainStage,
  createInitialAiBrainCheckpoint,
  SupabaseBrainRepository,
} from "@/lib/brain";
import { SupabaseCreativeStore } from "@/lib/creative";
import { ensureSocialMetadataForRun } from "@/lib/production/social-metadata-service";
import {
  createSumopodAdapter,
  KiosApiIdAdapter,
  PRIMARY_TTS_MODEL_ID,
  ProviderError,
  type KiosApiIdTtsModelId,
} from "@/lib/providers";
import {
  runAutonomousDeepSeekResearch,
  type AutonomousResearchOutput,
} from "@/lib/research";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  isPaidVoiceGenerationEnabled,
  resolvePersonaVoiceForModel,
  synthesizeOrReuseAudioTake,
  validateManualVoiceSelectionShape,
} from "@/lib/voice";
import { assertValidConfiguredVoiceSelection } from "@/lib/voice/provider-registry";
import {
  resolveApprovedVoiceForProductionSynthesis,
  SupabaseAudioTakeStore,
} from "@/lib/voice/supabase-audio-take-store";
import {
  computeAiBrainProgress,
  SupabaseDurableJobStore,
  type CompactAutonomousResearchSummary,
  type DurableJobErrorInfo,
  type PersistedAiBrainJob,
  type PersistedAiBrainJobResult,
  type PersistedAutonomousResearchJob,
  type PersistedVoiceBatchJob,
  type VoiceBatchLineOutcome,
} from "./durable-job-store";
import {
  classifyStudioError,
  sanitizeStudioErrorText,
} from "./error-classification";

function toCompactResearchSummary(
  research: AutonomousResearchOutput
): CompactAutonomousResearchSummary {
  return {
    researchPerformed: research.researchPerformed,
    usedSearxng: research.usedSearxng,
    searchBackendUsed: research.searchBackendUsed,
    queriesExecuted: research.queriesExecuted,
    pagesReadOk: research.pagesRead.filter((p) => p.ok).length,
    verifiedFactsCount: research.verifiedFacts.length,
    sourcesCount: research.sources.length,
    executiveSummary: research.executiveSummary,
    llmCostUsd: research.llmUsage.estimatedCostUsd,
  };
}

function mapProviderStatus(err: ProviderError): number {
  if (err.httpStatus && err.httpStatus >= 400) return err.httpStatus;
  switch (err.code) {
    case "VALIDATION_ERROR":
      return 400;
    case "AUTH_ERROR":
      return 401;
    case "INSUFFICIENT_BALANCE":
    case "PAYMENT_REQUIRED":
    case "SPEND_CAP_REACHED":
      return 402;
    case "UNSUPPORTED_CAPABILITY":
    case "TOKEN_GROUP_MISMATCH":
      return 403;
    case "MODEL_NOT_FOUND":
      return 404;
    case "RATE_LIMITED":
      return 429;
    case "TIMEOUT":
      return 504;
    case "UPSTREAM_UNAVAILABLE":
    case "NETWORK_ERROR":
      return 502;
    case "CONFIG_ERROR":
      return 503;
    default:
      return 500;
  }
}

function buildDurableErrorInfo(params: {
  err: unknown;
  providerFallback: string;
  modelIdFallback: string;
  failedStage: string;
  context: "deepseek_generation" | "autonomous_research";
}): DurableJobErrorInfo {
  const { err, providerFallback, modelIdFallback, failedStage, context } = params;
  if (err instanceof ProviderError) {
    const httpStatus = mapProviderStatus(err);
    const safeMsg = sanitizeStudioErrorText(err.message);
    const classified = classifyStudioError({
      error: safeMsg,
      httpStatus,
      code: err.code,
      provider: err.provider,
      context,
      lang: "id",
    });
    const nonResumable =
      err.code === "AUTH_ERROR" ||
      err.code === "CONFIG_ERROR" ||
      err.code === "UNSUPPORTED_CAPABILITY";
    return {
      message: safeMsg,
      code: err.code,
      errorCategory: classified.category,
      provider: err.provider,
      modelId: err.modelId ?? modelIdFallback,
      httpStatus,
      failedStage,
      resumable: !nonResumable,
    };
  }

  const safeMsg = sanitizeStudioErrorText(
    err instanceof Error ? err.message : "Durable AI step failed unexpectedly."
  );
  const classified = classifyStudioError({
    error: safeMsg,
    httpStatus: 500,
    code: "UNKNOWN_ERROR",
    provider: providerFallback,
    context,
    lang: "id",
  });
  return {
    message: safeMsg || "Durable AI step failed unexpectedly.",
    code: "UNKNOWN_ERROR",
    errorCategory: classified.category,
    provider: providerFallback,
    modelId: modelIdFallback,
    httpStatus: 500,
    failedStage,
    resumable: true,
  };
}

async function loadProjectPersistedResearchSources(
  ownerId: string,
  projectId: string
): Promise<
  Array<{
    title: string;
    sourceUrl: string;
    publisher?: string;
    summary?: string;
    keyFacts?: string[];
  }>
> {
  const admin = createSupabaseAdminClient();
  if (!admin) return [];
  const { data: srcRows } = await admin
    .from("research_sources")
    .select("title, source_url, publisher, summary, key_facts")
    .eq("user_id", ownerId)
    .eq("project_id", projectId)
    .order("created_at", { ascending: true })
    .limit(30);

  const out: Array<{
    title: string;
    sourceUrl: string;
    publisher?: string;
    summary?: string;
    keyFacts?: string[];
  }> = [];
  for (const row of (srcRows ?? []) as Array<Record<string, unknown>>) {
    if (typeof row.title === "string" && typeof row.source_url === "string") {
      out.push({
        title: row.title,
        sourceUrl: row.source_url,
        publisher: typeof row.publisher === "string" ? row.publisher : undefined,
        summary: typeof row.summary === "string" ? row.summary : undefined,
        keyFacts: Array.isArray(row.key_facts) ? row.key_facts.map(String) : undefined,
      });
    }
  }
  return out;
}

/**
 * Executes EXACTLY ONE atomic stage of a durable SHAA AI Brain job
 * (`research` -> `plan` -> `write` -> `critique` -> [`revise` -> `critique`] -> `direct` -> [`repair_style`] -> `finalize`).
 *
 * Guarantees:
 *   - Strictly idempotent: already-completed jobs return immediately with $0.00 cost.
 *   - Persists checkpoint to `projects.packaging.aiBrainJob` after EVERY stage.
 *   - On error, preserves checkpoint of all completed stages so Resume skips them at $0.00.
 *   - Works inside BOTH Vercel Workflow `"use step"` functions AND HTTP step-checkpoint fallback.
 */
export async function executeCreativeBrainSingleStep(params: {
  ownerId: string;
  projectId: string;
  jobId: string;
}): Promise<{ done: boolean; job: PersistedAiBrainJob }> {
  const { ownerId, projectId, jobId } = params;
  const jobStore = new SupabaseDurableJobStore();
  const creativeStore = new SupabaseCreativeStore();

  const job = await jobStore.readJob<PersistedAiBrainJob>(
    ownerId,
    projectId,
    "aiBrainJob"
  );
  if (!job || job.jobId !== jobId) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Durable AI Brain job '${jobId}' was not found for project '${projectId}'.`,
    });
  }

  if (job.status === "completed") {
    return { done: true, job };
  }

  const project = await creativeStore.getProjectById(ownerId, projectId);
  if (!project) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Project not found for verified studio owner.",
    });
  }

  if (!job.confirmDeepSeekCall) {
    throw new ProviderError({
      provider: "sumopod",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Explicit owner confirmation is required before invoking DeepSeek V4 Flash.",
    });
  }

  const stageBeingRun = job.currentStage;
  const adapter = createSumopodAdapter();

  try {
    // ------------------------------------------------------------------------
    // STEP 0: Optional Autonomous DeepSeek Internet Research (Isolated Step!)
    // ------------------------------------------------------------------------
    if (stageBeingRun === "research") {
      const research = await runAutonomousDeepSeekResearch(
        {
          topic: project.title,
          ideaPrompt: project.ideaPrompt,
          contentType: project.contentType,
          language: project.dialogueLanguage,
          informationalSelection: project.informationalSelection ?? null,
          forceResearch: job.enableAutonomousResearch,
        },
        { adapter }
      );

      if (research.researchPerformed) {
        await creativeStore.persistAutonomousResearchResult({
          ownerId,
          project,
          research,
        });
      }

      const nextCompleted = [...new Set([...job.completedStages, "research"])];
      const nextProgress = computeAiBrainProgress(
        "plan",
        nextCompleted,
        job.enableAutonomousResearch
      );
      const updatedJob: PersistedAiBrainJob = {
        ...job,
        status: "running",
        currentStage: "plan",
        completedStages: nextCompleted,
        ...nextProgress,
        accumulatedCostUsd:
          Math.round(
            (job.accumulatedCostUsd + (research.llmUsage.estimatedCostUsd ?? 0)) *
              1_000_000
          ) / 1_000_000,
        checkpoint: job.checkpoint ?? createInitialAiBrainCheckpoint(),
        autonomousResearchSummary: toCompactResearchSummary(research),
        autonomousResearchPayload: research,
        updatedAt: new Date().toISOString(),
        error: null,
      };
      await jobStore.writeJob(ownerId, projectId, "aiBrainJob", updatedJob);
      return { done: false, job: updatedJob };
    }

    // ------------------------------------------------------------------------
    // STEPS 1..7: Atomic SHAA AI Brain Stage (`plan`, `write`, `critique`, `revise`, `direct`, `repair_style`, `finalize`)
    // ------------------------------------------------------------------------
    const persistedSources =
      project.contentType === "informational"
        ? await loadProjectPersistedResearchSources(ownerId, projectId)
        : [];
    const mergedSourceMap = new Map<
      string,
      {
        title: string;
        sourceUrl: string;
        publisher?: string;
        summary?: string;
        keyFacts?: string[];
        verified?: boolean;
      }
    >();
    for (const src of persistedSources) {
      mergedSourceMap.set(src.sourceUrl.trim().toLowerCase(), src);
    }
    if (job.autonomousResearchPayload?.researchPerformed) {
      for (const src of job.autonomousResearchPayload.sources) {
        mergedSourceMap.set(src.sourceUrl.trim().toLowerCase(), {
          title: src.title,
          sourceUrl: src.sourceUrl,
          publisher: src.publisher,
          summary: src.summary,
          keyFacts: src.keyFacts,
          verified: src.verified,
        });
      }
    }

    const projectForStory =
      job.autonomousResearchPayload?.researchPerformed
        ? {
            ...project,
            researchRecord: job.autonomousResearchPayload.researchRecord,
          }
        : project;

    const brainRepo = new SupabaseBrainRepository();
    const shouldHydrateBrain =
      stageBeingRun === "plan" || stageBeingRun === "finalize";
    const hydratedBrain = shouldHydrateBrain
      ? await brainRepo.hydrateBrainStores(ownerId)
      : null;

    const currentCheckpoint =
      job.checkpoint ?? createInitialAiBrainCheckpoint();

    const stepResult = await advanceDeepSeekAiBrainStage(
      {
        project: projectForStory,
        deepseekAdapter: adapter,
        revisionFeedback: job.revisionFeedback || undefined,
        verifiedSources:
          mergedSourceMap.size > 0 ? [...mergedSourceMap.values()] : undefined,
        autonomousResearch: job.autonomousResearchPayload ?? null,
        memoryStore: hydratedBrain?.memoryStore,
        knowledgeEngine: hydratedBrain?.knowledgeEngine,
        learningEngine: hydratedBrain?.learningEngine,
        ownerAuthorizationConfirmed: true,
      },
      currentCheckpoint
    );

    const stageTokensCost = stepResult.checkpoint.collectedMetas.reduce(
      (sum, m) => sum + (m.usage.estimatedCostUsd ?? 0),
      0
    );
    const researchCost = job.autonomousResearchSummary?.llmCostUsd ?? 0;
    const accumulatedCostUsd =
      Math.round((stageTokensCost + researchCost) * 1_000_000) / 1_000_000;

    const nextCompleted = [
      ...new Set([...job.completedStages, stepResult.executedStage]),
    ];

    if (!stepResult.done || !stepResult.finalResult) {
      const nextProgress = computeAiBrainProgress(
        stepResult.checkpoint.nextStage,
        nextCompleted,
        job.enableAutonomousResearch
      );
      const updatedJob: PersistedAiBrainJob = {
        ...job,
        status: "running",
        currentStage: stepResult.checkpoint.nextStage,
        completedStages: nextCompleted,
        ...nextProgress,
        accumulatedCostUsd,
        checkpoint: stepResult.checkpoint,
        updatedAt: new Date().toISOString(),
        error: null,
      };
      await jobStore.writeJob(ownerId, projectId, "aiBrainJob", updatedJob);
      return { done: false, job: updatedJob };
    }

    // ------------------------------------------------------------------------
    // FINAL PERSISTENCE: Save Script, Scenes, Storyboards, Brain Memory & Compact Job
    // ------------------------------------------------------------------------
    const generated = stepResult.finalResult;
    const saved = await creativeStore.persistGeneratedStoryBundle({
      ownerId,
      project: projectForStory,
      story: generated.story,
      generationSource: "deepseek",
      deepseekMeta: generated.deepseekMeta,
    });

    if (hydratedBrain?.schemaApplied) {
      if (generated.multiLayerEvaluation) {
        await brainRepo.persistEvaluation({
          ownerId,
          projectId: projectForStory.id,
          fixedModelId: generated.fixedModel.modelId,
          evaluation: generated.multiLayerEvaluation,
          resourceSummary: generated.resourceSummary ?? null,
        });
      }
      await brainRepo.persistDirtyBrainState({
        ownerId,
        memoryStore: hydratedBrain.memoryStore,
        knowledgeEngine: hydratedBrain.knowledgeEngine,
        contentType: projectForStory.contentType,
      });
    }

    const totalBilledCostUsd =
      Math.round((generated.billedCostUsd + researchCost) * 1_000_000) /
      1_000_000;

    const resultPayload: PersistedAiBrainJobResult = {
      generated: true,
      generationSource: "deepseek",
      strippedOfficialSlugs: generated.strippedOfficialSlugs,
      billedCostUsd: totalBilledCostUsd,
      billedCostIdr: 0,
      autonomousResearch: job.autonomousResearchSummary,
      aiBrain: {
        brainMode: "multi_stage_ai_brain",
        fixedModel: {
          provider: generated.fixedModel.provider,
          modelId: generated.fixedModel.modelId,
          strategy: generated.fixedModel.strategy,
          automaticFallbackAllowed:
            generated.fixedModel.automaticFallbackAllowed,
        },
        styleLock: {
          version: generated.styleLock.version,
          lockedProfile: generated.styleLock.lockedProfile,
          referenceInspiration: generated.styleLock.referenceInspiration,
          passed: generated.styleValidation.passed,
          score: generated.styleValidation.score,
          blockingCount: generated.styleValidation.blockingCount,
          warningCount: generated.styleValidation.warningCount,
        },
        adaptiveStrategy: {
          domainMode: generated.adaptiveStrategy.domainMode,
          formatMode: generated.adaptiveStrategy.formatMode,
          strategyFingerprint: generated.adaptiveStrategy.strategyFingerprint,
        },
        durationPlan: {
          targetDurationSeconds: generated.durationPlan.targetDurationSeconds,
          sceneCount: generated.durationPlan.sceneCount,
          recommendedSceneRange: generated.durationPlan.recommendedSceneRange,
          allowVisualOnlyScenes: generated.durationPlan.allowVisualOnlyScenes,
          outputIntent: generated.durationPlan.outputIntent,
          totalTargetWordRange: generated.durationPlan.totalTargetWordRange,
          realism: generated.durationPlan.realism,
        },
        scriptValidation: {
          passed: generated.scriptValidation.passed,
          overallScore: generated.scriptValidation.overallScore,
          totalWords: generated.scriptValidation.durationEstimate.totalWords,
          totalEstimatedSeconds:
            generated.scriptValidation.durationEstimate.totalEstimatedSeconds,
          effectiveWordsPerMinute:
            generated.scriptValidation.durationEstimate.effectiveWordsPerMinute,
          fitStatus: generated.scriptValidation.durationEstimate.fitStatus,
          blockingIssues: generated.scriptValidation.blockingIssues,
          warnings: generated.scriptValidation.warnings,
        },
        brainTrace: {
          brainVersion: generated.brainTrace.brainVersion,
          modesInvoked: generated.brainTrace.modesInvoked,
          stagesExecutedCount: generated.brainTrace.stagesExecuted.length,
          revisionPassesUsed: generated.brainTrace.revisionPassesUsed,
          styleRepairPassesUsed: generated.brainTrace.styleRepairPassesUsed,
          initialScriptScore: generated.brainTrace.initialScriptScore,
          finalScriptScore: generated.brainTrace.finalScriptScore,
          preStoryboardGatePassed: generated.brainTrace.preStoryboardGatePassed,
          styleLockPassed: generated.brainTrace.styleLockPassed,
          ruleEnginePassed: generated.brainTrace.ruleEnginePassed,
          multiLayerCompositeScore:
            generated.brainTrace.multiLayerCompositeScore,
        },
        multiLayerEvaluation: {
          overallPassed: generated.multiLayerEvaluation.overallPassed,
          compositeScore: generated.multiLayerEvaluation.compositeScore,
          layer1Score:
            generated.multiLayerEvaluation.layers.deterministic.score,
          layer2Score: generated.multiLayerEvaluation.layers.reasoning.score,
          layer3Score: generated.multiLayerEvaluation.layers.creative.score,
        },
        resourceSummary: {
          policyName: generated.resourceSummary.policyName,
          totalInvocations: generated.resourceSummary.totalInvocations,
          totalTokens: generated.resourceSummary.totalTokens,
          totalEstimatedCostUsd:
            generated.resourceSummary.totalEstimatedCostUsd,
          totalDurationMs: generated.resourceSummary.totalDurationMs,
        },
      },
      saved,
    };

    const doneProgress = computeAiBrainProgress(
      "completed",
      nextCompleted,
      job.enableAutonomousResearch
    );
    const completedJob: PersistedAiBrainJob = {
      ...job,
      status: "completed",
      currentStage: "completed",
      completedStages: nextCompleted,
      ...doneProgress,
      accumulatedCostUsd: totalBilledCostUsd,
      // Strip heavy intermediate payloads upon completion so projects.packaging stays small
      checkpoint: null,
      autonomousResearchPayload: null,
      result: resultPayload,
      error: null,
      updatedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
    };
    await jobStore.writeJob(ownerId, projectId, "aiBrainJob", completedJob);
    return { done: true, job: completedJob };
  } catch (err) {
    const errInfo = buildDurableErrorInfo({
      err,
      providerFallback: "sumopod",
      modelIdFallback: "deepseek-v4-flash",
      failedStage: stageBeingRun,
      context:
        stageBeingRun === "research"
          ? "autonomous_research"
          : "deepseek_generation",
    });
    const failedJob: PersistedAiBrainJob = {
      ...job,
      status: "failed",
      error: errInfo,
      updatedAt: new Date().toISOString(),
    };
    try {
      await jobStore.writeJob(ownerId, projectId, "aiBrainJob", failedJob);
    } catch {
      // Never mask original stage error if checkpoint persistence itself failed
    }
    throw err;
  }
}

/**
 * Executes a durable standalone Autonomous DeepSeek Internet Research job.
 * Runs in its own isolated 300s Fluid Compute / Workflow step with generous 240s budget.
 */
export async function executeAutonomousResearchDurableStep(params: {
  ownerId: string;
  projectId: string;
  jobId: string;
}): Promise<PersistedAutonomousResearchJob> {
  const { ownerId, projectId, jobId } = params;
  const jobStore = new SupabaseDurableJobStore();
  const creativeStore = new SupabaseCreativeStore();

  const job = await jobStore.readJob<PersistedAutonomousResearchJob>(
    ownerId,
    projectId,
    "autonomousResearchJob"
  );
  if (!job || job.jobId !== jobId) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Autonomous research job '${jobId}' was not found.`,
    });
  }
  if (job.status === "completed" && job.research) {
    return job;
  }

  const project = await creativeStore.getProjectById(ownerId, projectId);
  if (!project) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Project not found for verified studio owner.",
    });
  }

  try {
    const runningJob: PersistedAutonomousResearchJob = {
      ...job,
      status: "running",
      stageLabelId: "DeepSeek mencari, membuka & memverifikasi sumber internet...",
      stageLabelEn: "DeepSeek searching, reading & cross-verifying internet sources...",
      progressPercent: 35,
      updatedAt: new Date().toISOString(),
      error: null,
    };
    await jobStore.writeJob(ownerId, projectId, "autonomousResearchJob", runningJob);

    const adapter = createSumopodAdapter();
    const research = await runAutonomousDeepSeekResearch(
      {
        topic: project.title,
        ideaPrompt: project.ideaPrompt,
        contentType: project.contentType,
        language: project.dialogueLanguage,
        informationalSelection: project.informationalSelection ?? null,
        forceResearch: job.forceResearch,
      },
      { adapter }
    );

    const persisted = research.researchPerformed
      ? await creativeStore.persistAutonomousResearchResult({
          ownerId,
          project,
          research,
        })
      : { sourcesSaved: 0, researchRecordUpdated: false };

    const completedJob: PersistedAutonomousResearchJob = {
      ...runningJob,
      status: "completed",
      stageLabelId: "Riset Internet Otonom selesai & tersimpan",
      stageLabelEn: "Autonomous Internet Research completed & saved",
      progressPercent: 100,
      research,
      persisted,
      error: null,
      updatedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
    };
    await jobStore.writeJob(ownerId, projectId, "autonomousResearchJob", completedJob);
    return completedJob;
  } catch (err) {
    const errInfo = buildDurableErrorInfo({
      err,
      providerFallback: "sumopod",
      modelIdFallback: "deepseek-v4-flash",
      failedStage: "autonomous_research",
      context: "autonomous_research",
    });
    const failedJob: PersistedAutonomousResearchJob = {
      ...job,
      status: "failed",
      stageLabelId: "Riset Internet Otonom terhenti",
      stageLabelEn: "Autonomous Internet Research interrupted",
      error: errInfo,
      updatedAt: new Date().toISOString(),
    };
    try {
      await jobStore.writeJob(ownerId, projectId, "autonomousResearchJob", failedJob);
    } catch {
      // Preserve original error
    }
    throw err;
  }
}

/**
 * Executes EXACTLY ONE dialogue line of a durable batch Voice TTS job.
 * Preserves full Voice Identity Bible lock, Grok vs MiniMax compatibility,
 * SHA-256 idempotency reuse (Rp 0), `maxAttempts = 1`, and per-line fault isolation.
 */
export async function executeVoiceBatchSingleLineStep(params: {
  ownerId: string;
  projectId: string;
  jobId: string;
}): Promise<{ done: boolean; job: PersistedVoiceBatchJob }> {
  const { ownerId, projectId, jobId } = params;
  const jobStore = new SupabaseDurableJobStore();

  const job = await jobStore.readJob<PersistedVoiceBatchJob>(
    ownerId,
    projectId,
    "voiceBatchJob"
  );
  if (!job || job.jobId !== jobId) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Durable voice batch job '${jobId}' was not found.`,
    });
  }

  if (job.status === "completed") {
    return { done: true, job };
  }

  if (!isPaidVoiceGenerationEnabled()) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "UNSUPPORTED_CAPABILITY",
      httpStatus: 403,
      retryable: false,
      message:
        "Paid production voice synthesis is disabled (PAID_VOICE_GENERATION_ENABLED=false).",
    });
  }

  const specs = job.lineSpecs ?? [];
  if (job.nextLineIndex >= specs.length) {
    const finalized: PersistedVoiceBatchJob = {
      ...job,
      status: job.failedCount > 0 && job.completedCount === 0 ? "failed" : "completed",
      progressPercent: 100,
      lineSpecs: job.failedCount === 0 ? null : job.lineSpecs,
      updatedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
    };
    await jobStore.writeJob(ownerId, projectId, "voiceBatchJob", finalized);
    return { done: true, job: finalized };
  }

  const lineIndex = job.nextLineIndex;
  const spec = specs[lineIndex];
  const outcomes: VoiceBatchLineOutcome[] = [...job.outcomes];
  const existingOutcome = outcomes[lineIndex];

  // Skip already-completed lines cleanly (Rp 0 idempotency!)
  if (existingOutcome?.status === "completed" && !spec.regenerate) {
    const nextIdx = lineIndex + 1;
    const isDone = nextIdx >= specs.length;
    const nextJob: PersistedVoiceBatchJob = {
      ...job,
      status: isDone
        ? job.failedCount > 0 && job.completedCount === 0
          ? "failed"
          : "completed"
        : "running",
      nextLineIndex: nextIdx,
      progressPercent: Math.round((nextIdx / Math.max(1, specs.length)) * 100),
      lineSpecs: isDone && job.failedCount === 0 ? null : job.lineSpecs,
      updatedAt: new Date().toISOString(),
      completedAt: isDone ? new Date().toISOString() : null,
    };
    await jobStore.writeJob(ownerId, projectId, "voiceBatchJob", nextJob);
    return { done: isDone, job: nextJob };
  }

  let completedCount = job.completedCount;
  let reusedCount = job.reusedCount;
  let failedCount = job.failedCount;
  let totalBilledCostIdr = job.totalBilledCostIdr;

  try {
    const requestedModel = spec.modelId || PRIMARY_TTS_MODEL_ID;
    assertValidConfiguredVoiceSelection({
      provider: spec.provider,
      modelId: requestedModel,
      language: spec.language,
      responseFormat: "mp3",
      inputChars: spec.text.length,
      speed: spec.expressive?.speed,
      requireExecutable: true,
      requireConfiguredCredentials: true,
    });

    const typedModelId: KiosApiIdTtsModelId =
      requestedModel === "xai/grok-tts" ||
      requestedModel === "minimax/speech-2.8-turbo" ||
      requestedModel === "minimax/speech-2.8-hd"
        ? requestedModel
        : PRIMARY_TTS_MODEL_ID;

    const approvedVoice = await resolveApprovedVoiceForProductionSynthesis({
      ownerId,
      projectId: spec.projectId,
      episodeId: spec.episodeId ?? null,
      sceneId: spec.sceneId,
      characterSlug: spec.characterSlug,
      npcAssignmentId: spec.npcAssignmentId ?? null,
      requestedVoiceId: spec.voiceId ?? null,
      requestedModelId: typedModelId,
    });

    const modelShape = validateManualVoiceSelectionShape({
      provider: spec.provider,
      modelId: typedModelId,
      requireExecutable: true,
    });
    if (!modelShape.valid || !modelShape.model) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "UNSUPPORTED_CAPABILITY",
        httpStatus: 403,
        retryable: false,
        message: modelShape.errors.join(" "),
      });
    }

    const lockedBibleVoiceId = approvedVoice.lockedBibleVoiceId ?? approvedVoice.voiceId;
    const voiceResolution = resolvePersonaVoiceForModel({
      characterSlug: approvedVoice.speakerSlug,
      characterName: approvedVoice.speakerName,
      lockedVoiceId: approvedVoice.voiceId,
      selectedProvider: spec.provider,
      selectedModelId: typedModelId,
    });

    if (
      !voiceResolution.compatible ||
      !voiceResolution.effectiveVoiceId ||
      !modelShape.model.supportedVoiceIds.includes(voiceResolution.effectiveVoiceId)
    ) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "VALIDATION_ERROR",
        httpStatus: 400,
        retryable: false,
        message: voiceResolution.noteId,
      });
    }

    const store = new SupabaseAudioTakeStore();
    const adapter = new KiosApiIdAdapter();
    const takeResult = await synthesizeOrReuseAudioTake(
      {
        userId: ownerId,
        projectId: spec.projectId,
        episodeId: spec.episodeId ?? null,
        sceneId: spec.sceneId,
        productionRunId: spec.productionRunId ?? null,
        provider: spec.provider,
        dialogueLineId: spec.dialogueLineId,
        characterSlug: approvedVoice.speakerSlug,
        voiceProfileId: approvedVoice.voiceProfileId,
        voiceProfileVersion: approvedVoice.voiceProfileVersion,
        voiceId: voiceResolution.effectiveVoiceId,
        lockedBibleVoiceId,
        voiceMappingMode:
          approvedVoice.voiceMappingMode === "provider_mapped_grok" ||
          voiceResolution.mappingMode === "provider_mapped_grok"
            ? "provider_mapped_grok"
            : "direct_locked",
        modelId: typedModelId,
        language: spec.language,
        text: spec.text,
        expressive: spec.expressive,
        baselineSpeed: approvedVoice.baselineSpeed,
        startOffsetSeconds: spec.startOffsetSeconds,
        offsetMs: spec.offsetMs,
        responseFormat: "mp3",
        executionMode: "live_paid",
        regenerate: Boolean(spec.regenerate),
        maxCapIdr: spec.maxCapIdr,
        discountPct: spec.discountPct ?? 0,
      },
      { store, kiosApiIdAdapter: adapter, allowLivePaidOverride: true }
    );

    completedCount += 1;
    if (takeResult.deduplicated) reusedCount += 1;
    totalBilledCostIdr += Math.max(0, takeResult.billedCostIdr);

    outcomes[lineIndex] = {
      sceneId: spec.sceneId,
      sceneNumber: spec.sceneNumber,
      dialogueLineId: spec.dialogueLineId,
      characterSlug: spec.characterSlug,
      status: "completed",
      audioAssetId: takeResult.take.id,
      reusedExisting: takeResult.deduplicated,
      billedCostIdr: takeResult.billedCostIdr,
      durationSeconds: takeResult.take.durationSeconds,
      errorMessage: null,
      errorCode: null,
    };
  } catch (err) {
    failedCount += 1;
    const safeMsg = sanitizeStudioErrorText(
      err instanceof Error ? err.message : "Voice synthesis failed for line."
    );
    outcomes[lineIndex] = {
      sceneId: spec.sceneId,
      sceneNumber: spec.sceneNumber,
      dialogueLineId: spec.dialogueLineId,
      characterSlug: spec.characterSlug,
      status: "failed",
      audioAssetId: null,
      reusedExisting: false,
      billedCostIdr: 0,
      durationSeconds: null,
      errorMessage: safeMsg,
      errorCode: err instanceof ProviderError ? err.code : "UNKNOWN_ERROR",
    };
  }

  const nextIdx = lineIndex + 1;
  const isDone = nextIdx >= specs.length;
  const updatedJob: PersistedVoiceBatchJob = {
    ...job,
    status: isDone
      ? failedCount > 0 && completedCount === 0
        ? "failed"
        : "completed"
      : "running",
    nextLineIndex: nextIdx,
    completedCount,
    reusedCount,
    failedCount,
    totalBilledCostIdr,
    progressPercent: Math.round((nextIdx / Math.max(1, specs.length)) * 100),
    lineSpecs: isDone && failedCount === 0 ? null : job.lineSpecs,
    outcomes,
    updatedAt: new Date().toISOString(),
    completedAt: isDone ? new Date().toISOString() : null,
  };
  await jobStore.writeJob(ownerId, projectId, "voiceBatchJob", updatedJob);
  return { done: isDone, job: updatedJob };
}

/**
 * Executes durable Social Media Metadata generation (cached in `production_publishing_packages`).
 */
export async function executeSocialMetadataDurableStep(params: {
  ownerId: string;
  projectId: string;
  productionRunId: string;
  useAiBrain: boolean;
  forceRegenerate: boolean;
}): Promise<{ ok: true; productionRunId: string; generationSource: string }> {
  const res = await ensureSocialMetadataForRun(params);
  return {
    ok: true,
    productionRunId: params.productionRunId,
    generationSource: res.socialMetadata.generationSource,
  };
}
