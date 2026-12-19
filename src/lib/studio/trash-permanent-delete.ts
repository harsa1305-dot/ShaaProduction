import { z } from "zod";
import { sanitizeSecrets } from "@/lib/env";
import {
  assertSafeStoragePath,
  PROTECTED_SHARED_STORAGE_BUCKETS,
  SupabaseProductionStorage,
  type ProductionStoragePort,
} from "@/lib/production/storage-service";
import type { ProductionStorageBucket } from "@/lib/production/types";
import { ProviderError } from "@/lib/providers/errors";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { isLocalExportStoragePath } from "./video-library-types";

const ACTIVE_PROCESSING_STATUSES = [
  "queued",
  "processing",
  "retrying",
  "needs_reconciliation",
] as const;

const ACTIVE_STATUS_SET = new Set<string>(ACTIVE_PROCESSING_STATUSES);

const DELETABLE_TRASH_BUCKETS = new Set<ProductionStorageBucket>([
  "exports",
  "clips",
  "audio",
  "subtitles",
]);

export const permanentDeleteVideoSchema = z
  .object({
    action: z.literal("delete_video_permanently"),
    videoAssetId: z.string().uuid(),
    confirmPermanentDelete: z.literal(true),
  })
  .strict();

export const permanentDeleteSeriesSchema = z
  .object({
    action: z.literal("delete_series_permanently"),
    seriesId: z.string().uuid(),
    confirmPermanentDelete: z.literal(true),
    confirmSeriesTitle: z.string().trim().min(1).max(200),
  })
  .strict();

export const emptyTrashSchema = z
  .object({
    action: z.literal("empty_trash"),
    confirmEmptyTrash: z.literal(true),
    confirmPhrase: z.literal("EMPTY TRASH"),
  })
  .strict();

export const trashDeleteActionSchema = z.discriminatedUnion("action", [
  permanentDeleteVideoSchema,
  permanentDeleteSeriesSchema,
  emptyTrashSchema,
]);

export type TrashDeleteActionInput = z.infer<typeof trashDeleteActionSchema>;

export interface TrashedVideoPreviewItem {
  videoAssetId: string;
  title: string;
  projectId: string;
  projectTitle: string;
  seriesId: string | null;
  seriesTitle: string | null;
  assetType: string;
  storageBucket: string;
  storagePath: string;
  fileSizeBytes: number;
  trashedAt: string;
  safeToDelete: boolean;
  skipReason: string | null;
  storageAction: "delete_exclusive_export" | "preserve_shared_or_protected" | "no_storage_file";
  coveredByTrashedSeriesId: string | null;
}

export interface TrashedSeriesPreviewItem {
  seriesId: string;
  title: string;
  trashedAt: string;
  episodeCount: number;
  projectCount: number;
  finalVideoCount: number;
  rawClipCount: number;
  audioAssetCount: number;
  subtitleAssetCount: number;
  exclusiveStorageObjectCount: number;
  sharedProtectedAssetCount: number;
  activeProcessingCount: number;
  safeToDelete: boolean;
  skipReason: string | null;
}

export interface TrashDeletionPreview {
  trashedVideos: TrashedVideoPreviewItem[];
  trashedSeries: TrashedSeriesPreviewItem[];
  safeVideoCount: number;
  safeSeriesCount: number;
  skippedCount: number;
  totalDeletableItems: number;
  protectedBuckets: readonly ["mascots", "references"];
  billedCostUsd: 0;
  billedCostIdr: 0;
}

export interface PermanentDeleteVideoResult {
  deleted: true;
  alreadyDeleted: boolean;
  recoveredFromPartialState: boolean;
  videoAssetId: string;
  projectId: string;
  storageDeletedPaths: string[];
  storageAlreadyMissingPaths: string[];
  storagePreservedPaths: string[];
  preservedParentProject: true;
  preservedParentSeries: true;
  preservedAudioAndSubtitles: true;
  preservedCostRecords: true;
  billedCostUsd: 0;
  billedCostIdr: 0;
}

export interface PermanentDeleteSeriesResult {
  deleted: true;
  seriesId: string;
  seriesTitle: string;
  deletedEpisodeCount: number;
  deletedProjectCount: number;
  deletedVideoAssetCount: number;
  deletedAudioAssetCount: number;
  deletedSubtitleCount: number;
  storageDeletedPaths: string[];
  storageAlreadyMissingPaths: string[];
  storagePreservedSharedPaths: string[];
  protectedBucketsUntouched: readonly ["mascots", "references"];
  preservedCostRecords: true;
  billedCostUsd: 0;
  billedCostIdr: 0;
}

export interface EmptyTrashSkippedItem {
  itemType: "video" | "series";
  id: string;
  title: string;
  reason: string;
}

export interface EmptyTrashFailedItem {
  itemType: "video" | "series";
  id: string;
  title: string;
  error: string;
  keptInTrash: true;
}

export interface EmptyTrashResult {
  ok: boolean;
  partialFailure: boolean;
  deletedVideos: Array<{ videoAssetId: string; title: string; projectId: string }>;
  deletedSeries: Array<{ seriesId: string; title: string; deletedEpisodeCount: number }>;
  skippedItems: EmptyTrashSkippedItem[];
  failedItems: EmptyTrashFailedItem[];
  totalDeleted: number;
  totalSkipped: number;
  totalFailed: number;
  protectedBucketsUntouched: readonly ["mascots", "references"];
  billedCostUsd: 0;
  billedCostIdr: 0;
}

export interface TrashPermanentDeleteDeps {
  admin?: NonNullable<ReturnType<typeof createSupabaseAdminClient>>;
  storage?: Pick<ProductionStoragePort, "removeObjects">;
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function readStringMapOfObjects(
  container: Record<string, unknown>,
  key: string
): Record<string, Record<string, unknown>> {
  const raw = asObj(container[key]);
  const out: Record<string, Record<string, unknown>> = {};
  for (const [k, val] of Object.entries(raw)) {
    if (val && typeof val === "object" && !Array.isArray(val)) {
      out[k] = val as Record<string, unknown>;
    }
  }
  return out;
}

function requireAdminAndStorage(deps?: TrashPermanentDeleteDeps): {
  admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>;
  storage: Pick<ProductionStoragePort, "removeObjects">;
} {
  const admin = deps?.admin ?? createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }
  const storage = deps?.storage ?? new SupabaseProductionStorage();
  return { admin, storage };
}

function normalizeDeletableStorageRef(
  ownerId: string,
  bucketRaw: unknown,
  pathRaw: unknown
): { bucket: ProductionStorageBucket; path: string } | null {
  const bucket = typeof bucketRaw === "string" ? bucketRaw.trim() : "";
  const rawPath = typeof pathRaw === "string" ? pathRaw.trim() : "";
  if (!bucket || !rawPath) return null;
  if (PROTECTED_SHARED_STORAGE_BUCKETS.has(bucket as ProductionStorageBucket)) {
    return null;
  }
  if (!DELETABLE_TRASH_BUCKETS.has(bucket as ProductionStorageBucket)) {
    return null;
  }
  // Local-direct exports live only on the owner's PC, never in Supabase Storage
  if (isLocalExportStoragePath(rawPath)) {
    return null;
  }
  try {
    const safePath = assertSafeStoragePath(ownerId, rawPath);
    const segments = safePath.split("/").filter(Boolean);
    if (segments.length < 2 || safePath.endsWith("/") || safePath.includes("*")) {
      return null;
    }
    return { bucket: bucket as ProductionStorageBucket, path: safePath };
  } catch {
    return null;
  }
}

function storageRefKey(bucket: string, storagePath: string): string {
  return `${bucket}::${storagePath.trim()}`;
}

async function safeRemoveObjects(
  storage: Pick<ProductionStoragePort, "removeObjects">,
  ownerId: string,
  bucket: ProductionStorageBucket,
  paths: string[]
): Promise<{ deletedPaths: string[]; alreadyMissingPaths: string[] }> {
  if (paths.length === 0) {
    return { deletedPaths: [], alreadyMissingPaths: [] };
  }
  if (PROTECTED_SHARED_STORAGE_BUCKETS.has(bucket)) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Protected bucket '${bucket}' cannot be deleted.`,
    });
  }
  if (typeof storage.removeObjects !== "function") {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Storage adapter does not support safe removeObjects().",
    });
  }
  const res = await storage.removeObjects({ ownerId, bucket, paths });
  return {
    deletedPaths: res.deletedPaths,
    alreadyMissingPaths: res.alreadyMissingPaths,
  };
}

/**
 * Computes a complete read-only preview of all items currently in Trash for the verified owner,
 * including exact related asset counts, exclusive vs shared Storage impact, and any active
 * production items that MUST be skipped for safety. Zero mutations, $0.00 cost.
 */
export async function previewOwnerTrashDeletion(
  verifiedOwnerId: string,
  deps?: TrashPermanentDeleteDeps
): Promise<TrashDeletionPreview> {
  const { admin } = requireAdminAndStorage(deps);

  const [
    projectsRes,
    seriesRes,
    episodesRes,
    runsRes,
    activeJobsRes,
    videoAssetsRes,
    audioAssetsRes,
    subtitlesRes,
  ] = await Promise.all([
    admin
      .from("projects")
      .select("id, series_id, title, packaging")
      .eq("user_id", verifiedOwnerId),
    admin
      .from("series")
      .select("id, title, status, continuity_bible")
      .eq("user_id", verifiedOwnerId),
    admin
      .from("episodes")
      .select("id, series_id, project_id, title, status")
      .eq("user_id", verifiedOwnerId),
    admin
      .from("production_runs")
      .select("id, project_id, status, final_video_asset_id, teaser_video_asset_id")
      .eq("user_id", verifiedOwnerId),
    admin
      .from("production_jobs")
      .select("id, project_id, status")
      .eq("user_id", verifiedOwnerId)
      .in("status", [...ACTIVE_PROCESSING_STATUSES]),
    admin
      .from("video_assets")
      .select("id, project_id, episode_id, asset_type, storage_bucket, storage_path, file_size_bytes")
      .eq("user_id", verifiedOwnerId),
    admin
      .from("audio_assets")
      .select("id, project_id, storage_bucket, storage_path")
      .eq("user_id", verifiedOwnerId),
    admin
      .from("subtitles")
      .select("id, project_id, storage_bucket, storage_path")
      .eq("user_id", verifiedOwnerId),
  ]);

  const projects = (Array.isArray(projectsRes.data) ? projectsRes.data : []) as Array<
    Record<string, unknown>
  >;
  const seriesRows = (Array.isArray(seriesRes.data) ? seriesRes.data : []) as Array<
    Record<string, unknown>
  >;
  const episodes = (Array.isArray(episodesRes.data) ? episodesRes.data : []) as Array<
    Record<string, unknown>
  >;
  const runs = (Array.isArray(runsRes.data) ? runsRes.data : []) as Array<
    Record<string, unknown>
  >;
  const activeJobs = (Array.isArray(activeJobsRes.data) ? activeJobsRes.data : []) as Array<
    Record<string, unknown>
  >;
  const videoAssets = (Array.isArray(videoAssetsRes.data) ? videoAssetsRes.data : []) as Array<
    Record<string, unknown>
  >;
  const audioAssets = (Array.isArray(audioAssetsRes.data) ? audioAssetsRes.data : []) as Array<
    Record<string, unknown>
  >;
  const subtitles = (Array.isArray(subtitlesRes.data) ? subtitlesRes.data : []) as Array<
    Record<string, unknown>
  >;

  const activeCountByProject = new Map<string, number>();
  for (const r of runs) {
    const pid = String(r.project_id ?? "");
    if (pid && ACTIVE_STATUS_SET.has(String(r.status ?? "").trim().toLowerCase())) {
      activeCountByProject.set(pid, (activeCountByProject.get(pid) ?? 0) + 1);
    }
  }
  for (const j of activeJobs) {
    const pid = String(j.project_id ?? "");
    if (pid) {
      activeCountByProject.set(pid, (activeCountByProject.get(pid) ?? 0) + 1);
    }
  }

  // Build global Storage path reference count across ALL owner rows for shared-asset protection
  const videoPathRefIds = new Map<string, Set<string>>();
  const globalPathRefProjects = new Map<string, Set<string>>();
  const recordPathRef = (bucket: unknown, storagePath: unknown, projectId: string) => {
    const b = typeof bucket === "string" ? bucket.trim() : "";
    const p = typeof storagePath === "string" ? storagePath.trim() : "";
    if (!b || !p) return;
    const key = storageRefKey(b, p);
    const set = globalPathRefProjects.get(key) ?? new Set<string>();
    set.add(projectId);
    globalPathRefProjects.set(key, set);
  };

  const assetById = new Map<string, Record<string, unknown>>();
  for (const va of videoAssets) {
    const id = String(va.id ?? "");
    const pid = String(va.project_id ?? "");
    if (id) assetById.set(id, va);
    const b = String(va.storage_bucket ?? "");
    const p = String(va.storage_path ?? "").trim();
    if (b && p) {
      const k = storageRefKey(b, p);
      const idSet = videoPathRefIds.get(k) ?? new Set<string>();
      idSet.add(id);
      videoPathRefIds.set(k, idSet);
      recordPathRef(b, p, pid);
    }
  }
  for (const aa of audioAssets) {
    recordPathRef(aa.storage_bucket ?? "audio", aa.storage_path, String(aa.project_id ?? ""));
  }
  for (const sub of subtitles) {
    recordPathRef(sub.storage_bucket ?? "subtitles", sub.storage_path, String(sub.project_id ?? ""));
  }

  const seriesById = new Map(seriesRows.map((s) => [String(s.id ?? ""), s]));
  const trashedSeriesIdSet = new Set<string>();
  const trashedSeries: TrashedSeriesPreviewItem[] = [];

  for (const s of seriesRows) {
    const seriesId = String(s.id ?? "");
    const bible = asObj(s.continuity_bible);
    const trashedAt =
      typeof bible.trashedAt === "string" && bible.trashedAt.trim() ? bible.trashedAt.trim() : null;
    if (!seriesId || !trashedAt) continue;

    trashedSeriesIdSet.add(seriesId);
    const seriesEps = episodes.filter((ep) => String(ep.series_id ?? "") === seriesId);
    const seriesProjects = projects.filter((p) => String(p.series_id ?? "") === seriesId);
    const seriesProjectIds = new Set(seriesProjects.map((p) => String(p.id ?? "")));

    let activeProcessingCount = 0;
    for (const pid of seriesProjectIds) {
      activeProcessingCount += activeCountByProject.get(pid) ?? 0;
    }

    const seriesVideos = videoAssets.filter((va) => seriesProjectIds.has(String(va.project_id ?? "")));
    const seriesAudio = audioAssets.filter((aa) => seriesProjectIds.has(String(aa.project_id ?? "")));
    const seriesSubs = subtitles.filter((sub) => seriesProjectIds.has(String(sub.project_id ?? "")));

    const finalVideoCount = seriesVideos.filter(
      (va) =>
        va.storage_bucket === "exports" &&
        Number(va.file_size_bytes ?? 0) > 0 &&
        ["assembled_episode", "teaser_clip", "short_export"].includes(String(va.asset_type ?? ""))
    ).length;
    const rawClipCount = seriesVideos.filter((va) => va.asset_type === "raw_clip").length;

    const exclusiveKeys = new Set<string>();
    const sharedKeys = new Set<string>();
    const classifyStorage = (bucketRaw: unknown, pathRaw: unknown) => {
      const b = typeof bucketRaw === "string" ? bucketRaw.trim() : "";
      const p = typeof pathRaw === "string" ? pathRaw.trim() : "";
      if (!b || !p) return;
      const key = storageRefKey(b, p);
      const safe = normalizeDeletableStorageRef(verifiedOwnerId, b, p);
      if (!safe) {
        sharedKeys.add(key);
        return;
      }
      const refProjects = globalPathRefProjects.get(key) ?? new Set<string>();
      const referencedOutside = [...refProjects].some((pid) => !seriesProjectIds.has(pid));
      if (referencedOutside) {
        sharedKeys.add(key);
      } else {
        exclusiveKeys.add(key);
      }
    };

    for (const va of seriesVideos) classifyStorage(va.storage_bucket, va.storage_path);
    for (const aa of seriesAudio) classifyStorage(aa.storage_bucket ?? "audio", aa.storage_path);
    for (const sub of seriesSubs) classifyStorage(sub.storage_bucket ?? "subtitles", sub.storage_path);

    const safeToDelete = activeProcessingCount === 0;
    trashedSeries.push({
      seriesId,
      title: String(s.title ?? "Untitled Series"),
      trashedAt,
      episodeCount: seriesEps.length,
      projectCount: seriesProjects.length,
      finalVideoCount,
      rawClipCount,
      audioAssetCount: seriesAudio.length,
      subtitleAssetCount: seriesSubs.length,
      exclusiveStorageObjectCount: exclusiveKeys.size,
      sharedProtectedAssetCount: sharedKeys.size,
      activeProcessingCount,
      safeToDelete,
      skipReason: safeToDelete
        ? null
        : `Serial memiliki ${activeProcessingCount} proses produksi aktif dan dilewati demi keamanan.`,
    });
  }

  const trashedVideos: TrashedVideoPreviewItem[] = [];
  for (const p of projects) {
    const projectId = String(p.id ?? "");
    const projectTitle = String(p.title ?? "SHAA Anime Video");
    const seriesId = typeof p.series_id === "string" && p.series_id ? p.series_id : null;
    const seriesRow = seriesId ? seriesById.get(seriesId) ?? null : null;
    const pkg = asObj(p.packaging);
    const trashedMap = readStringMapOfObjects(pkg, "trashedVideoAssets");

    for (const [videoAssetId, entry] of Object.entries(trashedMap)) {
      const trashedAt =
        typeof entry.trashedAt === "string" && entry.trashedAt.trim()
          ? entry.trashedAt.trim()
          : null;
      if (!trashedAt) continue;

      const assetRow = assetById.get(videoAssetId) ?? null;
      const storageBucket = String(assetRow?.storage_bucket ?? entry.storageBucket ?? "exports");
      const storagePath = String(assetRow?.storage_path ?? entry.storagePath ?? "").trim();
      const assetType = String(assetRow?.asset_type ?? entry.assetType ?? "assembled_episode");
      const fileSizeBytes = Number(assetRow?.file_size_bytes ?? 0) || 0;
      const activeCount = activeCountByProject.get(projectId) ?? 0;

      let storageAction: TrashedVideoPreviewItem["storageAction"] = "no_storage_file";
      if (storagePath) {
        const safe = normalizeDeletableStorageRef(verifiedOwnerId, storageBucket, storagePath);
        const refs = videoPathRefIds.get(storageRefKey(storageBucket, storagePath));
        const sharedByOtherVideo = refs ? [...refs].some((id) => id !== videoAssetId) : false;
        if (!safe || safe.bucket !== "exports" || sharedByOtherVideo) {
          storageAction = "preserve_shared_or_protected";
        } else {
          storageAction = "delete_exclusive_export";
        }
      }

      const safeToDelete = activeCount === 0;
      trashedVideos.push({
        videoAssetId,
        title:
          assetType === "teaser_clip" ? `${projectTitle} — Teaser 30s` : projectTitle,
        projectId,
        projectTitle,
        seriesId,
        seriesTitle: seriesRow ? String(seriesRow.title ?? "") || null : null,
        assetType,
        storageBucket,
        storagePath,
        fileSizeBytes,
        trashedAt,
        safeToDelete,
        skipReason: safeToDelete
          ? null
          : `Proyek video ini masih memiliki ${activeCount} proses produksi aktif dan dilewati demi keamanan.`,
        storageAction,
        coveredByTrashedSeriesId:
          seriesId && trashedSeriesIdSet.has(seriesId) ? seriesId : null,
      });
    }
  }

  const standaloneSafeVideos = trashedVideos.filter(
    (v) => v.safeToDelete && !v.coveredByTrashedSeriesId
  ).length;
  const safeSeriesCount = trashedSeries.filter((s) => s.safeToDelete).length;
  const skippedVideos = trashedVideos.filter(
    (v) => !v.safeToDelete && !v.coveredByTrashedSeriesId
  ).length;
  const skippedSeries = trashedSeries.filter((s) => !s.safeToDelete).length;

  return {
    trashedVideos,
    trashedSeries,
    safeVideoCount: trashedVideos.filter((v) => v.safeToDelete).length,
    safeSeriesCount,
    skippedCount: skippedVideos + skippedSeries,
    totalDeletableItems: standaloneSafeVideos + safeSeriesCount,
    protectedBuckets: ["mascots", "references"] as const,
    billedCostUsd: 0,
    billedCostIdr: 0,
  };
}

/**
 * Permanently deletes a SINGLE video that is ALREADY in Trash.
 *
 * Guarantees (ZERO SQL migrations required):
 *   1. Owner-only verified (`user_id = verifiedOwnerId`).
 *   2. STRICTLY rejects active (non-trashed) videos (HTTP 400).
 *   3. STRICTLY blocks if project/run/jobs are actively processing (HTTP 409).
 *   4. Checks shared-asset cross-references & protected buckets (`mascots`/`references`) BEFORE Storage delete.
 *   5. Deletes exclusive Storage file BEFORE mutating DB; Storage failure keeps item safely in Trash for retry.
 *   6. Respects `trg_production_runs_protect` (Completed Run Protection) cleanly without disabling triggers.
 *   7. Preserves parent project, parent series, sibling episodes, audio, subtitles, cost_records, mascots, references.
 *   8. Idempotent on retry & duplicate requests!
 */
export async function permanentlyDeleteTrashedVideo(
  verifiedOwnerId: string,
  input: z.infer<typeof permanentDeleteVideoSchema>,
  deps?: TrashPermanentDeleteDeps
): Promise<PermanentDeleteVideoResult> {
  const { admin, storage } = requireAdminAndStorage(deps);
  const { videoAssetId } = input;

  // 1. Locate video_assets row (if still present) AND owner projects to inspect Trash & tombstones
  const [assetRes, projectsRes] = await Promise.all([
    admin
      .from("video_assets")
      .select("id, project_id, episode_id, asset_type, storage_bucket, storage_path, file_size_bytes")
      .eq("user_id", verifiedOwnerId)
      .eq("id", videoAssetId)
      .maybeSingle(),
    admin
      .from("projects")
      .select("id, packaging")
      .eq("user_id", verifiedOwnerId),
  ]);

  if (assetRes.error) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: true,
      message: `Gagal memeriksa aset video di database: ${sanitizeSecrets(assetRes.error.message)}`,
    });
  }

  const allProjects = (Array.isArray(projectsRes.data) ? projectsRes.data : []) as Array<
    Record<string, unknown>
  >;
  const assetRow = (assetRes.data as Record<string, unknown> | null) ?? null;

  let targetProject: Record<string, unknown> | null = null;
  if (assetRow?.project_id) {
    targetProject =
      allProjects.find((p) => String(p.id ?? "") === String(assetRow.project_id)) ?? null;
  }
  if (!targetProject) {
    targetProject =
      allProjects.find((p) => {
        const pkg = asObj(p.packaging);
        const trashed = readStringMapOfObjects(pkg, "trashedVideoAssets");
        const deletedMap = readStringMapOfObjects(pkg, "permanentlyDeletedVideoAssets");
        return Boolean(trashed[videoAssetId] || deletedMap[videoAssetId]);
      }) ?? null;
  }

  if (!targetProject) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Video di Trash tidak ditemukan untuk akun owner ini.",
    });
  }

  const projectId = String(targetProject.id ?? "");
  const currentPkg = asObj(targetProject.packaging);
  const trashedMap = readStringMapOfObjects(currentPkg, "trashedVideoAssets");
  const deletedTombstones = readStringMapOfObjects(currentPkg, "permanentlyDeletedVideoAssets");
  const trashedEntry = trashedMap[videoAssetId] ?? null;
  const isInTrash =
    typeof trashedEntry?.trashedAt === "string" && trashedEntry.trashedAt.trim().length > 0;

  // Idempotent duplicate delete check when video was ALREADY permanently deleted earlier
  if (!assetRow && !isInTrash && deletedTombstones[videoAssetId]) {
    return {
      deleted: true,
      alreadyDeleted: true,
      recoveredFromPartialState: false,
      videoAssetId,
      projectId,
      storageDeletedPaths: [],
      storageAlreadyMissingPaths: [],
      storagePreservedPaths: [],
      preservedParentProject: true,
      preservedParentSeries: true,
      preservedAudioAndSubtitles: true,
      preservedCostRecords: true,
      billedCostUsd: 0,
      billedCostIdr: 0,
    };
  }

  // STRICT GUARD: Active (non-trashed) video MUST NEVER be permanently deleted directly!
  if (!isInTrash) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Video aktif tidak dapat dihapus permanen secara langsung. Pindahkan video ke Trash terlebih dahulu.",
    });
  }

  // 2. Active production guard (HTTP 409)
  const [activeRunsRes, activeJobsRes] = await Promise.all([
    admin
      .from("production_runs")
      .select("id, status")
      .eq("user_id", verifiedOwnerId)
      .eq("project_id", projectId)
      .in("status", [...ACTIVE_PROCESSING_STATUSES])
      .limit(1),
    admin
      .from("production_jobs")
      .select("id, status")
      .eq("user_id", verifiedOwnerId)
      .eq("project_id", projectId)
      .in("status", [...ACTIVE_PROCESSING_STATUSES])
      .limit(1),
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
        "Video sedang terikat pada proses produksi aktif dan tidak dapat dihapus permanen. Tunggu selesai atau batalkan produksi terlebih dahulu.",
    });
  }

  // 3. Inspect Storage target & shared-asset cross-references
  const storageBucket = String(assetRow?.storage_bucket ?? trashedEntry?.storageBucket ?? "exports");
  const storagePath = String(assetRow?.storage_path ?? trashedEntry?.storagePath ?? "").trim();
  const storageDeletedPaths: string[] = [];
  const storageAlreadyMissingPaths: string[] = [];
  const storagePreservedPaths: string[] = [];

  if (storagePath) {
    const safeRef = normalizeDeletableStorageRef(verifiedOwnerId, storageBucket, storagePath);
    if (!safeRef || safeRef.bucket !== "exports") {
      // Protected bucket (mascots/references), non-export bucket, or unsafe path -> preserve untouched
      storagePreservedPaths.push(`${storageBucket}/${storagePath}`);
    } else {
      // Check if ANY OTHER video_assets row for this owner references the exact same Storage file
      const { data: sharedRefs, error: sharedErr } = await admin
        .from("video_assets")
        .select("id")
        .eq("user_id", verifiedOwnerId)
        .eq("storage_bucket", safeRef.bucket)
        .eq("storage_path", safeRef.path)
        .neq("id", videoAssetId)
        .limit(1);

      if (sharedErr) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: true,
          message: `Gagal memeriksa referensi aset bersama di database: ${sanitizeSecrets(sharedErr.message)}`,
        });
      }

      if (Array.isArray(sharedRefs) && sharedRefs.length > 0) {
        storagePreservedPaths.push(`${safeRef.bucket}/${safeRef.path}`);
      } else {
        // STEP A: Controlled Storage removal BEFORE DB finalization
        // If this fails, we abort cleanly BEFORE changing DB so item remains safely in Trash!
        const removed = await safeRemoveObjects(storage, verifiedOwnerId, safeRef.bucket, [
          safeRef.path,
        ]);
        storageDeletedPaths.push(...removed.deletedPaths);
        storageAlreadyMissingPaths.push(...removed.alreadyMissingPaths);
      }
    }
  }

  // 4. STEP B: Controlled DB cleanup strictly respecting `trg_production_runs_protect`
  let recoveredFromPartialState = false;
  if (assetRow) {
    const { data: linkedRunsRaw, error: runsReadErr } = await admin
      .from("production_runs")
      .select("id, status, final_video_asset_id, teaser_video_asset_id")
      .eq("user_id", verifiedOwnerId)
      .eq("project_id", projectId);

    if (runsReadErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: true,
        message: `Gagal memeriksa relasi production_runs: ${sanitizeSecrets(runsReadErr.message)}`,
      });
    }

    const linkedRuns = (Array.isArray(linkedRunsRaw) ? linkedRunsRaw : []) as Array<
      Record<string, unknown>
    >;
    const runsUsingAsFinal = linkedRuns.filter(
      (r) => String(r.final_video_asset_id ?? "") === videoAssetId
    );

    let mustPreserveAssetRowForSurvivingTeaser = false;
    const runIdsToDeleteBeforeAsset: string[] = [];

    for (const run of runsUsingAsFinal) {
      const runId = String(run.id ?? "");
      const teaserId =
        typeof run.teaser_video_asset_id === "string" && run.teaser_video_asset_id
          ? run.teaser_video_asset_id
          : null;
      const hasSurvivingSeparateTeaser =
        teaserId !== null &&
        teaserId !== videoAssetId &&
        !deletedTombstones[teaserId];

      if (hasSurvivingSeparateTeaser) {
        // Keep the run row intact so the surviving teaser stays visible; zero out deleted export size below
        mustPreserveAssetRowForSurvivingTeaser = true;
      } else if (runId) {
        // Safe to delete run FIRST so `ON DELETE SET NULL` never fires `BEFORE UPDATE` Completed Run Protection!
        // `cost_records`, `production_jobs`, `audio_assets`, `subtitles` all use ON DELETE SET NULL (preserved!).
        runIdsToDeleteBeforeAsset.push(runId);
      }
    }

    if (runIdsToDeleteBeforeAsset.length > 0) {
      const { error: delRunErr } = await admin
        .from("production_runs")
        .delete()
        .eq("user_id", verifiedOwnerId)
        .in("id", runIdsToDeleteBeforeAsset);
      if (delRunErr) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: true,
          message: `Gagal membersihkan record production_runs video: ${sanitizeSecrets(delRunErr.message)}`,
        });
      }
    }

    if (mustPreserveAssetRowForSurvivingTeaser) {
      const { error: zeroErr } = await admin
        .from("video_assets")
        .update({ file_size_bytes: 0 })
        .eq("user_id", verifiedOwnerId)
        .eq("id", videoAssetId);
      if (zeroErr) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: true,
          message: `Gagal menandai penghapusan permanen video_assets: ${sanitizeSecrets(zeroErr.message)}`,
        });
      }
    } else {
      const { error: delAssetErr } = await admin
        .from("video_assets")
        .delete()
        .eq("user_id", verifiedOwnerId)
        .eq("id", videoAssetId);
      if (delAssetErr) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: true,
          message: `Gagal menghapus record video_assets dari database: ${sanitizeSecrets(delAssetErr.message)}`,
        });
      }
    }
  } else {
    recoveredFromPartialState = true;
  }

  // 5. STEP C: Remove Trash entry & store compact permanent-delete tombstone (ONLY after Storage + DB succeeded!)
  const nextTrashed = { ...trashedMap };
  delete nextTrashed[videoAssetId];
  const nextTombstones = {
    ...deletedTombstones,
    [videoAssetId]: {
      deletedAt: new Date().toISOString(),
      storageBucket,
      storagePath,
    },
  };

  const { error: pkgErr } = await admin
    .from("projects")
    .update({
      packaging: {
        ...currentPkg,
        trashedVideoAssets: nextTrashed,
        permanentlyDeletedVideoAssets: nextTombstones,
      },
    })
    .eq("user_id", verifiedOwnerId)
    .eq("id", projectId);

  if (pkgErr) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: true,
      message: `Gagal memperbarui status Trash proyek: ${sanitizeSecrets(pkgErr.message)}`,
    });
  }

  return {
    deleted: true,
    alreadyDeleted: false,
    recoveredFromPartialState,
    videoAssetId,
    projectId,
    storageDeletedPaths,
    storageAlreadyMissingPaths,
    storagePreservedPaths,
    preservedParentProject: true,
    preservedParentSeries: true,
    preservedAudioAndSubtitles: true,
    preservedCostRecords: true,
    billedCostUsd: 0,
    billedCostIdr: 0,
  };
}

/**
 * Permanently deletes an ENTIRE SERIES that is ALREADY in Trash.
 *
 * Guarantees (ZERO SQL migrations required):
 *   1. Owner-only verified (`user_id = verifiedOwnerId`).
 *   2. STRICTLY rejects active (non-trashed) series (HTTP 400).
 *   3. Server-side validates exact `confirmSeriesTitle === series.title`.
 *   4. STRICTLY blocks if ANY episode/project/run/job in the series is actively processing (HTTP 409).
 *   5. Distinguishes exclusive series assets vs shared assets referenced outside this series & protected buckets (`mascots`/`references`).
 *   6. Executes controlled Storage deletion BEFORE DB deletion (never wipes folders/buckets; Storage failure keeps series in Trash!).
 *   7. Executes dependency-ordered DB cleanup (`production_runs` -> `video_assets` -> `audio_assets` -> `subtitles` -> `episodes` -> `projects` -> `series`) so triggers never fail and `cost_records` + other series remain 100% preserved!
 */
export async function permanentlyDeleteTrashedSeries(
  verifiedOwnerId: string,
  input: z.infer<typeof permanentDeleteSeriesSchema>,
  deps?: TrashPermanentDeleteDeps
): Promise<PermanentDeleteSeriesResult> {
  const { admin, storage } = requireAdminAndStorage(deps);
  const { seriesId } = input;

  const { data: seriesRow, error: seriesErr } = await admin
    .from("series")
    .select("id, title, status, continuity_bible")
    .eq("user_id", verifiedOwnerId)
    .eq("id", seriesId)
    .maybeSingle();

  if (seriesErr) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: true,
      message: `Gagal memeriksa serial di database: ${sanitizeSecrets(seriesErr.message)}`,
    });
  }

  if (!seriesRow) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Serial di Trash tidak ditemukan untuk akun owner ini.",
    });
  }

  const seriesTitle = String((seriesRow as Record<string, unknown>).title ?? "");
  const bible = asObj((seriesRow as Record<string, unknown>).continuity_bible);
  const trashedAt =
    typeof bible.trashedAt === "string" && bible.trashedAt.trim() ? bible.trashedAt.trim() : null;

  if (!trashedAt) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Serial aktif tidak dapat dihapus permanen secara langsung. Pindahkan serial ke Trash terlebih dahulu.",
    });
  }

  if (input.confirmSeriesTitle.trim() !== seriesTitle.trim()) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Judul konfirmasi tidak cocok persis dengan judul serial. Penghapusan permanen dibatalkan.",
    });
  }

  // Gather series episodes & strictly series-owned projects
  const [episodesRes, seriesProjectsRes] = await Promise.all([
    admin
      .from("episodes")
      .select("id, project_id")
      .eq("user_id", verifiedOwnerId)
      .eq("series_id", seriesId),
    admin
      .from("projects")
      .select("id, series_id")
      .eq("user_id", verifiedOwnerId)
      .eq("series_id", seriesId),
  ]);

  const seriesEpisodes = (Array.isArray(episodesRes.data) ? episodesRes.data : []) as Array<
    Record<string, unknown>
  >;
  const seriesProjects = (Array.isArray(seriesProjectsRes.data) ? seriesProjectsRes.data : []) as Array<
    Record<string, unknown>
  >;
  const seriesProjectIds = seriesProjects.map((p) => String(p.id ?? "")).filter(Boolean);
  const seriesProjectIdSet = new Set(seriesProjectIds);

  // Active production check across ALL projects in this series
  if (seriesProjectIds.length > 0) {
    const [activeRunsRes, activeJobsRes] = await Promise.all([
      admin
        .from("production_runs")
        .select("id, status")
        .eq("user_id", verifiedOwnerId)
        .in("project_id", seriesProjectIds)
        .in("status", [...ACTIVE_PROCESSING_STATUSES])
        .limit(1),
      admin
        .from("production_jobs")
        .select("id, status")
        .eq("user_id", verifiedOwnerId)
        .in("project_id", seriesProjectIds)
        .in("status", [...ACTIVE_PROCESSING_STATUSES])
        .limit(1),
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
          "Serial ini memiliki episode/proyek yang masih dalam proses produksi aktif dan tidak dapat dihapus permanen.",
      });
    }
  }

  // Load owner-wide assets to separate exclusive vs shared Storage objects cleanly
  const [allVideoAssetsRes, allAudioAssetsRes, allSubtitlesRes] = await Promise.all([
    admin
      .from("video_assets")
      .select("id, project_id, storage_bucket, storage_path")
      .eq("user_id", verifiedOwnerId),
    admin
      .from("audio_assets")
      .select("id, project_id, storage_bucket, storage_path")
      .eq("user_id", verifiedOwnerId),
    admin
      .from("subtitles")
      .select("id, project_id, storage_bucket, storage_path")
      .eq("user_id", verifiedOwnerId),
  ]);

  const allVideos = (Array.isArray(allVideoAssetsRes.data) ? allVideoAssetsRes.data : []) as Array<
    Record<string, unknown>
  >;
  const allAudio = (Array.isArray(allAudioAssetsRes.data) ? allAudioAssetsRes.data : []) as Array<
    Record<string, unknown>
  >;
  const allSubs = (Array.isArray(allSubtitlesRes.data) ? allSubtitlesRes.data : []) as Array<
    Record<string, unknown>
  >;

  const externalRefKeys = new Set<string>();
  const registerExternalIfOutside = (
    projectIdRaw: unknown,
    bucketRaw: unknown,
    pathRaw: unknown
  ) => {
    const pid = String(projectIdRaw ?? "");
    if (seriesProjectIdSet.has(pid)) return;
    const b = typeof bucketRaw === "string" ? bucketRaw.trim() : "";
    const p = typeof pathRaw === "string" ? pathRaw.trim() : "";
    if (b && p) externalRefKeys.add(storageRefKey(b, p));
  };

  for (const va of allVideos) registerExternalIfOutside(va.project_id, va.storage_bucket, va.storage_path);
  for (const aa of allAudio) registerExternalIfOutside(aa.project_id, aa.storage_bucket ?? "audio", aa.storage_path);
  for (const sub of allSubs) registerExternalIfOutside(sub.project_id, sub.storage_bucket ?? "subtitles", sub.storage_path);

  const seriesVideos = allVideos.filter((va) => seriesProjectIdSet.has(String(va.project_id ?? "")));
  const seriesAudio = allAudio.filter((aa) => seriesProjectIdSet.has(String(aa.project_id ?? "")));
  const seriesSubs = allSubs.filter((sub) => seriesProjectIdSet.has(String(sub.project_id ?? "")));

  const pathsByBucket = new Map<ProductionStorageBucket, Set<string>>();
  const storagePreservedSharedPaths: string[] = [];

  const enqueueExclusiveStorage = (bucketRaw: unknown, pathRaw: unknown) => {
    const b = typeof bucketRaw === "string" ? bucketRaw.trim() : "";
    const p = typeof pathRaw === "string" ? pathRaw.trim() : "";
    if (!b || !p) return;
    const safeRef = normalizeDeletableStorageRef(verifiedOwnerId, b, p);
    if (!safeRef) {
      storagePreservedSharedPaths.push(`${b}/${p}`);
      return;
    }
    if (externalRefKeys.has(storageRefKey(safeRef.bucket, safeRef.path))) {
      storagePreservedSharedPaths.push(`${safeRef.bucket}/${safeRef.path}`);
      return;
    }
    const set = pathsByBucket.get(safeRef.bucket) ?? new Set<string>();
    set.add(safeRef.path);
    pathsByBucket.set(safeRef.bucket, set);
  };

  for (const va of seriesVideos) enqueueExclusiveStorage(va.storage_bucket, va.storage_path);
  for (const aa of seriesAudio) enqueueExclusiveStorage(aa.storage_bucket ?? "audio", aa.storage_path);
  for (const sub of seriesSubs) enqueueExclusiveStorage(sub.storage_bucket ?? "subtitles", sub.storage_path);

  // STEP A: Controlled Storage deletion BEFORE DB deletion (never wipes folders/buckets; keeps series in Trash on failure!)
  const storageDeletedPaths: string[] = [];
  const storageAlreadyMissingPaths: string[] = [];
  for (const [bucket, pathSet] of pathsByBucket.entries()) {
    const removed = await safeRemoveObjects(storage, verifiedOwnerId, bucket, [...pathSet]);
    storageDeletedPaths.push(...removed.deletedPaths.map((p) => `${bucket}/${p}`));
    storageAlreadyMissingPaths.push(...removed.alreadyMissingPaths.map((p) => `${bucket}/${p}`));
  }

  // STEP B: Controlled dependency-ordered DB cleanup (series row deleted LAST so failures keep series in Trash!)
  if (seriesProjectIds.length > 0) {
    // 1. Delete production_runs FIRST so `trg_production_runs_protect` never blocks video_assets cleanup!
    //    `cost_records`, `production_jobs`, `brain_evaluations` use ON DELETE SET NULL -> preserved!
    const { error: delRunsErr } = await admin
      .from("production_runs")
      .delete()
      .eq("user_id", verifiedOwnerId)
      .in("project_id", seriesProjectIds);
    if (delRunsErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: true,
        message: `Gagal menghapus production_runs serial: ${sanitizeSecrets(delRunsErr.message)}`,
      });
    }

    // 2. Delete video_assets of series projects
    const { error: delVaErr } = await admin
      .from("video_assets")
      .delete()
      .eq("user_id", verifiedOwnerId)
      .in("project_id", seriesProjectIds);
    if (delVaErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: true,
        message: `Gagal menghapus video_assets serial: ${sanitizeSecrets(delVaErr.message)}`,
      });
    }

    // 3. Delete audio_assets of series projects
    const { error: delAaErr } = await admin
      .from("audio_assets")
      .delete()
      .eq("user_id", verifiedOwnerId)
      .in("project_id", seriesProjectIds);
    if (delAaErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: true,
        message: `Gagal menghapus audio_assets serial: ${sanitizeSecrets(delAaErr.message)}`,
      });
    }

    // 4. Delete subtitles of series projects
    const { error: delSubErr } = await admin
      .from("subtitles")
      .delete()
      .eq("user_id", verifiedOwnerId)
      .in("project_id", seriesProjectIds);
    if (delSubErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: true,
        message: `Gagal menghapus subtitles serial: ${sanitizeSecrets(delSubErr.message)}`,
      });
    }
  }

  // 5. Delete episodes of this series
  const { error: delEpErr } = await admin
    .from("episodes")
    .delete()
    .eq("user_id", verifiedOwnerId)
    .eq("series_id", seriesId);
  if (delEpErr) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: true,
      message: `Gagal menghapus episode serial: ${sanitizeSecrets(delEpErr.message)}`,
    });
  }

  // 6. Delete projects strictly belonging to this series
  if (seriesProjectIds.length > 0) {
    const { error: delProjErr } = await admin
      .from("projects")
      .delete()
      .eq("user_id", verifiedOwnerId)
      .eq("series_id", seriesId)
      .in("id", seriesProjectIds);
    if (delProjErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: true,
        message: `Gagal menghapus proyek serial: ${sanitizeSecrets(delProjErr.message)}`,
      });
    }
  }

  // 7. Delete series record LAST (guarantees series remains in Trash if any earlier step failed!)
  const { error: delSeriesErr } = await admin
    .from("series")
    .delete()
    .eq("user_id", verifiedOwnerId)
    .eq("id", seriesId);
  if (delSeriesErr) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: true,
      message: `Gagal menghapus record serial: ${sanitizeSecrets(delSeriesErr.message)}`,
    });
  }

  return {
    deleted: true,
    seriesId,
    seriesTitle,
    deletedEpisodeCount: seriesEpisodes.length,
    deletedProjectCount: seriesProjectIds.length,
    deletedVideoAssetCount: seriesVideos.length,
    deletedAudioAssetCount: seriesAudio.length,
    deletedSubtitleCount: seriesSubs.length,
    storageDeletedPaths,
    storageAlreadyMissingPaths,
    storagePreservedSharedPaths,
    protectedBucketsUntouched: ["mascots", "references"] as const,
    preservedCostRecords: true,
    billedCostUsd: 0,
    billedCostIdr: 0,
  };
}

/**
 * Safely empties Trash by iterating ONLY items verified to be in Trash for the owner,
 * applying the EXACT same individual video & series safety/dependency rules, skipping any
 * active/unsafe item cleanly, and reporting exact deleted / skipped / failed breakdown.
 * NEVER wipes entire buckets or folders.
 */
export async function emptyOwnerTrash(
  verifiedOwnerId: string,
  input: z.infer<typeof emptyTrashSchema>,
  deps?: TrashPermanentDeleteDeps
): Promise<EmptyTrashResult> {
  if (!input.confirmEmptyTrash || input.confirmPhrase !== "EMPTY TRASH") {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: 'Konfirmasi wajib mengetik persis "EMPTY TRASH".',
    });
  }

  const preview = await previewOwnerTrashDeletion(verifiedOwnerId, deps);
  const deletedVideos: EmptyTrashResult["deletedVideos"] = [];
  const deletedSeries: EmptyTrashResult["deletedSeries"] = [];
  const skippedItems: EmptyTrashSkippedItem[] = [];
  const failedItems: EmptyTrashFailedItem[] = [];
  const deletedSeriesIds = new Set<string>();

  // 1. Process trashed series first
  for (const ser of preview.trashedSeries) {
    if (!ser.safeToDelete) {
      skippedItems.push({
        itemType: "series",
        id: ser.seriesId,
        title: ser.title,
        reason: ser.skipReason ?? "Serial masih memiliki proses produksi aktif.",
      });
      continue;
    }

    try {
      const res = await permanentlyDeleteTrashedSeries(
        verifiedOwnerId,
        {
          action: "delete_series_permanently",
          seriesId: ser.seriesId,
          confirmPermanentDelete: true,
          confirmSeriesTitle: ser.title,
        },
        deps
      );
      deletedSeriesIds.add(ser.seriesId);
      deletedSeries.push({
        seriesId: res.seriesId,
        title: res.seriesTitle,
        deletedEpisodeCount: res.deletedEpisodeCount,
      });
    } catch (err) {
      failedItems.push({
        itemType: "series",
        id: ser.seriesId,
        title: ser.title,
        error: sanitizeSecrets(
          err instanceof Error ? err.message : "Gagal menghapus serial secara permanen."
        ),
        keptInTrash: true,
      });
    }
  }

  // 2. Process individual trashed videos not already cleaned up with a deleted trashed series
  for (const vid of preview.trashedVideos) {
    if (vid.coveredByTrashedSeriesId && deletedSeriesIds.has(vid.coveredByTrashedSeriesId)) {
      continue;
    }
    if (!vid.safeToDelete) {
      skippedItems.push({
        itemType: "video",
        id: vid.videoAssetId,
        title: vid.title,
        reason: vid.skipReason ?? "Video masih terikat pada proses produksi aktif.",
      });
      continue;
    }

    try {
      await permanentlyDeleteTrashedVideo(
        verifiedOwnerId,
        {
          action: "delete_video_permanently",
          videoAssetId: vid.videoAssetId,
          confirmPermanentDelete: true,
        },
        deps
      );
      deletedVideos.push({
        videoAssetId: vid.videoAssetId,
        title: vid.title,
        projectId: vid.projectId,
      });
    } catch (err) {
      failedItems.push({
        itemType: "video",
        id: vid.videoAssetId,
        title: vid.title,
        error: sanitizeSecrets(
          err instanceof Error ? err.message : "Gagal menghapus video secara permanen."
        ),
        keptInTrash: true,
      });
    }
  }

  return {
    ok: failedItems.length === 0,
    partialFailure: failedItems.length > 0,
    deletedVideos,
    deletedSeries,
    skippedItems,
    failedItems,
    totalDeleted: deletedVideos.length + deletedSeries.length,
    totalSkipped: skippedItems.length,
    totalFailed: failedItems.length,
    protectedBucketsUntouched: ["mascots", "references"] as const,
    billedCostUsd: 0,
    billedCostIdr: 0,
  };
}
