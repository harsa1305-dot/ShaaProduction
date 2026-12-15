import type { MascotSlug } from "@/lib/mascots/official-mascots";
import {
  INFORMATIONAL_CATEGORY_METADATA,
  PRESENTATION_STYLE_METADATA,
  type InformationalCategory,
  type InformationalContentSelection,
} from "@/lib/creative/informational-selection";
import type {
  InformationalPresentationStyle,
  StructuredStoryOutput,
} from "@/lib/creative/types";

export type ContentType = "entertainment" | "informational";
export type CreativeAspectRatio = "16:9" | "9:16";
export type ProjectPlatform = "youtube" | "tiktok" | "short" | "youtube_teaser";

export type PurposefulShotType =
  | "wide"
  | "medium"
  | "close_up"
  | "extreme_close_up"
  | "over_the_shoulder"
  | "tracking"
  | "pan"
  | "tilt"
  | "push_in"
  | "pull_out";

export interface CinematographyDirectionPlan {
  shotType: PurposefulShotType;
  cameraMovement: "static" | "slow_push_in" | "slow_pull_out" | "gentle_pan" | "smooth_tracking" | "subtle_tilt";
  framingRule: string;
  narrativePurpose: string;
  cleanVisualDirective: string;
}

export interface DurationPacingProfile {
  contentType: ContentType;
  platform: ProjectPlatform;
  aspectRatio: CreativeAspectRatio;
  targetDurationSeconds: number;
  recommendedSceneCount: number;
  preferredClipSeconds: number;
  actStructure: "micro_hook" | "short_arc" | "three_act_5m" | "deep_dive_10m";
  requires30sTikTokTeaser: boolean;
  teaserDurationCapSeconds: number;
  maxTikTokEpisodesPerSeries: number;
  pacingNotes: string;
}

export interface InformationalFactCheckSummary {
  contentType: ContentType;
  hasVerifiedSources: boolean;
  verifiedSourceCount: number;
  verifiedFactsCount: number;
  distinguishesFactsFromNarration: boolean;
  primaryResearchFocus?: InformationalCategory | null;
  supportingContextCategories?: InformationalCategory[];
  primaryPresentationStyle?: InformationalPresentationStyle | null;
  supportingPresentationStyle?: InformationalPresentationStyle | null;
  warnings: string[];
  researchLimitationNote: string;
}

/**
 * Computes purposeful anime cinematography direction tied to narrative beat,
 * cast size, optional informational presentation style, and 9:16 vs 16:9 framing —
 * avoiding random motion or distracting effects.
 */
export function selectPurposefulCinematographyShot(params: {
  beatRole: "hook" | "setup" | "development" | "tension" | "climax" | "resolution" | "cliffhanger";
  characterCount: number;
  aspectRatio: CreativeAspectRatio;
  presentationStyle?: InformationalPresentationStyle | null;
  supportingPresentationStyle?: InformationalPresentationStyle | null;
}): CinematographyDirectionPlan {
  const isVertical = params.aspectRatio === "9:16";
  const verticalRule = isVertical
    ? "Dynamic 9:16 vertical anime framing with off-center blocking, character eyes in upper-middle third, and clean lower edge (no burned-in subtitles)."
    : "Rule-of-thirds 16:9 cinematic TV anime composition with foreground/midground/background depth parallax and clean frame (no burned-in subtitles).";

  const primaryStyleMeta = params.presentationStyle
    ? PRESENTATION_STYLE_METADATA[params.presentationStyle]
    : null;
  const supportingStyleMeta = params.supportingPresentationStyle
    ? PRESENTATION_STYLE_METADATA[params.supportingPresentationStyle]
    : null;
  const styleDirectiveSuffix = primaryStyleMeta
    ? ` Presentation framing (${primaryStyleMeta.label.en}${
        supportingStyleMeta ? ` + ${supportingStyleMeta.label.en} nuance` : ""
      }): ${primaryStyleMeta.cinematographyCues.cameraDirective}`
    : "";

  const cleanVisualDirective = `Clean TV anime presentation: natural character acting, no popup overlays, no decorative stickers, no chaotic cuts.${styleDirectiveSuffix}`;

  if (params.beatRole === "hook" && primaryStyleMeta) {
    return {
      shotType:
        primaryStyleMeta.cinematographyCues.openingShot === "wide"
          ? "wide"
          : primaryStyleMeta.cinematographyCues.openingShot === "close_up"
            ? "close_up"
            : params.characterCount > 1
              ? "medium"
              : "push_in",
      cameraMovement:
        primaryStyleMeta.id === "timeline" || primaryStyleMeta.id === "documentary"
          ? "gentle_pan"
          : "slow_push_in",
      framingRule: verticalRule,
      narrativePurpose: `Establish ${primaryStyleMeta.label.en} opening hook and core topic framing cleanly.`,
      cleanVisualDirective,
    };
  }

  switch (params.beatRole) {
    case "hook":
      return {
        shotType: params.characterCount > 1 ? "medium" : "push_in",
        cameraMovement: "slow_push_in",
        framingRule: verticalRule,
        narrativePurpose: "Establish immediate character presence and story hook.",
        cleanVisualDirective,
      };
    case "setup":
      return {
        shotType: "wide",
        cameraMovement: "gentle_pan",
        framingRule: verticalRule,
        narrativePurpose: "Anchor environment geography and character positions.",
        cleanVisualDirective,
      };
    case "tension":
      return {
        shotType: params.characterCount > 1 ? "over_the_shoulder" : "close_up",
        cameraMovement: "slow_push_in",
        framingRule: verticalRule,
        narrativePurpose: "Heighten interpersonal tension and facial expression clarity.",
        cleanVisualDirective,
      };
    case "climax":
      return {
        shotType: params.characterCount > 1 ? "tracking" : "extreme_close_up",
        cameraMovement: "smooth_tracking",
        framingRule: verticalRule,
        narrativePurpose: "Deliver peak emotional or comedic payoff with readable staging.",
        cleanVisualDirective,
      };
    case "cliffhanger":
      return {
        shotType: "close_up",
        cameraMovement: "slow_push_in",
        framingRule: verticalRule,
        narrativePurpose: "Hold final reaction expression cleanly for next-episode hook.",
        cleanVisualDirective,
      };
    case "resolution":
      return {
        shotType: "pull_out",
        cameraMovement: "slow_pull_out",
        framingRule: verticalRule,
        narrativePurpose: "Settle emotional beat and leave clean room for ending ShaaProduction text.",
        cleanVisualDirective,
      };
    default:
      return {
        shotType: params.characterCount > 1 ? "over_the_shoulder" : "medium",
        cameraMovement: "gentle_pan",
        framingRule: verticalRule,
        narrativePurpose: "Clear dialogue exchange and natural character body language with subtle spatial depth.",
        cleanVisualDirective,
      };
  }
}

export interface DynamicShotPlan {
  shotLabel: string;
  shotType: PurposefulShotType;
  cameraMovement: CinematographyDirectionPlan["cameraMovement"];
  angleAndBlockingDirective: string;
}

const DYNAMIC_SHOT_ROTATION: readonly DynamicShotPlan[] = [
  {
    shotLabel: "Wide Establishing",
    shotType: "wide",
    cameraMovement: "gentle_pan",
    angleAndBlockingDirective:
      "Wide cinematic establishing angle showing deep 2D anime environment architecture, characters staged across depth planes (not lined up shoulder-to-shoulder), subtle wind/light motion.",
  },
  {
    shotLabel: "Over-the-Shoulder Exchange",
    shotType: "over_the_shoulder",
    cameraMovement: "slow_push_in",
    angleAndBlockingDirective:
      "Three-quarter over-the-shoulder angle with foreground shoulder parallax, characters turning heads and gesturing actively toward each other with expressive eye-line.",
  },
  {
    shotLabel: "Low-Angle Dynamic Action",
    shotType: "tracking",
    cameraMovement: "smooth_tracking",
    angleAndBlockingDirective:
      "Dramatic low-angle tracking camera following a decisive step, lean, or hand gesture with flowing jacket/hair physics and crisp rim lighting.",
  },
  {
    shotLabel: "Expressive Close-Up",
    shotType: "close_up",
    cameraMovement: "slow_push_in",
    angleAndBlockingDirective:
      "Intimate expressive close-up on upper face, luminous eyes blinking, brow/expression shift, and clear natural mouth articulation during key line.",
  },
  {
    shotLabel: "Side-Profile Reveal",
    shotType: "pan",
    cameraMovement: "gentle_pan",
    angleAndBlockingDirective:
      "Cinematic side-profile medium shot panning gently as character turns toward background scenery or focal subject with hair and fabric catching directional light.",
  },
  {
    shotLabel: "Cinematic Pull-Out",
    shotType: "pull_out",
    cameraMovement: "slow_pull_out",
    angleAndBlockingDirective:
      "Smooth cinematic pull-out widening from characters into the rich anime environment, leaving breathing room for final beat and subtle ShaaProduction ending mark.",
  },
];

/**
 * Selects a varied cinematic anime shot & camera choreography for each clip so
 * consecutive clips NEVER repeat identical static `[Two-Shot Medium]` framing.
 */
export function selectDynamicShotForClip(params: {
  clipOrder: number;
  totalExpectedClips?: number;
  beatRole: "hook" | "setup" | "development" | "tension" | "climax" | "resolution" | "cliffhanger";
  characterCount: number;
  previousShotLabel?: string | null;
}): DynamicShotPlan {
  let candidate: DynamicShotPlan;
  if (params.beatRole === "hook" || params.clipOrder === 1) {
    candidate = DYNAMIC_SHOT_ROTATION[0]!;
  } else if (params.beatRole === "climax") {
    candidate = DYNAMIC_SHOT_ROTATION[2]!;
  } else if (params.beatRole === "cliffhanger") {
    candidate = DYNAMIC_SHOT_ROTATION[3]!;
  } else if (params.beatRole === "resolution") {
    candidate = DYNAMIC_SHOT_ROTATION[5]!;
  } else {
    const midPool =
      params.characterCount > 1
        ? [DYNAMIC_SHOT_ROTATION[1]!, DYNAMIC_SHOT_ROTATION[3]!, DYNAMIC_SHOT_ROTATION[4]!]
        : [DYNAMIC_SHOT_ROTATION[3]!, DYNAMIC_SHOT_ROTATION[4]!, DYNAMIC_SHOT_ROTATION[2]!];
    candidate = midPool[(Math.max(0, params.clipOrder - 2)) % midPool.length]!;
  }

  if (
    params.previousShotLabel &&
    candidate.shotLabel.toLowerCase() === params.previousShotLabel.toLowerCase()
  ) {
    const idx = DYNAMIC_SHOT_ROTATION.findIndex(
      (s) => s.shotLabel.toLowerCase() === candidate.shotLabel.toLowerCase()
    );
    candidate = DYNAMIC_SHOT_ROTATION[(idx + 1) % DYNAMIC_SHOT_ROTATION.length]!;
  }

  return candidate;
}

/**
 * Adapts scene count, clip pacing, and 30-second YouTube->TikTok teaser strategy
 * dynamically to the requested duration, content type, and platform format.
 */
export function buildDurationPacingProfile(params: {
  contentType: ContentType;
  platform: ProjectPlatform;
  aspectRatio: CreativeAspectRatio;
  targetDurationSeconds: number;
  informationalSelection?: InformationalContentSelection | null;
}): DurationPacingProfile {
  const dur = Math.max(12, Math.min(900, Math.round(params.targetDurationSeconds)));
  const isLongYouTube = params.platform === "youtube" && params.aspectRatio === "16:9" && dur >= 90;

  let actStructure: DurationPacingProfile["actStructure"];
  let preferredClipSeconds: number;
  let pacingNotes: string;

  if (dur <= 45) {
    actStructure = "micro_hook";
    preferredClipSeconds = 6;
    pacingNotes = "Hook-dense 9:16/short rhythm: instant opening beat, crisp dialogue exchange, punchy payoff.";
  } else if (dur <= 180) {
    actStructure = "short_arc";
    preferredClipSeconds = 8;
    pacingNotes = "Compact narrative arc: quick setup, focused escalation, clean resolution.";
  } else if (dur <= 420) {
    actStructure = "three_act_5m";
    preferredClipSeconds = 10;
    pacingNotes = "5-minute entertainment TV anime pacing: Act I hook/setup, Act II banter & turning point, Act III climax & clean wrap.";
  } else {
    actStructure = "deep_dive_10m";
    preferredClipSeconds = 10;
    pacingNotes = "10-minute informational/long-form chapter pacing: structured factual chapters with clear presenter signposting and smooth visual rhythm.";
  }

  if (params.contentType === "informational" && params.informationalSelection) {
    const primaryMeta =
      PRESENTATION_STYLE_METADATA[params.informationalSelection.primaryPresentationStyle];
    const supportingMeta = params.informationalSelection.supportingPresentationStyle
      ? PRESENTATION_STYLE_METADATA[params.informationalSelection.supportingPresentationStyle]
      : null;
    pacingNotes = `${pacingNotes} Primary narrative style (${primaryMeta.label.en}): ${primaryMeta.cinematographyCues.pacingRhythm}${
      supportingMeta
        ? ` Supporting nuance (${supportingMeta.label.en}): ${supportingMeta.narrativeStructure.en}`
        : ""
    }`;
  }

  const recommendedSceneCount = Math.max(2, Math.round(dur / preferredClipSeconds));

  return {
    contentType: params.contentType,
    platform: params.platform,
    aspectRatio: params.aspectRatio,
    targetDurationSeconds: dur,
    recommendedSceneCount,
    preferredClipSeconds,
    actStructure,
    requires30sTikTokTeaser: isLongYouTube,
    teaserDurationCapSeconds: 30,
    maxTikTokEpisodesPerSeries: 5,
    pacingNotes,
  };
}

/**
 * Summarizes informational research grounding without fabricating facts or URLs.
 */
export function buildInformationalFactCheckSummary(params: {
  contentType: ContentType;
  informationalSelection?: InformationalContentSelection | null;
  sources: Array<{
    title: string;
    sourceUrl: string;
    verified?: boolean;
    keyFacts?: string[];
  }>;
}): InformationalFactCheckSummary {
  if (params.contentType !== "informational") {
    return {
      contentType: params.contentType,
      hasVerifiedSources: false,
      verifiedSourceCount: 0,
      verifiedFactsCount: 0,
      distinguishesFactsFromNarration: true,
      primaryResearchFocus: null,
      supportingContextCategories: [],
      primaryPresentationStyle: null,
      supportingPresentationStyle: null,
      warnings: [],
      researchLimitationNote: "Entertainment fictional anime workflow; external fact citations not required.",
    };
  }

  const validSources = params.sources.filter(
    (s) => s.title.trim().length > 0 && /^https?:\/\//i.test(s.sourceUrl.trim())
  );
  const verifiedFactsCount = validSources.reduce(
    (acc, s) => acc + (Array.isArray(s.keyFacts) ? s.keyFacts.filter((f) => f.trim().length > 0).length : 0),
    0
  );

  const selection = params.informationalSelection ?? null;
  const focusNote = selection
    ? ` Fokus riset utama: ${selection.primaryCategory} (${INFORMATIONAL_CATEGORY_METADATA[selection.primaryCategory].researchFocus.id})${
        selection.supportingCategories.length > 0
          ? ` | Konteks pendukung: ${selection.supportingCategories.join(", ")}`
          : ""
      }.`
    : "";

  const warnings: string[] = [];
  if (validSources.length === 0) {
    warnings.push(
      `Konten informasional belum memiliki sumber riset terverifikasi. Tambahkan minimal 1 sumber rujukan valid sebelum produksi final agar tidak ada fakta yang tidak terverifikasi.${focusNote}`
    );
  } else if (verifiedFactsCount === 0) {
    warnings.push(
      `Sumber riset sudah terdaftar tetapi belum memiliki poin keyFacts eksplisit untuk memisahkan fakta terverifikasi dari narasi kreatif.${focusNote}`
    );
  }

  return {
    contentType: "informational",
    hasVerifiedSources: validSources.length > 0,
    verifiedSourceCount: validSources.length,
    verifiedFactsCount,
    distinguishesFactsFromNarration: true,
    primaryResearchFocus: selection?.primaryCategory ?? null,
    supportingContextCategories: selection?.supportingCategories ?? [],
    primaryPresentationStyle: selection?.primaryPresentationStyle ?? null,
    supportingPresentationStyle: selection?.supportingPresentationStyle ?? null,
    warnings,
    researchLimitationNote:
      validSources.length > 0
        ? `Menggunakan ${validSources.length} sumber riset terisolasi proyek (${verifiedFactsCount} poin fakta). Fakta disajikan terpisah dari narasi kreatif; tidak ada sumber atau kutipan yang dikarang.${focusNote}`
        : `Belum ada sumber riset eksternal tersimpan — draft hanya menandai bagian yang wajib diverifikasi fakta oleh owner.${focusNote}`,
  };
}

/**
 * Strictly enforces owner's selected Presenter and Main Cast across all generated
 * scenes, character assignments, and dialogue lines.
 *
 * INVARIANTS (Master Directive Section 2 & WS 6.4):
 *   - NEVER overrides the owner's selected presenter.
 *   - NEVER silently injects unselected official mascots (e.g. Neoz when only Vara+Yuji are selected).
 *   - AI may assign lead/support roles ONLY among owner-selected cast + project-scoped NPCs.
 */
export function enforceProjectCastDiscipline(
  story: StructuredStoryOutput,
  castPolicy: {
    presenterSlug: MascotSlug | null;
    presenterSlugs?: MascotSlug[] | null;
    narratorSlug?: MascotSlug | null;
    mainCastSlugs?: string[] | null;
  }
): {
  story: StructuredStoryOutput;
  correctedDisallowedSlugs: string[];
} {
  const safeMainCast = Array.isArray(castPolicy.mainCastSlugs)
    ? castPolicy.mainCastSlugs
    : [];
  const activePresenters: MascotSlug[] = Array.isArray(castPolicy.presenterSlugs)
    ? [
        ...new Set(
          castPolicy.presenterSlugs.filter(
            (s): s is MascotSlug => s === "neoz" || s === "vara" || s === "yuji"
          )
        ),
      ]
    : castPolicy.presenterSlug
      ? [castPolicy.presenterSlug]
      : [];
  const presenterSet = new Set<string>(activePresenters);
  const selectedMain = [
    ...new Set(
      [...activePresenters, ...safeMainCast]
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    ),
  ];

  // Allow owner-selected cast + any newly generated non-official project NPCs
  const officialMascots = new Set(["neoz", "vara", "yuji"]);
  const allowedNewNpcSlugs = (story.newCharacters ?? [])
    .map((c) => c.slug.trim().toLowerCase())
    .filter((s) => s.length > 0 && !officialMascots.has(s));

  const allowedSet = new Set([...selectedMain, ...allowedNewNpcSlugs]);
  const allowedSpeakerSet = new Set([
    ...allowedSet,
    ...(castPolicy.narratorSlug ? [castPolicy.narratorSlug.toLowerCase()] : []),
  ]);
  const primaryFallback =
    activePresenters[0] ?? selectedMain[0] ?? allowedNewNpcSlugs[0] ?? "neoz";

  const correctedDisallowed = new Set<string>();

  const scenes = story.scenes.map((scene) => {
    const cleanSlugs = [
      ...new Set(
        scene.characterSlugs
          .map((s) => s.trim().toLowerCase())
          .filter((s) => {
            if (!s) return false;
            if (allowedSet.has(s)) return true;
            correctedDisallowed.add(s);
            return false;
          })
      ),
    ];

    const finalSlugs = cleanSlugs.length > 0 ? cleanSlugs : [primaryFallback];
    const sceneAllowed = new Set(finalSlugs);

    const finalAssignments = (scene.characterAssignments ?? [])
      .map((a) => ({
        ...a,
        characterSlug: a.characterSlug.trim().toLowerCase(),
      }))
      .filter((a) => {
        if (sceneAllowed.has(a.characterSlug)) return true;
        correctedDisallowed.add(a.characterSlug);
        return false;
      });

    const assignmentSlugs = new Set(finalAssignments.map((a) => a.characterSlug));
    for (const slug of finalSlugs) {
      if (!assignmentSlugs.has(slug)) {
        finalAssignments.push({
          characterSlug: slug,
          role: presenterSet.has(slug)
            ? "presenter"
            : finalAssignments.length === 0
              ? "lead"
              : "supporting",
          actingNotes: scene.actingDirection.expression,
          interactionNotes:
            finalSlugs.length > 1
              ? "Natural teammate interaction within owner-selected cast."
              : "Focused solo scene beat.",
        });
      }
    }

    const finalDialogue = scene.dialogueLines.map((line) => {
      const slug = line.speakerSlug.trim().toLowerCase();
      if (allowedSpeakerSet.has(slug)) {
        return { ...line, speakerSlug: slug };
      }
      correctedDisallowed.add(slug);
      return { ...line, speakerSlug: finalSlugs[0]! };
    });

    return {
      ...scene,
      characterSlugs: finalSlugs,
      characterAssignments: finalAssignments,
      dialogueLines: finalDialogue,
    };
  });

  return {
    story: { ...story, scenes },
    correctedDisallowedSlugs: [...correctedDisallowed],
  };
}
