import {
  buildIntelligentDurationPlan,
  countSpokenWords,
  estimateScriptDuration,
  NATURAL_SPEAKING_RATES,
  type DurationLanguage,
  type IntelligentDurationPlan,
  type ScriptDurationEstimate,
  type ScriptSceneTimingInput,
} from "./duration-planner";

/**
 * Strict Duration Engine for SHAA AI Brain.
 *
 * Extends `duration-planner.ts` to account for ALL 11 production timing factors:
 *   1. Dialogue length (words + chars)
 *   2. Natural speaking speed (never forces unnatural sped-up voice!)
 *   3. Conversational & dramatic pauses
 *   4. Facial expression hold beats
 *   5. Character reaction beats
 *   6. Physical movement & gesture beats
 *   7. Action duration
 *   8. Scene transitions
 *   9. Environment/scene change establishment beats
 *  10. Storytelling tempo profile
 *  11. Final rendered audio & video duration alignment
 *
 * Implements the 5-step autonomous duration resolution workflow:
 *   1. Re-arrange scene durations (rebalance 4..12s slots)
 *   2. Condense/adjust dialogue semantically (NEVER speeds up speech!)
 *   3. Adjust tempo, expression/reaction holds, and action beats
 *   4. Re-evaluate total 11-factor duration fit
 *   5. Report an explicit conflict if target duration cannot be satisfied without harming quality.
 */

export type StorytellingTempoProfile =
  | "brisk_short_form"
  | "balanced_explainer"
  | "measured_documentary"
  | "poetic_cinematic";

export interface StrictSceneTimingInput extends ScriptSceneTimingInput {
  environmentName?: string;
  characterCount?: number;
  expressionHoldSeconds?: number;
  reactionBeatSeconds?: number;
  movementSeconds?: number;
  transitionSeconds?: number;
}

export interface StrictSceneTimingBreakdown {
  sceneNumber: number;
  allocatedSeconds: number;
  wordCount: number;
  spokenSeconds: number;
  pauseSeconds: number;
  expressionSeconds: number;
  reactionSeconds: number;
  movementAndActionSeconds: number;
  sceneChangeEstablishmentSeconds: number;
  transitionSeconds: number;
  tempoAdjustedTotalSeconds: number;
  deltaSeconds: number;
  fitStatus: "optimal" | "too_long" | "too_short";
}

export interface StrictDurationEvaluation {
  targetDurationSeconds: number;
  language: DurationLanguage;
  tempoProfile: StorytellingTempoProfile;
  tempoMultiplier: number;
  baseScriptEstimate: ScriptDurationEstimate;
  breakdown: {
    spokenSeconds: number;
    pauseSeconds: number;
    expressionSeconds: number;
    reactionSeconds: number;
    movementAndActionSeconds: number;
    sceneChangeEstablishmentSeconds: number;
    transitionSeconds: number;
    totalEstimatedSeconds: number;
  };
  finalMediaCheck: {
    evaluated: boolean;
    renderedVideoSeconds: number | null;
    renderedAudioSeconds: number | null;
    videoTargetDeltaSeconds: number | null;
    audioVideoDriftSeconds: number | null;
    passed: boolean | null;
  };
  deltaSeconds: number;
  wouldForceUnnaturalSpeedup: boolean;
  strictFitStatus: "strict_pass" | "adjustable_overflow" | "adjustable_underflow" | "unresolvable_conflict";
  perScene: StrictSceneTimingBreakdown[];
  adjustmentSteps: string[];
  conflictReport: string | null;
}

const TEMPO_MULTIPLIERS: Record<StorytellingTempoProfile, number> = {
  brisk_short_form: 0.96,
  balanced_explainer: 1.0,
  measured_documentary: 1.04,
  poetic_cinematic: 1.07,
};

export function resolveStorytellingTempoProfile(params: {
  contentType: "entertainment" | "informational";
  targetDurationSeconds: number;
  presentationStyle?: string | null;
}): StorytellingTempoProfile {
  if (params.targetDurationSeconds <= 65) return "brisk_short_form";
  if (params.contentType === "entertainment") return "poetic_cinematic";
  if (
    params.presentationStyle === "documentary" ||
    params.presentationStyle === "investigative"
  ) {
    return "measured_documentary";
  }
  return "balanced_explainer";
}

/**
 * Evaluates full 11-factor Strict Duration compliance across all scenes plus optional
 * final rendered video/audio durations.
 */
export function evaluateStrictDuration(params: {
  scenes: ReadonlyArray<StrictSceneTimingInput>;
  targetDurationSeconds: number;
  language: DurationLanguage;
  contentType: "entertainment" | "informational";
  presentationStyle?: string | null;
  renderedVideoSeconds?: number | null;
  renderedAudioSeconds?: number | null;
}): StrictDurationEvaluation {
  const targetSec = Math.max(4, Math.round(params.targetDurationSeconds));
  const rate = NATURAL_SPEAKING_RATES[params.language];
  const tempoProfile = resolveStorytellingTempoProfile({
    contentType: params.contentType,
    targetDurationSeconds: targetSec,
    presentationStyle: params.presentationStyle,
  });
  const tempoMultiplier = TEMPO_MULTIPLIERS[tempoProfile];

  const baseScriptEstimate = estimateScriptDuration({
    scenes: params.scenes,
    targetDurationSeconds: targetSec,
    language: params.language,
  });

  let totalSpoken = 0;
  let totalPause = 0;
  let totalExpr = 0;
  let totalReact = 0;
  let totalMoveAction = 0;
  let totalSceneChange = 0;
  let totalTransition = 0;

  const perScene: StrictSceneTimingBreakdown[] = [];
  let prevEnv = "";

  for (let i = 0; i < params.scenes.length; i += 1) {
    const sc = params.scenes[i]!;
    const alloc = Math.max(4, sc.allocatedSeconds);
    const charCount = Math.max(1, sc.characterCount ?? 1);
    const envNorm = (sc.environmentName ?? "").trim().toLowerCase();
    const isEnvChange = i > 0 && Boolean(envNorm) && envNorm !== prevEnv;
    if (envNorm) prevEnv = envNorm;

    let words = 0;
    let spoken = 0;
    let pause = 0;
    for (let j = 0; j < sc.dialogueLines.length; j += 1) {
      const line = sc.dialogueLines[j]!;
      const w = countSpokenWords(line.text);
      words += w;
      const byWords = w / rate.naturalWordsPerSec;
      const byChars = line.text.trim().length / rate.naturalCharsPerSec;
      spoken += w > 0 ? Math.max(byWords, byChars * 0.85) : 0;

      const pBefore =
        typeof line.pauseBeforeMs === "number" && Number.isFinite(line.pauseBeforeMs)
          ? Math.min(2.5, Math.max(0, line.pauseBeforeMs / 1000))
          : j === 0
            ? 0.16
            : rate.defaultTurnPauseSec;
      const pAfter =
        typeof line.pauseAfterMs === "number" && Number.isFinite(line.pauseAfterMs)
          ? Math.min(2.5, Math.max(0, line.pauseAfterMs / 1000))
          : 0.14;
      pause += pBefore + pAfter;
    }

    const expressionSeconds =
      typeof sc.expressionHoldSeconds === "number"
        ? Math.max(0, sc.expressionHoldSeconds)
        : params.contentType === "entertainment"
          ? 0.35
          : 0.2;

    const reactionSeconds =
      typeof sc.reactionBeatSeconds === "number"
        ? Math.max(0, sc.reactionBeatSeconds)
        : charCount > 1
          ? 0.35
          : 0.15;

    const movementAndActionSeconds =
      typeof sc.movementSeconds === "number" || typeof sc.actionBeatSeconds === "number"
        ? Math.max(0.2, (sc.movementSeconds ?? 0) + (sc.actionBeatSeconds ?? 0.35))
        : Math.max(0.35, alloc * 0.08);

    const sceneChangeEstablishmentSeconds = isEnvChange ? 0.35 : 0;
    const transitionSeconds =
      typeof sc.transitionSeconds === "number"
        ? Math.max(0, sc.transitionSeconds)
        : i > 0
          ? rate.defaultTransitionSec
          : 0;

    // Tempo gently affects non-speech dramatic pacing (NEVER compresses speech above natural WPM!)
    const nonSpeechRaw =
      pause +
      expressionSeconds +
      reactionSeconds +
      movementAndActionSeconds +
      sceneChangeEstablishmentSeconds +
      transitionSeconds;
    const sceneTotal = Math.round((spoken + nonSpeechRaw * tempoMultiplier) * 100) / 100;
    const delta = Math.round((sceneTotal - alloc) * 100) / 100;

    const fitStatus: StrictSceneTimingBreakdown["fitStatus"] =
      sceneTotal > alloc * 1.18
        ? "too_long"
        : sceneTotal < alloc * 0.52 && sc.dialogueLines.length > 0
          ? "too_short"
          : "optimal";

    totalSpoken += spoken;
    totalPause += pause;
    totalExpr += expressionSeconds;
    totalReact += reactionSeconds;
    totalMoveAction += movementAndActionSeconds;
    totalSceneChange += sceneChangeEstablishmentSeconds;
    totalTransition += transitionSeconds;

    perScene.push({
      sceneNumber: sc.sceneNumber,
      allocatedSeconds: alloc,
      wordCount: words,
      spokenSeconds: Math.round(spoken * 100) / 100,
      pauseSeconds: Math.round(pause * 100) / 100,
      expressionSeconds: Math.round(expressionSeconds * 100) / 100,
      reactionSeconds: Math.round(reactionSeconds * 100) / 100,
      movementAndActionSeconds: Math.round(movementAndActionSeconds * 100) / 100,
      sceneChangeEstablishmentSeconds,
      transitionSeconds,
      tempoAdjustedTotalSeconds: sceneTotal,
      deltaSeconds: delta,
      fitStatus,
    });
  }

  const totalNonSpeech =
    (totalPause +
      totalExpr +
      totalReact +
      totalMoveAction +
      totalSceneChange +
      totalTransition) *
    tempoMultiplier;
  const totalEstimatedSeconds = Math.round((totalSpoken + totalNonSpeech) * 100) / 100;
  const deltaSeconds = Math.round((totalEstimatedSeconds - targetSec) * 100) / 100;
  const ratio = totalEstimatedSeconds / targetSec;

  const wouldForceUnnaturalSpeedup =
    baseScriptEstimate.wouldForceUnnaturalSpeedup || ratio > 1.16;

  // Optional final rendered audio & video check
  const hasFinalMedia =
    typeof params.renderedVideoSeconds === "number" &&
    Number.isFinite(params.renderedVideoSeconds);
  const videoTargetDelta = hasFinalMedia
    ? Math.round((params.renderedVideoSeconds! - targetSec) * 100) / 100
    : null;
  const avDrift =
    hasFinalMedia &&
    typeof params.renderedAudioSeconds === "number" &&
    Number.isFinite(params.renderedAudioSeconds)
      ? Math.round(
          Math.abs(params.renderedVideoSeconds! - params.renderedAudioSeconds!) * 1000
        ) / 1000
      : null;
  const finalMediaPassed = hasFinalMedia
    ? Math.abs(videoTargetDelta ?? 0) <= Math.max(2.5, targetSec * 0.05) &&
      (avDrift === null || avDrift <= 0.35)
    : null;

  const adjustmentSteps: string[] = [];
  let strictFitStatus: StrictDurationEvaluation["strictFitStatus"] = "strict_pass";
  let conflictReport: string | null = null;

  if (wouldForceUnnaturalSpeedup) {
    const excessSec = Math.max(0.5, deltaSeconds);
    const excessWords = Math.max(4, Math.round(excessSec * rate.naturalWordsPerSec));
    adjustmentSteps.push(
      `1. Re-arrange scene allocations: shift slack from short scenes into over-budget scenes while preserving integer 4..12s slots summing to ${targetSec}s.`
    );
    adjustmentSteps.push(
      `2. Adjust dialogue semantically: condense ~${excessWords} excess word(s) by distilling verbose phrasing without cutting core takeaways and WITHOUT speeding up TTS delivery.`
    );
    adjustmentSteps.push(
      `3. Tune tempo & beats: trim redundant expression/transition holds only where natural acting allows (keep breathing room intact).`
    );
    adjustmentSteps.push(
      `4. Re-evaluate full 11-factor runtime until ratio <= 1.15 and WPM <= ${rate.maxComfortableWpm}.`
    );

    if (ratio > 1.55) {
      strictFitStatus = "unresolvable_conflict";
      conflictReport = `Duration conflict: drafted content requires ~${totalEstimatedSeconds}s (ratio ${ratio.toFixed(2)}x) vs strict target ${targetSec}s. Compressing further would damage story clarity or force unnatural fast speech — owner should narrow topic scope or increase target duration to >= ${Math.ceil(totalEstimatedSeconds)}s.`;
      adjustmentSteps.push(`5. Conflict escalated: ${conflictReport}`);
    } else {
      strictFitStatus = "adjustable_overflow";
    }
  } else if (ratio < 0.68) {
    strictFitStatus = "adjustable_underflow";
    adjustmentSteps.push(
      `1. Enrich narrative beats with purposeful dialogue or expressive anime acting holds to fill ${Math.abs(deltaSeconds).toFixed(1)}s underflow naturally without empty filler.`
    );
  }

  if (hasFinalMedia && finalMediaPassed === false) {
    strictFitStatus = "unresolvable_conflict";
    conflictReport = `Final rendered media duration mismatch: video=${params.renderedVideoSeconds}s (delta ${videoTargetDelta}s vs target ${targetSec}s), A/V drift=${avDrift ?? "n/a"}s.`;
  }

  return {
    targetDurationSeconds: targetSec,
    language: params.language,
    tempoProfile,
    tempoMultiplier,
    baseScriptEstimate,
    breakdown: {
      spokenSeconds: Math.round(totalSpoken * 100) / 100,
      pauseSeconds: Math.round(totalPause * 100) / 100,
      expressionSeconds: Math.round(totalExpr * 100) / 100,
      reactionSeconds: Math.round(totalReact * 100) / 100,
      movementAndActionSeconds: Math.round(totalMoveAction * 100) / 100,
      sceneChangeEstablishmentSeconds: Math.round(totalSceneChange * 100) / 100,
      transitionSeconds: Math.round(totalTransition * 100) / 100,
      totalEstimatedSeconds,
    },
    finalMediaCheck: {
      evaluated: hasFinalMedia,
      renderedVideoSeconds: params.renderedVideoSeconds ?? null,
      renderedAudioSeconds: params.renderedAudioSeconds ?? null,
      videoTargetDeltaSeconds: videoTargetDelta,
      audioVideoDriftSeconds: avDrift,
      passed: finalMediaPassed,
    },
    deltaSeconds,
    wouldForceUnnaturalSpeedup,
    strictFitStatus,
    perScene,
    adjustmentSteps,
    conflictReport,
  };
}

/**
 * Re-exports base Intelligent Duration Plan builder with strict tempo metadata attached.
 */
export function buildStrictDurationBlueprint(input: {
  targetDurationSeconds: number;
  language: DurationLanguage;
  contentType: "entertainment" | "informational";
  ideaPrompt: string;
  presentationStyle?: string | null;
  verifiedFactCount?: number;
}): {
  plan: IntelligentDurationPlan;
  tempoProfile: StorytellingTempoProfile;
  tempoMultiplier: number;
} {
  const plan = buildIntelligentDurationPlan(input);
  const tempoProfile = resolveStorytellingTempoProfile({
    contentType: input.contentType,
    targetDurationSeconds: input.targetDurationSeconds,
    presentationStyle: input.presentationStyle,
  });
  return {
    plan,
    tempoProfile,
    tempoMultiplier: TEMPO_MULTIPLIERS[tempoProfile],
  };
}
