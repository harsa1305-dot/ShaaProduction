/**
 * SHAA AI Brain — Canonical Final Architectural Identity & Internal Mode Registry.
 *
 * Single Central Intelligence powered exclusively by the owner's configured fixed
 * DeepSeek model (Sumopod). Internal roles (Research, Reasoning, Writing, Director,
 * Critic, Learning) are structured work modes of ONE AI Brain — NEVER separate models
 * or independent autonomous agents.
 */

export type BrainInternalModeId =
  | "research"
  | "reasoning"
  | "writing"
  | "director"
  | "critic"
  | "learning";

export type ProtectedOwnerControlId =
  | "model_switch"
  | "provider_switch"
  | "voice_bible_mutation"
  | "voice_id_mutation"
  | "security_settings"
  | "spending_authorization"
  | "destructive_operation"
  | "delete_final_asset"
  | "production_code_self_modification"
  | "override_presenter_selection";

export type AutonomousBrainActionId =
  | "plan_story"
  | "restructure_story"
  | "create_storyboard"
  | "revise_scene"
  | "fix_dialogue"
  | "set_visual_direction"
  | "run_risk_adaptive_research"
  | "correct_output"
  | "diagnose_failure"
  | "bounded_recovery_retry"
  | "select_supporting_mascots"
  | "direct_scene_voice_emotion"
  | "update_rag_validated"
  | "update_learning_memory"
  | "run_sandbox_experiment";

export interface BrainInternalModeSpec {
  id: BrainInternalModeId;
  label: string;
  responsibilities: readonly string[];
  usesSingleFixedModel: true;
  isIndependentAgent: false;
}

export interface ShaaAiBrainIdentityManifest {
  readonly system: "SHAA AI Brain";
  readonly version: "shaa-ai-brain.v2";
  readonly primaryModelProvider: "sumopod";
  readonly primaryModelFamily: "DeepSeek";
  readonly modelStrategy: "FIXED";
  readonly resourceManagement: "MAXIMUM_INTELLIGENCE";
  readonly autonomy: "FULL_AUTONOMY";
  readonly reasoning: "DEEP_REASONING";
  readonly learning: "HYBRID_DATASET_LEARNING";
  readonly memory: "ADAPTIVE_PERSISTENT_MEMORY";
  readonly research: "RISK_ADAPTIVE_RESEARCH";
  readonly improvement: "CONTINUOUS_SELF_IMPROVEMENT";
  readonly specialization: "SINGLE_BRAIN";
  readonly qualityEvaluation: "MULTI_LAYER_EVALUATION";
  readonly conflictResolution: "MULTI_SOURCE_COMPARISON";
  readonly failureRecovery: "AUTONOMOUS_BOUNDED_RECOVERY";
  readonly duration: "STRICT_DURATION";
  readonly internalModes: readonly BrainInternalModeSpec[];
  readonly protectedOwnerControls: readonly ProtectedOwnerControlId[];
}

export const BRAIN_INTERNAL_MODES: readonly BrainInternalModeSpec[] = Object.freeze([
  {
    id: "research",
    label: "Research Mode",
    responsibilities: [
      "Collect and verify evidence via risk-adaptive search and page reading",
      "Compare independent sources and classify verified/supported/disputed/unverified claims",
      "Assess credibility, publication date, provenance, and relevance",
    ],
    usesSingleFixedModel: true,
    isIndependentAgent: false,
  },
  {
    id: "reasoning",
    label: "Reasoning Mode",
    responsibilities: [
      "Analyze problem structure, causal chains, audience, and target duration",
      "Synthesize validated memory, RAG knowledge, and research evidence",
      "Formulate adaptive production strategy obeying deterministic Rule Engine constraints",
    ],
    usesSingleFixedModel: true,
    isIndependentAgent: false,
  },
  {
    id: "writing",
    label: "Writing Mode",
    responsibilities: [
      "Draft stories, scripts, spoken dialogues, and narrations at natural speaking cadence",
      "Maintain strict cast discipline and character personality consistency (Neoz, Vara, Yuji)",
      "Align hook, main body, and closing tightly with strict duration budgets",
    ],
    usesSingleFixedModel: true,
    isIndependentAgent: false,
  },
  {
    id: "director",
    label: "Director Mode",
    responsibilities: [
      "Direct 2D Japanese TV anime visuals strictly under Permanent Anime Style Lock",
      "Choreograph scenes, shot variety, framing, expressions, physical acting, tempo, and transitions",
      "Direct per-scene voice emotions, intonation cues, and timing without changing Voice IDs",
    ],
    usesSingleFixedModel: true,
    isIndependentAgent: false,
  },
  {
    id: "critic",
    label: "Critic Mode",
    responsibilities: [
      "Audit drafts and storyboards objectively for logic, factual accuracy, repetition, and completeness",
      "Detect style drift, character canon breaks, and pacing overflows before production",
      "Produce concrete semantic fix instructions for bounded autonomous revision",
    ],
    usesSingleFixedModel: true,
    isIndependentAgent: false,
  },
  {
    id: "learning",
    label: "Learning Mode",
    responsibilities: [
      "Analyze multi-layer evaluation outcomes and recurring failure patterns",
      "Curate validated knowledge and lessons into RAG and Learning Memory",
      "Run sandboxed benchmark experiments and propose validated promotions with rollback",
    ],
    usesSingleFixedModel: true,
    isIndependentAgent: false,
  },
]);

export const PROTECTED_OWNER_CONTROLS: readonly ProtectedOwnerControlId[] = Object.freeze([
  "model_switch",
  "provider_switch",
  "voice_bible_mutation",
  "voice_id_mutation",
  "security_settings",
  "spending_authorization",
  "destructive_operation",
  "delete_final_asset",
  "production_code_self_modification",
  "override_presenter_selection",
]);

export const SHAA_AI_BRAIN_IDENTITY: ShaaAiBrainIdentityManifest = Object.freeze({
  system: "SHAA AI Brain",
  version: "shaa-ai-brain.v2",
  primaryModelProvider: "sumopod",
  primaryModelFamily: "DeepSeek",
  modelStrategy: "FIXED",
  resourceManagement: "MAXIMUM_INTELLIGENCE",
  autonomy: "FULL_AUTONOMY",
  reasoning: "DEEP_REASONING",
  learning: "HYBRID_DATASET_LEARNING",
  memory: "ADAPTIVE_PERSISTENT_MEMORY",
  research: "RISK_ADAPTIVE_RESEARCH",
  improvement: "CONTINUOUS_SELF_IMPROVEMENT",
  specialization: "SINGLE_BRAIN",
  qualityEvaluation: "MULTI_LAYER_EVALUATION",
  conflictResolution: "MULTI_SOURCE_COMPARISON",
  failureRecovery: "AUTONOMOUS_BOUNDED_RECOVERY",
  duration: "STRICT_DURATION",
  internalModes: BRAIN_INTERNAL_MODES,
  protectedOwnerControls: PROTECTED_OWNER_CONTROLS,
});
