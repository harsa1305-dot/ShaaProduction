import { z } from "zod";
import { sanitizeSecrets } from "@/lib/env";
import { ProviderError } from "@/lib/providers/errors";
import {
  parsePersistedProviderSnapshot,
  toImmutableProjectProviderSnapshot,
  type ProjectProviderSnapshot,
} from "@/lib/providers/owner-selection-types";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import {
  evaluateProjectLifecycle,
  type LifecycleEpisodeInput,
  type LifecycleRunInput,
  type ProjectLifecycleStatus,
  type ProjectManagementCategory,
} from "./project-lifecycle";

export type { ProjectManagementCategory, ProjectLifecycleStatus };

export interface OwnerDraftSummary {
  id: string;
  seriesId: string | null;
  seriesTitle: string | null;
  episodeId: string | null;
  episodeNumber: number | null;
  title: string;
  ideaPrompt: string;
  synopsis: string;
  genres: string[];
  contentType: "entertainment" | "informational";
  platform: "youtube" | "tiktok" | "short" | "youtube_teaser";
  presenterSlug: "neoz" | "vara" | "yuji";
  dialogueLanguage: "id" | "en";
  aspectRatio: "16:9" | "9:16";
  targetResolution: "720p" | "1080p";
  targetDurationSeconds: number;
  stage: string;
  category: ProjectManagementCategory;
  lifecycleStatus?: ProjectLifecycleStatus;
  requiresAction?: boolean;
  plannedEpisodesCount?: number;
  completedEpisodesCount?: number;
  characterConcept: string;
  episodeConcept: string;
  voicePreferences: string;
  providerSnapshot: ProjectProviderSnapshot | null;
  draftVersion: number;
  draftArchived: boolean;
  trashedAt: string | null;
  hasCompletedRun: boolean;
  finalVideoAssetId: string | null;
  draftNotes: string;
  lastSavedAt: string;
  createdAt: string;
  updatedAt: string;
  resumeUrl: string;
}

export interface StudioEpisodeItem {
  id: string;
  seriesId: string;
  projectId: string | null;
  episodeNumber: number;
  title: string;
  synopsis: string;
  targetDurationSeconds: number;
  continuitySummary: string;
  status:
    | "planned"
    | "scripting"
    | "planning"
    | "ready"
    | "producing"
    | "completed"
    | "failed";
  createdAt: string;
  updatedAt: string;
}

export interface StudioSeriesWithEpisodes {
  id: string;
  title: string;
  synopsis: string;
  visualIdentity: string;
  voiceBibleNotes: string;
  contentType: "entertainment" | "informational";
  platform: "youtube" | "tiktok" | "short";
  genres: string[];
  targetEpisodes: number;
  completedEpisodes: number;
  endingType: "complete" | "open";
  presenterSlug: "neoz" | "vara" | "yuji" | null;
  dialogueLanguage: "id" | "en";
  aspectRatio: "16:9" | "9:16";
  targetResolution: "720p" | "1080p";
  status: "draft" | "active" | "completed" | "archived";
  continuityNotes: string;
  trashedAt?: string | null;
  trashedPreviousStatus?: string | null;
  createdAt: string;
  updatedAt: string;
  episodes: StudioEpisodeItem[];
}

export interface SeriesDeletionImpactSummary {
  seriesId: string;
  seriesTitle: string;
  status: string;
  episodeCount: number;
  projectCount: number;
  completedVideoCount: number;
  activeProcessingCount: number;
  audioAssetCount: number;
  subtitleAssetCount: number;
  canSoftDelete: boolean;
  blockingReason: string | null;
  retentionPolicyNotice: string;
}

export const softDeleteSeriesSchema = z
  .object({
    seriesId: z.string().uuid(),
    confirmDelete: z.literal(true),
    confirmSeriesTitle: z.string().trim().min(1).max(160),
  })
  .strict();

const providerSnapshotInputSchema = z
  .object({
    videoProvider: z.enum(["kiosapi", "kiosapi_id"]),
    videoModel: z.string().trim().min(1).max(120),
    ttsProvider: z.enum(["kiosapi", "kiosapi_id"]),
    ttsModel: z.string().trim().min(1).max(120),
    voiceCloningProvider: z.enum(["kiosapi", "kiosapi_id"]).nullable().optional(),
    voiceCloningModel: z.string().trim().min(1).max(120).nullable().optional(),
    imageProvider: z.enum(["kiosapi", "kiosapi_id"]).nullable().optional(),
    imageModel: z.string().trim().min(1).max(120).nullable().optional(),
    llmProvider: z.enum(["sumopod", "kiosapi", "kiosapi_id"]).default("sumopod"),
    llmModel: z.string().trim().min(1).max(120).default("deepseek-v4-flash"),
  })
  .strict();

export const createQuickDraftSchema = z
  .object({
    saveAsDraftOnly: z.literal(true),
    title: z.string().trim().min(2).max(160),
    ideaPrompt: z.string().trim().min(3).max(5000).default("Draft idea in progress"),
    synopsis: z.string().max(4000).default(""),
    genres: z.array(z.string().trim().min(1).max(40)).max(6).default([]),
    contentType: z.enum(["entertainment", "informational"]).default("entertainment"),
    platform: z
      .enum(["youtube", "tiktok", "short", "youtube_teaser"])
      .default("youtube"),
    presenterSlug: z.enum(["neoz", "vara", "yuji"]).default("neoz"),
    dialogueLanguage: z.enum(["id", "en"]).default("id"),
    aspectRatio: z.enum(["16:9", "9:16"]).default("16:9"),
    targetResolution: z.enum(["720p", "1080p"]).default("1080p"),
    targetDurationSeconds: z.number().int().min(12).max(900).default(60),
    characterConcept: z.string().max(3000).default(""),
    episodeConcept: z.string().max(3000).default(""),
    voicePreferences: z.string().max(2000).default(""),
    draftNotes: z.string().max(3000).default(""),
    seriesId: z.string().uuid().nullable().optional(),
    providerSnapshot: providerSnapshotInputSchema.optional(),
  })
  .strict();

export const updateProjectDraftSchema = z
  .object({
    projectId: z.string().uuid(),
    title: z.string().trim().min(2).max(160).optional(),
    ideaPrompt: z.string().trim().min(3).max(5000).optional(),
    synopsis: z.string().max(4000).optional(),
    genres: z.array(z.string().trim().min(1).max(40)).max(6).optional(),
    contentType: z.enum(["entertainment", "informational"]).optional(),
    platform: z.enum(["youtube", "tiktok", "short", "youtube_teaser"]).optional(),
    presenterSlug: z.enum(["neoz", "vara", "yuji"]).optional(),
    dialogueLanguage: z.enum(["id", "en"]).optional(),
    aspectRatio: z.enum(["16:9", "9:16"]).optional(),
    targetResolution: z.enum(["720p", "1080p"]).optional(),
    targetDurationSeconds: z.number().int().min(12).max(900).optional(),
    characterConcept: z.string().max(3000).optional(),
    episodeConcept: z.string().max(3000).optional(),
    voicePreferences: z.string().max(2000).optional(),
    draftNotes: z.string().max(3000).optional(),
    draftArchived: z.boolean().optional(),
    trashed: z.boolean().optional(),
    expectedDraftVersion: z.number().int().min(1).optional(),
    providerSnapshot: providerSnapshotInputSchema.optional(),
  })
  .strict();

export const permanentDeleteProjectDraftSchema = z
  .object({
    projectId: z.string().uuid(),
    confirmPermanentDelete: z.literal(true),
    confirmTitle: z.string().trim().min(1).max(160),
  })
  .strict();

export const createSeriesSchema = z
  .object({
    title: z.string().trim().min(2).max(160),
    synopsis: z.string().max(4000).default(""),
    visualIdentity: z.string().max(2000).default(""),
    voiceBibleNotes: z.string().max(2000).default(""),
    contentType: z.enum(["entertainment", "informational"]).default("entertainment"),
    platform: z.enum(["youtube", "tiktok", "short"]).default("youtube"),
    genres: z.array(z.string().trim().min(1).max(40)).max(6).default([]),
    targetEpisodes: z.number().int().min(1).max(100).default(3),
    endingType: z.enum(["complete", "open"]).default("complete"),
    presenterSlug: z.enum(["neoz", "vara", "yuji"]).default("neoz"),
    dialogueLanguage: z.enum(["id", "en"]).default("id"),
    aspectRatio: z.enum(["16:9", "9:16"]).default("16:9"),
    targetResolution: z.enum(["720p", "1080p"]).default("1080p"),
    status: z.enum(["draft", "active"]).default("draft"),
    continuityNotes: z.string().max(4000).default(""),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.platform === "tiktok" && v.targetEpisodes > 5) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targetEpisodes"],
        message: "TikTok series allows a maximum of 5 episodes.",
      });
    }
  });

export const updateSeriesSchema = z
  .object({
    seriesId: z.string().uuid(),
    title: z.string().trim().min(2).max(160).optional(),
    synopsis: z.string().max(4000).optional(),
    visualIdentity: z.string().max(2000).optional(),
    voiceBibleNotes: z.string().max(2000).optional(),
    status: z.enum(["draft", "active", "completed", "archived"]).optional(),
    targetEpisodes: z.number().int().min(1).max(100).optional(),
    completedEpisodes: z.number().int().min(0).max(100).optional(),
    endingType: z.enum(["complete", "open"]).optional(),
    genres: z.array(z.string().trim().min(1).max(40)).max(6).optional(),
    continuityNotes: z.string().max(4000).optional(),
    restoreFromTrash: z.boolean().optional(),
  })
  .strict();

export const createEpisodeSchema = z
  .object({
    seriesId: z.string().uuid(),
    episodeNumber: z.number().int().min(1).max(100).optional(),
    title: z.string().trim().min(2).max(160),
    synopsis: z.string().max(3000).default(""),
    targetDurationSeconds: z.number().int().min(12).max(900).default(60),
    continuitySummary: z.string().max(3000).default(""),
    createLinkedDraftProject: z.boolean().default(true),
  })
  .strict();

export const updateEpisodeSchema = z
  .object({
    episodeId: z.string().uuid(),
    title: z.string().trim().min(2).max(160).optional(),
    synopsis: z.string().max(3000).optional(),
    targetDurationSeconds: z.number().int().min(12).max(900).optional(),
    continuitySummary: z.string().max(3000).optional(),
    status: z
      .enum([
        "planned",
        "scripting",
        "planning",
        "ready",
        "producing",
        "completed",
        "failed",
      ])
      .optional(),
  })
  .strict();

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function resolveResumeUrl(projectId: string, stage: string): string {
  if (
    stage === "production_plan" ||
    stage === "approval_2" ||
    stage === "producing" ||
    stage === "completed"
  ) {
    return `/production?project=${encodeURIComponent(projectId)}`;
  }
  return `/review?project=${encodeURIComponent(projectId)}`;
}

/**
 * Classifies a project into the 5 Section 5 Project Management Center categories:
 * 1. `trash`
 * 2. `completed`
 * 3. `cancelled_archive`
 * 4. `in_production`
 * 5. `draft`
 */
export function classifyProjectManagementCategory(params: {
  stage: string;
  draftArchived: boolean;
  trashedAt: string | null;
  hasCompletedRun: boolean;
  latestRunCancelled: boolean;
  hasActiveRun: boolean;
}): ProjectManagementCategory {
  if (params.trashedAt) return "trash";
  if (params.stage === "completed" || params.hasCompletedRun) return "completed";
  if (params.draftArchived || params.latestRunCancelled) return "cancelled_archive";
  if (
    params.hasActiveRun ||
    params.stage === "producing" ||
    params.stage === "approval_2" ||
    params.stage === "production_plan"
  ) {
    return "in_production";
  }
  return "draft";
}

function isUniqueViolation(err: { code?: unknown; message?: unknown } | null): boolean {
  if (!err) return false;
  return (
    String(err.code ?? "") === "23505" ||
    /duplicate key|unique constraint/i.test(String(err.message ?? ""))
  );
}

function mapProjectRowToDraftSummary(
  row: Record<string, unknown>,
  meta: {
    seriesTitle: string | null;
    episodeId: string | null;
    episodeNumber: number | null;
    hasCompletedRun: boolean;
    finalVideoAssetId: string | null;
    latestRunCancelled: boolean;
    hasActiveRun: boolean;
    categoryOverride?: ProjectManagementCategory;
    lifecycleStatus?: ProjectLifecycleStatus;
    requiresAction?: boolean;
    plannedEpisodesCount?: number;
    completedEpisodesCount?: number;
  }
): OwnerDraftSummary {
  const id = String(row.id ?? "");
  const pkg = asObj(row.packaging);
  const draftArchived = Boolean(pkg.draftArchived);
  const trashedAt =
    typeof pkg.trashedAt === "string" && pkg.trashedAt.trim() ? pkg.trashedAt : null;
  const stage = String(row.stage ?? "create");
  const updatedAt = String(row.updated_at ?? new Date().toISOString());
  const category =
    meta.categoryOverride ??
    classifyProjectManagementCategory({
      stage,
      draftArchived,
      trashedAt,
      hasCompletedRun: meta.hasCompletedRun,
      latestRunCancelled: meta.latestRunCancelled,
      hasActiveRun: meta.hasActiveRun,
    });

  return {
    id,
    seriesId: typeof row.series_id === "string" ? row.series_id : null,
    seriesTitle: meta.seriesTitle,
    episodeId: meta.episodeId,
    episodeNumber: meta.episodeNumber,
    title: String(row.title ?? ""),
    ideaPrompt: String(row.idea_prompt ?? ""),
    synopsis: typeof pkg.synopsis === "string" ? pkg.synopsis : "",
    genres: Array.isArray(row.genres) ? row.genres.map(String) : [],
    contentType: row.content_type === "informational" ? "informational" : "entertainment",
    platform:
      row.platform === "tiktok" ||
      row.platform === "short" ||
      row.platform === "youtube_teaser"
        ? row.platform
        : "youtube",
    presenterSlug:
      row.presenter_slug === "vara" || row.presenter_slug === "yuji"
        ? row.presenter_slug
        : "neoz",
    dialogueLanguage: row.dialogue_language === "en" ? "en" : "id",
    aspectRatio: row.aspect_ratio === "9:16" ? "9:16" : "16:9",
    targetResolution: row.target_resolution === "720p" ? "720p" : "1080p",
    targetDurationSeconds: Number(row.target_duration_seconds ?? 60),
    stage,
    category,
    lifecycleStatus: meta.lifecycleStatus,
    requiresAction: meta.requiresAction,
    plannedEpisodesCount: meta.plannedEpisodesCount,
    completedEpisodesCount: meta.completedEpisodesCount,
    characterConcept:
      typeof pkg.characterConcept === "string" ? pkg.characterConcept : "",
    episodeConcept: typeof pkg.episodeConcept === "string" ? pkg.episodeConcept : "",
    voicePreferences:
      typeof pkg.voicePreferences === "string" ? pkg.voicePreferences : "",
    providerSnapshot: parsePersistedProviderSnapshot(pkg.providerConfigSnapshot),
    draftVersion: Math.max(1, Number(pkg.draftVersion ?? 1)),
    draftArchived,
    trashedAt,
    hasCompletedRun: meta.hasCompletedRun,
    finalVideoAssetId: meta.finalVideoAssetId,
    draftNotes: typeof pkg.draftNotes === "string" ? pkg.draftNotes : "",
    lastSavedAt: typeof pkg.lastSavedAt === "string" ? pkg.lastSavedAt : updatedAt,
    createdAt: String(row.created_at ?? updatedAt),
    updatedAt,
    resumeUrl: resolveResumeUrl(id, stage),
  };
}

/**
 * Lists all owner projects & persistent drafts across all 5 Project Management categories.
 */
export async function listOwnerProjectDrafts(
  verifiedOwnerId: string,
  options: { includeArchived?: boolean; includeTrashed?: boolean } = {}
): Promise<OwnerDraftSummary[]> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return [];

  const [projectsRes, seriesRes, episodesRes, runsRes, assetsRes] = await Promise.all([
    supabase
      .from("projects")
      .select(
        "id, series_id, title, idea_prompt, genres, presenter_slug, content_type, platform, dialogue_language, aspect_ratio, target_resolution, target_duration_seconds, stage, packaging, created_at, updated_at"
      )
      .eq("user_id", verifiedOwnerId)
      .order("updated_at", { ascending: false })
      .limit(150),
    supabase.from("series").select("id, title, target_episodes").eq("user_id", verifiedOwnerId),
    supabase
      .from("episodes")
      .select("id, series_id, project_id, episode_number, status")
      .eq("user_id", verifiedOwnerId),
    supabase
      .from("production_runs")
      .select("id, project_id, episode_id, status, error_code, final_video_asset_id, completed_at, created_at")
      .eq("user_id", verifiedOwnerId)
      .order("created_at", { ascending: false })
      .limit(300),
    supabase
      .from("video_assets")
      .select("id, storage_bucket, storage_path, file_size_bytes, asset_type")
      .eq("user_id", verifiedOwnerId)
      .eq("storage_bucket", "exports")
      .in("asset_type", ["assembled_episode", "short_export"])
      .limit(300),
  ]);

  if (projectsRes.error || !Array.isArray(projectsRes.data)) {
    return [];
  }

  const seriesMetaMap = new Map<string, { title: string; targetEpisodes: number }>();
  if (!seriesRes.error && Array.isArray(seriesRes.data)) {
    for (const s of seriesRes.data as Array<Record<string, unknown>>) {
      seriesMetaMap.set(String(s.id), {
        title: String(s.title ?? ""),
        targetEpisodes: Math.max(1, Number(s.target_episodes ?? 1)),
      });
    }
  }

  const episodesByProject = new Map<string, LifecycleEpisodeInput[]>();
  const episodesBySeries = new Map<string, LifecycleEpisodeInput[]>();
  if (!episodesRes.error && Array.isArray(episodesRes.data)) {
    for (const e of episodesRes.data as Array<Record<string, unknown>>) {
      const ep: LifecycleEpisodeInput = {
        id: String(e.id),
        projectId: typeof e.project_id === "string" ? e.project_id : null,
        seriesId: typeof e.series_id === "string" ? e.series_id : null,
        episodeNumber: Number(e.episode_number ?? 1),
        status: String(e.status ?? "planned"),
      };
      if (ep.projectId) {
        const list = episodesByProject.get(ep.projectId) ?? [];
        list.push(ep);
        episodesByProject.set(ep.projectId, list);
      }
      if (ep.seriesId) {
        const sList = episodesBySeries.get(ep.seriesId) ?? [];
        sList.push(ep);
        episodesBySeries.set(ep.seriesId, sList);
      }
    }
  }

  const validFinalAssetIds = new Set<string>();
  if (!assetsRes.error && Array.isArray(assetsRes.data)) {
    for (const a of assetsRes.data as Array<Record<string, unknown>>) {
      const aid = typeof a.id === "string" ? a.id : "";
      const sp = typeof a.storage_path === "string" ? a.storage_path.trim() : "";
      const bytes = Number(a.file_size_bytes ?? 0);
      if (aid && sp.length > 0 && bytes > 0 && a.storage_bucket === "exports") {
        validFinalAssetIds.add(aid);
      }
    }
  }

  const runsByProject = new Map<string, LifecycleRunInput[]>();
  if (!runsRes.error && Array.isArray(runsRes.data)) {
    for (const r of runsRes.data as Array<Record<string, unknown>>) {
      const pid = typeof r.project_id === "string" ? r.project_id : "";
      if (!pid) continue;
      const list = runsByProject.get(pid) ?? [];
      list.push({
        id: String(r.id ?? ""),
        projectId: pid,
        episodeId: typeof r.episode_id === "string" ? r.episode_id : null,
        status: String(r.status ?? ""),
        errorCode: typeof r.error_code === "string" ? r.error_code : null,
        finalVideoAssetId:
          typeof r.final_video_asset_id === "string" ? r.final_video_asset_id : null,
        completedAt: typeof r.completed_at === "string" ? r.completed_at : null,
        createdAt: String(r.created_at ?? ""),
      });
      runsByProject.set(pid, list);
    }
  }

  const items: OwnerDraftSummary[] = [];
  for (const row of projectsRes.data as Array<Record<string, unknown>>) {
    const id = String(row.id ?? "");
    const seriesId = typeof row.series_id === "string" ? row.series_id : null;
    const seriesInfo = seriesId ? seriesMetaMap.get(seriesId) ?? null : null;
    const projEps = episodesByProject.get(id) ?? [];
    const primaryEp = projEps[0] ?? null;
    const seriesEps = seriesId ? episodesBySeries.get(seriesId) ?? [] : [];
    const pkg = asObj(row.packaging);
    const draftArchived = Boolean(pkg.draftArchived);
    const trashedAt =
      typeof pkg.trashedAt === "string" && pkg.trashedAt.trim() ? pkg.trashedAt : null;

    // Single-source-of-truth lifecycle evaluation (identical rules to Dashboard counters!)
    const projectScopedTarget =
      seriesInfo && seriesEps.length <= projEps.length
        ? seriesInfo.targetEpisodes
        : projEps.length > 0
          ? projEps.length
          : 1;
    const lifecycle = evaluateProjectLifecycle({
      projectId: id,
      stage: String(row.stage ?? "create"),
      draftArchived,
      trashedAt,
      episodes: projEps,
      seriesTargetEpisodes: projectScopedTarget,
      runs: runsByProject.get(id) ?? [],
      validFinalAssetIds,
    });

    const summary = mapProjectRowToDraftSummary(row, {
      seriesTitle: seriesInfo?.title ?? null,
      episodeId: primaryEp?.id ?? null,
      episodeNumber: primaryEp?.episodeNumber ?? null,
      hasCompletedRun: lifecycle.isFullyCompleted,
      finalVideoAssetId: lifecycle.latestFinalVideoAssetId,
      latestRunCancelled: lifecycle.latestRunCancelled,
      hasActiveRun: lifecycle.hasActiveRun,
      categoryOverride: lifecycle.managementCategory,
      lifecycleStatus: lifecycle.lifecycleStatus,
      requiresAction: lifecycle.requiresAction,
      plannedEpisodesCount: lifecycle.plannedEpisodesCount,
      completedEpisodesCount: lifecycle.completedEpisodesCount,
    });

    if (!options.includeTrashed && summary.trashedAt) continue;
    if (!options.includeArchived && summary.draftArchived && !summary.trashedAt) continue;
    items.push(summary);
  }

  return items;
}

/**
 * Saves a standalone Persistent Draft in Supabase Production without starting production
 * or calling any paid AI provider ($0.00 / Rp 0).
 */
export async function createQuickOwnerDraft(
  verifiedOwnerId: string,
  input: z.infer<typeof createQuickDraftSchema>
): Promise<OwnerDraftSummary> {
  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const nowIso = new Date().toISOString();
  const snapshot = input.providerSnapshot
    ? toImmutableProjectProviderSnapshot(
        {
          videoProvider: input.providerSnapshot.videoProvider,
          videoModel: input.providerSnapshot.videoModel,
          ttsProvider: input.providerSnapshot.ttsProvider,
          ttsModel: input.providerSnapshot.ttsModel,
          voiceCloningProvider: input.providerSnapshot.voiceCloningProvider ?? null,
          voiceCloningModel: input.providerSnapshot.voiceCloningModel ?? null,
          imageProvider: input.providerSnapshot.imageProvider ?? null,
          imageModel: input.providerSnapshot.imageModel ?? null,
          llmProvider: input.providerSnapshot.llmProvider,
          llmModel: input.providerSnapshot.llmModel,
        },
        nowIso
      )
    : null;

  const { data, error } = await admin
    .from("projects")
    .insert({
      user_id: verifiedOwnerId,
      series_id: input.seriesId ?? null,
      title: input.title,
      idea_prompt:
        input.ideaPrompt.trim().length >= 5
          ? input.ideaPrompt.trim()
          : `Draft concept: ${input.title}`,
      content_type: input.contentType,
      genres: input.genres,
      platform: input.platform,
      presenter_slug: input.presenterSlug,
      dialogue_language: input.dialogueLanguage,
      aspect_ratio: input.aspectRatio,
      target_resolution: input.targetResolution,
      target_duration_seconds: input.targetDurationSeconds,
      ending_type: "complete",
      stage: "create",
      packaging: {
        synopsis: input.synopsis,
        characterConcept: input.characterConcept,
        episodeConcept: input.episodeConcept,
        voicePreferences: input.voicePreferences,
        draftNotes: input.draftNotes,
        draftVersion: 1,
        draftArchived: false,
        trashedAt: null,
        lastSavedAt: nowIso,
        ...(snapshot ? { providerConfigSnapshot: snapshot } : {}),
      },
    })
    .select("*")
    .single();

  if (error || !data) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to save persistent draft: ${sanitizeSecrets(error?.message ?? "No row")}`,
    });
  }

  return mapProjectRowToDraftSummary(data as Record<string, unknown>, {
    seriesTitle: null,
    episodeId: null,
    episodeNumber: null,
    hasCompletedRun: false,
    finalVideoAssetId: null,
    latestRunCancelled: false,
    hasActiveRun: false,
  });
}

/**
 * Updates, autosaves (with optimistic concurrency `expectedDraftVersion`), archives,
 * or moves/restores a project draft to/from Trash without changing Project ID or deleting data.
 */
export async function updateOwnerProjectDraft(
  verifiedOwnerId: string,
  input: z.infer<typeof updateProjectDraftSchema>
): Promise<OwnerDraftSummary> {
  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const { data: existing, error: fetchErr } = await admin
    .from("projects")
    .select("*")
    .eq("id", input.projectId)
    .eq("user_id", verifiedOwnerId)
    .maybeSingle();

  if (fetchErr) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to read project draft: ${sanitizeSecrets(fetchErr.message)}`,
    });
  }
  if (!existing) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Project draft not found for verified studio owner.",
    });
  }

  const currentPkg = asObj(existing.packaging);
  const currentVersion = Math.max(1, Number(currentPkg.draftVersion ?? 1));
  if (
    input.expectedDraftVersion !== undefined &&
    input.expectedDraftVersion !== currentVersion
  ) {
    throw new ProviderError({
      provider: "supabase",
      code: "TASK_NOT_READY",
      retryable: false,
      message: `Optimistic concurrency conflict: draft version in database is v${currentVersion}, expected v${input.expectedDraftVersion}. Reload latest draft to avoid losing changes.`,
    });
  }

  const nowIso = new Date().toISOString();
  const nextSnapshot = input.providerSnapshot
    ? toImmutableProjectProviderSnapshot(
        {
          videoProvider: input.providerSnapshot.videoProvider,
          videoModel: input.providerSnapshot.videoModel,
          ttsProvider: input.providerSnapshot.ttsProvider,
          ttsModel: input.providerSnapshot.ttsModel,
          voiceCloningProvider: input.providerSnapshot.voiceCloningProvider ?? null,
          voiceCloningModel: input.providerSnapshot.voiceCloningModel ?? null,
          imageProvider: input.providerSnapshot.imageProvider ?? null,
          imageModel: input.providerSnapshot.imageModel ?? null,
          llmProvider: input.providerSnapshot.llmProvider,
          llmModel: input.providerSnapshot.llmModel,
        },
        nowIso
      )
    : undefined;

  const nextPkg: Record<string, unknown> = {
    ...currentPkg,
    draftVersion: currentVersion + 1,
    lastSavedAt: nowIso,
    ...(input.synopsis !== undefined ? { synopsis: input.synopsis } : {}),
    ...(input.characterConcept !== undefined
      ? { characterConcept: input.characterConcept }
      : {}),
    ...(input.episodeConcept !== undefined
      ? { episodeConcept: input.episodeConcept }
      : {}),
    ...(input.voicePreferences !== undefined
      ? { voicePreferences: input.voicePreferences }
      : {}),
    ...(input.draftNotes !== undefined ? { draftNotes: input.draftNotes } : {}),
    ...(input.draftArchived !== undefined
      ? { draftArchived: input.draftArchived }
      : {}),
    ...(input.trashed !== undefined
      ? { trashedAt: input.trashed ? nowIso : null }
      : {}),
    ...(nextSnapshot ? { providerConfigSnapshot: nextSnapshot } : {}),
  };

  const patch: Record<string, unknown> = {
    packaging: nextPkg,
  };
  if (input.title !== undefined) patch.title = input.title;
  if (input.ideaPrompt !== undefined) patch.idea_prompt = input.ideaPrompt;
  if (input.genres !== undefined) patch.genres = input.genres;
  if (input.contentType !== undefined) patch.content_type = input.contentType;
  if (input.platform !== undefined) patch.platform = input.platform;
  if (input.presenterSlug !== undefined) patch.presenter_slug = input.presenterSlug;
  if (input.dialogueLanguage !== undefined) {
    patch.dialogue_language = input.dialogueLanguage;
  }
  if (input.aspectRatio !== undefined) patch.aspect_ratio = input.aspectRatio;
  if (input.targetResolution !== undefined) {
    patch.target_resolution = input.targetResolution;
  }
  if (input.targetDurationSeconds !== undefined) {
    patch.target_duration_seconds = input.targetDurationSeconds;
  }

  const { data: updated, error: updateErr } = await admin
    .from("projects")
    .update(patch)
    .eq("id", input.projectId)
    .eq("user_id", verifiedOwnerId)
    .select("*")
    .single();

  if (updateErr || !updated) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to update project draft: ${sanitizeSecrets(updateErr?.message ?? "No row returned")}`,
    });
  }

  return mapProjectRowToDraftSummary(updated as Record<string, unknown>, {
    seriesTitle: null,
    episodeId: null,
    episodeNumber: null,
    hasCompletedRun: false,
    finalVideoAssetId: null,
    latestRunCancelled: false,
    hasActiveRun: false,
  });
}

/**
 * Permanent Delete from Trash (Section 9):
 * - Requires explicit `confirmPermanentDelete: true` AND exact `confirmTitle` match.
 * - Requires the draft to ALREADY be in Trash (`packaging.trashedAt` non-null).
 * - STRICTLY refuses deleting any project that has a `completed` production_run or
 *   final/exported video_assets (completed production history & final videos are preserved!).
 */
export async function permanentlyDeleteTrashedDraft(
  verifiedOwnerId: string,
  input: z.infer<typeof permanentDeleteProjectDraftSchema>
): Promise<{ deletedProjectId: string }> {
  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const { data: existing, error: fetchErr } = await admin
    .from("projects")
    .select("id, title, stage, packaging")
    .eq("id", input.projectId)
    .eq("user_id", verifiedOwnerId)
    .maybeSingle();

  if (fetchErr || !existing) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Project draft not found for verified studio owner.",
    });
  }

  const pkg = asObj(existing.packaging);
  const trashedAt = typeof pkg.trashedAt === "string" ? pkg.trashedAt : null;
  if (!trashedAt) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Permanent delete requires moving the draft to Trash first (`trashed: true`).",
    });
  }

  const actualTitle = String(existing.title ?? "").trim();
  if (input.confirmTitle.trim() !== actualTitle) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Confirmation title does not match the exact draft title. Permanent delete aborted.",
    });
  }

  const [completedRunsRes, videoAssetsRes] = await Promise.all([
    admin
      .from("production_runs")
      .select("id")
      .eq("project_id", input.projectId)
      .eq("user_id", verifiedOwnerId)
      .limit(1),
    admin
      .from("video_assets")
      .select("id")
      .eq("project_id", input.projectId)
      .eq("user_id", verifiedOwnerId)
      .limit(1),
  ]);

  if (
    existing.stage === "completed" ||
    (Array.isArray(completedRunsRes.data) && completedRunsRes.data.length > 0) ||
    (Array.isArray(videoAssetsRes.data) && videoAssetsRes.data.length > 0)
  ) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNSUPPORTED_CAPABILITY",
      retryable: false,
      message:
        "Final Video & Production History Preservation: projects with production runs or generated video assets cannot be permanently deleted. Restore or keep in Archive instead.",
    });
  }

  const { error: delErr } = await admin
    .from("projects")
    .delete()
    .eq("id", input.projectId)
    .eq("user_id", verifiedOwnerId);

  if (delErr) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to permanently delete trashed draft: ${sanitizeSecrets(delErr.message)}`,
    });
  }

  return { deletedProjectId: input.projectId };
}

function mapSeriesWithBible(
  row: Record<string, unknown>,
  episodes: StudioEpisodeItem[]
): StudioSeriesWithEpisodes {
  const bible = asObj(row.continuity_bible);
  const presenterSlug =
    row.presenter_slug === "neoz" ||
    row.presenter_slug === "vara" ||
    row.presenter_slug === "yuji"
      ? row.presenter_slug
      : null;
  return {
    id: String(row.id ?? ""),
    title: String(row.title ?? ""),
    synopsis: typeof bible.synopsis === "string" ? bible.synopsis : "",
    visualIdentity:
      typeof bible.visualIdentity === "string" ? bible.visualIdentity : "",
    voiceBibleNotes:
      typeof bible.voiceBibleNotes === "string" ? bible.voiceBibleNotes : "",
    contentType:
      row.content_type === "informational" ? "informational" : "entertainment",
    platform:
      row.platform === "tiktok" || row.platform === "short"
        ? row.platform
        : "youtube",
    genres: Array.isArray(row.genres) ? row.genres.map(String) : [],
    targetEpisodes: Math.max(1, Number(row.target_episodes ?? 1)),
    completedEpisodes: Math.max(0, Number(row.completed_episodes ?? 0)),
    endingType: row.ending_type === "open" ? "open" : "complete",
    presenterSlug,
    dialogueLanguage: row.dialogue_language === "en" ? "en" : "id",
    aspectRatio: row.aspect_ratio === "9:16" ? "9:16" : "16:9",
    targetResolution: row.target_resolution === "720p" ? "720p" : "1080p",
    status:
      row.status === "active" ||
      row.status === "completed" ||
      row.status === "archived"
        ? row.status
        : "draft",
    continuityNotes: typeof bible.notes === "string" ? bible.notes : "",
    trashedAt:
      typeof bible.trashedAt === "string" && bible.trashedAt.trim()
        ? bible.trashedAt
        : null,
    trashedPreviousStatus:
      typeof bible.trashedPreviousStatus === "string" && bible.trashedPreviousStatus.trim()
        ? bible.trashedPreviousStatus
        : null,
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
    episodes,
  };
}

export async function listOwnerSeriesWithEpisodes(
  verifiedOwnerId: string,
  options: { includeTrashed?: boolean } = {}
): Promise<StudioSeriesWithEpisodes[]> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return [];

  const [seriesRes, episodesRes] = await Promise.all([
    supabase
      .from("series")
      .select(
        "id, title, content_type, platform, genres, target_episodes, completed_episodes, ending_type, presenter_slug, dialogue_language, aspect_ratio, target_resolution, continuity_bible, status, created_at, updated_at"
      )
      .eq("user_id", verifiedOwnerId)
      .order("updated_at", { ascending: false }),
    supabase
      .from("episodes")
      .select(
        "id, series_id, project_id, episode_number, title, synopsis, target_duration_seconds, continuity_summary, status, created_at, updated_at"
      )
      .eq("user_id", verifiedOwnerId)
      .order("episode_number", { ascending: true }),
  ]);

  if (seriesRes.error || !Array.isArray(seriesRes.data)) return [];

  const episodesBySeries = new Map<string, StudioEpisodeItem[]>();
  if (!episodesRes.error && Array.isArray(episodesRes.data)) {
    for (const raw of episodesRes.data as Array<Record<string, unknown>>) {
      const seriesId = String(raw.series_id ?? "");
      const item: StudioEpisodeItem = {
        id: String(raw.id ?? ""),
        seriesId,
        projectId: typeof raw.project_id === "string" ? raw.project_id : null,
        episodeNumber: Math.max(1, Number(raw.episode_number ?? 1)),
        title: String(raw.title ?? ""),
        synopsis: String(raw.synopsis ?? ""),
        targetDurationSeconds: Math.max(
          1,
          Number(raw.target_duration_seconds ?? 60)
        ),
        continuitySummary: String(raw.continuity_summary ?? ""),
        status:
          raw.status === "scripting" ||
          raw.status === "planning" ||
          raw.status === "ready" ||
          raw.status === "producing" ||
          raw.status === "completed" ||
          raw.status === "failed"
            ? raw.status
            : "planned",
        createdAt: String(raw.created_at ?? ""),
        updatedAt: String(raw.updated_at ?? ""),
      };
      const list = episodesBySeries.get(seriesId) ?? [];
      list.push(item);
      episodesBySeries.set(seriesId, list);
    }
  }

  const mapped = (seriesRes.data as Array<Record<string, unknown>>).map((row) =>
    mapSeriesWithBible(row, episodesBySeries.get(String(row.id ?? "")) ?? [])
  );
  if (options.includeTrashed) return mapped;
  return mapped.filter((s) => !s.trashedAt);
}

export async function createOwnerSeries(
  verifiedOwnerId: string,
  input: z.infer<typeof createSeriesSchema>
): Promise<StudioSeriesWithEpisodes> {
  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const { data, error } = await admin
    .from("series")
    .insert({
      user_id: verifiedOwnerId,
      title: input.title,
      content_type: input.contentType,
      platform: input.platform,
      genres: input.genres,
      target_episodes: input.targetEpisodes,
      completed_episodes: 0,
      ending_type: input.endingType,
      presenter_slug: input.presenterSlug,
      dialogue_language: input.dialogueLanguage,
      aspect_ratio: input.aspectRatio,
      target_resolution: input.targetResolution,
      continuity_bible: {
        ...(input.continuityNotes ? { notes: input.continuityNotes } : {}),
        ...(input.synopsis ? { synopsis: input.synopsis } : {}),
        ...(input.visualIdentity ? { visualIdentity: input.visualIdentity } : {}),
        ...(input.voiceBibleNotes ? { voiceBibleNotes: input.voiceBibleNotes } : {}),
      },
      status: input.status,
    })
    .select("*")
    .single();

  if (error || !data) {
    if (isUniqueViolation(error)) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message:
          "Aturan 1 active series sedang berlaku: sudah ada series berstatus 'active'. Selesaikan atau ubah status series aktif tersebut sebelum mengaktifkan series baru, atau buat sebagai 'draft'.",
      });
    }
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to create series: ${sanitizeSecrets(error?.message ?? "No row returned")}`,
    });
  }

  return mapSeriesWithBible(data as Record<string, unknown>, []);
}

export async function updateOwnerSeries(
  verifiedOwnerId: string,
  input: z.infer<typeof updateSeriesSchema>
): Promise<StudioSeriesWithEpisodes> {
  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const { data: existing, error: fetchErr } = await admin
    .from("series")
    .select("*")
    .eq("id", input.seriesId)
    .eq("user_id", verifiedOwnerId)
    .maybeSingle();

  if (fetchErr || !existing) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Series not found for verified studio owner.",
    });
  }

  if (
    existing.platform === "tiktok" &&
    input.targetEpisodes !== undefined &&
    input.targetEpisodes > 5
  ) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "TikTok series allows a maximum of 5 episodes.",
    });
  }

  const patch: Record<string, unknown> = {};
  if (input.title !== undefined) patch.title = input.title;
  if (input.status !== undefined) patch.status = input.status;
  if (input.targetEpisodes !== undefined) {
    patch.target_episodes = input.targetEpisodes;
  }
  if (input.completedEpisodes !== undefined) {
    patch.completed_episodes = input.completedEpisodes;
  }
  if (input.endingType !== undefined) patch.ending_type = input.endingType;
  if (input.genres !== undefined) patch.genres = input.genres;
  if (
    input.continuityNotes !== undefined ||
    input.synopsis !== undefined ||
    input.visualIdentity !== undefined ||
    input.voiceBibleNotes !== undefined ||
    input.restoreFromTrash !== undefined
  ) {
    const nextBible: Record<string, unknown> = {
      ...asObj(existing.continuity_bible),
      ...(input.continuityNotes !== undefined ? { notes: input.continuityNotes } : {}),
      ...(input.synopsis !== undefined ? { synopsis: input.synopsis } : {}),
      ...(input.visualIdentity !== undefined
        ? { visualIdentity: input.visualIdentity }
        : {}),
      ...(input.voiceBibleNotes !== undefined
        ? { voiceBibleNotes: input.voiceBibleNotes }
        : {}),
    };
    if (input.restoreFromTrash) {
      const prevStatus =
        typeof nextBible.trashedPreviousStatus === "string"
          ? nextBible.trashedPreviousStatus
          : "draft";
      nextBible.trashedAt = null;
      nextBible.trashedPreviousStatus = null;
      if (input.status === undefined) {
        // Restore safely to `completed` if it was completed, else `draft` (never collides with 1-active-series index)
        patch.status = prevStatus === "completed" ? "completed" : "draft";
      }
    }
    patch.continuity_bible = nextBible;
  }

  const { data: updated, error: updateErr } = await admin
    .from("series")
    .update(patch)
    .eq("id", input.seriesId)
    .eq("user_id", verifiedOwnerId)
    .select("*")
    .single();

  if (updateErr || !updated) {
    if (isUniqueViolation(updateErr)) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message:
          "Sudah ada series lain yang berstatus 'active'. Ubah status series aktif sebelumnya menjadi 'completed', 'draft', atau 'archived' terlebih dahulu.",
      });
    }
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to update series: ${sanitizeSecrets(updateErr?.message ?? "No row returned")}`,
    });
  }

  const all = await listOwnerSeriesWithEpisodes(verifiedOwnerId);
  const found = all.find((s) => s.id === input.seriesId);
  if (found) return found;

  return mapSeriesWithBible(updated as Record<string, unknown>, []);
}

export async function createOwnerEpisode(
  verifiedOwnerId: string,
  input: z.infer<typeof createEpisodeSchema>
): Promise<{ episode: StudioEpisodeItem; projectId: string | null }> {
  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const { data: series, error: seriesErr } = await admin
    .from("series")
    .select("*")
    .eq("id", input.seriesId)
    .eq("user_id", verifiedOwnerId)
    .maybeSingle();

  if (seriesErr || !series) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Target series not found for verified studio owner.",
    });
  }

  const { data: existingEps } = await admin
    .from("episodes")
    .select("episode_number")
    .eq("series_id", input.seriesId)
    .eq("user_id", verifiedOwnerId)
    .order("episode_number", { ascending: false })
    .limit(1);

  const highestNum =
    Array.isArray(existingEps) && existingEps[0]
      ? Number(existingEps[0].episode_number ?? 0)
      : 0;
  const episodeNumber = input.episodeNumber ?? highestNum + 1;

  if (series.platform === "tiktok" && episodeNumber > 5) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "TikTok series is capped at 5 episodes maximum.",
    });
  }

  let linkedProjectId: string | null = null;
  if (input.createLinkedDraftProject) {
    const presenterSlug =
      series.presenter_slug === "neoz" ||
      series.presenter_slug === "vara" ||
      series.presenter_slug === "yuji"
        ? series.presenter_slug
        : "neoz";

    const { data: project, error: projErr } = await admin
      .from("projects")
      .insert({
        user_id: verifiedOwnerId,
        series_id: input.seriesId,
        title: `${String(series.title)} — Ep ${episodeNumber}: ${input.title}`,
        idea_prompt:
          input.synopsis.trim().length >= 5
            ? input.synopsis.trim()
            : `Episode ${episodeNumber} of ${String(series.title)}: ${input.title}`,
        content_type:
          series.content_type === "informational" ? "informational" : "entertainment",
        genres: Array.isArray(series.genres) ? series.genres : [],
        platform:
          series.platform === "tiktok" || series.platform === "short"
            ? series.platform
            : "youtube",
        presenter_slug: presenterSlug,
        dialogue_language: series.dialogue_language === "en" ? "en" : "id",
        aspect_ratio: series.aspect_ratio === "9:16" ? "9:16" : "16:9",
        target_resolution: series.target_resolution === "720p" ? "720p" : "1080p",
        target_duration_seconds: input.targetDurationSeconds,
        ending_type: series.ending_type === "open" ? "open" : "complete",
        stage: "create",
        packaging: {
          synopsis: input.synopsis,
          draftVersion: 1,
          lastSavedAt: new Date().toISOString(),
          draftArchived: false,
          trashedAt: null,
          draftNotes: input.continuitySummary,
        },
      })
      .select("id")
      .single();

    if (projErr || !project) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to create linked draft project for episode: ${sanitizeSecrets(projErr?.message ?? "No row")}`,
      });
    }
    linkedProjectId = String(project.id);
  }

  const { data: ep, error: epErr } = await admin
    .from("episodes")
    .insert({
      user_id: verifiedOwnerId,
      series_id: input.seriesId,
      project_id: linkedProjectId,
      episode_number: episodeNumber,
      title: input.title,
      synopsis: input.synopsis,
      target_duration_seconds: input.targetDurationSeconds,
      continuity_summary: input.continuitySummary,
      status: "planned",
    })
    .select("*")
    .single();

  if (epErr || !ep) {
    if (isUniqueViolation(epErr)) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Episode #${episodeNumber} already exists in this series.`,
      });
    }
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to create episode: ${sanitizeSecrets(epErr?.message ?? "No row")}`,
    });
  }

  const row = ep as Record<string, unknown>;
  return {
    episode: {
      id: String(row.id ?? ""),
      seriesId: String(row.series_id ?? input.seriesId),
      projectId: typeof row.project_id === "string" ? row.project_id : null,
      episodeNumber: Math.max(1, Number(row.episode_number ?? episodeNumber)),
      title: String(row.title ?? input.title),
      synopsis: String(row.synopsis ?? ""),
      targetDurationSeconds: Math.max(
        1,
        Number(row.target_duration_seconds ?? input.targetDurationSeconds)
      ),
      continuitySummary: String(row.continuity_summary ?? ""),
      status: "planned",
      createdAt: String(row.created_at ?? ""),
      updatedAt: String(row.updated_at ?? ""),
    },
    projectId: linkedProjectId,
  };
}

/**
 * Updates an episode independently — cancelling or marking an episode `failed`
 * NEVER deletes or mutates its parent series.
 */
export async function updateOwnerEpisode(
  verifiedOwnerId: string,
  input: z.infer<typeof updateEpisodeSchema>
): Promise<StudioEpisodeItem> {
  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const patch: Record<string, unknown> = {};
  if (input.title !== undefined) patch.title = input.title;
  if (input.synopsis !== undefined) patch.synopsis = input.synopsis;
  if (input.targetDurationSeconds !== undefined) {
    patch.target_duration_seconds = input.targetDurationSeconds;
  }
  if (input.continuitySummary !== undefined) {
    patch.continuity_summary = input.continuitySummary;
  }
  if (input.status !== undefined) patch.status = input.status;

  const { data, error } = await admin
    .from("episodes")
    .update(patch)
    .eq("id", input.episodeId)
    .eq("user_id", verifiedOwnerId)
    .select("*")
    .maybeSingle();

  if (error) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to update episode: ${sanitizeSecrets(error.message)}`,
    });
  }
  if (!data) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Episode not found for verified studio owner.",
    });
  }

  const row = data as Record<string, unknown>;
  return {
    id: String(row.id ?? ""),
    seriesId: String(row.series_id ?? ""),
    projectId: typeof row.project_id === "string" ? row.project_id : null,
    episodeNumber: Math.max(1, Number(row.episode_number ?? 1)),
    title: String(row.title ?? ""),
    synopsis: String(row.synopsis ?? ""),
    targetDurationSeconds: Math.max(1, Number(row.target_duration_seconds ?? 60)),
    continuitySummary: String(row.continuity_summary ?? ""),
    status:
      row.status === "scripting" ||
      row.status === "planning" ||
      row.status === "ready" ||
      row.status === "producing" ||
      row.status === "completed" ||
      row.status === "failed"
        ? row.status
        : "planned",
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
  };
}

/**
 * Inspects exact impact BEFORE soft-deleting a series: counts episodes, projects,
 * completed videos, active processing runs/jobs, audio assets, and subtitle assets.
 * Never mutates data.
 */
export async function getSeriesDeletionImpact(
  verifiedOwnerId: string,
  seriesId: string,
  adminOverride?: NonNullable<ReturnType<typeof createSupabaseAdminClient>>
): Promise<SeriesDeletionImpactSummary> {
  const admin = adminOverride ?? createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const { data: seriesRow, error: seriesErr } = await admin
    .from("series")
    .select("id, title, status")
    .eq("user_id", verifiedOwnerId)
    .eq("id", seriesId)
    .maybeSingle();

  if (seriesErr || !seriesRow) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Serial tidak ditemukan untuk akun owner ini.",
    });
  }

  const [episodesRes, projectsRes] = await Promise.all([
    admin
      .from("episodes")
      .select("id, project_id, status")
      .eq("user_id", verifiedOwnerId)
      .eq("series_id", seriesId),
    admin
      .from("projects")
      .select("id, stage")
      .eq("user_id", verifiedOwnerId)
      .eq("series_id", seriesId),
  ]);

  const episodes = (Array.isArray(episodesRes.data) ? episodesRes.data : []) as Array<
    Record<string, unknown>
  >;
  const projects = (Array.isArray(projectsRes.data) ? projectsRes.data : []) as Array<
    Record<string, unknown>
  >;

  const projectIdSet = new Set<string>();
  for (const p of projects) {
    if (typeof p.id === "string" && p.id) projectIdSet.add(p.id);
  }
  for (const ep of episodes) {
    if (typeof ep.project_id === "string" && ep.project_id) projectIdSet.add(ep.project_id);
  }
  const projectIds = [...projectIdSet];

  let completedVideoCount = 0;
  let activeProcessingCount = 0;
  let audioAssetCount = 0;
  let subtitleAssetCount = 0;

  if (projectIds.length > 0) {
    const [runsRes, jobsRes, videoAssetsRes, audioAssetsRes, subtitleAssetsRes] = await Promise.all([
      admin
        .from("production_runs")
        .select("id, status, final_video_asset_id")
        .eq("user_id", verifiedOwnerId)
        .in("project_id", projectIds),
      admin
        .from("production_jobs")
        .select("id, status")
        .eq("user_id", verifiedOwnerId)
        .in("project_id", projectIds)
        .in("status", ["queued", "processing", "retrying", "needs_reconciliation"]),
      admin
        .from("video_assets")
        .select("id, asset_type, storage_bucket, file_size_bytes")
        .eq("user_id", verifiedOwnerId)
        .in("project_id", projectIds)
        .eq("storage_bucket", "exports")
        .in("asset_type", ["assembled_episode", "teaser_clip", "short_export"]),
      admin
        .from("audio_assets")
        .select("id")
        .eq("user_id", verifiedOwnerId)
        .in("project_id", projectIds),
      admin
        .from("subtitle_assets")
        .select("id")
        .eq("user_id", verifiedOwnerId)
        .in("project_id", projectIds),
    ]);

    const activeRunStatuses = new Set(["queued", "processing", "retrying", "needs_reconciliation"]);
    const runs = (Array.isArray(runsRes.data) ? runsRes.data : []) as Array<
      Record<string, unknown>
    >;
    const activeRuns = runs.filter((r) =>
      activeRunStatuses.has(String(r.status ?? "").trim().toLowerCase())
    ).length;
    const activeJobs = Array.isArray(jobsRes.data) ? jobsRes.data.length : 0;
    activeProcessingCount = Math.max(activeRuns, activeJobs);

    const exports = (Array.isArray(videoAssetsRes.data) ? videoAssetsRes.data : []) as Array<
      Record<string, unknown>
    >;
    completedVideoCount = exports.filter((a) => Number(a.file_size_bytes ?? 0) > 0).length;
    audioAssetCount = Array.isArray(audioAssetsRes.data) ? audioAssetsRes.data.length : 0;
    subtitleAssetCount = Array.isArray(subtitleAssetsRes.data) ? subtitleAssetsRes.data.length : 0;
  }

  const canSoftDelete = activeProcessingCount === 0;
  const blockingReason = canSoftDelete
    ? null
    : `Serial ini memiliki ${activeProcessingCount} proses produksi yang sedang berjalan. Selesaikan atau batalkan proses tersebut terlebih dahulu sebelum memindahkan serial ke Trash.`;

  return {
    seriesId,
    seriesTitle: String((seriesRow as Record<string, unknown>).title ?? ""),
    status: String((seriesRow as Record<string, unknown>).status ?? "draft"),
    episodeCount: episodes.length,
    projectCount: projectIds.length,
    completedVideoCount,
    activeProcessingCount,
    audioAssetCount,
    subtitleAssetCount,
    canSoftDelete,
    blockingReason,
    retentionPolicyNotice:
      "Soft-delete (Trash): memindahkan serial ke Trash mengarsipkan serial tanpa melakukan hard-delete otomatis. File video final, audio, subtitle, dan referensi maskot bersama tetap aman di Storage & database, dan serial dapat dipulihkan kapan saja dari tab Trash.",
  };
}

/**
 * Safely moves a series to Trash (soft-delete ONLY — ZERO automatic hard-delete).
 *
 * Guarantees:
 *   - Requires exact series title confirmation (`confirmDelete: true`, `confirmSeriesTitle`).
 *   - Strictly blocks deletion (HTTP 409) if any episode/project in the series is actively processing!
 *   - Preserves all database relations, episodes, final videos, audio, subtitles, and shared references!
 *   - Restorable anytime via `PATCH /api/studio/series` (`restoreFromTrash: true`).
 */
export async function trashOwnerSeries(
  verifiedOwnerId: string,
  input: z.infer<typeof softDeleteSeriesSchema>,
  adminOverride?: NonNullable<ReturnType<typeof createSupabaseAdminClient>>
): Promise<{
  seriesId: string;
  trashedAt: string;
  impact: SeriesDeletionImpactSummary;
  storageFilesPreserved: true;
  hardDeleted: false;
}> {
  const admin = adminOverride ?? createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const impact = await getSeriesDeletionImpact(verifiedOwnerId, input.seriesId, admin);
  if (input.confirmSeriesTitle.trim() !== impact.seriesTitle.trim()) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Judul konfirmasi tidak cocok dengan judul serial. Penghapusan dibatalkan.",
    });
  }

  if (!impact.canSoftDelete) {
    throw new ProviderError({
      provider: "supabase",
      code: "TASK_NOT_READY",
      retryable: false,
      message:
        impact.blockingReason ??
        "Serial memiliki produksi aktif dan tidak dapat dipindahkan ke Trash.",
    });
  }

  const { data: existing, error: readErr } = await admin
    .from("series")
    .select("id, status, continuity_bible")
    .eq("user_id", verifiedOwnerId)
    .eq("id", input.seriesId)
    .maybeSingle();

  if (readErr || !existing) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Serial tidak ditemukan untuk akun owner ini.",
    });
  }

  const nowIso = new Date().toISOString();
  const nextBible = {
    ...asObj((existing as Record<string, unknown>).continuity_bible),
    trashedAt: nowIso,
    trashedPreviousStatus: String((existing as Record<string, unknown>).status ?? "draft"),
    trashedImpactSnapshot: {
      episodeCount: impact.episodeCount,
      projectCount: impact.projectCount,
      completedVideoCount: impact.completedVideoCount,
      audioAssetCount: impact.audioAssetCount,
      subtitleAssetCount: impact.subtitleAssetCount,
    },
  };

  const { error: updateErr } = await admin
    .from("series")
    .update({
      status: "archived",
      continuity_bible: nextBible,
    })
    .eq("user_id", verifiedOwnerId)
    .eq("id", input.seriesId);

  if (updateErr) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Gagal memindahkan serial ke Trash: ${sanitizeSecrets(updateErr.message)}`,
    });
  }

  return {
    seriesId: input.seriesId,
    trashedAt: nowIso,
    impact,
    storageFilesPreserved: true,
    hardDeleted: false,
  };
}
