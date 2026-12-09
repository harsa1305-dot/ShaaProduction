import { z } from "zod";
import {
  PHASE4_DEFAULT_FPS,
  type PlannedClipSpec,
  type ProductionClipRecord,
  type ProductionTimelineRecord,
  type TimelineTrack,
} from "./types";

export const timelineItemSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    label: z.string().trim().min(1).max(240),
    startMs: z.number().int().min(0).max(86_400_000),
    durationMs: z.number().int().min(50).max(86_400_000),
    offsetMs: z.number().int().min(-60_000).max(60_000),
    volume: z.number().min(0).max(2),
    muted: z.boolean(),
    sourceRefId: z.string().max(160).nullable().optional(),
    speakerSlug: z.string().max(80).nullable().optional(),
    storageBucket: z
      .enum(["clips", "audio", "subtitles", "exports", "mascots", "references"])
      .nullable()
      .optional(),
    storagePath: z.string().max(500).nullable().optional(),
    notes: z.string().max(600).optional(),
    emotion: z.string().max(60).optional(),
    speed: z.number().min(0.25).max(4.0).optional(),
    pauseBeforeMs: z.number().int().min(0).max(5000).optional(),
    pauseAfterMs: z.number().int().min(0).max(5000).optional(),
    interruptionMode: z.enum(["none", "tight_turn", "overlap_interrupt"]).optional(),
    actualAudioDurationMs: z.number().int().min(50).max(86_400_000).nullable().optional(),
    takeVersion: z.number().int().min(1).max(999).optional(),
    lipSyncStatus: z.enum(["audio_derived_ready", "data_unavailable"]).optional(),
    visemeCount: z.number().int().min(0).max(100_000).optional(),
  })
  .strict();

export const timelineTrackSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    kind: z.enum(["video", "voice", "music", "sfx", "subtitle", "ambient"]),
    name: z.string().trim().min(1).max(120),
    order: z.number().int().min(0).max(50),
    volume: z.number().min(0).max(2),
    muted: z.boolean(),
    locked: z.boolean(),
    items: z.array(timelineItemSchema).max(500),
  })
  .strict();

export const saveProductionTimelineSchema = z
  .object({
    productionRunId: z.string().uuid(),
    projectId: z.string().uuid(),
    fps: z.number().min(1).max(60).default(PHASE4_DEFAULT_FPS),
    tracks: z.array(timelineTrackSchema).min(1).max(24),
    inspectorNotes: z.string().max(2000).optional().default(""),
  })
  .strict();

export type SaveProductionTimelineInput = z.infer<typeof saveProductionTimelineSchema>;

export function computeTimelineTotalDurationMs(tracks: TimelineTrack[]): number {
  let maxMs = 0;
  for (const track of tracks) {
    for (const item of track.items) {
      const end = Math.max(0, item.startMs + item.offsetMs + item.durationMs);
      if (end > maxMs) maxMs = end;
    }
  }
  return maxMs;
}

/**
 * Generates an initial persistent 6-track anime editing timeline (`video`, `voice`, `music`,
 * `sfx`, `subtitle`, `ambient`) from planned or persisted clip records.
 */
export function buildDefaultProductionTimeline(params: {
  ownerId: string;
  productionRunId: string;
  projectId: string;
  clips: Array<
    Pick<
      PlannedClipSpec | ProductionClipRecord,
      "clipOrder" | "sceneTitle" | "durationSeconds" | "dialogueCues" | "audioDirection"
    > & { id?: string; storagePath?: string | null }
  >;
  subtitleStoragePath?: string | null;
  fps?: number;
}): ProductionTimelineRecord {
  const ordered = [...params.clips].sort((a, b) => a.clipOrder - b.clipOrder);

  const videoItems: TimelineTrack["items"] = [];
  const voiceItems: TimelineTrack["items"] = [];
  const musicItems: TimelineTrack["items"] = [];
  const sfxItems: TimelineTrack["items"] = [];
  const subtitleItems: TimelineTrack["items"] = [];
  const ambientItems: TimelineTrack["items"] = [];

  let cursorMs = 0;
  for (const clip of ordered) {
    const durMs = Math.round(clip.durationSeconds * 1000);
    videoItems.push({
      id: `v-clip-${clip.clipOrder}`,
      label: `Clip #${clip.clipOrder} · ${clip.sceneTitle}`,
      startMs: cursorMs,
      durationMs: durMs,
      offsetMs: 0,
      volume: clip.audioDirection?.nativeAudioEnabled ? 1 : 0,
      muted: false,
      sourceRefId: clip.id ?? null,
      storageBucket: clip.storagePath ? "clips" : null,
      storagePath: clip.storagePath ?? null,
    });

    for (const cue of clip.dialogueCues ?? []) {
      const cueStart = cursorMs + Math.round(Math.max(0, cue.startSec) * 1000);
      const measuredMs =
        typeof cue.actualAudioDurationSec === "number" && cue.actualAudioDurationSec > 0
          ? Math.round(cue.actualAudioDurationSec * 1000)
          : null;
      const cueDur = Math.max(
        250,
        measuredMs ?? Math.round(Math.max(0.25, cue.endSec - cue.startSec) * 1000)
      );
      voiceItems.push({
        id: `voice-${clip.clipOrder}-${cue.id}`,
        label: `${cue.speakerName}: ${cue.text.slice(0, 42)}`,
        startMs: cueStart,
        durationMs: cueDur,
        offsetMs: 0,
        volume: 1,
        muted: false,
        sourceRefId: cue.audioAssetId ?? cue.voiceProfileId ?? null,
        speakerSlug: cue.speakerSlug,
        notes: cue.text,
        emotion: cue.emotion,
        speed: cue.speed,
        pauseBeforeMs: cue.pauseBeforeMs,
        pauseAfterMs: cue.pauseAfterMs,
        interruptionMode: cue.interruptionMode,
        actualAudioDurationMs: measuredMs,
        takeVersion: cue.takeVersion,
        lipSyncStatus: cue.lipSyncStatus,
        visemeCount: cue.visemeCount,
      });
      subtitleItems.push({
        id: `sub-${clip.clipOrder}-${cue.id}`,
        label: `[${cue.speakerName}] ${cue.text.slice(0, 46)}`,
        startMs: cueStart,
        durationMs: cueDur,
        offsetMs: 0,
        volume: 1,
        muted: false,
        speakerSlug: cue.speakerSlug,
        storageBucket: params.subtitleStoragePath ? "subtitles" : null,
        storagePath: params.subtitleStoragePath ?? null,
        notes: cue.text,
      });
    }

    if (clip.audioDirection?.bgmCue?.trim()) {
      musicItems.push({
        id: `bgm-clip-${clip.clipOrder}`,
        label: clip.audioDirection.bgmCue.trim(),
        startMs: cursorMs,
        durationMs: durMs,
        offsetMs: 0,
        volume: 0.45,
        muted: false,
      });
    }

    (clip.audioDirection?.sfxCues ?? []).forEach((sfx, idx) => {
      if (!sfx.trim()) return;
      sfxItems.push({
        id: `sfx-clip-${clip.clipOrder}-${idx + 1}`,
        label: sfx.trim(),
        startMs: cursorMs + Math.min(durMs - 300, idx * 1200),
        durationMs: Math.min(1800, durMs),
        offsetMs: 0,
        volume: 0.85,
        muted: false,
      });
    });

    if (clip.audioDirection?.ambientCue?.trim()) {
      ambientItems.push({
        id: `amb-clip-${clip.clipOrder}`,
        label: clip.audioDirection.ambientCue.trim(),
        startMs: cursorMs,
        durationMs: durMs,
        offsetMs: 0,
        volume: 0.35,
        muted: false,
      });
    }

    cursorMs += durMs;
  }

  const tracks: TimelineTrack[] = [
    {
      id: "track-video",
      kind: "video",
      name: "Video Clips (24 FPS)",
      order: 0,
      volume: 1,
      muted: false,
      locked: false,
      items: videoItems,
    },
    {
      id: "track-voice",
      kind: "voice",
      name: "Voice / Dialogue",
      order: 1,
      volume: 1,
      muted: false,
      locked: false,
      items: voiceItems,
    },
    {
      id: "track-subtitle",
      kind: "subtitle",
      name: "Anime Subtitles (.ass)",
      order: 2,
      volume: 1,
      muted: false,
      locked: false,
      items: subtitleItems,
    },
    {
      id: "track-music",
      kind: "music",
      name: "Music / BGM",
      order: 3,
      volume: 0.45,
      muted: false,
      locked: false,
      items: musicItems,
    },
    {
      id: "track-sfx",
      kind: "sfx",
      name: "SFX Cues",
      order: 4,
      volume: 0.85,
      muted: false,
      locked: false,
      items: sfxItems,
    },
    {
      id: "track-ambient",
      kind: "ambient",
      name: "Environment / Ambient",
      order: 5,
      volume: 0.35,
      muted: false,
      locked: false,
      items: ambientItems,
    },
  ];

  return {
    id: `draft-timeline-${params.productionRunId}`,
    userId: params.ownerId,
    productionRunId: params.productionRunId,
    projectId: params.projectId,
    version: 1,
    fps: params.fps ?? PHASE4_DEFAULT_FPS,
    totalDurationMs: Math.max(cursorMs, computeTimelineTotalDurationMs(tracks)),
    tracks,
    inspectorNotes: "",
    updatedAt: new Date().toISOString(),
  };
}

export interface ActualAudioTimingOverride {
  actualDurationMs: number;
  storagePath?: string | null;
  sourceRefId?: string | null;
  takeVersion?: number;
  lipSyncStatus?: "audio_derived_ready" | "data_unavailable";
  visemeCount?: number;
}

/**
 * Synchronizes voice and linked subtitle timeline items to actual measured audio
 * durations (rather than text-length estimates), honoring pauseBeforeMs, pauseAfterMs,
 * and natural dialogue interruptionMode (`none` | `tight_turn` | `overlap_interrupt`).
 */
export function syncTimelineToActualAudioDurations(
  timeline: ProductionTimelineRecord,
  measuredByVoiceItemOrRefId: Record<string, ActualAudioTimingOverride>
): {
  timeline: ProductionTimelineRecord;
  updatedVoiceItems: number;
  updatedSubtitleItems: number;
  totalDeltaMs: number;
} {
  let updatedVoiceItems = 0;
  let updatedSubtitleItems = 0;
  let totalDeltaMs = 0;

  // Map voice item suffix (e.g. `1-cue-1` from `voice-1-cue-1`) -> updated { startMs, durationMs }
  const syncedVoiceTimingBySuffix = new Map<string, { startMs: number; durationMs: number }>();

  const nextTracks: TimelineTrack[] = timeline.tracks.map((track) => {
    if (track.kind !== "voice") return track;

    let prevEndMs = 0;
    const nextItems = track.items.map((item, idx) => {
      const override =
        measuredByVoiceItemOrRefId[item.id] ??
        (item.sourceRefId ? measuredByVoiceItemOrRefId[item.sourceRefId] : undefined) ??
        (item.actualAudioDurationMs
          ? { actualDurationMs: item.actualAudioDurationMs }
          : undefined);

      const newDurationMs = override
        ? Math.max(50, Math.round(override.actualDurationMs))
        : item.durationMs;

      const mode = item.interruptionMode ?? "none";
      const pauseBeforeMs = item.pauseBeforeMs ?? (mode === "tight_turn" ? 80 : mode === "overlap_interrupt" ? 0 : 120);
      const pauseAfterMs = item.pauseAfterMs ?? 120;

      let newStartMs = item.startMs;
      if (idx > 0) {
        if (mode === "overlap_interrupt") {
          // Natural comedic/dramatic interruption overlapping the last ~250ms of the previous speaker
          newStartMs = Math.max(0, prevEndMs - 250);
        } else if (mode === "tight_turn") {
          newStartMs = Math.max(0, prevEndMs + Math.min(pauseBeforeMs, 120));
        } else {
          newStartMs = Math.max(item.startMs, prevEndMs + pauseBeforeMs);
        }
      }

      if (override || newStartMs !== item.startMs) {
        updatedVoiceItems += 1;
        totalDeltaMs += newDurationMs - item.durationMs;
      }

      prevEndMs = newStartMs + newDurationMs + (mode === "none" ? pauseAfterMs : 0);

      const suffix = item.id.startsWith("voice-") ? item.id.slice("voice-".length) : item.id;
      syncedVoiceTimingBySuffix.set(suffix, {
        startMs: newStartMs,
        durationMs: newDurationMs,
      });

      return {
        ...item,
        startMs: newStartMs,
        durationMs: newDurationMs,
        actualAudioDurationMs: override ? newDurationMs : item.actualAudioDurationMs,
        sourceRefId: override?.sourceRefId ?? item.sourceRefId,
        storageBucket: override?.storagePath ? ("audio" as const) : item.storageBucket,
        storagePath: override?.storagePath ?? item.storagePath,
        takeVersion: override?.takeVersion ?? item.takeVersion,
        lipSyncStatus: override?.lipSyncStatus ?? item.lipSyncStatus,
        visemeCount: override?.visemeCount ?? item.visemeCount,
      };
    });

    return {
      ...track,
      items: nextItems,
    };
  });

  // Lock linked subtitle items (`sub-<suffix>`) to exact synced voice startMs/durationMs
  const finalTracks = nextTracks.map((track) => {
    if (track.kind !== "subtitle") return track;
    return {
      ...track,
      items: track.items.map((sub) => {
        const suffix = sub.id.startsWith("sub-") ? sub.id.slice("sub-".length) : sub.id;
        const voiceTiming = syncedVoiceTimingBySuffix.get(suffix);
        if (!voiceTiming) return sub;
        if (
          sub.startMs !== voiceTiming.startMs ||
          sub.durationMs !== voiceTiming.durationMs
        ) {
          updatedSubtitleItems += 1;
        }
        return {
          ...sub,
          startMs: voiceTiming.startMs,
          durationMs: voiceTiming.durationMs,
        };
      }),
    };
  });

  return {
    timeline: {
      ...timeline,
      tracks: finalTracks,
      totalDurationMs: Math.max(
        timeline.totalDurationMs,
        computeTimelineTotalDurationMs(finalTracks)
      ),
      updatedAt: new Date().toISOString(),
    },
    updatedVoiceItems,
    updatedSubtitleItems,
    totalDeltaMs,
  };
}
