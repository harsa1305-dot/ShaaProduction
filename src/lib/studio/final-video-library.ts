import { z } from "zod";
import type { SocialMediaMetadataPackage } from "@/lib/brain/social-metadata-generator";
import { sanitizeSecrets } from "@/lib/env";
import { extractSocialMetadataFromPublishingRow } from "@/lib/production/publishing-package";
import { ProviderError } from "@/lib/providers/errors";
import { parsePersistedProviderSnapshot } from "@/lib/providers/owner-selection-types";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import {
  listOwnerSeriesWithEpisodes,
  type StudioSeriesWithEpisodes,
} from "./draft-series-repository";
import {
  buildVideoLibraryGroups,
  isLocalExportStoragePath,
  type FinalLibraryAssetType,
  type FinalVideoLibraryItem,
  type VideoExportDeliveryMode,
  type VideoLibraryGroupedView,
  type VideoLibraryProjectGroup,
  type VideoLibrarySeriesGroup,
  type VideoPublishingStatus,
} from "./video-library-types";

export {
  buildVideoLibraryGroups,
  isLocalExportStoragePath,
  type FinalLibraryAssetType,
  type FinalVideoLibraryItem,
  type VideoExportDeliveryMode,
  type VideoLibraryGroupedView,
  type VideoLibraryProjectGroup,
  type VideoLibrarySeriesGroup,
  type VideoPublishingStatus,
};

export interface RawLibraryRunRow {
  id: string;
  project_id: string;
  episode_id: string | null;
  title: string | null;
  status: string;
  final_video_asset_id: string | null;
  teaser_video_asset_id: string | null;
  diagnostics?: Record<string, unknown> | null;
  completed_at: string | null;
  created_at: string;
}

export interface RawLibraryAssetRow {
  id: string;
  project_id: string;
  episode_id: string | null;
  asset_type: string;
  storage_bucket: string;
  storage_path: string;
  native_resolution: string | null;
  export_resolution: string | null;
  resolution_disclosure: string | null;
  aspect_ratio: string | null;
  fps: number | null;
  duration_seconds: number | null;
  file_size_bytes: number | null;
  has_native_audio: boolean | null;
  branding_applied: boolean | null;
  archived_at: string | null;
  created_at: string;
}

export interface RawLibraryProjectRow {
  id: string;
  series_id: string | null;
  title: string | null;
  content_type?: string | null;
  genres?: string[] | null;
  dialogue_language?: string | null;
  platform?: string | null;
  packaging?: Record<string, unknown> | null;
}

export interface RawLibraryEpisodeRow {
  id: string;
  series_id: string | null;
  project_id: string | null;
  episode_number: number | null;
  title: string | null;
}

export interface RawLibrarySeriesRow {
  id: string;
  title: string | null;
}

export interface RawLibraryPublishingRow {
  id?: string;
  production_run_id: string;
  project_id: string;
  language?: string | null;
  video_title?: string | null;
  description?: string | null;
  caption?: string | null;
  hashtags?: string[] | null;
  thumbnail_typography_json?: Record<string, unknown> | null;
  short_form_bundle?: Record<string, unknown> | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface OwnerVideoLibrarySnapshot {
  videos: FinalVideoLibraryItem[];
  trashedVideos: FinalVideoLibraryItem[];
  seriesList: StudioSeriesWithEpisodes[];
  trashedSeries: StudioSeriesWithEpisodes[];
}

const FINAL_ASSET_TYPES = new Set<FinalLibraryAssetType>([
  "assembled_episode",
  "teaser_clip",
  "short_export",
]);

const ACTIVE_PROCESSING_STATUSES = new Set([
  "queued",
  "processing",
  "retrying",
  "needs_reconciliation",
]);

function isFinalAssetType(val: string): val is FinalLibraryAssetType {
  return FINAL_ASSET_TYPES.has(val as FinalLibraryAssetType);
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function readTrashedVideoMap(packaging: unknown): Record<string, Record<string, unknown>> {
  const pkg = asObj(packaging);
  const raw = asObj(pkg.trashedVideoAssets);
  const out: Record<string, Record<string, unknown>> = {};
  for (const [k, val] of Object.entries(raw)) {
    if (val && typeof val === "object" && !Array.isArray(val)) {
      out[k] = val as Record<string, unknown>;
    }
  }
  return out;
}

function resolvePublishingStatus(
  meta: SocialMediaMetadataPackage | null
): VideoPublishingStatus {
  if (!meta) return "not_generated";
  if (meta.generationSource === "owner_edited") return "owner_edited";
  if (meta.generationSource === "ai_brain_deepseek") return "ai_ready";
  return "draft_metadata";
}

/**
 * Pure deterministic Final Video Library builder.
 *
 * Guarantees:
 *   - ONLY includes truly `completed` runs whose final `video_assets` row exists in
 *     `exports` bucket with non-empty `storage_path` and `file_size_bytes > 0`.
 *   - NEVER displays failed, cancelled, queued, processing, or incomplete runs as final videos.
 *   - Deduplicates strictly by `videoAssetId` AND `storagePath` (zero duplicates!).
 *   - Preserves project/series/episode relationships cleanly.
 *   - Joins persisted Social Media Metadata (zero AI calls!) and soft-delete Trash state.
 *   - Sorts newest `completedAt` first.
 */
export function buildFinalVideoLibraryItems(params: {
  runs: ReadonlyArray<RawLibraryRunRow>;
  assets: ReadonlyArray<RawLibraryAssetRow>;
  projects: ReadonlyArray<RawLibraryProjectRow>;
  episodes: ReadonlyArray<RawLibraryEpisodeRow>;
  series: ReadonlyArray<RawLibrarySeriesRow>;
  publishingPackages?: ReadonlyArray<RawLibraryPublishingRow>;
  activeProcessingProjectIds?: ReadonlySet<string>;
  /** Include soft-deleted (`trashedAt != null`) videos (default false). */
  includeTrashed?: boolean;
  /** Optional set of confirmed existing Storage paths (when verified against bucket listing). */
  verifiedStoragePaths?: ReadonlySet<string> | null;
}): FinalVideoLibraryItem[] {
  const projectMap = new Map(params.projects.map((p) => [p.id, p]));
  const seriesMap = new Map(params.series.map((s) => [s.id, s]));
  const episodeById = new Map(params.episodes.map((e) => [e.id, e]));
  const episodesByProjectId = new Map<string, RawLibraryEpisodeRow[]>();
  for (const ep of params.episodes) {
    if (!ep.project_id) continue;
    const list = episodesByProjectId.get(ep.project_id) ?? [];
    list.push(ep);
    episodesByProjectId.set(ep.project_id, list);
  }

  const pubByRunId = new Map<string, RawLibraryPublishingRow>();
  for (const pkg of params.publishingPackages ?? []) {
    if (pkg.production_run_id) {
      pubByRunId.set(pkg.production_run_id, pkg);
    }
  }

  const activeProcProjects = new Set<string>(params.activeProcessingProjectIds ?? []);
  for (const run of params.runs) {
    if (ACTIVE_PROCESSING_STATUSES.has(String(run.status ?? "").trim().toLowerCase())) {
      activeProcProjects.add(run.project_id);
    }
  }

  const assetById = new Map<string, RawLibraryAssetRow>();
  for (const asset of params.assets) {
    if (
      asset.storage_bucket === "exports" &&
      isFinalAssetType(asset.asset_type) &&
      typeof asset.storage_path === "string" &&
      asset.storage_path.trim().length > 0 &&
      Number(asset.file_size_bytes ?? 0) > 0
    ) {
      if (
        params.verifiedStoragePaths &&
        !isLocalExportStoragePath(asset.storage_path) &&
        !params.verifiedStoragePaths.has(asset.storage_path.trim())
      ) {
        continue;
      }
      assetById.set(asset.id, asset);
    }
  }

  const items: FinalVideoLibraryItem[] = [];
  const seenAssetIds = new Set<string>();
  const seenStoragePaths = new Set<string>();
  // Logical final-output deduplication for ACTIVE (non-trashed) items:
  // Prevents retried/re-run completed runs of the SAME single-video project or episode from
  // showing duplicate ~30s final videos with identical story/title in the active Library,
  // while NEVER hiding individual Trashed items (so Trash tab always shows every trashed export!).
  const seenActiveLogicalOutputs = new Set<string>();

  const pushLinkedAsset = (run: RawLibraryRunRow, assetId: string | null) => {
    if (!assetId) return;
    if (seenAssetIds.has(assetId)) return;
    const asset = assetById.get(assetId);
    if (!asset) return;
    const normPath = asset.storage_path.trim();
    if (seenStoragePaths.has(normPath)) return;

    const project = projectMap.get(run.project_id) ?? projectMap.get(asset.project_id) ?? null;
    const trashedMap = readTrashedVideoMap(project?.packaging);
    const trashedEntry = trashedMap[asset.id] ?? null;
    const trashedAt =
      typeof trashedEntry?.trashedAt === "string" && trashedEntry.trashedAt.trim()
        ? trashedEntry.trashedAt
        : null;

    if (trashedAt && !params.includeTrashed) {
      return;
    }

    const projectEpisodes = episodesByProjectId.get(run.project_id) ?? [];
    const resolvedEp =
      (run.episode_id ? episodeById.get(run.episode_id) : null) ??
      (asset.episode_id ? episodeById.get(asset.episode_id) : null) ??
      (projectEpisodes.length === 1 ? projectEpisodes[0] : null) ??
      null;

    // Deduplicate active (non-trashed) runs by logical output identity so 1 project/episode = 1 active final video
    // (newest completed run wins because runs are sorted newest-first below!).
    if (!trashedAt) {
      const logicalSlot = asset.asset_type === "teaser_clip" ? "teaser_clip" : "main_final";
      const logicalKey = `${run.project_id}::${resolvedEp?.id ?? "standalone"}::${logicalSlot}`;
      if (seenActiveLogicalOutputs.has(logicalKey)) {
        return;
      }
      seenActiveLogicalOutputs.add(logicalKey);
    }

    seenAssetIds.add(assetId);
    seenStoragePaths.add(normPath);

    const seriesId = project?.series_id ?? resolvedEp?.series_id ?? null;
    const seriesRow = seriesId ? seriesMap.get(seriesId) ?? null : null;

    const projectTitle = String(project?.title ?? run.title ?? "SHAA Anime Video").trim();
    const episodeTitle = resolvedEp?.title?.trim() || null;
    const displayTitle =
      asset.asset_type === "teaser_clip"
        ? `${projectTitle} — Teaser 30s`
        : episodeTitle && episodeTitle.toLowerCase() !== projectTitle.toLowerCase()
          ? episodeTitle
          : String(run.title ?? projectTitle).trim();

    const completedAt = String(
      run.completed_at ?? asset.archived_at ?? asset.created_at ?? run.created_at
    );

    const pubRow = pubByRunId.get(run.id) ?? null;
    const socialMetadata = extractSocialMetadataFromPublishingRow(
      (pubRow as Record<string, unknown> | null) ?? null
    );
    const thumbTypo = asObj(pubRow?.thumbnail_typography_json);
    const runDiag = asObj(run.diagnostics);
    const localExportObj = asObj(
      asset.asset_type === "teaser_clip"
        ? runDiag.localTeaserExport ?? runDiag.localExport
        : runDiag.localExport
    );
    const isLocalDirect =
      isLocalExportStoragePath(normPath) ||
      localExportObj.deliveryMode === "local_direct";
    const localFilePath =
      typeof localExportObj.localFilePath === "string" && localExportObj.localFilePath.trim()
        ? localExportObj.localFilePath.trim()
        : null;
    const storageCleanedUp = localExportObj.storageCleanedUp === true;
    const runProviderSnap =
      parsePersistedProviderSnapshot(runDiag.providerSnapshot) ??
      parsePersistedProviderSnapshot(asObj(project?.packaging).providerConfigSnapshot);

    items.push({
      id: asset.id,
      videoAssetId: asset.id,
      productionRunId: run.id,
      projectId: run.project_id,
      projectTitle,
      seriesId,
      seriesTitle: seriesRow?.title?.trim() || null,
      episodeId: resolvedEp?.id ?? null,
      episodeNumber:
        typeof resolvedEp?.episode_number === "number" ? resolvedEp.episode_number : null,
      episodeTitle,
      title: displayTitle,
      assetType: asset.asset_type as FinalLibraryAssetType,
      storageBucket: "exports",
      storagePath: normPath,
      nativeResolution: String(asset.native_resolution ?? "768P"),
      exportResolution: String(asset.export_resolution ?? "720p"),
      resolutionDisclosure: String(asset.resolution_disclosure ?? ""),
      aspectRatio: asset.aspect_ratio === "9:16" ? "9:16" : "16:9",
      fps: Number(asset.fps ?? 24) || 24,
      durationSeconds: Number(asset.duration_seconds ?? 0) || 0,
      fileSizeBytes: Math.max(0, Math.round(Number(asset.file_size_bytes ?? 0))),
      hasNativeAudio: asset.has_native_audio !== false,
      brandingApplied: Boolean(asset.branding_applied),
      completedAt,
      createdAt: String(asset.created_at ?? completedAt),
      playbackUrl: `/api/production/assets/${encodeURIComponent(asset.id)}/url`,
      downloadUrl: `/api/production/assets/${encodeURIComponent(asset.id)}/url?download=1`,
      productionRoomUrl: `/production?project=${encodeURIComponent(run.project_id)}`,
      thumbnailSignedUrl: null,
      runStatus: "completed",
      contentType:
        project?.content_type === "informational" ? "informational" : "entertainment",
      genres: Array.isArray(project?.genres) ? project!.genres.map(String) : [],
      dialogueLanguage: project?.dialogue_language === "en" ? "en" : "id",
      platform: typeof project?.platform === "string" ? project.platform : "youtube",
      publishingStatus: resolvePublishingStatus(socialMetadata),
      socialMetadata,
      thumbnailHeadline:
        typeof thumbTypo.headlineText === "string" ? thumbTypo.headlineText : displayTitle.slice(0, 48),
      thumbnailBadge:
        typeof thumbTypo.subtitleBadge === "string"
          ? thumbTypo.subtitleBadge
          : resolvedEp?.episode_number
            ? `EP ${String(resolvedEp.episode_number).padStart(2, "0")}`
            : "SHAA PRODUCTIONS",
      thumbnailAccentHex:
        typeof thumbTypo.accentHex === "string" ? thumbTypo.accentHex : "#E11D48",
      videoProvider: runProviderSnap?.videoProvider ?? null,
      videoModel: runProviderSnap?.videoModel ?? null,
      voiceProvider: runProviderSnap?.ttsProvider ?? null,
      voiceModel: runProviderSnap?.ttsModel ?? null,
      isProcessing: activeProcProjects.has(run.project_id),
      trashedAt,
      deliveryMode: isLocalDirect ? "local_direct" : "cloud_storage",
      localFilePath,
      storageCleanedUp,
    });
  };

  // Sort completed runs newest-first so logical deduplication always keeps the latest verified final render
  const sortedCompletedRuns = [...params.runs]
    .filter((run) => String(run.status ?? "").trim().toLowerCase() === "completed")
    .sort((a, b) =>
      String(b.completed_at ?? b.created_at ?? "").localeCompare(
        String(a.completed_at ?? a.created_at ?? "")
      )
    );

  for (const run of sortedCompletedRuns) {
    pushLinkedAsset(run, run.final_video_asset_id);
    pushLinkedAsset(run, run.teaser_video_asset_id);
  }

  return items.sort((a, b) => b.completedAt.localeCompare(a.completedAt));
}

/**
 * Loads the authenticated owner's full Video Library snapshot (active videos, trashed videos,
 * active series with episodes, trashed series, and persisted social metadata) in ONE parallel round-trip.
 * Zero AI calls on page open!
 */
export async function listOwnerVideoLibrarySnapshot(
  verifiedOwnerId: string
): Promise<OwnerVideoLibrarySnapshot> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return { videos: [], trashedVideos: [], seriesList: [], trashedSeries: [] };
  }

  const [runsRes, activeJobsRes, assetsRes, projectsRes, episodesRes, seriesRowsRes, pubRes, allSeries] =
    await Promise.all([
      supabase
        .from("production_runs")
        .select(
          "id, project_id, episode_id, title, status, final_video_asset_id, teaser_video_asset_id, diagnostics, completed_at, created_at"
        )
        .eq("user_id", verifiedOwnerId)
        .order("completed_at", { ascending: false })
        .limit(250),
      supabase
        .from("production_jobs")
        .select("project_id, status")
        .eq("user_id", verifiedOwnerId)
        .in("status", ["queued", "processing", "retrying", "needs_reconciliation"])
        .limit(100),
      supabase
        .from("video_assets")
        .select(
          "id, project_id, episode_id, asset_type, storage_bucket, storage_path, native_resolution, export_resolution, resolution_disclosure, aspect_ratio, fps, duration_seconds, file_size_bytes, has_native_audio, branding_applied, archived_at, created_at"
        )
        .eq("user_id", verifiedOwnerId)
        .eq("storage_bucket", "exports")
        .in("asset_type", ["assembled_episode", "teaser_clip", "short_export"])
        .order("created_at", { ascending: false })
        .limit(300),
      supabase
        .from("projects")
        .select("id, series_id, title, content_type, genres, dialogue_language, platform, packaging")
        .eq("user_id", verifiedOwnerId)
        .limit(200),
      supabase
        .from("episodes")
        .select("id, series_id, project_id, episode_number, title")
        .eq("user_id", verifiedOwnerId)
        .limit(300),
      supabase
        .from("series")
        .select("id, title")
        .eq("user_id", verifiedOwnerId)
        .limit(100),
      supabase
        .from("production_publishing_packages")
        .select(
          "id, production_run_id, project_id, language, video_title, description, caption, hashtags, thumbnail_typography_json, short_form_bundle, created_at, updated_at"
        )
        .eq("user_id", verifiedOwnerId)
        .limit(250),
      listOwnerSeriesWithEpisodes(verifiedOwnerId, { includeTrashed: true }),
    ]);

  if (runsRes.error || assetsRes.error) {
    return {
      videos: [],
      trashedVideos: [],
      seriesList: allSeries.filter((s) => !s.trashedAt),
      trashedSeries: allSeries.filter((s) => Boolean(s.trashedAt)),
    };
  }

  const activeProcessingProjectIds = new Set<string>();
  if (!activeJobsRes.error && Array.isArray(activeJobsRes.data)) {
    for (const j of activeJobsRes.data as Array<Record<string, unknown>>) {
      if (typeof j.project_id === "string" && j.project_id) {
        activeProcessingProjectIds.add(j.project_id);
      }
    }
  }

  const allItems = buildFinalVideoLibraryItems({
    runs: (runsRes.data ?? []) as RawLibraryRunRow[],
    assets: (assetsRes.data ?? []) as RawLibraryAssetRow[],
    projects: (projectsRes.data ?? []) as RawLibraryProjectRow[],
    episodes: (episodesRes.data ?? []) as RawLibraryEpisodeRow[],
    series: (seriesRowsRes.data ?? []) as RawLibrarySeriesRow[],
    publishingPackages: (!pubRes.error && Array.isArray(pubRes.data)
      ? pubRes.data
      : []) as RawLibraryPublishingRow[],
    activeProcessingProjectIds,
    includeTrashed: true,
  });

  return {
    videos: allItems.filter((v) => !v.trashedAt),
    trashedVideos: allItems.filter((v) => Boolean(v.trashedAt)),
    seriesList: allSeries.filter((s) => !s.trashedAt),
    trashedSeries: allSeries.filter((s) => Boolean(s.trashedAt)),
  };
}

/**
 * Backward-compatible helper returning only active (non-trashed) final videos.
 */
export async function listOwnerFinalVideoLibrary(
  verifiedOwnerId: string
): Promise<FinalVideoLibraryItem[]> {
  const snapshot = await listOwnerVideoLibrarySnapshot(verifiedOwnerId);
  return snapshot.videos;
}

export const softDeleteVideoSchema = z
  .object({
    videoAssetId: z.string().uuid(),
    confirmSoftDelete: z.literal(true),
    reason: z.string().trim().max(300).optional(),
  })
  .strict();

export const restoreVideoSchema = z
  .object({
    videoAssetId: z.string().uuid(),
    action: z.literal("restore"),
  })
  .strict();

export interface SoftDeleteVideoResult {
  videoAssetId: string;
  projectId: string;
  trashedAt: string;
  parentSeriesPreserved: true;
  storageFilesPreserved: true;
  hardDeleted: false;
}

/**
 * Safely moves an individual final video to Trash (soft-delete ONLY).
 *
 * Deletion Safety Rules Enforced:
 *   1. Owner-only scoped (`user_id = verifiedOwnerId`).
 *   2. STRICTLY blocks deletion if the video's project or production run is currently processing!
 *   3. NEVER deletes the parent series or sibling episodes!
 *   4. NEVER hard-deletes MP4, audio, subtitle, or shared reference files from Storage or DB!
 *   5. Fully restorable via `restoreOwnerFinalVideo()`.
 */
export async function trashOwnerFinalVideo(
  verifiedOwnerId: string,
  input: z.infer<typeof softDeleteVideoSchema>,
  adminOverride?: NonNullable<ReturnType<typeof createSupabaseAdminClient>>
): Promise<SoftDeleteVideoResult> {
  const admin = adminOverride ?? createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const { data: assetRow, error: assetErr } = await admin
    .from("video_assets")
    .select("id, project_id, storage_bucket, storage_path, asset_type")
    .eq("user_id", verifiedOwnerId)
    .eq("id", input.videoAssetId)
    .maybeSingle();

  if (assetErr || !assetRow) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Video final tidak ditemukan untuk akun owner ini.",
    });
  }

  const projectId = String((assetRow as Record<string, unknown>).project_id ?? "");

  // Guard: NEVER delete a video whose project/run currently has active processing work!
  const [activeRunsRes, activeJobsRes, projectRes] = await Promise.all([
    admin
      .from("production_runs")
      .select("id, status")
      .eq("user_id", verifiedOwnerId)
      .eq("project_id", projectId)
      .in("status", ["queued", "processing", "retrying", "needs_reconciliation"])
      .limit(1),
    admin
      .from("production_jobs")
      .select("id, status")
      .eq("user_id", verifiedOwnerId)
      .eq("project_id", projectId)
      .in("status", ["queued", "processing", "retrying", "needs_reconciliation"])
      .limit(1),
    admin
      .from("projects")
      .select("id, packaging")
      .eq("user_id", verifiedOwnerId)
      .eq("id", projectId)
      .maybeSingle(),
  ]);

  if (
    (Array.isArray(activeRunsRes.data) && activeRunsRes.data.length > 0) ||
    (Array.isArray(activeJobsRes.data) && activeJobsRes.data.length > 0)
  ) {
    throw new ProviderError({
      provider: "supabase",
      code: "TASK_NOT_READY",
      retryable: false,
      message:
        "Video sedang dalam proses produksi aktif dan tidak dapat dihapus. Tunggu proses selesai atau batalkan produksi terlebih dahulu.",
    });
  }

  if (projectRes.error || !projectRes.data) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Proyek induk video tidak ditemukan.",
    });
  }

  const nowIso = new Date().toISOString();
  const currentPkg = asObj((projectRes.data as Record<string, unknown>).packaging);
  const currentTrashed = readTrashedVideoMap(currentPkg);
  const nextTrashed = {
    ...currentTrashed,
    [input.videoAssetId]: {
      trashedAt: nowIso,
      storageBucket: String((assetRow as Record<string, unknown>).storage_bucket ?? "exports"),
      storagePath: String((assetRow as Record<string, unknown>).storage_path ?? ""),
      assetType: String((assetRow as Record<string, unknown>).asset_type ?? "assembled_episode"),
      retentionPolicy: "soft_delete_files_preserved",
      reason: input.reason?.trim() || "Moved to Trash from Video Library",
    },
  };

  const { error: updateErr } = await admin
    .from("projects")
    .update({
      packaging: {
        ...currentPkg,
        trashedVideoAssets: nextTrashed,
      },
    })
    .eq("user_id", verifiedOwnerId)
    .eq("id", projectId);

  if (updateErr) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Gagal memindahkan video ke Trash: ${sanitizeSecrets(updateErr.message)}`,
    });
  }

  return {
    videoAssetId: input.videoAssetId,
    projectId,
    trashedAt: nowIso,
    parentSeriesPreserved: true,
    storageFilesPreserved: true,
    hardDeleted: false,
  };
}

/**
 * Restores a soft-deleted individual video from Trash back into the active Video Library.
 */
export async function restoreOwnerFinalVideo(
  verifiedOwnerId: string,
  input: z.infer<typeof restoreVideoSchema>,
  adminOverride?: NonNullable<ReturnType<typeof createSupabaseAdminClient>>
): Promise<{ videoAssetId: string; projectId: string; restored: true }> {
  const admin = adminOverride ?? createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const { data: assetRow, error: assetErr } = await admin
    .from("video_assets")
    .select("id, project_id")
    .eq("user_id", verifiedOwnerId)
    .eq("id", input.videoAssetId)
    .maybeSingle();

  if (assetErr || !assetRow) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Video final tidak ditemukan untuk akun owner ini.",
    });
  }

  const projectId = String((assetRow as Record<string, unknown>).project_id ?? "");
  const { data: projectRow, error: projErr } = await admin
    .from("projects")
    .select("id, packaging")
    .eq("user_id", verifiedOwnerId)
    .eq("id", projectId)
    .maybeSingle();

  if (projErr || !projectRow) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Proyek induk video tidak ditemukan.",
    });
  }

  const currentPkg = asObj((projectRow as Record<string, unknown>).packaging);
  const currentTrashed = readTrashedVideoMap(currentPkg);
  delete currentTrashed[input.videoAssetId];

  const { error: updateErr } = await admin
    .from("projects")
    .update({
      packaging: {
        ...currentPkg,
        trashedVideoAssets: currentTrashed,
      },
    })
    .eq("user_id", verifiedOwnerId)
    .eq("id", projectId);

  if (updateErr) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Gagal memulihkan video dari Trash: ${sanitizeSecrets(updateErr.message)}`,
    });
  }

  return { videoAssetId: input.videoAssetId, projectId, restored: true };
}

export interface ReconcileExistingFinalAssetResult {
  action: "already_registered" | "registered_existing_storage_file" | "skipped_missing_file";
  videoAssetId: string | null;
  storagePath: string;
  duplicated: false;
  mutatedCompletedAt: false;
}

/**
 * Idempotently reconciles an already-rendered MP4 sitting in private `exports` Storage
 * for a completed run WITHOUT duplicating `video_assets`, WITHOUT regenerating video,
 * and WITHOUT modifying `production_runs.completed_at` (Completed Run Protection compliant!).
 */
export async function reconcileExistingExportAssetIdempotent(
  admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>,
  params: {
    ownerId: string;
    projectId: string;
    episodeId: string | null;
    productionRunId: string;
    productionJobId: string | null;
    storagePath: string;
    fileSizeBytes: number;
    durationSeconds: number;
    exportResolution: "720p" | "1080p";
    nativeResolution: "768P" | "2K";
    aspectRatio: "16:9" | "9:16";
    fps: number;
    sha256Checksum?: string | null;
  }
): Promise<ReconcileExistingFinalAssetResult> {
  // 1. Check if `video_assets` already contains this exact `(user_id, storage_bucket, storage_path)`
  const { data: existing } = await admin
    .from("video_assets")
    .select("id")
    .eq("user_id", params.ownerId)
    .eq("storage_bucket", "exports")
    .eq("storage_path", params.storagePath)
    .limit(1)
    .maybeSingle();

  let videoAssetId: string | null = existing?.id ? String(existing.id) : null;
  let action: ReconcileExistingFinalAssetResult["action"] = "already_registered";

  if (!videoAssetId) {
    if (params.fileSizeBytes <= 0) {
      return {
        action: "skipped_missing_file",
        videoAssetId: null,
        storagePath: params.storagePath,
        duplicated: false,
        mutatedCompletedAt: false,
      };
    }

    const { data: inserted, error: insErr } = await admin
      .from("video_assets")
      .insert({
        user_id: params.ownerId,
        project_id: params.projectId,
        episode_id: params.episodeId,
        production_job_id: params.productionJobId,
        asset_type: "assembled_episode",
        source_provider: "local_ffmpeg",
        storage_bucket: "exports",
        storage_path: params.storagePath,
        native_resolution: params.nativeResolution,
        export_resolution: params.exportResolution,
        resolution_disclosure: `Reconciled existing export (${params.nativeResolution} -> ${params.exportResolution} @ ${params.fps} FPS).`,
        aspect_ratio: params.aspectRatio,
        fps: params.fps,
        duration_seconds: params.durationSeconds,
        file_size_bytes: params.fileSizeBytes,
        has_native_audio: true,
        branding_applied: true,
        archived_at: new Date().toISOString(),
        sha256_checksum: params.sha256Checksum ?? null,
      })
      .select("id")
      .single();

    if (insErr || !inserted?.id) {
      throw new Error(`Failed to register existing final export asset: ${insErr?.message ?? "no row"}`);
    }
    videoAssetId = String(inserted.id);
    action = "registered_existing_storage_file";
  }

  // 2. Attach `final_video_asset_id` ONLY if currently null on `production_runs`
  //    (NEVER alters `status` or `completed_at` on an already-completed run!).
  await admin
    .from("production_runs")
    .update({ final_video_asset_id: videoAssetId })
    .eq("user_id", params.ownerId)
    .eq("id", params.productionRunId)
    .is("final_video_asset_id", null);

  return {
    action,
    videoAssetId,
    storagePath: params.storagePath,
    duplicated: false,
    mutatedCompletedAt: false,
  };
}
