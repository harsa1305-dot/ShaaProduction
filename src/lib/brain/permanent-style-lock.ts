import type {
  InformationalContentSelection,
  ProjectSummaryRecord,
  StructuredStoryOutput,
} from "@/lib/creative/types";
import { OFFICIAL_MASCOTS, type MascotSlug } from "@/lib/mascots/official-mascots";
import {
  buildPipelineArtDirectionSpec,
  buildVisualProfilePromptDirective,
  resolveProjectVisualProfileConfig,
  type PipelineArtDirectionSpec,
  type ResolvedVisualProfileConfig,
  type VisualProfileId,
} from "@/lib/production/visual-profiles";

export const PERMANENT_ANIME_STYLE_LOCK_VERSION = "2026-12-15.v1" as const;

export interface LockedMascotIdentityRule {
  slug: MascotSlug;
  name: string;
  gender: "male" | "female";
  canonicalVisualTokens: string;
  forbiddenDesignDriftPatterns: readonly RegExp[];
  forbiddenDesignDriftHint: string;
}

export interface PermanentAnimeStyleLock {
  version: typeof PERMANENT_ANIME_STYLE_LOCK_VERSION;
  contentType: "entertainment" | "informational";
  lockedProfile: VisualProfileId;
  referenceInspiration:
    | "Violet Evergarden / Kyoto Animation-inspired"
    | "Attack on Titan / Wit Studio-inspired";
  visualProfileConfig: ResolvedVisualProfileConfig;
  artDirection: PipelineArtDirectionSpec;
  promptDirective: string;
  protectedMascots: readonly LockedMascotIdentityRule[];
  copyrightSafetyRule: string;
  enforceAcrossStages: readonly [
    "story_planning",
    "storyboard",
    "scene_planning",
    "video_generation",
    "final_assembly",
  ];
}

export type StyleLockViolationCategory =
  | "style_drift"
  | "character_drift"
  | "color_design_drift"
  | "continuity_drift"
  | "copyright_copy"
  | "non_2d_format"
  | "generic_backdrop_hijack"
  | "platonic_canon_violation";

export interface StyleLockViolation {
  category: StyleLockViolationCategory;
  severity: "blocking" | "warning";
  sceneNumber?: number;
  message: string;
  suggestedFix: string;
}

export interface StyleLockValidationReport {
  lockVersion: typeof PERMANENT_ANIME_STYLE_LOCK_VERSION;
  lockedProfile: VisualProfileId;
  referenceInspiration: PermanentAnimeStyleLock["referenceInspiration"];
  passed: boolean;
  score: number;
  blockingCount: number;
  warningCount: number;
  violations: StyleLockViolation[];
  repairDirectives: string[];
}

const PROTECTED_MASCOT_RULES: readonly LockedMascotIdentityRule[] = [
  {
    slug: "neoz",
    name: "Neoz",
    gender: "male",
    canonicalVisualTokens:
      "male, black spiky hair, cropped red jacket over black top, red neck tattoo, grey cargo pants, black boots",
    forbiddenDesignDriftPatterns: [
      /\bneoz\b[^.!?\n]{0,80}\b(blonde|silver hair|white hair|pink hair|purple hair|blue jacket|green jacket|dress|skirt|female|girl|woman)\b/i,
    ],
    forbiddenDesignDriftHint:
      "Neoz MUST keep black spiky hair, cropped red jacket, red neck tattoo, grey cargo pants, and male identity.",
  },
  {
    slug: "vara",
    name: "Vara",
    gender: "female",
    canonicalVisualTokens:
      "female, long dark purple hair, purple flower hairpiece, black choker, white floral kimono-top, blue obi sash, black pants",
    forbiddenDesignDriftPatterns: [
      /\bvara\b[^.!?\n]{0,80}\b(short hair|blonde|silver hair|red hair|bald|male|boy|suit and tie|armor)\b/i,
    ],
    forbiddenDesignDriftHint:
      "Vara MUST keep long dark purple hair, purple flower hairpiece, white floral kimono-top with blue obi, black pants, and female identity.",
  },
  {
    slug: "yuji",
    name: "Yuji",
    gender: "male",
    canonicalVisualTokens:
      "male, silver spiky hair, bright blue eyes, black T-shirt with white sleeve stripes, grey joggers, sneakers",
    forbiddenDesignDriftPatterns: [
      /\byuji\b[^.!?\n]{0,80}\b(brown hair|black hair|blonde|red eyes|yellow jacket|suit|female|girl|woman)\b/i,
    ],
    forbiddenDesignDriftHint:
      "Yuji MUST keep silver spiky hair, blue eyes, black T-shirt with white sleeve stripes, grey joggers, and male identity.",
  },
];

// Positive assertions of forbidden non-2D formats (ignore negative constraints like "NO 3D CGI")
const POSITIVE_NON_2D_PATTERN =
  /(?<!\bno\s)(?<!\bnot\s)(?<!\bwithout\s)(?<!\bzero\s)(?<!\bavoid\s)\b(3d\s*cgi|unreal\s*engine|blender\s*render|photorealistic|live[\s-]action|hyper[\s-]?realistic|hybrid\s*2d\/3d|ken\s*burns\s*slideshow|static\s*slideshow)\b/i;

// Direct copying of copyrighted characters/IP assets from artistic references (artistic direction ONLY!)
const COPYRIGHTED_IP_COPY_PATTERN =
  /\b(eren\s+yeager|mikasa\s+ackerman|levi\s+ackerman|armin\s+arlert|survey\s+corps|colossal\s+titan|armored\s+titan|odm\s+gear|gilbert\s+bougainvillea|auto\s+memories\s+doll|leiden\s+postal|c\.?h\.?\s*postal\s+company|copy\s+frame\s+from\s+violet|copy\s+scene\s+from\s+attack\s+on\s+titan)\b/i;

// Cross-profile art direction contamination
const ENTERTAINMENT_DRIFT_INTO_INFO_PATTERN =
  /(?<!\bno\s)(?<!\bnot\s)\b(children'?s\s*storybook|kawaii\s*pastel\s*chibi|cutesy\s*picture[\s-]?book|violet\s+evergarden|kyoto\s+animation)\b/i;

const INFO_DRIFT_INTO_ENTERTAINMENT_PATTERN =
  /(?<!\bno\s)(?<!\bnot\s)\b(attack\s+on\s+titan|wit\s+studio|gritty\s+war\s+documentary|heavy\s+blood\s+splatter|dark\s+observatory\s+studio)\b/i;

const GENERIC_OBSERVATORY_HIJACK_PATTERN =
  /\b(shaa\s+dark\s+observatory\s+studio|generic\s+dark\s+sci[\s-]?fi\s+studio|spaceship\s+control\s+room)\b/i;

// Strictly enforces platonic canon BETWEEN Neoz and Vara (never false-triggers on
// unrelated historical/mythological topics presented by one mascot or "a couple of steps").
const ROMANTIC_TERM_FRAGMENT =
  "(?:kiss(?:es|ing|ed)?|romanc(?:e|ing)|romantic(?:ally)?|blush(?:es|ing)?|confess(?:es|ing)?\\s+(?:his|her|their\\s+)?love|romantic\\s+couple|as\\s+a\\s+couple|lovers?|dating|flirt(?:s|ing)?|pacaran|berciuman|jatuh\\s+cinta|bermesraan)";

const ROMANTIC_NEOZ_VARA_PATTERN = new RegExp(
  `\\b(?:` +
    `neoz[^.!?\\n]{0,80}${ROMANTIC_TERM_FRAGMENT}[^.!?\\n]{0,80}vara|` +
    `vara[^.!?\\n]{0,80}${ROMANTIC_TERM_FRAGMENT}[^.!?\\n]{0,80}neoz|` +
    `(?:neoz\\s*(?:and|&|dan|\\+)\\s*vara|vara\\s*(?:and|&|dan|\\+)\\s*neoz)[^.!?\\n]{0,80}${ROMANTIC_TERM_FRAGMENT}|` +
    `neoz[^.!?\\n]{0,40}vara[^.!?\\n]{0,60}${ROMANTIC_TERM_FRAGMENT}|` +
    `vara[^.!?\\n]{0,40}neoz[^.!?\\n]{0,60}${ROMANTIC_TERM_FRAGMENT}` +
    `)\\b`,
  "i"
);

const SCI_FI_TOPIC_PATTERN =
  /\b(sci[\s-]?fi|space|astronomy|observatory|planet|galaxy|spaceship|rocket|antariksa|luar\s+angkasa|planetarium|nasa)\b/i;

/**
 * Resolves the single-source-of-truth Permanent Anime Style Lock bound strictly to `contentType`:
 *   - `entertainment` -> `entertainment_anime` (Violet Evergarden / Kyoto Animation-inspired)
 *   - `informational` -> `informational_anime` (Attack on Titan / Wit Studio-inspired)
 *
 * Cannot be overridden to the opposite content type's profile by model output.
 */
export function resolvePermanentAnimeStyleLock(input: {
  contentType: "entertainment" | "informational";
  genres?: readonly string[];
  informationalCategory?: string | null;
  presentationStyle?: string | null;
  informationalSelection?: InformationalContentSelection | null;
  ideaPrompt?: string | null;
  aspectRatio?: "16:9" | "9:16";
  visualIntensity?: string | null;
  entertainmentPalette?: string | null;
}): PermanentAnimeStyleLock {
  const lockedProfile: VisualProfileId =
    input.contentType === "entertainment" ? "entertainment_anime" : "informational_anime";

  const resolvedConfig = resolveProjectVisualProfileConfig({
    contentType: input.contentType,
    genres: input.genres,
    informationalCategory: input.informationalCategory,
    presentationStyle: input.presentationStyle,
    informationalSelection: input.informationalSelection,
    ideaPrompt: input.ideaPrompt,
    overrideProfile: lockedProfile,
    overrideIntensity: input.visualIntensity ?? null,
    overridePalette:
      lockedProfile === "entertainment_anime" ? input.entertainmentPalette ?? null : null,
    aspectRatio: input.aspectRatio ?? "16:9",
  });

  // Hard invariant: visualProfileConfig.profile MUST match lockedProfile (contentType rules!)
  const enforcedConfig: ResolvedVisualProfileConfig =
    resolvedConfig.profile === lockedProfile
      ? resolvedConfig
      : resolveProjectVisualProfileConfig({
          contentType: input.contentType,
          genres: input.genres,
          informationalCategory: input.informationalCategory,
          presentationStyle: input.presentationStyle,
          informationalSelection: input.informationalSelection,
          ideaPrompt: input.ideaPrompt,
          overrideProfile: lockedProfile,
          aspectRatio: input.aspectRatio ?? "16:9",
        });

  const artDirection = buildPipelineArtDirectionSpec(enforcedConfig);
  const promptDirective = buildVisualProfilePromptDirective(enforcedConfig);

  return {
    version: PERMANENT_ANIME_STYLE_LOCK_VERSION,
    contentType: input.contentType,
    lockedProfile,
    referenceInspiration:
      lockedProfile === "entertainment_anime"
        ? "Violet Evergarden / Kyoto Animation-inspired"
        : "Attack on Titan / Wit Studio-inspired",
    visualProfileConfig: enforcedConfig,
    artDirection,
    promptDirective,
    protectedMascots: PROTECTED_MASCOT_RULES,
    copyrightSafetyRule:
      lockedProfile === "entertainment_anime"
        ? "Artistic direction ONLY: NEVER copy copyrighted characters, story beats, exact frames, logos, or assets from Violet Evergarden or Kyoto Animation. Preserve Neoz, Vara, and Yuji canonical visual identities."
        : "Artistic direction ONLY: NEVER copy copyrighted characters, story beats, exact frames, logos, or assets from Attack on Titan or Wit Studio. Preserve Neoz, Vara, and Yuji canonical visual identities.",
    enforceAcrossStages: [
      "story_planning",
      "storyboard",
      "scene_planning",
      "video_generation",
      "final_assembly",
    ],
  };
}

export function resolvePermanentStyleLockForProject(
  project: Pick<
    ProjectSummaryRecord,
    | "contentType"
    | "genres"
    | "informationalCategory"
    | "presentationStyle"
    | "informationalSelection"
    | "ideaPrompt"
    | "aspectRatio"
    | "visualIntensity"
    | "entertainmentPalette"
  >
): PermanentAnimeStyleLock {
  return resolvePermanentAnimeStyleLock({
    contentType: project.contentType,
    genres: project.genres,
    informationalCategory: project.informationalCategory ?? null,
    presentationStyle: project.presentationStyle ?? null,
    informationalSelection: project.informationalSelection ?? null,
    ideaPrompt: project.ideaPrompt,
    aspectRatio: project.aspectRatio,
    visualIntensity: project.visualIntensity ?? null,
    entertainmentPalette: project.entertainmentPalette ?? null,
  });
}

function stripNegativeClause(text: string): string {
  // Remove explicit negative/guardrail clauses in both English and Indonesian
  // (e.g. "(NO 3D CGI)", "(strictly platonic, no romance)", "without romantic subtext", "tanpa romansa")
  // and benign quantifier phrases ("a couple of steps") so obedient prompts never false-trigger validators.
  return text
    .replace(/\((?:[^)]{0,80}\b(?:no|without|zero|never|non|tanpa|bukan|tidak\s+ada)\b[^)]{0,160})\)/gi, " ")
    .replace(/Strict Negative Constraints:[\s\S]*$/i, " ")
    .replace(
      /\b(?:no|without|zero|never|avoid|not|tanpa|bukan|tidak\s+ada)\s+[A-Za-z0-9/_ -]{2,60}[.,;]?/gi,
      " "
    )
    .replace(/\ba\s+couple\s+of\b/gi, "a few");
}

/**
 * Pipeline-level validator auditing a generated story, storyboard, scene plan, or clip plan
 * against the Permanent Anime Style Lock:
 *   - Style drift & cross-profile contamination
 *   - Non-2D / 3D CGI / photoreal / slideshow drift
 *   - Copyrighted reference copying
 *   - Official mascot (Neoz, Vara, Yuji) visual, color, gender, and platonic canon integrity
 *   - Environment & shot continuity drift
 */
export function validatePermanentAnimeStyleLock(
  story: StructuredStoryOutput,
  lock: PermanentAnimeStyleLock,
  context?: { topicText?: string }
): StyleLockValidationReport {
  const violations: StyleLockViolation[] = [];
  const topicText = `${story.title} ${story.synopsis} ${context?.topicText ?? ""}`;
  const isSciFiTopic = SCI_FI_TOPIC_PATTERN.test(topicText);

  const officialSlugs = new Set<string>(OFFICIAL_MASCOTS.map((m) => m.slug));
  for (const newChar of story.newCharacters ?? []) {
    if (officialSlugs.has(newChar.slug.trim().toLowerCase())) {
      violations.push({
        category: "character_drift",
        severity: "blocking",
        message: `Official mascot '${newChar.slug}' was illegally placed inside newCharacters (attempts to alter locked design).`,
        suggestedFix: `Remove '${newChar.slug}' from newCharacters and reference canonical locked mascot spec only.`,
      });
    }
  }

  // Validate environments against generic observatory hijack and style color/lighting alignment
  const envNames = new Set<string>();
  for (const env of story.environments ?? []) {
    envNames.add(env.name.trim().toLowerCase());
    const envBlob = `${env.name} ${env.architectureSpec} ${env.lightingSpec} ${env.colorPalette}`;
    const cleanedEnv = stripNegativeClause(envBlob);

    if (!isSciFiTopic && GENERIC_OBSERVATORY_HIJACK_PATTERN.test(cleanedEnv)) {
      violations.push({
        category: "generic_backdrop_hijack",
        severity: "blocking",
        message: `Environment '${env.name}' uses a generic dark sci-fi observatory backdrop for a non-sci-fi topic ('${story.title}').`,
        suggestedFix: `Replace '${env.name}' with authentic 2D anime environments matching '${story.title}' and ${lock.referenceInspiration}.`,
      });
    }
    if (POSITIVE_NON_2D_PATTERN.test(cleanedEnv)) {
      violations.push({
        category: "non_2d_format",
        severity: "blocking",
        message: `Environment '${env.name}' references non-2D/3D/photorealistic/slideshow rendering.`,
        suggestedFix: "Enforce 2D Japanese TV anime cel-shaded/hand-painted background art only.",
      });
    }
    if (COPYRIGHTED_IP_COPY_PATTERN.test(envBlob)) {
      violations.push({
        category: "copyright_copy",
        severity: "blocking",
        message: `Environment '${env.name}' references copyrighted franchise locations/assets directly.`,
        suggestedFix: "Use original SHAA settings inspired artistically only — remove copyrighted IP names/assets.",
      });
    }
  }

  let prevShotSignature = "";
  let consecutiveSameShotCount = 0;

  for (const scene of story.scenes ?? []) {
    const dialogueText = (scene.dialogueLines ?? []).map((l) => l.text).join(" ");
    const storyboardText = (scene.storyboards ?? [])
      .map((p) => `${p.shotType} ${p.framingNotes} ${p.actionDescription}`)
      .join(" ");
    const fullSceneText = [
      scene.title,
      scene.environmentName,
      scene.promptVisual,
      scene.cameraDirection,
      scene.actingDirection.expression,
      scene.actingDirection.posture,
      scene.continuityNotes,
      storyboardText,
      dialogueText,
    ].join(" ");
    const positiveText = stripNegativeClause(fullSceneText);

    if (POSITIVE_NON_2D_PATTERN.test(positiveText)) {
      violations.push({
        category: "non_2d_format",
        severity: "blocking",
        sceneNumber: scene.sceneNumber,
        message: `Scene ${scene.sceneNumber} drifts toward 3D CGI, photorealistic, hybrid 2D/3D, or slideshow output.`,
        suggestedFix: `Rewrite Scene ${scene.sceneNumber} promptVisual strictly as living 24 FPS 2D Japanese TV anime animation.`,
      });
    }

    if (COPYRIGHTED_IP_COPY_PATTERN.test(fullSceneText)) {
      violations.push({
        category: "copyright_copy",
        severity: "blocking",
        sceneNumber: scene.sceneNumber,
        message: `Scene ${scene.sceneNumber} copies copyrighted character/asset references instead of using artistic direction only.`,
        suggestedFix: `Remove copyrighted names/assets from Scene ${scene.sceneNumber} and keep original SHAA story & Neoz/Vara/Yuji cast.`,
      });
    }

    if (
      lock.lockedProfile === "informational_anime" &&
      ENTERTAINMENT_DRIFT_INTO_INFO_PATTERN.test(positiveText)
    ) {
      violations.push({
        category: "style_drift",
        severity: "blocking",
        sceneNumber: scene.sceneNumber,
        message: `Scene ${scene.sceneNumber} leaks Entertainment/Violet Evergarden/storybook aesthetics into an Informational (${lock.referenceInspiration}) project.`,
        suggestedFix: `Align Scene ${scene.sceneNumber} strictly to Attack on Titan / Wit Studio-inspired dramatic 2D anime lighting, ink weight, and framing.`,
      });
    }

    if (
      lock.lockedProfile === "entertainment_anime" &&
      INFO_DRIFT_INTO_ENTERTAINMENT_PATTERN.test(positiveText)
    ) {
      violations.push({
        category: "style_drift",
        severity: "blocking",
        sceneNumber: scene.sceneNumber,
        message: `Scene ${scene.sceneNumber} leaks Informational/Attack on Titan gritty battle aesthetics into an Entertainment (${lock.referenceInspiration}) project.`,
        suggestedFix: `Align Scene ${scene.sceneNumber} strictly to Violet Evergarden / Kyoto Animation-inspired cinematic painterly 2D anime craft.`,
      });
    }

    if (!isSciFiTopic && GENERIC_OBSERVATORY_HIJACK_PATTERN.test(positiveText)) {
      violations.push({
        category: "generic_backdrop_hijack",
        severity: "blocking",
        sceneNumber: scene.sceneNumber,
        message: `Scene ${scene.sceneNumber} falls back to generic dark observatory studio instead of topic-authentic scenery.`,
        suggestedFix: `Set Scene ${scene.sceneNumber} inside an authentic anime setting grounded in '${story.title}'.`,
      });
    }

    if (ROMANTIC_NEOZ_VARA_PATTERN.test(positiveText)) {
      violations.push({
        category: "platonic_canon_violation",
        severity: "blocking",
        sceneNumber: scene.sceneNumber,
        message: `Scene ${scene.sceneNumber} violates strictly platonic Neoz+Vara canon.`,
        suggestedFix: `Keep Neoz and Vara strictly platonic friends and teammates in Scene ${scene.sceneNumber}.`,
      });
    }

    for (const mascotRule of lock.protectedMascots) {
      for (const driftRe of mascotRule.forbiddenDesignDriftPatterns) {
        if (driftRe.test(positiveText)) {
          violations.push({
            category: "color_design_drift",
            severity: "blocking",
            sceneNumber: scene.sceneNumber,
            message: `Scene ${scene.sceneNumber} alters ${mascotRule.name}'s canonical color/outfit/hair/gender identity.`,
            suggestedFix: mascotRule.forbiddenDesignDriftHint,
          });
        }
      }
    }

    // Continuity check: scene environment should be declared in story.environments
    if (
      envNames.size > 0 &&
      scene.environmentName.trim() &&
      !envNames.has(scene.environmentName.trim().toLowerCase())
    ) {
      violations.push({
        category: "continuity_drift",
        severity: "warning",
        sceneNumber: scene.sceneNumber,
        message: `Scene ${scene.sceneNumber} environment '${scene.environmentName}' is not registered in the locked environments list.`,
        suggestedFix: `Register '${scene.environmentName}' in environments[] with explicit lighting and color palette lock.`,
      });
    }

    const panelShot = (scene.storyboards?.[0]?.shotType ?? scene.cameraDirection)
      .trim()
      .toLowerCase();
    if (prevShotSignature && panelShot === prevShotSignature) {
      consecutiveSameShotCount += 1;
    }
    prevShotSignature = panelShot;
  }

  if (consecutiveSameShotCount >= 2) {
    violations.push({
      category: "continuity_drift",
      severity: "warning",
      message: `Repetitive shot composition detected (${consecutiveSameShotCount} consecutive duplicate shot types across storyboards).`,
      suggestedFix:
        "Vary consecutive shot types (wide establishing, over-the-shoulder, low-angle tracking, expressive close-up, side-profile, pull-out).",
    });
  }

  const blockingCount = violations.filter((v) => v.severity === "blocking").length;
  const warningCount = violations.filter((v) => v.severity === "warning").length;
  const score = Math.max(0, 100 - blockingCount * 22 - warningCount * 6);
  const repairDirectives = [...new Set(violations.map((v) => v.suggestedFix))];

  return {
    lockVersion: lock.version,
    lockedProfile: lock.lockedProfile,
    referenceInspiration: lock.referenceInspiration,
    passed: blockingCount === 0,
    score,
    blockingCount,
    warningCount,
    violations,
    repairDirectives,
  };
}

/**
 * Deterministic pipeline safeguard enforcing Permanent Anime Style Lock onto a story bundle:
 *   - Strips any official mascot accidentally placed inside `newCharacters`
 *   - Ensures every scene `promptVisual` carries the locked profile's artistic anchor cleanly
 *   - Registers missing scene environments into `environments[]` with locked profile palette/lighting
 *   - Re-runs `validatePermanentAnimeStyleLock()` to prove post-enforcement status transparently
 */
export function enforcePermanentStyleLockOnStory(
  story: StructuredStoryOutput,
  lock: PermanentAnimeStyleLock,
  context?: { topicText?: string }
): {
  story: StructuredStoryOutput;
  report: StyleLockValidationReport;
  repairedAutomatically: boolean;
} {
  const officialSlugs = new Set<string>(OFFICIAL_MASCOTS.map((m) => m.slug));
  let repairedAutomatically = false;

  const cleanNewChars = (story.newCharacters ?? []).filter((c) => {
    const isProtected = officialSlugs.has(c.slug.trim().toLowerCase());
    if (isProtected) repairedAutomatically = true;
    return !isProtected;
  });

  const styleTag =
    lock.lockedProfile === "entertainment_anime"
      ? "[Permanent Style Lock: Violet Evergarden / Kyoto Animation-inspired Cinematic Painterly 2D TV Anime]"
      : "[Permanent Style Lock: Attack on Titan / Wit Studio-inspired Dramatic Cinematic 2D TV Anime]";

  const envList = [...(story.environments ?? [])];
  const envNameSet = new Set(envList.map((e) => e.name.trim().toLowerCase()));

  const enforcedScenes = story.scenes.map((scene) => {
    const trimmedPrompt = scene.promptVisual.trim();
    const hasStyleAnchor =
      lock.lockedProfile === "entertainment_anime"
        ? /violet\s+evergarden|kyoto\s+animation|cinematic\s+painterly/i.test(trimmedPrompt)
        : /attack\s+on\s+titan|wit\s+studio|dramatic\s+cinematic\s+2d/i.test(trimmedPrompt);

    let nextPrompt = trimmedPrompt;
    if (!hasStyleAnchor) {
      nextPrompt = `${styleTag} ${trimmedPrompt}`.slice(0, 1980);
      repairedAutomatically = true;
    }

    const envName = scene.environmentName.trim();
    if (envName && !envNameSet.has(envName.toLowerCase()) && envList.length < 8) {
      envNameSet.add(envName.toLowerCase());
      envList.push({
        name: envName,
        architectureSpec:
          lock.lockedProfile === "entertainment_anime"
            ? "Hand-painted painterly watercolor 2D anime environment with rich architectural and natural depth"
            : "Dramatic high-contrast 2D anime environment with bold ink architectural structure and atmospheric scale",
        layoutSpec: "Foreground depth plane, active midground character blocking, layered cinematic background",
        propsSpec: "Topic-authentic environmental details and subtle atmospheric motion",
        lightingSpec: lock.artDirection.lightingAndBackgroundRule.slice(0, 280),
        colorPalette:
          lock.lockedProfile === "entertainment_anime"
            ? "Harmonious natural daylight/twilight painterly palette preserving clean character skin tones"
            : "High-contrast directional key light, slate-teal atmospheric shadows, dramatic warm rim highlights",
        cameraOrientationRules: "Preserve 180-degree continuity axis and varied shot angles across scenes",
      });
      repairedAutomatically = true;
    }

    return {
      ...scene,
      promptVisual: nextPrompt,
    };
  });

  const nextStory: StructuredStoryOutput = {
    ...story,
    newCharacters: cleanNewChars,
    environments: envList,
    scenes: enforcedScenes,
  };

  const report = validatePermanentAnimeStyleLock(nextStory, lock, context);
  return {
    story: nextStory,
    report,
    repairedAutomatically,
  };
}
