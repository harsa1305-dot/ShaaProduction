import { z } from "zod";
import { sanitizeSecrets } from "@/lib/env";
import { ProviderError } from "@/lib/providers/errors";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

export interface OwnerDraftSummary {
  id: string;
  seriesId: string | null;
  seriesTitle: string | null;
  episodeId: string | null;
  episodeNumber: number | null;
  title: string;
  ideaPrompt: string;
  contentType: "entertainment" | "informational";
  platform: "youtube" | "tiktok" | "short" | "youtube_teaser";
  dialogueLanguage: "id" | "en";
  aspectRatio: "16:9" | "9:16";
  targetResolution: "720p" | "1080p";
  targetDurationSeconds: number;
  stage: string;
  draftArchived: boolean;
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
  status: "planned" | "scripting" | "planning" | "ready" | "producing" | "completed" | "failed";
  createdAt: string;
  updatedAt: string;
}

export interface StudioSeriesWithEpisodes {
  id: string;
  title: string;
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
  createdAt: string;
  updatedAt: string;
  episodes: StudioEpisodeItem[];
}

export const updateProjectDraftSchema = z
  .object({
    projectId: z.string().uuid(),
    title: z.string().trim().min(2).max(160).optional(),
    ideaPrompt: z.string().trim().min(5).max(5000).optional(),
    dialogueLanguage: z.enum(["id", "en"]).optional(),
    aspectRatio: z.enum(["16:9", "9:16"]).optional(),
    targetResolution: z.enum(["720p", "1080p"]).optional(),
    targetDurationSeconds: z.number().int().min(12).max(900).optional(),
    draftNotes: z.string().max(2000).optional(),
    draftArchived: z.boolean().optional(),
  })
  .strict();

export const createSeriesSchema = z
  .object({
    title: z.string().trim().min(2).max(160),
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
    status: z.enum(["draft", "active", "completed", "archived"]).optional(),
    targetEpisodes: z.number().int().min(1).max(100).optional(),
    completedEpisodes: z.number().int().min(0).max(100).optional(),
    endingType: z.enum(["complete", "open"]).optional(),
    genres: z.array(z.string().trim().min(1).max(40)).max(6).optional(),
    continuityNotes: z.string().max(4000).optional(),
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
      .enum(["planned", "scripting", "planning", "ready", "producing", "completed", "failed"])
      .optional(),
  })
  .strict();

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function resolveResumeUrl(projectId: string, stage: string): string {
  if (stage === "production_plan" || stage === "approval_2" || stage === "producing" || stage === "completed") {
    return `/production?project=${encodeURIComponent(projectId)}`;
  }
  return `/review?project=${encodeURIComponent(projectId)}`;
}

function isUniqueViolation(err: { code?: unknown; message?: unknown } | null): boolean {
  if (!err) return false;
  return String(err.code ?? "") === "23505" || /duplicate key|unique constraint/i.test(String(err.message ?? ""));
}

/**
 * Lists all owner projects & persistent drafts (sorted by most recently updated).
 * Uses authenticated SELECT-only RLS queries; NEVER deletes or mutates data.
 */
export async function listOwnerProjectDrafts(
  verifiedOwnerId: string,
  options: { includeArchived?: boolean } = {}
): Promise<OwnerDraftSummary[]> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return [];

  const [projectsRes, seriesRes, episodesRes] = await Promise.all([
    supabase
      .from("projects")
      .select(
        "id, series_id, title, idea_prompt, content_type, platform, dialogue_language, aspect_ratio, target_resolution, target_duration_seconds, stage, packaging, created_at, updated_at"
      )
      .eq("user_id", verifiedOwnerId)
      .order("updated_at", { ascending: false })
      .limit(100),
    supabase
      .from("series")
      .select("id, title")
      .eq("user_id", verifiedOwnerId),
    supabase
      .from("episodes")
      .select("id, project_id, episode_number")
      .eq("user_id", verifiedOwnerId),
  ]);

  if (projectsRes.error || !Array.isArray(projectsRes.data)) {
    return [];
  }

  const seriesTitleMap = new Map<string, string>();
  if (!seriesRes.error && Array.isArray(seriesRes.data)) {
    for (const s of seriesRes.data) {
      seriesTitleMap.set(String(s.id), String(s.title ?? ""));
    }
  }

  const epByProject = new Map<string, { id: string; episodeNumber: number }>();
  if (!episodesRes.error && Array.isArray(episodesRes.data)) {
    for (const e of episodesRes.data) {
      if (typeof e.project_id === "string") {
        epByProject.set(e.project_id, {
          id: String(e.id),
          episodeNumber: Number(e.episode_number ?? 1),
        });
      }
    }
  }

  const items: OwnerDraftSummary[] = [];
  for (const row of projectsRes.data as Array<Record<string, unknown>>) {
    const id = String(row.id ?? "");
    const pkg = asObj(row.packaging);
    const draftArchived = Boolean(pkg.draftArchived);
    if (!options.includeArchived && draftArchived) continue;

    const seriesId = typeof row.series_id === "string" ? row.series_id : null;
    const ep = epByProject.get(id);
    const stage = String(row.stage ?? "create");
    const updatedAt = String(row.updated_at ?? new Date().toISOString());

    items.push({
      id,
      seriesId,
      seriesTitle: seriesId ? seriesTitleMap.get(seriesId) ?? null : null,
      episodeId: ep?.id ?? null,
      episodeNumber: ep?.episodeNumber ?? null,
      title: String(row.title ?? ""),
      ideaPrompt: String(row.idea_prompt ?? ""),
      contentType: row.content_type === "informational" ? "informational" : "entertainment",
      platform:
        row.platform === "tiktok" ||
        row.platform === "short" ||
        row.platform === "youtube_teaser"
          ? row.platform
          : "youtube",
      dialogueLanguage: row.dialogue_language === "en" ? "en" : "id",
      aspectRatio: row.aspect_ratio === "9:16" ? "9:16" : "16:9",
      targetResolution: row.target_resolution === "720p" ? "720p" : "1080p",
      targetDurationSeconds: Number(row.target_duration_seconds ?? 60),
      stage,
      draftArchived,
      draftNotes: typeof pkg.draftNotes === "string" ? pkg.draftNotes : "",
      lastSavedAt: typeof pkg.lastSavedAt === "string" ? pkg.lastSavedAt : updatedAt,
      createdAt: String(row.created_at ?? updatedAt),
      updatedAt,
      resumeUrl: resolveResumeUrl(id, stage),
    });
  }

  return items;
}

/**
 * Updates or soft-archives an existing project draft without ever deleting DB records.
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
  const nowIso = new Date().toISOString();
  const nextPkg: Record<string, unknown> = {
    ...currentPkg,
    lastSavedAt: nowIso,
    ...(input.draftNotes !== undefined ? { draftNotes: input.draftNotes } : {}),
    ...(input.draftArchived !== undefined ? { draftArchived: input.draftArchived } : {}),
  };

  const patch: Record<string, unknown> = {
    packaging: nextPkg,
  };
  if (input.title !== undefined) patch.title = input.title;
  if (input.ideaPrompt !== undefined) patch.idea_prompt = input.ideaPrompt;
  if (input.dialogueLanguage !== undefined) patch.dialogue_language = input.dialogueLanguage;
  if (input.aspectRatio !== undefined) patch.aspect_ratio = input.aspectRatio;
  if (input.targetResolution !== undefined) patch.target_resolution = input.targetResolution;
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

  const row = updated as Record<string, unknown>;
  const pkg = asObj(row.packaging);
  const stage = String(row.stage ?? "create");
  const id = String(row.id ?? input.projectId);
  return {
    id,
    seriesId: typeof row.series_id === "string" ? row.series_id : null,
    seriesTitle: null,
    episodeId: null,
    episodeNumber: null,
    title: String(row.title ?? ""),
    ideaPrompt: String(row.idea_prompt ?? ""),
    contentType: row.content_type === "informational" ? "informational" : "entertainment",
    platform:
      row.platform === "tiktok" ||
      row.platform === "short" ||
      row.platform === "youtube_teaser"
        ? row.platform
        : "youtube",
    dialogueLanguage: row.dialogue_language === "en" ? "en" : "id",
    aspectRatio: row.aspect_ratio === "9:16" ? "9:16" : "16:9",
    targetResolution: row.target_resolution === "720p" ? "720p" : "1080p",
    targetDurationSeconds: Number(row.target_duration_seconds ?? 60),
    stage,
    draftArchived: Boolean(pkg.draftArchived),
    draftNotes: typeof pkg.draftNotes === "string" ? pkg.draftNotes : "",
    lastSavedAt: typeof pkg.lastSavedAt === "string" ? pkg.lastSavedAt : nowIso,
    createdAt: String(row.created_at ?? nowIso),
    updatedAt: String(row.updated_at ?? nowIso),
    resumeUrl: resolveResumeUrl(id, stage),
  };
}

/**
 * Lists all owner series together with their ordered episodes.
 */
export async function listOwnerSeriesWithEpisodes(
  verifiedOwnerId: string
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
        targetDurationSeconds: Math.max(1, Number(raw.target_duration_seconds ?? 60)),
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

  return (seriesRes.data as Array<Record<string, unknown>>).map((row) => {
    const id = String(row.id ?? "");
    const bible = asObj(row.continuity_bible);
    const presenterSlug =
      row.presenter_slug === "neoz" ||
      row.presenter_slug === "vara" ||
      row.presenter_slug === "yuji"
        ? row.presenter_slug
        : null;
    return {
      id,
      title: String(row.title ?? ""),
      contentType: row.content_type === "informational" ? "informational" : "entertainment",
      platform:
        row.platform === "tiktok" || row.platform === "short" ? row.platform : "youtube",
      genres: Array.isArray(row.genres) ? row.genres.map(String) : [],
      targetEpisodes: Math.max(1, Number(row.target_episodes ?? 1)),
      completedEpisodes: Math.max(0, Number(row.completed_episodes ?? 0)),
      endingType: row.ending_type === "open" ? "open" : "complete",
      presenterSlug,
      dialogueLanguage: row.dialogue_language === "en" ? "en" : "id",
      aspectRatio: row.aspect_ratio === "9:16" ? "9:16" : "16:9",
      targetResolution: row.target_resolution === "720p" ? "720p" : "1080p",
      status:
        row.status === "active" || row.status === "completed" || row.status === "archived"
          ? row.status
          : "draft",
      continuityNotes: typeof bible.notes === "string" ? bible.notes : "",
      createdAt: String(row.created_at ?? ""),
      updatedAt: String(row.updated_at ?? ""),
      episodes: episodesBySeries.get(id) ?? [],
    };
  });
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
      continuity_bible: input.continuityNotes ? { notes: input.continuityNotes } : {},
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

  const row = data as Record<string, unknown>;
  const bible = asObj(row.continuity_bible);
  return {
    id: String(row.id ?? ""),
    title: String(row.title ?? ""),
    contentType: row.content_type === "informational" ? "informational" : "entertainment",
    platform:
      row.platform === "tiktok" || row.platform === "short" ? row.platform : "youtube",
    genres: Array.isArray(row.genres) ? row.genres.map(String) : [],
    targetEpisodes: Math.max(1, Number(row.target_episodes ?? 1)),
    completedEpisodes: Math.max(0, Number(row.completed_episodes ?? 0)),
    endingType: row.ending_type === "open" ? "open" : "complete",
    presenterSlug:
      row.presenter_slug === "neoz" ||
      row.presenter_slug === "vara" ||
      row.presenter_slug === "yuji"
        ? row.presenter_slug
        : null,
    dialogueLanguage: row.dialogue_language === "en" ? "en" : "id",
    aspectRatio: row.aspect_ratio === "9:16" ? "9:16" : "16:9",
    targetResolution: row.target_resolution === "720p" ? "720p" : "1080p",
    status:
      row.status === "active" || row.status === "completed" || row.status === "archived"
        ? row.status
        : "draft",
    continuityNotes: typeof bible.notes === "string" ? bible.notes : "",
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
    episodes: [],
  };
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
  if (input.targetEpisodes !== undefined) patch.target_episodes = input.targetEpisodes;
  if (input.completedEpisodes !== undefined) patch.completed_episodes = input.completedEpisodes;
  if (input.endingType !== undefined) patch.ending_type = input.endingType;
  if (input.genres !== undefined) patch.genres = input.genres;
  if (input.continuityNotes !== undefined) {
    patch.continuity_bible = {
      ...asObj(existing.continuity_bible),
      notes: input.continuityNotes,
    };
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

  const row = updated as Record<string, unknown>;
  const bible = asObj(row.continuity_bible);
  return {
    id: String(row.id ?? ""),
    title: String(row.title ?? ""),
    contentType: row.content_type === "informational" ? "informational" : "entertainment",
    platform:
      row.platform === "tiktok" || row.platform === "short" ? row.platform : "youtube",
    genres: Array.isArray(row.genres) ? row.genres.map(String) : [],
    targetEpisodes: Math.max(1, Number(row.target_episodes ?? 1)),
    completedEpisodes: Math.max(0, Number(row.completed_episodes ?? 0)),
    endingType: row.ending_type === "open" ? "open" : "complete",
    presenterSlug:
      row.presenter_slug === "neoz" ||
      row.presenter_slug === "vara" ||
      row.presenter_slug === "yuji"
        ? row.presenter_slug
        : null,
    dialogueLanguage: row.dialogue_language === "en" ? "en" : "id",
    aspectRatio: row.aspect_ratio === "9:16" ? "9:16" : "16:9",
    targetResolution: row.target_resolution === "720p" ? "720p" : "1080p",
    status:
      row.status === "active" || row.status === "completed" || row.status === "archived"
        ? row.status
        : "draft",
    continuityNotes: typeof bible.notes === "string" ? bible.notes : "",
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
    episodes: [],
  };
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
        content_type: series.content_type === "informational" ? "informational" : "entertainment",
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
          lastSavedAt: new Date().toISOString(),
          draftArchived: false,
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
      targetDurationSeconds: Math.max(1, Number(row.target_duration_seconds ?? input.targetDurationSeconds)),
      continuitySummary: String(row.continuity_summary ?? ""),
      status: "planned",
      createdAt: String(row.created_at ?? ""),
      updatedAt: String(row.updated_at ?? ""),
    },
    projectId: linkedProjectId,
  };
}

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
