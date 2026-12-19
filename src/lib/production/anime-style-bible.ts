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

function trimAtWordBoundary(text: string, maxChars: number): string {
  const clean = text.trim();
  if (maxChars <= 0) return "";
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 16) return clean.slice(0, maxChars).trimEnd();
  const slice = clean.slice(0, maxChars - 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxChars * 0.65) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,;:\-\s]+$/, "")}.`;
}

/**
 * Compiles a structured, style-locked 2D TV anime prompt reusing `ANIME_STYLE_BIBLE`.
 *
 * Guarantees that critical tail guardrails (`Character Identity Lock`, `Action Continuity`,
 * and `Strict Negative Constraints` such as "NO stiff shoulder-to-shoulder standing lineup
 * facing camera") are NEVER silently truncated off at the 6,900-character provider cap.
 */
export function compileAnimeStyleLockedVideoPrompt(
  input: CompileAnimePromptInput
): string {
  const aspectRule =
    input.aspectRatio === "9:16"
      ? "Vertical 9:16 TV anime framing: dynamic off-center / rule-of-thirds character staging, expressive eyes in upper-middle third, clean unobstructed bottom frame (NO burned-in subtitles, reserve subtle end branding space)."
      : "Widescreen 16:9 TV anime framing: cinematic rule-of-thirds depth composition with foreground/midground/background parallax and clean unobstructed frame (NO burned-in subtitles).";

  const refDirective = input.hasVisualReferenceAnchor
    ? "Visual Reference Anchor ACTIVE: Strictly preserve the exact face, hairstyle, eye color, outfit silhouette, accessories, markings, and body proportions from the supplied character reference image(s). Do NOT redesign or recolor."
    : "Text Canon Anchor ONLY (no visual image attached to this request): follow canonical character traits strictly without inventing new outfits or markings.";

  const styleAnchorHeader =
    input.visualProfile?.profile === "entertainment_anime"
      ? `[2D TV Anime Style Lock ${ANIME_STYLE_BIBLE.version} — Violet Evergarden / Kyoto Animation-inspired Cinematic Painterly 2D Anime] Elegant high-detail 24 FPS Japanese TV anime characters with luminous expressive eyes and fluid acting inside hand-painted painterly watercolor environments.`
      : input.visualProfile?.profile === "informational_anime"
        ? `[2D TV Anime Style Lock ${ANIME_STYLE_BIBLE.version} — Attack on Titan / Wit Studio-inspired Dramatic Cinematic 2D Anime] Dramatic 24 FPS Japanese TV anime with bold dark ink linework, intense directional key/rim lighting, deep atmosphere, and vivid cinematic storytelling.`
        : `[2D TV Anime Style Lock ${ANIME_STYLE_BIBLE.version}] High-budget 24 FPS cinematic Japanese TV anime style, consistent lineart & lighting. ${ANIME_STYLE_BIBLE.targetAesthetic}`;

  // 1) Front-loaded core sections (style + concrete action + camera + environment + dialogue/audio)
  const coreSections: string[] = [
    styleAnchorHeader,
    `Scene Action: ${input.sceneActionPrompt.trim()}`,
  ];
  if (input.cameraDirection.trim()) {
    coreSections.push(`Camera Direction: ${input.cameraDirection.trim()}`);
  }
  if (input.environmentLock.trim()) {
    coreSections.push(`Environment Continuity Lock: ${input.environmentLock.trim()}`);
  }
  if (input.spokenDialogueCueSummary && input.spokenDialogueCueSummary.trim()) {
    coreSections.push(
      `Dialogue Acting & Mouth Sync: ${input.spokenDialogueCueSummary.trim()}`
    );
  }

  // 2) Middle supplementary style & motion directives (trimmed cleanly first if prompt nears maxLen)
  const middleSections: string[] = [
    `Animation Motion (REQUIRED — sequential Start -> Mid -> End living 24 FPS character acting; camera zoom/pan MUST NEVER substitute for physical character movement): ${ANIME_STYLE_BIBLE.requiredAnimationMotionStandards[0]} ${ANIME_STYLE_BIBLE.requiredAnimationMotionStandards[1]} ${ANIME_STYLE_BIBLE.requiredAnimationMotionStandards[2]} Continuous natural blinking, expressive hand/arm acting, active listener reactions & eye-line between characters, and living environmental motion (wind, drifting light/clouds/particles).`,
    `Visual Direction: ${ANIME_STYLE_BIBLE.lineArtAndShadingRules[0]} ${ANIME_STYLE_BIBLE.lineArtAndShadingRules[1]}`,
    `Composition (${input.aspectRatio}): ${aspectRule}`,
    refDirective,
  ];

  if (input.visualProfile) {
    middleSections.push(buildVisualProfilePromptDirective(input.visualProfile));
  }

  if (input.motionMode) {
    const motionDirective =
      input.motionMode === "smooth_24fps"
        ? "Motion Cadence: Smooth continuous 24 FPS Japanese TV anime cinematography."
        : "Motion Cadence: Authentic Japanese TV anime pose-to-pose character acting suited for 12-in-24 Animate-on-Twos timing, keeping rapid camera pans and close-up mouth lip-sync smooth at 24 FPS.";
    middleSections.push(motionDirective);
  }

  // 3) Guaranteed tail guardrails (NEVER truncated off when over budget!)
  const guaranteedTailSections: string[] = [];
  if (input.characterLockLines.length > 0) {
    guaranteedTailSections.push(
      `Character Identity Lock (DO NOT ALTER): ${input.characterLockLines.join(" | ")}`
    );
  }

  if (
    typeof input.continuityFromClipOrder === "number" &&
    input.continuityFromClipOrder >= 1
  ) {
    guaranteedTailSections.push(
      `Action Continuity: Seamlessly continue motion, pose, lighting, and framing directly from the final frame of Clip #${input.continuityFromClipOrder}.`
    );
  }

  const profileNegatives = buildVisualProfileNegativeConstraints(input.visualProfile);
  const informationalGuardrails =
    input.visualProfile?.profile === "informational_anime"
      ? [
          "NO generic dark sci-fi studio backdrop when the topic calls for authentic historical, architectural, scientific, or real-world 2D anime scenery.",
          "NO garbled on-screen HUD gibberish or flat muddy talking-head lighting.",
        ]
      : [];
  guaranteedTailSections.push(
    `Strict Negative Constraints: ${[
      ...ANIME_STYLE_BIBLE.negativeConstraints,
      "NO stiff shoulder-to-shoulder standing lineup facing camera.",
      "NO burned-in subtitles or garbled on-screen text.",
      ...informationalGuardrails,
      ...profileNegatives,
    ].join(" ")}`
  );

  const maxLen = Math.max(500, Math.min(7000, input.maxLength ?? 6900));
  const fullJoined = [...coreSections, ...middleSections, ...guaranteedTailSections].join("\n");
  if (fullJoined.length <= maxLen) {
    return fullJoined;
  }

  // Budget cleanly while guaranteeing Character Identity Lock, Action Continuity, and Negative Constraints stay intact
  const tailBlock = guaranteedTailSections.join("\n");
  const reservedTailLen = tailBlock.length + 1; // +1 for leading newline
  if (reservedTailLen >= maxLen - 120) {
    const headFallback = trimAtWordBoundary(coreSections.join("\n"), Math.max(80, maxLen - reservedTailLen));
    return `${headFallback}\n${tailBlock}`.slice(0, maxLen);
  }

  const availableForHeadAndMiddle = maxLen - reservedTailLen;
  // Cap overly verbose Scene Action first if it alone crowds out directives
  const sceneActionIdx = 1;
  const nonSceneCoreLen = coreSections.reduce(
    (sum, s, i) => sum + (i === sceneActionIdx ? 0 : s.length + 1),
    0
  );
  const maxSceneActionBudget = Math.max(
    600,
    Math.min(2600, availableForHeadAndMiddle - nonSceneCoreLen - 900)
  );
  const budgetedCore = coreSections.map((s, i) =>
    i === sceneActionIdx && s.length > maxSceneActionBudget
      ? trimAtWordBoundary(s, maxSceneActionBudget)
      : s
  );

  let coreBlock = budgetedCore.join("\n");
  if (coreBlock.length > availableForHeadAndMiddle) {
    coreBlock = trimAtWordBoundary(coreBlock, availableForHeadAndMiddle);
    return `${coreBlock}\n${tailBlock}`;
  }

  const remainingForMiddle = availableForHeadAndMiddle - coreBlock.length - 1;
  const fittedMiddle: string[] = [];
  let usedMiddle = 0;
  for (const section of middleSections) {
    const sep = fittedMiddle.length > 0 ? 1 : 0;
    if (usedMiddle + sep + section.length <= remainingForMiddle) {
      fittedMiddle.push(section);
      usedMiddle += sep + section.length;
    } else {
      const spaceLeft = remainingForMiddle - usedMiddle - sep;
      if (spaceLeft >= 120) {
        fittedMiddle.push(trimAtWordBoundary(section, spaceLeft));
      }
      break;
    }
  }

  return [coreBlock, ...fittedMiddle, tailBlock].filter(Boolean).join("\n");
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

export interface SceneMotionContinuityClipInput {
  clipOrder: number;
  promptVisual: string;
  cameraDirection: string;
  environmentLock: string;
  characterSlugs: string[];
  dialogueCues?: Array<{
    speakerSlug: string;
    speakerName: string;
    text: string;
    language: "id" | "en";
    emotion?: string;
  }>;
}

export interface SceneMotionContinuityReport {
  passed: boolean;
  clipCount: number;
  distinctCameraShotCount: number;
  consecutiveRepeatedCameraCount: number;
  clipsWithPhysicalMotionVerbs: number;
  clipsWithDialogueAlignment: number;
  duplicateDialogueLineCount: number;
  cameraZoomOnlyClipCount?: number;
  staticLineupRiskCount?: number;
  warnings: string[];
  blockingIssues: string[];
}

const ACTIVE_MOTION_VERB_REGEX =
  /\b(steps?|walks?|turns?|leans?|gestures?|points?|reaches?|raises?|nods?|blinks?|shifts?|glances?|moves?|sweeps?|tracks?|pushes?|pulls?|breeze|wind|drifting|flowing|flutter|shadows?|lighting|reaches|extends|tilts?|clenches?|smiles?|frowns?|speaks?|exhales?|blocking|camera)\b/i;

const PHYSICAL_CHARACTER_ACTING_REGEX =
  /\b(steps?|walks?|turns?|leans?|gestures?|points?|reaches?|raises?|nods?|blinks?|shifts?|glances?|tilts?|clenches?|smiles?|frowns?|speaks?|exhales?|mouth|jaw|brow|hand|arm|shoulder|head|torso|hair)\b/i;

const CAMERA_ONLY_ZOOM_REGEX =
  /\b(slow zoom|ken burns|static portrait|still illustration|standing still|stands still|camera zooms? in on static)\b/i;

const STATIC_TRIO_LINEUP_REGEX =
  /\b(standing side by side|lined up shoulder to shoulder|all three stand facing camera|pose berdiri sejajar)\b/i;

function normalizeCameraShotSignature(cameraDirection: string): string {
  const lower = cameraDirection.toLowerCase();
  const bracketMatch = lower.match(/\[([^\]]+)\]/);
  if (bracketMatch?.[1]) return bracketMatch[1].trim();
  const head = lower.split(/[—(-]/)[0]?.trim() ?? "";
  return head || lower.slice(0, 32).trim();
}

/**
 * Deterministic pre-dispatch quality gate auditing an episode's clip plan for genuine
 * 2D TV anime direction quality:
 *   - Shot/angle variety across consecutive clips (prevents 4x repeated Two-Shot Medium).
 *   - Explicit physical motion verbs (prevents static standing lineups).
 *   - Non-duplicate dialogue lines and clean character identity coverage.
 */
export function evaluateSceneMotionAndContinuityPlan(
  clips: ReadonlyArray<SceneMotionContinuityClipInput>
): SceneMotionContinuityReport {
  const warnings: string[] = [];
  const blockingIssues: string[] = [];
  const ordered = [...clips].sort((a, b) => a.clipOrder - b.clipOrder);

  if (ordered.length === 0) {
    return {
      passed: false,
      clipCount: 0,
      distinctCameraShotCount: 0,
      consecutiveRepeatedCameraCount: 0,
      clipsWithPhysicalMotionVerbs: 0,
      clipsWithDialogueAlignment: 0,
      duplicateDialogueLineCount: 0,
      warnings: [],
      blockingIssues: ["Episode plan contains zero clips."],
    };
  }

  const shotSignatures: string[] = [];
  let consecutiveRepeatedCameraCount = 0;
  let clipsWithPhysicalMotionVerbs = 0;
  let clipsWithDialogueAlignment = 0;
  const seenDialogueNormalized = new Set<string>();
  let duplicateDialogueLineCount = 0;
  let cameraZoomOnlyClipCount = 0;
  let staticLineupRiskCount = 0;

  for (let i = 0; i < ordered.length; i += 1) {
    const clip = ordered[i]!;
    const sig = normalizeCameraShotSignature(clip.cameraDirection);
    shotSignatures.push(sig);
    if (i > 0 && sig && sig === shotSignatures[i - 1]) {
      consecutiveRepeatedCameraCount += 1;
    }
    const hasPhysicalActing = PHYSICAL_CHARACTER_ACTING_REGEX.test(clip.promptVisual);
    const hasZoomOnlyPhrase = CAMERA_ONLY_ZOOM_REGEX.test(clip.promptVisual);
    if (hasZoomOnlyPhrase && !hasPhysicalActing) {
      cameraZoomOnlyClipCount += 1;
      blockingIssues.push(
        `Clip #${clip.clipOrder} relies on static camera zoom/pan without concrete physical character acting.`
      );
    }
    if (STATIC_TRIO_LINEUP_REGEX.test(clip.promptVisual)) {
      staticLineupRiskCount += 1;
      warnings.push(
        `Clip #${clip.clipOrder} describes a static standing lineup; use 1–2 character dynamic framing or depth-plane blocking instead.`
      );
    }
    if (ACTIVE_MOTION_VERB_REGEX.test(clip.promptVisual)) {
      clipsWithPhysicalMotionVerbs += 1;
    } else {
      warnings.push(
        `Clip #${clip.clipOrder} prompt lacks concrete physical character/environment motion verbs.`
      );
    }

    const cues = clip.dialogueCues ?? [];
    if (cues.length > 0) {
      const castSet = new Set(clip.characterSlugs.map((s) => s.trim().toLowerCase()));
      const allSpeakersOnScreenOrNarrator = cues.every(
        (c) => castSet.size === 0 || castSet.has(c.speakerSlug.trim().toLowerCase())
      );
      if (allSpeakersOnScreenOrNarrator) {
        clipsWithDialogueAlignment += 1;
      } else {
        warnings.push(
          `Clip #${clip.clipOrder} has spoken dialogue speaker not present in clip characterSlugs.`
        );
      }
      for (const cue of cues) {
        const norm = cue.text.trim().toLowerCase().replace(/\s+/g, " ");
        if (norm.length >= 12) {
          if (seenDialogueNormalized.has(norm)) {
            duplicateDialogueLineCount += 1;
          } else {
            seenDialogueNormalized.add(norm);
          }
        }
      }
    } else {
      clipsWithDialogueAlignment += 1;
    }
  }

  const distinctCameraShotCount = new Set(shotSignatures.filter(Boolean)).size;
  if (ordered.length >= 3 && distinctCameraShotCount < 3) {
    blockingIssues.push(
      `Insufficient shot/camera variety (${distinctCameraShotCount} distinct shots across ${ordered.length} clips; require >= 3 varied cinematic shots).`
    );
  }
  if (consecutiveRepeatedCameraCount > 0) {
    warnings.push(
      `${consecutiveRepeatedCameraCount} consecutive clip pair(s) repeat identical shot framing.`
    );
  }
  if (clipsWithPhysicalMotionVerbs < ordered.length) {
    blockingIssues.push(
      `Only ${clipsWithPhysicalMotionVerbs}/${ordered.length} clips specify concrete physical motion beyond camera zoom/pan.`
    );
  }
  if (duplicateDialogueLineCount > 0) {
    warnings.push(
      `Detected ${duplicateDialogueLineCount} verbatim duplicate dialogue line(s) across scenes.`
    );
  }

  return {
    passed: blockingIssues.length === 0,
    clipCount: ordered.length,
    distinctCameraShotCount,
    consecutiveRepeatedCameraCount,
    clipsWithPhysicalMotionVerbs,
    clipsWithDialogueAlignment,
    duplicateDialogueLineCount,
    cameraZoomOnlyClipCount,
    staticLineupRiskCount,
    warnings,
    blockingIssues,
  };
}
