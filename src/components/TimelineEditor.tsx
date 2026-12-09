"use client";

import { startTransition, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Film,
  Mic,
  Music,
  Pause,
  Play,
  RotateCcw,
  Save,
  Sliders,
  Sparkles,
  Subtitles,
  Volume2,
  VolumeX,
  Wind,
} from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import type {
  ProductionTimelineRecord,
  TimelineItem,
  TimelineTrack,
  TimelineTrackKind,
} from "@/lib/production/types";

interface TimelineEditorProps {
  lang: UiLanguage;
  initialTimeline: ProductionTimelineRecord | null;
  canPersist: boolean;
  onSaved?: (saved: ProductionTimelineRecord) => void;
}

const TRACK_META: Record<
  TimelineTrackKind,
  { color: string; bg: string; border: string; icon: typeof Film }
> = {
  video: {
    color: "text-[#F43F5E]",
    bg: "bg-[#E11D48]/25",
    border: "border-[#E11D48]/50",
    icon: Film,
  },
  voice: {
    color: "text-violet-300",
    bg: "bg-violet-500/25",
    border: "border-violet-400/50",
    icon: Mic,
  },
  subtitle: {
    color: "text-[#FBBF24]",
    bg: "bg-[#F59E0B]/20",
    border: "border-[#F59E0B]/45",
    icon: Subtitles,
  },
  music: {
    color: "text-pink-300",
    bg: "bg-pink-500/20",
    border: "border-pink-400/45",
    icon: Music,
  },
  sfx: {
    color: "text-cyan-300",
    bg: "bg-cyan-500/20",
    border: "border-cyan-400/45",
    icon: Sparkles,
  },
  ambient: {
    color: "text-emerald-300",
    bg: "bg-emerald-500/20",
    border: "border-emerald-400/45",
    icon: Wind,
  },
};

function formatTimecode(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const totalSec = Math.floor(safe / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  const tenths = Math.floor((safe % 1000) / 100);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths}`;
}

export function TimelineEditor({
  lang,
  initialTimeline,
  canPersist,
  onSaved,
}: TimelineEditorProps) {
  const isId = lang === "id";
  const [tracks, setTracks] = useState<TimelineTrack[]>(() =>
    initialTimeline
      ? [...initialTimeline.tracks].sort((a, b) => a.order - b.order)
      : []
  );
  const [inspectorNotes, setInspectorNotes] = useState(
    initialTimeline?.inspectorNotes ?? ""
  );
  const [version, setVersion] = useState(initialTimeline?.version ?? 1);
  const [selected, setSelected] = useState<{
    trackId: string;
    itemId: string;
  } | null>(null);
  const [playheadMs, setPlayheadMs] = useState(0);
  const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{
    tone: "ok" | "err";
    text: string;
  } | null>(null);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const playheadRef = useRef(0);

  useEffect(() => {
    playheadRef.current = playheadMs;
  }, [playheadMs]);

  const totalDurationMs = useMemo(() => {
    let maxMs = initialTimeline?.totalDurationMs ?? 0;
    for (const track of tracks) {
      for (const item of track.items) {
        const end = Math.max(0, item.startMs + item.offsetMs + item.durationMs);
        if (end > maxMs) maxMs = end;
      }
    }
    return Math.max(4000, maxMs);
  }, [tracks, initialTimeline?.totalDurationMs]);

  useEffect(() => {
    if (!isPreviewPlaying) {
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = null;
      return;
    }
    timerRef.current = setInterval(() => {
      const next = playheadRef.current + 100;
      if (next >= totalDurationMs) {
        playheadRef.current = 0;
        setPlayheadMs(0);
        setIsPreviewPlaying(false);
      } else {
        playheadRef.current = next;
        setPlayheadMs(next);
      }
    }, 100);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [isPreviewPlaying, totalDurationMs]);

  const activeItemsAtPlayhead = useMemo(() => {
    const out: Array<{ trackName: string; kind: TimelineTrackKind; item: TimelineItem }> = [];
    for (const track of tracks) {
      if (track.muted) continue;
      for (const item of track.items) {
        if (item.muted) continue;
        const start = Math.max(0, item.startMs + item.offsetMs);
        const end = start + item.durationMs;
        if (playheadMs >= start && playheadMs <= end) {
          out.push({ trackName: track.name, kind: track.kind, item });
        }
      }
    }
    return out;
  }, [tracks, playheadMs]);

  const selectedTrack = selected
    ? tracks.find((t) => t.id === selected.trackId) ?? null
    : null;
  const selectedItem =
    selectedTrack && selected
      ? selectedTrack.items.find((i) => i.id === selected.itemId) ?? null
      : null;

  const updateTrack = (trackId: string, patch: Partial<TimelineTrack>) => {
    setTracks((prev) =>
      prev.map((t) => (t.id === trackId ? { ...t, ...patch } : t))
    );
    setDirty(true);
    setSaveMessage(null);
  };

  const moveTrack = (index: number, delta: -1 | 1) => {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= tracks.length) return;
    startTransition(() => {
      setTracks((prev) => {
        const copy = [...prev];
        const [moved] = copy.splice(index, 1);
        if (!moved) return prev;
        copy.splice(nextIndex, 0, moved);
        return copy.map((t, i) => ({ ...t, order: i }));
      });
      setDirty(true);
      setSaveMessage(null);
    });
  };

  const updateItem = (
    trackId: string,
    itemId: string,
    patch: Partial<TimelineItem>
  ) => {
    setTracks((prev) =>
      prev.map((t) =>
        t.id !== trackId
          ? t
          : {
              ...t,
              items: t.items.map((it) =>
                it.id === itemId ? { ...it, ...patch } : it
              ),
            }
      )
    );
    setDirty(true);
    setSaveMessage(null);
  };

  const handleSaveTimeline = async () => {
    if (!initialTimeline || !canPersist) return;
    setSaving(true);
    setSaveMessage(null);
    try {
      const res = await fetch("/api/production/timeline", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          productionRunId: initialTimeline.productionRunId,
          projectId: initialTimeline.projectId,
          fps: initialTimeline.fps,
          tracks: tracks.map((t, i) => ({ ...t, order: i })),
          inspectorNotes,
        }),
      });
      const data = (await res.json()) as {
        saved?: boolean;
        timeline?: ProductionTimelineRecord;
        error?: string;
      };
      if (res.ok && data.saved && data.timeline) {
        setVersion(data.timeline.version);
        setDirty(false);
        setSaveMessage({
          tone: "ok",
          text: isId
            ? `Timeline tersimpan persisten ke Supabase (versi v${data.timeline.version}).`
            : `Timeline saved persistently to Supabase (version v${data.timeline.version}).`,
        });
        onSaved?.(data.timeline);
      } else {
        setSaveMessage({
          tone: "err",
          text:
            data.error ??
            (isId
              ? "Gagal menyimpan timeline ke database."
              : "Failed to save timeline to database."),
        });
      }
    } catch (err) {
      setSaveMessage({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error saving timeline.",
      });
    } finally {
      setSaving(false);
    }
  };

  if (!initialTimeline || tracks.length === 0) {
    return (
      <div className="studio-card rounded-2xl p-6 text-center space-y-2">
        <Film className="h-7 w-7 text-gray-500 mx-auto" />
        <p className="text-sm font-bold text-white">
          {isId ? "Timeline Belum Tersedia" : "No Timeline Loaded Yet"}
        </p>
        <p className="text-xs text-gray-400 max-w-lg mx-auto">
          {isId
            ? "Buat rencana produksi (Stage 5) dari proyek yang memiliki daftar scene untuk menghasilkan 6 track timeline persisten (Video, Voice, Subtitle .ass, Music, SFX, dan Ambient)."
            : "Create a persistent production plan (Stage 5) from a project with scenes to initialize the 6-track timeline (Video, Voice, .ass Subtitles, Music, SFX, and Ambient)."}
        </p>
      </div>
    );
  }

  const activeSubtitle = activeItemsAtPlayhead.find((a) => a.kind === "subtitle");
  const activeVideo = activeItemsAtPlayhead.find((a) => a.kind === "video");

  return (
    <div className="space-y-4">
      {/* Toolbar + Preview Deck */}
      <div className="studio-card rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setIsPreviewPlaying((p) => !p)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-3.5 py-2 text-xs font-bold text-white transition-colors cursor-pointer"
            >
              {isPreviewPlaying ? (
                <Pause className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              <span>
                {isPreviewPlaying
                  ? isId
                    ? "Jeda"
                    : "Pause"
                  : isId
                    ? "Preview Playhead"
                    : "Preview Playhead"}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setIsPreviewPlaying(false);
                setPlayheadMs(0);
              }}
              className="inline-flex items-center gap-1 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] px-3 py-2 text-xs font-semibold text-gray-200 transition-colors cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>00:00</span>
            </button>
            <span className="font-mono text-xs text-[#FBBF24] bg-[#090A0F] border border-white/10 rounded-lg px-2.5 py-1.5">
              {formatTimecode(playheadMs)} / {formatTimecode(totalDurationMs)} ·{" "}
              {initialTimeline.fps} FPS
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="text-[11px] font-mono text-gray-400">
              v{version} {dirty ? (isId ? "· Belum disimpan" : "· Unsaved") : "· Synced"}
            </span>
            <button
              type="button"
              disabled={!canPersist || saving || !dirty}
              onClick={handleSaveTimeline}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed px-3.5 py-2 text-xs font-bold text-white transition-colors cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" />
              <span>
                {saving
                  ? isId
                    ? "Menyimpan..."
                    : "Saving..."
                  : isId
                    ? "Simpan Timeline"
                    : "Save Timeline"}
              </span>
            </button>
          </div>
        </div>

        {/* Dark Cinematic Live Timeline Cue Monitor */}
        <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 flex flex-col justify-between min-h-[112px] relative overflow-hidden">
          <div className="flex items-center justify-between text-[11px] text-gray-400">
            <span className="font-mono">
              {activeVideo
                ? activeVideo.item.label
                : isId
                  ? "Tidak ada klip video aktif pada posisi scrubber"
                  : "No active video clip at playhead"}
            </span>
            <span className="text-white/50 font-semibold tracking-wider text-[10px]">
              ShaaProduction
            </span>
          </div>

          <div className="py-3 text-center">
            {activeSubtitle ? (
              <p className="inline-block rounded-lg bg-black/75 border border-white/10 px-3 py-1.5 text-xs sm:text-sm font-semibold text-white">
                {activeSubtitle.item.notes || activeSubtitle.item.label}
              </p>
            ) : (
              <p className="text-[11px] text-gray-500">
                {isId
                  ? "Geser scrubber di bawah untuk meninjau sinkronisasi klip, dialog, dan subtitle .ass."
                  : "Drag the scrubber below to inspect clip, dialogue, and .ass subtitle timing."}
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5 text-[10px] text-gray-400">
            {activeItemsAtPlayhead
              .filter((a) => a.kind !== "video" && a.kind !== "subtitle")
              .map((a) => (
                <span
                  key={a.item.id}
                  className="px-2 py-0.5 rounded bg-white/[0.05] border border-white/10"
                >
                  {a.kind.toUpperCase()}: {a.item.label}
                </span>
              ))}
          </div>
        </div>

        {/* Scrubber */}
        <div className="space-y-1">
          <input
            type="range"
            aria-label="Timeline scrubber"
            min={0}
            max={totalDurationMs}
            step={100}
            value={playheadMs}
            onChange={(e) => setPlayheadMs(Number(e.target.value))}
            className="w-full accent-[#E11D48] cursor-pointer"
          />
        </div>

        {saveMessage && (
          <div
            className={`rounded-xl px-3.5 py-2.5 text-xs flex items-center gap-2 border ${
              saveMessage.tone === "ok"
                ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
                : "bg-rose-500/15 border-rose-500/35 text-rose-200"
            }`}
          >
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>{saveMessage.text}</span>
          </div>
        )}
      </div>

      {/* Multi-Track Canvas + Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 studio-card rounded-2xl p-4 space-y-2.5 overflow-x-auto">
          {tracks.map((track, idx) => {
            const meta = TRACK_META[track.kind];
            const Icon = meta.icon;
            return (
              <div
                key={track.id}
                className={`rounded-xl bg-[#090A0F] border border-white/8 p-3 space-y-2 ${
                  track.muted ? "opacity-55" : ""
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <Icon className={`h-3.5 w-3.5 ${meta.color}`} />
                    <span className="font-bold text-white">{track.name}</span>
                    <span className="text-[10px] font-mono text-gray-500">
                      ({track.items.length})
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {track.kind !== "subtitle" && (
                      <label className="inline-flex items-center gap-1.5 text-[10px] text-gray-400">
                        <span>{Math.round(track.volume * 100)}%</span>
                        <input
                          type="range"
                          min={0}
                          max={2}
                          step={0.05}
                          value={track.volume}
                          onChange={(e) =>
                            updateTrack(track.id, { volume: Number(e.target.value) })
                          }
                          className="w-16 accent-[#F59E0B]"
                        />
                      </label>
                    )}
                    <button
                      type="button"
                      onClick={() => updateTrack(track.id, { muted: !track.muted })}
                      title={track.muted ? "Unmute" : "Mute"}
                      className="p-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-gray-300 cursor-pointer"
                    >
                      {track.muted ? (
                        <VolumeX className="h-3.5 w-3.5 text-rose-400" />
                      ) : (
                        <Volume2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveTrack(idx, -1)}
                      title="Move track up"
                      className="p-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-30 text-gray-300 cursor-pointer"
                    >
                      <ArrowUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === tracks.length - 1}
                      onClick={() => moveTrack(idx, 1)}
                      title="Move track down"
                      className="p-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-30 text-gray-300 cursor-pointer"
                    >
                      <ArrowDown className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* Proportional Bar Lane */}
                <div className="relative h-9 rounded-lg bg-[#14161D] border border-white/6 overflow-hidden">
                  {/* Playhead vertical marker */}
                  <div
                    className="absolute top-0 bottom-0 w-0.5 bg-[#E11D48] z-10 pointer-events-none"
                    style={{
                      left: `${Math.min(100, (playheadMs / totalDurationMs) * 100)}%`,
                    }}
                  />
                  {track.items.map((item) => {
                    const effStart = Math.max(0, item.startMs + item.offsetMs);
                    const leftPct = Math.min(98, (effStart / totalDurationMs) * 100);
                    const widthPct = Math.max(
                      3,
                      Math.min(100 - leftPct, (item.durationMs / totalDurationMs) * 100)
                    );
                    const isSel =
                      selected?.trackId === track.id && selected?.itemId === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setSelected({ trackId: track.id, itemId: item.id })}
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        className={`absolute top-1 bottom-1 rounded-md border px-1.5 text-left text-[10px] font-medium truncate transition-colors cursor-pointer ${meta.bg} ${
                          isSel ? "border-white ring-1 ring-white text-white" : `${meta.border} text-gray-100`
                        } ${item.muted ? "opacity-40" : ""}`}
                        title={`${item.label} (${(item.durationMs / 1000).toFixed(1)}s, offset ${item.offsetMs}ms)`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        {/* Clip / Track Inspector */}
        <aside className="studio-card rounded-2xl p-4 space-y-4 text-xs">
          <div className="flex items-center gap-2 font-bold text-white border-b border-white/8 pb-2.5">
            <Sliders className="h-4 w-4 text-[#F59E0B]" />
            <span>{isId ? "Inspector Item & Audio" : "Clip & Audio Inspector"}</span>
          </div>

          {selectedTrack && selectedItem ? (
            <div className="space-y-3">
              <div>
                <p className="text-[10px] uppercase tracking-wider text-gray-400">
                  {selectedTrack.name}
                </p>
                <p className="text-sm font-bold text-white mt-0.5 break-words">
                  {selectedItem.label}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                <div className="rounded-lg bg-[#090A0F] border border-white/8 p-2">
                  <span className="text-gray-400 block text-[10px]">Start</span>
                  <span className="text-white">{formatTimecode(selectedItem.startMs)}</span>
                </div>
                <div className="rounded-lg bg-[#090A0F] border border-white/8 p-2">
                  <span className="text-gray-400 block text-[10px]">
                    {isId ? "Durasi" : "Duration"}
                  </span>
                  <span className="text-white">
                    {(selectedItem.durationMs / 1000).toFixed(2)}s
                  </span>
                </div>
              </div>

              <label className="block space-y-1">
                <span className="text-gray-300 font-semibold">
                  {isId ? "Durasi (ms)" : "Duration (ms)"}
                </span>
                <input
                  type="number"
                  min={250}
                  max={600000}
                  step={100}
                  value={selectedItem.durationMs}
                  onChange={(e) =>
                    updateItem(selectedTrack.id, selectedItem.id, {
                      durationMs: Math.max(250, Number(e.target.value) || 250),
                    })
                  }
                  className="w-full rounded-lg bg-[#090A0F] border border-white/12 px-3 py-1.5 font-mono text-white"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-gray-300 font-semibold">
                  {isId ? "Audio / Timing Offset (ms)" : "Audio / Timing Offset (ms)"}
                </span>
                <input
                  type="number"
                  min={-60000}
                  max={60000}
                  step={50}
                  value={selectedItem.offsetMs}
                  onChange={(e) =>
                    updateItem(selectedTrack.id, selectedItem.id, {
                      offsetMs: Number(e.target.value) || 0,
                    })
                  }
                  className="w-full rounded-lg bg-[#090A0F] border border-white/12 px-3 py-1.5 font-mono text-white"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-gray-300 font-semibold">
                  <span>Volume</span>
                  <span className="font-mono text-[#FBBF24]">
                    {Math.round(selectedItem.volume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={selectedItem.volume}
                  onChange={(e) =>
                    updateItem(selectedTrack.id, selectedItem.id, {
                      volume: Number(e.target.value),
                    })
                  }
                  className="w-full accent-[#E11D48]"
                />
              </label>

              <label className="flex items-center gap-2 text-gray-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={selectedItem.muted}
                  onChange={(e) =>
                    updateItem(selectedTrack.id, selectedItem.id, {
                      muted: e.target.checked,
                    })
                  }
                  className="accent-[#E11D48]"
                />
                <span>{isId ? "Bisukan item ini (Mute)" : "Mute this item"}</span>
              </label>

              {selectedTrack.kind === "voice" && (
                <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-violet-300">
                      {isId ? "Kontrol Ekspresif & Audio" : "Expressive & Audio Controls"}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                        selectedItem.lipSyncStatus === "audio_derived_ready"
                          ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                          : "bg-white/5 text-gray-400 border-white/10"
                      }`}
                    >
                      {selectedItem.lipSyncStatus === "audio_derived_ready"
                        ? `Lip-sync (${selectedItem.visemeCount ?? 0} visemes)`
                        : isId
                          ? "Lip-sync: data_unavailable"
                          : "Lip-sync: data_unavailable"}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <span className="text-[11px] text-gray-400">
                        {isId ? "Emosi" : "Emotion"}
                      </span>
                      <select
                        value={selectedItem.emotion ?? "neutral"}
                        onChange={(e) =>
                          updateItem(selectedTrack.id, selectedItem.id, {
                            emotion: e.target.value,
                          })
                        }
                        className="w-full rounded-lg bg-[#17181F] border border-white/12 px-2 py-1 text-[11px] text-white"
                      >
                        {["neutral", "calm", "warm", "cold", "irritated", "energetic", "playful", "mischievous", "serious", "whisper", "urgent"].map(
                          (emo) => (
                            <option key={emo} value={emo}>
                              {emo}
                            </option>
                          )
                        )}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-gray-400">
                        {isId ? "Interupsi" : "Interruption"}
                      </span>
                      <select
                        value={selectedItem.interruptionMode ?? "none"}
                        onChange={(e) =>
                          updateItem(selectedTrack.id, selectedItem.id, {
                            interruptionMode: e.target.value as
                              | "none"
                              | "tight_turn"
                              | "overlap_interrupt",
                          })
                        }
                        className="w-full rounded-lg bg-[#17181F] border border-white/12 px-2 py-1 text-[11px] text-white"
                      >
                        <option value="none">{isId ? "Normal (jeda)" : "Normal pause"}</option>
                        <option value="tight_turn">{isId ? "Cepat (tight turn)" : "Tight turn"}</option>
                        <option value="overlap_interrupt">{isId ? "Potong / overlap" : "Overlap interrupt"}</option>
                      </select>
                    </label>
                  </div>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px] text-gray-400">
                      <span>{isId ? "Tempo / Speed (Kiosapi.id 0.25–4.0x)" : "Tempo / Speed (0.25–4.0x)"}</span>
                      <span className="font-mono text-white">
                        {(selectedItem.speed ?? 1.0).toFixed(2)}x
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.5}
                      max={2.0}
                      step={0.05}
                      value={selectedItem.speed ?? 1.0}
                      onChange={(e) =>
                        updateItem(selectedTrack.id, selectedItem.id, {
                          speed: Number(e.target.value),
                        })
                      }
                      className="w-full accent-violet-400"
                    />
                  </label>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <span className="text-[11px] text-gray-400">
                        {isId ? "Jeda Sebelum (ms)" : "Pause Before (ms)"}
                      </span>
                      <input
                        type="number"
                        min={0}
                        max={5000}
                        step={50}
                        value={selectedItem.pauseBeforeMs ?? 150}
                        onChange={(e) =>
                          updateItem(selectedTrack.id, selectedItem.id, {
                            pauseBeforeMs: Math.max(0, Math.min(5000, Number(e.target.value) || 0)),
                          })
                        }
                        className="w-full rounded-lg bg-[#17181F] border border-white/12 px-2 py-1 font-mono text-[11px] text-white"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-gray-400">
                        {isId ? "Jeda Sesudah (ms)" : "Pause After (ms)"}
                      </span>
                      <input
                        type="number"
                        min={0}
                        max={5000}
                        step={50}
                        value={selectedItem.pauseAfterMs ?? 180}
                        onChange={(e) =>
                          updateItem(selectedTrack.id, selectedItem.id, {
                            pauseAfterMs: Math.max(0, Math.min(5000, Number(e.target.value) || 0)),
                          })
                        }
                        className="w-full rounded-lg bg-[#17181F] border border-white/12 px-2 py-1 font-mono text-[11px] text-white"
                      />
                    </label>
                  </div>

                  {selectedItem.actualAudioDurationMs && (
                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/8 text-[11px]">
                      <span className="text-gray-400 font-mono">
                        {isId ? "Durasi aktual:" : "Actual audio:"}{" "}
                        {(selectedItem.actualAudioDurationMs / 1000).toFixed(2)}s
                        {selectedItem.takeVersion ? ` · v${selectedItem.takeVersion}` : ""}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          updateItem(selectedTrack.id, selectedItem.id, {
                            durationMs: selectedItem.actualAudioDurationMs!,
                          })
                        }
                        className="px-2 py-0.5 rounded bg-violet-500/20 hover:bg-violet-500/35 text-violet-200 font-semibold cursor-pointer"
                      >
                        {isId ? "Samakan Durasi" : "Snap to Audio"}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {selectedItem.notes && (
                <div className="rounded-lg bg-[#090A0F] border border-white/8 p-2.5 text-[11px] text-gray-300">
                  {selectedItem.notes}
                </div>
              )}
            </div>
          ) : (
            <p className="text-gray-400 leading-relaxed">
              {isId
                ? "Klik salah satu klip, dialog, musik, SFX, atau subtitle pada track untuk mengatur durasi, offset (ms), volume, dan mute."
                : "Select any clip, dialogue, music, SFX, or subtitle block to edit duration, offset (ms), volume, and mute."}
            </p>
          )}

          <div className="pt-3 border-t border-white/8 space-y-1.5">
            <label className="block text-gray-300 font-semibold">
              {isId ? "Catatan Editing (Persisten)" : "Editing Notes (Persisted)"}
            </label>
            <textarea
              rows={3}
              value={inspectorNotes}
              onChange={(e) => {
                setInspectorNotes(e.target.value);
                setDirty(true);
              }}
              placeholder={
                isId
                  ? "Catat penyesuaian crossfade, timing subtitle, atau volume..."
                  : "Record crossfade, subtitle timing, or mix adjustments..."
              }
              className="w-full rounded-lg bg-[#090A0F] border border-white/12 px-3 py-2 text-xs text-white placeholder:text-gray-500"
            />
          </div>
        </aside>
      </div>
    </div>
  );
}
