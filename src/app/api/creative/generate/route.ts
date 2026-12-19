import { NextResponse, type NextRequest } from "next/server";
import { SupabaseBrainRepository } from "@/lib/brain";
import {
  generateStoryRequestSchema,
  generateStructuredStoryBundle,
  SupabaseCreativeStore,
} from "@/lib/creative";
import { createSumopodAdapter, ProviderError } from "@/lib/providers";
import {
  runAutonomousDeepSeekResearch,
  type AutonomousResearchOutput,
} from "@/lib/research";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import {
  classifyStudioError,
  sanitizeStudioErrorText,
} from "@/lib/studio/error-classification";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { assertNoClientUserIdOverride } from "@/lib/voice";

export const maxDuration = 300;

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only Stage 2 Story & Storyboard Generation endpoint.
 * - `draft_template`: $0.00 deterministic blueprint derived strictly from project inputs.
 * - `live_deepseek`: invokes Sumopod DeepSeek V4.1 Flash ONLY when `confirmDeepSeekCall: true`.
 * Always persists Zod-validated script, scenes (4–12s), storyboards, environments,
 * isolated research sources, and series-scoped new characters (never modifying Neoz/Vara/Yuji).
 */
export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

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

  const parsed = generateStoryRequestSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues.map((i) => i.message).join("; "),
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    const store = new SupabaseCreativeStore();
    const project = await store.getProjectById(auth.ownerId, parsed.data.projectId);
    if (!project) {
      return NextResponse.json(
        { error: "Project not found for verified studio owner.", code: "NOT_FOUND" },
        { status: 404, headers: SECURITY_HEADERS }
      );
    }

    const adapter =
      parsed.data.executionMode === "live_deepseek" ? createSumopodAdapter() : null;

    // Load previously persisted Stage 1 research_sources for this project so Stage 2 never drops them
    const persistedSources: Array<{
      title: string;
      sourceUrl: string;
      publisher?: string;
      summary?: string;
      keyFacts?: string[];
    }> = [];
    if (project.contentType === "informational") {
      const supabase = await createSupabaseServerClient();
      if (supabase) {
        const { data: srcRows } = await supabase
          .from("research_sources")
          .select("title, source_url, publisher, summary, key_facts")
          .eq("user_id", auth.ownerId)
          .eq("project_id", project.id)
          .order("created_at", { ascending: true })
          .limit(30);
        for (const row of (srcRows ?? []) as Array<Record<string, unknown>>) {
          if (typeof row.title === "string" && typeof row.source_url === "string") {
            persistedSources.push({
              title: row.title,
              sourceUrl: row.source_url,
              publisher: typeof row.publisher === "string" ? row.publisher : undefined,
              summary: typeof row.summary === "string" ? row.summary : undefined,
              keyFacts: Array.isArray(row.key_facts) ? row.key_facts.map(String) : undefined,
            });
          }
        }
      }
    }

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
    for (const src of [...persistedSources, ...(parsed.data.informationalSources ?? [])]) {
      mergedSourceMap.set(src.sourceUrl.trim().toLowerCase(), src);
    }

    // Autonomous DeepSeek Internet Research:
    // - Informational + live_deepseek: runs automatically (unless owner explicitly passed enableAutonomousResearch: false)
    // - Entertainment + live_deepseek: stays purely creative unless owner explicitly passes enableAutonomousResearch: true
    let autonomousResearch: AutonomousResearchOutput | null = null;
    let projectForStory = project;
    const shouldRunAutonomousResearch =
      parsed.data.executionMode === "live_deepseek" &&
      parsed.data.confirmDeepSeekCall === true &&
      ((project.contentType === "informational" &&
        parsed.data.enableAutonomousResearch !== false) ||
        parsed.data.enableAutonomousResearch === true);

    if (shouldRunAutonomousResearch && adapter) {
      autonomousResearch = await runAutonomousDeepSeekResearch(
        {
          topic: project.title,
          ideaPrompt: project.ideaPrompt,
          contentType: project.contentType,
          language: project.dialogueLanguage,
          informationalSelection: project.informationalSelection ?? null,
          forceResearch: parsed.data.enableAutonomousResearch === true,
        },
        { adapter }
      );

      if (autonomousResearch.researchPerformed) {
        for (const src of autonomousResearch.sources) {
          mergedSourceMap.set(src.sourceUrl.trim().toLowerCase(), {
            title: src.title,
            sourceUrl: src.sourceUrl,
            publisher: src.publisher,
            summary: src.summary,
            keyFacts: src.keyFacts,
            verified: src.verified,
          });
        }
        await store.persistAutonomousResearchResult({
          ownerId: auth.ownerId,
          project,
          research: autonomousResearch,
        });
        projectForStory = {
          ...project,
          researchRecord: autonomousResearch.researchRecord,
        };
      }
    }

    const mergedSources = [...mergedSourceMap.values()];

    // Hydrate Adaptive Persistent Memory, Knowledge Engine, and RAG index safely
    // (graceful no-op when optional additive Migration 000014 is not yet applied)
    const brainRepo = new SupabaseBrainRepository();
    const hydratedBrain = await brainRepo.hydrateBrainStores(auth.ownerId);

    const generated = await generateStructuredStoryBundle({
      project: projectForStory,
      executionMode: parsed.data.executionMode,
      brainMode:
        parsed.data.executionMode === "live_deepseek"
          ? "multi_stage_ai_brain"
          : undefined,
      confirmDeepSeekCall: parsed.data.confirmDeepSeekCall,
      revisionFeedback: parsed.data.revisionFeedback,
      verifiedSources: mergedSources.length > 0 ? mergedSources : undefined,
      autonomousResearch,
      deepseekAdapter: adapter,
      memoryStore: hydratedBrain.memoryStore,
      knowledgeEngine: hydratedBrain.knowledgeEngine,
      learningEngine: hydratedBrain.learningEngine,
    });

    const saved = await store.persistGeneratedStoryBundle({
      ownerId: auth.ownerId,
      project: projectForStory,
      story: generated.story,
      generationSource: generated.generationSource,
      deepseekMeta: generated.deepseekMeta,
    });

    if (hydratedBrain.schemaApplied) {
      if (generated.multiLayerEvaluation) {
        await brainRepo.persistEvaluation({
          ownerId: auth.ownerId,
          projectId: projectForStory.id,
          fixedModelId: generated.fixedModel.modelId,
          evaluation: generated.multiLayerEvaluation,
          resourceSummary: generated.resourceSummary ?? null,
        });
      }
      await brainRepo.persistDirtyBrainState({
        ownerId: auth.ownerId,
        memoryStore: hydratedBrain.memoryStore,
        knowledgeEngine: hydratedBrain.knowledgeEngine,
        contentType: projectForStory.contentType,
      });
    }

    const totalBilledCostUsd =
      Math.round(
        (generated.billedCostUsd +
          (autonomousResearch?.llmUsage.estimatedCostUsd ?? 0)) *
          1_000_000
      ) / 1_000_000;

    return NextResponse.json(
      {
        generated: true,
        generationSource: generated.generationSource,
        strippedOfficialSlugs: generated.strippedOfficialSlugs,
        billedCostUsd: totalBilledCostUsd,
        billedCostIdr: 0,
        autonomousResearch: autonomousResearch
          ? {
              researchPerformed: autonomousResearch.researchPerformed,
              usedSearxng: autonomousResearch.usedSearxng,
              searchBackendUsed: autonomousResearch.searchBackendUsed,
              queriesExecuted: autonomousResearch.queriesExecuted,
              pagesReadOk: autonomousResearch.pagesRead.filter((p) => p.ok).length,
              verifiedFactsCount: autonomousResearch.verifiedFacts.length,
              sourcesCount: autonomousResearch.sources.length,
              executiveSummary: autonomousResearch.executiveSummary,
              llmCostUsd: autonomousResearch.llmUsage.estimatedCostUsd,
            }
          : null,
        aiBrain: {
          brainMode:
            generated.generationSource === "deepseek"
              ? "multi_stage_ai_brain"
              : "draft_template_preview",
          fixedModel: {
            provider: generated.fixedModel.provider,
            modelId: generated.fixedModel.modelId,
            strategy: generated.fixedModel.strategy,
            automaticFallbackAllowed: generated.fixedModel.automaticFallbackAllowed,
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
          scriptValidation: generated.scriptValidation
            ? {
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
              }
            : null,
          brainTrace: generated.brainTrace
            ? {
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
                multiLayerCompositeScore: generated.brainTrace.multiLayerCompositeScore,
              }
            : null,
          multiLayerEvaluation: generated.multiLayerEvaluation
            ? {
                overallPassed: generated.multiLayerEvaluation.overallPassed,
                compositeScore: generated.multiLayerEvaluation.compositeScore,
                layer1Score: generated.multiLayerEvaluation.layers.deterministic.score,
                layer2Score: generated.multiLayerEvaluation.layers.reasoning.score,
                layer3Score: generated.multiLayerEvaluation.layers.creative.score,
              }
            : null,
          resourceSummary: generated.resourceSummary
            ? {
                policyName: generated.resourceSummary.policyName,
                totalInvocations: generated.resourceSummary.totalInvocations,
                totalTokens: generated.resourceSummary.totalTokens,
                totalEstimatedCostUsd: generated.resourceSummary.totalEstimatedCostUsd,
                totalDurationMs: generated.resourceSummary.totalDurationMs,
              }
            : null,
        },
        saved,
        story: generated.story,
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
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
          upstreamCode: err.upstreamCode ?? null,
          responseOrigin: err.responseOrigin ?? null,
        },
        { status, headers: SECURITY_HEADERS }
      );
    }
    const safeInternal = sanitizeStudioErrorText(
      err instanceof Error ? err.message : "Failed to generate creative story bundle."
    );
    return NextResponse.json(
      {
        error: safeInternal || "Failed to generate creative story bundle.",
        code: "UNKNOWN_ERROR",
        errorCategory: "server_internal_error",
        provider: "sumopod",
        modelId: "deepseek-v4-flash",
      },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
