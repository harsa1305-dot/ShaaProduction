import { z } from "zod";
import {
  buildInformationalDirectionPromptBlock,
  resolveInformationalSelectionFromRecord,
} from "@/lib/creative/informational-selection";
import {
  resolveEffectiveCastSelection,
  structuredStoryOutputSchema,
  type ProjectSummaryRecord,
  type SceneCharacterAssignment,
  type StructuredStoryOutput,
} from "@/lib/creative/types";
import {
  buildIdentityBiblePromptBlock,
  getRelationshipDynamicsForCast,
  isOfficialMascotSlug,
} from "@/lib/mascots/character-identity-bible";
import {
  getOfficialMascot,
  OFFICIAL_MASCOTS,
  type MascotSlug,
} from "@/lib/mascots/official-mascots";
import { enforceProjectCastDiscipline } from "@/lib/production/cinematography-pacing";
import { ProviderError } from "@/lib/providers/errors";
import {
  buildStudioSystemPrefix,
  compactSeriesContinuity,
  computeBrainStageMaxTokens,
  DEEPSEEK_OUTPUT_BUDGETS,
  type DeepSeekCompletionResult,
  type SumopodDeepSeekAdapter,
} from "@/lib/providers/sumopod-deepseek";
import type { AutonomousResearchOutput } from "@/lib/research/types";
import {
  CANONICAL_DIALOGUE_EMOTIONS,
  normalizeDialogueEmotion,
  normalizeInterruptionMode,
} from "@/lib/voice/expressive-cues";
import { buildIndonesianLocalizationPromptRules } from "@/lib/voice/localization";
import {
  AdaptiveMemoryStore,
  type ContextMemorySelection,
} from "./adaptive-memory";
import {
  resolveAdaptiveBrainStrategy,
  type ResolvedAdaptiveBrainStrategy,
} from "./adaptive-strategy";
import {
  SHAA_AI_BRAIN_IDENTITY,
  type BrainInternalModeId,
  type ShaaAiBrainIdentityManifest,
} from "./brain-identity";
import {
  analyzeProductionErrors,
  type ErrorPatternInsight,
  type ProductionEvaluationSignal,
} from "./continuous-improvement";
import {
  buildIntelligentDurationPlan,
  type IntelligentDurationPlan,
} from "./duration-planner";
import { reconcileSceneDurationsToTarget } from "./duration-intent-parser";
import {
  createFixedModelGuardedAdapter,
  resolveFixedBrainModelIdentity,
  type FixedBrainModelIdentity,
} from "./fixed-model-policy";
import {
  HybridLearningEngine,
  type RagRetrievalResult,
} from "./hybrid-learning-engine";
import { KnowledgeEngine } from "./knowledge-engine";
import {
  runMultiLayerEvaluation,
  type MultiLayerEvaluationReport,
  type OwnerFeedbackInput,
  type RenderedMediaProbeInput,
} from "./multi-layer-evaluator";
import {
  enforcePermanentStyleLockOnStory,
  resolvePermanentStyleLockForProject,
  validatePermanentAnimeStyleLock,
  type PermanentAnimeStyleLock,
  type StyleLockValidationReport,
} from "./permanent-style-lock";
import {
  BrainResourceLedger,
  computeAnalysisFingerprint,
  type MaximumIntelligencePolicyConfig,
  type ResourceLedgerSummary,
} from "./resource-policy";
import {
  assessRiskAdaptiveResearchPlan,
  type RiskAdaptiveResearchPlan,
} from "./risk-adaptive-research";
import {
  evaluateStoryOutputRules,
  type RuleEngineReport,
} from "./rule-engine";
import {
  validateScriptQualityBeforeStoryboard,
  type DraftedScriptSceneInput,
  type ScriptQualityValidationReport,
} from "./script-quality-validator";
import {
  evaluateStrictDuration,
  type StrictDurationEvaluation,
} from "./strict-duration-engine";

// ============================================================================
// Compact Inline JSON Schema Contracts (Eliminates Schema-Guessing Reasoning Bloat)
// ============================================================================

const PLAN_JSON_CONTRACT =
  'REQUIRED JSON SCHEMA: {"understanding":{"goal":"str","topic":"str","targetAudience":"str","contentType":"entertainment|informational","narrativeTone":"str"},"researchSeparation":{"researchNeeded":bool,"verifiedFacts":["str"],"assumptions":["str"],"unverifiedPoints":["str"]},"reasoning":{"coreThesis":"str","keyTakeaways":["str"],"causalChain":["str"],"deliveryOrder":["str"],"conclusionSummary":"str"},"narrativePlan":{"hookSummary":"str","bodyChapters":["str"],"closingSummary":"str","sceneBlueprints":[{"sceneNumber":1,"section":"hook|main_body|closing","allocatedSeconds":6,"beatObjective":"str","keyPointDelivered":"str","environmentIdea":"str"}]}}';

const SCRIPT_DRAFT_JSON_CONTRACT =
  'REQUIRED JSON SCHEMA: {"scenes":[{"sceneNumber":1,"title":"str","section":"hook|main_body|closing","allocatedSeconds":6,"beatObjective":"str","actionBeatSeconds":1.0,"dialogueLines":[{"id":"s1_l1","speakerSlug":"neoz","speakerName":"Neoz","text":"str","emotion":"calm","pauseBeforeMs":200,"pauseAfterMs":200,"interruptionMode":"none"}]}]}';

const CRITIQUE_JSON_CONTRACT =
  'REQUIRED JSON SCHEMA: {"logicScore":0,"accuracyScore":0,"relevanceScore":0,"naturalnessScore":0,"isApproved":true,"durationAssessment":"optimal|too_long|too_short","issuesFound":[{"category":"logic|accuracy|relevance|repetition|completeness|duration|naturalness","severity":"blocking|warning","sceneNumber":1,"description":"str","fixInstruction":"str"}],"summary":"str"}';

const STORY_OUTPUT_JSON_CONTRACT =
  'REQUIRED JSON SCHEMA: {"title":"str","synopsis":"str","hook":"str","storyOutline":"str","conflict":"str","plotTwist":"str","climax":"str","ending":"str","researchSources":[{"title":"str","sourceUrl":"https://...","publisher":"str","summary":"str","keyFacts":["str"],"verified":true}],"newCharacters":[],"environments":[{"name":"str","architectureSpec":"str","layoutSpec":"str","propsSpec":"str","lightingSpec":"str","colorPalette":"str","cameraOrientationRules":"str"}],"scenes":[{"sceneNumber":1,"title":"str","durationSeconds":6,"environmentName":"str","promptVisual":"str","cameraDirection":"str","actingDirection":{"expression":"str","posture":"str","pacing":"str"},"dialogueLines":[{"id":"s1_l1","speakerSlug":"neoz","speakerName":"Neoz","text":"str","emotion":"calm","startSec":0.2,"endSec":5.2,"faceSafeZone":"bottom_safe","pauseBeforeMs":200,"pauseAfterMs":200,"interruptionMode":"none"}],"audioDirection":{"mood":"str","bgmCue":"str","sfxCues":["str"],"ambientCue":"str","nativeAudioEnabled":true},"subtitleDirection":{"position":"bottom_safe","speakerStyled":false,"notes":"Subtitles disabled by default"},"continuityNotes":"str","characterSlugs":["neoz"],"characterAssignments":[{"characterSlug":"neoz","role":"lead","actingNotes":"str","interactionNotes":"str"}],"inputMode":"images|input_reference","storyboards":[{"panelOrder":1,"shotType":"str","framingNotes":"str","actionDescription":"str"}]}]}';

const CONCISE_REASONING_JSON_REMINDER =
  "OUTPUT EFFICIENCY RULE: Keep internal chain-of-thought concise and purposeful so output budget is never exhausted, then emit ONLY one complete valid minified JSON object with zero markdown fences or trailing commentary.";

export const BRAIN_STAGE_OUTPUT_BUDGETS = {
  plan: (sceneCount: number) =>
    computeBrainStageMaxTokens({
      baseJsonTokens: 2_048,
      perSceneTokens: 120,
      sceneCount,
      reasoningHeadroom: DEEPSEEK_OUTPUT_BUDGETS.brainStageReasoningHeadroomTokens,
      maxCeiling: 16_384,
    }),
  writeOrRevise: (sceneCount: number) =>
    computeBrainStageMaxTokens({
      baseJsonTokens: 2_048,
      perSceneTokens: 180,
      sceneCount,
      reasoningHeadroom: DEEPSEEK_OUTPUT_BUDGETS.brainStageReasoningHeadroomTokens,
      maxCeiling: 20_480,
    }),
  critique: (sceneCount: number) =>
    computeBrainStageMaxTokens({
      baseJsonTokens: 1_536,
      perSceneTokens: 40,
      sceneCount,
      reasoningHeadroom: 3_584,
      maxCeiling: 8_192,
    }),
  directOrRepair: (sceneCount: number) =>
    computeBrainStageMaxTokens({
      baseJsonTokens: 3_072,
      perSceneTokens: 320,
      sceneCount,
      reasoningHeadroom: 5_120,
      maxCeiling: 24_576,
    }),
} as const;

// ============================================================================
// Structured Schemas for Intermediate AI Brain Reasoning Stages (1..7)
// ============================================================================

export const brainUnderstandReasonPlanSchema = z.object({
  understanding: z.object({
    goal: z.string().min(4).max(320),
    topic: z.string().min(2).max(200),
    targetAudience: z.string().min(3).max(240),
    contentType: z.enum(["entertainment", "informational"]),
    narrativeTone: z.string().min(3).max(200),
  }),
  researchSeparation: z.object({
    researchNeeded: z.boolean(),
    verifiedFacts: z.array(z.string().min(3).max(320)).max(20).default([]),
    assumptions: z.array(z.string().min(3).max(280)).max(12).default([]),
    unverifiedPoints: z.array(z.string().min(3).max(280)).max(12).default([]),
  }),
  reasoning: z.object({
    coreThesis: z.string().min(6).max(360),
    keyTakeaways: z.array(z.string().min(4).max(260)).min(1).max(12),
    causalChain: z.array(z.string().min(4).max(260)).min(1).max(12),
    deliveryOrder: z.array(z.string().min(3).max(220)).min(2).max(16),
    conclusionSummary: z.string().min(6).max(340),
  }),
  narrativePlan: z.object({
    hookSummary: z.string().min(5).max(300),
    bodyChapters: z.array(z.string().min(4).max(260)).min(1).max(12),
    closingSummary: z.string().min(5).max(300),
    sceneBlueprints: z
      .array(
        z.object({
          sceneNumber: z.number().int().min(1).max(120),
          section: z.enum(["hook", "main_body", "closing"]),
          allocatedSeconds: z.number().int().min(4).max(12),
          beatObjective: z.string().min(6).max(280),
          keyPointDelivered: z.string().min(4).max(260),
          environmentIdea: z.string().min(3).max(180),
        })
      )
      .min(2)
      .max(120),
  }),
});

export type BrainUnderstandReasonPlan = z.infer<
  typeof brainUnderstandReasonPlanSchema
>;

export const brainScriptDraftSchema = z.object({
  scenes: z
    .array(
      z.object({
        sceneNumber: z.number().int().min(1).max(120),
        title: z.string().min(2).max(160),
        section: z.enum(["hook", "main_body", "closing"]),
        allocatedSeconds: z.number().int().min(4).max(12),
        beatObjective: z.string().min(6).max(280),
        actionBeatSeconds: z.number().min(0.2).max(8).optional(),
        dialogueLines: z
          .array(
            z.object({
              id: z.string().min(1).max(64),
              speakerSlug: z.string().min(1).max(64),
              speakerName: z.string().min(1).max(80),
              text: z.string().min(2).max(400),
              emotion: z.string().min(1).max(40).default("neutral"),
              pauseBeforeMs: z.number().int().min(0).max(5000).optional(),
              pauseAfterMs: z.number().int().min(0).max(5000).optional(),
              interruptionMode: z
                .enum(["none", "tight_turn", "overlap_interrupt"])
                .optional(),
            })
          )
          .min(0)
          .max(6),
      })
    )
    .min(1)
    .max(120),
});

export type BrainScriptDraft = z.infer<typeof brainScriptDraftSchema>;

export const brainSelfCritiqueSchema = z.object({
  logicScore: z.number().min(0).max(100),
  accuracyScore: z.number().min(0).max(100),
  relevanceScore: z.number().min(0).max(100),
  naturalnessScore: z.number().min(0).max(100),
  isApproved: z.boolean(),
  durationAssessment: z.enum(["optimal", "too_long", "too_short"]),
  issuesFound: z
    .array(
      z.object({
        category: z.enum([
          "logic",
          "accuracy",
          "relevance",
          "repetition",
          "completeness",
          "duration",
          "naturalness",
        ]),
        severity: z.enum(["blocking", "warning"]),
        sceneNumber: z.number().int().min(1).max(120).optional(),
        description: z.string().min(4).max(280),
        fixInstruction: z.string().min(4).max(280),
      })
    )
    .max(16)
    .default([]),
  summary: z.string().min(4).max(400),
});

export type BrainSelfCritique = z.infer<typeof brainSelfCritiqueSchema>;

// ============================================================================
// Public Types & Trace Structure
// ============================================================================

export type BrainStageName =
  | "understand_research_reason_plan"
  | "write_script"
  | "critique_script"
  | "revise_script"
  | "direct_storyboard"
  | "repair_style_lock";

export interface BrainStageExecutionRecord {
  mode: BrainInternalModeId;
  stage: BrainStageName;
  attempt: number;
  durationMs: number;
  promptTokens: number;
  cachedPromptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
  outcome: "passed" | "needs_revision" | "repaired" | "failed";
  summary: string;
}

export interface ShaaAiBrainTrace {
  brainVersion: "shaa-ai-brain.v2";
  modesInvoked: BrainInternalModeId[];
  stagesExecuted: BrainStageExecutionRecord[];
  revisionPassesUsed: number;
  styleRepairPassesUsed: number;
  plan: BrainUnderstandReasonPlan;
  initialScriptScore: number;
  finalScriptScore: number;
  finalSelfCritique: BrainSelfCritique;
  preStoryboardGatePassed: boolean;
  styleLockPassed: boolean;
  ruleEnginePassed: boolean;
  multiLayerCompositeScore: number;
}

export interface RunDeepSeekAiBrainInput {
  project: ProjectSummaryRecord;
  deepseekAdapter: Pick<SumopodDeepSeekAdapter, "createStructuredJsonCompletion">;
  previousEpisodeSummaries?: string[];
  revisionFeedback?: string;
  verifiedSources?: Array<{
    title: string;
    sourceUrl: string;
    publisher?: string;
    summary?: string;
    keyFacts?: string[];
    verified?: boolean;
  }>;
  autonomousResearch?: AutonomousResearchOutput | null;
  /** Optional persistent Adaptive Memory store for owner preferences, production, knowledge & learning context. */
  memoryStore?: AdaptiveMemoryStore;
  /** Optional structured Knowledge Engine for verified fact ingestion & conflict-aware retrieval. */
  knowledgeEngine?: KnowledgeEngine;
  /** Optional Hybrid Learning RAG engine for validated context enrichment. */
  learningEngine?: HybridLearningEngine;
  /** Optional Maximum Intelligence resource policy overrides (never mutates global spending policy). */
  resourcePolicy?: Partial<MaximumIntelligencePolicyConfig>;
  /** Explicit owner authorization flag for live LLM resource usage (default true when invoked by confirmed route). */
  ownerAuthorizationConfirmed?: boolean;
  /** Optional Layer 4 Owner Feedback and final rendered media probe for post-production evaluation. */
  ownerFeedback?: OwnerFeedbackInput | null;
  renderedMediaProbe?: RenderedMediaProbeInput | null;
  /** Maximum automatic script rewrite passes when Critique/Validator detects defects (default 2). */
  maxRevisionPasses?: number;
  /** Maximum automatic storyboard style-repair passes if Style Lock detects blocking drift (default 1). */
  maxStyleRepairPasses?: number;
  /** Fail closed before storyboard if Script Quality Validator still fails blocking checks (default true). */
  failClosedOnScriptGate?: boolean;
  /** Fail closed if Permanent Anime Style Lock still reports blocking drift after repair (default true). */
  failClosedOnStyleLock?: boolean;
}

export interface RunDeepSeekAiBrainResult {
  identity: ShaaAiBrainIdentityManifest;
  fixedModel: FixedBrainModelIdentity;
  story: StructuredStoryOutput;
  strippedOfficialSlugs: string[];
  styleLock: PermanentAnimeStyleLock;
  styleValidation: StyleLockValidationReport;
  durationPlan: IntelligentDurationPlan;
  strictDuration: StrictDurationEvaluation;
  scriptValidation: ScriptQualityValidationReport;
  adaptiveStrategy: ResolvedAdaptiveBrainStrategy;
  researchPlan: RiskAdaptiveResearchPlan;
  ruleReport: RuleEngineReport;
  multiLayerEvaluation: MultiLayerEvaluationReport;
  resourceSummary: ResourceLedgerSummary;
  ragContextUsed: RagRetrievalResult;
  memoryContextUsed: ContextMemorySelection;
  learningLessonsCaptured: ErrorPatternInsight[];
  brainTrace: ShaaAiBrainTrace;
  deepseekMeta: DeepSeekCompletionResult;
  billedCostUsd: number;
}

// ============================================================================
// Internal Helpers
// ============================================================================

const OFFICIAL_SLUGS = new Set<string>(OFFICIAL_MASCOTS.map((m) => m.slug));

function displayNameForSlug(slug: string): string {
  const norm = slug.trim().toLowerCase();
  if (isOfficialMascotSlug(norm)) return getOfficialMascot(norm).name;
  return norm
    .split(/[_-]+/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ");
}

function buildCastContextBlock(project: ProjectSummaryRecord): {
  allowedSlugs: string[];
  presenterSlugs: MascotSlug[];
  narratorSlug: MascotSlug | null;
  castBlock: string;
  dynamicsBlock: string;
  localizationBlock: string;
} {
  const { presenterSlugs, mainCastSlugs } = resolveEffectiveCastSelection({
    presenterSlug: project.presenterSlug,
    presenterSlugs: project.presenterSlugs,
    mainCastSlugs: project.mainCastSlugs,
  });
  const narratorSlug =
    project.narratorSlug && isOfficialMascotSlug(project.narratorSlug)
      ? project.narratorSlug
      : null;
  const allowedSlugs = [
    ...new Set([
      ...presenterSlugs,
      ...(narratorSlug ? [narratorSlug] : []),
      ...mainCastSlugs,
    ]),
  ];

  const castBlock = allowedSlugs
    .map((slug) => {
      if (isOfficialMascotSlug(slug)) {
        const isPres = presenterSlugs.includes(slug);
        const roleTag =
          isPres && mainCastSlugs.includes(slug)
            ? "Presenter + Main Cast (Official Locked Mascot)"
            : isPres
              ? "Presenter Host (Official Locked Mascot)"
              : "Main Cast (Official Locked Mascot)";
        return buildIdentityBiblePromptBlock(slug, roleTag, project.dialogueLanguage);
      }
      return `- ${displayNameForSlug(slug)} (slug: '${slug}', Custom Cast)`;
    })
    .join("\n");

  const dynamics = getRelationshipDynamicsForCast(allowedSlugs, "en");
  const displayNames = allowedSlugs.map(displayNameForSlug);
  const localization = buildIndonesianLocalizationPromptRules(
    project.dialogueLanguage,
    displayNames
  );

  return {
    allowedSlugs,
    presenterSlugs,
    narratorSlug,
    castBlock,
    dynamicsBlock: dynamics.join(" | "),
    localizationBlock: localization,
  };
}

function buildResearchContextSummary(params: {
  verifiedSources?: RunDeepSeekAiBrainInput["verifiedSources"];
  autonomousResearch?: AutonomousResearchOutput | null;
}): string {
  const lines: string[] = [];

  if (params.autonomousResearch?.researchPerformed) {
    lines.push(
      `AUTONOMOUS RESEARCH BRIEF (${params.autonomousResearch.verifiedFacts.length} verified facts across ${params.autonomousResearch.sources.length} sources):`
    );
    if (params.autonomousResearch.executiveSummary) {
      lines.push(`Executive Summary: ${params.autonomousResearch.executiveSummary}`);
    }
    if (params.autonomousResearch.verifiedFacts.length > 0) {
      lines.push("VERIFIED FACTS:");
      for (const f of params.autonomousResearch.verifiedFacts.slice(0, 12)) {
        const srcHint =
          f.supportingUrls.length > 0 ? f.supportingUrls[0] : f.verificationNote;
        lines.push(`- ${f.claim} [Confidence: ${f.confidence} | Evidence: ${srcHint}]`);
      }
    }
    if (params.autonomousResearch.conflictingOrUncertainPoints.length > 0) {
      lines.push("UNVERIFIED / UNCERTAIN POINTS (NEVER present as confirmed fact):");
      for (const u of params.autonomousResearch.conflictingOrUncertainPoints.slice(0, 8)) {
        lines.push(`- ${u}`);
      }
    }
  }

  if (params.verifiedSources && params.verifiedSources.length > 0) {
    lines.push("SUPPLIED REFERENCE SOURCES:");
    for (const src of params.verifiedSources.slice(0, 12)) {
      lines.push(
        `- ${src.title}${src.publisher ? ` (${src.publisher})` : ""}: ${src.summary ?? ""} ${
          src.keyFacts && src.keyFacts.length > 0
            ? `Key facts: ${src.keyFacts.slice(0, 4).join("; ")}`
            : ""
        }`
      );
    }
  }

  return lines.length > 0
    ? lines.join("\n")
    : "No external research sources supplied. For informational topics, rely strictly on well-established knowledge and explicitly flag any uncertain details inside unverifiedPoints rather than fabricating dates, quotes, or statistics.";
}

function alignDraftSlotsWithDurationPlan(
  draft: BrainScriptDraft,
  plan: IntelligentDurationPlan
): DraftedScriptSceneInput[] {
  return draft.scenes.map((scene, idx) => {
    const slot = plan.sceneSlots[idx];
    const allocatedSeconds = slot
      ? slot.allocatedSeconds
      : Math.max(4, Math.min(12, Math.round(scene.allocatedSeconds)));
    return {
      sceneNumber: idx + 1,
      title: scene.title.trim(),
      section: slot ? slot.section : scene.section,
      allocatedSeconds,
      beatObjective: scene.beatObjective.trim(),
      actionBeatSeconds: scene.actionBeatSeconds,
      dialogueLines: scene.dialogueLines.map((line) => ({
        id: line.id,
        speakerSlug: line.speakerSlug.trim().toLowerCase(),
        speakerName: line.speakerName.trim(),
        text: line.text.trim(),
        pauseBeforeMs: line.pauseBeforeMs,
        pauseAfterMs: line.pauseAfterMs,
      })),
    };
  });
}

function normalizeAndSanitizeDirectedStory(params: {
  rawStory: StructuredStoryOutput;
  project: ProjectSummaryRecord;
  verifiedSources?: RunDeepSeekAiBrainInput["verifiedSources"];
  fallbackSlug: string;
}): {
  story: StructuredStoryOutput;
  strippedOfficialSlugs: string[];
} {
  const strippedOfficialSlugs: string[] = [];
  const allowedNewChars: StructuredStoryOutput["newCharacters"] = [];
  for (const ch of params.rawStory.newCharacters ?? []) {
    const norm = ch.slug.trim().toLowerCase();
    if (OFFICIAL_SLUGS.has(norm)) {
      strippedOfficialSlugs.push(norm);
    } else {
      allowedNewChars.push({ ...ch, slug: norm });
    }
  }

  const clampedScenes = params.rawStory.scenes.map((scene, idx) => {
    const dur = Math.max(4, Math.min(12, Math.round(scene.durationSeconds)));
    const safeDialogue = scene.dialogueLines.map((line) => {
      const start = Math.max(0, Math.min(dur - 0.5, line.startSec));
      const end = Math.max(start + 0.3, Math.min(dur, line.endSec));
      const normalizedEmotion = normalizeDialogueEmotion(line.emotion);
      const interruptionMode = normalizeInterruptionMode(line.interruptionMode);
      const pauseBeforeMs =
        typeof line.pauseBeforeMs === "number" && Number.isFinite(line.pauseBeforeMs)
          ? Math.max(0, Math.min(5000, Math.round(line.pauseBeforeMs)))
          : undefined;
      const pauseAfterMs =
        typeof line.pauseAfterMs === "number" && Number.isFinite(line.pauseAfterMs)
          ? Math.max(0, Math.min(5000, Math.round(line.pauseAfterMs)))
          : undefined;
      return {
        ...line,
        speakerSlug: line.speakerSlug.trim().toLowerCase(),
        startSec: Math.round(start * 100) / 100,
        endSec: Math.round(end * 100) / 100,
        emotion: normalizedEmotion.canonicalEmotion,
        interruptionMode,
        ...(pauseBeforeMs !== undefined ? { pauseBeforeMs } : {}),
        ...(pauseAfterMs !== undefined ? { pauseAfterMs } : {}),
      };
    });

    const normalizedSlugs = [
      ...new Set(
        scene.characterSlugs.map((s) => s.trim().toLowerCase()).filter(Boolean)
      ),
    ];
    const assignments: SceneCharacterAssignment[] =
      scene.characterAssignments && scene.characterAssignments.length > 0
        ? scene.characterAssignments.map((a) => ({
            ...a,
            characterSlug: a.characterSlug.trim().toLowerCase(),
          }))
        : normalizedSlugs.map((slug, sIdx) => ({
            characterSlug: slug,
            role: sIdx === 0 ? "lead" : "supporting",
            actingNotes: scene.actingDirection.expression,
            interactionNotes:
              normalizedSlugs.length > 1
                ? `Interacts naturally with ${normalizedSlugs
                    .filter((o) => o !== slug)
                    .map(displayNameForSlug)
                    .join(", ")}`
                : "Solo focus beat",
          }));

    return {
      ...scene,
      sceneNumber: idx + 1,
      durationSeconds: dur,
      characterSlugs:
        normalizedSlugs.length > 0 ? normalizedSlugs : [params.fallbackSlug],
      characterAssignments: assignments,
      dialogueLines: safeDialogue,
    };
  });

  const reconciled = reconcileSceneDurationsToTarget(
    clampedScenes,
    params.project.targetDurationSeconds,
    { minClipSeconds: 4, maxClipSeconds: 12 }
  );

  const mergedSources =
    params.rawStory.researchSources.length > 0
      ? params.rawStory.researchSources
      : (params.verifiedSources ?? []).map((s) => ({
          title: s.title,
          sourceUrl: s.sourceUrl,
          publisher: s.publisher ?? "",
          summary: s.summary || `Verified source for ${params.project.title}`,
          keyFacts: s.keyFacts ?? [],
          verified: s.verified ?? true,
        }));

  const baseStory: StructuredStoryOutput = {
    ...params.rawStory,
    newCharacters: allowedNewChars,
    researchSources: mergedSources,
    scenes: reconciled.scenes,
  };

  const safeMainCast = Array.isArray(params.project.mainCastSlugs)
    ? params.project.mainCastSlugs
    : [];
  const enforcedCast =
    safeMainCast.length > 0 ||
    params.project.presenterSlug ||
    (params.project.presenterSlugs && params.project.presenterSlugs.length > 0)
      ? enforceProjectCastDiscipline(baseStory, {
          presenterSlug: params.project.presenterSlug,
          presenterSlugs: params.project.presenterSlugs ?? null,
          narratorSlug: params.project.narratorSlug ?? null,
          mainCastSlugs: safeMainCast,
        }).story
      : baseStory;

  return {
    story: enforcedCast,
    strippedOfficialSlugs,
  };
}

function aggregateDeepSeekMetas(
  metas: DeepSeekCompletionResult[]
): DeepSeekCompletionResult {
  const first = metas[0];
  let promptTokens = 0;
  let cachedPromptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let estimatedCostUsd = 0;
  let durationMs = 0;

  for (const m of metas) {
    promptTokens += m.usage.promptTokens;
    cachedPromptTokens += m.usage.cachedPromptTokens;
    completionTokens += m.usage.completionTokens;
    totalTokens += m.usage.totalTokens;
    estimatedCostUsd += m.usage.estimatedCostUsd;
    durationMs += m.durationMs;
  }

  const last = metas[metas.length - 1];
  return {
    id: first?.id ?? "shaa-ai-brain-run",
    model: first?.model ?? "deepseek-v4-flash",
    content: last?.content ?? "{}",
    reasoningContent: last?.reasoningContent ?? null,
    toolCalls: [],
    finishReason: last?.finishReason ?? "stop",
    durationMs,
    usage: {
      promptTokens,
      cachedPromptTokens,
      completionTokens,
      totalTokens,
      estimatedCostUsd: Math.round(estimatedCostUsd * 1_000_000) / 1_000_000,
    },
  };
}

// ============================================================================
// Primary 8-Stage DeepSeek AI Brain Orchestrator
// ============================================================================

/**
 * Executes the complete 8-Stage SHAA AI Brain powered by Sumopod DeepSeek:
 *   1. Understand   -> parse topic, goal, audience, content type, duration
 *   2. Research     -> ground in autonomous/verified sources & separate facts vs assumptions vs unverified
 *   3. Reason       -> establish core thesis, key takeaways, causal chain, delivery order, conclusion
 *   4. Plan         -> construct adaptive narrative plan aligned to exact Intelligent Duration Plan slots
 *   5. Write        -> draft natural spoken script fitting target duration (ZERO forced TTS speed-up)
 *   6. Critique     -> run BOTH DeepSeek structured self-critique AND 8-check deterministic validator
 *   7. Revise       -> automatically rewrite tightly when Critique or Validator flags defects (bounded)
 *   [HARD PRE-STORYBOARD GATE] -> blocks broken/bloated/off-duration scripts before storyboard
 *   8. Direct       -> direct full 2D anime storyboard, camera, acting & visuals strictly under
 *                      Permanent Anime Style Lock (Violet Evergarden vs Attack on Titan)
 *   [HARD STYLE LOCK GATE]     -> validates style/character/color/continuity drift & repairs if needed
 */
export async function runDeepSeekAiBrain(
  input: RunDeepSeekAiBrainInput
): Promise<RunDeepSeekAiBrainResult> {
  const { project } = input;

  // Enforce Fixed Model Strategy (ZERO automatic model switching or fallback!)
  const fixedModel = resolveFixedBrainModelIdentity();
  const deepseekAdapter = createFixedModelGuardedAdapter(
    input.deepseekAdapter,
    fixedModel
  );

  // Enforce Maximum Intelligence Resource Policy (finite loop bounds + duplicate prevention + telemetry)
  const resourceLedger = new BrainResourceLedger({
    ownerAuthorizationConfirmed: input.ownerAuthorizationConfirmed !== false,
    config: {
      ...(input.resourcePolicy ?? {}),
      maxRevisionPasses:
        input.maxRevisionPasses ?? input.resourcePolicy?.maxRevisionPasses ?? 2,
      maxStyleRepairPasses:
        input.maxStyleRepairPasses ?? input.resourcePolicy?.maxStyleRepairPasses ?? 1,
    },
  });

  const maxRevisionPasses = resourceLedger.policy.maxRevisionPasses;
  const maxStyleRepairPasses = resourceLedger.policy.maxStyleRepairPasses;
  const failClosedOnScriptGate = input.failClosedOnScriptGate !== false;
  const failClosedOnStyleLock = input.failClosedOnStyleLock !== false;

  const memoryStore = input.memoryStore ?? new AdaptiveMemoryStore();
  const knowledgeEngine = input.knowledgeEngine ?? new KnowledgeEngine();
  const learningEngine = input.learningEngine ?? new HybridLearningEngine();

  // Mode 1 (Research Mode): ingest verified autonomous research into Knowledge Engine & compute Risk-Adaptive plan
  if (input.autonomousResearch?.researchPerformed) {
    knowledgeEngine.ingestFromAutonomousResearch(input.autonomousResearch, project.id);
  }
  const researchPlan = assessRiskAdaptiveResearchPlan({
    topic: project.title,
    ideaPrompt: project.ideaPrompt,
    contentType: project.contentType,
    targetDurationSeconds: project.targetDurationSeconds,
    informationalSelection: project.informationalSelection ?? null,
    knowledgeEngine,
  });

  // Retrieve strictly context-window-budgeted Adaptive Persistent Memory & RAG Knowledge
  const topicQuery = `${project.title} ${project.ideaPrompt} ${project.genres.join(" ")}`;
  const memoryContextUsed = memoryStore.selectRelevantForContext({
    query: topicQuery,
    projectId: project.id,
    entitySlugs: [
      ...(project.presenterSlugs ?? []),
      ...(project.mainCastSlugs ?? []),
    ],
    maxTokenBudget: 650,
    limit: 6,
  });
  const ragContextUsed = learningEngine.retrieve(topicQuery, {
    contentType: project.contentType,
    maxTokenBudget: 750,
    limit: 5,
  });

  // Stage 0: Deterministic Single-Source-of-Truth Locks & Strategy
  const styleLock = resolvePermanentStyleLockForProject(project);
  const adaptiveStrategy = resolveAdaptiveBrainStrategy(project);
  const durationPlan = buildIntelligentDurationPlan({
    targetDurationSeconds: project.targetDurationSeconds,
    language: project.dialogueLanguage,
    contentType: project.contentType,
    ideaPrompt: project.ideaPrompt,
    verifiedFactCount: input.autonomousResearch?.verifiedFacts.length ?? 0,
  });

  const castCtx = buildCastContextBlock(project);
  const fallbackSlug = castCtx.allowedSlugs[0] ?? "neoz";
  const researchContext = buildResearchContextSummary({
    verifiedSources: input.verifiedSources,
    autonomousResearch: input.autonomousResearch,
  });

  const effectiveInfoSelection =
    project.contentType === "informational"
      ? project.informationalSelection ??
        resolveInformationalSelectionFromRecord({
          contentType: "informational",
          informationalCategory: project.informationalCategory ?? null,
          presentationStyle: project.presentationStyle ?? null,
          genres: project.genres,
        })
      : null;

  const continuity = compactSeriesContinuity({
    seriesTitle: project.seriesTitle ?? project.title,
    genres: project.genres,
    endingType: project.endingType,
    dialogueLanguage: project.dialogueLanguage,
    previousEpisodeSummaries: input.previousEpisodeSummaries ?? [],
  });

  const systemPrefix = buildStudioSystemPrefix(
    "Execute the SHAA AI Brain single-central-intelligence 6-mode workflow (Research -> Reasoning -> Writing -> Critic -> Director -> Learning) obeying Fixed Model Policy, Permanent Anime Style Lock, Strict Duration Engine, and deterministic Rule Engine constraints."
  );
  const collectedMetas: DeepSeekCompletionResult[] = [];
  const stagesExecuted: BrainStageExecutionRecord[] = [];
  const modesInvokedSet = new Set<BrainInternalModeId>(["research"]);

  const invokeBrainMode = async <T>(params: {
    mode: BrainInternalModeId;
    stage: BrainStageName;
    attempt: number;
    prompt: string;
    temperature: number;
    maxTokens: number;
    timeoutMs: number;
    schema: z.ZodType<T>;
  }): Promise<{ data: T; meta: DeepSeekCompletionResult; fingerprint: string }> => {
    const fingerprint = computeAnalysisFingerprint(
      params.mode,
      params.stage,
      `${params.attempt}::${params.prompt}`
    );
    resourceLedger.assertCanExecuteStep({
      mode: params.mode,
      stage: params.stage,
      analysisFingerprint: fingerprint,
    });
    modesInvokedSet.add(params.mode);
    const res = await deepseekAdapter.createStructuredJsonCompletion(
      {
        messages: [
          { role: "system", content: systemPrefix },
          { role: "user", content: params.prompt },
        ],
        temperature: params.temperature,
        maxTokens: params.maxTokens,
        maxTruncationRetries: DEEPSEEK_OUTPUT_BUDGETS.maxTruncationRecoveryRetries,
        timeoutMs: params.timeoutMs,
      },
      params.schema
    );
    resourceLedger.recordUsage({
      mode: params.mode,
      stage: params.stage,
      attempt: params.attempt,
      modelId: res.meta.model || fixedModel.modelId,
      promptTokens: res.meta.usage.promptTokens,
      cachedPromptTokens: res.meta.usage.cachedPromptTokens,
      completionTokens: res.meta.usage.completionTokens,
      totalTokens: res.meta.usage.totalTokens,
      estimatedCostUsd: res.meta.usage.estimatedCostUsd,
      actualCostUsd: null,
      durationMs: res.meta.durationMs,
      analysisFingerprint: fingerprint,
    });
    return { ...res, fingerprint };
  };

  const recordStage = (
    mode: BrainInternalModeId,
    stage: BrainStageName,
    attempt: number,
    meta: DeepSeekCompletionResult,
    outcome: BrainStageExecutionRecord["outcome"],
    summary: string
  ) => {
    collectedMetas.push(meta);
    stagesExecuted.push({
      mode,
      stage,
      attempt,
      durationMs: meta.durationMs,
      promptTokens: meta.usage.promptTokens,
      cachedPromptTokens: meta.usage.cachedPromptTokens,
      completionTokens: meta.usage.completionTokens,
      estimatedCostUsd: meta.usage.estimatedCostUsd,
      outcome,
      summary,
    });
  };

  // ==========================================================================
  // STAGES 1–4: UNDERSTAND -> RESEARCH -> REASON -> PLAN
  // ==========================================================================
  const compactSceneSlots = durationPlan.sceneSlots
    .map(
      (s) =>
        `S${s.sceneNumber}[${s.section},${s.allocatedSeconds}s,${s.minWords}-${s.maxWords}w,max${s.maxDialogueLines}L]`
    )
    .join(" | ");

  const planPrompt = [
    "STAGE 1-4 (SHAA AI BRAIN: CREATIVE DIRECTOR + STORY WRITER + PRODUCTION DIRECTOR — UNDERSTAND -> RESEARCH -> REASON -> PLAN)",
    "Act as Creative Director, Story Writer, and Production Director. Do NOT write full dialogue or storyboards yet.",
    `PRODUCTION QUANTITY & DURATION INTENT: outputMode=${durationPlan.outputIntent.outputMode} | requestedFinalVideos=${durationPlan.outputIntent.requestedVideoCount} | targetDurationPerVideo=${project.targetDurationSeconds}s | scale=${durationPlan.outputIntent.creativeScaleProfile}. ${durationPlan.outputIntent.creativeScaleGuidance}`,
    "ORIGINALITY & ANTI-TEMPLATE RULE: Design the story concept organically FOR the requested duration from scratch (NEVER write a sprawling story and cut it, NEVER copy existing works or swap character names onto recycled plots, and NEVER force artificial twists/cliffhangers when the genre/concept calls for quiet atmosphere, humor, slice-of-life, or focused drama). Separate verifiedFacts, assumptions, and unverifiedPoints cleanly.",
    `PROJECT: Title="${project.title}" | Ep="${project.episodeTitle ?? project.title}" | Type=${project.contentType} | Platform=${project.platform} (${project.aspectRatio}) | Lang=${project.dialogueLanguage} | Target=${project.targetDurationSeconds}s | Ending=${project.endingType}`,
    `OWNER IDEA: ${project.ideaPrompt.trim()}`,
    input.revisionFeedback
      ? `OWNER REVISION FEEDBACK: ${input.revisionFeedback.trim()}`
      : "",
    effectiveInfoSelection
      ? buildInformationalDirectionPromptBlock(effectiveInfoSelection)
      : "",
    `ADAPTIVE STRATEGY (${adaptiveStrategy.strategyFingerprint}): Domain=${adaptiveStrategy.domainDirective.reasoningPattern} | Arc=${adaptiveStrategy.domainDirective.narrativeArcBlueprint} | Format=${adaptiveStrategy.formatDirective.reasoningPattern}`,
    `PERMANENT ANIME STYLE LOCK (${styleLock.referenceInspiration}): ${styleLock.copyrightSafetyRule}`,
    `DURATION CONTRACT (${durationPlan.sceneCount} internal scenes summing to ${project.targetDurationSeconds}s for 1 final video; recommended range ${durationPlan.recommendedSceneRange[0]}-${durationPlan.recommendedSceneRange[1]} scenes; ${durationPlan.totalTargetWordRange[0]}-${durationPlan.totalTargetWordRange[1]}w total, realism=${durationPlan.realism.status}): ${compactSceneSlots}`,
    `ACTIVE CAST (ONLY ALLOWED OFFICIAL MASCOTS: ${castCtx.allowedSlugs.join(", ")}):\n${castCtx.castBlock}\nDynamics: ${castCtx.dynamicsBlock}`,
    `RESEARCH (${researchPlan.depthTier}):\n${researchContext}`,
    memoryContextUsed.formattedMemoryBlock,
    ragContextUsed.formattedContextBlock,
    `CONTINUITY: ${continuity}`,
    PLAN_JSON_CONTRACT,
    CONCISE_REASONING_JSON_REMINDER,
  ]
    .filter(Boolean)
    .join("\n\n");

  const planRes = await invokeBrainMode({
    mode: "reasoning",
    stage: "understand_research_reason_plan",
    attempt: 1,
    prompt: planPrompt,
    temperature: 0.45,
    maxTokens: BRAIN_STAGE_OUTPUT_BUDGETS.plan(durationPlan.sceneCount),
    timeoutMs: 90_000,
    schema: brainUnderstandReasonPlanSchema,
  });
  const plan = planRes.data;
  recordStage(
    "reasoning",
    "understand_research_reason_plan",
    1,
    planRes.meta,
    "passed",
    `Planned ${plan.narrativePlan.sceneBlueprints.length} scenes | ${plan.reasoning.keyTakeaways.length} key takeaways | strategy=${adaptiveStrategy.strategyFingerprint}`
  );

  // ==========================================================================
  // STAGE 5: WRITE (Script strictly fitted to Duration Plan & Natural Cadence)
  // ==========================================================================
  const compactPlanForWriting = JSON.stringify({
    reasoning: plan.reasoning,
    narrativePlan: plan.narrativePlan,
  });
  const writePrompt = [
    "STAGE 5 (SHAA AI BRAIN: DIALOGUE WRITER & STORY WRITER)",
    `LANGUAGE: ${project.dialogueLanguage === "id" ? "Natural spoken Bahasa Indonesia" : "Natural spoken English"} | ALLOWED CAST: ${castCtx.allowedSlugs.join(", ")}`,
    castCtx.castBlock,
    `LOCALIZATION:\n${castCtx.localizationBlock}`,
    `APPROVED PLAN:\n${compactPlanForWriting}`,
    `DURATION BUDGETS (${durationPlan.totalTargetWordRange[0]}-${durationPlan.totalTargetWordRange[1]}w total @ ~${Math.round(durationPlan.speakingRate.naturalWordsPerSec * 60)} WPM — NEVER force sped-up speech): ${compactSceneSlots}`,
    `DIALOGUE & CREATIVE INTELLIGENCE RULES: 1) Every spoken line MUST serve a concrete narrative/emotional purpose, reflect each character's canonical persona (Neoz cold/mysterious/firm, Vara warm/gentle/mature/expressive, Yuji energetic/cheerful/playful; Neoz+Vara strictly platonic), and include authentic pauseBeforeMs/pauseAfterMs + reaction rhythm. 2) Visual-only scenes (dialogueLines: []) are ALLOWED whenever silent acting, pause, tension, or reveal communicates stronger than dialogue — NEVER force unnecessary talking in every scene. 3) Immediate compelling opening (ZERO greetings/channel intros). 4) Zero boilerplate/repetition. 5) Closing fulfills the concept/thesis organically. 6) Clean spoken text only (no URLs/markdown/SSML, <=30w/cue). 7) Emotions: ${CANONICAL_DIALOGUE_EMOTIONS.join(",")}.`,
    SCRIPT_DRAFT_JSON_CONTRACT,
    CONCISE_REASONING_JSON_REMINDER,
  ].join("\n\n");

  const writeRes = await invokeBrainMode({
    mode: "writing",
    stage: "write_script",
    attempt: 1,
    prompt: writePrompt,
    temperature: 0.6,
    maxTokens: BRAIN_STAGE_OUTPUT_BUDGETS.writeOrRevise(durationPlan.sceneCount),
    timeoutMs: 90_000,
    schema: brainScriptDraftSchema,
  });

  let currentDraft = writeRes.data;
  let alignedScenes = alignDraftSlotsWithDurationPlan(currentDraft, durationPlan);
  let scriptValidation = validateScriptQualityBeforeStoryboard({
    topicTitle: project.title,
    ideaPrompt: project.ideaPrompt,
    coreThesis: plan.reasoning.coreThesis,
    keyTakeaways: plan.reasoning.keyTakeaways,
    conclusionSummary: plan.reasoning.conclusionSummary,
    targetDurationSeconds: project.targetDurationSeconds,
    language: project.dialogueLanguage,
    contentType: project.contentType,
    scenes: alignedScenes,
  });
  const initialScriptScore = scriptValidation.overallScore;

  recordStage(
    "writing",
    "write_script",
    1,
    writeRes.meta,
    scriptValidation.passed ? "passed" : "needs_revision",
    `Initial draft: ${scriptValidation.durationEstimate.totalWords} words (~${scriptValidation.durationEstimate.totalEstimatedSeconds}s/${project.targetDurationSeconds}s), deterministic score=${scriptValidation.overallScore}/100`
  );

  // ==========================================================================
  // STAGE 6: CRITIQUE (NEVER blindly accept DeepSeek's first output!)
  // ==========================================================================
  const runSelfCritique = async (
    draft: BrainScriptDraft,
    validation: ScriptQualityValidationReport,
    attempt: number
  ): Promise<BrainSelfCritique> => {
    const compactDraftDigest = draft.scenes
      .map(
        (s) =>
          `S${s.sceneNumber}[${s.section},${s.allocatedSeconds}s] "${s.title}": ${s.dialogueLines
            .map((l) => `${l.speakerName}(${l.emotion}): "${l.text}"`)
            .join(" / ")}`
      )
      .join("\n");

    const critiquePrompt = [
      `STAGE 6 (SHAA AI BRAIN: EDITORIAL SELF-CRITIQUE — ATTEMPT ${attempt})`,
      "Audit strictly for: logic, accuracy vs verified facts, relevance, repetition, completeness, natural duration fit (NEVER speeding up speech), and spoken naturalness. Set `isApproved: false` if ANY blocking issue exists.",
      `THESIS: ${plan.reasoning.coreThesis} | TAKEAWAYS: ${plan.reasoning.keyTakeaways.join(" | ")} | VERIFIED FACTS: ${plan.researchSeparation.verifiedFacts.join(" | ") || "None"}`,
      `VALIDATOR: passed=${validation.passed}, score=${validation.overallScore}/100, est=${validation.durationEstimate.totalEstimatedSeconds}s/${validation.durationEstimate.targetDurationSeconds}s (${validation.durationEstimate.effectiveWordsPerMinute} WPM, ${validation.durationEstimate.totalWords}w, fit=${validation.durationEstimate.fitStatus}) | blocking=${validation.blockingIssues.join(" ; ") || "None"} | warnings=${validation.warnings.join(" ; ") || "None"}`,
      `SCRIPT:\n${compactDraftDigest}`,
      CRITIQUE_JSON_CONTRACT,
      CONCISE_REASONING_JSON_REMINDER,
    ].join("\n\n");

    const critiqueRes = await invokeBrainMode({
      mode: "critic",
      stage: "critique_script",
      attempt,
      prompt: critiquePrompt,
      temperature: 0.2,
      maxTokens: BRAIN_STAGE_OUTPUT_BUDGETS.critique(durationPlan.sceneCount),
      timeoutMs: 60_000,
      schema: brainSelfCritiqueSchema,
    });

    recordStage(
      "critic",
      "critique_script",
      attempt,
      critiqueRes.meta,
      critiqueRes.data.isApproved && validation.passed
        ? "passed"
        : "needs_revision",
      `Critique approved=${critiqueRes.data.isApproved} (logic=${critiqueRes.data.logicScore}, accuracy=${critiqueRes.data.accuracyScore}, natural=${critiqueRes.data.naturalnessScore}, issues=${critiqueRes.data.issuesFound.length})`
    );

    return critiqueRes.data;
  };

  let selfCritique = await runSelfCritique(currentDraft, scriptValidation, 1);

  // ==========================================================================
  // STAGE 7: REVISE LOOP (Automatic Bounded Rewrite Until Quality Gate Passes)
  // ==========================================================================
  let revisionPassesUsed = 0;

  while (
    (!scriptValidation.passed || !selfCritique.isApproved) &&
    revisionPassesUsed < maxRevisionPasses
  ) {
    revisionPassesUsed += 1;
    const combinedFixes = [
      ...scriptValidation.revisionInstructions,
      ...selfCritique.issuesFound.map(
        (iss) =>
          `[${iss.category}${iss.sceneNumber ? ` Scene ${iss.sceneNumber}` : ""}] ${iss.description} -> FIX: ${iss.fixInstruction}`
      ),
    ];

    const revisePrompt = [
      `STAGE 7 (SHAA AI BRAIN: TARGETED SCRIPT REVISION — PASS ${revisionPassesUsed}/${maxRevisionPasses})`,
      "Rewrite tightly to resolve EVERY defect below while preserving core message, factual integrity, and natural speaking pace (condense semantically if over budget — NEVER delete facts randomly or speed up speech).",
      `FIXES:\n${combinedFixes.map((f, i) => `${i + 1}. ${f}`).join("\n")}`,
      `DURATION CONTRACT (${project.targetDurationSeconds}s, ${durationPlan.totalTargetWordRange[0]}-${durationPlan.totalTargetWordRange[1]}w): ${compactSceneSlots}`,
      `PREVIOUS DRAFT:\n${JSON.stringify(currentDraft)}`,
      SCRIPT_DRAFT_JSON_CONTRACT,
      CONCISE_REASONING_JSON_REMINDER,
    ].join("\n\n");

    const reviseRes = await invokeBrainMode({
      mode: "writing",
      stage: "revise_script",
      attempt: revisionPassesUsed,
      prompt: revisePrompt,
      temperature: 0.45,
      maxTokens: BRAIN_STAGE_OUTPUT_BUDGETS.writeOrRevise(durationPlan.sceneCount),
      timeoutMs: 90_000,
      schema: brainScriptDraftSchema,
    });

    currentDraft = reviseRes.data;
    alignedScenes = alignDraftSlotsWithDurationPlan(currentDraft, durationPlan);
    scriptValidation = validateScriptQualityBeforeStoryboard({
      topicTitle: project.title,
      ideaPrompt: project.ideaPrompt,
      coreThesis: plan.reasoning.coreThesis,
      keyTakeaways: plan.reasoning.keyTakeaways,
      conclusionSummary: plan.reasoning.conclusionSummary,
      targetDurationSeconds: project.targetDurationSeconds,
      language: project.dialogueLanguage,
      contentType: project.contentType,
      scenes: alignedScenes,
    });

    recordStage(
      "writing",
      "revise_script",
      revisionPassesUsed,
      reviseRes.meta,
      scriptValidation.passed ? "repaired" : "needs_revision",
      `Revision #${revisionPassesUsed}: ${scriptValidation.durationEstimate.totalWords} words (~${scriptValidation.durationEstimate.totalEstimatedSeconds}s/${project.targetDurationSeconds}s), score=${scriptValidation.overallScore}/100, passed=${scriptValidation.passed}`
    );

    selfCritique = await runSelfCritique(
      currentDraft,
      scriptValidation,
      revisionPassesUsed + 1
    );
  }

  // HARD PRE-STORYBOARD GATE: NEVER advance a broken script to storyboard!
  if (!scriptValidation.passed && failClosedOnScriptGate) {
    throw new ProviderError({
      provider: "sumopod",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Pre-Storyboard Script Quality Gate blocked generation after ${revisionPassesUsed} revision pass(es) (score ${scriptValidation.overallScore}/100): ${scriptValidation.blockingIssues.join(" | ")}`,
    });
  }

  // ==========================================================================
  // STAGE 8: DIRECT (Storyboard, Camera, Acting, Visual Prompts + Style Lock)
  // ==========================================================================
  const directPrompt = [
    "STAGE 8 (SHAA AI BRAIN: VISUAL & ANIME STORYBOARD DIRECTION)",
    `PERMANENT ANIME STYLE LOCK (${styleLock.referenceInspiration}): Storyboard=${styleLock.artDirection.storyboardRule} | Animation=${styleLock.artDirection.animationRule} | Camera=${styleLock.artDirection.cameraRule} | Lighting=${styleLock.artDirection.lightingAndBackgroundRule} | Safety=${styleLock.copyrightSafetyRule}`,
    `VISUAL STRATEGY (${adaptiveStrategy.strategyFingerprint}): ${adaptiveStrategy.domainDirective.visualStorytellingRule} | ${adaptiveStrategy.formatDirective.visualStorytellingRule}`,
    `DIRECTION RULES: 1) Keep EXACT validated dialogue & scene durations (4-12s) whose sum strictly equals ${project.targetDurationSeconds}s for ONE cohesive final video. 2) Direct living 24 FPS 2D Japanese TV anime acting, blinking, gestures, hair/clothing motion, visual-only silent beats where planned, and topic-authentic settings (NO 3D CGI/photoreal/slideshow/generic dark observatory). 3) Vary shot types, framing, and transitions across consecutive scenes with clear visual continuity. 4) Allowed cast ONLY (${castCtx.allowedSlugs.join(",")}); NEVER put neoz/vara/yuji in newCharacters; keep Neoz+Vara strictly platonic. 5) Register every scene environmentName in environments[]. 6) Keep subtitleDirection.speakerStyled=false (subtitles disabled by default).`,
    `VALIDATED SCRIPT:\n${JSON.stringify({
      title: project.episodeTitle ?? project.title,
      coreThesis: plan.reasoning.coreThesis,
      conclusionSummary: plan.reasoning.conclusionSummary,
      scenes: alignedScenes,
    })}`,
    `RESEARCH SOURCES:\n${researchContext}`,
    STORY_OUTPUT_JSON_CONTRACT,
    CONCISE_REASONING_JSON_REMINDER,
  ].join("\n\n");

  const directRes = await invokeBrainMode({
    mode: "director",
    stage: "direct_storyboard",
    attempt: 1,
    prompt: directPrompt,
    temperature: 0.55,
    maxTokens: BRAIN_STAGE_OUTPUT_BUDGETS.directOrRepair(durationPlan.sceneCount),
    timeoutMs: 110_000,
    schema: structuredStoryOutputSchema,
  });

  let sanitized = normalizeAndSanitizeDirectedStory({
    rawStory: directRes.data,
    project,
    verifiedSources: input.verifiedSources,
    fallbackSlug,
  });

  let styleCheck = validatePermanentAnimeStyleLock(sanitized.story, styleLock, {
    topicText: `${project.title} ${project.ideaPrompt}`,
  });

  recordStage(
    "director",
    "direct_storyboard",
    1,
    directRes.meta,
    styleCheck.passed ? "passed" : "needs_revision",
    `Directed ${sanitized.story.scenes.length} scenes | initial Style Lock score=${styleCheck.score}/100 (blocking=${styleCheck.blockingCount})`
  );

  // ==========================================================================
  // POST-DIRECTION PERMANENT ANIME STYLE LOCK GATE + BOUNDED REPAIR
  // ==========================================================================
  let styleRepairPassesUsed = 0;

  while (!styleCheck.passed && styleRepairPassesUsed < maxStyleRepairPasses) {
    styleRepairPassesUsed += 1;
    const repairPrompt = [
      `PERMANENT ANIME STYLE LOCK REPAIR PASS (${styleRepairPassesUsed}/${maxStyleRepairPasses})`,
      `Repair ALL blocking Style Lock violations (${styleLock.referenceInspiration}) while preserving validated dialogue & durations:`,
      styleCheck.violations
        .map(
          (v, idx) =>
            `${idx + 1}. [${v.severity.toUpperCase()}/${v.category}${v.sceneNumber ? ` S${v.sceneNumber}` : ""}] ${v.message} -> ${v.suggestedFix}`
        )
        .join("\n"),
      `PROTECTED MASCOTS: ${styleLock.protectedMascots.map((m) => `${m.name}(${m.slug})=${m.canonicalVisualTokens}`).join(" | ")}`,
      `STYLE SAFETY: ${styleLock.copyrightSafetyRule}`,
      `STORY TO REPAIR:\n${JSON.stringify(sanitized.story)}`,
      STORY_OUTPUT_JSON_CONTRACT,
      CONCISE_REASONING_JSON_REMINDER,
    ].join("\n\n");

    const repairRes = await invokeBrainMode({
      mode: "director",
      stage: "repair_style_lock",
      attempt: styleRepairPassesUsed,
      prompt: repairPrompt,
      temperature: 0.35,
      maxTokens: BRAIN_STAGE_OUTPUT_BUDGETS.directOrRepair(durationPlan.sceneCount),
      timeoutMs: 110_000,
      schema: structuredStoryOutputSchema,
    });

    sanitized = normalizeAndSanitizeDirectedStory({
      rawStory: repairRes.data,
      project,
      verifiedSources: input.verifiedSources,
      fallbackSlug,
    });
    styleCheck = validatePermanentAnimeStyleLock(sanitized.story, styleLock, {
      topicText: `${project.title} ${project.ideaPrompt}`,
    });

    recordStage(
      "director",
      "repair_style_lock",
      styleRepairPassesUsed,
      repairRes.meta,
      styleCheck.passed ? "repaired" : "failed",
      `Style Lock repair #${styleRepairPassesUsed}: score=${styleCheck.score}/100 (blocking=${styleCheck.blockingCount})`
    );
  }

  // Deterministic final pipeline enforcement of Permanent Anime Style Lock
  const enforcedStyle = enforcePermanentStyleLockOnStory(sanitized.story, styleLock, {
    topicText: `${project.title} ${project.ideaPrompt}`,
  });

  if (!enforcedStyle.report.passed && failClosedOnStyleLock) {
    throw new ProviderError({
      provider: "sumopod",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Permanent Anime Style Lock blocked output after ${styleRepairPassesUsed} repair pass(es): ${enforcedStyle.report.violations
        .filter((v) => v.severity === "blocking")
        .map((v) => `[${v.category}] ${v.message}`)
        .join(" | ")}`,
    });
  }

  const aggregatedMeta = aggregateDeepSeekMetas(collectedMetas);

  // Deterministic Strict Duration (11-factor) + Rule Engine + Multi-Layer Evaluation
  const strictDuration = evaluateStrictDuration({
    scenes: enforcedStyle.story.scenes.map((sc) => ({
      sceneNumber: sc.sceneNumber,
      allocatedSeconds: sc.durationSeconds,
      environmentName: sc.environmentName,
      characterCount: sc.characterSlugs.length,
      dialogueLines: sc.dialogueLines,
    })),
    targetDurationSeconds: project.targetDurationSeconds,
    language: project.dialogueLanguage,
    contentType: project.contentType,
    presentationStyle:
      effectiveInfoSelection?.primaryPresentationStyle ??
      project.presentationStyle ??
      null,
    renderedVideoSeconds: input.renderedMediaProbe?.videoDurationSeconds ?? null,
    renderedAudioSeconds: input.renderedMediaProbe?.audioDurationSeconds ?? null,
  });

  const ruleReport = evaluateStoryOutputRules({
    project,
    story: enforcedStyle.story,
    styleLock,
    styleValidation: enforcedStyle.report,
    scriptValidation,
  });

  const multiLayerEvaluation = runMultiLayerEvaluation({
    project,
    story: enforcedStyle.story,
    ruleReport,
    strictDuration,
    styleValidation: enforcedStyle.report,
    scriptValidation,
    reasoningPlan: plan,
    selfCritique,
    ownerFeedback: input.ownerFeedback ?? null,
    renderedMediaProbe: input.renderedMediaProbe ?? null,
    billedCostUsd: aggregatedMeta.usage.estimatedCostUsd,
  });

  // Mode 6 (Learning Mode — deterministic reflection, $0.00 extra tokens, never touches protected owner controls)
  modesInvokedSet.add("learning");
  const evalIssues: ProductionEvaluationSignal["issues"] = [];
  if (revisionPassesUsed > 0) {
    evalIssues.push({
      code: "initial_script_revision_required",
      category: "script_quality",
      severity: "warning",
      message: `Initial script scored ${initialScriptScore}/100 and required ${revisionPassesUsed} revision pass(es).`,
      provenFix: `Apply tight semantic duration budgets (${durationPlan.totalTargetWordRange[0]}-${durationPlan.totalTargetWordRange[1]} words) and sharp immediate hooks in Scene 1.`,
    });
  }
  if (styleRepairPassesUsed > 0) {
    evalIssues.push({
      code: "director_style_drift_repaired",
      category: "style",
      severity: "warning",
      message: `Initial storyboard required ${styleRepairPassesUsed} Permanent Anime Style Lock repair pass(es).`,
      provenFix: `Anchor every scene promptVisual explicitly to ${styleLock.referenceInspiration} with zero cross-genre or generic observatory drift.`,
    });
  }
  const learningLessonsCaptured = analyzeProductionErrors([
    {
      runId: aggregatedMeta.id,
      projectId: project.id,
      contentType: project.contentType,
      overallScore: multiLayerEvaluation.compositeScore,
      issues: evalIssues,
    },
  ]);

  // Persist non-protected Production & Learning memory summaries safely
  memoryStore.writeMemory({
    category: "production",
    memoryKey: `project:${project.id}:latest_story`,
    title: `Production Plan: ${enforcedStyle.story.title}`,
    content: `Generated ${enforcedStyle.story.scenes.length} scenes (${project.targetDurationSeconds}s, ${styleLock.lockedProfile}, strategy=${adaptiveStrategy.strategyFingerprint}, eval=${multiLayerEvaluation.compositeScore}/100).`,
    source: "production_pipeline",
    confidence: 0.9,
    verificationStatus: "verified",
    actor: "ai_brain",
    relatedProjectId: project.id,
    tags: [project.contentType, styleLock.lockedProfile, adaptiveStrategy.domainMode],
  });

  for (const lesson of learningLessonsCaptured) {
    memoryStore.writeMemory({
      category: "learning",
      memoryKey: `lesson:${lesson.patternKey}`,
      title: `Learned Pattern: ${lesson.patternKey}`,
      content: `${lesson.representativeIssue} -> Verified Fix: ${lesson.recommendedFixLesson}`,
      source: "evaluation_learning",
      confidence: lesson.confidence,
      verificationStatus: "supported",
      actor: "ai_brain",
      relatedProjectId: project.id,
      tags: ["learning", lesson.category],
    });
  }

  const resourceSummary = resourceLedger.summarize();

  return {
    identity: SHAA_AI_BRAIN_IDENTITY,
    fixedModel,
    story: enforcedStyle.story,
    strippedOfficialSlugs: sanitized.strippedOfficialSlugs,
    styleLock,
    styleValidation: enforcedStyle.report,
    durationPlan,
    strictDuration,
    scriptValidation,
    adaptiveStrategy,
    researchPlan,
    ruleReport,
    multiLayerEvaluation,
    resourceSummary,
    ragContextUsed,
    memoryContextUsed,
    learningLessonsCaptured,
    brainTrace: {
      brainVersion: "shaa-ai-brain.v2",
      modesInvoked: [...modesInvokedSet],
      stagesExecuted,
      revisionPassesUsed,
      styleRepairPassesUsed,
      plan,
      initialScriptScore,
      finalScriptScore: scriptValidation.overallScore,
      finalSelfCritique: selfCritique,
      preStoryboardGatePassed: scriptValidation.passed,
      styleLockPassed: enforcedStyle.report.passed,
      ruleEnginePassed: ruleReport.passed,
      multiLayerCompositeScore: multiLayerEvaluation.compositeScore,
    },
    deepseekMeta: aggregatedMeta,
    billedCostUsd: aggregatedMeta.usage.estimatedCostUsd,
  };
}
