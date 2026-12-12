import type { AnimeMotionMode } from "./anime-motion";
import type { ProductionAspectRatio } from "./types";
import {
  buildVisualProfileNegativeConstraints,
  buildVisualProfilePromptDirective,
  type ResolvedVisualProfileConfig,
} from "./visual-profiles";

/**
 * Versioned 2D Japanese TV Anime Style Lock Bible (Real Production Readiness — Section 5).
 *
 * Guarantees every video generation prompt enforces authentic 2D TV anime aesthetics,
 * actual visible character motion, reference identity preservation, and clean branding,
 * instead of casually appending "anime style".
 */
export const ANIME_STYLE_BIBLE_VERSION = "2026-12-10.v1" as const;

export interface AnimeStyleBibleSpec {
  version: typeof ANIME_STYLE_BIBLE_VERSION;
  targetAesthetic: string;
  lineArtAndShadingRules: readonly string[];
  colorAndLightingRules: readonly string[];
  backgroundStyleRules: readonly string[];
  requiredAnimationMotionStandards: readonly string[];
  negativeConstraints: readonly string[];
  cleanBrandingRules: {
    cornerWatermarkText: "ShaaProduction";
    endingCenterText: "ShaaProduction";
    endingWindowSecondsRange: readonly [2, 5];
    separateEndCard: false;
    noPopupsOrStickers: true;
  };
}

export const ANIME_STYLE_BIBLE: Readonly<AnimeStyleBibleSpec> = Object.freeze({
  version: ANIME_STYLE_BIBLE_VERSION,
  targetAesthetic:
    "Authentic modern 2D Japanese TV anime production (key-animation cel aesthetic, hand-drawn line art, crisp 2-tone cel shading, expressive anime acting, 24 FPS broadcast look).",
  lineArtAndShadingRules: [
    "Clean, consistent dark ink line art with intentional weight variation matching character model sheets.",
    "Crisp 2-tone anime cel shading with clear shadow boundaries; avoid smooth 3D gradient plastic skin.",
    "Consistent anime facial geometry: eye shape, iris highlights, nose/mouth line economy, and head-to-body ratio locked to supplied character reference.",
  ],
  colorAndLightingRules: [
    "Controlled anime color script preserving exact character hair, eye, outfit, and accessory palette from supplied references.",
    "Cohesive directional anime key light + subtle rim light grounded in scene time of day; no random neon glow spam.",
  ],
  backgroundStyleRules: [
    "Hand-painted 2D anime background art (Makoto Shinkai / high-grade TV anime studio cleanliness) that separates foreground character silhouette clearly.",
    "Clean uncluttered frame composition with zero floating UI widgets, popups, emojis, or decorative stickers.",
  ],
  requiredAnimationMotionStandards: [
    "Genuine visible character animation beyond camera movement: subtle torso/shoulder posture shift, deliberate head turn, and eye gaze shift.",
    "Expressive facial transition and readable anime mouth articulation synchronized to spoken dialogue.",
    "Natural secondary motion on hair strands and jacket/clothing fabric responding to character movement and ambient air.",
    "Purposeful hand/arm acting when holding props or gesturing; never present a static still image with zoom/pan as animation.",
  ],
  negativeConstraints: [
    "NO photorealistic humans or live-action video look.",
    "NO generic 3D CGI, Unreal Engine, Blender plastic skin, or game-render aesthetics.",
    "NO hybrid 2D/3D anime, semi-realistic CG shading, or glossy 3D-rendered character models.",
    "NO static illustration with only camera zoom/pan (Ken Burns slideshow).",
    "NO character morphing, face drift, hair/eye/outfit recoloring, extra limbs/fingers, or shifting proportions.",
    "NO unmotivated chaotic camera shake, random VFX explosions, popup overlays, stickers, or unrelated on-screen text.",
  ],
  cleanBrandingRules: {
    cornerWatermarkText: "ShaaProduction" as const,
    endingCenterText: "ShaaProduction" as const,
    endingWindowSecondsRange: [2, 5] as const,
    separateEndCard: false as const,
    noPopupsOrStickers: true as const,
  },
});

export interface CompileAnimePromptInput {
  sceneActionPrompt: string;
  characterLockLines: string[];
  environmentLock: string;
  cameraDirection: string;
  aspectRatio: ProductionAspectRatio;
  hasVisualReferenceAnchor: boolean;
  continuityFromClipOrder?: number | null;
  spokenDialogueCueSummary?: string | null;
  /** Optional category-aware SHAA visual profile (Profile A Informational / Profile B Entertainment). */
  visualProfile?: ResolvedVisualProfileConfig | null;
  /** Optional Anime Motion Engine cadence directive (Animate on Twos 12-in-24 vs smooth 24 FPS). */
  motionMode?: AnimeMotionMode | null;
  maxLength?: number;
}

/**
 * Compiles a structured, style-locked 2D TV anime prompt reusing `ANIME_STYLE_BIBLE`.
 */
export function compileAnimeStyleLockedVideoPrompt(
  input: CompileAnimePromptInput
): string {
  const aspectRule =
    input.aspectRatio === "9:16"
      ? "Vertical 9:16 TV anime framing: center-weighted character silhouette, eyes in upper-middle third, bottom 20% unobstructed for clean subtitles and ShaaProduction ending mark."
      : "Widescreen 16:9 TV anime framing: rule-of-thirds composition with clean breathing room and unobstructed lower safe zone.";

  const refDirective = input.hasVisualReferenceAnchor
    ? "Visual Reference Anchor ACTIVE: Strictly preserve the exact face, hairstyle, eye color, outfit silhouette, accessories, markings, and body proportions from the supplied character reference image(s). Do NOT redesign or recolor."
    : "Text Canon Anchor ONLY (no visual image attached to this request): follow canonical character traits strictly without inventing new outfits or markings.";

  const sections: string[] = [
    `[2D TV Anime Style Lock ${ANIME_STYLE_BIBLE.version}] High-budget 24 FPS cinematic Japanese TV anime style, consistent lineart & lighting. ${ANIME_STYLE_BIBLE.targetAesthetic}`,
    `Visual Direction: ${ANIME_STYLE_BIBLE.lineArtAndShadingRules[0]} ${ANIME_STYLE_BIBLE.lineArtAndShadingRules[1]}`,
    `Composition (${input.aspectRatio}): ${aspectRule}`,
    `Animation Motion (REQUIRED — NOT a static zoom): ${ANIME_STYLE_BIBLE.requiredAnimationMotionStandards[0]} ${ANIME_STYLE_BIBLE.requiredAnimationMotionStandards[1]} ${ANIME_STYLE_BIBLE.requiredAnimationMotionStandards[2]}`,
    `Scene Action: ${input.sceneActionPrompt.trim()}`,
    refDirective,
  ];

  if (input.visualProfile) {
    sections.push(buildVisualProfilePromptDirective(input.visualProfile));
  }

  if (input.motionMode) {
    const motionDirective =
      input.motionMode === "smooth_24fps"
        ? "Motion Cadence: Smooth continuous 24 FPS Japanese TV anime cinematography."
        : "Motion Cadence: Authentic Japanese TV anime pose-to-pose character acting suited for 12-in-24 Animate-on-Twos timing, keeping rapid camera pans and close-up mouth lip-sync smooth at 24 FPS.";
    sections.push(motionDirective);
  }

  if (input.characterLockLines.length > 0) {
    sections.push(
      `Character Identity Lock (DO NOT ALTER): ${input.characterLockLines.join(" | ")}`
    );
  }

  if (input.environmentLock.trim()) {
    sections.push(`Environment Continuity Lock: ${input.environmentLock.trim()}`);
  }

  if (input.cameraDirection.trim()) {
    sections.push(`Camera Direction: ${input.cameraDirection.trim()}`);
  }

  if (input.spokenDialogueCueSummary && input.spokenDialogueCueSummary.trim()) {
    sections.push(
      `Dialogue Acting & Mouth Sync: ${input.spokenDialogueCueSummary.trim()}`
    );
  }

  if (
    typeof input.continuityFromClipOrder === "number" &&
    input.continuityFromClipOrder >= 1
  ) {
    sections.push(
      `Action Continuity: Seamlessly continue motion, pose, lighting, and framing directly from the final frame of Clip #${input.continuityFromClipOrder}.`
    );
  }

  const profileNegatives = buildVisualProfileNegativeConstraints(input.visualProfile);
  sections.push(
    `Strict Negative Constraints: ${[...ANIME_STYLE_BIBLE.negativeConstraints, ...profileNegatives].join(" ")}`
  );

  const maxLen = Math.max(500, Math.min(7000, input.maxLength ?? 6900));
  return sections.join("\n").slice(0, maxLen);
}

export interface ClipFrameInspectionInput {
  clipOrder: number;
  characterSlugs: string[];
  looks2dTvAnime: boolean;
  hasPhotorealOr3dDrift: boolean;
  hasVisibleCharacterMotion: boolean;
  isStaticZoomOnly: boolean;
  firstFrameIdentityIntact: boolean;
  middleFrameIdentityIntact: boolean;
  lastFrameIdentityIntact: boolean;
  hasAnatomyOrMorphingArtifacts: boolean;
  mouthMovesWhenSpeaking: boolean;
  cleanNoUnwantedOverlays: boolean;
  notes?: string;
}

export interface ClipFrameInspectionVerdict {
  clipOrder: number;
  status: "pass" | "fail_non_anime" | "fail_static" | "fail_identity_drift";
  passed: boolean;
  blockingIssues: string[];
  recommendedAction: string;
}

/**
 * Deterministic quality gate for inspecting first, middle, and last frames of real generated
 * video clips (Section 5 & Section 8). Prevents concealing style/identity/motion failures.
 */
export function evaluateClipVisualConsistencyChecklist(
  input: ClipFrameInspectionInput
): ClipFrameInspectionVerdict {
  const blockingIssues: string[] = [];

  if (!input.looks2dTvAnime || input.hasPhotorealOr3dDrift) {
    blockingIssues.push(
      "Style drift detected: clip does not maintain genuine 2D Japanese TV anime line art and cel shading (photorealism or 3D/CGI drift)."
    );
  }
  if (!input.hasVisibleCharacterMotion || input.isStaticZoomOnly) {
    blockingIssues.push(
      "Insufficient animation: clip lacks genuine visible character motion (static art with camera zoom/pan is rejected)."
    );
  }
  if (
    !input.firstFrameIdentityIntact ||
    !input.middleFrameIdentityIntact ||
    !input.lastFrameIdentityIntact
  ) {
    blockingIssues.push(
      `Character identity drift across first/middle/last frames for cast [${input.characterSlugs.join(", ")}].`
    );
  }
  if (input.hasAnatomyOrMorphingArtifacts) {
    blockingIssues.push(
      "Visual defect: character morphing or anatomy/limb/hand distortion observed."
    );
  }
  if (!input.mouthMovesWhenSpeaking) {
    blockingIssues.push(
      "Lip-sync visual defect: speaking character shows no readable mouth movement."
    );
  }
  if (!input.cleanNoUnwantedOverlays) {
    blockingIssues.push(
      "Branding/cleanliness defect: distracting popups, unwanted text, or decorative overlays present."
    );
  }

  if (blockingIssues.length === 0) {
    return {
      clipOrder: input.clipOrder,
      status: "pass",
      passed: true,
      blockingIssues: [],
      recommendedAction:
        "Clip passes 2D TV anime aesthetic, identity lock, and character motion gates. Ready for owner review.",
    };
  }

  if (!input.looks2dTvAnime || input.hasPhotorealOr3dDrift) {
    return {
      clipOrder: input.clipOrder,
      status: "fail_non_anime",
      passed: false,
      blockingIssues,
      recommendedAction:
        "Evaluate two-stage 2D anime keyframe -> image-to-video pipeline or stronger style-anchored model before retrying.",
    };
  }

  if (!input.hasVisibleCharacterMotion || input.isStaticZoomOnly) {
    return {
      clipOrder: input.clipOrder,
      status: "fail_static",
      passed: false,
      blockingIssues,
      recommendedAction:
        "Strengthen physical acting verbs (head turn, torso shift, hand action, hair motion) and re-test a single targeted shot after owner approval.",
    };
  }

  return {
    clipOrder: input.clipOrder,
    status: "fail_identity_drift",
    passed: false,
    blockingIssues,
    recommendedAction:
      "Lock a single clean unwatermarked model-sheet reference image via keyframe I2V before retrying failed clip only.",
  };
}
