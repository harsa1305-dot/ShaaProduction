"use client";

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Film,
  FolderOpen,
  Layers,
  Library,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import type { SocialMediaMetadataPackage } from "@/lib/brain/social-metadata-generator";
import type { UiLanguage } from "@/lib/i18n/types";
import type {
  SeriesDeletionImpactSummary,
  StudioSeriesWithEpisodes,
} from "@/lib/studio/draft-series-repository";
import type {
  EmptyTrashResult,
  TrashDeletionPreview,
  TrashedSeriesPreviewItem,
} from "@/lib/studio/trash-permanent-delete";
import {
  buildVideoLibraryGroups,
  isLocalExportStoragePath,
  type FinalVideoLibraryItem,
  type VideoPublishingStatus,
} from "@/lib/studio/video-library-types";
import { SocialMediaMetadataPanel } from "./SocialMediaMetadataPanel";

type LibraryTab = "all" | "series" | "projects" | "individual" | "trash";
type SortOption = "newest" | "oldest" | "title" | "duration";

interface VideoLibraryClientProps {
  lang: UiLanguage;
  initialVideos: FinalVideoLibraryItem[];
  initialTrashedVideos: FinalVideoLibraryItem[];
  initialSeries: StudioSeriesWithEpisodes[];
  initialTrashedSeries: StudioSeriesWithEpisodes[];
  initialTab?: LibraryTab;
  initialSelectedVideoId?: string | null;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  const rounded = Math.round(seconds);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return mins > 0 ? `${mins}m ${String(secs).padStart(2, "0")}s` : `${secs}s`;
}

function formatDate(iso: string, lang: UiLanguage): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(lang === "id" ? "id-ID" : "en-US", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function publishingBadge(status: VideoPublishingStatus | undefined, isId: boolean) {
  if (status === "ai_ready") {
    return {
      label: isId ? "AI Metadata Siap" : "AI Metadata Ready",
      cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
    };
  }
  if (status === "owner_edited") {
    return {
      label: isId ? "Metadata Diedit Owner" : "Metadata Edited",
      cls: "bg-sky-500/15 text-sky-300 border-sky-500/35",
    };
  }
  if (status === "draft_metadata") {
    return {
      label: isId ? "Draft Metadata" : "Draft Metadata",
      cls: "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35",
    };
  }
  return {
    label: isId ? "Metadata Belum Dibuat" : "No Metadata Yet",
    cls: "bg-white/[0.06] text-gray-300 border-white/15",
  };
}

export function VideoLibraryClient({
  lang,
  initialVideos,
  initialTrashedVideos,
  initialSeries,
  initialTrashedSeries,
  initialTab = "all",
  initialSelectedVideoId = null,
}: VideoLibraryClientProps) {
  const isId = lang === "id";
  const [videos, setVideos] = useState<FinalVideoLibraryItem[]>(initialVideos);
  const [trashedVideos, setTrashedVideos] =
    useState<FinalVideoLibraryItem[]>(initialTrashedVideos);
  const [seriesList, setSeriesList] = useState<StudioSeriesWithEpisodes[]>(initialSeries);
  const [trashedSeries, setTrashedSeries] =
    useState<StudioSeriesWithEpisodes[]>(initialTrashedSeries);

  const [tab, setTab] = useState<LibraryTab>(initialTab);
  const [searchQuery, setSearchQuery] = useState("");
  const [contentFilter, setContentFilter] = useState<"all" | "entertainment" | "informational">(
    "all"
  );
  const [ratioFilter, setRatioFilter] = useState<"all" | "16:9" | "9:16">("all");
  const [langFilter, setLangFilter] = useState<"all" | "id" | "en">("all");
  const [pubFilter, setPubFilter] = useState<"all" | VideoPublishingStatus>("all");
  const [sortBy, setSortBy] = useState<SortOption>("newest");

  const [selectedVideoId, setSelectedVideoId] = useState<string | null>(initialSelectedVideoId);
  const [signedUrls, setSignedUrls] = useState<Record<string, string>>({});
  const [loadingAssetId, setLoadingAssetId] = useState<string | null>(null);
  const [copiedLocalPathId, setCopiedLocalPathId] = useState<string | null>(null);
  const [errorByAssetId, setErrorByAssetId] = useState<Record<string, string>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  // Soft-delete modal states (Individual Video + Series with impact preview)
  const [videoTrashTarget, setVideoTrashTarget] = useState<FinalVideoLibraryItem | null>(null);
  const [submittingVideoTrash, setSubmittingVideoTrash] = useState(false);

  const [seriesDeleteTarget, setSeriesDeleteTarget] = useState<StudioSeriesWithEpisodes | null>(
    null
  );
  const [seriesImpact, setSeriesImpact] = useState<SeriesDeletionImpactSummary | null>(null);
  const [loadingSeriesImpact, setLoadingSeriesImpact] = useState(false);
  const [confirmSeriesTitle, setConfirmSeriesTitle] = useState("");
  const [submittingSeriesTrash, setSubmittingSeriesTrash] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  // Permanent Delete & Empty Trash modal states (strictly for items already in Trash!)
  const [permDeleteVideoTarget, setPermDeleteVideoTarget] =
    useState<FinalVideoLibraryItem | null>(null);
  const [submittingPermDeleteVideo, setSubmittingPermDeleteVideo] = useState(false);

  const [permDeleteSeriesTarget, setPermDeleteSeriesTarget] =
    useState<StudioSeriesWithEpisodes | null>(null);
  const [permSeriesPreview, setPermSeriesPreview] =
    useState<TrashedSeriesPreviewItem | null>(null);
  const [loadingPermSeriesPreview, setLoadingPermSeriesPreview] = useState(false);
  const [confirmPermSeriesTitle, setConfirmPermSeriesTitle] = useState("");
  const [submittingPermDeleteSeries, setSubmittingPermDeleteSeries] = useState(false);

  const [emptyTrashModalOpen, setEmptyTrashModalOpen] = useState(false);
  const [emptyTrashPreview, setEmptyTrashPreview] = useState<TrashDeletionPreview | null>(null);
  const [loadingEmptyTrashPreview, setLoadingEmptyTrashPreview] = useState(false);
  const [confirmEmptyTrashPhrase, setConfirmEmptyTrashPhrase] = useState("");
  const [submittingEmptyTrash, setSubmittingEmptyTrash] = useState(false);

  const allVideosCombined = useMemo(
    () => [...videos, ...trashedVideos],
    [videos, trashedVideos]
  );
  const allSeriesCombined = useMemo(
    () => [...seriesList, ...trashedSeries],
    [seriesList, trashedSeries]
  );

  const grouped = useMemo(
    () =>
      buildVideoLibraryGroups({
        allVideos: allVideosCombined,
        allSeries: allSeriesCombined,
      }),
    [allVideosCombined, allSeriesCombined]
  );

  const filterAndSortVideos = useCallback(
    (list: ReadonlyArray<FinalVideoLibraryItem>) => {
      const q = searchQuery.trim().toLowerCase();
      const filtered = list.filter((v) => {
        if (contentFilter !== "all" && (v.contentType ?? "entertainment") !== contentFilter) {
          return false;
        }
        if (ratioFilter !== "all" && v.aspectRatio !== ratioFilter) return false;
        if (langFilter !== "all" && (v.dialogueLanguage ?? "id") !== langFilter) return false;
        if (pubFilter !== "all" && (v.publishingStatus ?? "not_generated") !== pubFilter) {
          return false;
        }
        if (q) {
          const hay = [
            v.title,
            v.projectTitle,
            v.seriesTitle ?? "",
            v.episodeTitle ?? "",
            ...(v.genres ?? []),
            ...(v.socialMetadata?.hashtags ?? []),
            ...(v.socialMetadata?.youtubeTags ?? []),
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      return [...filtered].sort((a, b) => {
        if (sortBy === "oldest") return a.completedAt.localeCompare(b.completedAt);
        if (sortBy === "title") return a.title.localeCompare(b.title);
        if (sortBy === "duration") return b.durationSeconds - a.durationSeconds;
        return b.completedAt.localeCompare(a.completedAt);
      });
    },
    [contentFilter, langFilter, pubFilter, ratioFilter, searchQuery, sortBy]
  );

  const filteredActiveVideos = useMemo(
    () => filterAndSortVideos(grouped.activeVideos),
    [filterAndSortVideos, grouped.activeVideos]
  );

  const filteredIndividualVideos = useMemo(
    () => filterAndSortVideos(grouped.individualVideos),
    [filterAndSortVideos, grouped.individualVideos]
  );

  const filteredSeriesGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return grouped.seriesGroups.filter((g) => {
      if (contentFilter !== "all" && g.series.contentType !== contentFilter) return false;
      if (ratioFilter !== "all" && g.series.aspectRatio !== ratioFilter) return false;
      if (langFilter !== "all" && g.series.dialogueLanguage !== langFilter) return false;
      if (q) {
        const hay = [
          g.series.title,
          g.series.synopsis,
          ...g.series.genres,
          ...g.series.episodes.map((e) => e.title),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [contentFilter, grouped.seriesGroups, langFilter, ratioFilter, searchQuery]);

  const selectedVideo = useMemo(
    () => allVideosCombined.find((v) => v.videoAssetId === selectedVideoId) ?? null,
    [allVideosCombined, selectedVideoId]
  );

  // Sibling episode videos for smooth episode-to-episode navigation in Video Detail view
  const siblingEpisodeVideos = useMemo(() => {
    if (!selectedVideo?.seriesId) return [];
    return grouped.activeVideos
      .filter((v) => v.seriesId === selectedVideo.seriesId && v.assetType !== "teaser_clip")
      .sort((a, b) => (a.episodeNumber ?? 999) - (b.episodeNumber ?? 999));
  }, [grouped.activeVideos, selectedVideo]);

  const currentSiblingIdx = useMemo(() => {
    if (!selectedVideo) return -1;
    return siblingEpisodeVideos.findIndex((v) => v.videoAssetId === selectedVideo.videoAssetId);
  }, [selectedVideo, siblingEpisodeVideos]);

  const refreshLibrary = useCallback(async () => {
    setRefreshing(true);
    setBanner(null);
    try {
      const res = await fetch("/api/studio/videos?includeTrashed=1", {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      const data = (await res.json()) as {
        ok?: boolean;
        videos?: FinalVideoLibraryItem[];
        trashedVideos?: FinalVideoLibraryItem[];
        seriesList?: StudioSeriesWithEpisodes[];
        trashedSeries?: StudioSeriesWithEpisodes[];
        error?: string;
      };
      if (!res.ok || !Array.isArray(data.videos)) {
        throw new Error(
          data.error ??
            (isId ? "Gagal menyegarkan Video Library." : "Failed to refresh Video Library.")
        );
      }
      setVideos(data.videos);
      setTrashedVideos(data.trashedVideos ?? []);
      if (Array.isArray(data.seriesList)) setSeriesList(data.seriesList);
      if (Array.isArray(data.trashedSeries)) setTrashedSeries(data.trashedSeries);
    } catch (err) {
      setBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Failed to refresh Video Library.",
      });
    } finally {
      setRefreshing(false);
    }
  }, [isId]);

  const isLocalDirectVideo = useCallback(
    (video: FinalVideoLibraryItem) =>
      video.deliveryMode === "local_direct" || isLocalExportStoragePath(video.storagePath),
    []
  );

  const handleCopyLocalPath = useCallback(async (video: FinalVideoLibraryItem) => {
    const targetPath = video.localFilePath || video.storagePath;
    try {
      await navigator.clipboard.writeText(targetPath);
      setCopiedLocalPathId(video.videoAssetId);
      setTimeout(() => setCopiedLocalPathId(null), 1800);
    } catch {
      // Clipboard blocked in non-HTTPS context
    }
  }, []);

  const loadSignedUrl = useCallback(
    async (video: FinalVideoLibraryItem, download = false) => {
      if (isLocalDirectVideo(video)) {
        return;
      }
      setLoadingAssetId(video.videoAssetId);
      setErrorByAssetId((prev) => {
        const next = { ...prev };
        delete next[video.videoAssetId];
        return next;
      });
      try {
        const endpoint = download ? video.downloadUrl : video.playbackUrl;
        const res = await fetch(endpoint, {
          headers: { Accept: "application/json" },
          cache: "no-store",
        });
        const data = (await res.json()) as { signedUrl?: string; error?: string };
        if (!res.ok || !data.signedUrl) {
          throw new Error(
            data.error ??
              (isId
                ? "Gagal membuat tautan putar privat dari Supabase Storage."
                : "Failed to create private playback URL.")
          );
        }
        if (download) {
          window.open(data.signedUrl, "_blank", "noopener,noreferrer");
        } else {
          setSignedUrls((prev) => ({
            ...prev,
            [video.videoAssetId]: data.signedUrl!,
          }));
        }
      } catch (err) {
        setErrorByAssetId((prev) => ({
          ...prev,
          [video.videoAssetId]:
            err instanceof Error ? err.message : "Failed to load video stream.",
        }));
      } finally {
        setLoadingAssetId(null);
      }
    },
    [isId, isLocalDirectVideo]
  );

  const handleOpenDetail = useCallback(
    (video: FinalVideoLibraryItem) => {
      setSelectedVideoId(video.videoAssetId);
      if (!isLocalDirectVideo(video) && !signedUrls[video.videoAssetId]) {
        void loadSignedUrl(video, false);
      }
    },
    [isLocalDirectVideo, loadSignedUrl, signedUrls]
  );

  const handleMetadataUpdated = useCallback(
    (productionRunId: string, updatedMeta: SocialMediaMetadataPackage) => {
      const nextStatus: VideoPublishingStatus =
        updatedMeta.generationSource === "owner_edited"
          ? "owner_edited"
          : updatedMeta.generationSource === "ai_brain_deepseek"
            ? "ai_ready"
            : "draft_metadata";
      const patchList = (list: FinalVideoLibraryItem[]) =>
        list.map((v) =>
          v.productionRunId === productionRunId
            ? { ...v, socialMetadata: updatedMeta, publishingStatus: nextStatus }
            : v
        );
      setVideos(patchList);
      setTrashedVideos(patchList);
    },
    []
  );

  const confirmSoftDeleteVideo = useCallback(async () => {
    if (!videoTrashTarget) return;
    setSubmittingVideoTrash(true);
    setBanner(null);
    try {
      const res = await fetch("/api/studio/videos", {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          videoAssetId: videoTrashTarget.videoAssetId,
          confirmSoftDelete: true,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        throw new Error(
          data.error ??
            (isId ? "Gagal memindahkan video ke Trash." : "Failed to move video to Trash.")
        );
      }
      if (selectedVideoId === videoTrashTarget.videoAssetId) {
        setSelectedVideoId(null);
      }
      setVideoTrashTarget(null);
      await refreshLibrary();
      setBanner({
        tone: "ok",
        text: isId
          ? "Video dipindahkan ke Trash (soft-delete). Serial induk, episode lain, dan file Storage tetap aman serta dapat dipulihkan kapan saja."
          : "Video moved to Trash (soft-delete). Parent series, sibling episodes, and Storage files remain preserved and restorable.",
      });
    } catch (err) {
      setBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Failed to soft-delete video.",
      });
    } finally {
      setSubmittingVideoTrash(false);
    }
  }, [isId, refreshLibrary, selectedVideoId, videoTrashTarget]);

  const handleRestoreVideo = useCallback(
    async (videoAssetId: string) => {
      setRestoringId(videoAssetId);
      setBanner(null);
      try {
        const res = await fetch("/api/studio/videos", {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ videoAssetId, action: "restore" }),
        });
        const data = (await res.json()) as { ok?: boolean; error?: string };
        if (!res.ok) {
          throw new Error(
            data.error ?? (isId ? "Gagal memulihkan video." : "Failed to restore video.")
          );
        }
        await refreshLibrary();
        setBanner({
          tone: "ok",
          text: isId
            ? "Video berhasil dipulihkan ke Video Library aktif."
            : "Video restored to active Video Library.",
        });
      } catch (err) {
        setBanner({
          tone: "err",
          text: err instanceof Error ? err.message : "Failed to restore video.",
        });
      } finally {
        setRestoringId(null);
      }
    },
    [isId, refreshLibrary]
  );

  const openSeriesDeleteModal = useCallback(
    async (series: StudioSeriesWithEpisodes) => {
      setSeriesDeleteTarget(series);
      setSeriesImpact(null);
      setConfirmSeriesTitle("");
      setLoadingSeriesImpact(true);
      try {
        const res = await fetch(
          `/api/studio/series?impactSeriesId=${encodeURIComponent(series.id)}`,
          { headers: { Accept: "application/json" }, cache: "no-store" }
        );
        const data = (await res.json()) as {
          ok?: boolean;
          impact?: SeriesDeletionImpactSummary;
          error?: string;
        };
        if (!res.ok || !data.impact) {
          throw new Error(data.error ?? "Failed to inspect series deletion impact.");
        }
        setSeriesImpact(data.impact);
      } catch (err) {
        setBanner({
          tone: "err",
          text: err instanceof Error ? err.message : "Failed to inspect series impact.",
        });
        setSeriesDeleteTarget(null);
      } finally {
        setLoadingSeriesImpact(false);
      }
    },
    []
  );

  const confirmSoftDeleteSeries = useCallback(async () => {
    if (!seriesDeleteTarget) return;
    setSubmittingSeriesTrash(true);
    setBanner(null);
    try {
      const res = await fetch("/api/studio/series", {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          seriesId: seriesDeleteTarget.id,
          confirmDelete: true,
          confirmSeriesTitle: confirmSeriesTitle.trim(),
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        throw new Error(
          data.error ??
            (isId ? "Gagal memindahkan serial ke Trash." : "Failed to move series to Trash.")
        );
      }
      setSeriesDeleteTarget(null);
      setSeriesImpact(null);
      setConfirmSeriesTitle("");
      await refreshLibrary();
      setBanner({
        tone: "ok",
        text: isId
          ? "Serial berhasil dipindahkan ke Trash (soft-delete). File video, audio, subtitle, dan referensi maskot bersama tetap aman dan dapat dipulihkan dari tab Trash."
          : "Series moved to Trash (soft-delete). Video files, audio, subtitles, and shared mascot references remain preserved and restorable from Trash.",
      });
    } catch (err) {
      setBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Failed to soft-delete series.",
      });
    } finally {
      setSubmittingSeriesTrash(false);
    }
  }, [confirmSeriesTitle, isId, refreshLibrary, seriesDeleteTarget]);

  const handleRestoreSeries = useCallback(
    async (seriesId: string) => {
      setRestoringId(seriesId);
      setBanner(null);
      try {
        const res = await fetch("/api/studio/series", {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ seriesId, restoreFromTrash: true }),
        });
        const data = (await res.json()) as { updated?: boolean; error?: string };
        if (!res.ok) {
          throw new Error(
            data.error ?? (isId ? "Gagal memulihkan serial." : "Failed to restore series.")
          );
        }
        await refreshLibrary();
        setBanner({
          tone: "ok",
          text: isId
            ? "Serial berhasil dipulihkan dari Trash."
            : "Series restored from Trash.",
        });
      } catch (err) {
        setBanner({
          tone: "err",
          text: err instanceof Error ? err.message : "Failed to restore series.",
        });
      } finally {
        setRestoringId(null);
      }
    },
    [isId, refreshLibrary]
  );

  const confirmPermanentDeleteVideo = useCallback(async () => {
    if (!permDeleteVideoTarget) return;
    setSubmittingPermDeleteVideo(true);
    setBanner(null);
    try {
      const res = await fetch("/api/studio/trash", {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: "delete_video_permanently",
          videoAssetId: permDeleteVideoTarget.videoAssetId,
          confirmPermanentDelete: true,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        deleted?: boolean;
        storageDeletedPaths?: string[];
        storagePreservedPaths?: string[];
        error?: string;
      };
      if (!res.ok || !data.deleted) {
        throw new Error(
          data.error ??
            (isId
              ? "Gagal menghapus video secara permanen. Item tetap aman di Trash."
              : "Failed to permanently delete video. Item remains safely in Trash.")
        );
      }
      const deletedTitle = permDeleteVideoTarget.title;
      setPermDeleteVideoTarget(null);
      await refreshLibrary();
      setBanner({
        tone: "ok",
        text: isId
          ? `Video "${deletedTitle}" berhasil dihapus permanen. Proyek induk, serial, episode lain, audio, subtitle, dan referensi maskot tetap aman.`
          : `Video "${deletedTitle}" permanently deleted. Parent project, series, sibling episodes, audio, subtitles, and shared mascot references remain preserved.`,
      });
    } catch (err) {
      setBanner({
        tone: "err",
        text:
          err instanceof Error
            ? err.message
            : isId
              ? "Penghapusan permanen gagal; item tetap di Trash."
              : "Permanent deletion failed; item kept in Trash.",
      });
    } finally {
      setSubmittingPermDeleteVideo(false);
    }
  }, [isId, permDeleteVideoTarget, refreshLibrary]);

  const openPermanentDeleteSeriesModal = useCallback(
    async (series: StudioSeriesWithEpisodes) => {
      setPermDeleteSeriesTarget(series);
      setPermSeriesPreview(null);
      setConfirmPermSeriesTitle("");
      setLoadingPermSeriesPreview(true);
      setBanner(null);
      try {
        const res = await fetch("/api/studio/trash", {
          headers: { Accept: "application/json" },
          cache: "no-store",
        });
        const data = (await res.json()) as {
          ok?: boolean;
          preview?: TrashDeletionPreview;
          error?: string;
        };
        if (!res.ok || !data.preview) {
          throw new Error(data.error ?? "Failed to inspect permanent deletion impact.");
        }
        const matched =
          data.preview.trashedSeries.find((s) => s.seriesId === series.id) ?? null;
        if (!matched) {
          throw new Error(
            isId
              ? "Serial tidak ditemukan di Trash. Muat ulang halaman dan coba lagi."
              : "Series was not found in Trash. Refresh and try again."
          );
        }
        setPermSeriesPreview(matched);
      } catch (err) {
        setBanner({
          tone: "err",
          text: err instanceof Error ? err.message : "Failed to inspect series Trash impact.",
        });
        setPermDeleteSeriesTarget(null);
      } finally {
        setLoadingPermSeriesPreview(false);
      }
    },
    [isId]
  );

  const confirmPermanentDeleteSeries = useCallback(async () => {
    if (!permDeleteSeriesTarget) return;
    setSubmittingPermDeleteSeries(true);
    setBanner(null);
    try {
      const res = await fetch("/api/studio/trash", {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: "delete_series_permanently",
          seriesId: permDeleteSeriesTarget.id,
          confirmPermanentDelete: true,
          confirmSeriesTitle: confirmPermSeriesTitle.trim(),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        deleted?: boolean;
        seriesTitle?: string;
        deletedEpisodeCount?: number;
        storageDeletedPaths?: string[];
        error?: string;
      };
      if (!res.ok || !data.deleted) {
        throw new Error(
          data.error ??
            (isId
              ? "Gagal menghapus serial secara permanen. Serial tetap aman di Trash."
              : "Failed to permanently delete series. Series remains safely in Trash.")
        );
      }
      const deletedTitle = data.seriesTitle ?? permDeleteSeriesTarget.title;
      setPermDeleteSeriesTarget(null);
      setPermSeriesPreview(null);
      setConfirmPermSeriesTitle("");
      await refreshLibrary();
      setBanner({
        tone: "ok",
        text: isId
          ? `Serial "${deletedTitle}" (${data.deletedEpisodeCount ?? 0} episode) berhasil dihapus permanen. Aset bersama, referensi maskot, serial lain, dan riwayat biaya tetap aman.`
          : `Series "${deletedTitle}" (${data.deletedEpisodeCount ?? 0} episodes) permanently deleted. Shared assets, mascot references, other series, and cost history remain preserved.`,
      });
    } catch (err) {
      setBanner({
        tone: "err",
        text:
          err instanceof Error
            ? err.message
            : isId
              ? "Penghapusan permanen serial gagal; item tetap di Trash."
              : "Series permanent deletion failed; item kept in Trash.",
      });
    } finally {
      setSubmittingPermDeleteSeries(false);
    }
  }, [confirmPermSeriesTitle, isId, permDeleteSeriesTarget, refreshLibrary]);

  const openEmptyTrashModal = useCallback(async () => {
    setEmptyTrashModalOpen(true);
    setEmptyTrashPreview(null);
    setConfirmEmptyTrashPhrase("");
    setLoadingEmptyTrashPreview(true);
    setBanner(null);
    try {
      const res = await fetch("/api/studio/trash", {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      const data = (await res.json()) as {
        ok?: boolean;
        preview?: TrashDeletionPreview;
        error?: string;
      };
      if (!res.ok || !data.preview) {
        throw new Error(data.error ?? "Failed to load Trash preview.");
      }
      setEmptyTrashPreview(data.preview);
    } catch (err) {
      setBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Failed to load Trash preview.",
      });
      setEmptyTrashModalOpen(false);
    } finally {
      setLoadingEmptyTrashPreview(false);
    }
  }, []);

  const confirmEmptyTrash = useCallback(async () => {
    setSubmittingEmptyTrash(true);
    setBanner(null);
    try {
      const res = await fetch("/api/studio/trash", {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: "empty_trash",
          confirmEmptyTrash: true,
          confirmPhrase: confirmEmptyTrashPhrase.trim(),
        }),
      });
      const data = (await res.json()) as Partial<EmptyTrashResult> & { error?: string };
      if (!res.ok && res.status !== 207) {
        throw new Error(
          data.error ??
            (isId
              ? "Gagal mengosongkan Trash. Item yang gagal tetap aman di Trash."
              : "Failed to empty Trash. Failed items remain safely in Trash.")
        );
      }
      setEmptyTrashModalOpen(false);
      setEmptyTrashPreview(null);
      setConfirmEmptyTrashPhrase("");
      await refreshLibrary();
      const deletedCount = data.totalDeleted ?? 0;
      const skippedCount = data.totalSkipped ?? 0;
      const failedCount = data.totalFailed ?? 0;
      if (failedCount > 0) {
        setBanner({
          tone: "err",
          text: isId
            ? `Empty Trash selesai sebagian: ${deletedCount} dihapus permanen, ${skippedCount} dilewati (aktif/tidak aman), ${failedCount} gagal dan tetap dipertahankan di Trash untuk dicoba ulang.`
            : `Empty Trash partially completed: ${deletedCount} permanently deleted, ${skippedCount} skipped (active/unsafe), ${failedCount} failed and kept safely in Trash for retry.`,
        });
      } else {
        setBanner({
          tone: "ok",
          text: isId
            ? `Trash selesai dibersihkan: ${deletedCount} item dihapus permanen${skippedCount > 0 ? `, ${skippedCount} item aktif dilewati demi keamanan` : ""}. Referensi maskot & aset bersama tetap aman.`
            : `Trash emptied safely: ${deletedCount} item(s) permanently deleted${skippedCount > 0 ? `, ${skippedCount} active item(s) safely skipped` : ""}. Shared assets & mascot references preserved.`,
        });
      }
    } catch (err) {
      setBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Failed to empty Trash.",
      });
    } finally {
      setSubmittingEmptyTrash(false);
    }
  }, [confirmEmptyTrashPhrase, isId, refreshLibrary]);

  const aiMetadataReadyCount = useMemo(
    () =>
      grouped.activeVideos.filter(
        (v) => v.publishingStatus === "ai_ready" || v.publishingStatus === "owner_edited"
      ).length,
    [grouped.activeVideos]
  );

  const trashTotalCount = grouped.trashedVideos.length + grouped.trashedSeries.length;

  const renderVideoCard = (video: FinalVideoLibraryItem) => {
    const activeSrc = signedUrls[video.videoAssetId] ?? null;
    const isLoading = loadingAssetId === video.videoAssetId;
    const assetErr = errorByAssetId[video.videoAssetId] ?? null;
    const pub = publishingBadge(video.publishingStatus, isId);
    const accent = video.thumbnailAccentHex ?? "#E11D48";

    return (
      <article
        key={video.videoAssetId}
        className="rounded-2xl bg-[#0D0E15] border border-white/10 hover:border-white/20 transition-colors overflow-hidden flex flex-col justify-between"
      >
        <div className="space-y-3">
          {/* Thumbnail / Inline Preview */}
          {activeSrc ? (
            <div className="bg-black border-b border-white/10">
              <video
                key={activeSrc}
                src={activeSrc}
                controls
                playsInline
                preload="metadata"
                className="w-full h-52 object-contain bg-black"
                onError={() => {
                  setErrorByAssetId((prev) => ({
                    ...prev,
                    [video.videoAssetId]: isId
                      ? "Tautan putar kadaluwarsa. Klik Putar lagi untuk membuat signed URL baru."
                      : "Signed URL expired. Click Play again to refresh.",
                  }));
                }}
              />
            </div>
          ) : (
            <div
              className="relative h-44 px-5 py-4 flex flex-col justify-between border-b border-white/8"
              style={{
                backgroundImage: `radial-gradient(circle at 85% 18%, ${accent}33, transparent 58%), linear-gradient(135deg, #12131D 0%, #090A0F 100%)`,
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-black/55 text-white border border-white/15">
                  {video.thumbnailBadge ?? "SHAA PRODUCTIONS"}
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-black/55 text-gray-200 border border-white/15">
                  {video.aspectRatio} · {video.exportResolution} · {video.fps} FPS
                </span>
              </div>

              <div className="space-y-2">
                <p className="text-sm font-extrabold text-white line-clamp-2 drop-shadow">
                  {video.thumbnailHeadline ?? video.title}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={() => void loadSignedUrl(video, false)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-3 py-1.5 text-[11px] font-bold text-white shadow-md shadow-[#E11D48]/30 cursor-pointer disabled:opacity-55"
                  >
                    {isLoading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    <span>{isId ? "Preview Video" : "Preview Video"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenDetail(video)}
                    className="inline-flex items-center gap-1 rounded-xl bg-white/[0.1] hover:bg-white/[0.18] px-3 py-1.5 text-[11px] font-semibold text-white cursor-pointer"
                  >
                    <span>{isId ? "Detail & Metadata" : "Details & Metadata"}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="px-4 space-y-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                <CheckCircle2 className="h-3 w-3" />
                {video.assetType === "teaser_clip"
                  ? "Teaser 30s"
                  : isId
                    ? "Selesai"
                    : "Completed"}
              </span>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${pub.cls}`}>
                {pub.label}
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-white/[0.06] text-gray-300 border border-white/10">
                {(video.dialogueLanguage ?? "id").toUpperCase()}
              </span>
              {video.videoProvider && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[#F59E0B]/12 text-[#FBBF24] border border-[#F59E0B]/30">
                  {video.videoProvider === "kiosapi_id" ? "Kiosapi.id" : "KiosAPI.com"}
                  {video.videoModel ? ` · ${video.videoModel}` : ""}
                </span>
              )}
              {video.hasNativeAudio && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-sky-500/10 text-sky-300 border border-sky-500/25">
                  <Volume2 className="h-2.5 w-2.5" />
                  Audio
                </span>
              )}
              {video.isProcessing && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                  {isId ? "Sedang Diproses" : "Processing"}
                </span>
              )}
            </div>

            <div>
              <h3 className="text-sm font-bold text-white line-clamp-1" title={video.title}>
                {video.title}
              </h3>
              <p className="text-[11px] text-gray-400 truncate mt-0.5">
                {video.seriesTitle
                  ? `${video.seriesTitle}${video.episodeNumber ? ` · EP ${String(video.episodeNumber).padStart(2, "0")}` : ""}`
                  : isId
                    ? `Video Individual · ${video.projectTitle}`
                    : `Standalone Video · ${video.projectTitle}`}
              </p>
            </div>

            {assetErr && (
              <p className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/25 rounded-lg px-3 py-2">
                {assetErr}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] text-gray-400">
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3 text-[#F59E0B]" />
                {formatDuration(video.durationSeconds)}
              </span>
              <span>{formatBytes(video.fileSizeBytes)}</span>
              <span>{formatDate(video.completedAt, lang)}</span>
            </div>
          </div>
        </div>

        <div className="mt-4 px-4 py-3 bg-white/[0.02] border-t border-white/8 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleOpenDetail(video)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#E11D48]/15 hover:bg-[#E11D48]/25 border border-[#E11D48]/35 px-2.5 py-1.5 text-[11px] font-bold text-rose-200 cursor-pointer"
            >
              <Play className="h-3 w-3" />
              <span>{isId ? "Buka & Metadata" : "Open & Metadata"}</span>
            </button>
            {isLocalDirectVideo(video) ? (
              <button
                type="button"
                onClick={() => void handleCopyLocalPath(video)}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-200 cursor-pointer"
              >
                <Copy className="h-3 w-3" />
                <span>
                  {copiedLocalPathId === video.videoAssetId
                    ? isId
                      ? "Tersalin"
                      : "Copied"
                    : isId
                      ? "Lokal PC"
                      : "Local PC"}
                </span>
              </button>
            ) : (
              <button
                type="button"
                disabled={isLoading}
                onClick={() => void loadSignedUrl(video, true)}
                className="inline-flex items-center gap-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] px-2.5 py-1.5 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                <Download className="h-3 w-3" />
                <span>MP4</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Link
              href={video.productionRoomUrl}
              prefetch={false}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#F59E0B] hover:text-[#FBBF24]"
            >
              <span>Studio</span>
              <ExternalLink className="h-3 w-3" />
            </Link>
            <button
              type="button"
              disabled={Boolean(video.isProcessing)}
              title={
                video.isProcessing
                  ? isId
                    ? "Video sedang diproses dan tidak dapat dihapus"
                    : "Video is currently processing and cannot be deleted"
                  : isId
                    ? "Pindahkan video ke Trash (soft-delete)"
                    : "Move video to Trash (soft-delete)"
              }
              onClick={() => setVideoTrashTarget(video)}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/25 px-2 py-1.5 text-[11px] font-semibold text-rose-300 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header & Refresh */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1.5">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#E11D48]">
            SHAA Video Library & Series Manager
          </p>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
            {isId ? "Video Library & Manajemen Serial" : "Video Library & Series Manager"}
          </h1>
          <p className="text-sm text-gray-400 max-w-3xl">
            {isId
              ? "Tonton semua video anime final, kelola serial & navigasi episode, susun metadata sosial media AI Brain (deepseek-v4-flash) untuk TikTok & YouTube, serta kelola Trash dengan aman tanpa hard-delete otomatis."
              : "Watch all completed anime videos, manage series & episode navigation, edit AI Brain (deepseek-v4-flash) social publishing metadata for TikTok & YouTube, and safely manage Trash without automatic hard-deletes."}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void refreshLibrary()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-3.5 py-2 text-xs font-semibold text-white cursor-pointer disabled:opacity-55"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>{isId ? "Segarkan" : "Refresh"}</span>
          </button>
          <Link
            href="/create"
            prefetch={false}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-4 py-2 text-xs font-bold text-white shadow-lg shadow-[#E11D48]/25"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{isId ? "Buat Video Baru" : "Create Video"}</span>
          </Link>
        </div>
      </div>

      {/* KPI Strip */}
      <section className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {[
          {
            label: isId ? "Video Final" : "Final Videos",
            val: grouped.activeVideos.length,
            accent: "text-emerald-400",
          },
          {
            label: isId ? "Serial Aktif" : "Active Series",
            val: grouped.seriesGroups.length,
            accent: "text-[#E11D48]",
          },
          {
            label: isId ? "Video Individual" : "Standalone",
            val: grouped.individualVideos.length,
            accent: "text-sky-400",
          },
          {
            label: isId ? "AI Metadata Siap" : "AI Metadata Ready",
            val: aiMetadataReadyCount,
            accent: "text-[#F59E0B]",
          },
          {
            label: "Trash",
            val: trashTotalCount,
            accent: "text-gray-300",
          },
        ].map((stat) => (
          <div key={stat.label} className="studio-card rounded-2xl p-4 space-y-1">
            <p className="text-[11px] text-gray-400">{stat.label}</p>
            <p className={`text-2xl font-extrabold ${stat.accent}`}>{stat.val}</p>
          </div>
        ))}
      </section>

      {banner && (
        <div
          className={`rounded-xl px-4 py-3 text-xs flex items-start justify-between gap-3 border ${
            banner.tone === "ok"
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
              : "bg-rose-500/10 border-rose-500/30 text-rose-200"
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-current opacity-75 hover:opacity-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Navigation Tabs + Search & Filter Toolbar */}
      <section className="studio-card rounded-2xl p-4 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              {
                id: "all" as const,
                label: isId
                  ? `Semua Video (${grouped.activeVideos.length})`
                  : `All Videos (${grouped.activeVideos.length})`,
                icon: Film,
              },
              {
                id: "series" as const,
                label: isId
                  ? `Serial (${grouped.seriesGroups.length})`
                  : `Series (${grouped.seriesGroups.length})`,
                icon: Library,
              },
              {
                id: "projects" as const,
                label: isId
                  ? `Per Proyek (${grouped.projectGroups.length})`
                  : `By Project (${grouped.projectGroups.length})`,
                icon: FolderOpen,
              },
              {
                id: "individual" as const,
                label: isId
                  ? `Individual (${grouped.individualVideos.length})`
                  : `Individual (${grouped.individualVideos.length})`,
                icon: Layers,
              },
              {
                id: "trash" as const,
                label: `Trash (${trashTotalCount})`,
                icon: Trash2,
              },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-colors cursor-pointer ${
                  active
                    ? "bg-[#E11D48] text-white shadow-md shadow-[#E11D48]/25"
                    : "bg-white/[0.04] hover:bg-white/[0.09] text-gray-300 border border-white/10"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {tab !== "trash" && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 text-xs">
            <div className="relative lg:col-span-2">
              <Search className="h-3.5 w-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  isId
                    ? "Cari judul, serial, proyek, hashtag, tags..."
                    : "Search title, series, project, hashtags, tags..."
                }
                className="w-full rounded-xl bg-[#090A0F] border border-white/12 pl-9 pr-3 py-2 text-xs text-white placeholder:text-gray-500 focus:border-[#E11D48] focus:outline-none"
              />
            </div>

            <select
              aria-label="Filter Content Type"
              value={contentFilter}
              onChange={(e) =>
                setContentFilter(e.target.value as "all" | "entertainment" | "informational")
              }
              className="rounded-xl bg-[#090A0F] border border-white/12 px-3 py-2 text-xs text-gray-200 focus:border-[#E11D48] focus:outline-none"
            >
              <option value="all">{isId ? "Semua Jenis" : "All Types"}</option>
              <option value="entertainment">Entertainment</option>
              <option value="informational">Informational</option>
            </select>

            <select
              aria-label="Filter Aspect Ratio"
              value={ratioFilter}
              onChange={(e) => setRatioFilter(e.target.value as "all" | "16:9" | "9:16")}
              className="rounded-xl bg-[#090A0F] border border-white/12 px-3 py-2 text-xs text-gray-200 focus:border-[#E11D48] focus:outline-none"
            >
              <option value="all">{isId ? "Semua Rasio" : "All Ratios"}</option>
              <option value="16:9">16:9 (YouTube)</option>
              <option value="9:16">9:16 (TikTok / Shorts)</option>
            </select>

            <select
              aria-label="Filter Language"
              value={langFilter}
              onChange={(e) => setLangFilter(e.target.value as "all" | "id" | "en")}
              className="rounded-xl bg-[#090A0F] border border-white/12 px-3 py-2 text-xs text-gray-200 focus:border-[#E11D48] focus:outline-none"
            >
              <option value="all">{isId ? "Semua Bahasa" : "All Languages"}</option>
              <option value="id">Bahasa Indonesia (ID)</option>
              <option value="en">English (EN)</option>
            </select>

            <select
              aria-label="Sort Videos"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              className="rounded-xl bg-[#090A0F] border border-white/12 px-3 py-2 text-xs text-gray-200 focus:border-[#E11D48] focus:outline-none"
            >
              <option value="newest">{isId ? "Terbaru" : "Newest"}</option>
              <option value="oldest">{isId ? "Terlama" : "Oldest"}</option>
              <option value="title">{isId ? "Judul A–Z" : "Title A–Z"}</option>
              <option value="duration">{isId ? "Durasi Terpanjang" : "Longest Duration"}</option>
            </select>

            <select
              aria-label="Filter Metadata Status"
              value={pubFilter}
              onChange={(e) => setPubFilter(e.target.value as "all" | VideoPublishingStatus)}
              className="rounded-xl bg-[#090A0F] border border-white/12 px-3 py-2 text-xs text-gray-200 focus:border-[#E11D48] focus:outline-none sm:col-span-2 lg:col-span-2"
            >
              <option value="all">{isId ? "Semua Status Metadata" : "All Metadata Statuses"}</option>
              <option value="ai_ready">{isId ? "AI Metadata Siap" : "AI Metadata Ready"}</option>
              <option value="owner_edited">{isId ? "Diedit Owner" : "Owner Edited"}</option>
              <option value="draft_metadata">{isId ? "Draft Metadata" : "Draft Metadata"}</option>
              <option value="not_generated">{isId ? "Belum Dibuat" : "Not Generated"}</option>
            </select>
          </div>
        )}
      </section>

      {/* ACTIVE VIDEO DETAIL & AI METADATA WORKSPACE */}
      {selectedVideo && (
        <section
          aria-label="Video Detail & Metadata"
          className="studio-card rounded-2xl p-5 sm:p-6 space-y-5 border border-[#E11D48]/35"
        >
          <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-white/10">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedVideoId(null)}
                  className="inline-flex items-center gap-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] px-2.5 py-1 text-[11px] font-semibold text-gray-200 cursor-pointer"
                >
                  <ArrowLeft className="h-3 w-3" />
                  <span>{isId ? "Tutup Detail" : "Close Detail"}</span>
                </button>
                {selectedVideo.seriesTitle && (
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[#E11D48]/15 text-rose-200 border border-[#E11D48]/35">
                    {selectedVideo.seriesTitle}
                    {selectedVideo.episodeNumber
                      ? ` · EP ${String(selectedVideo.episodeNumber).padStart(2, "0")}`
                      : ""}
                  </span>
                )}
              </div>
              <h2 className="text-lg sm:text-xl font-extrabold text-white">
                {selectedVideo.title}
              </h2>
              <p className="text-xs text-gray-400">
                {selectedVideo.projectTitle} · {selectedVideo.aspectRatio} ·{" "}
                {selectedVideo.exportResolution} · {selectedVideo.fps} FPS ·{" "}
                {formatDuration(selectedVideo.durationSeconds)} ·{" "}
                {formatBytes(selectedVideo.fileSizeBytes)} ·{" "}
                {formatDate(selectedVideo.completedAt, lang)}
                {selectedVideo.videoProvider
                  ? ` · ${selectedVideo.videoProvider === "kiosapi_id" ? "Kiosapi.id" : "KiosAPI.com"}${selectedVideo.videoModel ? ` (${selectedVideo.videoModel})` : ""}`
                  : ""}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isLocalDirectVideo(selectedVideo) ? (
                <button
                  type="button"
                  onClick={() => void handleCopyLocalPath(selectedVideo)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3.5 py-2 text-xs font-bold text-white cursor-pointer"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>
                    {copiedLocalPathId === selectedVideo.videoAssetId
                      ? isId
                        ? "Lokasi Tersalin!"
                        : "Path Copied!"
                      : isId
                        ? "Copy Lokasi File PC"
                        : "Copy Local File Path"}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={loadingAssetId === selectedVideo.videoAssetId}
                  onClick={() => void loadSignedUrl(selectedVideo, true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3.5 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-55"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{isId ? "Unduh MP4" : "Download MP4"}</span>
                </button>
              )}
              <Link
                href={selectedVideo.productionRoomUrl}
                prefetch={false}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.14] border border-white/12 px-3.5 py-2 text-xs font-semibold text-white"
              >
                <span>Production Room</span>
                <ExternalLink className="h-3.5 w-3.5 text-[#F59E0B]" />
              </Link>
              {!selectedVideo.trashedAt && (
                <button
                  type="button"
                  disabled={Boolean(selectedVideo.isProcessing)}
                  onClick={() => setVideoTrashTarget(selectedVideo)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 px-3 py-2 text-xs font-semibold text-rose-200 cursor-pointer disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{isId ? "Hapus (Trash)" : "Move to Trash"}</span>
                </button>
              )}
            </div>
          </div>

          {/* Series Episode Navigator */}
          {siblingEpisodeVideos.length > 1 && (
            <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={currentSiblingIdx <= 0}
                onClick={() => {
                  const prev = siblingEpisodeVideos[currentSiblingIdx - 1];
                  if (prev) handleOpenDetail(prev);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] px-2.5 py-1.5 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-35"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>{isId ? "Episode Sebelumnya" : "Previous Episode"}</span>
              </button>

              <div className="flex flex-wrap items-center gap-1.5">
                {siblingEpisodeVideos.map((epVid) => {
                  const isCurrent = epVid.videoAssetId === selectedVideo.videoAssetId;
                  return (
                    <button
                      key={epVid.videoAssetId}
                      type="button"
                      onClick={() => handleOpenDetail(epVid)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold cursor-pointer ${
                        isCurrent
                          ? "bg-[#E11D48] text-white"
                          : "bg-white/[0.05] hover:bg-white/[0.12] text-gray-300"
                      }`}
                    >
                      EP {String(epVid.episodeNumber ?? 1).padStart(2, "0")}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={
                  currentSiblingIdx < 0 || currentSiblingIdx >= siblingEpisodeVideos.length - 1
                }
                onClick={() => {
                  const next = siblingEpisodeVideos[currentSiblingIdx + 1];
                  if (next) handleOpenDetail(next);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] px-2.5 py-1.5 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-35"
              >
                <span>{isId ? "Episode Berikutnya" : "Next Episode"}</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Player / Local-Direct File Card */}
          <div className="rounded-2xl overflow-hidden bg-black border border-white/10">
            {isLocalDirectVideo(selectedVideo) ? (
              <div className="p-6 bg-emerald-950/25 space-y-3 text-left">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-xs font-bold text-emerald-200">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    {isId
                      ? "Video Final Disimpan Langsung di Laptop (Bebas Batas 50 MB Supabase)"
                      : "Final Video Saved Directly on PC (Zero 50 MB Supabase Limit)"}
                  </span>
                  <span className="text-[11px] font-mono text-emerald-300">
                    {formatBytes(selectedVideo.fileSizeBytes)} · {selectedVideo.exportResolution}
                  </span>
                </div>
                <div className="rounded-xl bg-[#090A0F] border border-white/10 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <code className="text-[11px] text-sky-300 break-all">
                    {selectedVideo.localFilePath || selectedVideo.storagePath}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyLocalPath(selectedVideo)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer shrink-0"
                  >
                    <Copy className="h-3 w-3" />
                    <span>
                      {copiedLocalPathId === selectedVideo.videoAssetId
                        ? isId
                          ? "Tersalin!"
                          : "Copied!"
                        : isId
                          ? "Copy Path"
                          : "Copy Path"}
                    </span>
                  </button>
                </div>
                <p className="text-[11px] text-gray-300">
                  {isId
                    ? "Cerita, naskah, serial, dan metadata publikasi TikTok/YouTube tetap tersimpan aman di Supabase agar kamu mudah melanjutkan serialnya — dan tetap bisa dihapus kapan saja lewat tombol Hapus (Trash)."
                    : "Story, script, series continuity, and TikTok/YouTube publishing metadata remain stored in Supabase for future episodes — and can be deleted anytime via Move to Trash."}
                </p>
              </div>
            ) : signedUrls[selectedVideo.videoAssetId] ? (
              <video
                key={signedUrls[selectedVideo.videoAssetId]}
                src={signedUrls[selectedVideo.videoAssetId]}
                controls
                playsInline
                preload="metadata"
                className="w-full max-h-[460px] object-contain bg-black"
              />
            ) : (
              <div className="p-10 text-center space-y-3">
                <button
                  type="button"
                  disabled={loadingAssetId === selectedVideo.videoAssetId}
                  onClick={() => void loadSignedUrl(selectedVideo, false)}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-5 py-2.5 text-xs font-bold text-white cursor-pointer disabled:opacity-55"
                >
                  {loadingAssetId === selectedVideo.videoAssetId ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                  <span>{isId ? "Muat Player Video Privat" : "Load Private Video Player"}</span>
                </button>
              </div>
            )}
          </div>

          {/* Embedded AI Social Media Metadata Studio Panel */}
          <div className="pt-2 border-t border-white/10 space-y-3">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#F59E0B]" />
              <h3 className="text-base font-bold text-white">
                {isId
                  ? "AI Social Media Metadata Package (TikTok, YouTube & Shorts)"
                  : "AI Social Media Metadata Package (TikTok, YouTube & Shorts)"}
              </h3>
            </div>
            <SocialMediaMetadataPanel
              key={selectedVideo.productionRunId}
              lang={lang}
              projectId={selectedVideo.projectId}
              productionRunId={selectedVideo.productionRunId}
              initialMetadata={selectedVideo.socialMetadata ?? null}
              isSeries={Boolean(selectedVideo.seriesId)}
              onMetadataUpdated={(meta) =>
                handleMetadataUpdated(selectedVideo.productionRunId, meta)
              }
            />
          </div>
        </section>
      )}

      {/* TAB CONTENT */}
      {tab === "all" && (
        filteredActiveVideos.length === 0 ? (
          <div className="studio-card rounded-2xl p-10 text-center space-y-3">
            <Film className="h-10 w-10 text-gray-500 mx-auto" />
            <h2 className="text-base font-bold text-white">
              {grouped.activeVideos.length === 0
                ? isId
                  ? "Belum ada video final di Video Library"
                  : "No final videos in Video Library yet"
                : isId
                  ? "Tidak ada video yang cocok dengan filter"
                  : "No videos match the current filters"}
            </h2>
            <p className="text-xs text-gray-400 max-w-md mx-auto">
              {grouped.activeVideos.length === 0
                ? isId
                  ? "Setelah produksi anime selesai dirender dan tersimpan di bucket exports, video beserta paket metadata publikasi AI Brain otomatis muncul di sini."
                  : "Once an anime production finishes rendering into the private exports bucket, the video and its AI Brain publishing metadata appear here automatically."
                : isId
                  ? "Coba ubah kata kunci pencarian atau reset filter di atas."
                  : "Try adjusting your search query or resetting the filters above."}
            </p>
            {grouped.activeVideos.length === 0 && (
              <div className="flex items-center justify-center gap-3 pt-2">
                <Link
                  href="/create"
                  prefetch={false}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-4 py-2 text-xs font-bold text-white"
                >
                  <span>{isId ? "Buat Proyek Pertama" : "Create First Project"}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
                <Link
                  href="/production"
                  prefetch={false}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-4 py-2 text-xs font-semibold text-white"
                >
                  <span>Production Room</span>
                </Link>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredActiveVideos.map(renderVideoCard)}
          </div>
        )
      )}

      {tab === "series" && (
        filteredSeriesGroups.length === 0 ? (
          <div className="studio-card rounded-2xl p-10 text-center space-y-2">
            <Library className="h-9 w-9 text-gray-500 mx-auto" />
            <p className="text-sm font-bold text-white">
              {isId ? "Belum ada serial aktif." : "No active series found."}
            </p>
            <p className="text-xs text-gray-400">
              {isId
                ? "Buat serial baru dari halaman Proyek untuk mengelompokkan episode dan menjaga konsistensi metadata antarepisode."
                : "Create a series from the Projects page to organize multi-episode stories and consistent metadata."}
            </p>
            <Link
              href="/projects?view=series"
              prefetch={false}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.14] border border-white/12 px-4 py-2 text-xs font-semibold text-white mt-2"
            >
              <span>{isId ? "Kelola Serial di Proyek" : "Manage Series in Projects"}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        ) : (
          <div className="space-y-4">
            {filteredSeriesGroups.map((group) => (
              <section
                key={group.series.id}
                className="studio-card rounded-2xl p-5 space-y-4 border border-white/10"
              >
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-[#E11D48]/15 text-rose-200 border border-[#E11D48]/35">
                        {group.series.status}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-white/[0.06] text-gray-300 border border-white/10">
                        {group.series.platform.toUpperCase()} · {group.series.aspectRatio} ·{" "}
                        {group.series.dialogueLanguage.toUpperCase()}
                      </span>
                      <span className="text-[11px] text-emerald-300 font-semibold">
                        {group.completedVideosCount} {isId ? "Video Final" : "Final Videos"} ·{" "}
                        {group.series.episodes.length} / {group.series.targetEpisodes} Ep
                      </span>
                    </div>
                    <h2 className="text-lg font-extrabold text-white">{group.series.title}</h2>
                    {group.series.synopsis && (
                      <p className="text-xs text-gray-400 max-w-2xl">{group.series.synopsis}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <Link
                      href="/projects?view=series"
                      prefetch={false}
                      className="inline-flex items-center gap-1 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      <span>{isId ? "Kelola Episode" : "Manage Episodes"}</span>
                    </Link>
                    <button
                      type="button"
                      disabled={group.activeProcessingCount > 0}
                      onClick={() => void openSeriesDeleteModal(group.series)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 px-3 py-1.5 text-xs font-semibold text-rose-200 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{isId ? "Hapus Serial" : "Delete Series"}</span>
                    </button>
                  </div>
                </div>

                {/* Episode List & Navigation */}
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-400">
                    {isId ? "Daftar Episode" : "Episode List"}
                  </p>
                  {group.episodesWithVideos.length === 0 ? (
                    <p className="text-xs text-gray-500">
                      {isId ? "Belum ada episode terdaftar." : "No episodes added yet."}
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {group.episodesWithVideos.map(({ episode, videos: epVideos }) => {
                        const mainVid =
                          epVideos.find((v) => v.assetType !== "teaser_clip") ?? epVideos[0] ?? null;
                        return (
                          <div
                            key={episode.id}
                            className="rounded-xl bg-[#090A0F] border border-white/8 p-3.5 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="px-2 py-0.5 rounded-md bg-white/[0.06] font-mono text-[10px] font-bold text-[#FBBF24]">
                                  EP {String(episode.episodeNumber).padStart(2, "0")}
                                </span>
                                <span className="text-[10px] uppercase text-gray-400">
                                  {episode.status}
                                </span>
                              </div>
                              <p className="text-xs font-bold text-white truncate mt-1">
                                {episode.title}
                              </p>
                              {mainVid && (
                                <p className="text-[10px] text-emerald-300 mt-0.5">
                                  {formatDuration(mainVid.durationSeconds)} ·{" "}
                                  {mainVid.exportResolution} ·{" "}
                                  {publishingBadge(mainVid.publishingStatus, isId).label}
                                </p>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {mainVid ? (
                                <button
                                  type="button"
                                  onClick={() => handleOpenDetail(mainVid)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] px-2.5 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                                >
                                  <Play className="h-3 w-3" />
                                  <span>{isId ? "Tonton" : "Watch"}</span>
                                </button>
                              ) : episode.projectId ? (
                                <Link
                                  href={`/production?project=${encodeURIComponent(episode.projectId)}`}
                                  prefetch={false}
                                  className="inline-flex items-center gap-1 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] px-2.5 py-1.5 text-[11px] font-semibold text-gray-200"
                                >
                                  <span>{isId ? "Buka Studio" : "Open Studio"}</span>
                                </Link>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>
            ))}
          </div>
        )
      )}

      {tab === "projects" && (
        grouped.projectGroups.length === 0 ? (
          <div className="studio-card rounded-2xl p-10 text-center text-xs text-gray-400">
            {isId ? "Belum ada proyek dengan video final." : "No projects with final videos yet."}
          </div>
        ) : (
          <div className="space-y-5">
            {grouped.projectGroups.map((pg) => {
              const matched = filterAndSortVideos(pg.videos);
              if (matched.length === 0) return null;
              return (
                <section key={pg.projectId} className="studio-card rounded-2xl p-5 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-white">{pg.projectTitle}</h2>
                      {pg.seriesTitle && (
                        <p className="text-xs text-gray-400">
                          {isId ? "Serial:" : "Series:"} {pg.seriesTitle}
                        </p>
                      )}
                    </div>
                    <Link
                      href={`/production?project=${encodeURIComponent(pg.projectId)}`}
                      prefetch={false}
                      className="text-xs font-semibold text-[#F59E0B] hover:text-[#FBBF24]"
                    >
                      Production Room →
                    </Link>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {matched.map(renderVideoCard)}
                  </div>
                </section>
              );
            })}
          </div>
        )
      )}

      {tab === "individual" && (
        filteredIndividualVideos.length === 0 ? (
          <div className="studio-card rounded-2xl p-10 text-center text-xs text-gray-400">
            {isId
              ? "Belum ada video individual (non-serial) yang cocok."
              : "No standalone (non-series) videos match."}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredIndividualVideos.map(renderVideoCard)}
          </div>
        )
      )}

      {tab === "trash" && (
        <section className="studio-card rounded-2xl p-5 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/25 p-3.5 text-xs text-emerald-200 flex items-start gap-2.5 flex-1">
              <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5 text-emerald-400" />
              <p>
                {isId
                  ? "Trash Aman (Two-Step Deletion): Video & serial di sini dapat dipulihkan kapan saja atau dihapus permanen secara sadar oleh owner. Penghapusan permanen memverifikasi dependensi, memblokir produksi aktif, dan TIDAK PERNAH menyentuh maskot, referensi bersama, maupun riwayat biaya."
                  : "Safe Trash (Two-Step Deletion): Items here can be restored anytime or permanently deleted with explicit owner confirmation. Permanent deletion verifies dependencies, blocks active jobs, and NEVER touches mascots, shared references, or cost records."}
              </p>
            </div>
            {trashTotalCount > 0 && (
              <button
                type="button"
                onClick={() => void openEmptyTrashModal()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/45 px-4 py-2.5 text-xs font-bold text-rose-200 cursor-pointer shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{isId ? "Kosongkan Trash" : "Empty Trash"}</span>
              </button>
            )}
          </div>

          {trashTotalCount === 0 ? (
            <p className="text-center text-xs text-gray-400 py-6">
              {isId ? "Trash kosong." : "Trash is empty."}
            </p>
          ) : (
            <div className="space-y-5">
              {grouped.trashedVideos.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-gray-400">
                    {isId ? "Video di Trash" : "Trashed Videos"} ({grouped.trashedVideos.length})
                  </h3>
                  <div className="space-y-2">
                    {grouped.trashedVideos.map((vid) => (
                      <div
                        key={vid.videoAssetId}
                        className="rounded-xl bg-[#090A0F] border border-white/10 p-4 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div>
                          <p className="text-sm font-bold text-white">{vid.title}</p>
                          <p className="text-[11px] text-gray-400">
                            {vid.projectTitle}
                            {vid.seriesTitle ? ` · ${vid.seriesTitle}` : ""} ·{" "}
                            {formatDuration(vid.durationSeconds)} ·{" "}
                            {formatBytes(vid.fileSizeBytes)} ·{" "}
                            {vid.trashedAt ? formatDate(vid.trashedAt, lang) : ""}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={restoringId === vid.videoAssetId}
                            onClick={() => void handleRestoreVideo(vid.videoAssetId)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3.5 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-55"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>{isId ? "Pulihkan Video" : "Restore Video"}</span>
                          </button>
                          <button
                            type="button"
                            disabled={vid.isProcessing}
                            onClick={() => setPermDeleteVideoTarget(vid)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/45 px-3.5 py-2 text-xs font-bold text-rose-200 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>{isId ? "Hapus Permanen" : "Delete Permanently"}</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {grouped.trashedSeries.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-gray-400">
                    {isId ? "Serial di Trash" : "Trashed Series"} ({grouped.trashedSeries.length})
                  </h3>
                  <div className="space-y-2">
                    {grouped.trashedSeries.map((ser) => (
                      <div
                        key={ser.id}
                        className="rounded-xl bg-[#090A0F] border border-white/10 p-4 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div>
                          <p className="text-sm font-bold text-white">{ser.title}</p>
                          <p className="text-[11px] text-gray-400">
                            {ser.episodes.length} {isId ? "episode" : "episodes"} ·{" "}
                            {ser.trashedAt ? formatDate(ser.trashedAt, lang) : ""}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={restoringId === ser.id}
                            onClick={() => void handleRestoreSeries(ser.id)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3.5 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-55"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>{isId ? "Pulihkan Serial" : "Restore Series"}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void openPermanentDeleteSeriesModal(ser)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/45 px-3.5 py-2 text-xs font-bold text-rose-200 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>{isId ? "Hapus Permanen" : "Delete Permanently"}</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* INDIVIDUAL VIDEO SOFT-DELETE CONFIRMATION MODAL */}
      {videoTrashTarget && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="studio-card rounded-2xl max-w-md w-full p-6 space-y-4 border border-rose-500/40">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-base font-bold text-white">
                  {isId ? "Pindahkan Video ke Trash?" : "Move Video to Trash?"}
                </h3>
                <p className="text-xs text-gray-300">{videoTrashTarget.title}</p>
              </div>
            </div>

            <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3.5 text-xs text-gray-300 space-y-1.5">
              <p>
                •{" "}
                {isId
                  ? "Penghapusan episode individual TIDAK akan menghapus serial induk atau episode lainnya."
                  : "Deleting an individual episode will NEVER delete its parent series or sibling episodes."}
              </p>
              <p>
                •{" "}
                {isId
                  ? "Operasi ini adalah soft-delete (Trash): file MP4 final, audio, subtitle, dan referensi bersama tidak dihapus permanen dan dapat dipulihkan kapan saja."
                  : "This is a soft-delete (Trash): final MP4, audio, subtitles, and shared references are preserved and restorable anytime."}
              </p>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={submittingVideoTrash}
                onClick={() => setVideoTrashTarget(null)}
                className="rounded-xl bg-white/[0.06] hover:bg-white/[0.12] px-4 py-2 text-xs font-semibold text-gray-200 cursor-pointer"
              >
                {isId ? "Batal" : "Cancel"}
              </button>
              <button
                type="button"
                disabled={submittingVideoTrash}
                onClick={() => void confirmSoftDeleteVideo()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 px-4 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-55"
              >
                {submittingVideoTrash ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span>{isId ? "Ya, Pindahkan ke Trash" : "Yes, Move to Trash"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SERIES SOFT-DELETE CONFIRMATION MODAL WITH EXACT IMPACT SUMMARY */}
      {seriesDeleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="studio-card rounded-2xl max-w-lg w-full p-6 space-y-4 border border-rose-500/40">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-base font-bold text-white">
                  {isId ? "Konfirmasi Hapus Serial (Trash)" : "Confirm Delete Series (Trash)"}
                </h3>
                <p className="text-xs text-gray-300">{seriesDeleteTarget.title}</p>
              </div>
            </div>

            {loadingSeriesImpact || !seriesImpact ? (
              <div className="py-6 flex items-center justify-center gap-2 text-xs text-gray-300">
                <Loader2 className="h-4 w-4 animate-spin text-[#E11D48]" />
                <span>
                  {isId
                    ? "Menghitung jumlah episode dan aset terdampak..."
                    : "Calculating impacted episodes and assets..."}
                </span>
              </div>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {[
                    { label: isId ? "Episode" : "Episodes", val: seriesImpact.episodeCount },
                    { label: isId ? "Proyek" : "Projects", val: seriesImpact.projectCount },
                    {
                      label: isId ? "Video Final" : "Final Videos",
                      val: seriesImpact.completedVideoCount,
                    },
                    { label: isId ? "Aset Audio" : "Audio Assets", val: seriesImpact.audioAssetCount },
                    {
                      label: isId ? "Aset Subtitle" : "Subtitle Assets",
                      val: seriesImpact.subtitleAssetCount,
                    },
                    {
                      label: isId ? "Sedang Diproses" : "Processing",
                      val: seriesImpact.activeProcessingCount,
                    },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="rounded-xl bg-[#090A0F] border border-white/10 p-3"
                    >
                      <p className="text-[10px] text-gray-400">{item.label}</p>
                      <p className="text-base font-extrabold text-white">{item.val}</p>
                    </div>
                  ))}
                </div>

                {!seriesImpact.canSoftDelete && seriesImpact.blockingReason && (
                  <div className="rounded-xl bg-rose-500/15 border border-rose-500/40 p-3 text-rose-200">
                    {seriesImpact.blockingReason}
                  </div>
                )}

                <div className="rounded-xl bg-[#090A0F] border border-emerald-500/25 p-3 text-[11px] text-emerald-200">
                  {seriesImpact.retentionPolicyNotice}
                </div>

                {seriesImpact.canSoftDelete && (
                  <label className="block space-y-1">
                    <span className="text-[11px] text-gray-300">
                      {isId
                        ? `Ketik persis judul serial "${seriesImpact.seriesTitle}" untuk konfirmasi:`
                        : `Type exact series title "${seriesImpact.seriesTitle}" to confirm:`}
                    </span>
                    <input
                      type="text"
                      value={confirmSeriesTitle}
                      onChange={(e) => setConfirmSeriesTitle(e.target.value)}
                      placeholder={seriesImpact.seriesTitle}
                      className="w-full rounded-xl bg-[#090A0F] border border-white/15 px-3 py-2 text-xs text-white focus:border-rose-500 focus:outline-none"
                    />
                  </label>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={submittingSeriesTrash}
                onClick={() => {
                  setSeriesDeleteTarget(null);
                  setSeriesImpact(null);
                  setConfirmSeriesTitle("");
                }}
                className="rounded-xl bg-white/[0.06] hover:bg-white/[0.12] px-4 py-2 text-xs font-semibold text-gray-200 cursor-pointer"
              >
                {isId ? "Batal" : "Cancel"}
              </button>
              <button
                type="button"
                disabled={
                  submittingSeriesTrash ||
                  loadingSeriesImpact ||
                  !seriesImpact?.canSoftDelete ||
                  confirmSeriesTitle.trim() !== seriesImpact.seriesTitle.trim()
                }
                onClick={() => void confirmSoftDeleteSeries()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 px-4 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                {submittingSeriesTrash ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span>{isId ? "Pindahkan Serial ke Trash" : "Move Series to Trash"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* INDIVIDUAL VIDEO PERMANENT DELETE MODAL */}
      {permDeleteVideoTarget && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="studio-card rounded-2xl max-w-md w-full p-6 space-y-4 border border-rose-500/60">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-base font-bold text-white">
                  {isId ? "Hapus Video Secara Permanen?" : "Delete Video Permanently?"}
                </h3>
                <p className="text-xs font-semibold text-rose-200">
                  {permDeleteVideoTarget.title}
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-rose-500/10 border border-rose-500/35 p-3.5 text-xs text-rose-100 space-y-1.5">
              <p className="font-bold">
                {isId
                  ? "Peringatan: Tindakan ini TIDAK DAPAT DIBATALKAN."
                  : "Warning: This action is PERMANENT and CANNOT BE UNDONE."}
              </p>
              <p>
                •{" "}
                {isId
                  ? "File MP4 ekspor eksklusif dan metadata video ini akan dihapus permanen dari Storage & database."
                  : "This video's exclusive exported MP4 file and video record will be permanently removed from Storage & database."}
              </p>
              <p>
                •{" "}
                {isId
                  ? "Tetap AMAN & TIDAK DIHAPUS: proyek induk, serial induk, episode lain, audio, subtitle, file bersama, maskot (`mascots`/`references`), dan riwayat biaya."
                  : "PRESERVED & UNTOUCHED: parent project, parent series, sibling episodes, audio, subtitles, shared files, mascots (`mascots`/`references`), and cost records."}
              </p>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={submittingPermDeleteVideo}
                onClick={() => setPermDeleteVideoTarget(null)}
                className="rounded-xl bg-white/[0.06] hover:bg-white/[0.12] px-4 py-2 text-xs font-semibold text-gray-200 cursor-pointer"
              >
                {isId ? "Batal" : "Cancel"}
              </button>
              <button
                type="button"
                disabled={submittingPermDeleteVideo}
                onClick={() => void confirmPermanentDeleteVideo()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 px-4 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-55"
              >
                {submittingPermDeleteVideo ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span>{isId ? "Hapus Permanen Sekarang" : "Delete Permanently"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SERIES PERMANENT DELETE MODAL WITH FULL IMPACT & EXACT TITLE CONFIRMATION */}
      {permDeleteSeriesTarget && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="studio-card rounded-2xl max-w-lg w-full p-6 space-y-4 border border-rose-500/60">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-base font-bold text-white">
                  {isId ? "Hapus Serial Secara Permanen?" : "Delete Series Permanently?"}
                </h3>
                <p className="text-xs font-semibold text-rose-200">
                  {permDeleteSeriesTarget.title}
                </p>
              </div>
            </div>

            {loadingPermSeriesPreview || !permSeriesPreview ? (
              <div className="py-6 flex items-center justify-center gap-2 text-xs text-gray-300">
                <Loader2 className="h-4 w-4 animate-spin text-[#E11D48]" />
                <span>
                  {isId
                    ? "Memeriksa dependensi aset eksklusif vs bersama..."
                    : "Inspecting exclusive vs shared asset dependencies..."}
                </span>
              </div>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {[
                    { label: isId ? "Episode" : "Episodes", val: permSeriesPreview.episodeCount },
                    { label: isId ? "Proyek" : "Projects", val: permSeriesPreview.projectCount },
                    {
                      label: isId ? "Video Final" : "Final Videos",
                      val: permSeriesPreview.finalVideoCount,
                    },
                    { label: isId ? "Aset Audio" : "Audio Assets", val: permSeriesPreview.audioAssetCount },
                    {
                      label: isId ? "Aset Subtitle" : "Subtitles",
                      val: permSeriesPreview.subtitleAssetCount,
                    },
                    {
                      label: isId ? "File Eksklusif" : "Exclusive Files",
                      val: permSeriesPreview.exclusiveStorageObjectCount,
                    },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="rounded-xl bg-[#090A0F] border border-white/10 p-3"
                    >
                      <p className="text-[10px] text-gray-400">{item.label}</p>
                      <p className="text-base font-extrabold text-white">{item.val}</p>
                    </div>
                  ))}
                </div>

                {!permSeriesPreview.safeToDelete && permSeriesPreview.skipReason && (
                  <div className="rounded-xl bg-rose-500/20 border border-rose-500/50 p-3 text-rose-100">
                    {permSeriesPreview.skipReason}
                  </div>
                )}

                <div className="rounded-xl bg-rose-500/10 border border-rose-500/35 p-3 text-[11px] text-rose-100 space-y-1">
                  <p className="font-bold">
                    {isId
                      ? "Tindakan ini PERMANEN dan TIDAK DAPAT DIBATALKAN."
                      : "This action is PERMANENT and CANNOT BE UNDONE."}
                  </p>
                  <p>
                    {isId
                      ? `File eksklusif (${permSeriesPreview.exclusiveStorageObjectCount}) akan dihapus terlebih dahulu; ${permSeriesPreview.sharedProtectedAssetCount} aset bersama/terlindungi, seluruh bucket mascots & references, serial lain, serta riwayat biaya tetap aman.`
                      : `${permSeriesPreview.exclusiveStorageObjectCount} exclusive file(s) will be removed first; ${permSeriesPreview.sharedProtectedAssetCount} shared/protected asset(s), mascots & references buckets, other series, and cost history remain untouched.`}
                  </p>
                </div>

                {permSeriesPreview.safeToDelete && (
                  <label className="block space-y-1">
                    <span className="text-[11px] text-gray-300">
                      {isId
                        ? `Ketik persis judul serial "${permSeriesPreview.title}" untuk menghapus permanen:`
                        : `Type exact series title "${permSeriesPreview.title}" to permanently delete:`}
                    </span>
                    <input
                      type="text"
                      value={confirmPermSeriesTitle}
                      onChange={(e) => setConfirmPermSeriesTitle(e.target.value)}
                      placeholder={permSeriesPreview.title}
                      className="w-full rounded-xl bg-[#090A0F] border border-rose-500/40 px-3 py-2 text-xs text-white focus:border-rose-500 focus:outline-none"
                    />
                  </label>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={submittingPermDeleteSeries}
                onClick={() => {
                  setPermDeleteSeriesTarget(null);
                  setPermSeriesPreview(null);
                  setConfirmPermSeriesTitle("");
                }}
                className="rounded-xl bg-white/[0.06] hover:bg-white/[0.12] px-4 py-2 text-xs font-semibold text-gray-200 cursor-pointer"
              >
                {isId ? "Batal" : "Cancel"}
              </button>
              <button
                type="button"
                disabled={
                  submittingPermDeleteSeries ||
                  loadingPermSeriesPreview ||
                  !permSeriesPreview?.safeToDelete ||
                  confirmPermSeriesTitle.trim() !== permSeriesPreview.title.trim()
                }
                onClick={() => void confirmPermanentDeleteSeries()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 px-4 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                {submittingPermDeleteSeries ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span>{isId ? "Hapus Serial Permanen" : "Delete Series Permanently"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* EMPTY TRASH PREVIEW & CONFIRMATION MODAL ("EMPTY TRASH") */}
      {emptyTrashModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="studio-card rounded-2xl max-w-xl w-full p-6 space-y-4 border border-rose-500/60 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-base font-bold text-white">
                  {isId ? "Kosongkan Trash (Hapus Permanen Massal)" : "Empty Trash (Permanent Bulk Delete)"}
                </h3>
                <p className="text-xs text-gray-300">
                  {isId
                    ? "Hanya item yang sudah berada di Trash milik akun owner yang akan diproses."
                    : "Only verified owner items currently in Trash will be processed."}
                </p>
              </div>
            </div>

            {loadingEmptyTrashPreview || !emptyTrashPreview ? (
              <div className="py-6 flex items-center justify-center gap-2 text-xs text-gray-300">
                <Loader2 className="h-4 w-4 animate-spin text-[#E11D48]" />
                <span>
                  {isId
                    ? "Memindai seluruh item Trash dan pemeriksaan keamanan..."
                    : "Scanning Trash items and running safety checks..."}
                </span>
              </div>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3">
                    <p className="text-[10px] text-gray-400">
                      {isId ? "Video Siap Dihapus" : "Videos to Delete"}
                    </p>
                    <p className="text-base font-extrabold text-white">
                      {emptyTrashPreview.safeVideoCount}
                    </p>
                  </div>
                  <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3">
                    <p className="text-[10px] text-gray-400">
                      {isId ? "Serial Siap Dihapus" : "Series to Delete"}
                    </p>
                    <p className="text-base font-extrabold text-white">
                      {emptyTrashPreview.safeSeriesCount}
                    </p>
                  </div>
                  <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3">
                    <p className="text-[10px] text-gray-400">
                      {isId ? "Dilewati (Aktif)" : "Skipped (Active)"}
                    </p>
                    <p className="text-base font-extrabold text-amber-300">
                      {emptyTrashPreview.skippedCount}
                    </p>
                  </div>
                </div>

                {emptyTrashPreview.trashedSeries.length > 0 && (
                  <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3 space-y-1.5">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                      {isId ? "Daftar Serial di Trash" : "Trashed Series"}
                    </p>
                    {emptyTrashPreview.trashedSeries.map((ser) => (
                      <div key={ser.seriesId} className="flex items-start justify-between gap-2 text-[11px]">
                        <span className="text-white font-semibold">{ser.title}</span>
                        <span className={ser.safeToDelete ? "text-rose-300" : "text-amber-300"}>
                          {ser.safeToDelete
                            ? `${ser.episodeCount} ep · ${ser.exclusiveStorageObjectCount} file`
                            : ser.skipReason ?? (isId ? "Dilewati" : "Skipped")}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {emptyTrashPreview.trashedVideos.length > 0 && (
                  <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3 space-y-1.5">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                      {isId ? "Daftar Video di Trash" : "Trashed Videos"}
                    </p>
                    {emptyTrashPreview.trashedVideos.map((vid) => (
                      <div key={vid.videoAssetId} className="flex items-start justify-between gap-2 text-[11px]">
                        <span className="text-white font-semibold">{vid.title}</span>
                        <span className={vid.safeToDelete ? "text-rose-300" : "text-amber-300"}>
                          {vid.safeToDelete
                            ? vid.storageAction === "delete_exclusive_export"
                              ? formatBytes(vid.fileSizeBytes)
                              : isId
                                ? "File bersama dilindungi"
                                : "Shared file preserved"
                            : vid.skipReason ?? (isId ? "Dilewati" : "Skipped")}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="rounded-xl bg-rose-500/10 border border-rose-500/35 p-3 text-[11px] text-rose-100 space-y-1">
                  <p className="font-bold">
                    {isId
                      ? "Tindakan ini PERMANEN dan TIDAK DAPAT DIBATALKAN."
                      : "This action is PERMANENT and CANNOT BE UNDONE."}
                  </p>
                  <p>
                    {isId
                      ? "Sistem memproses per-item secara aman (tidak pernah menghapus seluruh folder/bucket). Bucket mascots, references, aset bersama, item aktif, dan riwayat biaya tetap terlindungi."
                      : "Items are processed individually with dependency checks (never wipes buckets/folders). Mascots, references, shared assets, active items, and cost records remain protected."}
                  </p>
                </div>

                {emptyTrashPreview.totalDeletableItems > 0 && (
                  <label className="block space-y-1">
                    <span className="text-[11px] text-gray-300">
                      {isId
                        ? 'Ketik persis "EMPTY TRASH" untuk konfirmasi:'
                        : 'Type exact phrase "EMPTY TRASH" to confirm:'}
                    </span>
                    <input
                      type="text"
                      value={confirmEmptyTrashPhrase}
                      onChange={(e) => setConfirmEmptyTrashPhrase(e.target.value)}
                      placeholder="EMPTY TRASH"
                      className="w-full rounded-xl bg-[#090A0F] border border-rose-500/40 px-3 py-2 text-xs text-white font-mono focus:border-rose-500 focus:outline-none"
                    />
                  </label>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={submittingEmptyTrash}
                onClick={() => {
                  setEmptyTrashModalOpen(false);
                  setEmptyTrashPreview(null);
                  setConfirmEmptyTrashPhrase("");
                }}
                className="rounded-xl bg-white/[0.06] hover:bg-white/[0.12] px-4 py-2 text-xs font-semibold text-gray-200 cursor-pointer"
              >
                {isId ? "Batal" : "Cancel"}
              </button>
              <button
                type="button"
                disabled={
                  submittingEmptyTrash ||
                  loadingEmptyTrashPreview ||
                  !emptyTrashPreview ||
                  emptyTrashPreview.totalDeletableItems === 0 ||
                  confirmEmptyTrashPhrase.trim() !== "EMPTY TRASH"
                }
                onClick={() => void confirmEmptyTrash()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 px-4 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                {submittingEmptyTrash ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span>{isId ? "Kosongkan Trash Permanen" : "Empty Trash Permanently"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
