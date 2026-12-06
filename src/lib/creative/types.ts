import { z } from "zod";
import type { MascotSlug } from "@/lib/mascots/official-mascots";
import type { DualCurrencyProductionEstimate } from "@/lib/production/types";
import type { VideoGenerationResolution } from "@/lib/providers/cost-calculator";
import type { MediaProviderStatus, VideoProviderId } from "@/lib/video/types";

export const AVAILABLE_GENRES = [
  "Action",
  "Fantasy",
  "Comedy",
  "Mystery",
  "Sci-Fi",
  "Slice of Life",
  "Drama",
  "Adventure",
  "Thriller",
  "History",
  "Science",
  "Technology",
  "Psychology",
  "Mythology",
] as const;

export const informationalSourceInputSchema = z
  .object({
    title: z.string().trim().min(2).max(200),
    sourceUrl: z.string().trim().url().max(600),
    publisher: z.string().trim().max(120).optional().default(""),
    summary: z.string().trim().max(1000).optional().default(""),
    keyFacts: z.array(z.string().trim().min(2).max(400)).max(12).optional().default([]),
    verified: z.boolean().optional().default(true),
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
    existingSeriesId: z.string().uuid().nullable().optional(),
    seriesTitle: z.string().trim().min(2).max(140).optional(),
    targetEpisodes: z.number().int().min(1).max(100).default(1),
    episodeNumber: z.number().int().min(1).max(100).default(1),
    episodeTitle: z.string().trim().min(2).max(140).optional(),
    /** Optional presenter mascot (`null` = tanpa presenter / pure ensemble cast). */
    presenterSlug: z.enum(["neoz", "vara", "yuji"]).nullable().default("neoz"),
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
    informationalSources: z
      .array(informationalSourceInputSchema)
      .max(15)
      .optional()
      .default([]),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.platform === "tiktok" && val.targetEpisodes > 5) {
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
    if (val.presenterSlug === null && (!val.mainCastSlugs || val.mainCastSlugs.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["mainCastSlugs"],
        message: "Saat tanpa presenter, wajib memilih minimal 1 karakter di Main Cast.",
      });
    }
  });

export type CreateProjectInput = z.infer<typeof createProjectInputSchema>;

/**
 * Resolves normalized `presenterSlug` (`null` allowed) and deduplicated `mainCastSlugs`
 * while preserving 100% backward compatibility with legacy single-character payloads.
 */
export function resolveEffectiveCastSelection(input: {
  presenterSlug?: MascotSlug | null;
  mainCastSlugs?: string[] | null;
}): {
  presenterSlug: MascotSlug | null;
  mainCastSlugs: string[];
} {
  const presenterSlug: MascotSlug | null =
    input.presenterSlug === "neoz" ||
    input.presenterSlug === "vara" ||
    input.presenterSlug === "yuji"
      ? input.presenterSlug
      : null;

  const cleanedCast = Array.isArray(input.mainCastSlugs)
    ? [
        ...new Set(
          input.mainCastSlugs
            .map((s) => String(s).trim().toLowerCase())
            .filter((s) => s.length >= 2)
        ),
      ]
    : [];

  if (cleanedCast.length > 0) {
    return { presenterSlug, mainCastSlugs: cleanedCast };
  }

  return {
    presenterSlug: presenterSlug ?? (input.presenterSlug === null ? null : "neoz"),
    mainCastSlugs: [presenterSlug ?? "neoz"],
  };
}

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
  /** Optional presenter mascot (`null` = tanpa presenter). */
  presenterSlug: MascotSlug | null;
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
