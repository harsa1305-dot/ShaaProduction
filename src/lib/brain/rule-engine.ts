import {
  structuredStoryOutputSchema,
  type ProjectSummaryRecord,
  type StructuredStoryOutput,
} from "@/lib/creative/types";
import { OFFICIAL_MASCOTS } from "@/lib/mascots/official-mascots";
import {
  PROTECTED_OWNER_CONTROLS,
  type AutonomousBrainActionId,
  type ProtectedOwnerControlId,
} from "./brain-identity";
import type {
  PermanentAnimeStyleLock,
  StyleLockValidationReport,
} from "./permanent-style-lock";
import type { ScriptQualityValidationReport } from "./script-quality-validator";

/**
 * Deterministic Rule Engine — strictly separated from AI creative decision-making.
 *
 * Enforces:
 *   - Production constraints (duration, scene bounds, output schema, asset completeness)
 *   - Security & owner authorization boundaries
 *   - Completed asset & run immutability protection
 *   - Strict boundary between Autonomous Creative Actions and Protected Owner Controls
 *
 * AI creative reasoning can NEVER bypass or override deterministic Rule Engine verdicts.
 */

export type BrainRequestedAction = AutonomousBrainActionId | ProtectedOwnerControlId;

export interface RuleEngineActionDecision {
  action: BrainRequestedAction;
  allowed: boolean;
  classification: "autonomous_allowed" | "protected_owner_control";
  requiresExplicitOwnerApproval: boolean;
  reason: string;
}

export interface DeterministicRuleCheck {
  ruleId: string;
  category:
    | "duration"
    | "format"
    | "assets"
    | "security"
    | "authorization"
    | "asset_protection"
    | "style_canon";
  passed: boolean;
  severity: "blocking" | "warning";
  detail: string;
}

export interface RuleEngineReport {
  passed: boolean;
  blockingViolations: DeterministicRuleCheck[];
  warnings: DeterministicRuleCheck[];
  checks: DeterministicRuleCheck[];
  evaluatedAt: string;
}

const PROTECTED_CONTROL_SET = new Set<string>(PROTECTED_OWNER_CONTROLS);

const ABSOLUTELY_FORBIDDEN_AUTONOMOUS_ACTIONS = new Set<ProtectedOwnerControlId>([
  "production_code_self_modification",
]);

/**
 * Deterministically authorizes or blocks an action requested by SHAA AI Brain.
 * Protected Owner Controls are ALWAYS blocked for autonomous AI execution.
 */
export function authorizeBrainAction(params: {
  action: BrainRequestedAction;
  actor: "ai_brain_autonomous" | "verified_owner";
  explicitOwnerApproval?: boolean;
}): RuleEngineActionDecision {
  const isProtected = PROTECTED_CONTROL_SET.has(params.action);

  if (!isProtected) {
    return {
      action: params.action,
      allowed: true,
      classification: "autonomous_allowed",
      requiresExplicitOwnerApproval: false,
      reason: `Action '${params.action}' is within SHAA AI Brain's autonomous operational boundary.`,
    };
  }

  const protectedId = params.action as ProtectedOwnerControlId;

  if (ABSOLUTELY_FORBIDDEN_AUTONOMOUS_ACTIONS.has(protectedId)) {
    return {
      action: params.action,
      allowed: false,
      classification: "protected_owner_control",
      requiresExplicitOwnerApproval: true,
      reason:
        "Autonomous self-modification of Production source code is strictly prohibited.",
    };
  }

  if (params.actor === "verified_owner" && params.explicitOwnerApproval === true) {
    return {
      action: params.action,
      allowed: true,
      classification: "protected_owner_control",
      requiresExplicitOwnerApproval: true,
      reason: `Protected owner control '${params.action}' authorized explicitly by verified studio owner.`,
    };
  }

  return {
    action: params.action,
    allowed: false,
    classification: "protected_owner_control",
    requiresExplicitOwnerApproval: true,
    reason: `Protected owner control '${params.action}' cannot be mutated autonomously by AI Brain — requires explicit verified owner approval.`,
  };
}

/**
 * Evaluates deterministic pre-production rules before invoking DeepSeek AI Brain.
 */
export function evaluatePreProductionRules(params: {
  project: ProjectSummaryRecord;
  ownerAuthenticated: boolean;
  executionMode: "draft_template" | "live_deepseek";
  confirmDeepSeekCall: boolean;
  fixedModelConfigured: boolean;
}): RuleEngineReport {
  const checks: DeterministicRuleCheck[] = [];

  checks.push({
    ruleId: "owner_auth_required",
    category: "authorization",
    passed: params.ownerAuthenticated,
    severity: "blocking",
    detail: params.ownerAuthenticated
      ? "Verified studio owner authentication confirmed."
      : "Unauthenticated or non-owner execution rejected.",
  });

  const validDuration =
    Number.isInteger(params.project.targetDurationSeconds) &&
    params.project.targetDurationSeconds >= 4 &&
    params.project.targetDurationSeconds <= 900;
  checks.push({
    ruleId: "target_duration_bounds",
    category: "duration",
    passed: validDuration,
    severity: "blocking",
    detail: validDuration
      ? `Target duration ${params.project.targetDurationSeconds}s is within supported production bounds (4..900s).`
      : `Invalid target duration ${params.project.targetDurationSeconds}s (must be integer 4..900s).`,
  });

  const validAspect =
    params.project.aspectRatio === "16:9" || params.project.aspectRatio === "9:16";
  checks.push({
    ruleId: "aspect_ratio_format",
    category: "format",
    passed: validAspect,
    severity: "blocking",
    detail: validAspect
      ? `Aspect ratio ${params.project.aspectRatio} complies with 16:9 / 9:16 publishing formats.`
      : `Unsupported aspect ratio '${params.project.aspectRatio}'.`,
  });

  if (params.executionMode === "live_deepseek") {
    checks.push({
      ruleId: "live_deepseek_owner_confirmation",
      category: "authorization",
      passed: params.confirmDeepSeekCall,
      severity: "blocking",
      detail: params.confirmDeepSeekCall
        ? "Explicit owner confirmation received for live DeepSeek invocation."
        : "Live DeepSeek execution blocked without explicit owner confirmation.",
    });

    checks.push({
      ruleId: "fixed_model_available",
      category: "security",
      passed: params.fixedModelConfigured,
      severity: "blocking",
      detail: params.fixedModelConfigured
        ? "Fixed DeepSeek model configuration verified."
        : "Fixed DeepSeek model unavailable (DEEPSEEK_API_KEY missing) — no automatic fallback permitted.",
    });
  }

  const blockingViolations = checks.filter((c) => !c.passed && c.severity === "blocking");
  const warnings = checks.filter((c) => !c.passed && c.severity === "warning");

  return {
    passed: blockingViolations.length === 0,
    blockingViolations,
    warnings,
    checks,
    evaluatedAt: new Date().toISOString(),
  };
}

/**
 * Deterministically validates a generated creative story/storyboard output before
 * allowing it to pass into downstream production.
 */
export function evaluateStoryOutputRules(params: {
  project: ProjectSummaryRecord;
  story: StructuredStoryOutput;
  styleLock: PermanentAnimeStyleLock;
  styleValidation: StyleLockValidationReport;
  scriptValidation?: ScriptQualityValidationReport | null;
  ownerRequestedSubtitles?: boolean;
}): RuleEngineReport {
  const checks: DeterministicRuleCheck[] = [];
  const schemaCheck = structuredStoryOutputSchema.safeParse(params.story);
  checks.push({
    ruleId: "output_schema_valid",
    category: "format",
    passed: schemaCheck.success,
    severity: "blocking",
    detail: schemaCheck.success
      ? "Structured output strictly conforms to Zod story/storyboard schema."
      : `Schema validation failed: ${schemaCheck.error.issues.map((i) => i.message).join("; ")}`,
  });

  const sceneCount = params.story.scenes.length;
  const maxAllowedScenes = Math.max(4, Math.ceil(params.project.targetDurationSeconds / 4) + 2);
  const sceneCountValid = sceneCount >= 1 && sceneCount <= maxAllowedScenes;
  checks.push({
    ruleId: "scene_count_bounds",
    category: "assets",
    passed: sceneCountValid,
    severity: "blocking",
    detail: sceneCountValid
      ? `Scene count (${sceneCount}) is within valid bounds (1..${maxAllowedScenes}) for ${params.project.targetDurationSeconds}s.`
      : `Scene count (${sceneCount}) exceeds valid bounds (1..${maxAllowedScenes}).`,
  });

  const invalidSceneDurs = params.story.scenes.filter(
    (s) => !Number.isInteger(s.durationSeconds) || s.durationSeconds < 4 || s.durationSeconds > 12
  );
  checks.push({
    ruleId: "dual_provider_clip_duration_range",
    category: "duration",
    passed: invalidSceneDurs.length === 0,
    severity: "blocking",
    detail:
      invalidSceneDurs.length === 0
        ? "All scenes comply with dual-provider 4..12s clip duration rule."
        : `${invalidSceneDurs.length} scene(s) violate 4..12s clip duration constraint.`,
  });

  const totalSceneDuration = params.story.scenes.reduce((acc, s) => acc + s.durationSeconds, 0);
  const durationDelta = Math.abs(totalSceneDuration - params.project.targetDurationSeconds);
  const maxAllowedDelta = params.project.targetDurationSeconds <= 60 ? 2 : 6;
  checks.push({
    ruleId: "strict_total_duration_match",
    category: "duration",
    passed: durationDelta <= maxAllowedDelta,
    severity: "blocking",
    detail:
      durationDelta <= maxAllowedDelta
        ? `Total scene duration (${totalSceneDuration}s) matches target (${params.project.targetDurationSeconds}s, delta=${durationDelta}s).`
        : `Total scene duration (${totalSceneDuration}s) deviates from target (${params.project.targetDurationSeconds}s) by ${durationDelta}s (max allowed ${maxAllowedDelta}s).`,
  });

  const officialSlugs = new Set<string>(OFFICIAL_MASCOTS.map((m) => m.slug));
  const illegalOfficialOverwrite = (params.story.newCharacters ?? []).some((c) =>
    officialSlugs.has(c.slug.trim().toLowerCase())
  );
  checks.push({
    ruleId: "official_mascot_identity_immutable",
    category: "style_canon",
    passed: !illegalOfficialOverwrite,
    severity: "blocking",
    detail: !illegalOfficialOverwrite
      ? "Official mascots (Neoz, Vara, Yuji) remain immutable and absent from newCharacters."
      : "Blocked attempt to overwrite official mascot identity via newCharacters.",
  });

  const missingStoryboardOrEnv = params.story.scenes.filter(
    (s) => s.storyboards.length === 0 || !s.environmentName.trim()
  );
  checks.push({
    ruleId: "scene_asset_completeness",
    category: "assets",
    passed: missingStoryboardOrEnv.length === 0,
    severity: "blocking",
    detail:
      missingStoryboardOrEnv.length === 0
        ? "Every scene includes storyboard panel(s) and locked environment reference."
        : `${missingStoryboardOrEnv.length} scene(s) missing storyboard panels or environment lock.`,
  });

  checks.push({
    ruleId: "permanent_anime_style_lock",
    category: "style_canon",
    passed: params.styleValidation.passed,
    severity: "blocking",
    detail: params.styleValidation.passed
      ? `Permanent Anime Style Lock (${params.styleLock.referenceInspiration}) verified (${params.styleValidation.score}/100).`
      : `Permanent Anime Style Lock detected ${params.styleValidation.blockingCount} blocking drift violation(s).`,
  });

  // Subtitles remain disabled by default unless explicitly requested by owner
  if (!params.ownerRequestedSubtitles) {
    const anyForcedSubtitles = params.story.scenes.some(
      (s) => s.subtitleDirection?.speakerStyled === true
    );
    checks.push({
      ruleId: "subtitles_disabled_by_default",
      category: "format",
      passed: !anyForcedSubtitles,
      severity: "warning",
      detail: !anyForcedSubtitles
        ? "Subtitles remain disabled by default (owner opt-in respected)."
        : "One or more scenes enabled speaker-styled subtitles without explicit owner opt-in.",
    });
  }

  if (params.scriptValidation) {
    checks.push({
      ruleId: "script_quality_pre_storyboard_gate",
      category: "duration",
      passed: params.scriptValidation.passed,
      severity: "blocking",
      detail: params.scriptValidation.passed
        ? `Script quality & natural duration gate passed (${params.scriptValidation.overallScore}/100).`
        : `Script quality gate failed: ${params.scriptValidation.blockingIssues.join("; ")}`,
    });
  }

  const blockingViolations = checks.filter((c) => !c.passed && c.severity === "blocking");
  const warnings = checks.filter((c) => !c.passed && c.severity === "warning");

  return {
    passed: blockingViolations.length === 0,
    blockingViolations,
    warnings,
    checks,
    evaluatedAt: new Date().toISOString(),
  };
}

/**
 * Protects completed production runs and finalized video/audio assets from status reversion,
 * timestamp tampering, or unauthorized deletion.
 */
export function evaluateCompletedAssetProtectionRules(params: {
  currentStatus: string;
  currentCompletedAt: string | null;
  proposedStatus?: string;
  proposedCompletedAt?: string | null;
  requestedDelete?: boolean;
  explicitOwnerApproval?: boolean;
}): RuleEngineReport {
  const checks: DeterministicRuleCheck[] = [];
  const isCompleted = params.currentStatus === "completed";

  if (isCompleted && params.proposedStatus && params.proposedStatus !== "completed") {
    checks.push({
      ruleId: "completed_run_status_immutable",
      category: "asset_protection",
      passed: false,
      severity: "blocking",
      detail: `Blocked status reversion from 'completed' to '${params.proposedStatus}'. Create a new run ID instead.`,
    });
  } else {
    checks.push({
      ruleId: "completed_run_status_immutable",
      category: "asset_protection",
      passed: true,
      severity: "blocking",
      detail: "Completed production run status protection intact.",
    });
  }

  if (
    isCompleted &&
    params.currentCompletedAt &&
    params.proposedCompletedAt !== undefined &&
    params.proposedCompletedAt !== params.currentCompletedAt
  ) {
    checks.push({
      ruleId: "completed_at_immutable",
      category: "asset_protection",
      passed: false,
      severity: "blocking",
      detail: "Blocked attempt to mutate or clear completed_at on a completed run.",
    });
  }

  if (params.requestedDelete && !params.explicitOwnerApproval) {
    checks.push({
      ruleId: "final_asset_delete_protected",
      category: "asset_protection",
      passed: false,
      severity: "blocking",
      detail: "Blocked autonomous deletion of completed final asset — requires explicit owner authorization.",
    });
  }

  const blockingViolations = checks.filter((c) => !c.passed && c.severity === "blocking");
  const warnings = checks.filter((c) => !c.passed && c.severity === "warning");

  return {
    passed: blockingViolations.length === 0,
    blockingViolations,
    warnings,
    checks,
    evaluatedAt: new Date().toISOString(),
  };
}
