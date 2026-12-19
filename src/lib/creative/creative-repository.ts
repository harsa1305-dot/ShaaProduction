import { cache } from "react";
import { getDeepSeekConfig, sanitizeSecrets } from "@/lib/env";
import {
  getOfficialMascot,
  OFFICIAL_MASCOTS,
  type MascotSlug,
} from "@/lib/mascots/official-mascots";
import {
  isAnimeMotionMode,
  type AnimeMotionMode,
} from "@/lib/production/anime-motion";
import {
  estimatePhase4ProductionCosts,
  planEpisodeClips,
} from "@/lib/production/clip-planner";
import type { CreativeSceneInput } from "@/lib/production/types";
import {
  normalizeEntertainmentPaletteId,
  normalizeVisualIntensityId,
  resolveProjectVisualProfileConfig,
  type CompositingEffectFlags,
  type EntertainmentPaletteId,
  type VisualIntensityId,
  type VisualProfileId,
} from "@/lib/production/visual-profiles";
import {
  normalizeGenerationResolution,
  type VideoGenerationResolution,
} from "@/lib/providers/cost-calculator";
import { ProviderError } from "@/lib/providers/errors";
import { loadOwnerProviderSelection } from "@/lib/providers/owner-selection-repository";
import {
  buildClientSafeDefaultSelection,
  parsePersistedProviderSnapshot,
  toImmutableProjectProviderSnapshot,
} from "@/lib/providers/owner-selection-types";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import { getOfficialMascotsWithReferences } from "@/lib/supabase/studio-service";
import type { DeepSeekCompletionResult } from "@/lib/providers/sumopod-deepseek";
import type { AutonomousResearchOutput } from "@/lib/research/types";
import {
  getDefaultVideoModelDescriptor,
  type ConfiguredVideoProviderOption,
} from "@/lib/video/manual-selection";
import {
  assertValidConfiguredVideoSelection,
  listConfiguredVideoProviders,
} from "@/lib/video/provider-registry";
import type { MediaProviderStatus, VideoProviderId } from "@/lib/video/types";
import {
  getDefaultVoiceModelDescriptor,
  type ConfiguredVoiceProviderOption,
  type VoiceProviderId,
} from "@/lib/voice/manual-selection";
import {
  assertValidConfiguredVoiceSelection,
  listConfiguredVoiceProviders,
} from "@/lib/voice/provider-registry";
import { loadMascotVoiceBibleSummary } from "@/lib/voice/voice-repository";
import {
  normalizePresenterSlugs,
  resolveEffectiveCastSelection,
  resolveInformationalSelectionFromRecord,
  type CharacterBibleRecord,
  type CreateProjectInput,
  type CreativeReviewSnapshot,
  type EnvironmentRecord,
  type InformationalContentSelection,
  type InformationalPresentationStyle,
  type InformationalResearchRecord,
  type ProductionWorkflowMode,
  type ProjectCastMemberRecord,
  type ProjectSummaryRecord,
  type ResearchSourceRecord,
  type SceneCharacterAssignment,
  type SceneWithStoryboardsRecord,
  type ScriptRecord,
  type SelectableCharacterCardData,
  type SeriesSummaryRecord,
  type ShortFormTargetPlatform,
  type StageApprovalSummary,
  type StructuredStoryOutput,
  type UpdateProjectCastInput,
  type UpdateSceneCharacterAssignmentsInput,
} from "./types";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isMissingColumnError(
  err: { code?: unknown; message?: unknown } | null,
  columnPattern?: RegExp
): boolean {
  if (!err) return false;
  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  const isMissing = code === "42703" || code === "PGRST204";
  if (!isMissing) return false;
  return columnPattern ? columnPattern.test(msg) : true;
}

function isMissingTableError(
  err: { code?: unknown; message?: unknown } | null
): boolean {
  if (!err) return false;
  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    /does not exist|could not find the table/i.test(msg)
  );
}

function isNotNullPresenterError(
  err: { code?: unknown; message?: unknown } | null
): boolean {
  if (!err) return false;
  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  return code === "23502" && /presenter_slug/i.test(msg);
}

function isMissingGenerationSourceColumnError(
  err: { code?: unknown; message?: unknown } | null
): boolean {
  return isMissingColumnError(err, /generation_source/i);
}

function toNum(v: unknown, fb = 0): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : fb;
}

function asOptionalMascot(v: unknown): MascotSlug | null {
  if (v === "neoz" || v === "vara" || v === "yuji") return v;
  return null;
}

function asPackaging(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function mapSeriesRow(r: Record<string, unknown>): SeriesSummaryRecord {
  const exportRes = r.target_resolution === "720p" ? "720p" : "1080p";
  return {
    id: String(r.id ?? ""),
    title: String(r.title ?? ""),
    contentType: r.content_type === "informational" ? "informational" : "entertainment",
    platform:
      r.platform === "tiktok" || r.platform === "short" ? r.platform : "youtube",
    genres: Array.isArray(r.genres) ? r.genres.map(String) : [],
    targetEpisodes: Math.max(1, Math.round(toNum(r.target_episodes, 1))),
    completedEpisodes: Math.max(0, Math.round(toNum(r.completed_episodes, 0))),
    status:
      r.status === "active" || r.status === "completed" || r.status === "archived"
        ? r.status
        : "draft",
    presenterSlug: asOptionalMascot(r.presenter_slug),
    dialogueLanguage: r.dialogue_language === "en" ? "en" : "id",
    aspectRatio: r.aspect_ratio === "9:16" ? "9:16" : "16:9",
    generationResolution: normalizeGenerationResolution(
      r.generation_resolution,
      exportRes
    ),
    targetResolution: exportRes,
    endingType: r.ending_type === "open" ? "open" : "complete",
  };
}

function mapProjectRow(
  r: Record<string, unknown>,
  seriesTitleMap?: Map<string, string>,
  episodeByProjectMap?: Map<
    string,
    { id: string; episodeNumber: number; title: string }
  >
): ProjectSummaryRecord {
  const id = String(r.id ?? "");
  const seriesId = typeof r.series_id === "string" ? r.series_id : null;
  const ep = episodeByProjectMap?.get(id);
  const nowIso = new Date().toISOString();
  const pkg = asPackaging(r.packaging);
  const exportRes = r.target_resolution === "720p" ? "720p" : "1080p";
  const generationResolution: VideoGenerationResolution = normalizeGenerationResolution(
    r.generation_resolution ?? pkg.generationResolution,
    exportRes
  );
  const noPresenter =
    pkg.presenterMode === "none" ||
    (Array.isArray(pkg.presenterSlugs) && pkg.presenterSlugs.length === 0) ||
    (pkg.presenterSlug === null && !Array.isArray(pkg.presenterSlugs));
  const presenterSlugs: MascotSlug[] = noPresenter
    ? []
    : normalizePresenterSlugs({
        presenterSlug: asOptionalMascot(r.presenter_slug),
        presenterSlugs: Array.isArray(pkg.presenterSlugs)
          ? (pkg.presenterSlugs as string[])
          : undefined,
      });
  const rawPresenter: MascotSlug | null = presenterSlugs[0] ?? null;
  const rawMainCast =
    Array.isArray(r.main_cast_slugs) && r.main_cast_slugs.length > 0
      ? r.main_cast_slugs.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
      : Array.isArray(pkg.mainCastSlugs) && pkg.mainCastSlugs.length > 0
        ? pkg.mainCastSlugs.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
        : presenterSlugs.length > 0
          ? [...presenterSlugs]
          : ["neoz"];
  const mainCastSlugs = [...new Set(rawMainCast)];
  const lockedCharacterSlugs = Array.isArray(pkg.lockedCharacterSlugs)
    ? [
        ...new Set(
          pkg.lockedCharacterSlugs
            .map((v) => String(v).trim().toLowerCase())
            .filter(Boolean)
        ),
      ]
    : [];

  const platform: ProjectSummaryRecord["platform"] =
    r.platform === "tiktok" ||
    r.platform === "short" ||
    r.platform === "youtube_teaser"
      ? r.platform
      : "youtube";
  const workflowMode: ProductionWorkflowMode =
    pkg.workflowMode === "post_youtube" || pkg.workflowMode === "post_short"
      ? pkg.workflowMode
      : platform === "youtube"
        ? "post_youtube"
        : "post_short";
  const shortFormPlatforms: ShortFormTargetPlatform[] | undefined = Array.isArray(
    pkg.shortFormPlatforms
  )
    ? pkg.shortFormPlatforms.filter(
        (p): p is ShortFormTargetPlatform =>
          p === "tiktok" || p === "youtube_shorts"
      )
    : workflowMode === "post_short"
      ? platform === "tiktok"
        ? ["tiktok"]
        : ["youtube_shorts"]
      : undefined;
  const contentType: "entertainment" | "informational" =
    r.content_type === "informational" ? "informational" : "entertainment";
  const genresList = Array.isArray(r.genres) ? r.genres.map(String) : [];
  const informationalSelection: InformationalContentSelection | null =
    resolveInformationalSelectionFromRecord({
      contentType,
      packaging: pkg,
      informationalCategory:
        typeof pkg.informationalCategory === "string" ? pkg.informationalCategory : null,
      presentationStyle:
        typeof pkg.presentationStyle === "string" ? pkg.presentationStyle : null,
      genres: genresList,
    });
  const informationalCategory =
    informationalSelection?.primaryCategory ??
    (typeof pkg.informationalCategory === "string" && pkg.informationalCategory.trim()
      ? pkg.informationalCategory.trim()
      : null);
  const presentationStyle: InformationalPresentationStyle | null =
    informationalSelection?.primaryPresentationStyle ??
    (pkg.presentationStyle === "documentary" ||
    pkg.presentationStyle === "explainer" ||
    pkg.presentationStyle === "storytelling" ||
    pkg.presentationStyle === "investigative" ||
    pkg.presentationStyle === "timeline" ||
    pkg.presentationStyle === "case_study"
      ? pkg.presentationStyle
      : null);
  const narratorSlug: MascotSlug | null =
    pkg.narratorSlug === null
      ? null
      : asOptionalMascot(pkg.narratorSlug);
  const visualProfile: VisualProfileId | undefined =
    pkg.visualProfile === "informational_anime" ||
    pkg.visualProfile === "entertainment_anime"
      ? pkg.visualProfile
      : undefined;
  const visualIntensity: VisualIntensityId | undefined =
    typeof pkg.visualIntensity === "string"
      ? (normalizeVisualIntensityId(pkg.visualIntensity) ?? undefined)
      : undefined;
  const entertainmentPalette: EntertainmentPaletteId | null | undefined =
    pkg.entertainmentPalette === null
      ? null
      : typeof pkg.entertainmentPalette === "string"
        ? (normalizeEntertainmentPaletteId(pkg.entertainmentPalette) ?? undefined)
        : undefined;
  const visualEffectFlags =
    pkg.visualEffectFlags && typeof pkg.visualEffectFlags === "object" && !Array.isArray(pkg.visualEffectFlags)
      ? (pkg.visualEffectFlags as Partial<CompositingEffectFlags>)
      : undefined;
  const motionMode: AnimeMotionMode | undefined = isAnimeMotionMode(pkg.motionMode)
    ? pkg.motionMode
    : undefined;
  const providerConfigSnapshot = parsePersistedProviderSnapshot(pkg.providerConfigSnapshot);
  const rawResearch =
    pkg.researchRecord &&
    typeof pkg.researchRecord === "object" &&
    !Array.isArray(pkg.researchRecord)
      ? (pkg.researchRecord as Record<string, unknown>)
      : null;
  const researchRecord: InformationalResearchRecord | null = rawResearch
    ? {
        researchTopic:
          typeof rawResearch.researchTopic === "string" ? rawResearch.researchTopic : "",
        mainFindings: Array.isArray(rawResearch.mainFindings)
          ? rawResearch.mainFindings.map((item) => String(item ?? "")).filter(Boolean)
          : [],
        importantClaims: Array.isArray(rawResearch.importantClaims)
          ? rawResearch.importantClaims
              .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === "object"))
              .map((c) => {
                const rawStatus = String(c.verificationStatus ?? "verified");
                const verificationStatus: "verified" | "interpretation" | "uncertain" =
                  rawStatus === "interpretation" || rawStatus === "uncertain"
                    ? rawStatus
                    : "verified";
                return {
                  claim: String(c.claim ?? ""),
                  sourceTitle: String(c.sourceTitle ?? ""),
                  verificationStatus,
                };
              })
              .filter((c) => c.claim.length > 0)
          : [],
        uncertaintyNotes:
          typeof rawResearch.uncertaintyNotes === "string"
            ? rawResearch.uncertaintyNotes
            : "",
      }
    : null;
  const sourceMetadataByUrl =
    pkg.sourceMetadataByUrl &&
    typeof pkg.sourceMetadataByUrl === "object" &&
    !Array.isArray(pkg.sourceMetadataByUrl)
      ? (pkg.sourceMetadataByUrl as ProjectSummaryRecord["sourceMetadataByUrl"])
      : undefined;

  return {
    id,
    seriesId,
    seriesTitle: seriesId ? (seriesTitleMap?.get(seriesId) ?? null) : null,
    episodeId: ep?.id ?? null,
    episodeNumber: ep?.episodeNumber ?? null,
    episodeTitle: ep?.title ?? null,
    title: String(r.title ?? ""),
    ideaPrompt: String(r.idea_prompt ?? ""),
    contentType,
    genres: genresList,
    platform,
    workflowMode,
    shortFormPlatforms,
    informationalCategory,
    presentationStyle,
    informationalSelection,
    presenterSlug: rawPresenter,
    presenterSlugs,
    narratorSlug,
    mainCastSlugs,
    lockedCharacterSlugs,
    dialogueLanguage: r.dialogue_language === "en" ? "en" : "id",
    aspectRatio: r.aspect_ratio === "9:16" ? "9:16" : "16:9",
    generationResolution,
    targetResolution: exportRes,
    targetDurationSeconds: Math.max(4, Math.round(toNum(r.target_duration_seconds, 24))),
    endingType: r.ending_type === "open" ? "open" : "complete",
    visualProfile,
    visualIntensity,
    entertainmentPalette,
    visualEffectFlags,
    motionMode,
    videoProvider: providerConfigSnapshot?.videoProvider ?? null,
    videoModel: providerConfigSnapshot?.videoModel ?? null,
    voiceProvider: providerConfigSnapshot?.ttsProvider ?? null,
    voiceModel: providerConfigSnapshot?.ttsModel ?? null,
    researchRecord,
    ...(sourceMetadataByUrl ? { sourceMetadataByUrl } : {}),
    stage: String(r.stage ?? "create"),
    createdAt: typeof r.created_at === "string" ? r.created_at : nowIso,
    updatedAt: typeof r.updated_at === "string" ? r.updated_at : nowIso,
  };
}

/**
 * Decoupled persistence port for Stage 1–4 Creative Flow so integration tests
 * can exercise full persistence flows with zero live DB writes.
 */
export interface CreativeStore {
  createProjectWithSeriesAndEpisode(
    ownerId: string,
    input: CreateProjectInput
  ): Promise<{ project: ProjectSummaryRecord; seriesId: string; episodeId: string }>;
  getProjectById(ownerId: string, projectId: string): Promise<ProjectSummaryRecord | null>;
  persistGeneratedStoryBundle(params: {
    ownerId: string;
    project: ProjectSummaryRecord;
    story: StructuredStoryOutput;
    generationSource: "deepseek" | "draft_template";
    deepseekMeta: DeepSeekCompletionResult | null;
    isMockTest?: boolean;
  }): Promise<{
    scriptId: string;
    scriptVersion: number;
    scenesSaved: number;
    storyboardsSaved: number;
    researchSourcesSaved: number;
    environmentsSaved: number;
    newCharactersSaved: number;
  }>;
  recordCreativeApproval(params: {
    ownerId: string;
    projectId: string;
    decision: "approved" | "revision_requested" | "rejected";
    feedbackNotes: string;
  }): Promise<StageApprovalSummary>;
  recordCharacterDesignApproval(params: {
    ownerId: string;
    projectId: string;
    characterId?: string;
    characterSlug?: string;
    decision: "approved" | "revision_requested";
    feedbackNotes: string;
  }): Promise<{ approval: StageApprovalSummary; characterLocked: boolean; lockedCharacterSlugs?: string[] }>;
}

/**
 * Server-only Supabase Creative Flow store using `service_role` strictly after
 * route-level `requireVerifiedOwnerApi()` validation.
 */
export class SupabaseCreativeStore implements CreativeStore {
  private requireAdmin() {
    const admin = createSupabaseAdminClient();
    if (!admin) {
      throw new ProviderError({
        provider: "supabase",
        code: "CONFIG_ERROR",
        retryable: false,
        message: "Supabase server admin client is not configured.",
      });
    }
    return admin;
  }

  async createProjectWithSeriesAndEpisode(
    ownerId: string,
    input: CreateProjectInput
  ): Promise<{ project: ProjectSummaryRecord; seriesId: string; episodeId: string }> {
    const admin = this.requireAdmin();

    const { presenterSlug, presenterSlugs, mainCastSlugs } = resolveEffectiveCastSelection({
      presenterSlug: input.presenterSlug,
      presenterSlugs: input.presenterSlugs,
      mainCastSlugs: input.mainCastSlugs,
    });
    const generationResolution: VideoGenerationResolution = normalizeGenerationResolution(
      input.generationResolution,
      input.targetResolution
    );
    const initialLockedSlugs = Array.isArray(input.lockedCharacterSlugs)
      ? [
          ...new Set(
            input.lockedCharacterSlugs
              .map((s) => s.trim().toLowerCase())
              .filter(
                (s) =>
                  mainCastSlugs.includes(s) ||
                  presenterSlugs.includes(s as MascotSlug)
              )
          ),
        ]
      : [];
    // Bridge presenter column for pre-000008 databases where `presenter_slug` is still NOT NULL
    const legacyFallbackPresenter: MascotSlug =
      presenterSlug ??
      (mainCastSlugs.find((s) => s === "neoz" || s === "vara" || s === "yuji") as
        | MascotSlug
        | undefined) ??
      "neoz";

    // 1. Resolve or create series (honors `idx_series_one_active_per_user`)
    let seriesId = input.existingSeriesId ?? null;
    let seriesTitle = input.seriesTitle?.trim() || input.title.trim();

    if (seriesId) {
      const { data: existingSeries, error: sErr } = await admin
        .from("series")
        .select("id, title, platform, target_episodes")
        .eq("user_id", ownerId)
        .eq("id", seriesId)
        .maybeSingle();
      if (sErr || !existingSeries) {
        throw new ProviderError({
          provider: "supabase",
          code: "VALIDATION_ERROR",
          retryable: false,
          message: "Existing series not found for verified studio owner.",
        });
      }
      seriesTitle = String(existingSeries.title);
    } else {
      const { data: activeRows } = await admin
        .from("series")
        .select("id")
        .eq("user_id", ownerId)
        .eq("status", "active")
        .limit(1);

      const hasActiveSeries = Array.isArray(activeRows) && activeRows.length > 0;
      const seriesPlatform =
        input.platform === "tiktok"
          ? "tiktok"
          : input.platform === "short"
            ? "short"
            : "youtube";

      const baseSeriesInsert = {
        user_id: ownerId,
        title: seriesTitle,
        content_type: input.contentType,
        platform: seriesPlatform,
        genres: input.genres,
        target_episodes:
          seriesPlatform === "tiktok"
            ? Math.min(5, input.targetEpisodes)
            : input.targetEpisodes,
        ending_type: input.endingType,
        presenter_slug: presenterSlug,
        dialogue_language: input.dialogueLanguage,
        aspect_ratio: input.aspectRatio,
        target_resolution: input.targetResolution,
        status: hasActiveSeries ? "draft" : "active",
      };

      let { data: insertedSeries, error: insSeriesErr } = await admin
        .from("series")
        .insert({ ...baseSeriesInsert, generation_resolution: generationResolution })
        .select("id, title")
        .single();

      if (
        insSeriesErr &&
        (isMissingColumnError(insSeriesErr, /generation_resolution/i) ||
          isNotNullPresenterError(insSeriesErr))
      ) {
        const retry = await admin
          .from("series")
          .insert({
            ...baseSeriesInsert,
            presenter_slug: presenterSlug ?? legacyFallbackPresenter,
          })
          .select("id, title")
          .single();
        insertedSeries = retry.data;
        insSeriesErr = retry.error;
      }

      if (insSeriesErr || !insertedSeries) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: false,
          message: `Failed to create series: ${sanitizeSecrets(insSeriesErr?.message ?? "No row")}`,
        });
      }
      seriesId = String(insertedSeries.id);
      seriesTitle = String(insertedSeries.title);
    }

    // 2. Create project row (with JSONB bridge for pre-000008 databases + zero-migration visual/workflow metadata)
    const resolvedWorkflowMode: ProductionWorkflowMode =
      input.workflowMode ?? (input.platform === "youtube" ? "post_youtube" : "post_short");
    const resolvedShortPlatforms: ShortFormTargetPlatform[] | undefined =
      resolvedWorkflowMode === "post_short"
        ? input.shortFormPlatforms && input.shortFormPlatforms.length > 0
          ? [...new Set(input.shortFormPlatforms)]
          : input.platform === "tiktok"
            ? ["tiktok"]
            : ["youtube_shorts"]
        : undefined;
    const resolvedInformationalSelection: InformationalContentSelection | null =
      input.contentType === "informational"
        ? input.informationalSelection ??
          resolveInformationalSelectionFromRecord({
            contentType: "informational",
            informationalCategory: input.informationalCategory ?? null,
            presentationStyle: input.presentationStyle ?? null,
            genres: input.genres,
          })
        : null;
    const effectiveGenres =
      resolvedInformationalSelection
        ? [
            resolvedInformationalSelection.primaryCategory,
            ...resolvedInformationalSelection.supportingCategories,
          ]
        : input.genres;
    const effectiveInformationalCategory =
      resolvedInformationalSelection?.primaryCategory ?? input.informationalCategory ?? null;
    const effectivePresentationStyle =
      resolvedInformationalSelection?.primaryPresentationStyle ?? input.presentationStyle ?? null;
    const resolvedVisual = resolveProjectVisualProfileConfig({
      contentType: input.contentType,
      genres: effectiveGenres,
      informationalCategory: effectiveInformationalCategory,
      presentationStyle: effectivePresentationStyle,
      informationalSelection: resolvedInformationalSelection,
      ideaPrompt: input.ideaPrompt,
      overrideProfile: input.visualProfile ?? null,
      overrideIntensity: input.visualIntensity ?? null,
      overridePalette: input.entertainmentPalette ?? null,
      overrideFlags: input.visualEffectFlags ?? null,
      aspectRatio: input.aspectRatio,
    });
    const sourceMetadataByUrl: Record<
      string,
      { publishedDate?: string; accessedDate?: string; reliabilityNotes?: string }
    > = {};
    for (const src of input.informationalSources ?? []) {
      if (src.publishedDate || src.accessedDate || src.reliabilityNotes) {
        sourceMetadataByUrl[src.sourceUrl.toLowerCase()] = {
          ...(src.publishedDate ? { publishedDate: src.publishedDate } : {}),
          ...(src.accessedDate ? { accessedDate: src.accessedDate } : {}),
          ...(src.reliabilityNotes ? { reliabilityNotes: src.reliabilityNotes } : {}),
        };
      }
    }

    // Validate & snapshot owner-selected video AND/OR voice provider independently when explicitly provided
    let persistedProviderSnapshot = null as ReturnType<
      typeof toImmutableProjectProviderSnapshot
    > | null;
    if (
      input.videoProvider ||
      input.videoModel ||
      input.voiceProvider ||
      input.voiceModel
    ) {
      const baseSelection = await loadOwnerProviderSelection(ownerId).catch(() =>
        buildClientSafeDefaultSelection(ownerId, "kiosapi", "kiosapi_id")
      );

      let nextVideoProvider: VideoProviderId = baseSelection.videoProvider;
      let nextVideoModel: string = baseSelection.videoModel;
      if (input.videoProvider || input.videoModel) {
        const targetProvider: VideoProviderId = input.videoProvider ?? baseSelection.videoProvider;
        const targetModel =
          input.videoModel?.trim() || getDefaultVideoModelDescriptor(targetProvider).modelId;
        const validatedVideo = assertValidConfiguredVideoSelection({
          provider: targetProvider,
          modelId: targetModel,
          generationResolution,
          aspectRatio: input.aspectRatio,
        });
        nextVideoProvider = validatedVideo.provider;
        nextVideoModel = validatedVideo.modelId;
      }

      let nextVoiceProvider: VoiceProviderId = baseSelection.ttsProvider;
      let nextVoiceModel: string = baseSelection.ttsModel;
      if (input.voiceProvider || input.voiceModel) {
        const targetVoiceProv: VoiceProviderId = input.voiceProvider ?? "kiosapi_id";
        const targetVoiceModel =
          input.voiceModel?.trim() || getDefaultVoiceModelDescriptor(targetVoiceProv).modelId;
        const validatedVoice = assertValidConfiguredVoiceSelection({
          provider: targetVoiceProv,
          modelId: targetVoiceModel,
          language: input.dialogueLanguage,
          requireExecutable: true,
          requireConfiguredCredentials: true,
        });
        nextVoiceProvider = validatedVoice.provider;
        nextVoiceModel = validatedVoice.modelId;
      }

      persistedProviderSnapshot = toImmutableProjectProviderSnapshot({
        ...baseSelection,
        videoProvider: nextVideoProvider,
        videoModel: nextVideoModel,
        ttsProvider: nextVoiceProvider,
        ttsModel: nextVoiceModel,
      });
    }

    const initialPackaging = {
      generationResolution,
      presenterMode: presenterSlugs.length === 0 ? "none" : "mascot",
      presenterSlug,
      presenterSlugs,
      narratorSlug: input.narratorSlug ?? null,
      mainCastSlugs,
      lockedCharacterSlugs: initialLockedSlugs,
      workflowMode: resolvedWorkflowMode,
      ...(resolvedShortPlatforms ? { shortFormPlatforms: resolvedShortPlatforms } : {}),
      ...(effectiveInformationalCategory
        ? { informationalCategory: effectiveInformationalCategory }
        : {}),
      ...(effectivePresentationStyle ? { presentationStyle: effectivePresentationStyle } : {}),
      ...(resolvedInformationalSelection
        ? { informationalSelection: resolvedInformationalSelection }
        : {}),
      visualProfile: resolvedVisual.profile,
      visualIntensity: resolvedVisual.intensity,
      entertainmentPalette: resolvedVisual.entertainmentPalette,
      visualEffectFlags: resolvedVisual.flags,
      motionMode: input.motionMode ?? "smooth_24fps",
      ...(persistedProviderSnapshot
        ? { providerConfigSnapshot: persistedProviderSnapshot }
        : {}),
      ...(input.researchRecord ? { researchRecord: input.researchRecord } : {}),
      ...(Object.keys(sourceMetadataByUrl).length > 0
        ? { sourceMetadataByUrl }
        : {}),
    };

    const baseProjectInsert = {
      user_id: ownerId,
      series_id: seriesId,
      title: input.title.trim(),
      idea_prompt: input.ideaPrompt.trim(),
      content_type: input.contentType,
      genres: effectiveGenres,
      platform: input.platform,
      presenter_slug: presenterSlug,
      dialogue_language: input.dialogueLanguage,
      aspect_ratio: input.aspectRatio,
      target_resolution: input.targetResolution,
      target_duration_seconds: input.targetDurationSeconds,
      ending_type: input.endingType,
      stage: "create",
      packaging: initialPackaging,
    };

    let { data: projRow, error: projErr } = await admin
      .from("projects")
      .insert({
        ...baseProjectInsert,
        generation_resolution: generationResolution,
        main_cast_slugs: mainCastSlugs,
      })
      .select("*")
      .single();

    if (
      projErr &&
      (isMissingColumnError(projErr, /generation_resolution|main_cast_slugs/i) ||
        isNotNullPresenterError(projErr))
    ) {
      const retry = await admin
        .from("projects")
        .insert({
          ...baseProjectInsert,
          presenter_slug: presenterSlug ?? legacyFallbackPresenter,
        })
        .select("*")
        .single();
      projRow = retry.data;
      projErr = retry.error;
    }

    if (projErr || !projRow) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to create project: ${sanitizeSecrets(projErr?.message ?? "No row")}`,
      });
    }

    const projectId = String(projRow.id);

    // 2b. Sync normalized `project_cast_members` when migration 000008 is applied (best-effort pre-migration)
    const nowIso = new Date().toISOString();
    const castTable = admin.from("project_cast_members");
    if (castTable && typeof castTable.upsert === "function") {
      const { error: castSyncErr } = await castTable.upsert(
        mainCastSlugs.map((slug, idx) => ({
          user_id: ownerId,
          project_id: projectId,
          character_slug: slug,
          role: idx === 0 ? "lead" : "supporting",
          is_presenter: presenterSlug === slug,
          identity_locked: initialLockedSlugs.includes(slug),
          locked_at: initialLockedSlugs.includes(slug) ? nowIso : null,
        })),
        { onConflict: "project_id,character_slug" }
      );
      if (castSyncErr && !isMissingTableError(castSyncErr)) {
        console.warn(
          `[SHAA Cast] Non-fatal project_cast_members sync warning: ${sanitizeSecrets(castSyncErr.message)}`
        );
      }
    }

    // 3. Create episode row linked to series & project
    const epTitle = input.episodeTitle?.trim() || `Episode ${input.episodeNumber}: ${input.title.trim()}`;
    const { data: epRow, error: epErr } = await admin
      .from("episodes")
      .insert({
        user_id: ownerId,
        series_id: seriesId,
        project_id: projectId,
        episode_number: input.episodeNumber,
        title: epTitle,
        synopsis: input.ideaPrompt.trim().slice(0, 600),
        target_duration_seconds: input.targetDurationSeconds,
        status: "planned",
      })
      .select("id, episode_number, title")
      .single();

    if (epErr || !epRow) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to create episode #${input.episodeNumber}: ${sanitizeSecrets(epErr?.message ?? "Duplicate episode number or DB error")}`,
      });
    }

    // 4. Persist any owner-supplied verified informational sources (isolated per project_id)
    if (input.informationalSources && input.informationalSources.length > 0) {
      const { error: researchErr } = await admin.from("research_sources").insert(
        input.informationalSources.map((src) => ({
          user_id: ownerId,
          project_id: projectId,
          title: src.title,
          source_url: src.sourceUrl,
          publisher: src.publisher ?? "",
          summary: src.summary ?? "",
          key_facts: src.keyFacts ?? [],
          verified: src.verified ?? true,
        }))
      );
      if (researchErr) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: false,
          message: `Failed to persist isolated research sources: ${sanitizeSecrets(researchErr.message)}`,
        });
      }
    }

    const seriesMap = new Map([[seriesId, seriesTitle]]);
    const epMap = new Map([
      [
        projectId,
        {
          id: String(epRow.id),
          episodeNumber: Number(epRow.episode_number),
          title: String(epRow.title),
        },
      ],
    ]);

    return {
      project: mapProjectRow(projRow as Record<string, unknown>, seriesMap, epMap),
      seriesId,
      episodeId: String(epRow.id),
    };
  }

  async getProjectById(
    ownerId: string,
    projectId: string
  ): Promise<ProjectSummaryRecord | null> {
    const admin = this.requireAdmin();
    const { data: row, error } = await admin
      .from("projects")
      .select("*")
      .eq("user_id", ownerId)
      .eq("id", projectId)
      .maybeSingle();

    if (error || !row) return null;
    const seriesId = typeof row.series_id === "string" ? row.series_id : null;
    const [seriesRes, epRes] = await Promise.all([
      seriesId
        ? admin.from("series").select("id, title").eq("id", seriesId).maybeSingle()
        : Promise.resolve({ data: null }),
      admin
        .from("episodes")
        .select("id, episode_number, title")
        .eq("user_id", ownerId)
        .eq("project_id", projectId)
        .order("episode_number", { ascending: true })
        .limit(1)
        .maybeSingle(),
    ]);

    const sMap = new Map<string, string>();
    if (seriesRes.data) sMap.set(String(seriesRes.data.id), String(seriesRes.data.title));
    const eMap = new Map<string, { id: string; episodeNumber: number; title: string }>();
    if (epRes.data) {
      eMap.set(projectId, {
        id: String(epRes.data.id),
        episodeNumber: Number(epRes.data.episode_number),
        title: String(epRes.data.title),
      });
    }

    return mapProjectRow(row as Record<string, unknown>, sMap, eMap);
  }

  async persistGeneratedStoryBundle(params: {
    ownerId: string;
    project: ProjectSummaryRecord;
    story: StructuredStoryOutput;
    generationSource: "deepseek" | "draft_template";
    deepseekMeta: DeepSeekCompletionResult | null;
    isMockTest?: boolean;
  }) {
    const admin = this.requireAdmin();
    const { ownerId, project, story, generationSource, deepseekMeta } = params;

    // 1. Version & save script
    const { data: latestScripts } = await admin
      .from("scripts")
      .select("version")
      .eq("user_id", ownerId)
      .eq("project_id", project.id)
      .order("version", { ascending: false })
      .limit(1);
    const nextVersion =
      latestScripts && latestScripts[0] ? Number(latestScripts[0].version) + 1 : 1;

    const { error: resetErr } = await admin
      .from("scripts")
      .update({ is_current: false })
      .eq("user_id", ownerId)
      .eq("project_id", project.id);

    if (resetErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to mark prior script versions non-current: ${sanitizeSecrets(resetErr.message)}`,
      });
    }

    const totalSec = story.scenes.reduce((acc, s) => acc + s.durationSeconds, 0);
    const dialogueSummary = story.scenes.flatMap((s) =>
      s.dialogueLines.map((l) => ({
        sceneNumber: s.sceneNumber,
        ...l,
        generationSource,
      }))
    );

    const baseScriptPayload = {
      user_id: ownerId,
      project_id: project.id,
      episode_id: project.episodeId,
      version: nextVersion,
      title: story.title,
      hook: story.hook,
      story_outline: story.storyOutline,
      conflict: story.conflict,
      plot_twist: story.plotTwist,
      climax: story.climax,
      ending: story.ending,
      dialogue_json: dialogueSummary,
      estimated_duration_seconds: totalSec,
      is_current: true,
    };

    // Persist explicit `generation_source` column when Phase 4 migration 000006 is applied;
    // retry without the column ONLY on missing-column error (42703 / PGRST204) pre-migration.
    let { data: scriptRow, error: scriptErr } = await admin
      .from("scripts")
      .insert({ ...baseScriptPayload, generation_source: generationSource })
      .select("id")
      .single();

    if (scriptErr && isMissingGenerationSourceColumnError(scriptErr)) {
      const retry = await admin
        .from("scripts")
        .insert(baseScriptPayload)
        .select("id")
        .single();
      scriptRow = retry.data;
      scriptErr = retry.error;
    }

    if (scriptErr || !scriptRow) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to save script: ${sanitizeSecrets(scriptErr?.message ?? "No row")}`,
      });
    }

    // 2. Replace & persist environments for this project
    const envIdByName = new Map<string, string>();
    await admin
      .from("environments")
      .delete()
      .eq("user_id", ownerId)
      .eq("project_id", project.id);

    for (const env of story.environments) {
      const { data: envRow } = await admin
        .from("environments")
        .insert({
          user_id: ownerId,
          series_id: project.seriesId,
          project_id: project.id,
          name: env.name,
          architecture_spec: env.architectureSpec,
          layout_spec: env.layoutSpec,
          props_spec: env.propsSpec,
          lighting_spec: env.lightingSpec,
          color_palette: env.colorPalette,
          camera_orientation_rules: env.cameraOrientationRules,
        })
        .select("id, name")
        .single();
      if (envRow) {
        envIdByName.set(String(envRow.name).toLowerCase(), String(envRow.id));
      }
    }

    // 3. Persist isolated research sources (Informational content)
    let researchSourcesSaved = 0;
    if (story.researchSources.length > 0) {
      const { data: existingSrc } = await admin
        .from("research_sources")
        .select("source_url")
        .eq("user_id", ownerId)
        .eq("project_id", project.id);
      const existingUrls = new Set(
        (existingSrc ?? []).map((r) => String(r.source_url).toLowerCase())
      );
      const toInsert = story.researchSources.filter(
        (s) => !existingUrls.has(s.sourceUrl.toLowerCase())
      );
      if (toInsert.length > 0) {
        const { error: rErr } = await admin.from("research_sources").insert(
          toInsert.map((src) => ({
            user_id: ownerId,
            project_id: project.id,
            title: src.title,
            source_url: src.sourceUrl,
            publisher: src.publisher,
            summary: src.summary,
            key_facts: src.keyFacts,
            verified: src.verified,
          }))
        );
        if (rErr) {
          throw new ProviderError({
            provider: "supabase",
            code: "UNKNOWN_ERROR",
            retryable: false,
            message: `Failed to save research sources: ${sanitizeSecrets(rErr.message)}`,
          });
        }
        researchSourcesSaved = toInsert.length;
      }
    }

    // 4. Persist NEW series-scoped characters (NEVER touches official neoz/vara/yuji!)
    let newCharactersSaved = 0;
    if (project.seriesId && story.newCharacters.length > 0) {
      const { data: existingChars } = await admin
        .from("characters")
        .select("slug")
        .eq("user_id", ownerId)
        .eq("series_id", project.seriesId);
      const existingSlugs = new Set(
        (existingChars ?? []).map((c) => String(c.slug).toLowerCase())
      );

      for (const ch of story.newCharacters) {
        const slug = ch.slug.toLowerCase();
        if (slug === "neoz" || slug === "vara" || slug === "yuji") continue;
        if (existingSlugs.has(slug)) continue;
        const { error: chErr } = await admin.from("characters").insert({
          user_id: ownerId,
          series_id: project.seriesId,
          slug,
          name: ch.name,
          is_official_mascot: false,
          role: ch.role,
          description: ch.description,
          face_spec: ch.faceSpec,
          hair_spec: ch.hairSpec,
          eye_spec: ch.eyeSpec,
          body_proportions: ch.bodyProportions,
          outfit_spec: ch.outfitSpec,
          accessories_spec: ch.accessoriesSpec,
          personality_spec: ch.personalitySpec,
          accent_color: ch.accentColor,
          design_status: "pending_approval",
          identity_locked: false,
        });
        if (chErr) {
          throw new ProviderError({
            provider: "supabase",
            code: "UNKNOWN_ERROR",
            retryable: false,
            message: `Failed to save series character '${slug}': ${sanitizeSecrets(chErr.message)}`,
          });
        }
        newCharactersSaved += 1;
      }
    }

    // 5. Persist scenes & storyboards (clean regeneration on project)
    await admin
      .from("scenes")
      .delete()
      .eq("user_id", ownerId)
      .eq("project_id", project.id);

    let scenesSaved = 0;
    let storyboardsSaved = 0;

    for (const scene of story.scenes) {
      const envId = envIdByName.get(scene.environmentName.toLowerCase()) ?? null;
      const { data: sceneRow, error: sceneErr } = await admin
        .from("scenes")
        .insert({
          user_id: ownerId,
          project_id: project.id,
          episode_id: project.episodeId,
          environment_id: envId,
          scene_number: scene.sceneNumber,
          title: scene.title,
          duration_seconds: scene.durationSeconds,
          prompt_visual: scene.promptVisual,
          camera_direction: scene.cameraDirection,
          acting_direction: {
            ...scene.actingDirection,
            subtitleDirection: scene.subtitleDirection,
            characterSlugs: scene.characterSlugs,
            characterAssignments: scene.characterAssignments ?? [],
            environmentName: scene.environmentName,
          },
          dialogue_lines: scene.dialogueLines,
          audio_direction: scene.audioDirection,
          continuity_notes: scene.continuityNotes,
          input_mode: scene.inputMode,
          status: "planned",
        })
        .select("id")
        .single();

      if (sceneErr || !sceneRow) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: false,
          message: `Failed to save scene #${scene.sceneNumber}: ${sanitizeSecrets(sceneErr?.message ?? "No row")}`,
        });
      }
      scenesSaved += 1;

      if (scene.storyboards.length > 0) {
        const { error: sbErr } = await admin.from("storyboards").insert(
          scene.storyboards.map((panel) => ({
            user_id: ownerId,
            project_id: project.id,
            scene_id: String(sceneRow.id),
            panel_order: panel.panelOrder,
            shot_type: panel.shotType,
            framing_notes: panel.framingNotes,
            action_description: panel.actionDescription,
          }))
        );
        if (!sbErr) storyboardsSaved += scene.storyboards.length;
      }

      // Sync normalized `scene_character_assignments` when migration 000008 is present
      const sceneAssignments =
        scene.characterAssignments && scene.characterAssignments.length > 0
          ? scene.characterAssignments
          : scene.characterSlugs.map((slug, sIdx) => ({
              characterSlug: slug,
              role: sIdx === 0 ? "lead" : "supporting",
              actingNotes: "",
              interactionNotes: "",
            }));
      const assignTable = admin.from("scene_character_assignments");
      if (sceneAssignments.length > 0 && assignTable && typeof assignTable.upsert === "function") {
        const { error: assignErr } = await assignTable.upsert(
          sceneAssignments.map((a) => ({
            user_id: ownerId,
            project_id: project.id,
            scene_id: String(sceneRow.id),
            character_slug: a.characterSlug.toLowerCase(),
            scene_role: a.role ?? "supporting",
            acting_direction: a.actingNotes ?? "",
            interaction_notes: a.interactionNotes ?? "",
          })),
          { onConflict: "scene_id,character_slug" }
        );
        if (assignErr && !isMissingTableError(assignErr)) {
          console.warn(
            `[SHAA SceneAssign] Non-fatal warning: ${sanitizeSecrets(assignErr.message)}`
          );
        }
      }
    }

    // 6. Update project stage & episode synopsis while PRESERVING packaging resolution & cast metadata!
    const {
      presenterSlug: preservedPresenter,
      presenterSlugs: preservedPresenters,
      mainCastSlugs: preservedCast,
    } = resolveEffectiveCastSelection({
      presenterSlug: project.presenterSlug,
      presenterSlugs: project.presenterSlugs,
      mainCastSlugs: project.mainCastSlugs,
    });
    const preservedGenRes = normalizeGenerationResolution(
      project.generationResolution,
      project.targetResolution
    );
    await Promise.all([
      admin
        .from("projects")
        .update({
          stage: "approval_1",
          packaging: {
            generationResolution: preservedGenRes,
            presenterMode: preservedPresenters.length === 0 ? "none" : "mascot",
            presenterSlug: preservedPresenter,
            presenterSlugs: preservedPresenters,
            narratorSlug: project.narratorSlug ?? null,
            mainCastSlugs: preservedCast,
            lockedCharacterSlugs: project.lockedCharacterSlugs ?? [],
            workflowMode:
              project.workflowMode ??
              (project.platform === "youtube" ? "post_youtube" : "post_short"),
            ...(project.shortFormPlatforms
              ? { shortFormPlatforms: project.shortFormPlatforms }
              : {}),
            ...(project.informationalCategory
              ? { informationalCategory: project.informationalCategory }
              : {}),
            ...(project.presentationStyle
              ? { presentationStyle: project.presentationStyle }
              : {}),
            ...(project.informationalSelection
              ? { informationalSelection: project.informationalSelection }
              : {}),
            ...(project.visualProfile ? { visualProfile: project.visualProfile } : {}),
            ...(project.visualIntensity
              ? { visualIntensity: project.visualIntensity }
              : {}),
            ...(project.entertainmentPalette !== undefined
              ? { entertainmentPalette: project.entertainmentPalette }
              : {}),
            ...(project.visualEffectFlags
              ? { visualEffectFlags: project.visualEffectFlags }
              : {}),
            ...(project.motionMode ? { motionMode: project.motionMode } : {}),
            ...(project.researchRecord ? { researchRecord: project.researchRecord } : {}),
            ...(project.sourceMetadataByUrl &&
            Object.keys(project.sourceMetadataByUrl).length > 0
              ? { sourceMetadataByUrl: project.sourceMetadataByUrl }
              : {}),
            lastScriptVersion: nextVersion,
            lastGenerationSource: generationSource,
            synopsis: story.synopsis,
          },
        })
        .eq("user_id", ownerId)
        .eq("id", project.id),
      project.episodeId
        ? admin
            .from("episodes")
            .update({
              title: story.title,
              synopsis: story.synopsis,
              status: "scripting",
            })
            .eq("user_id", ownerId)
            .eq("id", project.episodeId)
        : Promise.resolve(),
    ]);

    // 7. Record USD cost & provider log ONLY for genuine live Sumopod DeepSeek calls (NEVER mock/draft!)
    if (generationSource === "deepseek" && deepseekMeta && !params.isMockTest) {
      await admin.from("provider_logs").insert({
        user_id: ownerId,
        project_id: project.id,
        provider: "sumopod",
        endpoint: "https://ai.sumopod.com/v1/chat/completions",
        http_method: "POST",
        http_status: 200,
        model_id: deepseekMeta.model,
        duration_ms: Math.max(0, Math.round(deepseekMeta.durationMs)),
        success: true,
        sanitized_metadata: {
          scriptVersion: nextVersion,
          totalTokens: deepseekMeta.usage.totalTokens,
          cachedPromptTokens: deepseekMeta.usage.cachedPromptTokens,
        },
      });

      const billingKey = `llm_script:${project.id}:v${nextVersion}`;
      const { error: costErr } = await admin.from("cost_records").insert({
        user_id: ownerId,
        project_id: project.id,
        episode_id: project.episodeId,
        category: "llm_brain",
        record_type: "actual",
        provider: "sumopod",
        model_id: deepseekMeta.model,
        units: deepseekMeta.usage.totalTokens,
        unit_type: "tokens",
        currency: "USD",
        unit_price_usd:
          deepseekMeta.usage.totalTokens > 0
            ? Math.round(
                (deepseekMeta.usage.estimatedCostUsd / deepseekMeta.usage.totalTokens) *
                  1_000_000
              ) / 1_000_000
            : 0,
        total_cost_usd: deepseekMeta.usage.estimatedCostUsd,
        unit_price_idr: 0,
        total_cost_idr: 0,
        billing_idempotency_key: billingKey,
        metadata: {
          scriptVersion: nextVersion,
          promptTokens: deepseekMeta.usage.promptTokens,
          cachedPromptTokens: deepseekMeta.usage.cachedPromptTokens,
          completionTokens: deepseekMeta.usage.completionTokens,
        },
      });

      if (costErr && costErr.code !== "23505") {
        console.error(
          `[SHAA Billing] Failed to record DeepSeek LLM cost: ${sanitizeSecrets(costErr.message)}`
        );
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: false,
          message: `Story saved, but failed to record DeepSeek cost: ${sanitizeSecrets(costErr.message)}`,
        });
      }
    }

      return {
      scriptId: String(scriptRow.id),
      scriptVersion: nextVersion,
      scenesSaved,
      storyboardsSaved,
      researchSourcesSaved,
      environmentsSaved: envIdByName.size,
      newCharactersSaved,
    };
  }

  /**
   * Persists Autonomous DeepSeek Internet Research results for a project:
   * - Inserts newly discovered verified sources into `public.research_sources` (deduplicated per project).
   * - Merges `researchRecord`, `sourceMetadataByUrl`, and compact `autonomousResearchSummary` into `projects.packaging`.
   * - Records actual DeepSeek LLM research token cost to `public.cost_records` & `public.provider_logs`.
   */
  async persistAutonomousResearchResult(params: {
    ownerId: string;
    project: ProjectSummaryRecord;
    research: AutonomousResearchOutput;
    isMockTest?: boolean;
  }): Promise<{
    sourcesSaved: number;
    researchRecordUpdated: boolean;
  }> {
    const admin = this.requireAdmin();
    const { ownerId, project, research } = params;

    let sourcesSaved = 0;
    if (research.sources.length > 0) {
      const { data: existingSrc } = await admin
        .from("research_sources")
        .select("source_url")
        .eq("user_id", ownerId)
        .eq("project_id", project.id);
      const existingUrls = new Set(
        (existingSrc ?? []).map((r) => String(r.source_url).toLowerCase())
      );
      const toInsert = research.sources.filter(
        (s) => !existingUrls.has(s.sourceUrl.toLowerCase())
      );
      if (toInsert.length > 0) {
        const { error: rErr } = await admin.from("research_sources").insert(
          toInsert.map((src) => ({
            user_id: ownerId,
            project_id: project.id,
            title: src.title.slice(0, 200),
            source_url: src.sourceUrl.slice(0, 600),
            publisher: src.publisher.slice(0, 120),
            summary: src.summary.slice(0, 1000),
            key_facts: src.keyFacts.slice(0, 10),
            verified: src.verified,
          }))
        );
        if (rErr) {
          throw new ProviderError({
            provider: "supabase",
            code: "UNKNOWN_ERROR",
            retryable: false,
            message: `Failed to save autonomous research sources: ${sanitizeSecrets(rErr.message)}`,
          });
        }
        sourcesSaved = toInsert.length;
      }
    }

    const { data: projRow } = await admin
      .from("projects")
      .select("packaging")
      .eq("user_id", ownerId)
      .eq("id", project.id)
      .maybeSingle();
    const currentPkg = asPackaging(projRow?.packaging);
    const existingMeta =
      currentPkg.sourceMetadataByUrl &&
      typeof currentPkg.sourceMetadataByUrl === "object" &&
      !Array.isArray(currentPkg.sourceMetadataByUrl)
        ? (currentPkg.sourceMetadataByUrl as Record<
            string,
            { publishedDate?: string; accessedDate?: string; reliabilityNotes?: string }
          >)
        : {};
    const mergedMeta: Record<
      string,
      { publishedDate?: string; accessedDate?: string; reliabilityNotes?: string }
    > = { ...existingMeta };
    for (const src of research.sources) {
      mergedMeta[src.sourceUrl.toLowerCase()] = {
        ...(src.publishedDate ? { publishedDate: src.publishedDate } : {}),
        ...(src.accessedDate ? { accessedDate: src.accessedDate } : {}),
        reliabilityNotes: src.openedAndRead
          ? `Opened & read autonomously via [${src.engines.join(", ")}]`
          : `Discovered via [${src.engines.join(", ")}]`,
      };
    }

    const { error: pkgErr } = await admin
      .from("projects")
      .update({
        packaging: {
          ...currentPkg,
          researchRecord: research.researchRecord,
          sourceMetadataByUrl: mergedMeta,
          autonomousResearchSummary: {
            queriesExecuted: research.queriesExecuted,
            pagesReadCount: research.pagesRead.filter((p) => p.ok).length,
            searchBackendUsed: research.searchBackendUsed,
            usedSearxng: research.usedSearxng,
            verifiedFactsCount: research.verifiedFacts.length,
            sourcesCount: research.sources.length,
            executiveSummary: research.executiveSummary.slice(0, 1200),
            updatedAt: new Date().toISOString(),
          },
        },
      })
      .eq("user_id", ownerId)
      .eq("id", project.id);

    if (pkgErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to update project packaging with autonomous research: ${sanitizeSecrets(pkgErr.message)}`,
      });
    }

    if (research.llmUsage.totalTokens > 0 && !params.isMockTest) {
      const modelId = getDeepSeekConfig()?.model ?? "deepseek-v4-flash";
      await admin.from("provider_logs").insert({
        user_id: ownerId,
        project_id: project.id,
        provider: "sumopod",
        endpoint: "https://ai.sumopod.com/v1/chat/completions",
        http_method: "POST",
        http_status: 200,
        model_id: modelId,
        duration_ms: Math.max(0, Math.round(research.totalDurationMs)),
        success: true,
        sanitized_metadata: {
          operation: "autonomous_internet_research",
          queriesExecuted: research.queriesExecuted.length,
          pagesReadOk: research.pagesRead.filter((p) => p.ok).length,
          usedSearxng: research.usedSearxng,
          totalTokens: research.llmUsage.totalTokens,
        },
      });

      const billingKey = `llm_research:${project.id}:${Date.now()}`;
      await admin.from("cost_records").insert({
        user_id: ownerId,
        project_id: project.id,
        episode_id: project.episodeId,
        category: "llm_brain",
        record_type: "actual",
        provider: "sumopod",
        model_id: modelId,
        units: research.llmUsage.totalTokens,
        unit_type: "tokens",
        currency: "USD",
        unit_price_usd:
          research.llmUsage.totalTokens > 0
            ? Math.round(
                (research.llmUsage.estimatedCostUsd / research.llmUsage.totalTokens) *
                  1_000_000
              ) / 1_000_000
            : 0,
        total_cost_usd: research.llmUsage.estimatedCostUsd,
        unit_price_idr: 0,
        total_cost_idr: 0,
        billing_idempotency_key: billingKey,
        metadata: {
          operation: "autonomous_internet_research",
          queriesCount: research.queriesExecuted.length,
          pagesReadOk: research.pagesRead.filter((p) => p.ok).length,
          promptTokens: research.llmUsage.promptTokens,
          cachedPromptTokens: research.llmUsage.cachedPromptTokens,
          completionTokens: research.llmUsage.completionTokens,
        },
      });
    }

    return {
      sourcesSaved,
      researchRecordUpdated: true,
    };
  }

  async recordCreativeApproval(params: {
    ownerId: string;
    projectId: string;
    decision: "approved" | "revision_requested" | "rejected";
    feedbackNotes: string;
  }): Promise<StageApprovalSummary> {
    const admin = this.requireAdmin();
    const nowIso = new Date().toISOString();

    const { data, error } = await admin
      .from("approvals")
      .insert({
        user_id: params.ownerId,
        project_id: params.projectId,
        approval_type: "stage3_creative",
        status: params.decision,
        feedback_notes: params.feedbackNotes,
        decided_at: nowIso,
      })
      .select("id, approval_type, character_id, status, feedback_notes, decided_at")
      .single();

    if (error || !data) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to save Stage 3 Creative Approval: ${sanitizeSecrets(error?.message ?? "No row")}`,
      });
    }

    const nextStage =
      params.decision === "approved" ? "production_plan" : "creative_dev";
    const { error: stageErr } = await admin
      .from("projects")
      .update({ stage: nextStage })
      .eq("user_id", params.ownerId)
      .eq("id", params.projectId);

    if (stageErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Approval saved, but failed to update project stage: ${sanitizeSecrets(stageErr.message)}`,
      });
    }

    return {
      id: String(data.id),
      approvalType: "stage3_creative",
      characterId: null,
      status: params.decision,
      feedbackNotes: String(data.feedback_notes ?? ""),
      decidedAt: typeof data.decided_at === "string" ? data.decided_at : nowIso,
    };
  }

  async recordCharacterDesignApproval(params: {
    ownerId: string;
    projectId: string;
    characterId?: string;
    characterSlug?: string;
    decision: "approved" | "revision_requested";
    feedbackNotes: string;
  }): Promise<{
    approval: StageApprovalSummary;
    characterLocked: boolean;
    lockedCharacterSlugs: string[];
  }> {
    const admin = this.requireAdmin();
    const nowIso = new Date().toISOString();

    const { data: projRow, error: projErr } = await admin
      .from("projects")
      .select("id, series_id, packaging")
      .eq("user_id", params.ownerId)
      .eq("id", params.projectId)
      .maybeSingle();

    if (projErr || !projRow) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "Project not found for verified studio owner.",
      });
    }

    const pkg = asPackaging(projRow.packaging);
    const existingLocks = new Set<string>(
      Array.isArray(pkg.lockedCharacterSlugs)
        ? pkg.lockedCharacterSlugs.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
        : []
    );

    let charRow: Record<string, unknown> | null = null;
    if (params.characterId) {
      const { data, error: charErr } = await admin
        .from("characters")
        .select("id, series_id, is_official_mascot, slug")
        .eq("user_id", params.ownerId)
        .eq("id", params.characterId)
        .maybeSingle();
      if (charErr || !data) {
        throw new ProviderError({
          provider: "supabase",
          code: "VALIDATION_ERROR",
          retryable: false,
          message: "Character not found for verified studio owner.",
        });
      }
      charRow = data as Record<string, unknown>;
    } else if (params.characterSlug) {
      const targetSlug = params.characterSlug.trim().toLowerCase();
      const { data } = await admin
        .from("characters")
        .select("id, series_id, is_official_mascot, slug")
        .eq("user_id", params.ownerId)
        .eq("slug", targetSlug)
        .limit(1)
        .maybeSingle();
      charRow = (data as Record<string, unknown> | null) ?? null;
    }

    const resolvedSlug = String(
      charRow?.slug ?? params.characterSlug ?? ""
    )
      .trim()
      .toLowerCase();
    if (!resolvedSlug) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "Character slug or ID is required.",
      });
    }

    const isOfficial =
      Boolean(charRow?.is_official_mascot) ||
      resolvedSlug === "neoz" ||
      resolvedSlug === "vara" ||
      resolvedSlug === "yuji";

    if (isOfficial && params.decision === "revision_requested") {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Official mascot '${resolvedSlug}' has an immutable canonical identity and cannot be set to revision_requested.`,
      });
    }

    if (charRow && !isOfficial) {
      const projSeriesId = typeof projRow.series_id === "string" ? projRow.series_id : null;
      const charSeriesId = typeof charRow.series_id === "string" ? charRow.series_id : null;
      if (!projSeriesId || !charSeriesId || projSeriesId !== charSeriesId) {
        throw new ProviderError({
          provider: "supabase",
          code: "VALIDATION_ERROR",
          retryable: false,
          message: "Character does not belong to the selected project's series.",
        });
      }
    }

    const lockNow = params.decision === "approved" || isOfficial;
    const resolvedCharId = typeof charRow?.id === "string" ? charRow.id : null;

    if (resolvedCharId) {
      const { error: charUpdateErr } = await admin
        .from("characters")
        .update({
          design_status: isOfficial ? "approved" : params.decision,
          identity_locked: lockNow,
          locked_at: lockNow ? nowIso : null,
        })
        .eq("user_id", params.ownerId)
        .eq("id", resolvedCharId);

      if (charUpdateErr) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: false,
          message: `Failed to update character approval lock: ${sanitizeSecrets(charUpdateErr.message)}`,
        });
      }
    }

    // Independent per-character project identity lock (NEVER auto-locks other unselected characters!)
    if (lockNow) {
      existingLocks.add(resolvedSlug);
    } else {
      existingLocks.delete(resolvedSlug);
    }
    const lockedCharacterSlugs = [...existingLocks];

    await admin
      .from("projects")
      .update({
        packaging: {
          ...pkg,
          lockedCharacterSlugs,
        },
      })
      .eq("user_id", params.ownerId)
      .eq("id", params.projectId);

    // Sync normalized `project_cast_members` row when migration 000008 is applied
    const { error: pcmErr } = await admin
      .from("project_cast_members")
      .update({
        identity_locked: lockNow,
        locked_at: lockNow ? nowIso : null,
        approved_at: params.decision === "approved" ? nowIso : null,
      })
      .eq("user_id", params.ownerId)
      .eq("project_id", params.projectId)
      .eq("character_slug", resolvedSlug);
    if (pcmErr && !isMissingTableError(pcmErr)) {
      console.warn(
        `[SHAA CastLock] Non-fatal project_cast_members lock warning: ${sanitizeSecrets(pcmErr.message)}`
      );
    }

    const { data: appRow, error: appErr } = await admin
      .from("approvals")
      .insert({
        user_id: params.ownerId,
        project_id: params.projectId,
        character_id: resolvedCharId,
        approval_type: "stage4_character_design",
        status: params.decision,
        feedback_notes: params.feedbackNotes || `Character lock (${resolvedSlug}): ${params.decision}`,
        decided_at: nowIso,
      })
      .select("id, status, feedback_notes, decided_at")
      .single();

    if (appErr || !appRow) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to persist Character Design approval: ${sanitizeSecrets(appErr?.message ?? "No row")}`,
      });
    }

    return {
      approval: {
        id: String(appRow.id),
        approvalType: "stage4_character_design",
        characterId: resolvedCharId,
        status: params.decision,
        feedbackNotes: String(appRow.feedback_notes ?? ""),
        decidedAt: typeof appRow.decided_at === "string" ? appRow.decided_at : nowIso,
      },
      characterLocked: lockNow,
      lockedCharacterSlugs,
    };
  }

  async updateProjectCast(
    ownerId: string,
    input: UpdateProjectCastInput
  ): Promise<ProjectSummaryRecord> {
    const admin = this.requireAdmin();
    const { data: existing, error: fetchErr } = await admin
      .from("projects")
      .select("*")
      .eq("user_id", ownerId)
      .eq("id", input.projectId)
      .maybeSingle();

    if (fetchErr || !existing) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "Project not found for verified studio owner.",
      });
    }

    const pkg = asPackaging(existing.packaging);
    const { presenterSlug, presenterSlugs, mainCastSlugs } = resolveEffectiveCastSelection({
      presenterSlug: input.presenterSlug,
      presenterSlugs: input.presenterSlugs,
      mainCastSlugs: input.mainCastSlugs,
    });
    const nextExport =
      input.targetResolution ??
      (existing.target_resolution === "720p" ? "720p" : "1080p");
    const nextGen = normalizeGenerationResolution(
      input.generationResolution ??
        existing.generation_resolution ??
        pkg.generationResolution,
      nextExport
    );
    const existingLocks = Array.isArray(pkg.lockedCharacterSlugs)
      ? pkg.lockedCharacterSlugs.map((s) => String(s).trim().toLowerCase())
      : [];
    const retainedLocks = existingLocks.filter(
      (s) =>
        mainCastSlugs.includes(s) || presenterSlugs.includes(s as MascotSlug)
    );

    const legacyFallbackPresenter: MascotSlug =
      presenterSlug ??
      (mainCastSlugs.find((s) => s === "neoz" || s === "vara" || s === "yuji") as
        | MascotSlug
        | undefined) ??
      "neoz";

    const existingContentType: "entertainment" | "informational" =
      existing.content_type === "informational" ? "informational" : "entertainment";
    const nextInformationalSelection: InformationalContentSelection | null =
      existingContentType === "informational" && input.informationalSelection
        ? input.informationalSelection
        : null;
    const nextGenres = nextInformationalSelection
      ? [
          nextInformationalSelection.primaryCategory,
          ...nextInformationalSelection.supportingCategories,
        ]
      : undefined;

    const nextPackaging: Record<string, unknown> = {
      ...pkg,
      generationResolution: nextGen,
      presenterMode: presenterSlugs.length === 0 ? "none" : "mascot",
      presenterSlug,
      presenterSlugs,
      mainCastSlugs,
      lockedCharacterSlugs: [...new Set(retainedLocks)],
      ...(nextInformationalSelection
        ? {
            informationalSelection: nextInformationalSelection,
            informationalCategory: nextInformationalSelection.primaryCategory,
            presentationStyle: nextInformationalSelection.primaryPresentationStyle,
          }
        : {}),
    };

    // Recompute visual profile recommendation cleanly when owner updates informational category/style
    if (nextInformationalSelection) {
      const recomputedVisual = resolveProjectVisualProfileConfig({
        contentType: "informational",
        genres: nextGenres,
        informationalCategory: nextInformationalSelection.primaryCategory,
        presentationStyle: nextInformationalSelection.primaryPresentationStyle,
        informationalSelection: nextInformationalSelection,
        ideaPrompt: typeof existing.idea_prompt === "string" ? existing.idea_prompt : "",
        aspectRatio: existing.aspect_ratio === "9:16" ? "9:16" : "16:9",
      });
      nextPackaging.visualProfile = recomputedVisual.profile;
      nextPackaging.visualIntensity = recomputedVisual.intensity;
      nextPackaging.entertainmentPalette = recomputedVisual.entertainmentPalette;
      nextPackaging.visualEffectFlags = recomputedVisual.flags;
    }

    let { data: updated, error: updErr } = await admin
      .from("projects")
      .update({
        presenter_slug: presenterSlug,
        target_resolution: nextExport,
        generation_resolution: nextGen,
        main_cast_slugs: mainCastSlugs,
        ...(nextGenres ? { genres: nextGenres } : {}),
        packaging: nextPackaging,
      })
      .eq("user_id", ownerId)
      .eq("id", input.projectId)
      .select("*")
      .single();

    if (
      updErr &&
      (isMissingColumnError(updErr, /generation_resolution|main_cast_slugs/i) ||
        isNotNullPresenterError(updErr))
    ) {
      const retry = await admin
        .from("projects")
        .update({
          presenter_slug: presenterSlug ?? legacyFallbackPresenter,
          target_resolution: nextExport,
          ...(nextGenres ? { genres: nextGenres } : {}),
          packaging: nextPackaging,
        })
        .eq("user_id", ownerId)
        .eq("id", input.projectId)
        .select("*")
        .single();
      updated = retry.data;
      updErr = retry.error;
    }

    if (updErr || !updated) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to update project cast: ${sanitizeSecrets(updErr?.message ?? "No row")}`,
      });
    }

    // Best-effort normalized `project_cast_members` sync (when migration 000008 is applied)
    const { error: delErr } = await admin
      .from("project_cast_members")
      .delete()
      .eq("user_id", ownerId)
      .eq("project_id", input.projectId);
    if (!delErr) {
      const nowIso = new Date().toISOString();
      await admin.from("project_cast_members").insert(
        mainCastSlugs.map((slug, idx) => ({
          user_id: ownerId,
          project_id: input.projectId,
          character_slug: slug,
          role: idx === 0 ? "lead" : "supporting",
          is_presenter: presenterSlug === slug,
          identity_locked: retainedLocks.includes(slug),
          locked_at: retainedLocks.includes(slug) ? nowIso : null,
        }))
      );
    }

    return mapProjectRow(updated as Record<string, unknown>);
  }

  async updateSceneCharacterAssignments(
    ownerId: string,
    input: UpdateSceneCharacterAssignmentsInput
  ): Promise<{
    sceneId: string;
    characterSlugs: string[];
    assignments: SceneCharacterAssignment[];
  }> {
    const admin = this.requireAdmin();
    const { data: sceneRow, error: sceneErr } = await admin
      .from("scenes")
      .select("id, acting_direction")
      .eq("user_id", ownerId)
      .eq("project_id", input.projectId)
      .eq("id", input.sceneId)
      .maybeSingle();

    if (sceneErr || !sceneRow) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "Scene not found for this project and verified owner.",
      });
    }

    const dedupMap = new Map<string, SceneCharacterAssignment>();
    for (const item of input.assignments) {
      const normSlug = item.characterSlug.trim().toLowerCase();
      dedupMap.set(normSlug, { ...item, characterSlug: normSlug });
    }
    const cleanAssignments = [...dedupMap.values()];
    const characterSlugs = cleanAssignments.map((a) => a.characterSlug);
    const acting = asPackaging(sceneRow.acting_direction);

    const { error: updErr } = await admin
      .from("scenes")
      .update({
        acting_direction: {
          ...acting,
          characterSlugs,
          characterAssignments: cleanAssignments,
        },
      })
      .eq("user_id", ownerId)
      .eq("id", input.sceneId);

    if (updErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to save scene character assignments: ${sanitizeSecrets(updErr.message)}`,
      });
    }

    // Best-effort sync to normalized `scene_character_assignments` table (post-000008)
    const { error: delErr } = await admin
      .from("scene_character_assignments")
      .delete()
      .eq("user_id", ownerId)
      .eq("scene_id", input.sceneId);
    if (!delErr) {
      await admin.from("scene_character_assignments").insert(
        cleanAssignments.map((a) => ({
          user_id: ownerId,
          project_id: input.projectId,
          scene_id: input.sceneId,
          character_id: a.characterId ?? null,
          character_slug: a.characterSlug,
          scene_role: a.role ?? "supporting",
          acting_direction: a.actingNotes ?? "",
          interaction_notes: a.interactionNotes ?? "",
          reference_storage_path: a.referencePath ?? null,
        }))
      );
    }

    return {
      sceneId: input.sceneId,
      characterSlugs,
      assignments: cleanAssignments,
    };
  }
}

export const loadCreatePageSnapshot = cache(
  async (ownerId: string): Promise<{
    series: SeriesSummaryRecord[];
    projects: ProjectSummaryRecord[];
    selectableCharacters: SelectableCharacterCardData[];
    activeVideoProvider: VideoProviderId;
    activeVideoProviderStatus: MediaProviderStatus;
    defaultVideoModel: string;
    configuredVideoProviders: ConfiguredVideoProviderOption[];
    activeVoiceProvider: VoiceProviderId;
    defaultVoiceModel: string;
    configuredVoiceProviders: ConfiguredVoiceProviderOption[];
  }> => {
    const defaultOfficialCards: SelectableCharacterCardData[] = OFFICIAL_MASCOTS.map(
      (m) => ({
        slug: m.slug,
        characterId: null,
        name: m.name,
        isOfficialMascot: true,
        role: "protagonist",
        personalitySummary: m.personality.id.join(", "),
        visualSummary: `${m.visual.hair} · ${m.visual.outfit} · ${m.visual.eyes}`,
        accentColor: m.accentHex,
        referenceStoragePath: null,
        referenceSignedUrl: null,
        voiceApproved: false,
        voiceStatusLabel: "Voice Approval Diperlukan",
        voiceProfileId: null,
        providerVoiceId: null,
        identityLocked: false,
        lockedAt: null,
        designStatus: "approved",
      })
    );

    const supabase = await createSupabaseServerClient();
    const configuredVideoProvidersPromise = listConfiguredVideoProviders(ownerId, {
      verifyConnections: false,
      includeBalances: true,
    }).catch(() => [] as ConfiguredVideoProviderOption[]);
    const configuredVoiceProvidersPromise = listConfiguredVoiceProviders(ownerId, {
      verifyConnections: false,
      includeBalances: true,
    }).catch(() => [] as ConfiguredVoiceProviderOption[]);

    if (!supabase) {
      const [videoProvs, voiceProvs] = await Promise.all([
        configuredVideoProvidersPromise,
        configuredVoiceProvidersPromise,
      ]);
      return {
        series: [],
        projects: [],
        selectableCharacters: defaultOfficialCards,
        activeVideoProvider: "kiosapi",
        activeVideoProviderStatus: "primary_active",
        defaultVideoModel: "MiniMax-H3",
        configuredVideoProviders: videoProvs,
        activeVoiceProvider: "kiosapi_id",
        defaultVoiceModel: "xai/grok-tts",
        configuredVoiceProviders: voiceProvs,
      };
    }

    const [
      seriesRes,
      projectsRes,
      episodesRes,
      providerStateRes,
      mascotRefs,
      mascotBible,
      configuredVideoProviders,
      configuredVoiceProviders,
      ownerSelection,
    ] = await Promise.all([
      supabase
        .from("series")
        .select("*")
        .eq("user_id", ownerId)
        .order("updated_at", { ascending: false })
        .limit(20),
      supabase
        .from("projects")
        .select("*")
        .eq("user_id", ownerId)
        .order("updated_at", { ascending: false })
        .limit(25),
      supabase
        .from("episodes")
        .select("id, project_id, episode_number, title")
        .eq("user_id", ownerId)
        .limit(50),
      supabase
        .from("media_provider_state")
        .select("active_provider, status")
        .eq("user_id", ownerId)
        .eq("domain", "video")
        .maybeSingle(),
      getOfficialMascotsWithReferences(ownerId).catch(() => []),
      loadMascotVoiceBibleSummary(ownerId).catch(() => []),
      configuredVideoProvidersPromise,
      configuredVoiceProvidersPromise,
      loadOwnerProviderSelection(ownerId).catch(() => null),
    ]);

    const activeVideoProvider: VideoProviderId =
      ownerSelection?.videoProvider ??
      (!providerStateRes.error && providerStateRes.data?.active_provider === "kiosapi_id"
        ? "kiosapi_id"
        : "kiosapi");
    const defaultVideoModel =
      ownerSelection?.videoModel ?? getDefaultVideoModelDescriptor(activeVideoProvider).modelId;
    const activeVoiceProvider: VoiceProviderId =
      ownerSelection?.ttsProvider === "kiosapi_id"
        ? "kiosapi_id"
        : configuredVoiceProviders[0]?.id ?? "kiosapi_id";
    const defaultVoiceModel =
      ownerSelection?.ttsProvider === activeVoiceProvider && ownerSelection.ttsModel
        ? ownerSelection.ttsModel
        : getDefaultVoiceModelDescriptor(activeVoiceProvider).modelId;
    const activeVideoProviderStatus: MediaProviderStatus =
      !providerStateRes.error &&
      (providerStateRes.data?.status === "fallback_active" ||
        providerStateRes.data?.status === "degraded")
        ? providerStateRes.data.status
        : "primary_active";

    const series =
      !seriesRes.error && Array.isArray(seriesRes.data)
        ? seriesRes.data.map((r) => mapSeriesRow(r as Record<string, unknown>))
        : [];
    const sMap = new Map(series.map((s) => [s.id, s.title]));
    const eMap = new Map<string, { id: string; episodeNumber: number; title: string }>();
    if (!episodesRes.error && Array.isArray(episodesRes.data)) {
      for (const ep of episodesRes.data) {
        if (typeof ep.project_id === "string") {
          eMap.set(ep.project_id, {
            id: String(ep.id),
            episodeNumber: Number(ep.episode_number),
            title: String(ep.title),
          });
        }
      }
    }

    const projects =
      !projectsRes.error && Array.isArray(projectsRes.data)
        ? projectsRes.data.map((r) =>
            mapProjectRow(r as Record<string, unknown>, sMap, eMap)
          )
        : [];

    const refBySlug = new Map(mascotRefs.map((m) => [m.slug, m]));
    const voiceBySlug = new Map(
      mascotBible.map((v) => [v.characterSlug.toLowerCase(), v])
    );

    const selectableCharacters: SelectableCharacterCardData[] = OFFICIAL_MASCOTS.map(
      (m) => {
        const ref = refBySlug.get(m.slug);
        const vb = voiceBySlug.get(m.slug);
        const voiceApproved = Boolean(
          vb && vb.approvedStatus === "approved" && vb.isLocked && vb.approvedVoiceId
        );
        return {
          slug: m.slug,
          characterId: ref?.characterId ?? null,
          name: m.name,
          isOfficialMascot: true,
          role: "protagonist",
          personalitySummary: m.personality.id.join(", "),
          visualSummary: `${m.visual.hair} · ${m.visual.outfit} · ${m.visual.eyes}`,
          accentColor: m.accentHex,
          referenceStoragePath: ref?.referencePath ?? null,
          referenceSignedUrl: ref?.referenceSignedUrl ?? null,
          voiceApproved,
          voiceStatusLabel: voiceApproved
            ? `Voice Terkunci (${vb?.approvedVoiceId})`
            : "Belum Disetujui (Voice Bible)",
          voiceProfileId:
            voiceApproved && vb ? `${vb.characterSlug}:v${vb.voiceVersion}` : null,
          providerVoiceId: voiceApproved ? (vb?.approvedVoiceId ?? null) : null,
          identityLocked: Boolean(ref?.identityLocked),
          lockedAt: ref?.referenceUpdatedAt ?? null,
          designStatus: "approved",
        };
      }
    );

    return {
      series,
      projects,
      selectableCharacters,
      activeVideoProvider,
      activeVideoProviderStatus,
      defaultVideoModel,
      configuredVideoProviders,
      activeVoiceProvider,
      defaultVoiceModel,
      configuredVoiceProviders,
    };
  }
);

async function fetchCreativeReviewProjectBundle(
  supabase: NonNullable<Awaited<ReturnType<typeof createSupabaseServerClient>>>,
  ownerId: string,
  projectId: string
) {
  return Promise.all([
    supabase
      .from("scripts")
      .select("*")
      .eq("user_id", ownerId)
      .eq("project_id", projectId)
      .order("version", { ascending: false })
      .limit(10),
    supabase
      .from("research_sources")
      .select("id, title, source_url, publisher, summary, key_facts, verified")
      .eq("user_id", ownerId)
      .eq("project_id", projectId)
      .order("created_at", { ascending: false }),
    supabase
      .from("environments")
      .select(
        "id, name, architecture_spec, layout_spec, props_spec, lighting_spec, color_palette, camera_orientation_rules"
      )
      .eq("user_id", ownerId)
      .eq("project_id", projectId)
      .order("created_at", { ascending: true }),
    supabase
      .from("scenes")
      .select("*")
      .eq("user_id", ownerId)
      .eq("project_id", projectId)
      .order("scene_number", { ascending: true }),
    supabase
      .from("storyboards")
      .select("id, scene_id, panel_order, shot_type, framing_notes, action_description")
      .eq("user_id", ownerId)
      .eq("project_id", projectId)
      .order("panel_order", { ascending: true }),
    supabase
      .from("approvals")
      .select("id, approval_type, character_id, status, feedback_notes, decided_at")
      .eq("user_id", ownerId)
      .eq("project_id", projectId)
      .order("created_at", { ascending: false }),
  ]);
}

export async function loadCreativeReviewSnapshot(
  ownerId: string,
  requestedProjectId?: string | null
): Promise<CreativeReviewSnapshot> {
  const deepseekConfigured = Boolean(getDeepSeekConfig()?.apiKey);
  const hasValidRequestedId = Boolean(
    requestedProjectId && UUID_PATTERN.test(requestedProjectId)
  );
  const supabase = await createSupabaseServerClient();

  // When `?project=<uuid>` is supplied, kick off project-scoped queries + owner characters
  // IN PARALLEL with `loadCreatePageSnapshot` to eliminate a full serial Supabase RTT.
  const [createSnap, prefetchedBundle, prefetchedCharsRes] = await Promise.all([
    loadCreatePageSnapshot(ownerId),
    supabase && hasValidRequestedId && requestedProjectId
      ? fetchCreativeReviewProjectBundle(supabase, ownerId, requestedProjectId)
      : Promise.resolve(null),
    supabase && hasValidRequestedId
      ? supabase
          .from("characters")
          .select("*")
          .eq("user_id", ownerId)
          .order("is_official_mascot", { ascending: false })
          .limit(200)
      : Promise.resolve(null),
  ]);

  const {
    projects,
    selectableCharacters,
    activeVideoProvider,
    activeVideoProviderStatus,
  } = createSnap;

  const selectedProject =
    (requestedProjectId
      ? projects.find((p) => p.id === requestedProjectId)
      : null) ??
    projects[0] ??
    null;

  if (!selectedProject || !supabase) {
    return {
      projects,
      selectedProject,
      currentScript: null,
      scriptVersionsCount: 0,
      researchSources: [],
      environments: [],
      characters: [],
      castMembers: [],
      scenes: [],
      creativeApproval: null,
      characterApprovals: [],
      allCharactersApproved: true,
      costEstimate: null,
      activeVideoProvider,
      activeVideoProviderStatus,
      deepseekConfigured,
    };
  }

  const reusedPrefetch = Boolean(
    prefetchedBundle && requestedProjectId && selectedProject.id === requestedProjectId
  );

  const [bundle, rawCharsRes] = reusedPrefetch && prefetchedBundle && prefetchedCharsRes
    ? [prefetchedBundle, prefetchedCharsRes]
    : await Promise.all([
        fetchCreativeReviewProjectBundle(supabase, ownerId, selectedProject.id),
        selectedProject.seriesId && UUID_PATTERN.test(selectedProject.seriesId)
          ? supabase
              .from("characters")
              .select("*")
              .eq("user_id", ownerId)
              .or(`is_official_mascot.eq.true,series_id.eq.${selectedProject.seriesId}`)
              .order("is_official_mascot", { ascending: false })
          : supabase
              .from("characters")
              .select("*")
              .eq("user_id", ownerId)
              .eq("is_official_mascot", true),
      ]);

  const [scriptsRes, researchRes, envRes, scenesRes, sbRes, appRes] = bundle;
  const charsRes =
    reusedPrefetch && !rawCharsRes.error && Array.isArray(rawCharsRes.data)
      ? {
          error: null,
          data: rawCharsRes.data.filter(
            (c) =>
              Boolean(c.is_official_mascot) ||
              (selectedProject.seriesId && c.series_id === selectedProject.seriesId)
          ),
        }
      : rawCharsRes;

  const scriptsList = !scriptsRes.error && Array.isArray(scriptsRes.data) ? scriptsRes.data : [];
  const rawScript = (scriptsList.find((s) => s.is_current) ?? scriptsList[0]) as
    | Record<string, unknown>
    | undefined;

  let currentScript: ScriptRecord | null = null;
  if (rawScript) {
    const firstDialogue =
      Array.isArray(rawScript.dialogue_json) &&
      rawScript.dialogue_json[0] &&
      typeof rawScript.dialogue_json[0] === "object"
        ? (rawScript.dialogue_json[0] as Record<string, unknown>)
        : null;
    const srcVal =
      rawScript.generation_source === "deepseek" ||
      rawScript.generation_source === "draft_template"
        ? rawScript.generation_source
        : (firstDialogue?.generationSource ?? rawScript.generation_source);
    const generationSource: ScriptRecord["generationSource"] =
      srcVal === "deepseek"
        ? "deepseek"
        : srcVal === "draft_template"
          ? "draft_template"
          : "manual";

    currentScript = {
      id: String(rawScript.id),
      projectId: selectedProject.id,
      version: Math.max(1, Math.round(toNum(rawScript.version, 1))),
      title: String(rawScript.title ?? selectedProject.title),
      hook: String(rawScript.hook ?? ""),
      storyOutline: String(rawScript.story_outline ?? ""),
      conflict: String(rawScript.conflict ?? ""),
      plotTwist: String(rawScript.plot_twist ?? ""),
      climax: String(rawScript.climax ?? ""),
      ending: String(rawScript.ending ?? ""),
      estimatedDurationSeconds: Math.round(
        toNum(rawScript.estimated_duration_seconds, selectedProject.targetDurationSeconds)
      ),
      isCurrent: Boolean(rawScript.is_current),
      generationSource,
      createdAt: String(rawScript.created_at ?? ""),
    };
  }

  const researchSources: ResearchSourceRecord[] =
    !researchRes.error && Array.isArray(researchRes.data)
      ? researchRes.data.map((r) => {
          const sourceUrl = String(r.source_url ?? "");
          const extraMeta =
            selectedProject.sourceMetadataByUrl?.[sourceUrl.toLowerCase()];
          return {
            id: String(r.id),
            projectId: selectedProject.id,
            title: String(r.title ?? ""),
            sourceUrl,
            publisher: String(r.publisher ?? ""),
            ...(extraMeta?.publishedDate
              ? { publishedDate: extraMeta.publishedDate }
              : {}),
            ...(extraMeta?.accessedDate
              ? { accessedDate: extraMeta.accessedDate }
              : {}),
            ...(extraMeta?.reliabilityNotes
              ? { reliabilityNotes: extraMeta.reliabilityNotes }
              : {}),
            summary: String(r.summary ?? ""),
            keyFacts: Array.isArray(r.key_facts) ? r.key_facts.map(String) : [],
            verified: Boolean(r.verified),
          };
        })
      : [];

  const environments: EnvironmentRecord[] =
    !envRes.error && Array.isArray(envRes.data)
      ? envRes.data.map((e) => ({
          id: String(e.id),
          name: String(e.name ?? ""),
          architectureSpec: String(e.architecture_spec ?? ""),
          layoutSpec: String(e.layout_spec ?? ""),
          propsSpec: String(e.props_spec ?? ""),
          lightingSpec: String(e.lighting_spec ?? ""),
          colorPalette: String(e.color_palette ?? ""),
          cameraOrientationRules: String(e.camera_orientation_rules ?? ""),
        }))
      : [];

  const envNameById = new Map(environments.map((e) => [e.id, e.name]));

  const characters: CharacterBibleRecord[] =
    !charsRes.error && Array.isArray(charsRes.data)
      ? charsRes.data.map((c) => ({
          id: String(c.id),
          seriesId: typeof c.series_id === "string" ? c.series_id : null,
          slug: String(c.slug ?? ""),
          name: String(c.name ?? ""),
          isOfficialMascot: Boolean(c.is_official_mascot),
          role: String(c.role ?? "supporting"),
          description: String(c.description ?? ""),
          faceSpec: String(c.face_spec ?? ""),
          hairSpec: String(c.hair_spec ?? ""),
          eyeSpec: String(c.eye_spec ?? ""),
          bodyProportions: String(c.body_proportions ?? ""),
          outfitSpec: String(c.outfit_spec ?? ""),
          accessoriesSpec: String(c.accessories_spec ?? ""),
          personalitySpec: String(c.personality_spec ?? ""),
          accentColor: String(c.accent_color ?? "#E11D48"),
          designStatus:
            c.design_status === "approved" ||
            c.design_status === "pending_approval" ||
            c.design_status === "revision_requested"
              ? c.design_status
              : "draft",
          identityLocked: Boolean(c.identity_locked),
          lockedAt: typeof c.locked_at === "string" ? c.locked_at : null,
        }))
      : [];

  const sbByScene = new Map<
    string,
    SceneWithStoryboardsRecord["storyboards"]
  >();
  if (!sbRes.error && Array.isArray(sbRes.data)) {
    for (const p of sbRes.data) {
      const sid = String(p.scene_id);
      const list = sbByScene.get(sid) ?? [];
      list.push({
        id: String(p.id),
        panelOrder: Math.max(1, Math.round(toNum(p.panel_order, 1))),
        shotType: String(p.shot_type ?? ""),
        framingNotes: String(p.framing_notes ?? ""),
        actionDescription: String(p.action_description ?? ""),
      });
      sbByScene.set(sid, list);
    }
  }

  const scenes: SceneWithStoryboardsRecord[] =
    !scenesRes.error && Array.isArray(scenesRes.data)
      ? scenesRes.data.map((s) => {
          const id = String(s.id);
          const acting =
            s.acting_direction && typeof s.acting_direction === "object"
              ? (s.acting_direction as Record<string, unknown>)
              : {};
          const envId = typeof s.environment_id === "string" ? s.environment_id : null;
          const rawExplicitSlugs = Array.isArray(acting.characterSlugs)
            ? acting.characterSlugs.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
            : [];
          const rawAssignments: SceneCharacterAssignment[] = Array.isArray(
            acting.characterAssignments
          )
            ? (acting.characterAssignments as Array<Record<string, unknown>>)
                .map((a) => ({
                  characterSlug: String(a.characterSlug ?? "").trim().toLowerCase(),
                  characterId: typeof a.characterId === "string" ? a.characterId : null,
                  role: (a.role === "lead" ||
                  a.role === "supporting" ||
                  a.role === "cameo" ||
                  a.role === "presenter" ||
                  a.role === "narrator"
                    ? a.role
                    : "supporting") as SceneCharacterAssignment["role"],
                  actingNotes: typeof a.actingNotes === "string" ? a.actingNotes : "",
                  interactionNotes:
                    typeof a.interactionNotes === "string" ? a.interactionNotes : "",
                  voiceProfileId:
                    typeof a.voiceProfileId === "string" ? a.voiceProfileId : null,
                  referencePath:
                    typeof a.referencePath === "string" ? a.referencePath : null,
                }))
                .filter((a) => a.characterSlug.length > 0)
            : [];
          const dialogueLines: SceneWithStoryboardsRecord["dialogueLines"] = Array.isArray(
            s.dialogue_lines
          )
            ? (s.dialogue_lines as Array<unknown>)
                .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === "object"))
                .map((d, dIdx) => ({
                  id:
                    typeof d.id === "string" && d.id.trim().length > 0
                      ? d.id
                      : `${id}-line-${dIdx + 1}`,
                  speakerSlug: String(d.speakerSlug ?? d.speaker_slug ?? "neoz")
                    .trim()
                    .toLowerCase(),
                  speakerName: String(d.speakerName ?? d.speaker_name ?? "Neoz"),
                  text: String(d.text ?? ""),
                  emotion: String(d.emotion ?? "calm"),
                  startSec: Math.max(0, toNum(d.startSec ?? d.start_sec, 0)),
                  endSec: Math.max(0, toNum(d.endSec ?? d.end_sec, 0)),
                  ...(d.faceSafeZone === "lower_occupied" || d.faceSafeZone === "bottom_safe"
                    ? { faceSafeZone: d.faceSafeZone }
                    : {}),
                  ...(d.pauseBeforeMs !== undefined
                    ? { pauseBeforeMs: Math.max(0, Math.round(toNum(d.pauseBeforeMs, 0))) }
                    : {}),
                  ...(d.pauseAfterMs !== undefined
                    ? { pauseAfterMs: Math.max(0, Math.round(toNum(d.pauseAfterMs, 0))) }
                    : {}),
                  ...(d.interruptionMode === "none" ||
                  d.interruptionMode === "tight_turn" ||
                  d.interruptionMode === "overlap_interrupt"
                    ? { interruptionMode: d.interruptionMode }
                    : {}),
                }))
            : [];
          const { mainCastSlugs: projCast, presenterSlug: projPres } =
            resolveEffectiveCastSelection({
              presenterSlug: selectedProject.presenterSlug,
              mainCastSlugs: selectedProject.mainCastSlugs,
            });
          const mergedSlugs = [
            ...new Set([
              ...rawExplicitSlugs,
              ...rawAssignments.map((a) => a.characterSlug),
              ...dialogueLines.map((d) => String(d.speakerSlug ?? "").trim().toLowerCase()),
            ].filter(Boolean)),
          ];
          const finalSceneSlugs =
            mergedSlugs.length > 0 ? mergedSlugs : [projPres ?? projCast[0] ?? "neoz"];
          const finalAssignments: SceneCharacterAssignment[] =
            rawAssignments.length > 0
              ? rawAssignments
              : finalSceneSlugs.map((slug, sIdx) => ({
                  characterSlug: slug,
                  role: sIdx === 0 ? "lead" : "supporting",
                  actingNotes: "",
                  interactionNotes: "",
                }));

          return {
            id,
            sceneNumber: Math.max(1, Math.round(toNum(s.scene_number, 1))),
            title: String(s.title ?? ""),
            durationSeconds: Math.max(4, Math.min(15, Math.round(toNum(s.duration_seconds, 6)))),
            environmentName:
              (envId ? envNameById.get(envId) : null) ??
              (typeof acting.environmentName === "string" ? acting.environmentName : null),
            promptVisual: String(s.prompt_visual ?? ""),
            cameraDirection: String(s.camera_direction ?? ""),
            actingDirection: acting,
            dialogueLines,
            audioDirection:
              s.audio_direction && typeof s.audio_direction === "object"
                ? (s.audio_direction as Record<string, unknown>)
                : {},
            continuityNotes: String(s.continuity_notes ?? ""),
            characterSlugs: finalSceneSlugs,
            characterAssignments: finalAssignments,
            inputMode: String(s.input_mode ?? "images"),
            status: String(s.status ?? "planned"),
            storyboards: sbByScene.get(id) ?? [],
          };
        })
      : [];

  const allApprovals: StageApprovalSummary[] =
    !appRes.error && Array.isArray(appRes.data)
      ? appRes.data
          .filter(
            (a) =>
              a.approval_type === "stage3_creative" ||
              a.approval_type === "stage4_character_design" ||
              a.approval_type === "stage5_production_start"
          )
          .map((a) => ({
            id: String(a.id),
            approvalType: a.approval_type as StageApprovalSummary["approvalType"],
            characterId: typeof a.character_id === "string" ? a.character_id : null,
            status:
              a.status === "approved" ||
              a.status === "revision_requested" ||
              a.status === "rejected"
                ? a.status
                : "pending",
            feedbackNotes: String(a.feedback_notes ?? ""),
            decidedAt: typeof a.decided_at === "string" ? a.decided_at : null,
          }))
      : [];

  const creativeApproval =
    allApprovals.find((a) => a.approvalType === "stage3_creative") ?? null;
  const characterApprovals = allApprovals.filter(
    (a) => a.approvalType === "stage4_character_design"
  );

  const {
    presenterSlug: activePresenter,
    presenterSlugs: activePresenters,
    mainCastSlugs: activeMainCast,
  } = resolveEffectiveCastSelection({
    presenterSlug: selectedProject.presenterSlug,
    presenterSlugs: selectedProject.presenterSlugs,
    mainCastSlugs: selectedProject.mainCastSlugs,
  });
  const projectLockedSet = new Set(
    (selectedProject.lockedCharacterSlugs ?? []).map((s) => s.toLowerCase())
  );
  const selectableBySlug = new Map(selectableCharacters.map((c) => [c.slug, c]));
  const dbCharBySlug = new Map(characters.map((c) => [c.slug.toLowerCase(), c]));

  const officialCastCards: ProjectCastMemberRecord[] = OFFICIAL_MASCOTS.map((m) => {
    const card = selectableBySlug.get(m.slug);
    const dbChar = dbCharBySlug.get(m.slug);
    const selectedInMainCast = activeMainCast.includes(m.slug);
    const isPresenter = activePresenters.includes(m.slug);
    const projectIdentityLocked = projectLockedSet.has(m.slug);
    return {
      slug: m.slug,
      characterId: dbChar?.id ?? card?.characterId ?? null,
      name: m.name,
      isOfficialMascot: true,
      role: isPresenter ? "presenter" : "protagonist",
      personalitySummary: m.personality.id.join(", "),
      visualSummary: `${m.visual.hair} · ${m.visual.outfit} · ${m.visual.eyes}`,
      accentColor: m.accentHex,
      referenceStoragePath: card?.referenceStoragePath ?? null,
      referenceSignedUrl: card?.referenceSignedUrl ?? null,
      voiceApproved: Boolean(card?.voiceApproved),
      voiceStatusLabel: card?.voiceStatusLabel ?? "Belum Disetujui (Voice Bible)",
      voiceProfileId: card?.voiceProfileId ?? null,
      providerVoiceId: card?.providerVoiceId ?? null,
      identityLocked: Boolean(dbChar?.identityLocked ?? card?.identityLocked),
      lockedAt: dbChar?.lockedAt ?? card?.lockedAt ?? null,
      designStatus: "approved",
      selectedInMainCast,
      isPresenter,
      projectIdentityLocked,
      projectLockedAt: projectIdentityLocked ? (dbChar?.lockedAt ?? null) : null,
    };
  });

  const nonMascotChars = characters.filter((c) => !c.isOfficialMascot);
  const customCastCards: ProjectCastMemberRecord[] = nonMascotChars.map((c) => {
    const slug = c.slug.toLowerCase();
    return {
      slug,
      characterId: c.id,
      name: c.name,
      isOfficialMascot: false,
      role: c.role,
      personalitySummary: c.personalitySpec || c.description,
      visualSummary: `${c.hairSpec} · ${c.outfitSpec} · ${c.eyeSpec}`,
      accentColor: c.accentColor,
      referenceStoragePath: null,
      referenceSignedUrl: null,
      voiceApproved: false,
      voiceStatusLabel: "Assign NPC Voice di Voice Studio",
      voiceProfileId: null,
      providerVoiceId: null,
      identityLocked: c.identityLocked,
      lockedAt: c.lockedAt,
      designStatus: c.designStatus,
      selectedInMainCast: activeMainCast.includes(slug),
      isPresenter: false,
      projectIdentityLocked: c.identityLocked || projectLockedSet.has(slug),
      projectLockedAt: c.lockedAt,
    };
  });

  const castMembers: ProjectCastMemberRecord[] = [
    ...officialCastCards,
    ...customCastCards,
  ];
  // Check custom series characters (preserves official mascot helper access without auto-locking unselected)
  const usedInScenesSet = new Set(
    scenes.flatMap((s) => s.characterSlugs ?? [])
  );
  const relevantNonMascot = nonMascotChars.filter(
    (c) =>
      activeMainCast.includes(c.slug.toLowerCase()) ||
      usedInScenesSet.has(c.slug.toLowerCase()) ||
      scenes.length === 0
  );
  const allCharactersApproved = relevantNonMascot.every(
    (c) => c.designStatus === "approved" && c.identityLocked
  );

  // Keep reference to getOfficialMascot cleanly for fallback labeling
  const fallbackLeadSlug =
    activePresenter ?? activeMainCast[0] ?? getOfficialMascot("neoz").slug;
  const effectiveGenRes = normalizeGenerationResolution(
    selectedProject.generationResolution,
    selectedProject.targetResolution
  );

  let costEstimate: CreativeReviewSnapshot["costEstimate"] = null;
  if (scenes.length > 0) {
    const mappedForPlan: CreativeSceneInput[] = scenes.map((s) => ({
      sceneId: s.id,
      sceneNumber: s.sceneNumber,
      title: s.title,
      durationSeconds: s.durationSeconds,
      promptVisual: s.promptVisual,
      cameraDirection: s.cameraDirection,
      environmentLock: s.environmentName ?? "",
      continuityNotes: s.continuityNotes,
      characterSlugs:
        s.characterSlugs && s.characterSlugs.length > 0
          ? s.characterSlugs
          : [fallbackLeadSlug],
      dialogueCues: s.dialogueLines.map((d) => ({
        id: d.id,
        speakerSlug: d.speakerSlug,
        speakerName: d.speakerName,
        text: d.text,
        language: selectedProject.dialogueLanguage,
        startSec: d.startSec,
        endSec: d.endSec,
        emotion: d.emotion,
        pauseBeforeMs: d.pauseBeforeMs,
        pauseAfterMs: d.pauseAfterMs,
        interruptionMode: d.interruptionMode,
        faceSafeZone: d.faceSafeZone,
      })),
      audioDirection: {
        mood: String(s.audioDirection.mood ?? "cinematic"),
        bgmCue: String(s.audioDirection.bgmCue ?? ""),
        sfxCues: [],
        ambientCue: "",
        targetLufs: -14,
        nativeAudioEnabled: true,
      },
      subtitleDirection: {
        enabled: true,
        language: selectedProject.dialogueLanguage,
        position: "bottom_safe",
        speakerStyled: true,
        notes: "",
      },
    }));

    const planned = planEpisodeClips({
      runKey: selectedProject.id,
      targetDurationSeconds: selectedProject.targetDurationSeconds,
      exportResolution: selectedProject.targetResolution,
      generationResolution: effectiveGenRes,
      scenes: mappedForPlan,
    });
    costEstimate = estimatePhase4ProductionCosts({
      clips: planned.clips,
      exportResolution: selectedProject.targetResolution,
      generationResolution: effectiveGenRes,
      audioMode: "voice_bible_tts_mix",
    });
  }

  return {
    projects,
    selectedProject,
    currentScript,
    scriptVersionsCount: scriptsList.length,
    researchSources,
    environments,
    characters,
    castMembers,
    scenes,
    creativeApproval,
    characterApprovals,
    allCharactersApproved,
    costEstimate,
    activeVideoProvider,
    activeVideoProviderStatus,
    deepseekConfigured,
  };
}
