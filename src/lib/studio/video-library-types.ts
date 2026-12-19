import type { SocialMediaMetadataPackage } from "@/lib/brain/social-metadata-generator";
import type { VideoProviderId } from "@/lib/video/types";
import type { VoiceProviderId } from "@/lib/voice/manual-selection";
import type { StudioSeriesWithEpisodes } from "./draft-series-repository";

export type FinalLibraryAssetType = "assembled_episode" | "teaser_clip" | "short_export";

export type VideoExportDeliveryMode = "local_direct" | "cloud_storage";

/**
 * Identifies video exports delivered directly to the owner's local Downloads folder
 * (`<userId>/local-exports/<runId>/<file>.mp4`) so cloud Storage signed URLs & bucket
 * lookups are bypassed cleanly while preserving story/series/metadata records in Supabase.
 */
export function isLocalExportStoragePath(
  storagePath: string | null | undefined
): boolean {
  if (typeof storagePath !== "string" || !storagePath.trim()) return false;
  return /(?:^|\/)local-exports\//i.test(storagePath.trim());
}

export type VideoPublishingStatus =
  | "ai_ready"
  | "owner_edited"
  | "draft_metadata"
  | "not_generated";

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
  contentType?: "entertainment" | "informational";
  genres?: string[];
  dialogueLanguage?: "id" | "en";
  platform?: string;
  publishingStatus?: VideoPublishingStatus;
  socialMetadata?: SocialMediaMetadataPackage | null;
  thumbnailHeadline?: string;
  thumbnailBadge?: string;
  thumbnailAccentHex?: string;
  /** Video provider & model used to generate the source clips for this final video. */
  videoProvider?: VideoProviderId | null;
  videoModel?: string | null;
  /** Independent voice provider & model lineage associated with this production run. */
  voiceProvider?: VoiceProviderId | null;
  voiceModel?: string | null;
  /** True if this video's project or run currently has active/processing work (blocks deletion!). */
  isProcessing?: boolean;
  /** Soft-delete timestamp (stored in project packaging; files & DB relations preserved). */
  trashedAt?: string | null;
  /** Delivery mode: `local_direct` saves full-quality MP4 straight to PC Downloads without 50 MB cloud limit. */
  deliveryMode?: VideoExportDeliveryMode;
  /** Exact local file path recorded when delivered directly to owner's PC. */
  localFilePath?: string | null;
  /** Whether temporary raw cloud clips for this run were automatically cleaned after local save verification. */
  storageCleanedUp?: boolean;
}

export interface VideoLibrarySeriesGroup {
  series: StudioSeriesWithEpisodes;
  videos: FinalVideoLibraryItem[];
  episodesWithVideos: Array<{
    episode: StudioSeriesWithEpisodes["episodes"][number];
    videos: FinalVideoLibraryItem[];
  }>;
  completedVideosCount: number;
  activeProcessingCount: number;
}

export interface VideoLibraryProjectGroup {
  projectId: string;
  projectTitle: string;
  seriesId: string | null;
  seriesTitle: string | null;
  videos: FinalVideoLibraryItem[];
}

export interface VideoLibraryGroupedView {
  activeVideos: FinalVideoLibraryItem[];
  trashedVideos: FinalVideoLibraryItem[];
  seriesGroups: VideoLibrarySeriesGroup[];
  trashedSeries: StudioSeriesWithEpisodes[];
  projectGroups: VideoLibraryProjectGroup[];
  individualVideos: FinalVideoLibraryItem[];
}

/**
 * Pure client-safe deterministic grouping helper organizing Video Library entries into:
 * - Series groups (with episode-by-episode mapping & navigation)
 * - Project groups
 * - Individual standalone videos
 * - Soft-deleted Trash (videos & series)
 */
export function buildVideoLibraryGroups(params: {
  allVideos: ReadonlyArray<FinalVideoLibraryItem>;
  allSeries: ReadonlyArray<StudioSeriesWithEpisodes>;
}): VideoLibraryGroupedView {
  const activeVideos = params.allVideos.filter((v) => !v.trashedAt);
  const trashedVideos = params.allVideos.filter((v) => Boolean(v.trashedAt));

  const activeSeries = params.allSeries.filter((s) => !s.trashedAt);
  const trashedSeries = params.allSeries.filter((s) => Boolean(s.trashedAt));

  const seriesGroups: VideoLibrarySeriesGroup[] = activeSeries.map((series) => {
    const seriesVideos = activeVideos.filter((v) => v.seriesId === series.id);
    const episodesSorted = [...series.episodes].sort((a, b) => a.episodeNumber - b.episodeNumber);
    const episodesWithVideos = episodesSorted.map((ep) => ({
      episode: ep,
      videos: seriesVideos.filter(
        (v) => v.episodeId === ep.id || (ep.projectId !== null && v.projectId === ep.projectId)
      ),
    }));
    const activeProcessingCount = seriesVideos.filter((v) => v.isProcessing).length;
    return {
      series,
      videos: seriesVideos,
      episodesWithVideos,
      completedVideosCount: seriesVideos.length,
      activeProcessingCount,
    };
  });

  const projectMap = new Map<string, VideoLibraryProjectGroup>();
  for (const video of activeVideos) {
    const existing = projectMap.get(video.projectId);
    if (existing) {
      existing.videos.push(video);
    } else {
      projectMap.set(video.projectId, {
        projectId: video.projectId,
        projectTitle: video.projectTitle,
        seriesId: video.seriesId,
        seriesTitle: video.seriesTitle,
        videos: [video],
      });
    }
  }

  const individualVideos = activeVideos.filter((v) => !v.seriesId);

  return {
    activeVideos,
    trashedVideos,
    seriesGroups,
    trashedSeries,
    projectGroups: [...projectMap.values()],
    individualVideos,
  };
}
