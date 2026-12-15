import { createSupabaseServerClient, type createSupabaseAdminClient } from "@/lib/supabase/server";

export type FinalLibraryAssetType = "assembled_episode" | "teaser_clip" | "short_export";

export interface FinalVideoLibraryItem {
  id: string;
  videoAssetId: string;
  productionRunId: string;
  projectId: string;
  projectTitle: string;
  seriesId: string | null;
  seriesTitle: string | null;
  episodeId: string | null;
  episodeNumber: number | null;
  episodeTitle: string | null;
  title: string;
  assetType: FinalLibraryAssetType;
  storageBucket: "exports";
  storagePath: string;
  nativeResolution: string;
  exportResolution: string;
  resolutionDisclosure: string;
  aspectRatio: "16:9" | "9:16";
  fps: number;
  durationSeconds: number;
  fileSizeBytes: number;
  hasNativeAudio: boolean;
  brandingApplied: boolean;
  completedAt: string;
  createdAt: string;
  playbackUrl: string;
  downloadUrl: string;
  productionRoomUrl: string;
  thumbnailSignedUrl: string | null;
  runStatus: "completed";
}

export interface RawLibraryRunRow {
  id: string;
  project_id: string;
  episode_id: string | null;
  title: string | null;
  status: string;
  final_video_asset_id: string | null;
  teaser_video_asset_id: string | null;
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

const FINAL_ASSET_TYPES = new Set<FinalLibraryAssetType>([
  "assembled_episode",
  "teaser_clip",
  "short_export",
]);

function isFinalAssetType(val: string): val is FinalLibraryAssetType {
  return FINAL_ASSET_TYPES.has(val as FinalLibraryAssetType);
}

/**
 * Pure deterministic Final Video Library builder.
 *
 * Guarantees:
 *   - ONLY includes truly `completed` runs whose final `video_assets` row exists in
 *     `exports` bucket with non-empty `storage_path` and `file_size_bytes > 0`.
 *   - NEVER displays failed, cancelled, queued, processing, or incomplete runs as final videos.
 *   - Deduplicates strictly by `videoAssetId` AND `storagePath` (zero duplicates!).
 *   - Preserves project/series/episode relationships cleanly (including historical runs
 *     where `production_runs.episode_id` was null on a single-episode project).
 *   - Sorts newest `completedAt` first.
 */
export function buildFinalVideoLibraryItems(params: {
  runs: ReadonlyArray<RawLibraryRunRow>;
  assets: ReadonlyArray<RawLibraryAssetRow>;
  projects: ReadonlyArray<RawLibraryProjectRow>;
  episodes: ReadonlyArray<RawLibraryEpisodeRow>;
  series: ReadonlyArray<RawLibrarySeriesRow>;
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

  const pushLinkedAsset = (run: RawLibraryRunRow, assetId: string | null) => {
    if (!assetId) return;
    if (seenAssetIds.has(assetId)) return;
    const asset = assetById.get(assetId);
    if (!asset) return;
    const normPath = asset.storage_path.trim();
    if (seenStoragePaths.has(normPath)) return;

    seenAssetIds.add(assetId);
    seenStoragePaths.add(normPath);

    const project = projectMap.get(run.project_id) ?? projectMap.get(asset.project_id) ?? null;
    const projectEpisodes = episodesByProjectId.get(run.project_id) ?? [];
    const resolvedEp =
      (run.episode_id ? episodeById.get(run.episode_id) : null) ??
      (asset.episode_id ? episodeById.get(asset.episode_id) : null) ??
      (projectEpisodes.length === 1 ? projectEpisodes[0] : null) ??
      null;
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
    });
  };

  for (const run of params.runs) {
    // STRICT GATE: Only truly completed production runs enter the Final Video Library!
    if (String(run.status ?? "").trim().toLowerCase() !== "completed") {
      continue;
    }
    pushLinkedAsset(run, run.final_video_asset_id);
    pushLinkedAsset(run, run.teaser_video_asset_id);
  }

  return items.sort((a, b) => b.completedAt.localeCompare(a.completedAt));
}

/**
 * Loads the authenticated owner's Final Video Library directly from Supabase Production
 * (RLS-scoped to `verifiedOwnerId`). Persists across reloads and never returns uncompleted runs.
 */
export async function listOwnerFinalVideoLibrary(
  verifiedOwnerId: string
): Promise<FinalVideoLibraryItem[]> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return [];

  const [runsRes, assetsRes, projectsRes, episodesRes, seriesRes] = await Promise.all([
    supabase
      .from("production_runs")
      .select(
        "id, project_id, episode_id, title, status, final_video_asset_id, teaser_video_asset_id, completed_at, created_at"
      )
      .eq("user_id", verifiedOwnerId)
      .eq("status", "completed")
      .order("completed_at", { ascending: false })
      .limit(200),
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
      .select("id, series_id, title")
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
  ]);

  if (runsRes.error || assetsRes.error) {
    return [];
  }

  return buildFinalVideoLibraryItems({
    runs: (runsRes.data ?? []) as RawLibraryRunRow[],
    assets: (assetsRes.data ?? []) as RawLibraryAssetRow[],
    projects: (projectsRes.data ?? []) as RawLibraryProjectRow[],
    episodes: (episodesRes.data ?? []) as RawLibraryEpisodeRow[],
    series: (seriesRes.data ?? []) as RawLibrarySeriesRow[],
  });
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
