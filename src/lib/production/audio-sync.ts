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

export type SilenceGapCategory =
  | "intentional_dramatic_pause"
  | "unintentional_silence"
  | "technical_audio_gap";

export interface IntentionalPauseWindow {
  startSec: number;
  endSec: number;
  reason: string;
  source: "director_cue_pause" | "visual_only_scene" | "explicit_beat";
  clipOrder?: number | null;
}

export interface DetectedSilenceInterval {
  startSec: number;
  endSec: number;
  durationSec: number;
  reachesEof?: boolean;
}

export interface ClassifiedSilenceGap extends DetectedSilenceInterval {
  category: SilenceGapCategory;
  preserve: boolean;
  recommendedAction: "preserve" | "trim_tail_safely" | "flag_for_review";
  reason: string;
  matchedPauseReason?: string | null;
}

export interface SilenceGapAnalysisReport {
  totalDurationSec: number;
  events: ClassifiedSilenceGap[];
  intentionalPauseCount: number;
  unintentionalSilenceCount: number;
  technicalAudioGapCount: number;
  leadingSilenceSec: number;
  trailingSilenceSec: number;
  totalUnintentionalSilenceSec: number;
  recommendedSafeTrimDurationSec: number | null;
  trailingSilencePreservedAsIntentional: boolean;
  hasBlockingAudioGaps: boolean;
  warnings: string[];
  summary: string;
}

export interface AudioSyncDiagnosticIssue {
  severity: "info" | "warning" | "error";
  code:
    | "MISSING_AUDIO_STREAM"
    | "AUDIO_DURATION_MISMATCH"
    | "DIALOGUE_EXCEEDS_CLIP"
    | "UNINTENTIONAL_CLIP_TAIL_SILENCE"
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
  intentionalPauseWindows: IntentionalPauseWindow[];
  alignedSegments: AlignedAudioSegment[];
  diagnostics: {
    healthy: boolean;
    missingAudioCount: number;
    durationMismatchCount: number;
    lipSyncStatus: "data_unavailable" | "timing_aligned";
    lipSyncCapabilityMode:
      | "prompt_guided_non_phoneme"
      | "native_model_audio_unverified"
      | "viseme_aligned";
    lipSyncNote: string;
    nativeVoiceConsistencyNote: string | null;
    issues: AudioSyncDiagnosticIssue[];
    warnings: string[];
    errors: string[];
  };
  ffmpegFilterPreview: string;
}

const DEFAULT_MISMATCH_TOLERANCE_SEC = 0.5;
const INTENTIONAL_BEAT_HINT_REGEX =
  /\b(dramatic pause|silent beat|silent acting|jeda dramatis|reaction beat|emotional hold|quiet beat|hectic pause|lingering gaze)\b/i;

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

/**
 * Extracts explicit AI Director intentional pause windows from planned/persisted clips
 * so downstream FFmpeg assembly & Quality Gate PRESERVE intentional dramatic pauses
 * while trimming/flagging unintentional or technical dead air.
 */
export function extractIntentionalPauseWindowsFromClips(
  clips: ReadonlyArray<
    Pick<
      PlannedClipSpec,
      "clipOrder" | "startOffsetSeconds" | "durationSeconds" | "dialogueCues"
    > & {
      sceneTitle?: string | null;
      promptVisual?: string | null;
    }
  >
): IntentionalPauseWindow[] {
  const ordered = [...clips].sort((a, b) => a.clipOrder - b.clipOrder);
  const windows: IntentionalPauseWindow[] = [];
  let cursor = 0;

  for (const clip of ordered) {
    const clipStart =
      typeof clip.startOffsetSeconds === "number" &&
      Number.isFinite(clip.startOffsetSeconds) &&
      clip.startOffsetSeconds >= 0
        ? clip.startOffsetSeconds
        : cursor;
    const clipDur = Math.max(1, Number(clip.durationSeconds) || 4);
    const clipEnd = round3(clipStart + clipDur);
    cursor = clipEnd;

    const cues = Array.isArray(clip.dialogueCues)
      ? clip.dialogueCues.filter((c) => typeof c.text === "string" && c.text.trim().length > 0)
      : [];

    if (cues.length === 0) {
      windows.push({
        startSec: round3(clipStart),
        endSec: clipEnd,
        reason: `Visual-only silent acting beat on Clip #${clip.clipOrder}`,
        source: "visual_only_scene",
        clipOrder: clip.clipOrder,
      });
      continue;
    }

    let lastCueAbsEnd = clipStart;
    for (const cue of cues) {
      const cueStart = clipStart + Math.max(0, Number(cue.startSec) || 0);
      const cueDur =
        typeof cue.actualAudioDurationSec === "number" && cue.actualAudioDurationSec > 0
          ? cue.actualAudioDurationSec
          : Math.max(0.2, (Number(cue.endSec) || 0) - (Number(cue.startSec) || 0));
      const cueEnd = Math.min(clipEnd, round3(cueStart + cueDur));
      if (cueEnd > lastCueAbsEnd) lastCueAbsEnd = cueEnd;

      const pauseBeforeMs =
        typeof cue.pauseBeforeMs === "number" && Number.isFinite(cue.pauseBeforeMs)
          ? cue.pauseBeforeMs
          : 0;
      if (pauseBeforeMs >= 400) {
        windows.push({
          startSec: round3(Math.max(clipStart, cueStart - pauseBeforeMs / 1000)),
          endSec: round3(cueStart),
          reason: `Director pauseBeforeMs (${Math.round(pauseBeforeMs)}ms) before ${cue.speakerName}'s line`,
          source: "director_cue_pause",
          clipOrder: clip.clipOrder,
        });
      }

      const pauseAfterMs =
        typeof cue.pauseAfterMs === "number" && Number.isFinite(cue.pauseAfterMs)
          ? cue.pauseAfterMs
          : 0;
      if (pauseAfterMs >= 400) {
        windows.push({
          startSec: round3(cueEnd),
          endSec: round3(Math.min(clipEnd, cueEnd + pauseAfterMs / 1000)),
          reason: `Director pauseAfterMs (${Math.round(pauseAfterMs)}ms) after ${cue.speakerName}'s line`,
          source: "director_cue_pause",
          clipOrder: clip.clipOrder,
        });
      }
    }

    const combinedText = `${clip.sceneTitle ?? ""} ${clip.promptVisual ?? ""}`;
    if (INTENTIONAL_BEAT_HINT_REGEX.test(combinedText) && clipEnd - lastCueAbsEnd >= 0.4) {
      windows.push({
        startSec: round3(lastCueAbsEnd),
        endSec: clipEnd,
        reason: `Explicit dramatic/reaction beat noted in Clip #${clip.clipOrder} direction`,
        source: "explicit_beat",
        clipOrder: clip.clipOrder,
      });
    }
  }

  return windows;
}

/**
 * Parses `ffmpeg -af silencedetect=... -f null -` stderr output into clean silence intervals,
 * properly closing trailing EOF silences that emit `silence_start` without `silence_end`.
 */
export function parseFfmpegSilencedetectStderr(
  stderr: string,
  totalDurationSec: number
): DetectedSilenceInterval[] {
  const safeTotal = Math.max(0, Number.isFinite(totalDurationSec) ? totalDurationSec : 0);
  const intervals: DetectedSilenceInterval[] = [];
  let openStart: number | null = null;

  for (const rawLine of String(stderr ?? "").split(/\r?\n/)) {
    const startMatch = rawLine.match(/silence_start:\s*([-+]?\d+(?:\.\d+)?)/i);
    if (startMatch?.[1]) {
      const parsed = Number.parseFloat(startMatch[1]);
      if (Number.isFinite(parsed)) {
        openStart = Math.max(0, parsed);
      }
      continue;
    }

    const endMatch = rawLine.match(
      /silence_end:\s*([-+]?\d+(?:\.\d+)?)(?:\s*\|\s*silence_duration:\s*([-+]?\d+(?:\.\d+)?))?/i
    );
    if (endMatch?.[1]) {
      const endSec = Math.max(0, Number.parseFloat(endMatch[1]));
      const parsedDur = endMatch[2] ? Number.parseFloat(endMatch[2]) : Number.NaN;
      const startSec =
        openStart !== null
          ? openStart
          : Number.isFinite(parsedDur)
            ? Math.max(0, endSec - parsedDur)
            : endSec;
      const durationSec = Number.isFinite(parsedDur)
        ? Math.max(0, parsedDur)
        : Math.max(0, endSec - startSec);
      const reachesEof = safeTotal > 0 && endSec >= safeTotal - 0.15;
      if (durationSec > 0.01) {
        intervals.push({
          startSec: round3(startSec),
          endSec: round3(endSec),
          durationSec: round3(durationSec),
          reachesEof,
        });
      }
      openStart = null;
    }
  }

  if (openStart !== null && safeTotal > openStart + 0.05) {
    intervals.push({
      startSec: round3(openStart),
      endSec: round3(safeTotal),
      durationSec: round3(safeTotal - openStart),
      reachesEof: true,
    });
  }

  return intervals;
}

/**
 * Classifies detected audio silences into 3 distinct categories:
 *   1. `intentional_dramatic_pause` -> PRESERVED (never trimmed)
 *   2. `technical_audio_gap`        -> EOF trailing silence trimmed safely (preserving 0.35s pad) or flagged
 *   3. `unintentional_silence`      -> Mid-video dead air flagged with exact timestamps
 */
export function classifyAudioSilenceGaps(params: {
  silenceEvents: ReadonlyArray<DetectedSilenceInterval>;
  totalDurationSec: number;
  intentionalPauseWindows?: ReadonlyArray<IntentionalPauseWindow>;
  minTrailingTrimThresholdSec?: number;
  trailingReleasePadSec?: number;
  minUnintentionalSilenceSec?: number;
}): SilenceGapAnalysisReport {
  const totalDurationSec = Math.max(
    0,
    Number.isFinite(params.totalDurationSec) ? params.totalDurationSec : 0
  );
  const pauseWindows = params.intentionalPauseWindows ?? [];
  const trailingTrimThreshold = Math.max(0.4, params.minTrailingTrimThresholdSec ?? 0.75);
  const releasePadSec = Math.max(0.15, Math.min(0.6, params.trailingReleasePadSec ?? 0.35));
  const minUnintentionalSec = Math.max(0.4, params.minUnintentionalSilenceSec ?? 0.85);

  const events: ClassifiedSilenceGap[] = [];
  let intentionalPauseCount = 0;
  let unintentionalSilenceCount = 0;
  let technicalAudioGapCount = 0;
  let leadingSilenceSec = 0;
  let trailingSilenceSec = 0;
  let totalUnintentionalSilenceSec = 0;
  let recommendedSafeTrimDurationSec: number | null = null;
  let trailingSilencePreservedAsIntentional = false;
  const warnings: string[] = [];

  for (const raw of params.silenceEvents) {
    const startSec = round3(Math.max(0, raw.startSec));
    const endSec = round3(Math.max(startSec, raw.endSec));
    const durationSec = round3(
      Number.isFinite(raw.durationSec) && raw.durationSec > 0
        ? raw.durationSec
        : Math.max(0, endSec - startSec)
    );
    if (durationSec < 0.25) continue;

    const reachesEof = Boolean(
      raw.reachesEof || (totalDurationSec > 0 && endSec >= totalDurationSec - 0.15)
    );
    const startsAtBeginning = startSec <= 0.12;

    // Check overlap with AI Director intentional pause windows (with +/-0.25s boundary tolerance)
    let matchedPause: IntentionalPauseWindow | null = null;
    for (const win of pauseWindows) {
      const overlapStart = Math.max(startSec, win.startSec - 0.25);
      const overlapEnd = Math.min(endSec, win.endSec + 0.25);
      const overlap = Math.max(0, overlapEnd - overlapStart);
      if (overlap >= 0.2 && overlap / Math.max(0.01, durationSec) >= 0.4) {
        matchedPause = win;
        break;
      }
    }

    if (matchedPause) {
      intentionalPauseCount += 1;
      if (reachesEof) {
        trailingSilenceSec = Math.max(trailingSilenceSec, durationSec);
        trailingSilencePreservedAsIntentional = true;
      }
      events.push({
        startSec,
        endSec,
        durationSec,
        reachesEof,
        category: "intentional_dramatic_pause",
        preserve: true,
        recommendedAction: "preserve",
        reason: `Intentional dramatic/narrative pause preserved (${durationSec.toFixed(2)}s).`,
        matchedPauseReason: matchedPause.reason,
      });
      continue;
    }

    if (reachesEof && durationSec >= 0.5) {
      trailingSilenceSec = Math.max(trailingSilenceSec, durationSec);
      technicalAudioGapCount += 1;
      // Only auto-trim trailing silence when real audible content preceded it (`startSec >= 1.0`),
      // never blindly truncating a completely silent stream or below the 4.0s clip minimum.
      const shouldTrim =
        startSec >= 1.0 &&
        durationSec >= trailingTrimThreshold &&
        totalDurationSec > 4.2;
      if (shouldTrim) {
        const candidateEnd = round3(Math.max(4, Math.min(totalDurationSec, startSec + releasePadSec)));
        if (candidateEnd < totalDurationSec - 0.25) {
          recommendedSafeTrimDurationSec = candidateEnd;
        }
      }
      warnings.push(
        `Technical trailing silence at end of video (${startSec.toFixed(2)}s–${endSec.toFixed(2)}s, ${durationSec.toFixed(2)}s) without an intentional dramatic pause.`
      );
      events.push({
        startSec,
        endSec,
        durationSec,
        reachesEof: true,
        category: "technical_audio_gap",
        preserve: false,
        recommendedAction: shouldTrim ? "trim_tail_safely" : "flag_for_review",
        reason: shouldTrim
          ? `Technical trailing silence (${durationSec.toFixed(2)}s) safely trimmable to ${recommendedSafeTrimDurationSec?.toFixed(2)}s (preserving ${releasePadSec.toFixed(2)}s release pad).`
          : `Short trailing audio tail (${durationSec.toFixed(2)}s).`,
        matchedPauseReason: null,
      });
      continue;
    }

    if (startsAtBeginning && durationSec >= 0.65) {
      leadingSilenceSec = Math.max(leadingSilenceSec, durationSec);
      technicalAudioGapCount += 1;
      warnings.push(
        `Leading technical silence (${startSec.toFixed(2)}s–${endSec.toFixed(2)}s, ${durationSec.toFixed(2)}s) before first audible sound.`
      );
      events.push({
        startSec,
        endSec,
        durationSec,
        reachesEof: false,
        category: "technical_audio_gap",
        preserve: false,
        recommendedAction: "flag_for_review",
        reason: `Leading technical dead air (${durationSec.toFixed(2)}s) at start of video.`,
        matchedPauseReason: null,
      });
      continue;
    }

    if (durationSec >= 3.0) {
      technicalAudioGapCount += 1;
      totalUnintentionalSilenceSec = round3(totalUnintentionalSilenceSec + durationSec);
      warnings.push(
        `Extended technical audio dropout (${startSec.toFixed(2)}s–${endSec.toFixed(2)}s, ${durationSec.toFixed(2)}s) with no intentional silent scene marked.`
      );
      events.push({
        startSec,
        endSec,
        durationSec,
        reachesEof: false,
        category: "technical_audio_gap",
        preserve: false,
        recommendedAction: "flag_for_review",
        reason: `Possible missing voice/audio dropout (${durationSec.toFixed(2)}s) inside active timeline.`,
        matchedPauseReason: null,
      });
      continue;
    }

    if (durationSec >= minUnintentionalSec) {
      unintentionalSilenceCount += 1;
      totalUnintentionalSilenceSec = round3(totalUnintentionalSilenceSec + durationSec);
      warnings.push(
        `Unintentional mid-video silence (${startSec.toFixed(2)}s–${endSec.toFixed(2)}s, ${durationSec.toFixed(2)}s).`
      );
      events.push({
        startSec,
        endSec,
        durationSec,
        reachesEof: false,
        category: "unintentional_silence",
        preserve: false,
        recommendedAction: "flag_for_review",
        reason: `Unintentional dead air (${durationSec.toFixed(2)}s) not tied to an intentional dramatic pause.`,
        matchedPauseReason: null,
      });
    }
  }

  const hasBlockingAudioGaps =
    technicalAudioGapCount > 0 &&
    (trailingSilenceSec >= 2.0 ||
      events.some((e) => e.category === "technical_audio_gap" && e.durationSec >= 3.0));

  const summary =
    events.length === 0
      ? "Audio timeline clean: zero unintentional silence or technical audio gaps detected."
      : `Detected ${events.length} silence interval(s): ${intentionalPauseCount} intentional dramatic pause(s) preserved, ${unintentionalSilenceCount} unintentional silence(s), ${technicalAudioGapCount} technical audio gap(s).`;

  return {
    totalDurationSec,
    events,
    intentionalPauseCount,
    unintentionalSilenceCount,
    technicalAudioGapCount,
    leadingSilenceSec,
    trailingSilenceSec,
    totalUnintentionalSilenceSec,
    recommendedSafeTrimDurationSec,
    trailingSilencePreservedAsIntentional,
    hasBlockingAudioGaps,
    warnings,
    summary,
  };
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

  const intentionalPauseWindows = extractIntentionalPauseWindowsFromClips(params.clips);

  // Detect dialogue cues that spill beyond their assigned clip duration OR leave long unmarked dead tails
  for (const clip of params.clips) {
    let lastCueEnd = 0;
    let hasEndingPauseMarker = false;
    for (const cue of clip.dialogueCues) {
      if (cue.endSec > clip.durationSeconds + 0.05) {
        issues.push({
          severity: "warning",
          code: "DIALOGUE_EXCEEDS_CLIP",
          clipOrder: clip.clipOrder,
          message: `Dialogue cue '${cue.id}' (${cue.speakerName}) ends at ${cue.endSec.toFixed(2)}s, exceeding Clip #${clip.clipOrder} duration (${clip.durationSeconds}s).`,
        });
      }
      const effectiveEnd =
        typeof cue.actualAudioDurationSec === "number" && cue.actualAudioDurationSec > 0
          ? cue.startSec + cue.actualAudioDurationSec
          : cue.endSec;
      if (effectiveEnd > lastCueEnd) {
        lastCueEnd = effectiveEnd;
        hasEndingPauseMarker = (cue.pauseAfterMs ?? 0) >= 400;
      }
    }
    if (
      clip.dialogueCues.length > 0 &&
      !hasEndingPauseMarker &&
      clip.durationSeconds - lastCueEnd >= 1.6
    ) {
      issues.push({
        severity: "warning",
        code: "UNINTENTIONAL_CLIP_TAIL_SILENCE",
        clipOrder: clip.clipOrder,
        message: `Clip #${clip.clipOrder} leaves ${(clip.durationSeconds - lastCueEnd).toFixed(2)}s of unmarked silence after final dialogue (${lastCueEnd.toFixed(2)}s / ${clip.durationSeconds}s); tighten clip pacing or mark pauseAfterMs >= 400ms if dramatic pause is intended.`,
      });
    }
  }

  // Honest transparency notice when relying on MiniMax-H3 native audio across multiple clips
  let nativeVoiceConsistencyNote: string | null = null;
  if (params.audioMode === "minimax_h3_native" && params.clips.length > 1) {
    nativeVoiceConsistencyNote =
      "MiniMax-H3 generates audio independently per clip; subtle vocal timbre drift or unintended language hallucination can occur across clip cuts. Recommended mode for strictly uniform Neoz/Vara/Yuji voices: Voice Bible Grok TTS (`voice_bible_tts_mix` via Kiosapi.id `xai/grok-tts`).";
    issues.push({
      severity: "info",
      code: "NATIVE_VOICE_CONSISTENCY_NOTICE",
      message: nativeVoiceConsistencyNote,
    });
  }

  // Honest lip-sync status: NEVER fabricate phoneme-level lip-sync claims when provider lacks audio-driven lip-sync
  const lipSyncStatus: "data_unavailable" | "timing_aligned" = anyVisemeData
    ? "timing_aligned"
    : "data_unavailable";
  const lipSyncCapabilityMode:
    | "prompt_guided_non_phoneme"
    | "native_model_audio_unverified"
    | "viseme_aligned" = anyVisemeData
    ? "viseme_aligned"
    : params.audioMode === "voice_bible_tts_mix"
      ? "prompt_guided_non_phoneme"
      : "native_model_audio_unverified";
  const lipSyncNote = anyVisemeData
    ? "Provider-supplied viseme/phoneme timestamps detected for lip-sync timing alignment."
    : params.audioMode === "voice_bible_tts_mix"
      ? "Prompt-guided mouth acting with external Grok TTS dubbing: MiniMax-H3 does not accept external MP3 audio for frame-exact phoneme lip-sync; macro cue timing is aligned in FFmpeg and visual mouth sync requires owner review (no fabricated lip-sync score)."
      : "Lip-sync phoneme/viseme telemetry is unavailable from MiniMax-H3 native audio; only macro cue start/end timing is verified (no fabricated lip-sync score).";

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
    intentionalPauseWindows,
    alignedSegments,
    diagnostics: {
      healthy: errors.length === 0,
      missingAudioCount,
      durationMismatchCount,
      lipSyncStatus,
      lipSyncCapabilityMode,
      lipSyncNote,
      nativeVoiceConsistencyNote,
      issues,
      warnings,
      errors,
    },
    ffmpegFilterPreview,
  };
}
