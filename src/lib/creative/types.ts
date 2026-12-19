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

function trimAiStringAtWordBoundary(value: string, maxLen: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLen) return trimmed;
  const slice = trimmed.slice(0, maxLen);
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace >= Math.floor(maxLen * 0.65)) {
    return slice.slice(0, lastSpace).trim();
  }
  return slice.trim();
}

function aiBoundedString(minLen: number, maxLen: number) {
  return z.preprocess(
    (raw) => (typeof raw === "string" ? trimAiStringAtWordBoundary(raw, maxLen) : raw),
    z.string().min(minLen).max(maxLen)
  );
}

function aiOptionalBoundedString(maxLen: number) {
  return z.preprocess(
    (raw) =>
      raw === null || raw === undefined
        ? ""
        : typeof raw === "string"
          ? trimAiStringAtWordBoundary(raw, maxLen)
          : raw,
    z.string().max(maxLen)
  );
}

function normalizeToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[\s/.-]+/g, "_")
    .replace(/[^a-z0-9_]/g, "");
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Maps valid AI-emitted scene character role synonyms (e.g. `listener`, `reactor`,
 * `co-host`, `partner`, `speaker`, `host`) onto the canonical 5-value enum
 * (`lead` | `supporting` | `cameo` | `presenter` | `narrator`) without discarding
 * valid paid DeepSeek storyboards. Rejects non-string types cleanly.
 */
export function normalizeAiSceneCharacterRole(
  raw: unknown
): "lead" | "supporting" | "cameo" | "presenter" | "narrator" | unknown {
  if (raw === null || raw === undefined) return "supporting";
  if (typeof raw !== "string") return raw;
  const tok = normalizeToken(raw);
  if (!tok) return "supporting";

  if (
    tok === "lead" ||
    tok === "supporting" ||
    tok === "cameo" ||
    tok === "presenter" ||
    tok === "narrator"
  ) {
    return tok;
  }
  if (
    tok.includes("narrat") ||
    tok === "vo" ||
    tok.includes("voiceover") ||
    tok.includes("voice_over") ||
    tok.includes("storyteller")
  ) {
    return "narrator";
  }
  if (
    tok.includes("present") ||
    tok === "host" ||
    tok.includes("co_host") ||
    tok === "cohost" ||
    tok === "anchor" ||
    tok === "mc"
  ) {
    return "presenter";
  }
  if (
    tok === "cameo" ||
    tok.includes("background") ||
    tok.includes("extra") ||
    tok.includes("minor") ||
    tok.includes("guest") ||
    tok.includes("passerby") ||
    tok.includes("brief")
  ) {
    return "cameo";
  }
  if (
    tok === "protagonist" ||
    tok === "main" ||
    tok === "primary" ||
    tok === "hero" ||
    tok === "utama" ||
    tok === "featured" ||
    tok === "speaker" ||
    tok === "primary_speaker" ||
    tok === "active_speaker" ||
    tok === "lead_speaker"
  ) {
    return "lead";
  }
  // Listener / reactor / partner / companion / secondary / co-lead / other descriptive roles
  return "supporting";
}

export function normalizeAiNewCharacterRole(
  raw: unknown
): "protagonist" | "supporting" | "antagonist" | "narrator" | unknown {
  if (raw === null || raw === undefined) return "supporting";
  if (typeof raw !== "string") return raw;
  const tok = normalizeToken(raw);
  if (!tok) return "supporting";
  if (
    tok === "protagonist" ||
    tok === "supporting" ||
    tok === "antagonist" ||
    tok === "narrator"
  ) {
    return tok;
  }
  if (tok.includes("antagon") || tok.includes("villain") || tok.includes("rival") || tok.includes("enemy")) {
    return "antagonist";
  }
  if (tok.includes("narrat") || tok === "vo" || tok.includes("voiceover")) {
    return "narrator";
  }
  if (tok === "lead" || tok === "main" || tok === "hero" || tok === "utama") {
    return "protagonist";
  }
  return "supporting";
}

export function normalizeAiInterruptionMode(
  raw: unknown
): "none" | "tight_turn" | "overlap_interrupt" | undefined | unknown {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw !== "string") return raw;
  const tok = normalizeToken(raw);
  if (!tok) return "none";
  if (tok === "none" || tok === "tight_turn" || tok === "overlap_interrupt") {
    return tok;
  }
  if (tok.includes("overlap") || tok.includes("interrupt") || tok.includes("cut_in") || tok.includes("crosstalk")) {
    return "overlap_interrupt";
  }
  if (tok.includes("tight") || tok.includes("quick") || tok.includes("fast") || tok.includes("snappy") || tok.includes("rapid")) {
    return "tight_turn";
  }
  return "none";
}

export function normalizeAiFaceSafeZone(
  raw: unknown
): "bottom_safe" | "lower_occupied" | unknown {
  if (raw === null || raw === undefined) return "bottom_safe";
  if (typeof raw !== "string") return raw;
  const tok = normalizeToken(raw);
  if (!tok) return "bottom_safe";
  if (tok === "bottom_safe" || tok === "lower_occupied") return tok;
  if (tok.includes("occupied") || tok.includes("lower") || tok.includes("top") || tok.includes("upper")) {
    return "lower_occupied";
  }
  return "bottom_safe";
}

export function normalizeAiSubtitlePosition(
  raw: unknown
): "bottom_safe" | "top_safe" | unknown {
  if (raw === null || raw === undefined) return "bottom_safe";
  if (typeof raw !== "string") return raw;
  const tok = normalizeToken(raw);
  if (!tok) return "bottom_safe";
  if (tok === "bottom_safe" || tok === "top_safe") return tok;
  if (tok.includes("top") || tok.includes("upper")) return "top_safe";
  return "bottom_safe";
}

export function normalizeAiInputMode(
  raw: unknown
): "images" | "input_reference" | "text" | unknown {
  if (raw === null || raw === undefined) return "images";
  if (typeof raw !== "string") return raw;
  const tok = normalizeToken(raw);
  if (!tok) return "images";
  if (tok === "images" || tok === "input_reference" || tok === "text") return tok;
  if (
    tok.includes("input_reference") ||
    tok.includes("last_frame") ||
    tok.includes("i2v") ||
    tok.includes("continuation") ||
    tok === "reference"
  ) {
    return "input_reference";
  }
  if (tok === "text_only" || tok === "t2v" || tok.includes("text_to_video")) {
    return "text";
  }
  return "images";
}

function aiRoundedIntInRange(min: number, max: number) {
  return z.preprocess((raw) => {
    if (typeof raw === "number" && Number.isFinite(raw)) {
      const rounded = Math.round(raw);
      return rounded;
    }
    if (typeof raw === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(raw)) {
      return Math.round(Number(raw));
    }
    return raw;
  }, z.number().int().min(min).max(max));
}

function aiClampedOptionalInt(min: number, max: number) {
  return z.preprocess((raw) => {
    if (raw === null || raw === undefined || raw === "") return undefined;
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return Math.max(min, Math.min(max, Math.round(raw)));
    }
    if (typeof raw === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(raw)) {
      return Math.max(min, Math.min(max, Math.round(Number(raw))));
    }
    return raw;
  }, z.number().int().min(min).max(max).optional());
}

function aiClampedNumber(min: number, max: number) {
  return z.preprocess((raw) => {
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return Math.max(min, Math.min(max, raw));
    }
    if (typeof raw === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(raw)) {
      return Math.max(min, Math.min(max, Number(raw)));
    }
    return raw;
  }, z.number().min(min).max(max));
}

function aiNormalizedSlug(minLen: number, maxLen: number) {
  return z.preprocess(
    (raw) =>
      typeof raw === "string"
        ? raw
            .trim()
            .toLowerCase()
            .replace(/\s+/g, "_")
            .replace(/[^a-z0-9_-]/g, "")
            .slice(0, maxLen)
        : raw,
    z
      .string()
      .min(minLen)
      .max(maxLen)
      .regex(/^[a-z0-9_-]+$/i, "Slug karakter hanya boleh huruf, angka, _ atau -")
  );
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Strictly validated Zod schema for Stage 2 DeepSeek V4.1 Flash structured JSON output.
 * Enforces 4–12s dual-provider scene duration compatibility and canonical storyboard shape,
 * while applying word-safe bounds and canonical enum alias normalization so valid paid model
 * responses are never discarded for benign wording synonyms.
 */
export const structuredStoryboardPanelSchema = z.object({
  panelOrder: aiRoundedIntInRange(1, 12),
  shotType: aiBoundedString(2, 160),
  framingNotes: aiBoundedString(2, 800),
  actionDescription: aiBoundedString(4, 1200),
});

export const structuredDialogueLineSchema = z.object({
  id: z.preprocess(
    (raw) => (typeof raw === "number" && Number.isFinite(raw) ? String(raw) : raw),
    aiBoundedString(1, 64)
  ),
  speakerSlug: aiBoundedString(1, 64),
  speakerName: aiBoundedString(1, 100),
  text: aiBoundedString(1, 1000),
  startSec: aiClampedNumber(0, 15),
  endSec: aiClampedNumber(0.2, 15),
  emotion: z.preprocess(
    (raw) =>
      raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "")
        ? "neutral"
        : raw,
    aiOptionalBoundedString(100).default("neutral")
  ),
  pauseBeforeMs: aiClampedOptionalInt(0, 5000),
  pauseAfterMs: aiClampedOptionalInt(0, 5000),
  interruptionMode: z.preprocess(
    normalizeAiInterruptionMode,
    z.enum(["none", "tight_turn", "overlap_interrupt"]).optional()
  ),
  emotionNormalizationWarning: aiOptionalBoundedString(600).optional(),
  faceSafeZone: z.preprocess(
    normalizeAiFaceSafeZone,
    z.enum(["bottom_safe", "lower_occupied"]).optional().default("bottom_safe")
  ),
});

const aiSceneCharacterAssignmentSchema = z.object({
  characterSlug: aiNormalizedSlug(1, 60),
  characterId: z.preprocess(
    (raw) => (typeof raw === "string" && UUID_REGEX.test(raw.trim()) ? raw.trim() : null),
    z.string().uuid().nullable().optional()
  ),
  role: z.preprocess(
    normalizeAiSceneCharacterRole,
    z
      .enum(["lead", "supporting", "cameo", "presenter", "narrator"])
      .optional()
      .default("supporting")
  ),
  actingNotes: aiOptionalBoundedString(800).default(""),
  interactionNotes: aiOptionalBoundedString(800).default(""),
  voiceProfileId: z.preprocess(
    (raw) => (typeof raw === "string" && raw.trim().length > 0 ? raw.trim().slice(0, 120) : null),
    z.string().trim().max(120).nullable().optional()
  ),
  referencePath: z.preprocess(
    (raw) => (typeof raw === "string" && raw.trim().length > 0 ? raw.trim().slice(0, 400) : null),
    z.string().trim().max(400).nullable().optional()
  ),
});

export const structuredSceneSchema = z.object({
  sceneNumber: aiRoundedIntInRange(1, 200),
  title: aiBoundedString(2, 240),
  durationSeconds: aiRoundedIntInRange(4, 12),
  environmentName: aiBoundedString(2, 200),
  promptVisual: aiBoundedString(10, 4000),
  cameraDirection: aiBoundedString(3, 1000),
  actingDirection: z.object({
    expression: aiBoundedString(2, 600),
    posture: aiBoundedString(2, 600),
    pacing: aiBoundedString(2, 400),
  }),
  dialogueLines: z.preprocess(
    (raw) =>
      Array.isArray(raw)
        ? raw
            .filter(
              (item) =>
                !(
                  item &&
                  typeof item === "object" &&
                  typeof (item as Record<string, unknown>).text === "string" &&
                  String((item as Record<string, unknown>).text).trim().length === 0
                )
            )
            .slice(0, 15)
        : raw,
    z.array(structuredDialogueLineSchema).max(15)
  ),
  audioDirection: z.object({
    mood: aiBoundedString(2, 200),
    bgmCue: aiOptionalBoundedString(600).default(""),
    sfxCues: z
      .preprocess(
        (raw) => (Array.isArray(raw) ? raw.slice(0, 12) : raw),
        z.array(aiOptionalBoundedString(240)).max(12)
      )
      .default([]),
    ambientCue: aiOptionalBoundedString(600).default(""),
    nativeAudioEnabled: z.boolean().default(true),
  }),
  subtitleDirection: z.object({
    position: z.preprocess(
      normalizeAiSubtitlePosition,
      z.enum(["bottom_safe", "top_safe"]).default("bottom_safe")
    ),
    speakerStyled: z.boolean().default(true),
    notes: aiOptionalBoundedString(500).default(""),
  }),
  continuityNotes: aiOptionalBoundedString(1200).default(""),
  characterSlugs: z.array(aiBoundedString(1, 64)).min(1).max(12),
  characterAssignments: z
    .array(aiSceneCharacterAssignmentSchema)
    .max(12)
    .optional()
    .default([]),
  inputMode: z.preprocess(
    normalizeAiInputMode,
    z.enum(["images", "input_reference", "text"]).default("images")
  ),
  storyboards: z
    .preprocess(
      (raw) => (Array.isArray(raw) ? raw.slice(0, 10) : raw),
      z.array(structuredStoryboardPanelSchema).min(1).max(10)
    ),
});

export const structuredCharacterSpecSchema = z.object({
  slug: aiNormalizedSlug(2, 50),
  name: aiBoundedString(2, 100),
  role: z.preprocess(
    normalizeAiNewCharacterRole,
    z.enum(["protagonist", "supporting", "antagonist", "narrator"])
  ),
  description: aiBoundedString(5, 1200),
  faceSpec: aiBoundedString(3, 800),
  hairSpec: aiBoundedString(3, 800),
  eyeSpec: aiBoundedString(3, 800),
  bodyProportions: aiBoundedString(3, 600),
  outfitSpec: aiBoundedString(3, 800),
  accessoriesSpec: aiOptionalBoundedString(600).default("Minimal"),
  personalitySpec: aiBoundedString(3, 1000),
  accentColor: z.preprocess(
    (raw) =>
      typeof raw === "string" && /^#[0-9A-Fa-f]{6}$/.test(raw.trim())
        ? raw.trim()
        : "#38BDF8",
    z
      .string()
      .trim()
      .regex(/^#[0-9A-Fa-f]{6}$/)
      .default("#38BDF8")
  ),
});

export const structuredEnvironmentSpecSchema = z.object({
  name: aiBoundedString(2, 200),
  architectureSpec: aiBoundedString(3, 1000),
  layoutSpec: aiBoundedString(3, 1000),
  propsSpec: aiOptionalBoundedString(1000).default(""),
  lightingSpec: aiBoundedString(3, 800),
  colorPalette: aiBoundedString(3, 600),
  cameraOrientationRules: aiOptionalBoundedString(800).default("180-degree rule enforced"),
});

export const structuredResearchSourceSchema = z.object({
  title: aiBoundedString(2, 300),
  sourceUrl: z.string().trim().url().max(600),
  publisher: aiOptionalBoundedString(200).default(""),
  summary: aiBoundedString(4, 2000),
  keyFacts: z
    .preprocess(
      (raw) => (Array.isArray(raw) ? raw.slice(0, 15) : raw),
      z.array(aiBoundedString(2, 800)).max(15)
    )
    .default([]),
  verified: z.boolean().default(false),
});

export const structuredStoryOutputSchema = z.object({
  title: aiBoundedString(2, 240),
  synopsis: aiBoundedString(10, 2400),
  hook: aiBoundedString(5, 1200),
  storyOutline: aiBoundedString(10, 6000),
  conflict: aiBoundedString(5, 2000),
  plotTwist: aiBoundedString(3, 2000),
  climax: aiBoundedString(5, 2000),
  ending: aiBoundedString(5, 2000),
  researchSources: z
    .preprocess(
      (raw) =>
        Array.isArray(raw)
          ? raw
              .filter(
                (item) =>
                  item &&
                  typeof item === "object" &&
                  typeof (item as Record<string, unknown>).sourceUrl === "string" &&
                  /^https?:\/\/\S+/i.test(
                    String((item as Record<string, unknown>).sourceUrl).trim()
                  )
              )
              .slice(0, 25)
          : raw,
      z.array(structuredResearchSourceSchema).max(25)
    )
    .default([]),
  newCharacters: z
    .preprocess(
      (raw) => (Array.isArray(raw) ? raw.slice(0, 12) : raw),
      z.array(structuredCharacterSpecSchema).max(12)
    )
    .default([]),
  environments: z
    .preprocess(
      (raw) => (Array.isArray(raw) ? raw.slice(0, 16) : raw),
      z.array(structuredEnvironmentSpecSchema).min(1).max(16)
    ),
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
