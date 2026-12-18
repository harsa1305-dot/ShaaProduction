import { splitDurationIntoDualProviderClips } from "@/lib/production/clip-planner";
import {
  parseProductionDurationAndQuantityIntent,
  type ProductionOutputIntent,
} from "./duration-intent-parser";

export type DurationLanguage = "id" | "en";

export interface NaturalSpeakingRateSpec {
  language: DurationLanguage;
  /** Natural conversational pace in words per second (never rushed or sped-up!). */
  naturalWordsPerSec: number;
  minComfortableWpm: number;
  maxComfortableWpm: number;
  /** Average spoken characters per second for secondary sanity check. */
  naturalCharsPerSec: number;
  /** Standard inter-turn conversational breath gap in seconds. */
  defaultTurnPauseSec: number;
  /** Standard cut/transition breathing rhythm per scene boundary in seconds. */
  defaultTransitionSec: number;
}

export const NATURAL_SPEAKING_RATES: Readonly<
  Record<DurationLanguage, NaturalSpeakingRateSpec>
> = {
  id: {
    language: "id",
    naturalWordsPerSec: 2.3, // ~138 WPM natural Bahasa Indonesia
    minComfortableWpm: 115,
    maxComfortableWpm: 162,
    naturalCharsPerSec: 14.5,
    defaultTurnPauseSec: 0.25,
    defaultTransitionSec: 0.2,
  },
  en: {
    language: "en",
    naturalWordsPerSec: 2.5, // ~150 WPM natural English
    minComfortableWpm: 125,
    maxComfortableWpm: 175,
    naturalCharsPerSec: 14.0,
    defaultTurnPauseSec: 0.22,
    defaultTransitionSec: 0.2,
  },
} as const;

export type DurationRealismStatus =
  | "realistic"
  | "tight_requires_prioritization"
  | "unrealistic_scope_for_duration";

export interface DurationRealismVerdict {
  status: DurationRealismStatus;
  requestedScopePointCount: number;
  maxRecommendedKeyPoints: number;
  estimatedMinimumSecondsForFullScope: number;
  targetDurationSeconds: number;
  requiresOwnerDecisionWarning: boolean;
  explanation: { id: string; en: string };
  recommendations: { id: string[]; en: string[] };
}

export interface DurationSectionBudget {
  section: "hook" | "main_body" | "closing";
  allocatedSeconds: number;
  sharePct: number;
  targetWordRange: readonly [number, number];
  actionAndPauseReserveSeconds: number;
  purpose: string;
}

export interface SceneDurationSlot {
  sceneNumber: number;
  section: "hook" | "main_body" | "closing";
  allocatedSeconds: number;
  targetWords: number;
  minWords: number;
  maxWords: number;
  actionAndPauseReserveSeconds: number;
  maxDialogueLines: number;
}

export interface IntelligentDurationPlan {
  targetDurationSeconds: number;
  language: DurationLanguage;
  speakingRate: NaturalSpeakingRateSpec;
  sceneCount: number;
  clipDurations: number[];
  /** Story-driven dynamic scene count envelope for this target duration (not a rigid fixed template). */
  recommendedSceneRange: readonly [number, number];
  /** Intentional visual-only scenes (0 spoken dialogue lines) are allowed when cinema speaks stronger. */
  allowVisualOnlyScenes: true;
  /** Parsed owner production quantity & duration intent (default strictly 1 final video). */
  outputIntent: ProductionOutputIntent;
  /** Total natural spoken words budget across the entire episode (NEVER forces sped-up TTS). */
  totalTargetWordRange: readonly [number, number];
  /** Reserve at end of final scene for clean breathing + 3.5s ShaaProduction end-branding. */
  endingBrandingBreathingSeconds: number;
  sections: {
    hook: DurationSectionBudget;
    mainBody: DurationSectionBudget;
    closing: DurationSectionBudget;
  };
  sceneSlots: SceneDurationSlot[];
  realism: DurationRealismVerdict;
  durationPromptDirectives: string[];
}

export interface ScriptDialogueTimingInput {
  id?: string;
  speakerSlug?: string;
  speakerName?: string;
  text: string;
  pauseBeforeMs?: number;
  pauseAfterMs?: number;
}

export interface ScriptSceneTimingInput {
  sceneNumber: number;
  allocatedSeconds: number;
  actionBeatSeconds?: number;
  dialogueLines: ReadonlyArray<ScriptDialogueTimingInput>;
}

export interface SceneTimingEstimate {
  sceneNumber: number;
  allocatedSeconds: number;
  wordCount: number;
  spokenSeconds: number;
  pauseSeconds: number;
  actionSeconds: number;
  estimatedTotalSeconds: number;
  deltaSeconds: number;
  fitStatus: "optimal" | "too_long" | "too_short";
}

export interface ScriptDurationEstimate {
  targetDurationSeconds: number;
  language: DurationLanguage;
  totalWords: number;
  spokenSeconds: number;
  pauseSeconds: number;
  actionSeconds: number;
  transitionSeconds: number;
  totalEstimatedSeconds: number;
  deltaSeconds: number;
  overflowSeconds: number;
  underflowSeconds: number;
  /** Ratio `estimated / target`. Above `1.15` indicates script would force unnatural sped-up voice! */
  pacingRatio: number;
  effectiveWordsPerMinute: number;
  wouldForceUnnaturalSpeedup: boolean;
  fitStatus: "optimal" | "too_long" | "too_short" | "unnatural_pace";
  perScene: SceneTimingEstimate[];
  rewriteGuidance: string | null;
}

export function countSpokenWords(text: string): number {
  const cleaned = text
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

/**
 * Estimates how many distinct sub-topics/claims the owner's prompt asks to cover,
 * so the Duration Planner can detect unrealistic scope BEFORE writing or production.
 */
export function estimateRequestedTopicScopePoints(params: {
  ideaPrompt: string;
  verifiedFactCount?: number;
}): number {
  const prompt = params.ideaPrompt.trim();
  if (!prompt) return 1;

  // Explicit numbered/bulleted lists or explicit multi-chapter cues
  const explicitCountMatch = prompt.match(/\b(\d{1,2})\s*(fakta|poin|bab|tahap|bagian|topik|dewa|alasan|langkah|facts?|points?|chapters?|steps?|reasons?|topics?|gods?)\b/i);
  const explicitCount = explicitCountMatch ? Math.min(25, Number(explicitCountMatch[1])) : 0;

  const newlineBullets = prompt
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^([-*•]|\d+[.)])\s+/.test(l)).length;

  const commaSegments = prompt
    .split(/[,;]+|\bdan\b|\band\b|\bserta\b/i)
    .map((s) => s.trim())
    .filter((s) => countSpokenWords(s) >= 2).length;

  const hasExhaustiveCue =
    /\b(lengkap\s+dari\s+awal\s+sampai\s+akhir|seluruh\s+sejarah|semua\s+detail|complete\s+history|everything\s+about|all\s+12|semua\s+12|mendalam\s+semua)\b/i.test(
      prompt
    );

  const rawPoints = Math.max(
    1,
    explicitCount,
    newlineBullets,
    Math.min(12, commaSegments),
    hasExhaustiveCue ? 8 : 1
  );

  // Don't inflate purely because autonomous research returned many supporting facts;
  // only count explicit scope requested by the owner.
  return Math.max(1, rawPoints);
}

/**
 * Computes an Intelligent Duration Plan BEFORE writing any script:
 *   - Exact Hook / Main Body / Closing time allocation adapted to 30s, 60s, 3m, 5m, 10m
 *   - Scene-level dual-provider clip slots (4..12s each, summing strictly to target)
 *   - Natural speaking word budget (with breathing/action/transition reserves — ZERO forced speedup)
 *   - Pre-production Duration Realism verdict & actionable recommendations if scope exceeds time
 */
export function buildIntelligentDurationPlan(input: {
  targetDurationSeconds: number;
  language: DurationLanguage;
  contentType: "entertainment" | "informational";
  ideaPrompt: string;
  title?: string;
  targetEpisodes?: number | null;
  verifiedFactCount?: number;
}): IntelligentDurationPlan {
  const targetSec = Math.max(12, Math.min(900, Math.round(input.targetDurationSeconds)));
  const outputIntent = parseProductionDurationAndQuantityIntent({
    ideaPrompt: input.ideaPrompt,
    title: input.title,
    targetDurationSeconds: targetSec,
    targetEpisodes: input.targetEpisodes ?? null,
    contentType: input.contentType,
  });
  const rate = NATURAL_SPEAKING_RATES[input.language];
  const preferredClipSec = targetSec <= 45 ? 6 : targetSec <= 120 ? 8 : 10;
  const clipDurations = splitDurationIntoDualProviderClips(targetSec, preferredClipSec);
  const sceneCount = clipDurations.length;

  // Section share curves adapted dynamically by total duration (not one fixed ratio!)
  let hookShare: number;
  let closingShare: number;
  if (targetSec <= 40) {
    hookShare = 0.2; // ~6s on 30s
    closingShare = 0.2; // ~6s on 30s
  } else if (targetSec <= 90) {
    hookShare = 0.14; // ~8s on 60s
    closingShare = 0.14; // ~8s on 60s
  } else if (targetSec <= 360) {
    hookShare = 0.08; // ~24s on 300s (5 min)
    closingShare = 0.1; // ~30s on 300s (5 min)
  } else {
    hookShare = 0.06; // ~36s on 600s (10 min)
    closingShare = 0.08; // ~48s on 600s (10 min)
  }

  // Assign each clip slot to hook / main_body / closing deterministically
  const hookSlotCount = Math.max(1, Math.min(sceneCount - 2 > 0 ? 3 : 1, Math.round((targetSec * hookShare) / preferredClipSec) || 1));
  const closingSlotCount =
    sceneCount >= 3
      ? Math.max(1, Math.min(3, Math.round((targetSec * closingShare) / preferredClipSec) || 1))
      : 1;

  const actionReserveRatio = input.contentType === "entertainment" ? 0.26 : 0.2;
  const sceneSlots: SceneDurationSlot[] = clipDurations.map((dur, idx) => {
    const section: "hook" | "main_body" | "closing" =
      idx < hookSlotCount
        ? "hook"
        : idx >= sceneCount - closingSlotCount
          ? "closing"
          : "main_body";
    const isFinalScene = idx === sceneCount - 1;
    const transitionReserve = idx > 0 ? rate.defaultTransitionSec : 0;
    const endBrandBuffer = isFinalScene ? Math.min(1.2, dur * 0.18) : 0;
    const actionAndPauseReserve =
      Math.round((dur * actionReserveRatio + transitionReserve + endBrandBuffer) * 100) / 100;
    const speakableSec = Math.max(1.5, dur - actionAndPauseReserve);
    const targetWords = Math.max(4, Math.round(speakableSec * rate.naturalWordsPerSec));
    const minWords = Math.max(2, Math.round(targetWords * 0.65));
    const maxWords = Math.max(minWords + 3, Math.round(targetWords * 1.18));
    const maxDialogueLines = dur <= 6 ? 2 : dur <= 10 ? 3 : 4;

    return {
      sceneNumber: idx + 1,
      section,
      allocatedSeconds: dur,
      targetWords,
      minWords,
      maxWords,
      actionAndPauseReserveSeconds: actionAndPauseReserve,
      maxDialogueLines,
    };
  });

  const summarizeSection = (
    section: "hook" | "main_body" | "closing",
    purpose: string
  ): DurationSectionBudget => {
    const matching = sceneSlots.filter((s) => s.section === section);
    const allocatedSeconds = matching.reduce((acc, s) => acc + s.allocatedSeconds, 0);
    const minW = matching.reduce((acc, s) => acc + s.minWords, 0);
    const maxW = matching.reduce((acc, s) => acc + s.maxWords, 0);
    const reserve = Math.round(matching.reduce((acc, s) => acc + s.actionAndPauseReserveSeconds, 0) * 100) / 100;
    return {
      section,
      allocatedSeconds,
      sharePct: Math.round((allocatedSeconds / targetSec) * 100),
      targetWordRange: [minW, maxW] as const,
      actionAndPauseReserveSeconds: reserve,
      purpose,
    };
  };

  const hookBudget = summarizeSection(
    "hook",
    "Grab attention immediately with concrete visual/narrative hook — zero slow greeting or filler intro."
  );
  const mainBodyBudget = summarizeSection(
    "main_body",
    "Deliver prioritized core facts/story arc in strict causal order with living character action."
  );
  const closingBudget = summarizeSection(
    "closing",
    "Deliver clear synthesis/payoff aligned with the hook and core body, leaving clean room for final branding."
  );

  const totalMinWords = sceneSlots.reduce((acc, s) => acc + s.minWords, 0);
  const totalMaxWords = sceneSlots.reduce((acc, s) => acc + s.maxWords, 0);

  // Duration Realism Analysis BEFORE production!
  const requestedPoints = estimateRequestedTopicScopePoints({
    ideaPrompt: input.ideaPrompt,
    verifiedFactCount: input.verifiedFactCount,
  });
  const secondsPerCorePoint = input.contentType === "informational" ? 12 : 15;
  const maxRecommendedKeyPoints = Math.max(
    1,
    Math.floor(Math.max(12, mainBodyBudget.allocatedSeconds) / secondsPerCorePoint)
  );
  const estimatedMinimumSecondsForFullScope = Math.max(
    24,
    hookBudget.allocatedSeconds +
      closingBudget.allocatedSeconds +
      requestedPoints * secondsPerCorePoint
  );

  let realismStatus: DurationRealismStatus = "realistic";
  if (requestedPoints > maxRecommendedKeyPoints * 2 && estimatedMinimumSecondsForFullScope > targetSec * 1.45) {
    realismStatus = "unrealistic_scope_for_duration";
  } else if (requestedPoints > maxRecommendedKeyPoints) {
    realismStatus = "tight_requires_prioritization";
  }

  const realism: DurationRealismVerdict = {
    status: realismStatus,
    requestedScopePointCount: requestedPoints,
    maxRecommendedKeyPoints,
    estimatedMinimumSecondsForFullScope,
    targetDurationSeconds: targetSec,
    requiresOwnerDecisionWarning: realismStatus === "unrealistic_scope_for_duration",
    explanation: {
      id:
        realismStatus === "unrealistic_scope_for_duration"
          ? `Materi yang diminta mencakup sekitar ${requestedPoints} sub-poin, sedangkan durasi target ${targetSec} detik hanya ideal untuk maksimal ${maxRecommendedKeyPoints} poin inti dengan kecepatan bicara natural (~${Math.round(rate.naturalWordsPerSec * 60)} kata/menit). Memaksakan seluruh materi akan merusak kejelasan atau memaksa suara dipercepat secara tidak natural.`
          : realismStatus === "tight_requires_prioritization"
            ? `Durasi ${targetSec} detik cukup padat untuk ${requestedPoints} poin; AI Brain akan memprioritaskan ${maxRecommendedKeyPoints} poin paling esensial agar pesan utama tetap tuntas secara natural.`
            : `Durasi ${targetSec} detik realistis untuk menyampaikan ${requestedPoints} poin utama secara natural (${totalMinWords}–${totalMaxWords} kata) lengkap dengan jeda dialog dan aksi visual anime.`,
      en:
        realismStatus === "unrealistic_scope_for_duration"
          ? `Requested scope spans ~${requestedPoints} sub-topics, whereas ${targetSec}s realistically accommodates at most ${maxRecommendedKeyPoints} core takeaways at natural speech cadence (~${Math.round(rate.naturalWordsPerSec * 60)} WPM) without unnatural speed-up.`
          : realismStatus === "tight_requires_prioritization"
            ? `Duration ${targetSec}s is tight for ${requestedPoints} topics; AI Brain will prioritize the ${maxRecommendedKeyPoints} highest-impact takeaways cleanly.`
            : `Duration ${targetSec}s is realistic for ${requestedPoints} core point(s) (${totalMinWords}–${totalMaxWords} spoken words) with natural pauses and anime acting beats.`,
    },
    recommendations: {
      id:
        realismStatus === "unrealistic_scope_for_duration"
          ? [
              `Padatkan cakupan ke ${maxRecommendedKeyPoints} poin inti paling berdampak agar tetap tajam di ${targetSec} detik.`,
              `Atau perpanjang target durasi menjadi minimal ${estimatedMinimumSecondsForFullScope} detik (atau pecah menjadi serial beberapa episode).`,
              "Jangan mempercepat suara TTS di atas tempo natural hanya untuk memaksakan naskah panjang.",
            ]
          : [
              `Pertahankan total dialog di rentang ${totalMinWords}–${totalMaxWords} kata (${sceneCount} adegan: ${clipDurations.join("+")}s).`,
              "Sediakan ruang aksi visual & jeda pernapasan agar animasi terasa hidup, bukan pembacaan teks nonstop.",
            ],
      en:
        realismStatus === "unrealistic_scope_for_duration"
          ? [
              `Focus tightly on the top ${maxRecommendedKeyPoints} core takeaways for a sharp ${targetSec}s piece.`,
              `Or extend target duration to at least ${estimatedMinimumSecondsForFullScope}s (or split into multi-episode series).`,
              "Never speed up voice delivery unnaturally to cram excessive script text.",
            ]
          : [
              `Keep spoken dialogue strictly within ${totalMinWords}–${totalMaxWords} words across ${sceneCount} scenes (${clipDurations.join("+")}s).`,
              "Preserve visual action and conversational pause reserves so anime acting breathes naturally.",
            ],
    },
  };

  const durationPromptDirectives = [
    `OUTPUT QUANTITY CONTRACT: Produce EXACTLY ${outputIntent.requestedVideoCount} final video(s) (${outputIntent.outputMode}) of ${targetSec}s each. Internal scenes/clips (${sceneCount} clips totaling ${targetSec}s) are assembled into ONE final video — NEVER split one requested video into multiple final videos or auto-convert into a series unless explicitly requested.`,
    `CREATIVE DURATION DESIGN (${outputIntent.creativeScaleProfile}): ${outputIntent.creativeScaleGuidance} Shape the story concept organically FOR ${targetSec}s from the very start — NEVER write a long sprawling story and mechanically cut/truncate it.`,
    `HARD DURATION CONTRACT: Total target = ${targetSec}s across ${sceneCount} internal scenes [${clipDurations.join(", ")}]s (story-driven range ${outputIntent.recommendedSceneRange[0]}–${outputIntent.recommendedSceneRange[1]} scenes; every clip strictly 4..12s summing to ${targetSec}s).`,
    `SECTION BUDGETS: Opening/Hook=${hookBudget.allocatedSeconds}s (${hookBudget.targetWordRange[0]}–${hookBudget.targetWordRange[1]} words) | Core Progression=${mainBodyBudget.allocatedSeconds}s (${mainBodyBudget.targetWordRange[0]}–${mainBodyBudget.targetWordRange[1]} words) | Resolution/Closing=${closingBudget.allocatedSeconds}s (${closingBudget.targetWordRange[0]}–${closingBudget.targetWordRange[1]} words). Visual-only scenes (0 spoken dialogue lines) are explicitly allowed whenever silent acting, atmosphere, or reveal hits stronger than talking.`,
    `NATURAL SPEAKING PACE LOCK (${input.language.toUpperCase()}): ~${Math.round(rate.naturalWordsPerSec * 60)} WPM (${rate.naturalWordsPerSec} words/sec). Total spoken words MUST stay within ${totalMinWords}–${totalMaxWords} words so dialogue NEVER requires unnatural speed-up.`,
    `PRIORITIZATION RULE: Prioritize max ${maxRecommendedKeyPoints} core takeaway(s)/beat(s). Zero filler openings ("Halo semuanya..."), zero repeated sentences, zero irrelevant tangents, and NEVER force artificial twists/cliffhangers when the genre/concept does not need them.`,
  ];

  return {
    targetDurationSeconds: targetSec,
    language: input.language,
    speakingRate: rate,
    sceneCount,
    clipDurations,
    recommendedSceneRange: outputIntent.recommendedSceneRange,
    allowVisualOnlyScenes: true,
    outputIntent,
    totalTargetWordRange: [totalMinWords, totalMaxWords] as const,
    endingBrandingBreathingSeconds: 3.5,
    sections: {
      hook: hookBudget,
      mainBody: mainBodyBudget,
      closing: closingBudget,
    },
    sceneSlots,
    realism,
    durationPromptDirectives,
  };
}

/**
 * Deterministically measures estimated runtime of any drafted script/scenes accounting for:
 *   - Spoken word count & character count at natural language speaking pace
 *   - Explicit & conversational pauses (`pauseBeforeMs` + `pauseAfterMs` + turn gaps)
 *   - Physical anime action/breathing beats
 *   - Scene transition cuts
 *
 * Flags overflow, underflow, or forced unnatural speech speedup (`pacingRatio > 1.15`)
 * and emits tight semantic rewrite guidance (NEVER recommends random sentence deletion!).
 */
export function estimateScriptDuration(params: {
  scenes: ReadonlyArray<ScriptSceneTimingInput>;
  targetDurationSeconds: number;
  language: DurationLanguage;
}): ScriptDurationEstimate {
  const rate = NATURAL_SPEAKING_RATES[params.language];
  const targetSec = Math.max(12, Math.round(params.targetDurationSeconds));
  let totalWords = 0;
  let totalSpokenSec = 0;
  let totalPauseSec = 0;
  let totalActionSec = 0;
  const perScene: SceneTimingEstimate[] = [];

  for (let i = 0; i < params.scenes.length; i += 1) {
    const scene = params.scenes[i]!;
    const alloc = Math.max(4, scene.allocatedSeconds);
    let sceneWords = 0;
    let sceneSpoken = 0;
    let scenePause = 0;

    for (let j = 0; j < scene.dialogueLines.length; j += 1) {
      const line = scene.dialogueLines[j]!;
      const words = countSpokenWords(line.text);
      const chars = line.text.trim().length;
      sceneWords += words;

      const byWords = words / rate.naturalWordsPerSec;
      const byChars = chars / rate.naturalCharsPerSec;
      // Blend word & char timing (protects against very long Indonesian affixed words)
      const lineSpoken = words > 0 ? Math.max(byWords, byChars * 0.85) : 0;
      sceneSpoken += lineSpoken;

      const pBefore =
        typeof line.pauseBeforeMs === "number" && Number.isFinite(line.pauseBeforeMs)
          ? Math.min(2.5, Math.max(0, line.pauseBeforeMs / 1000))
          : j === 0
            ? 0.2
            : rate.defaultTurnPauseSec;
      const pAfter =
        typeof line.pauseAfterMs === "number" && Number.isFinite(line.pauseAfterMs)
          ? Math.min(2.5, Math.max(0, line.pauseAfterMs / 1000))
          : 0.18;
      scenePause += pBefore + pAfter;
    }

    const actionSec =
      typeof scene.actionBeatSeconds === "number" && Number.isFinite(scene.actionBeatSeconds)
        ? Math.max(0.3, Math.min(alloc * 0.6, scene.actionBeatSeconds))
        : scene.dialogueLines.length === 0
          ? alloc * 0.85
          : Math.max(0.5, alloc * 0.14);

    const estSceneTotal = Math.round((sceneSpoken + scenePause + actionSec) * 100) / 100;
    const sceneDelta = Math.round((estSceneTotal - alloc) * 100) / 100;
    const sceneFit: SceneTimingEstimate["fitStatus"] =
      estSceneTotal > alloc * 1.18
        ? "too_long"
        : estSceneTotal < alloc * 0.55 && scene.dialogueLines.length > 0
          ? "too_short"
          : "optimal";

    totalWords += sceneWords;
    totalSpokenSec += sceneSpoken;
    totalPauseSec += scenePause;
    totalActionSec += actionSec;

    perScene.push({
      sceneNumber: scene.sceneNumber,
      allocatedSeconds: alloc,
      wordCount: sceneWords,
      spokenSeconds: Math.round(sceneSpoken * 100) / 100,
      pauseSeconds: Math.round(scenePause * 100) / 100,
      actionSeconds: Math.round(actionSec * 100) / 100,
      estimatedTotalSeconds: estSceneTotal,
      deltaSeconds: sceneDelta,
      fitStatus: sceneFit,
    });
  }

  const transitionSeconds =
    Math.round(Math.max(0, params.scenes.length - 1) * rate.defaultTransitionSec * 100) / 100;
  const totalEstimatedSeconds =
    Math.round((totalSpokenSec + totalPauseSec + totalActionSec + transitionSeconds) * 100) / 100;
  const deltaSeconds = Math.round((totalEstimatedSeconds - targetSec) * 100) / 100;
  const overflowSeconds = Math.max(0, deltaSeconds);
  const underflowSeconds = Math.max(0, -deltaSeconds);
  const pacingRatio = Math.round((totalEstimatedSeconds / targetSec) * 1000) / 1000;

  const availableSpeakTime = Math.max(
    1,
    targetSec - totalPauseSec - totalActionSec - transitionSeconds
  );
  const effectiveWordsPerMinute = Math.round((totalWords / availableSpeakTime) * 60);

  const tolerance = targetSec <= 60 ? 0.15 : 0.12;
  const wouldForceUnnaturalSpeedup =
    pacingRatio > 1 + tolerance || effectiveWordsPerMinute > rate.maxComfortableWpm;

  let fitStatus: ScriptDurationEstimate["fitStatus"] = "optimal";
  let rewriteGuidance: string | null = null;

  if (wouldForceUnnaturalSpeedup) {
    fitStatus = pacingRatio > 1.25 ? "unnatural_pace" : "too_long";
    const excessWords = Math.max(
      4,
      Math.round(overflowSeconds * rate.naturalWordsPerSec)
    );
    const crowdedScenes = perScene
      .filter((s) => s.fitStatus === "too_long")
      .map((s) => `Scene ${s.sceneNumber} (+${s.deltaSeconds.toFixed(1)}s)`);
    rewriteGuidance = `Script is ~${overflowSeconds.toFixed(1)}s (${excessWords} words) too long for ${targetSec}s at natural ${params.language.toUpperCase()} cadence (${effectiveWordsPerMinute} WPM required vs max ${rate.maxComfortableWpm} WPM). Rewrite tightly by distilling verbose phrasing, trimming redundant openings/qualifiers, and keeping core takeaways intact — NEVER speed up voice and NEVER delete key facts blindly.${
      crowdedScenes.length > 0 ? ` Over-budget scenes: ${crowdedScenes.join(", ")}.` : ""
    }`;
  } else if (pacingRatio < 1 - Math.max(0.28, tolerance * 1.6)) {
    fitStatus = "too_short";
    const missingWords = Math.max(
      6,
      Math.round((targetSec * 0.85 - totalEstimatedSeconds) * rate.naturalWordsPerSec)
    );
    rewriteGuidance = `Script is ~${underflowSeconds.toFixed(1)}s under target (${totalEstimatedSeconds.toFixed(1)}s vs ${targetSec}s). Enrich substance with ~${missingWords} meaningful words of causal explanation, character reaction, or concrete examples — never add empty filler.`;
  }

  return {
    targetDurationSeconds: targetSec,
    language: params.language,
    totalWords,
    spokenSeconds: Math.round(totalSpokenSec * 100) / 100,
    pauseSeconds: Math.round(totalPauseSec * 100) / 100,
    actionSeconds: Math.round(totalActionSec * 100) / 100,
    transitionSeconds,
    totalEstimatedSeconds,
    deltaSeconds,
    overflowSeconds,
    underflowSeconds,
    pacingRatio,
    effectiveWordsPerMinute,
    wouldForceUnnaturalSpeedup,
    fitStatus,
    perScene,
    rewriteGuidance,
  };
}
