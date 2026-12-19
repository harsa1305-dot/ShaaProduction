/**
 * SHAA Productions — Anime Motion Engine ("Animate on Twos" / 12-in-24 Cadence, Phase 3).
 *
 * Pure zero-Zod module safe for Client Components, Server Modules, and FFmpeg Worker.
 *
 * Design principles (Section 5):
 *   - Default final rendered output container remains constant 24 FPS (`targetOutputFps = 24`).
 *   - NEVER blindly reduces an entire video to 12 FPS!
 *   - Separates motion categories per scene/clip:
 *       1. `character_acting_twos_12_in_24`: slow/deliberate character acting beats use a
 *          controlled 12 FPS held-frame cadence upsampled cleanly into the 24 FPS output (`fps=12,fps=24`),
 *          preserving authentic 2D anime pose-to-pose movement without AI floatiness.
 *       2. `camera_smooth_24fps`: rapid camera pans, tracking shots, tilts, and fast action retain
 *          continuous 24 FPS to prevent obvious panning judder.
 *       3. `lip_sync_protected_24fps`: close-up speaking dialogue & dense facial expression beats
 *          retain 24 FPS to protect lip-sync alignment and avoid frozen facial frames.
 */

export type AnimeMotionMode =
  | "auto_smart"
  | "animate_on_twos_12_in_24"
  | "smooth_24fps";

export type ResolvedClipMotionTreatment =
  | "character_acting_twos_12_in_24"
  | "camera_smooth_24fps"
  | "lip_sync_protected_24fps";

export interface AnimeMotionConfig {
  mode: AnimeMotionMode;
  targetOutputFps: number;
  characterCadenceFps: 12 | 24;
  protectCameraPans: boolean;
  protectLipSyncCloseups: boolean;
  protectFastAction: boolean;
}

export interface ClipMotionClassificationInput {
  clipOrder: number;
  cameraDirection?: string | null;
  promptVisual?: string | null;
  shotType?: string | null;
  hasSpokenDialogue?: boolean;
  dialogueWordCount?: number;
  durationSeconds?: number;
}

export interface ClipMotionPlanItem {
  clipOrder: number;
  treatment: ResolvedClipMotionTreatment;
  effectiveCharacterFps: 12 | 24;
  outputFps: number;
  ffmpegMotionFilters: string[];
  reason: string;
}

export const DEFAULT_ANIME_MOTION_CONFIG: Readonly<AnimeMotionConfig> = Object.freeze({
  mode: "smooth_24fps",
  targetOutputFps: 24,
  characterCadenceFps: 24,
  protectCameraPans: true,
  protectLipSyncCloseups: true,
  protectFastAction: true,
});

export function isAnimeMotionMode(val: unknown): val is AnimeMotionMode {
  return (
    val === "auto_smart" ||
    val === "animate_on_twos_12_in_24" ||
    val === "smooth_24fps"
  );
}

export function resolveAnimeMotionConfig(
  partial?: Partial<AnimeMotionConfig> | null
): AnimeMotionConfig {
  const mode: AnimeMotionMode = isAnimeMotionMode(partial?.mode)
    ? partial.mode
    : DEFAULT_ANIME_MOTION_CONFIG.mode;
  const targetOutputFps =
    typeof partial?.targetOutputFps === "number" && Number.isFinite(partial.targetOutputFps)
      ? Math.max(12, Math.min(60, Math.round(partial.targetOutputFps)))
      : 24;
  const characterCadenceFps: 12 | 24 =
    mode === "smooth_24fps" || targetOutputFps < 20
      ? 24
      : partial?.characterCadenceFps === 24
        ? 24
        : 12;

  return {
    mode,
    targetOutputFps,
    characterCadenceFps,
    protectCameraPans: partial?.protectCameraPans !== false,
    protectLipSyncCloseups: partial?.protectLipSyncCloseups !== false,
    protectFastAction: partial?.protectFastAction !== false,
  };
}

/**
 * Classifies a single clip into either 12-in-24 animate-on-twos held cadence or
 * smooth/lip-sync-protected 24 FPS so fast camera pans and speaking close-ups
 * are never degraded by blanket frame-rate reduction.
 */
export function classifyClipMotionCadence(
  clip: ClipMotionClassificationInput,
  rawConfig?: Partial<AnimeMotionConfig> | null
): ClipMotionPlanItem {
  const config = resolveAnimeMotionConfig(rawConfig);
  const outFps = config.targetOutputFps;

  if (config.mode === "smooth_24fps" || config.characterCadenceFps === 24) {
    return {
      clipOrder: clip.clipOrder,
      treatment: "camera_smooth_24fps",
      effectiveCharacterFps: 24,
      outputFps: outFps,
      ffmpegMotionFilters: [`fps=${outFps}`],
      reason: "Smooth 24 FPS mode active — full continuous output framerate preserved.",
    };
  }

  const cameraText = `${clip.cameraDirection ?? ""} ${clip.shotType ?? ""}`.toLowerCase();
  const actionText = `${clip.promptVisual ?? ""}`.toLowerCase();

  const isRapidCameraPan =
    /\b(pan|panning|tracking|whip|sweep|dolly|orbit|fast zoom|tilt|follow shot|camera drift)\b/i.test(
      cameraText
    );
  const isCloseUp =
    /\b(close[\s_-]?up|extreme[\s_-]?close|ecu|facial|face focus|mouth)\b/i.test(
      `${cameraText} ${actionText}`
    );
  const isFastAction =
    /\b(sprint|running|dash|combat|clash|explosion|dodge|leap|fast action|rapid|chase)\b/i.test(
      `${cameraText} ${actionText}`
    );
  const hasDenseSpeech =
    Boolean(clip.hasSpokenDialogue) &&
    ((clip.dialogueWordCount ?? 0) >= 8 || isCloseUp);

  if (config.protectLipSyncCloseups && hasDenseSpeech && isCloseUp) {
    return {
      clipOrder: clip.clipOrder,
      treatment: "lip_sync_protected_24fps",
      effectiveCharacterFps: 24,
      outputFps: outFps,
      ffmpegMotionFilters: [`fps=${outFps}`],
      reason:
        "Close-up speaking beat kept at smooth 24 FPS to protect lip-sync alignment and facial transitions.",
    };
  }

  if (config.protectCameraPans && isRapidCameraPan) {
    return {
      clipOrder: clip.clipOrder,
      treatment: "camera_smooth_24fps",
      effectiveCharacterFps: 24,
      outputFps: outFps,
      ffmpegMotionFilters: [`fps=${outFps}`],
      reason:
        "Camera pan/tracking movement kept at smooth 24 FPS to prevent horizontal panning judder.",
    };
  }

  if (config.protectFastAction && isFastAction) {
    return {
      clipOrder: clip.clipOrder,
      treatment: "camera_smooth_24fps",
      effectiveCharacterFps: 24,
      outputFps: outFps,
      ffmpegMotionFilters: [`fps=${outFps}`],
      reason:
        "Fast action beat kept at 24 FPS to preserve readable trajectory and avoid motion judder.",
    };
  }

  // Slow/deliberate character acting beat -> Animate on Twos (12 FPS held frames inside 24 FPS container)
  return {
    clipOrder: clip.clipOrder,
    treatment: "character_acting_twos_12_in_24",
    effectiveCharacterFps: 12,
    outputFps: outFps,
    ffmpegMotionFilters: [`fps=12:round=near`, `fps=${outFps}`],
    reason:
      "Deliberate character acting beat uses 12 FPS Animate-on-Twos held cadence upsampled cleanly into 24 FPS output.",
  };
}

/**
 * Classifies an ordered clip sequence and reports whether mixed per-clip motion
 * normalization is needed (protecting camera pans & lip-sync shots while animating
 * slower character acting on twos).
 */
export function buildEpisodeMotionPlan(
  clips: readonly ClipMotionClassificationInput[],
  rawConfig?: Partial<AnimeMotionConfig> | null
): {
  config: AnimeMotionConfig;
  clips: ClipMotionPlanItem[];
  twosClipCount: number;
  smoothClipCount: number;
  lipSyncProtectedCount: number;
  requiresPerClipCadenceGraph: boolean;
} {
  const config = resolveAnimeMotionConfig(rawConfig);
  const plans = clips.map((clip) => classifyClipMotionCadence(clip, config));
  const twosClipCount = plans.filter(
    (p) => p.treatment === "character_acting_twos_12_in_24"
  ).length;
  const smoothClipCount = plans.filter(
    (p) => p.treatment === "camera_smooth_24fps"
  ).length;
  const lipSyncProtectedCount = plans.filter(
    (p) => p.treatment === "lip_sync_protected_24fps"
  ).length;

  return {
    config,
    clips: plans,
    twosClipCount,
    smoothClipCount,
    lipSyncProtectedCount,
    requiresPerClipCadenceGraph: twosClipCount > 0 && twosClipCount < plans.length,
  };
}
