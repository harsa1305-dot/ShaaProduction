"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Film,
  Loader2,
  Play,
  RefreshCw,
  Volume2,
} from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import type { FinalVideoLibraryItem } from "@/lib/studio/final-video-library";

interface FinalVideoLibraryPanelProps {
  lang: UiLanguage;
  initialVideos: FinalVideoLibraryItem[];
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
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

export function FinalVideoLibraryPanel({
  lang,
  initialVideos,
}: FinalVideoLibraryPanelProps) {
  const isId = lang === "id";
  const [videos, setVideos] = useState<FinalVideoLibraryItem[]>(initialVideos);
  const [refreshing, setRefreshing] = useState(false);
  const [signedUrls, setSignedUrls] = useState<Record<string, string>>({});
  const [loadingAssetId, setLoadingAssetId] = useState<string | null>(null);
  const [errorByAssetId, setErrorByAssetId] = useState<Record<string, string>>({});
  const [libraryError, setLibraryError] = useState<string | null>(null);

  const refreshLibrary = useCallback(async () => {
    setRefreshing(true);
    setLibraryError(null);
    try {
      const res = await fetch("/api/studio/videos", {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      const data = (await res.json()) as {
        ok?: boolean;
        videos?: FinalVideoLibraryItem[];
        error?: string;
      };
      if (!res.ok || !Array.isArray(data.videos)) {
        throw new Error(
          data.error ??
            (isId
              ? "Gagal menyegarkan daftar Final Video Library."
              : "Failed to refresh Final Video Library.")
        );
      }
      setVideos(data.videos);
    } catch (err) {
      setLibraryError(
        err instanceof Error
          ? err.message
          : isId
            ? "Gagal memuat Final Video Library."
            : "Failed to load Final Video Library."
      );
    } finally {
      setRefreshing(false);
    }
  }, [isId]);

  const loadSignedUrl = useCallback(
    async (video: FinalVideoLibraryItem, download = false) => {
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
                : "Failed to issue private playback URL from Supabase Storage.")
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
            err instanceof Error
              ? err.message
              : isId
                ? "Gagal memuat video."
                : "Failed to load video.",
        }));
      } finally {
        setLoadingAssetId(null);
      }
    },
    [isId]
  );

  return (
    <section
      aria-label="Final Video Library"
      className="studio-card rounded-2xl p-5 sm:p-6 space-y-5 border border-emerald-500/25"
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Film className="h-4 w-4 text-emerald-400" />
            <h2 className="text-base sm:text-lg font-extrabold text-white">
              {isId ? "Final Video Library" : "Final Video Library"}
            </h2>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
              {videos.length} {isId ? "Video Selesai" : "Completed"}
            </span>
          </div>
          <p className="text-xs text-gray-400">
            {isId
              ? "Hanya menampilkan video MP4 final yang benar-benar selesai dirender dan tersimpan di private Supabase Storage (`exports`). Diputar via signed URL privat."
              : "Displays only completed final MP4 exports persisted in private Supabase Storage (`exports`), streamed via private signed URLs."}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void refreshLibrary()}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-3.5 py-2 text-xs font-semibold text-white cursor-pointer disabled:opacity-60 self-start sm:self-auto"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
          <span>{isId ? "Muat Ulang Pustaka" : "Refresh Library"}</span>
        </button>
      </div>

      {libraryError && (
        <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 px-4 py-3 text-xs text-rose-200">
          {libraryError}
        </div>
      )}

      {videos.length === 0 ? (
        <div className="rounded-xl bg-[#090A0F] border border-white/8 p-8 text-center space-y-2">
          <Film className="h-8 w-8 text-gray-500 mx-auto" />
          <p className="text-sm font-semibold text-gray-200">
            {isId
              ? "Belum ada video final yang selesai."
              : "No completed final videos yet."}
          </p>
          <p className="text-xs text-gray-400 max-w-md mx-auto">
            {isId
              ? "Video hanya muncul di sini setelah seluruh proses rendering FFmpeg selesai dan file MP4 final tersimpan di bucket exports."
              : "Videos appear here strictly after FFmpeg assembly finishes and the final MP4 is verified in the private exports bucket."}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {videos.map((video) => {
            const activeSrc = signedUrls[video.videoAssetId] ?? null;
            const isLoading = loadingAssetId === video.videoAssetId;
            const assetErr = errorByAssetId[video.videoAssetId] ?? null;

            return (
              <article
                key={video.videoAssetId}
                className="rounded-2xl bg-[#090A0F] border border-white/10 overflow-hidden flex flex-col justify-between"
              >
                <div className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5 mb-1">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                          <CheckCircle2 className="h-3 w-3" />
                          {video.assetType === "teaser_clip"
                            ? "Teaser 30s"
                            : isId
                              ? "Episode Final"
                              : "Final Episode"}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-white/[0.06] text-gray-300 border border-white/10">
                          {video.exportResolution} · {video.aspectRatio} · {video.fps} FPS
                        </span>
                        {video.hasNativeAudio && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-sky-500/10 text-sky-300 border border-sky-500/25">
                            <Volume2 className="h-2.5 w-2.5" />
                            Audio
                          </span>
                        )}
                      </div>
                      <h3 className="text-sm font-bold text-white truncate" title={video.title}>
                        {video.title}
                      </h3>
                      <p className="text-[11px] text-gray-400 truncate">
                        {isId ? "Proyek:" : "Project:"} {video.projectTitle}
                        {video.seriesTitle ? ` · Series: ${video.seriesTitle}` : ""}
                        {video.episodeNumber !== null ? ` · Ep ${video.episodeNumber}` : ""}
                      </p>
                    </div>
                  </div>

                  {/* Inline Private Video Player */}
                  {activeSrc ? (
                    <div className="rounded-xl overflow-hidden bg-black border border-white/10">
                      <video
                        key={activeSrc}
                        src={activeSrc}
                        controls
                        playsInline
                        preload="metadata"
                        className="w-full max-h-[340px] object-contain bg-black"
                        onError={() => {
                          setErrorByAssetId((prev) => ({
                            ...prev,
                            [video.videoAssetId]: isId
                              ? "Tautan putar kadaluwarsa atau gagal dimuat. Klik Putar Ulang untuk membuat signed URL baru."
                              : "Signed playback URL expired or failed to load. Click Play again to refresh.",
                          }));
                        }}
                      />
                    </div>
                  ) : (
                    <div className="rounded-xl bg-[#11131B] border border-dashed border-white/12 p-6 flex flex-col items-center justify-center gap-2.5 text-center">
                      <button
                        type="button"
                        onClick={() => void loadSignedUrl(video, false)}
                        disabled={isLoading}
                        className="inline-flex items-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-4 py-2 text-xs font-bold text-white shadow-lg shadow-[#E11D48]/25 cursor-pointer disabled:opacity-60"
                      >
                        {isLoading ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {isLoading
                            ? isId
                              ? "Memuat Signed URL..."
                              : "Loading Signed URL..."
                            : isId
                              ? "Putar Video Final"
                              : "Play Final Video"}
                        </span>
                      </button>
                      <p className="text-[10px] text-gray-500 font-mono">
                        {formatDuration(video.durationSeconds)} · {formatBytes(video.fileSizeBytes)} · Run{" "}
                        {video.productionRunId.slice(0, 8)}
                      </p>
                    </div>
                  )}

                  {assetErr && (
                    <p className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/25 rounded-lg px-3 py-2">
                      {assetErr}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-gray-400">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3 text-[#F59E0B]" />
                      {formatDuration(video.durationSeconds)}
                    </span>
                    <span>{formatBytes(video.fileSizeBytes)}</span>
                    <span>
                      {isId ? "Selesai:" : "Completed:"} {formatDate(video.completedAt, lang)}
                    </span>
                  </div>
                </div>

                <div className="px-4 py-3 bg-white/[0.02] border-t border-white/8 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void loadSignedUrl(video, false)}
                      disabled={isLoading}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] px-3 py-1.5 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-60"
                    >
                      <Play className="h-3 w-3" />
                      <span>
                        {activeSrc
                          ? isId
                            ? "Segarkan Player"
                            : "Refresh Player"
                          : isId
                            ? "Putar"
                            : "Play"}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void loadSignedUrl(video, true)}
                      disabled={isLoading}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] px-3 py-1.5 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-60"
                    >
                      <Download className="h-3 w-3" />
                      <span>MP4</span>
                    </button>
                  </div>

                  <Link
                    href={video.productionRoomUrl}
                    prefetch={false}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#F59E0B] hover:text-[#FBBF24]"
                  >
                    <span>{isId ? "Production Room" : "Production Room"}</span>
                    <ExternalLink className="h-3 w-3" />
                  </Link>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
