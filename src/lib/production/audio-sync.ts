import {
  buildFfmpegAudioNormalizeFilter,
  DEFAULT_ANIME_AUDIO_POSTPROCESS,
  type FfmpegAudioPostProcessProfile,
} from "@/lib/providers/audio-adapter";
import type { PlannedClipSpec, ProductionAudioMode } from "./types";

export interface AudioTrackSegmentInput {
  id: string;
  kind: "voice" | "music" | "sfx" | "ambient" | "native_clip";
  clipOrder?: number | null;
  sceneId?: string | null;
  speakerSlug?: string | null;
  label: string;
  startSec: number;
  expectedDurationSec: number;
  /** Actual measured audio asset duration (null if asset not synthesized/probed yet). */
  actualAudioDurationSec: number | null;
  /** True when the audio asset exists in private Storage or native clip audio stream. */
  hasAudioStream: boolean;
  offsetMs?: number;
  volume?: number; // 0..2
  fadeInSec?: number;
  fadeOutSec?: number;
  muted?: boolean;
  /** True only when provider explicitly supplied phoneme/viseme timestamps. */
  hasVisemeTimestamps?: boolean;
}

export interface AlignedAudioSegment {
  id: string;
  kind: AudioTrackSegmentInput["kind"];
  label: string;
  effectiveStartSec: number;
  effectiveEndSec: number;
  offsetMs: number;
  volume: number;
  fadeInSec: number;
  fadeOutSec: number;
  muted: boolean;
  durationDeltaSec: number | null;
}

export interface AudioSyncDiagnosticIssue {
  severity: "info" | "warning" | "error";
  code:
    | "MISSING_AUDIO_STREAM"
    | "AUDIO_DURATION_MISMATCH"
    | "DIALOGUE_EXCEEDS_CLIP"
    | "NATIVE_VOICE_CONSISTENCY_NOTICE"
    | "LIPSYNC_DATA_UNAVAILABLE"
    | "NEGATIVE_EFFECTIVE_OFFSET";
  segmentId?: string;
  clipOrder?: number | null;
  message: string;
}

export interface AudioVideoSyncPlan {
  audioMode: ProductionAudioMode;
  profile: FfmpegAudioPostProcessProfile;
  normalizeFilter: string;
  clipCrossfadeSeconds: number;
  totalVideoDurationSec: number;
  alignedSegments: AlignedAudioSegment[];
  diagnostics: {
    healthy: boolean;
    missingAudioCount: number;
    durationMismatchCount: number;
    lipSyncStatus: "data_unavailable" | "timing_aligned";
    lipSyncNote: string;
    nativeVoiceConsistencyNote: string | null;
    issues: AudioSyncDiagnosticIssue[];
    warnings: string[];
    errors: string[];
  };
  ffmpegFilterPreview: string;
}

const DEFAULT_MISMATCH_TOLERANCE_SEC = 0.5;

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

/**
 * Aligns dialog, music, SFX, ambient, and native clip audio to the planned video clip
 * timeline, builds EBU R128 `-14 LUFS` normalization + fade/crossfade directives, and
 * produces HONEST diagnostics (never fabricating lip-sync metrics).
 */
export function buildAudioSyncPlan(params: {
  audioMode: ProductionAudioMode;
  clips: Array<
    Pick<
      PlannedClipSpec,
      "clipOrder" | "sceneId" | "startOffsetSeconds" | "durationSeconds" | "dialogueCues"
    >
  >;
  segments: AudioTrackSegmentInput[];
  profile?: Partial<FfmpegAudioPostProcessProfile>;
  mismatchToleranceSec?: number;
}): AudioVideoSyncPlan {
  const profile: FfmpegAudioPostProcessProfile = {
    ...DEFAULT_ANIME_AUDIO_POSTPROCESS,
    ...(params.profile ?? {}),
  };
  const tolerance = Math.max(0.05, params.mismatchToleranceSec ?? DEFAULT_MISMATCH_TOLERANCE_SEC);
  const normalizeFilter = buildFfmpegAudioNormalizeFilter(profile);
  const totalVideoDurationSec = params.clips.reduce((acc, c) => acc + c.durationSeconds, 0);

  const issues: AudioSyncDiagnosticIssue[] = [];
  const alignedSegments: AlignedAudioSegment[] = [];
  let missingAudioCount = 0;
  let durationMismatchCount = 0;
  let anyVisemeData = false;

  for (const seg of params.segments) {
    if (seg.hasVisemeTimestamps) anyVisemeData = true;

    const offsetMs = Math.round(Number.isFinite(seg.offsetMs) ? (seg.offsetMs ?? 0) : 0);
    const rawStart = seg.startSec + offsetMs / 1000;
    if (rawStart < 0) {
      issues.push({
        severity: "warning",
        code: "NEGATIVE_EFFECTIVE_OFFSET",
        segmentId: seg.id,
        clipOrder: seg.clipOrder ?? null,
        message: `Audio segment '${seg.label}' offset (${offsetMs}ms) shifts start before 0.0s; clamped to 0.0s.`,
      });
    }
    const effectiveStartSec = Math.max(0, Math.round(rawStart * 1000) / 1000);
    const activeDuration = Math.max(
      0.05,
      seg.actualAudioDurationSec ?? seg.expectedDurationSec
    );
    const effectiveEndSec = Math.round((effectiveStartSec + activeDuration) * 1000) / 1000;

    const volume = clamp(seg.volume ?? 1, 0, 2);
    const fadeInSec = clamp(seg.fadeInSec ?? 0, 0, Math.min(3, activeDuration / 2));
    const fadeOutSec = clamp(seg.fadeOutSec ?? 0, 0, Math.min(3, activeDuration / 2));
    const muted = Boolean(seg.muted);

    if (!seg.hasAudioStream && !muted) {
      missingAudioCount += 1;
      issues.push({
        severity: "error",
        code: "MISSING_AUDIO_STREAM",
        segmentId: seg.id,
        clipOrder: seg.clipOrder ?? null,
        message: `Missing audio stream/asset for '${seg.label}' (${seg.kind}).`,
      });
    }

    let durationDeltaSec: number | null = null;
    if (seg.actualAudioDurationSec !== null && seg.expectedDurationSec > 0) {
      durationDeltaSec =
        Math.round((seg.actualAudioDurationSec - seg.expectedDurationSec) * 1000) / 1000;
      if (Math.abs(durationDeltaSec) > tolerance) {
        durationMismatchCount += 1;
        issues.push({
          severity: "warning",
          code: "AUDIO_DURATION_MISMATCH",
          segmentId: seg.id,
          clipOrder: seg.clipOrder ?? null,
          message: `Audio duration mismatch on '${seg.label}': expected ${seg.expectedDurationSec.toFixed(2)}s, actual ${seg.actualAudioDurationSec.toFixed(2)}s (delta ${durationDeltaSec > 0 ? "+" : ""}${durationDeltaSec.toFixed(2)}s).`,
        });
      }
    }

    alignedSegments.push({
      id: seg.id,
      kind: seg.kind,
      label: seg.label,
      effectiveStartSec,
      effectiveEndSec,
      offsetMs,
      volume,
      fadeInSec,
      fadeOutSec,
      muted,
      durationDeltaSec,
    });
  }

  // Detect dialogue cues that spill beyond their assigned clip duration
  for (const clip of params.clips) {
    for (const cue of clip.dialogueCues) {
      if (cue.endSec > clip.durationSeconds + 0.05) {
        issues.push({
          severity: "warning",
          code: "DIALOGUE_EXCEEDS_CLIP",
          clipOrder: clip.clipOrder,
          message: `Dialogue cue '${cue.id}' (${cue.speakerName}) ends at ${cue.endSec.toFixed(2)}s, exceeding Clip #${clip.clipOrder} duration (${clip.durationSeconds}s).`,
        });
      }
    }
  }

  // Honest transparency notice when relying on MiniMax-H3 native audio across multiple clips
  let nativeVoiceConsistencyNote: string | null = null;
  if (params.audioMode === "minimax_h3_native" && params.clips.length > 1) {
    nativeVoiceConsistencyNote =
      "MiniMax-H3 generates audio independently per clip; subtle vocal timbre drift can occur across clip cuts. For strictly uniform character voices across episodes, switch to approved Voice Identity Bible dubbing (Kiosapi.id Grok TTS · xai/grok-tts) once paid generation is authorized.";
    issues.push({
      severity: "info",
      code: "NATIVE_VOICE_CONSISTENCY_NOTICE",
      message: nativeVoiceConsistencyNote,
    });
  }

  // Honest lip-sync status: NEVER fabricate lip-sync alignment scores when viseme data is absent
  const lipSyncStatus: "data_unavailable" | "timing_aligned" = anyVisemeData
    ? "timing_aligned"
    : "data_unavailable";
  const lipSyncNote = anyVisemeData
    ? "Provider-supplied viseme/phoneme timestamps detected for lip-sync timing alignment."
    : "Lip-sync phoneme/viseme telemetry is unavailable from MiniMax-H3 / Kiosapi.id TTS; only macro cue start/end timing is verified (no fabricated lip-sync score).";

  if (!anyVisemeData) {
    issues.push({
      severity: "info",
      code: "LIPSYNC_DATA_UNAVAILABLE",
      message: lipSyncNote,
    });
  }

  const filterFragments = alignedSegments
    .filter((s) => !s.muted)
    .map((s, idx) => {
      const delayMs = Math.round(s.effectiveStartSec * 1000);
      const dur = Math.max(0.05, s.effectiveEndSec - s.effectiveStartSec);
      const chain: string[] = [`volume=${s.volume.toFixed(3)}`];
      if (s.fadeInSec > 0) {
        chain.push(`afade=t=in:st=0:d=${s.fadeInSec.toFixed(2)}`);
      }
      if (s.fadeOutSec > 0) {
        const outStart = Math.max(0, dur - s.fadeOutSec);
        chain.push(`afade=t=out:st=${outStart.toFixed(2)}:d=${s.fadeOutSec.toFixed(2)}`);
      }
      if (delayMs > 0) {
        chain.push(`adelay=${delayMs}|${delayMs}`);
      }
      return `[a${idx}]${chain.join(",")}[amix${idx}]`;
    });

  const ffmpegFilterPreview =
    filterFragments.length > 0
      ? `${filterFragments.join(";")};${filterFragments
          .map((_, idx) => `[amix${idx}]`)
          .join("")}amix=inputs=${filterFragments.length}:normalize=0,${normalizeFilter}[aout]`
      : `[0:a]${normalizeFilter}[aout]`;

  const errors = issues.filter((i) => i.severity === "error").map((i) => i.message);
  const warnings = issues.filter((i) => i.severity === "warning").map((i) => i.message);

  return {
    audioMode: params.audioMode,
    profile,
    normalizeFilter,
    clipCrossfadeSeconds: profile.clipCrossfadeSeconds,
    totalVideoDurationSec,
    alignedSegments,
    diagnostics: {
      healthy: errors.length === 0,
      missingAudioCount,
      durationMismatchCount,
      lipSyncStatus,
      lipSyncNote,
      nativeVoiceConsistencyNote,
      issues,
      warnings,
      errors,
    },
    ffmpegFilterPreview,
  };
}
