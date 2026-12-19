import { z } from "zod";
import {
  buildInformationalDirectionPromptBlock,
  resolveInformationalSelectionFromRecord,
} from "@/lib/creative/informational-selection";
import {
  normalizeAiInterruptionMode,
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
import { AI_SOCKET_TIMEOUT_MS } from "@/lib/providers/timeout-policy";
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
  type ModeResourceUsageRecord,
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
  'REQUIRED JSON SCHEMA: {"scenes":[{"sceneNumber":1,"title":"str","section":"hook|main_body|closing","allocatedSeconds":6,"beatObjective":"str","actionBeatSeconds":1.0,"dialogueLines":[{"id":"s1_l1","speakerSlug":"neoz","speakerName":"Neoz","text":"str","emotion":"calm","pauseBeforeMs":200,"pauseAfterMs":200,"interruptionMode":"none|tight_turn|overlap_interrupt"}]}]}';

const CRITIQUE_JSON_CONTRACT =
  'REQUIRED JSON SCHEMA: {"logicScore":0,"accuracyScore":0,"relevanceScore":0,"naturalnessScore":0,"isApproved":true,"durationAssessment":"optimal|too_long|too_short","issuesFound":[{"category":"logic|accuracy|relevance|repetition|completeness|duration|naturalness","severity":"blocking|warning","sceneNumber":1,"description":"str","fixInstruction":"str"}],"summary":"str"}';

const STORY_OUTPUT_JSON_CONTRACT =
  'REQUIRED JSON SCHEMA: {"title":"str","synopsis":"str","hook":"str","storyOutline":"str","conflict":"str","plotTwist":"str","climax":"str","ending":"str","researchSources":[{"title":"str","sourceUrl":"https://...","publisher":"str","summary":"str","keyFacts":["str"],"verified":true}],"newCharacters":[],"environments":[{"name":"str","architectureSpec":"str","layoutSpec":"str","propsSpec":"str","lightingSpec":"str","colorPalette":"str","cameraOrientationRules":"str"}],"scenes":[{"sceneNumber":1,"title":"str","durationSeconds":6,"environmentName":"str","promptVisual":"str","cameraDirection":"str","actingDirection":{"expression":"str","posture":"str","pacing":"str"},"dialogueLines":[{"id":"s1_l1","speakerSlug":"neoz","speakerName":"Neoz","text":"str","emotion":"calm","startSec":0.2,"endSec":5.2,"faceSafeZone":"bottom_safe|lower_occupied","pauseBeforeMs":200,"pauseAfterMs":200,"interruptionMode":"none|tight_turn|overlap_interrupt"}],"audioDirection":{"mood":"str","bgmCue":"str","sfxCues":["str"],"ambientCue":"str","nativeAudioEnabled":true},"subtitleDirection":{"position":"bottom_safe|top_safe","speakerStyled":false,"notes":"Subtitles disabled by default"},"continuityNotes":"str","characterSlugs":["neoz"],"characterAssignments":[{"characterSlug":"neoz","role":"lead|supporting|cameo|presenter|narrator","actingNotes":"str","interactionNotes":"str"}],"inputMode":"images|input_reference|text","storyboards":[{"panelOrder":1,"shotType":"str","framingNotes":"str","actionDescription":"str"}]}]}';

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

function truncateAtWordBoundary(value: string, maxLen: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLen) return trimmed;
  const slice = trimmed.slice(0, maxLen);
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace >= Math.floor(maxLen * 0.65)) {
    return slice.slice(0, lastSpace).trim();
  }
  return slice.trim();
}

/**
 * Word-safe string field for AI-generated JSON outputs:
 * enforces non-empty minimum length & string type strictly, while gracefully
 * trimming overly verbose model prose to `maxLen` instead of discarding a
 * valid paid DeepSeek completion.
 */
function boundedAiString(minLen: number, maxLen: number) {
  return z.preprocess(
    (raw) => (typeof raw === "string" ? truncateAtWordBoundary(raw, maxLen) : raw),
    z.string().min(minLen).max(maxLen)
  );
}

function boundedAiStringArray(
  itemMinLen: number,
  itemMaxLen: number,
  minItems: number,
  maxItems: number
) {
  return z.preprocess(
    (raw) =>
      Array.isArray(raw)
        ? raw
            .filter((item) =>
              typeof item === "string" ? item.trim().length >= itemMinLen : true
            )
            .slice(0, maxItems)
        : raw,
    z.array(boundedAiString(itemMinLen, itemMaxLen)).min(minItems).max(maxItems)
  );
}

function normalizeBrainToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[\s/.-]+/g, "_")
    .replace(/[^a-z0-9_]/g, "");
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeBrainContentType(raw: unknown): "entertainment" | "informational" | unknown {
  if (typeof raw !== "string") return raw;
  const tok = normalizeBrainToken(raw);
  if (!tok) return raw;
  if (tok === "informational" || tok.includes("inform") || tok.includes("educat") || tok.includes("docu") || tok.includes("explain")) {
    return "informational";
  }
  if (tok === "entertainment" || tok.includes("entertain") || tok.includes("story") || tok.includes("anime") || tok.includes("fiction") || tok.includes("drama") || tok.includes("comedy")) {
    return "entertainment";
  }
  return raw;
}

function normalizeBrainSection(raw: unknown): "hook" | "main_body" | "closing" | unknown {
  if (typeof raw !== "string") return raw;
  const tok = normalizeBrainToken(raw);
  if (!tok) return "main_body";
  if (tok === "hook" || tok === "main_body" || tok === "closing") return tok;
  if (tok.includes("hook") || tok.includes("intro") || tok.includes("open")) return "hook";
  if (tok.includes("clos") || tok.includes("outro") || tok.includes("end") || tok.includes("conclu") || tok.includes("resolut")) return "closing";
  return "main_body";
}

function normalizeCritiqueDurationAssessment(
  raw: unknown
): "optimal" | "too_long" | "too_short" | unknown {
  if (typeof raw !== "string") return raw;
  const tok = normalizeBrainToken(raw);
  if (!tok) return "optimal";
  if (tok === "optimal" || tok === "too_long" || tok === "too_short") return tok;
  if (tok.includes("long") || tok.includes("over") || tok.includes("exceed")) return "too_long";
  if (tok.includes("short") || tok.includes("under") || tok.includes("brief")) return "too_short";
  return "optimal";
}

function normalizeCritiqueCategory(
  raw: unknown
):
  | "logic"
  | "accuracy"
  | "relevance"
  | "repetition"
  | "completeness"
  | "duration"
  | "naturalness"
  | unknown {
  if (typeof raw !== "string") return raw;
  const tok = normalizeBrainToken(raw);
  if (!tok) return "naturalness";
  if (
    tok === "logic" ||
    tok === "accuracy" ||
    tok === "relevance" ||
    tok === "repetition" ||
    tok === "completeness" ||
    tok === "duration" ||
    tok === "naturalness"
  ) {
    return tok;
  }
  if (tok.includes("pac") || tok.includes("tim") || tok.includes("dur") || tok.includes("length")) return "duration";
  if (tok.includes("fact") || tok.includes("accur") || tok.includes("research")) return "accuracy";
  if (tok.includes("logic") || tok.includes("coher") || tok.includes("contin") || tok.includes("struct")) return "logic";
  if (tok.includes("repet") || tok.includes("duplic") || tok.includes("redund")) return "repetition";
  if (tok.includes("complet") || tok.includes("miss")) return "completeness";
  if (tok.includes("relev") || tok.includes("topic")) return "relevance";
  return "naturalness";
}

function normalizeCritiqueSeverity(raw: unknown): "blocking" | "warning" | unknown {
  if (typeof raw !== "string") return raw;
  const tok = normalizeBrainToken(raw);
  if (!tok) return "warning";
  if (tok === "blocking" || tok === "warning") return tok;
  if (tok.includes("block") || tok.includes("crit") || tok.includes("err") || tok === "high" || tok === "major") {
    return "blocking";
  }
  return "warning";
}

function roundedIntInRange(min: number, max: number) {
  return z.preprocess((raw) => {
    if (typeof raw === "number" && Number.isFinite(raw)) return Math.round(raw);
    if (typeof raw === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(raw)) {
      return Math.round(Number(raw));
    }
    return raw;
  }, z.number().int().min(min).max(max));
}

function clampedOptionalInt(min: number, max: number) {
  return z.preprocess((raw) => {
    if (raw === null || raw === undefined || raw === "") return undefined;
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return Math.max(min, Math.min(max, Math.round(raw)));
    }
    if (typeof raw === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(raw)) {
      return Math.max(min, Math.min(max, Math.round(Number(raw))));
    }
    return raw;
  }, z.number().int().min(min).max(max).optional());
}

function clampedNumber(min: number, max: number) {
  return z.preprocess((raw) => {
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return Math.max(min, Math.min(max, raw));
    }
    if (typeof raw === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(raw)) {
      return Math.max(min, Math.min(max, Number(raw)));
    }
    return raw;
  }, z.number().min(min).max(max));
}

export const brainUnderstandReasonPlanSchema = z.object({
  understanding: z.object({
    goal: boundedAiString(4, 800),
    topic: boundedAiString(2, 400),
    targetAudience: boundedAiString(3, 500),
    contentType: z.preprocess(
      normalizeBrainContentType,
      z.enum(["entertainment", "informational"])
    ),
    narrativeTone: boundedAiString(3, 400),
  }),
  researchSeparation: z.object({
    researchNeeded: z.boolean(),
    verifiedFacts: boundedAiStringArray(3, 800, 0, 30).default([]),
    assumptions: boundedAiStringArray(3, 800, 0, 20).default([]),
    unverifiedPoints: boundedAiStringArray(3, 800, 0, 20).default([]),
  }),
  reasoning: z.object({
    coreThesis: boundedAiString(6, 800),
    keyTakeaways: boundedAiStringArray(4, 600, 1, 20),
    causalChain: boundedAiStringArray(4, 600, 1, 20),
    deliveryOrder: boundedAiStringArray(3, 500, 1, 24),
    conclusionSummary: boundedAiString(6, 800),
  }),
  narrativePlan: z.object({
    hookSummary: boundedAiString(5, 800),
    bodyChapters: boundedAiStringArray(4, 600, 1, 20),
    closingSummary: boundedAiString(5, 800),
    sceneBlueprints: z
      .array(
        z.object({
          sceneNumber: roundedIntInRange(1, 120),
          section: z.preprocess(
            normalizeBrainSection,
            z.enum(["hook", "main_body", "closing"])
          ),
          allocatedSeconds: roundedIntInRange(4, 12),
          beatObjective: boundedAiString(6, 800),
          keyPointDelivered: boundedAiString(4, 800),
          environmentIdea: boundedAiString(3, 800),
        })
      )
      .min(1)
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
        sceneNumber: roundedIntInRange(1, 120),
        title: boundedAiString(2, 240),
        section: z.preprocess(
          normalizeBrainSection,
          z.enum(["hook", "main_body", "closing"])
        ),
        allocatedSeconds: roundedIntInRange(4, 12),
        beatObjective: boundedAiString(6, 800),
        actionBeatSeconds: z.preprocess(
          (raw) =>
            raw === null || raw === undefined
              ? undefined
              : typeof raw === "number" && Number.isFinite(raw)
                ? Math.max(0.2, Math.min(10, raw))
                : raw,
          z.number().min(0.2).max(10).optional()
        ),
        dialogueLines: z.preprocess(
          (raw) =>
            Array.isArray(raw)
              ? raw
                  .filter(
                    (item) =>
                      !(
                        item &&
                        typeof item === "object" &&
                        typeof (item as Record<string, unknown>).text === "string" &&
                        String((item as Record<string, unknown>).text).trim().length === 0
                      )
                  )
                  .slice(0, 12)
              : raw,
          z
            .array(
              z.object({
                id: z.preprocess(
                  (raw) =>
                    typeof raw === "number" && Number.isFinite(raw) ? String(raw) : raw,
                  boundedAiString(1, 64)
                ),
                speakerSlug: boundedAiString(1, 64),
                speakerName: boundedAiString(1, 100),
                text: boundedAiString(2, 800),
                emotion: z.preprocess(
                  (raw) =>
                    raw === null ||
                    raw === undefined ||
                    (typeof raw === "string" && raw.trim() === "")
                      ? "neutral"
                      : raw,
                  boundedAiString(1, 80).default("neutral")
                ),
                pauseBeforeMs: clampedOptionalInt(0, 5000),
                pauseAfterMs: clampedOptionalInt(0, 5000),
                interruptionMode: z.preprocess(
                  normalizeAiInterruptionMode,
                  z.enum(["none", "tight_turn", "overlap_interrupt"]).optional()
                ),
              })
            )
            .min(0)
            .max(12)
        ),
      })
    )
    .min(1)
    .max(120),
});

export type BrainScriptDraft = z.infer<typeof brainScriptDraftSchema>;

export const brainSelfCritiqueSchema = z.object({
  logicScore: clampedNumber(0, 100),
  accuracyScore: clampedNumber(0, 100),
  relevanceScore: clampedNumber(0, 100),
  naturalnessScore: clampedNumber(0, 100),
  isApproved: z.boolean(),
  durationAssessment: z.preprocess(
    normalizeCritiqueDurationAssessment,
    z.enum(["optimal", "too_long", "too_short"])
  ),
  issuesFound: z
    .preprocess(
      (raw) => (Array.isArray(raw) ? raw.slice(0, 24) : raw),
      z.array(
        z.object({
          category: z.preprocess(
            normalizeCritiqueCategory,
            z.enum([
              "logic",
              "accuracy",
              "relevance",
              "repetition",
              "completeness",
              "duration",
              "naturalness",
            ])
          ),
          severity: z.preprocess(
            normalizeCritiqueSeverity,
            z.enum(["blocking", "warning"])
          ),
          sceneNumber: clampedOptionalInt(1, 120),
          description: boundedAiString(4, 800),
          fixInstruction: boundedAiString(4, 800),
        })
      )
    )
    .default([]),
  summary: boundedAiString(4, 1200),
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
// Checkpointed Stage-by-Stage SHAA AI Brain Engine (Zero-Timeout Durable Core)
// ============================================================================

export type AiBrainCheckpointStage =
  | "plan"
  | "write"
  | "critique"
  | "revise"
  | "direct"
  | "repair_style"
  | "finalize"
  | "completed";

export interface AiBrainStageCheckpoint {
  version: 1;
  nextStage: AiBrainCheckpointStage;
  revisionPassesUsed: number;
  styleRepairPassesUsed: number;
  maxRevisionPasses: number;
  maxStyleRepairPasses: number;
  failClosedOnScriptGate: boolean;
  failClosedOnStyleLock: boolean;
  plan: BrainUnderstandReasonPlan | null;
  currentDraft: BrainScriptDraft | null;
  initialScriptScore: number | null;
  selfCritique: BrainSelfCritique | null;
  directedStory: StructuredStoryOutput | null;
  strippedOfficialSlugs: string[];
  modesInvoked: BrainInternalModeId[];
  stagesExecuted: BrainStageExecutionRecord[];
  collectedMetas: DeepSeekCompletionResult[];
  resourceRecords: ModeResourceUsageRecord[];
}

export interface AdvanceDeepSeekAiBrainStageResult {
  done: boolean;
  executedStage: AiBrainCheckpointStage;
  checkpoint: AiBrainStageCheckpoint;
  finalResult?: RunDeepSeekAiBrainResult;
}

export const AI_BRAIN_STAGE_META: Record<
  "research" | AiBrainCheckpointStage,
  { order: number; labelId: string; labelEn: string }
> = {
  research: {
    order: 1,
    labelId: "Riset Internet Otonom DeepSeek",
    labelEn: "Autonomous DeepSeek Internet Research",
  },
  plan: {
    order: 2,
    labelId: "Memahami, Menalar & Merencanakan Cerita",
    labelEn: "Understanding, Reasoning & Story Planning",
  },
  write: {
    order: 3,
    labelId: "Menulis Naskah & Dialog Natural",
    labelEn: "Writing Script & Natural Dialogue",
  },
  critique: {
    order: 4,
    labelId: "Kritik Mandiri & Validasi Kualitas Naskah",
    labelEn: "Editorial Self-Critique & Quality Gate",
  },
  revise: {
    order: 5,
    labelId: "Revisi Terarah Naskah & Ritme Durasi",
    labelEn: "Targeted Script & Pacing Revision",
  },
  direct: {
    order: 6,
    labelId: "Sutradara Storyboard & Kunci Gaya Anime 2D",
    labelEn: "Directing 2D Anime Storyboard & Style Lock",
  },
  repair_style: {
    order: 7,
    labelId: "Perbaikan Penguncian Gaya Anime Permanen",
    labelEn: "Permanent Anime Style Lock Repair",
  },
  finalize: {
    order: 8,
    labelId: "Evaluasi Multi-Lapis & Menyimpan ke Studio",
    labelEn: "Multi-Layer Evaluation & Saving to Studio",
  },
  completed: {
    order: 9,
    labelId: "Selesai",
    labelEn: "Completed",
  },
};

export function createInitialAiBrainCheckpoint(
  input: Pick<
    RunDeepSeekAiBrainInput,
    "resourcePolicy" | "maxRevisionPasses" | "maxStyleRepairPasses" | "failClosedOnScriptGate" | "failClosedOnStyleLock"
  > = {}
): AiBrainStageCheckpoint {
  return {
    version: 1,
    nextStage: "plan",
    revisionPassesUsed: 0,
    styleRepairPassesUsed: 0,
    maxRevisionPasses:
      input.maxRevisionPasses ?? input.resourcePolicy?.maxRevisionPasses ?? 2,
    maxStyleRepairPasses:
      input.maxStyleRepairPasses ?? input.resourcePolicy?.maxStyleRepairPasses ?? 1,
    failClosedOnScriptGate: input.failClosedOnScriptGate !== false,
    failClosedOnStyleLock: input.failClosedOnStyleLock !== false,
    plan: null,
    currentDraft: null,
    initialScriptScore: null,
    selfCritique: null,
    directedStory: null,
    strippedOfficialSlugs: [],
    modesInvoked: ["research"],
    stagesExecuted: [],
    collectedMetas: [],
    resourceRecords: [],
  };
}

interface PreparedBrainRuntime {
  fixedModel: FixedBrainModelIdentity;
  deepseekAdapter: Pick<SumopodDeepSeekAdapter, "createStructuredJsonCompletion">;
  resourceLedger: BrainResourceLedger;
  memoryStore: AdaptiveMemoryStore;
  knowledgeEngine: KnowledgeEngine;
  learningEngine: HybridLearningEngine;
  researchPlan: RiskAdaptiveResearchPlan;
  memoryContextUsed: ContextMemorySelection;
  ragContextUsed: RagRetrievalResult;
  styleLock: PermanentAnimeStyleLock;
  adaptiveStrategy: ResolvedAdaptiveBrainStrategy;
  durationPlan: IntelligentDurationPlan;
  castCtx: ReturnType<typeof buildCastContextBlock>;
  fallbackSlug: string;
  researchContext: string;
  effectiveInfoSelection: ReturnType<typeof resolveInformationalSelectionFromRecord> | null;
  continuity: string;
  systemPrefix: string;
  compactSceneSlots: string;
}

function prepareBrainRuntime(
  input: RunDeepSeekAiBrainInput,
  checkpoint: AiBrainStageCheckpoint
): PreparedBrainRuntime {
  const { project } = input;
  const fixedModel = resolveFixedBrainModelIdentity();
  const deepseekAdapter = createFixedModelGuardedAdapter(
    input.deepseekAdapter,
    fixedModel
  );

  const resourceLedger = new BrainResourceLedger({
    ownerAuthorizationConfirmed: input.ownerAuthorizationConfirmed !== false,
    config: {
      ...(input.resourcePolicy ?? {}),
      maxRevisionPasses: checkpoint.maxRevisionPasses,
      maxStyleRepairPasses: checkpoint.maxStyleRepairPasses,
    },
  });
  for (const rec of checkpoint.resourceRecords) {
    resourceLedger.recordUsage({
      mode: rec.mode,
      stage: rec.stage,
      attempt: rec.attempt,
      modelId: rec.modelId,
      promptTokens: rec.promptTokens,
      cachedPromptTokens: rec.cachedPromptTokens,
      completionTokens: rec.completionTokens,
      totalTokens: rec.totalTokens,
      estimatedCostUsd: rec.estimatedCostUsd,
      actualCostUsd: rec.actualCostUsd,
      durationMs: rec.durationMs,
      analysisFingerprint: rec.analysisFingerprint,
    });
  }

  const memoryStore = input.memoryStore ?? new AdaptiveMemoryStore();
  const knowledgeEngine = input.knowledgeEngine ?? new KnowledgeEngine();
  const learningEngine = input.learningEngine ?? new HybridLearningEngine();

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

  const compactSceneSlots = durationPlan.sceneSlots
    .map(
      (s) =>
        `S${s.sceneNumber}[${s.section},${s.allocatedSeconds}s,${s.minWords}-${s.maxWords}w,max${s.maxDialogueLines}L]`
    )
    .join(" | ");

  return {
    fixedModel,
    deepseekAdapter,
    resourceLedger,
    memoryStore,
    knowledgeEngine,
    learningEngine,
    researchPlan,
    memoryContextUsed,
    ragContextUsed,
    styleLock,
    adaptiveStrategy,
    durationPlan,
    castCtx,
    fallbackSlug,
    researchContext,
    effectiveInfoSelection,
    continuity,
    systemPrefix,
    compactSceneSlots,
  };
}

/**
 * Advances the SHAA AI Brain pipeline by EXACTLY ONE atomic checkpointed stage
 * (one DeepSeek call or deterministic finalization). Safe to run inside a Vercel Workflow
 * `"use step"` function OR via sequential HTTP step calls with persistent Supabase checkpoints.
 */
export async function advanceDeepSeekAiBrainStage(
  input: RunDeepSeekAiBrainInput,
  existingCheckpoint: AiBrainStageCheckpoint,
  precomputedRuntime?: PreparedBrainRuntime
): Promise<AdvanceDeepSeekAiBrainStageResult> {
  const { project } = input;
  const cp: AiBrainStageCheckpoint = {
    ...existingCheckpoint,
    strippedOfficialSlugs: [...existingCheckpoint.strippedOfficialSlugs],
    modesInvoked: [...existingCheckpoint.modesInvoked],
    stagesExecuted: [...existingCheckpoint.stagesExecuted],
    collectedMetas: [...existingCheckpoint.collectedMetas],
    resourceRecords: [...existingCheckpoint.resourceRecords],
  };

  const rt = precomputedRuntime ?? prepareBrainRuntime(input, cp);
  const {
    fixedModel,
    deepseekAdapter,
    resourceLedger,
    memoryStore,
    researchPlan,
    memoryContextUsed,
    ragContextUsed,
    styleLock,
    adaptiveStrategy,
    durationPlan,
    castCtx,
    fallbackSlug,
    researchContext,
    effectiveInfoSelection,
    continuity,
    systemPrefix,
    compactSceneSlots,
  } = rt;

  const modesInvokedSet = new Set<BrainInternalModeId>(cp.modesInvoked);
  const syncLedgerRecords = () => {
    cp.modesInvoked = [...modesInvokedSet];
    cp.resourceRecords = resourceLedger.summarize().records;
  };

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
    cp.collectedMetas.push(meta);
    cp.stagesExecuted.push({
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
    syncLedgerRecords();
  };

  const stageToRun = cp.nextStage;

  if (stageToRun === "plan") {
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
      timeoutMs: AI_SOCKET_TIMEOUT_MS.deepseekBrainStage,
      schema: brainUnderstandReasonPlanSchema,
    });
    cp.plan = planRes.data;
    cp.nextStage = "write";
    recordStage(
      "reasoning",
      "understand_research_reason_plan",
      1,
      planRes.meta,
      "passed",
      `Planned ${planRes.data.narrativePlan.sceneBlueprints.length} scenes | ${planRes.data.reasoning.keyTakeaways.length} key takeaways | strategy=${adaptiveStrategy.strategyFingerprint}`
    );
    return { done: false, executedStage: "plan", checkpoint: cp };
  }

  if (stageToRun === "write") {
    if (!cp.plan) {
      throw new ProviderError({
        provider: "sumopod",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "Cannot run AI Brain Stage 'write' without completed 'plan' checkpoint.",
      });
    }
    const compactPlanForWriting = JSON.stringify({
      reasoning: cp.plan.reasoning,
      narrativePlan: cp.plan.narrativePlan,
    });
    const writePrompt = [
      "STAGE 5 (SHAA AI BRAIN: DIALOGUE WRITER & STORY WRITER)",
      `LANGUAGE: ${project.dialogueLanguage === "id" ? "Natural spoken Bahasa Indonesia" : "Natural spoken English"} | ALLOWED CAST: ${castCtx.allowedSlugs.join(", ")}`,
      castCtx.castBlock,
      `LOCALIZATION:\n${castCtx.localizationBlock}`,
      `APPROVED PLAN:\n${compactPlanForWriting}`,
      `DURATION BUDGETS (${durationPlan.totalTargetWordRange[0]}-${durationPlan.totalTargetWordRange[1]}w total @ ~${Math.round(durationPlan.speakingRate.naturalWordsPerSec * 60)} WPM — NEVER force sped-up speech): ${compactSceneSlots}`,
      `DIALOGUE & CREATIVE INTELLIGENCE RULES: 1) Every spoken line MUST serve a concrete narrative/emotional purpose, reflect each character's canonical persona (Neoz cold/mysterious/firm, Vara warm/gentle/mature/expressive, Yuji energetic/cheerful/playful; Neoz+Vara strictly platonic), and pace tightly to the scene's allocatedSeconds (leave zero awkward >1s trailing dead air at clip end unless explicitly tagged via pauseBeforeMs/pauseAfterMs >= 400ms as an intentional dramatic/comedic beat). 2) Visual-only silent acting scenes (dialogueLines: []) are ALLOWED whenever intentional dramatic silence, reaction, tension, or reveal communicates stronger than dialogue — NEVER force unnecessary talking in every scene. 3) Immediate compelling opening (ZERO greetings/channel intros). 4) Zero boilerplate/repetition. 5) Closing fulfills the concept/thesis organically so final dialogue finishes cleanly near the end of the final scene. 6) Clean spoken text only (no URLs/markdown/SSML, <=30w/cue). 7) Emotions: ${CANONICAL_DIALOGUE_EMOTIONS.join(",")}.`,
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
      timeoutMs: AI_SOCKET_TIMEOUT_MS.deepseekBrainStage,
      schema: brainScriptDraftSchema,
    });

    cp.currentDraft = writeRes.data;
    const alignedScenes = alignDraftSlotsWithDurationPlan(cp.currentDraft, durationPlan);
    const scriptValidation = validateScriptQualityBeforeStoryboard({
      topicTitle: project.title,
      ideaPrompt: project.ideaPrompt,
      coreThesis: cp.plan.reasoning.coreThesis,
      keyTakeaways: cp.plan.reasoning.keyTakeaways,
      conclusionSummary: cp.plan.reasoning.conclusionSummary,
      targetDurationSeconds: project.targetDurationSeconds,
      language: project.dialogueLanguage,
      contentType: project.contentType,
      scenes: alignedScenes,
    });
    cp.initialScriptScore = scriptValidation.overallScore;
    cp.nextStage = "critique";
    recordStage(
      "writing",
      "write_script",
      1,
      writeRes.meta,
      scriptValidation.passed ? "passed" : "needs_revision",
      `Initial draft: ${scriptValidation.durationEstimate.totalWords} words (~${scriptValidation.durationEstimate.totalEstimatedSeconds}s/${project.targetDurationSeconds}s), deterministic score=${scriptValidation.overallScore}/100`
    );
    return { done: false, executedStage: "write", checkpoint: cp };
  }

  if (stageToRun === "critique") {
    if (!cp.plan || !cp.currentDraft) {
      throw new ProviderError({
        provider: "sumopod",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "Cannot run AI Brain Stage 'critique' without 'plan' and 'currentDraft' checkpoints.",
      });
    }
    const attempt = cp.revisionPassesUsed + 1;
    const alignedScenes = alignDraftSlotsWithDurationPlan(cp.currentDraft, durationPlan);
    const scriptValidation = validateScriptQualityBeforeStoryboard({
      topicTitle: project.title,
      ideaPrompt: project.ideaPrompt,
      coreThesis: cp.plan.reasoning.coreThesis,
      keyTakeaways: cp.plan.reasoning.keyTakeaways,
      conclusionSummary: cp.plan.reasoning.conclusionSummary,
      targetDurationSeconds: project.targetDurationSeconds,
      language: project.dialogueLanguage,
      contentType: project.contentType,
      scenes: alignedScenes,
    });

    const compactDraftDigest = cp.currentDraft.scenes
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
      `THESIS: ${cp.plan.reasoning.coreThesis} | TAKEAWAYS: ${cp.plan.reasoning.keyTakeaways.join(" | ")} | VERIFIED FACTS: ${cp.plan.researchSeparation.verifiedFacts.join(" | ") || "None"}`,
      `VALIDATOR: passed=${scriptValidation.passed}, score=${scriptValidation.overallScore}/100, est=${scriptValidation.durationEstimate.totalEstimatedSeconds}s/${scriptValidation.durationEstimate.targetDurationSeconds}s (${scriptValidation.durationEstimate.effectiveWordsPerMinute} WPM, ${scriptValidation.durationEstimate.totalWords}w, fit=${scriptValidation.durationEstimate.fitStatus}) | blocking=${scriptValidation.blockingIssues.join(" ; ") || "None"} | warnings=${scriptValidation.warnings.join(" ; ") || "None"}`,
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
      timeoutMs: AI_SOCKET_TIMEOUT_MS.deepseekBrainStage,
      schema: brainSelfCritiqueSchema,
    });

    cp.selfCritique = critiqueRes.data;
    recordStage(
      "critic",
      "critique_script",
      attempt,
      critiqueRes.meta,
      critiqueRes.data.isApproved && scriptValidation.passed
        ? "passed"
        : "needs_revision",
      `Critique approved=${critiqueRes.data.isApproved} (logic=${critiqueRes.data.logicScore}, accuracy=${critiqueRes.data.accuracyScore}, natural=${critiqueRes.data.naturalnessScore}, issues=${critiqueRes.data.issuesFound.length})`
    );

    if (
      (!scriptValidation.passed || !cp.selfCritique.isApproved) &&
      cp.revisionPassesUsed < cp.maxRevisionPasses
    ) {
      cp.nextStage = "revise";
      return { done: false, executedStage: "critique", checkpoint: cp };
    }

    if (!scriptValidation.passed && cp.failClosedOnScriptGate) {
      throw new ProviderError({
        provider: "sumopod",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Pre-Storyboard Script Quality Gate blocked generation after ${cp.revisionPassesUsed} revision pass(es) (score ${scriptValidation.overallScore}/100): ${scriptValidation.blockingIssues.join(" | ")}`,
      });
    }

    cp.nextStage = "direct";
    return { done: false, executedStage: "critique", checkpoint: cp };
  }

  if (stageToRun === "revise") {
    if (!cp.plan || !cp.currentDraft || !cp.selfCritique) {
      throw new ProviderError({
        provider: "sumopod",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "Cannot run AI Brain Stage 'revise' without 'plan', 'currentDraft', and 'selfCritique' checkpoints.",
      });
    }
    const alignedBefore = alignDraftSlotsWithDurationPlan(cp.currentDraft, durationPlan);
    const validationBefore = validateScriptQualityBeforeStoryboard({
      topicTitle: project.title,
      ideaPrompt: project.ideaPrompt,
      coreThesis: cp.plan.reasoning.coreThesis,
      keyTakeaways: cp.plan.reasoning.keyTakeaways,
      conclusionSummary: cp.plan.reasoning.conclusionSummary,
      targetDurationSeconds: project.targetDurationSeconds,
      language: project.dialogueLanguage,
      contentType: project.contentType,
      scenes: alignedBefore,
    });

    cp.revisionPassesUsed += 1;
    const combinedFixes = [
      ...validationBefore.revisionInstructions,
      ...cp.selfCritique.issuesFound.map(
        (iss) =>
          `[${iss.category}${iss.sceneNumber ? ` Scene ${iss.sceneNumber}` : ""}] ${iss.description} -> FIX: ${iss.fixInstruction}`
      ),
    ];

    const revisePrompt = [
      `STAGE 7 (SHAA AI BRAIN: TARGETED SCRIPT REVISION — PASS ${cp.revisionPassesUsed}/${cp.maxRevisionPasses})`,
      "Rewrite tightly to resolve EVERY defect below while preserving core message, factual integrity, and natural speaking pace (condense semantically if over budget — NEVER delete facts randomly or speed up speech).",
      `FIXES:\n${combinedFixes.map((f, i) => `${i + 1}. ${f}`).join("\n")}`,
      `DURATION CONTRACT (${project.targetDurationSeconds}s, ${durationPlan.totalTargetWordRange[0]}-${durationPlan.totalTargetWordRange[1]}w): ${compactSceneSlots}`,
      `PREVIOUS DRAFT:\n${JSON.stringify(cp.currentDraft)}`,
      SCRIPT_DRAFT_JSON_CONTRACT,
      CONCISE_REASONING_JSON_REMINDER,
    ].join("\n\n");

    const reviseRes = await invokeBrainMode({
      mode: "writing",
      stage: "revise_script",
      attempt: cp.revisionPassesUsed,
      prompt: revisePrompt,
      temperature: 0.45,
      maxTokens: BRAIN_STAGE_OUTPUT_BUDGETS.writeOrRevise(durationPlan.sceneCount),
      timeoutMs: AI_SOCKET_TIMEOUT_MS.deepseekBrainStage,
      schema: brainScriptDraftSchema,
    });

    cp.currentDraft = reviseRes.data;
    const alignedAfter = alignDraftSlotsWithDurationPlan(cp.currentDraft, durationPlan);
    const validationAfter = validateScriptQualityBeforeStoryboard({
      topicTitle: project.title,
      ideaPrompt: project.ideaPrompt,
      coreThesis: cp.plan.reasoning.coreThesis,
      keyTakeaways: cp.plan.reasoning.keyTakeaways,
      conclusionSummary: cp.plan.reasoning.conclusionSummary,
      targetDurationSeconds: project.targetDurationSeconds,
      language: project.dialogueLanguage,
      contentType: project.contentType,
      scenes: alignedAfter,
    });

    cp.nextStage = "critique";
    recordStage(
      "writing",
      "revise_script",
      cp.revisionPassesUsed,
      reviseRes.meta,
      validationAfter.passed ? "repaired" : "needs_revision",
      `Revision #${cp.revisionPassesUsed}: ${validationAfter.durationEstimate.totalWords} words (~${validationAfter.durationEstimate.totalEstimatedSeconds}s/${project.targetDurationSeconds}s), score=${validationAfter.overallScore}/100, passed=${validationAfter.passed}`
    );
    return { done: false, executedStage: "revise", checkpoint: cp };
  }

  if (stageToRun === "direct") {
    if (!cp.plan || !cp.currentDraft) {
      throw new ProviderError({
        provider: "sumopod",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "Cannot run AI Brain Stage 'direct' without 'plan' and 'currentDraft' checkpoints.",
      });
    }
    const alignedScenes = alignDraftSlotsWithDurationPlan(cp.currentDraft, durationPlan);
    const directPrompt = [
      "STAGE 8 (SHAA AI BRAIN: VISUAL & ANIME STORYBOARD DIRECTION)",
      `PERMANENT ANIME STYLE LOCK (${styleLock.referenceInspiration}): Storyboard=${styleLock.artDirection.storyboardRule} | Animation=${styleLock.artDirection.animationRule} | Camera=${styleLock.artDirection.cameraRule} | Lighting=${styleLock.artDirection.lightingAndBackgroundRule} | Safety=${styleLock.copyrightSafetyRule}`,
      `VISUAL STRATEGY (${adaptiveStrategy.strategyFingerprint}): ${adaptiveStrategy.domainDirective.visualStorytellingRule} | ${adaptiveStrategy.formatDirective.visualStorytellingRule}`,
      `DIRECTION RULES: 1) Keep EXACT validated dialogue & scene durations (4-12s) whose sum strictly equals ${project.targetDurationSeconds}s for ONE cohesive final video, aligning dialogue endSec tightly to scene duration (avoid >1s unintentional trailing silence unless tagged as an intentional dramatic pause via pauseAfterMs >= 400ms or visual-only scene). 2) MOTION-FIRST ACTIVE DIRECTION: Every scene promptVisual MUST describe sequential physical character acting from start -> middle -> end of the clip (posture/weight shift, expressive hand/arm gesture, head turn, blinking, facial expression change, active mouth movement when speaking, hair/fabric secondary motion, AND visible listener reactions — NEVER frozen bystanders and NEVER rely on camera zoom/pan as a substitute for character animation; NO 3D CGI/photoreal/slideshow/generic dark observatory). 3) DYNAMIC 1–2 CHARACTER FRAMING PRIORITY: Prefer varied close-up, medium, over-the-shoulder, and side-profile reaction shots (1–2 active characters) over static 3-person shoulder-to-shoulder standing lineups; vary shot types across consecutive scenes with clear visual continuity. 4) Allowed cast ONLY (${castCtx.allowedSlugs.join(",")}); NEVER put neoz/vara/yuji in newCharacters; keep Neoz+Vara strictly platonic. 5) Register every scene environmentName in environments[]. 6) Keep subtitleDirection.speakerStyled=false (subtitles disabled by default).`,
      `VALIDATED SCRIPT:\n${JSON.stringify({
        title: project.episodeTitle ?? project.title,
        coreThesis: cp.plan.reasoning.coreThesis,
        conclusionSummary: cp.plan.reasoning.conclusionSummary,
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
      timeoutMs: AI_SOCKET_TIMEOUT_MS.deepseekBrainStage,
      schema: structuredStoryOutputSchema,
    });

    const sanitized = normalizeAndSanitizeDirectedStory({
      rawStory: directRes.data,
      project,
      verifiedSources: input.verifiedSources,
      fallbackSlug,
    });
    const styleCheck = validatePermanentAnimeStyleLock(sanitized.story, styleLock, {
      topicText: `${project.title} ${project.ideaPrompt}`,
    });

    cp.directedStory = sanitized.story;
    cp.strippedOfficialSlugs = sanitized.strippedOfficialSlugs;
    cp.nextStage =
      !styleCheck.passed && cp.styleRepairPassesUsed < cp.maxStyleRepairPasses
        ? "repair_style"
        : "finalize";

    recordStage(
      "director",
      "direct_storyboard",
      1,
      directRes.meta,
      styleCheck.passed ? "passed" : "needs_revision",
      `Directed ${sanitized.story.scenes.length} scenes | initial Style Lock score=${styleCheck.score}/100 (blocking=${styleCheck.blockingCount})`
    );
    return { done: false, executedStage: "direct", checkpoint: cp };
  }

  if (stageToRun === "repair_style") {
    if (!cp.directedStory) {
      throw new ProviderError({
        provider: "sumopod",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "Cannot run AI Brain Stage 'repair_style' without 'directedStory' checkpoint.",
      });
    }
    const currentStyleCheck = validatePermanentAnimeStyleLock(cp.directedStory, styleLock, {
      topicText: `${project.title} ${project.ideaPrompt}`,
    });
    cp.styleRepairPassesUsed += 1;

    const repairPrompt = [
      `PERMANENT ANIME STYLE LOCK REPAIR PASS (${cp.styleRepairPassesUsed}/${cp.maxStyleRepairPasses})`,
      `Repair ALL blocking Style Lock violations (${styleLock.referenceInspiration}) while preserving validated dialogue & durations:`,
      currentStyleCheck.violations
        .map(
          (v, idx) =>
            `${idx + 1}. [${v.severity.toUpperCase()}/${v.category}${v.sceneNumber ? ` S${v.sceneNumber}` : ""}] ${v.message} -> ${v.suggestedFix}`
        )
        .join("\n"),
      `PROTECTED MASCOTS: ${styleLock.protectedMascots.map((m) => `${m.name}(${m.slug})=${m.canonicalVisualTokens}`).join(" | ")}`,
      `STYLE SAFETY: ${styleLock.copyrightSafetyRule}`,
      `STORY TO REPAIR:\n${JSON.stringify(cp.directedStory)}`,
      STORY_OUTPUT_JSON_CONTRACT,
      CONCISE_REASONING_JSON_REMINDER,
    ].join("\n\n");

    const repairRes = await invokeBrainMode({
      mode: "director",
      stage: "repair_style_lock",
      attempt: cp.styleRepairPassesUsed,
      prompt: repairPrompt,
      temperature: 0.35,
      maxTokens: BRAIN_STAGE_OUTPUT_BUDGETS.directOrRepair(durationPlan.sceneCount),
      timeoutMs: AI_SOCKET_TIMEOUT_MS.deepseekBrainStage,
      schema: structuredStoryOutputSchema,
    });

    const sanitized = normalizeAndSanitizeDirectedStory({
      rawStory: repairRes.data,
      project,
      verifiedSources: input.verifiedSources,
      fallbackSlug,
    });
    const nextStyleCheck = validatePermanentAnimeStyleLock(sanitized.story, styleLock, {
      topicText: `${project.title} ${project.ideaPrompt}`,
    });

    cp.directedStory = sanitized.story;
    cp.strippedOfficialSlugs = sanitized.strippedOfficialSlugs;
    cp.nextStage =
      !nextStyleCheck.passed && cp.styleRepairPassesUsed < cp.maxStyleRepairPasses
        ? "repair_style"
        : "finalize";

    recordStage(
      "director",
      "repair_style_lock",
      cp.styleRepairPassesUsed,
      repairRes.meta,
      nextStyleCheck.passed ? "repaired" : "failed",
      `Style Lock repair #${cp.styleRepairPassesUsed}: score=${nextStyleCheck.score}/100 (blocking=${nextStyleCheck.blockingCount})`
    );
    return { done: false, executedStage: "repair_style", checkpoint: cp };
  }

  // ==========================================================================
  // STAGE: FINALIZE (Deterministic — $0.00 extra tokens)
  // ==========================================================================
  if (!cp.plan || !cp.currentDraft || !cp.selfCritique || !cp.directedStory) {
    throw new ProviderError({
      provider: "sumopod",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Cannot finalize AI Brain checkpoint without completed plan, draft, critique, and storyboard.",
    });
  }

  const alignedScenes = alignDraftSlotsWithDurationPlan(cp.currentDraft, durationPlan);
  const scriptValidation = validateScriptQualityBeforeStoryboard({
    topicTitle: project.title,
    ideaPrompt: project.ideaPrompt,
    coreThesis: cp.plan.reasoning.coreThesis,
    keyTakeaways: cp.plan.reasoning.keyTakeaways,
    conclusionSummary: cp.plan.reasoning.conclusionSummary,
    targetDurationSeconds: project.targetDurationSeconds,
    language: project.dialogueLanguage,
    contentType: project.contentType,
    scenes: alignedScenes,
  });

  const enforcedStyle = enforcePermanentStyleLockOnStory(cp.directedStory, styleLock, {
    topicText: `${project.title} ${project.ideaPrompt}`,
  });

  if (!enforcedStyle.report.passed && cp.failClosedOnStyleLock) {
    throw new ProviderError({
      provider: "sumopod",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Permanent Anime Style Lock blocked output after ${cp.styleRepairPassesUsed} repair pass(es): ${enforcedStyle.report.violations
        .filter((v) => v.severity === "blocking")
        .map((v) => `[${v.category}] ${v.message}`)
        .join(" | ")}`,
    });
  }

  const aggregatedMeta = aggregateDeepSeekMetas(cp.collectedMetas);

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
    reasoningPlan: cp.plan,
    selfCritique: cp.selfCritique,
    ownerFeedback: input.ownerFeedback ?? null,
    renderedMediaProbe: input.renderedMediaProbe ?? null,
    billedCostUsd: aggregatedMeta.usage.estimatedCostUsd,
  });

  modesInvokedSet.add("learning");
  const initialScriptScore = cp.initialScriptScore ?? scriptValidation.overallScore;
  const evalIssues: ProductionEvaluationSignal["issues"] = [];
  if (cp.revisionPassesUsed > 0) {
    evalIssues.push({
      code: "initial_script_revision_required",
      category: "script_quality",
      severity: "warning",
      message: `Initial script scored ${initialScriptScore}/100 and required ${cp.revisionPassesUsed} revision pass(es).`,
      provenFix: `Apply tight semantic duration budgets (${durationPlan.totalTargetWordRange[0]}-${durationPlan.totalTargetWordRange[1]} words) and sharp immediate hooks in Scene 1.`,
    });
  }
  if (cp.styleRepairPassesUsed > 0) {
    evalIssues.push({
      code: "director_style_drift_repaired",
      category: "style",
      severity: "warning",
      message: `Initial storyboard required ${cp.styleRepairPassesUsed} Permanent Anime Style Lock repair pass(es).`,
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

  cp.nextStage = "completed";
  syncLedgerRecords();
  const resourceSummary = resourceLedger.summarize();

  const finalResult: RunDeepSeekAiBrainResult = {
    identity: SHAA_AI_BRAIN_IDENTITY,
    fixedModel,
    story: enforcedStyle.story,
    strippedOfficialSlugs: cp.strippedOfficialSlugs,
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
      stagesExecuted: cp.stagesExecuted,
      revisionPassesUsed: cp.revisionPassesUsed,
      styleRepairPassesUsed: cp.styleRepairPassesUsed,
      plan: cp.plan,
      initialScriptScore,
      finalScriptScore: scriptValidation.overallScore,
      finalSelfCritique: cp.selfCritique,
      preStoryboardGatePassed: scriptValidation.passed,
      styleLockPassed: enforcedStyle.report.passed,
      ruleEnginePassed: ruleReport.passed,
      multiLayerCompositeScore: multiLayerEvaluation.compositeScore,
    },
    deepseekMeta: aggregatedMeta,
    billedCostUsd: aggregatedMeta.usage.estimatedCostUsd,
  };

  return {
    done: true,
    executedStage: "finalize",
    checkpoint: cp,
    finalResult,
  };
}

// ============================================================================
// Primary 8-Stage DeepSeek AI Brain Orchestrator (Drives Atomic Checkpoints)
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
  let checkpoint = createInitialAiBrainCheckpoint(input);
  const runtime = prepareBrainRuntime(input, checkpoint);
  const maxSafetySteps = 16;

  for (let i = 0; i < maxSafetySteps; i += 1) {
    const step = await advanceDeepSeekAiBrainStage(input, checkpoint, runtime);
    checkpoint = step.checkpoint;
    if (step.done && step.finalResult) {
      return step.finalResult;
    }
  }

  throw new ProviderError({
    provider: "sumopod",
    code: "UNKNOWN_ERROR",
    retryable: false,
    message: "SHAA AI Brain exceeded maximum internal stage transitions without finalizing.",
  });
}
