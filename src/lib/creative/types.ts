import { z } from "zod";
import type { MascotSlug } from "@/lib/mascots/official-mascots";
import type { AnimeMotionMode } from "@/lib/production/anime-motion";
import type { DualCurrencyProductionEstimate } from "@/lib/production/types";
import {
  normalizeEntertainmentPaletteId,
  normalizeVisualIntensityId,
  type CompositingEffectFlags,
  type EntertainmentPaletteId,
  type VisualIntensityId,
  type VisualProfileId,
} from "@/lib/production/visual-profiles";
import type { VideoGenerationResolution } from "@/lib/providers/cost-calculator";
import type { TtsProviderId } from "@/lib/providers/owner-selection-types";
import type { MediaProviderStatus, VideoProviderId } from "@/lib/video/types";
import {
  AVAILABLE_GENRES,
  ENTERTAINMENT_GENRES,
  INFORMATIONAL_CATEGORIES,
  INFORMATIONAL_PRESENTATION_STYLES,
  RECOMMENDED_DEFAULT_DURATIONS,
  normalizePresenterSlugs,
  resolveEffectiveCastSelection,
  type InformationalPresentationStyle,
  type ProductionWorkflowMode,
  type ShortFormTargetPlatform,
} from "./constants";
import {
  buildAutoInformationalSelection,
  getInformationalCategoryLabel,
  getPresentationStyleLabel,
  hasOwnerOverriddenRecommendation,
  INFORMATIONAL_CATEGORY_METADATA,
  isInformationalCategory,
  isInformationalPresentationStyle,
  MAX_SUPPORTING_INFORMATIONAL_CATEGORIES,
  MAX_SUPPORTING_PRESENTATION_STYLES,
  normalizeInformationalCategory,
  PRESENTATION_STYLE_METADATA,
  recommendInformationalSelection,
  resolveInformationalSelectionFromRecord,
  validateInformationalSelection,
  type InformationalCategory,
  type InformationalContentSelection,
  type InformationalRecommendation,
  type InformationalSelectionMode,
} from "./informational-selection";

export {
  AVAILABLE_GENRES,
  ENTERTAINMENT_GENRES,
  INFORMATIONAL_CATEGORIES,
  INFORMATIONAL_CATEGORY_METADATA,
  INFORMATIONAL_PRESENTATION_STYLES,
  MAX_SUPPORTING_INFORMATIONAL_CATEGORIES,
  MAX_SUPPORTING_PRESENTATION_STYLES,
  PRESENTATION_STYLE_METADATA,
  RECOMMENDED_DEFAULT_DURATIONS,
  buildAutoInformationalSelection,
  getInformationalCategoryLabel,
  getPresentationStyleLabel,
  hasOwnerOverriddenRecommendation,
  isInformationalCategory,
  isInformationalPresentationStyle,
  normalizeInformationalCategory,
  normalizePresenterSlugs,
  recommendInformationalSelection,
  resolveEffectiveCastSelection,
  resolveInformationalSelectionFromRecord,
  validateInformationalSelection,
};
export type {
  InformationalCategory,
  InformationalContentSelection,
  InformationalPresentationStyle,
  InformationalRecommendation,
  InformationalSelectionMode,
  ProductionWorkflowMode,
  ShortFormTargetPlatform,
};

export const informationalCategoryEnumSchema = z.enum([
  "History",
  "Science",
  "Technology",
  "Biography",
  "Geography & Nature",
  "Economics & Society",
  "Psychology",
  "Education",
]);

export const informationalPresentationStyleEnumSchema = z.enum([
  "documentary",
  "explainer",
  "storytelling",
  "investigative",
  "timeline",
  "case_study",
]);

export const informationalRecommendationSchema = z
  .object({
    primaryCategory: informationalCategoryEnumSchema,
    supportingCategories: z
      .array(informationalCategoryEnumSchema)
      .max(MAX_SUPPORTING_INFORMATIONAL_CATEGORIES)
      .default([]),
    primaryPresentationStyle: informationalPresentationStyleEnumSchema,
    supportingPresentationStyle: informationalPresentationStyleEnumSchema
      .nullable()
      .optional()
      .default(null),
    rationale: z
      .object({
        id: z.string().trim().min(4).max(1200),
        en: z.string().trim().min(4).max(1200),
      })
      .strict(),
    confidence: z.enum(["high", "medium"]).default("medium"),
    matchedSignals: z.array(z.string().trim().min(1).max(80)).max(10).default([]),
    engine: z.literal("deterministic_topic_analyzer").default("deterministic_topic_analyzer"),
  })
  .strict();

export const informationalContentSelectionSchema = z
  .object({
    selectionMode: z.enum(["auto", "manual"]),
    primaryCategory: z.string().trim(),
    supportingCategories: z.array(z.string().trim()).default([]),
    primaryPresentationStyle: z.string().trim(),
    supportingPresentationStyle: z.string().trim().nullable().optional().default(null),
    aiRecommendation: informationalRecommendationSchema.nullable().optional().default(null),
    ownerOverridden: z.boolean().optional().default(false),
  })
  .strict()
  .superRefine((val, ctx) => {
    const check = validateInformationalSelection(val);
    if (!check.valid) {
      for (const issue of check.issues) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [issue.field],
          message: issue.message,
        });
      }
    }
  })
  .transform((val): InformationalContentSelection => ({
    selectionMode: val.selectionMode,
    primaryCategory: val.primaryCategory as InformationalCategory,
    supportingCategories: val.supportingCategories as InformationalCategory[],
    primaryPresentationStyle: val.primaryPresentationStyle as InformationalPresentationStyle,
    supportingPresentationStyle:
      val.supportingPresentationStyle && val.supportingPresentationStyle.length > 0
        ? (val.supportingPresentationStyle as InformationalPresentationStyle)
        : null,
    aiRecommendation: val.aiRecommendation ?? null,
    ownerOverridden:
      Boolean(val.ownerOverridden) ||
      hasOwnerOverriddenRecommendation(
        {
          primaryCategory: val.primaryCategory as InformationalCategory,
          supportingCategories: val.supportingCategories as InformationalCategory[],
          primaryPresentationStyle: val.primaryPresentationStyle as InformationalPresentationStyle,
          supportingPresentationStyle:
            val.supportingPresentationStyle && val.supportingPresentationStyle.length > 0
              ? (val.supportingPresentationStyle as InformationalPresentationStyle)
              : null,
        },
        val.aiRecommendation
      ),
  }));

export const informationalSourceInputSchema = z
  .object({
    title: z.string().trim().min(2).max(200),
    sourceUrl: z.string().trim().url().max(600),
    publisher: z.string().trim().max(120).optional().default(""),
    publishedDate: z.string().trim().max(40).optional().default(""),
    accessedDate: z.string().trim().max(40).optional().default(""),
    reliabilityNotes: z.string().trim().max(400).optional().default(""),
    summary: z.string().trim().max(1000).optional().default(""),
    keyFacts: z.array(z.string().trim().min(2).max(400)).max(12).optional().default([]),
    verified: z.boolean().optional().default(true),
  })
  .strict();

export const informationalResearchRecordSchema = z
  .object({
    researchTopic: z.string().trim().max(240).optional().default(""),
    mainFindings: z.array(z.string().trim().min(2).max(400)).max(15).optional().default([]),
    importantClaims: z
      .array(
        z
          .object({
            claim: z.string().trim().min(2).max(400),
            sourceTitle: z.string().trim().max(200).optional().default(""),
            verificationStatus: z
              .enum(["verified", "interpretation", "uncertain"])
              .optional()
              .default("verified"),
          })
          .strict()
      )
      .max(20)
      .optional()
      .default([]),
    uncertaintyNotes: z.string().trim().max(1000).optional().default(""),
  })
  .strict();

export type InformationalResearchRecord = z.infer<
  typeof informationalResearchRecordSchema
>;

export const visualIntensityInputSchema = z
  .enum([
    "soft_informative",
    "cinematic_informative",
    "dramatic_informative",
    "soft_painterly",
    "cinematic_painterly",
    "expressive_painterly",
    "soft_storybook",
    "classic_storybook",
    "expressive_storybook",
  ])
  .transform(
    (value): VisualIntensityId => normalizeVisualIntensityId(value) ?? "cinematic_painterly"
  );

export const entertainmentPaletteInputSchema = z
  .enum([
    "warm_daylight",
    "soft_sunset",
    "indoor_warm",
    "cool_daylight",
    "rainy_atmosphere",
    "emotional_evening",
    "night_fantasy",
    "comedic_bright",
    "gentle_emotional",
  ])
  .transform(
    (value): EntertainmentPaletteId =>
      normalizeEntertainmentPaletteId(value) ?? "warm_daylight"
  );

export const visualEffectFlagsPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    colorGrading: z.boolean().optional(),
    edgeEnhancement: z.boolean().optional(),
    bloomRimLight: z.boolean().optional(),
    vignette: z.boolean().optional(),
    filmGrain: z.boolean().optional(),
    paperTexture: z.boolean().optional(),
    softDiffusion: z.boolean().optional(),
    liftedBlacks: z.boolean().optional(),
    coloredLineart: z.boolean().optional(),
  })
  .strict();

export const sceneCharacterAssignmentSchema = z
  .object({
    characterSlug: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .regex(/^[a-z0-9_-]+$/i, "Slug karakter hanya boleh huruf, angka, _ atau -"),
    characterId: z.string().uuid().nullable().optional(),
    role: z
      .enum(["lead", "supporting", "cameo", "presenter", "narrator"])
      .optional()
      .default("supporting"),
    actingNotes: z.string().trim().max(300).optional().default(""),
    interactionNotes: z.string().trim().max(300).optional().default(""),
    voiceProfileId: z.string().trim().max(120).nullable().optional(),
    referencePath: z.string().trim().max(400).nullable().optional(),
  })
  .strict();

export type SceneCharacterAssignment = z.infer<typeof sceneCharacterAssignmentSchema>;

export const createProjectInputSchema = z
  .object({
    title: z.string().trim().min(3, "Judul proyek minimal 3 karakter").max(140),
    ideaPrompt: z.string().trim().min(10, "Ide cerita minimal 10 karakter").max(4000),
    contentType: z.enum(["entertainment", "informational"]),
    genres: z
      .array(z.string().trim().min(2).max(40))
      .min(1, "Pilih minimal 1 genre")
      .max(4, "Maksimal 4 genre"),
    platform: z.enum(["youtube", "tiktok", "short", "youtube_teaser"]),
    /** Explicit primary workflow mode (Addendum #2): `post_youtube` or `post_short`. */
    workflowMode: z.enum(["post_youtube", "post_short"]).optional(),
    /** Target short-form platforms when `workflowMode === "post_short"` (TikTok &/or YouTube Shorts). */
    shortFormPlatforms: z
      .array(z.enum(["tiktok", "youtube_shorts"]))
      .min(1)
      .max(2)
      .optional(),
    /** Optional dedicated informational category (legacy primary scalar, synced with `informationalSelection`). */
    informationalCategory: z.string().trim().min(2).max(80).nullable().optional(),
    /** Optional informational presentation style (legacy primary scalar, synced with `informationalSelection`). */
    presentationStyle: z
      .enum([
        "documentary",
        "explainer",
        "storytelling",
        "investigative",
        "timeline",
        "case_study",
      ])
      .nullable()
      .optional(),
    /** Full Informational Content Selection (Auto AI / Manual, 1 primary + <=2 supporting categories, 1 primary + <=1 supporting style). */
    informationalSelection: informationalContentSelectionSchema.nullable().optional(),
    existingSeriesId: z.string().uuid().nullable().optional(),
    seriesTitle: z.string().trim().min(2).max(140).optional(),
    targetEpisodes: z.number().int().min(1).max(100).default(1),
    episodeNumber: z.number().int().min(1).max(100).default(1),
    episodeTitle: z.string().trim().min(2).max(140).optional(),
    /** Optional primary visual presenter mascot (`null` = tanpa presenter / pure ensemble cast). */
    presenterSlug: z.enum(["neoz", "vara", "yuji"]).nullable().default("neoz"),
    /**
     * Multi-presenter selection (0..3 unique official mascots):
     * supports none, Neoz/Vara/Yuji solo, any 2-mascot combination, or all 3 simultaneously.
     */
    presenterSlugs: z
      .array(z.enum(["neoz", "vara", "yuji"]))
      .max(3, "Maksimal 3 presenter maskot resmi (Neoz, Vara, Yuji)")
      .optional(),
    /**
     * Separate owner-controlled Narrator Voice mascot (`neoz` | `vara` | `yuji`, or `null` = none/follow cast).
     * Strictly decoupled from visual presenter; AI may recommend only and NEVER silently overrides owner choice.
     */
    narratorSlug: z.enum(["neoz", "vara", "yuji"]).nullable().optional(),
    /** Multi-character Main Cast selection (official mascots &/or custom slugs). */
    mainCastSlugs: z
      .array(
        z
          .string()
          .trim()
          .min(2)
          .max(60)
          .regex(/^[a-z0-9_-]+$/i, "Slug karakter tidak valid")
      )
      .min(1, "Pilih minimal 1 karakter untuk Main Cast")
      .max(12, "Maksimal 12 karakter Main Cast per proyek")
      .optional(),
    /** Optional per-character independent identity lock slugs chosen at creation. */
    lockedCharacterSlugs: z
      .array(z.string().trim().min(2).max(60))
      .max(12)
      .optional(),
    dialogueLanguage: z.enum(["id", "en"]).default("id"),
    aspectRatio: z.enum(["16:9", "9:16"]).default("16:9"),
    /** Decoupled AI video generation resolution (`768P` | `2K`). */
    generationResolution: z.enum(["768P", "2K"]).optional(),
    /** Final FFmpeg export resolution (`720p` | `1080p`). NEVER alters generation rate. */
    targetResolution: z.enum(["720p", "1080p"]).default("1080p"),
    targetDurationSeconds: z.number().int().min(12).max(900).default(24),
    endingType: z.enum(["complete", "open"]).default("complete"),
    /** Optional category-aware visual profile & intensity overrides (Phase 1). */
    visualProfile: z.enum(["informational_anime", "entertainment_anime"]).optional(),
    visualIntensity: visualIntensityInputSchema.optional(),
    entertainmentPalette: entertainmentPaletteInputSchema.nullable().optional(),
    visualEffectFlags: visualEffectFlagsPatchSchema.optional(),
    /** Optional Anime Motion Engine cadence mode (Phase 3). */
    motionMode: z
      .enum(["auto_smart", "animate_on_twos_12_in_24", "smooth_24fps"])
      .optional(),
    /** Explicit owner-selected AI video provider & model (validated server-side). */
    videoProvider: z.enum(["kiosapi", "kiosapi_id"]).optional(),
    videoModel: z.string().trim().min(1).max(120).optional(),
    /** Independent owner-selected AI voice provider & model (validated server-side). */
    voiceProvider: z.enum(["kiosapi_id", "kiosapi"]).optional(),
    voiceModel: z.string().trim().min(1).max(120).optional(),
    /** Optional structured informational research record (Addendum #4). */
    researchRecord: informationalResearchRecordSchema.nullable().optional(),
    informationalSources: z
      .array(informationalSourceInputSchema)
      .max(15)
      .optional()
      .default([]),
  })
  .strict()
  .superRefine((val, ctx) => {
    const targetsTikTok =
      val.platform === "tiktok" ||
      (val.workflowMode === "post_short" &&
        Boolean(val.shortFormPlatforms?.includes("tiktok")));
    if (targetsTikTok && val.targetEpisodes > 5) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targetEpisodes"],
        message: "TikTok Series dibatasi maksimal 5 episode sesuai aturan SHAA Productions.",
      });
    }
    if (val.episodeNumber > val.targetEpisodes && !val.existingSeriesId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["episodeNumber"],
        message: "Nomor episode tidak boleh melebihi target total episode serial.",
      });
    }
    const hasAnyPresenter = Array.isArray(val.presenterSlugs)
      ? val.presenterSlugs.length > 0
      : val.presenterSlug !== null;
    if (!hasAnyPresenter && (!val.mainCastSlugs || val.mainCastSlugs.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["mainCastSlugs"],
        message: "Saat tanpa presenter, wajib memilih minimal 1 karakter di Main Cast.",
      });
    }
    if (val.contentType === "informational" && val.informationalSelection) {
      const check = validateInformationalSelection(val.informationalSelection);
      if (!check.valid) {
        for (const issue of check.issues) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["informationalSelection", issue.field],
            message: issue.message,
          });
        }
      }
    } else if (
      val.contentType === "informational" &&
      val.informationalCategory &&
      !isInformationalCategory(val.informationalCategory)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["informationalCategory"],
        message: `Kategori informasi '${val.informationalCategory}' tidak termasuk 8 kategori resmi.`,
      });
    }
  });

export type CreateProjectInput = z.infer<typeof createProjectInputSchema>;

/**
 * Strictly validated Zod schema for Stage 2 DeepSeek V4.1 Flash structured JSON output.
 * Enforces 4–12s dual-provider scene duration compatibility and canonical storyboard shape.
 */
export const structuredStoryboardPanelSchema = z.object({
  panelOrder: z.number().int().min(1).max(12),
  shotType: z.string().trim().min(2).max(80),
  framingNotes: z.string().trim().min(2).max(300),
  actionDescription: z.string().trim().min(4).max(500),
});

export const structuredDialogueLineSchema = z.object({
  id: z.string().trim().min(1).max(60),
  speakerSlug: z.string().trim().min(1).max(60),
  speakerName: z.string().trim().min(1).max(80),
  text: z.string().trim().min(1).max(600),
  startSec: z.number().min(0).max(15),
  endSec: z.number().min(0.2).max(15),
  emotion: z.string().trim().max(60).optional().default("neutral"),
  pauseBeforeMs: z.number().int().min(0).max(5000).optional(),
  pauseAfterMs: z.number().int().min(0).max(5000).optional(),
  interruptionMode: z
    .enum(["none", "tight_turn", "overlap_interrupt"])
    .optional(),
  emotionNormalizationWarning: z.string().trim().max(400).optional(),
  faceSafeZone: z
    .enum(["bottom_safe", "lower_occupied"])
    .optional()
    .default("bottom_safe"),
});

export const structuredSceneSchema = z.object({
  sceneNumber: z.number().int().min(1).max(200),
  title: z.string().trim().min(2).max(140),
  durationSeconds: z.number().int().min(4).max(12),
  environmentName: z.string().trim().min(2).max(120),
  promptVisual: z.string().trim().min(10).max(2000),
  cameraDirection: z.string().trim().min(3).max(400),
  actingDirection: z.object({
    expression: z.string().trim().min(2).max(240),
    posture: z.string().trim().min(2).max(240),
    pacing: z.string().trim().min(2).max(160),
  }),
  dialogueLines: z.array(structuredDialogueLineSchema).max(10),
  audioDirection: z.object({
    mood: z.string().trim().min(2).max(80),
    bgmCue: z.string().trim().max(240).default(""),
    sfxCues: z.array(z.string().trim().max(120)).max(8).default([]),
    ambientCue: z.string().trim().max(240).default(""),
    nativeAudioEnabled: z.boolean().default(true),
  }),
  subtitleDirection: z.object({
    position: z.enum(["bottom_safe", "top_safe"]).default("bottom_safe"),
    speakerStyled: z.boolean().default(true),
    notes: z.string().trim().max(240).default(""),
  }),
  continuityNotes: z.string().trim().max(600).default(""),
  characterSlugs: z.array(z.string().trim().min(1).max(60)).min(1).max(10),
  characterAssignments: z
    .array(sceneCharacterAssignmentSchema)
    .max(12)
    .optional()
    .default([]),
  inputMode: z.enum(["images", "input_reference", "text"]).default("images"),
  storyboards: z.array(structuredStoryboardPanelSchema).min(1).max(6),
});

export const structuredCharacterSpecSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(2)
    .max(50)
    .regex(/^[a-z0-9_-]+$/i),
  name: z.string().trim().min(2).max(80),
  role: z.enum(["protagonist", "supporting", "antagonist", "narrator"]),
  description: z.string().trim().min(5).max(500),
  faceSpec: z.string().trim().min(3).max(300),
  hairSpec: z.string().trim().min(3).max(300),
  eyeSpec: z.string().trim().min(3).max(300),
  bodyProportions: z.string().trim().min(3).max(240),
  outfitSpec: z.string().trim().min(3).max(300),
  accessoriesSpec: z.string().trim().max(240).default("Minimal"),
  personalitySpec: z.string().trim().min(3).max(400),
  accentColor: z
    .string()
    .trim()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .default("#38BDF8"),
});

export const structuredEnvironmentSpecSchema = z.object({
  name: z.string().trim().min(2).max(120),
  architectureSpec: z.string().trim().min(3).max(400),
  layoutSpec: z.string().trim().min(3).max(400),
  propsSpec: z.string().trim().max(400).default(""),
  lightingSpec: z.string().trim().min(3).max(300),
  colorPalette: z.string().trim().min(3).max(240),
  cameraOrientationRules: z.string().trim().max(300).default("180-degree rule enforced"),
});

export const structuredResearchSourceSchema = z.object({
  title: z.string().trim().min(2).max(200),
  sourceUrl: z.string().trim().url().max(600),
  publisher: z.string().trim().max(120).default(""),
  summary: z.string().trim().min(4).max(1000),
  keyFacts: z.array(z.string().trim().min(2).max(400)).max(10).default([]),
  verified: z.boolean().default(false),
});

export const structuredStoryOutputSchema = z.object({
  title: z.string().trim().min(2).max(160),
  synopsis: z.string().trim().min(10).max(1200),
  hook: z.string().trim().min(5).max(600),
  storyOutline: z.string().trim().min(10).max(3000),
  conflict: z.string().trim().min(5).max(1000),
  plotTwist: z.string().trim().min(3).max(1000),
  climax: z.string().trim().min(5).max(1000),
  ending: z.string().trim().min(5).max(1000),
  researchSources: z.array(structuredResearchSourceSchema).max(15).default([]),
  newCharacters: z.array(structuredCharacterSpecSchema).max(8).default([]),
  environments: z.array(structuredEnvironmentSpecSchema).min(1).max(8),
  scenes: z.array(structuredSceneSchema).min(1).max(120),
});

export type StructuredStoryOutput = z.infer<typeof structuredStoryOutputSchema>;

export const generateStoryRequestSchema = z
  .object({
    projectId: z.string().uuid(),
    /**
     * - `draft_template`: $0.00 deterministic structured blueprint derived strictly from owner's idea (safe offline testing).
     * - `live_deepseek`: calls Sumopod DeepSeek V4.1 Flash (requires `confirmDeepSeekCall: true`!).
     */
    executionMode: z.enum(["draft_template", "live_deepseek"]).default("draft_template"),
    confirmDeepSeekCall: z.boolean().optional().default(false),
    /**
     * Enables Autonomous DeepSeek Internet Research before story writing when `executionMode === "live_deepseek"`.
     * Defaults automatically to `true` for Informational content and `false` for Entertainment content.
     */
    enableAutonomousResearch: z.boolean().optional(),
    revisionFeedback: z.string().trim().max(1500).optional().default(""),
    informationalSources: z
      .array(informationalSourceInputSchema)
      .max(15)
      .optional()
      .default([]),
  })
  .strict();

export const creativeApprovalRequestSchema = z
  .object({
    projectId: z.string().uuid(),
    decision: z.enum(["approved", "revision_requested", "rejected"]),
    feedbackNotes: z.string().trim().max(1500).optional().default(""),
  })
  .strict();

export const characterApprovalRequestSchema = z
  .object({
    projectId: z.string().uuid(),
    characterId: z.string().uuid().optional(),
    characterSlug: z
      .string()
      .trim()
      .min(2)
      .max(60)
      .regex(/^[a-z0-9_-]+$/i)
      .optional(),
    decision: z.enum(["approved", "revision_requested"]),
    feedbackNotes: z.string().trim().max(1000).optional().default(""),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.characterId && !val.characterSlug) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["characterId"],
        message: "characterId atau characterSlug wajib diisi.",
      });
    }
  });

export const updateProjectCastSchema = z
  .object({
    projectId: z.string().uuid(),
    presenterSlug: z.enum(["neoz", "vara", "yuji"]).nullable(),
    /** Optional multi-presenter array (0..3 official mascots: solo, pair, or trio). */
    presenterSlugs: z.array(z.enum(["neoz", "vara", "yuji"])).max(3).optional(),
    mainCastSlugs: z
      .array(
        z
          .string()
          .trim()
          .min(2)
          .max(60)
          .regex(/^[a-z0-9_-]+$/i)
      )
      .min(1, "Pilih minimal 1 karakter Main Cast")
      .max(12, "Maksimal 12 karakter Main Cast"),
    generationResolution: z.enum(["768P", "2K"]).optional(),
    targetResolution: z.enum(["720p", "1080p"]).optional(),
    /** Optional owner override of Informational Content Selection directly from Creative Review ($0.00). */
    informationalSelection: informationalContentSelectionSchema.nullable().optional(),
  })
  .strict();

export type UpdateProjectCastInput = z.infer<typeof updateProjectCastSchema>;

export const updateSceneCharacterAssignmentsSchema = z
  .object({
    projectId: z.string().uuid(),
    sceneId: z.string().uuid(),
    assignments: z
      .array(sceneCharacterAssignmentSchema)
      .min(1, "Setiap adegan minimal memiliki 1 karakter")
      .max(12),
  })
  .strict();

export type UpdateSceneCharacterAssignmentsInput = z.infer<
  typeof updateSceneCharacterAssignmentsSchema
>;

export interface SelectableCharacterCardData {
  slug: string;
  characterId: string | null;
  name: string;
  isOfficialMascot: boolean;
  role: string;
  personalitySummary: string;
  visualSummary: string;
  accentColor: string;
  referenceStoragePath: string | null;
  referenceSignedUrl: string | null;
  voiceApproved: boolean;
  voiceStatusLabel: string;
  voiceProfileId: string | null;
  providerVoiceId: string | null;
  identityLocked: boolean;
  lockedAt: string | null;
  designStatus: "draft" | "pending_approval" | "approved" | "revision_requested";
}

export interface ProjectCastMemberRecord extends SelectableCharacterCardData {
  selectedInMainCast: boolean;
  isPresenter: boolean;
  projectIdentityLocked: boolean;
  projectLockedAt: string | null;
}

export interface SeriesSummaryRecord {
  id: string;
  title: string;
  contentType: "entertainment" | "informational";
  platform: "youtube" | "tiktok" | "short";
  genres: string[];
  targetEpisodes: number;
  completedEpisodes: number;
  status: "draft" | "active" | "completed" | "archived";
  presenterSlug: MascotSlug | null;
  dialogueLanguage: "id" | "en";
  aspectRatio: "16:9" | "9:16";
  generationResolution?: VideoGenerationResolution;
  targetResolution: "720p" | "1080p";
  endingType: "complete" | "open";
}

export interface ProjectSummaryRecord {
  id: string;
  seriesId: string | null;
  seriesTitle: string | null;
  episodeId: string | null;
  episodeNumber: number | null;
  episodeTitle: string | null;
  title: string;
  ideaPrompt: string;
  contentType: "entertainment" | "informational";
  genres: string[];
  platform: "youtube" | "tiktok" | "short" | "youtube_teaser";
  /** Primary workflow mode (`post_youtube` or `post_short`). */
  workflowMode?: ProductionWorkflowMode;
  /** Short-form target platforms when `workflowMode === "post_short"`. */
  shortFormPlatforms?: ShortFormTargetPlatform[];
  /** Informational category & presentation style (when `contentType === "informational"`). */
  informationalCategory?: string | null;
  presentationStyle?: InformationalPresentationStyle | null;
  /** Full Informational Content Selection (primary + supporting categories/styles + AI Auto rationale). */
  informationalSelection?: InformationalContentSelection | null;
  /** Optional primary visual presenter mascot (`null` = tanpa presenter). */
  presenterSlug: MascotSlug | null;
  /** Full multi-presenter selection (0..3 official mascots: solo, 2-mascot combo, or all 3). */
  presenterSlugs?: MascotSlug[];
  /** Owner-selected Narrator Voice mascot, strictly separate from visual presenter. */
  narratorSlug?: MascotSlug | null;
  /** Preserved source metadata (publishedDate, accessedDate, reliabilityNotes) keyed by lowercase URL. */
  sourceMetadataByUrl?: Record<
    string,
    { publishedDate?: string; accessedDate?: string; reliabilityNotes?: string }
  >;
  /** Selected Main Cast character slugs (backward-compatible with legacy single presenter). */
  mainCastSlugs?: string[];
  /** Independently locked character slugs for this project (unselected stay unlocked). */
  lockedCharacterSlugs?: string[];
  dialogueLanguage: "id" | "en";
  aspectRatio: "16:9" | "9:16";
  /** Decoupled AI generation resolution (`768P` | `2K`). */
  generationResolution?: VideoGenerationResolution;
  targetResolution: "720p" | "1080p";
  targetDurationSeconds: number;
  endingType: "complete" | "open";
  /** Category-aware Anime Visual Profile & Compositing settings persisted in `packaging` JSONB. */
  visualProfile?: VisualProfileId;
  visualIntensity?: VisualIntensityId;
  entertainmentPalette?: EntertainmentPaletteId | null;
  visualEffectFlags?: Partial<CompositingEffectFlags>;
  motionMode?: AnimeMotionMode;
  /** Owner-selected AI video provider & model persisted on this project (if set). */
  videoProvider?: VideoProviderId | null;
  videoModel?: string | null;
  /** Independent owner-selected AI voice provider & model persisted on this project (if set). */
  voiceProvider?: TtsProviderId | null;
  voiceModel?: string | null;
  researchRecord?: InformationalResearchRecord | null;
  stage: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScriptRecord {
  id: string;
  projectId: string;
  version: number;
  title: string;
  hook: string;
  storyOutline: string;
  conflict: string;
  plotTwist: string;
  climax: string;
  ending: string;
  estimatedDurationSeconds: number;
  isCurrent: boolean;
  generationSource: "deepseek" | "draft_template" | "manual";
  createdAt: string;
}

export interface ResearchSourceRecord {
  id: string;
  projectId: string;
  title: string;
  sourceUrl: string;
  publisher: string;
  publishedDate?: string;
  accessedDate?: string;
  reliabilityNotes?: string;
  summary: string;
  keyFacts: string[];
  verified: boolean;
}

export interface EnvironmentRecord {
  id: string;
  name: string;
  architectureSpec: string;
  layoutSpec: string;
  propsSpec: string;
  lightingSpec: string;
  colorPalette: string;
  cameraOrientationRules: string;
}

export interface CharacterBibleRecord {
  id: string;
  seriesId: string | null;
  slug: string;
  name: string;
  isOfficialMascot: boolean;
  role: string;
  description: string;
  faceSpec: string;
  hairSpec: string;
  eyeSpec: string;
  bodyProportions: string;
  outfitSpec: string;
  accessoriesSpec: string;
  personalitySpec: string;
  accentColor: string;
  designStatus: "draft" | "pending_approval" | "approved" | "revision_requested";
  identityLocked: boolean;
  lockedAt: string | null;
}

export interface SceneWithStoryboardsRecord {
  id: string;
  sceneNumber: number;
  title: string;
  durationSeconds: number;
  environmentName: string | null;
  promptVisual: string;
  cameraDirection: string;
  actingDirection: Record<string, unknown>;
  dialogueLines: Array<{
    id: string;
    speakerSlug: string;
    speakerName: string;
    text: string;
    startSec: number;
    endSec: number;
    emotion?: string;
    pauseBeforeMs?: number;
    pauseAfterMs?: number;
    interruptionMode?: "none" | "tight_turn" | "overlap_interrupt";
    emotionNormalizationWarning?: string;
    faceSafeZone?: "bottom_safe" | "lower_occupied";
  }>;
  audioDirection: Record<string, unknown>;
  continuityNotes: string;
  characterSlugs?: string[];
  characterAssignments?: SceneCharacterAssignment[];
  inputMode: string;
  status: string;
  storyboards: Array<{
    id: string;
    panelOrder: number;
    shotType: string;
    framingNotes: string;
    actionDescription: string;
  }>;
}

export interface StageApprovalSummary {
  id: string;
  approvalType: "stage3_creative" | "stage4_character_design" | "stage5_production_start";
  characterId: string | null;
  status: "pending" | "approved" | "revision_requested" | "rejected";
  feedbackNotes: string;
  decidedAt: string | null;
}

export interface CreativeReviewSnapshot {
  projects: ProjectSummaryRecord[];
  selectedProject: ProjectSummaryRecord | null;
  currentScript: ScriptRecord | null;
  scriptVersionsCount: number;
  researchSources: ResearchSourceRecord[];
  environments: EnvironmentRecord[];
  characters: CharacterBibleRecord[];
  castMembers?: ProjectCastMemberRecord[];
  scenes: SceneWithStoryboardsRecord[];
  creativeApproval: StageApprovalSummary | null;
  characterApprovals: StageApprovalSummary[];
  allCharactersApproved: boolean;
  costEstimate: DualCurrencyProductionEstimate | null;
  activeVideoProvider?: VideoProviderId;
  activeVideoProviderStatus?: MediaProviderStatus;
  deepseekConfigured: boolean;
}
