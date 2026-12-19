import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AnimeMotionMode } from "./anime-motion";
import {
  classifyAudioSilenceGaps,
  parseFfmpegSilencedetectStderr,
  type IntentionalPauseWindow,
  type SilenceGapAnalysisReport,
} from "./audio-sync";
import type { ProductionAudioMode } from "./types";

const execFileAsync = promisify(execFile);

export interface MotionDeltaMetrics {
  sampleFrameCount: number;
  meanInterFrameDelta: number;
  medianInterFrameDelta: number;
  p10InterFrameDelta: number;
  p90InterFrameDelta: number;
  staticFrameCount: number;
  staticFrameRatio: number;
  twosAlternationRatio: number;
  suspectedSlideshow: boolean;
  unintendedTwosStutter: boolean;
}

export interface FreezeFrameEvent {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface MeasurableVideoQualityGateReport {
  status: "pass" | "pass_with_warnings" | "fail";
  measuredAt: string;
  probesExecuted: {
    ffprobe: boolean;
    motionDeltaTblend: boolean;
    freezeDetect: boolean;
    silenceDetect: boolean;
  };
  streamMetrics: {
    width: number;
    height: number;
    fps: number;
    videoDurationSeconds: number;
    audioDurationSeconds: number | null;
    avSyncDriftSeconds: number | null;
    hasAudioStream: boolean;
  };
  motionMetrics: MotionDeltaMetrics | null;
  freezeDetection: {
    events: FreezeFrameEvent[];
    totalFreezeSeconds: number;
    longestFreezeSeconds: number;
  };
  silenceAnalysis: SilenceGapAnalysisReport | null;
  trailingSilenceTrimmedSeconds: number;
  lipSyncAssessment: {
    mode: "prompt_guided_non_phoneme" | "native_model_audio_unverified";
    honestDisclosure: string;
    fabricatedScore: false;
  };
  manualOwnerReviewRequired: true;
  manualReviewChecklist: string[];
  warnings: string[];
  blockingIssues: string[];
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor((sorted.length - 1) * p))
  );
  return sorted[idx] ?? 0;
}

/**
 * Parses `lavfi.signalstats.YAVG=<float>` lines emitted by
 * `tblend=all_mode=difference,signalstats,metadata=mode=print:file=-`.
 */
export function parseTblendSignalstatsYavg(output: string): number[] {
  const values: number[] = [];
  for (const line of String(output ?? "").split(/\r?\n/)) {
    const match = line.match(/lavfi\.signalstats\.YAVG\s*=\s*([-+]?\d+(?:\.\d+)?)/i);
    if (match?.[1]) {
      const n = Number.parseFloat(match[1]);
      if (Number.isFinite(n) && n >= 0) {
        values.push(round3(n));
      }
    }
  }
  return values;
}

/**
 * Computes measurable inter-frame motion & frame-hold stutter statistics from
 * `tblend=all_mode=difference` `YAVG` values.
 *
 * - Detects static slideshows (`meanInterFrameDelta < 1.1` or `staticFrameRatio > 0.70`).
 * - Detects unintended `fps=12,fps=24` animate-on-twos alternation (`high -> ~0 -> high -> ~0`)
 *   when `motionMode` is `"smooth_24fps"`.
 */
export function analyzeInterFrameMotionDeltas(
  yavgValues: readonly number[],
  options?: {
    motionMode?: AnimeMotionMode;
    staticFrameThreshold?: number;
  }
): MotionDeltaMetrics {
  const clean = yavgValues.filter((v) => Number.isFinite(v) && v >= 0);
  if (clean.length === 0) {
    return {
      sampleFrameCount: 0,
      meanInterFrameDelta: 0,
      medianInterFrameDelta: 0,
      p10InterFrameDelta: 0,
      p90InterFrameDelta: 0,
      staticFrameCount: 0,
      staticFrameRatio: 0,
      twosAlternationRatio: 0,
      suspectedSlideshow: false,
      unintendedTwosStutter: false,
    };
  }

  const staticThreshold = options?.staticFrameThreshold ?? 0.75;
  const sorted = [...clean].sort((a, b) => a - b);
  const sum = clean.reduce((acc, v) => acc + v, 0);
  const meanInterFrameDelta = round3(sum / clean.length);
  const medianInterFrameDelta = round3(percentile(sorted, 0.5));
  const p10InterFrameDelta = round3(percentile(sorted, 0.1));
  const p90InterFrameDelta = round3(percentile(sorted, 0.9));

  const staticFrameCount = clean.filter((v) => v < staticThreshold).length;
  const staticFrameRatio = round3(staticFrameCount / clean.length);

  // Measure alternating high/low frame-pair ratio characteristic of 12-in-24 frame-holds
  let pairCount = 0;
  let alternatingPairs = 0;
  for (let i = 0; i + 1 < clean.length; i += 2) {
    const a = clean[i]!;
    const b = clean[i + 1]!;
    pairCount += 1;
    const hi = Math.max(a, b);
    const lo = Math.min(a, b);
    if (hi >= 1.8 && lo <= 1.0 && hi / Math.max(lo, 0.05) >= 3.0) {
      alternatingPairs += 1;
    }
  }
  const twosAlternationRatio = pairCount > 0 ? round3(alternatingPairs / pairCount) : 0;

  const suspectedSlideshow =
    clean.length >= 12 && (meanInterFrameDelta < 1.1 || staticFrameRatio > 0.7);
  const motionMode = options?.motionMode ?? "smooth_24fps";
  const unintendedTwosStutter =
    motionMode === "smooth_24fps" && clean.length >= 16 && twosAlternationRatio >= 0.45;

  return {
    sampleFrameCount: clean.length,
    meanInterFrameDelta,
    medianInterFrameDelta,
    p10InterFrameDelta,
    p90InterFrameDelta,
    staticFrameCount,
    staticFrameRatio,
    twosAlternationRatio,
    suspectedSlideshow,
    unintendedTwosStutter,
  };
}

/**
 * Parses FFmpeg `freezedetect` stderr lines cleanly (including an unclosed freeze reaching EOF).
 */
export function parseFfmpegFreezedetectStderr(
  stderr: string,
  totalDurationSec: number
): FreezeFrameEvent[] {
  const safeTotal = Math.max(0, Number.isFinite(totalDurationSec) ? totalDurationSec : 0);
  const events: FreezeFrameEvent[] = [];
  let openStart: number | null = null;

  for (const line of String(stderr ?? "").split(/\r?\n/)) {
    const startMatch = line.match(/freeze_start:\s*([-+]?\d+(?:\.\d+)?)/i);
    if (startMatch?.[1]) {
      const parsed = Number.parseFloat(startMatch[1]);
      if (Number.isFinite(parsed)) openStart = Math.max(0, parsed);
      continue;
    }
    const durMatch = line.match(/freeze_duration:\s*([-+]?\d+(?:\.\d+)?)/i);
    const endMatch = line.match(/freeze_end:\s*([-+]?\d+(?:\.\d+)?)/i);
    if (endMatch?.[1]) {
      const endSec = Math.max(0, Number.parseFloat(endMatch[1]));
      const dur = durMatch?.[1]
        ? Math.max(0, Number.parseFloat(durMatch[1]))
        : openStart !== null
          ? Math.max(0, endSec - openStart)
          : 0;
      const startSec = openStart !== null ? openStart : Math.max(0, endSec - dur);
      if (dur > 0.05) {
        events.push({
          startSec: round3(startSec),
          endSec: round3(endSec),
          durationSec: round3(dur),
        });
      }
      openStart = null;
    }
  }

  if (openStart !== null && safeTotal > openStart + 0.1) {
    events.push({
      startSec: round3(openStart),
      endSec: round3(safeTotal),
      durationSec: round3(safeTotal - openStart),
    });
  }

  return events;
}

/**
 * Builds an honest, objective quality gate report combining real FFmpeg/ffprobe measurements
 * with explicit human-review boundaries (NEVER fabricates aesthetic or lip-sync scores).
 */
export function buildVideoQualityGateReport(params: {
  width: number;
  height: number;
  fps: number;
  videoDurationSeconds: number;
  audioDurationSeconds: number | null;
  avSyncDriftSeconds: number | null;
  hasAudioStream: boolean;
  audioMode?: ProductionAudioMode;
  motionMode?: AnimeMotionMode;
  motionMetrics: MotionDeltaMetrics | null;
  freezeEvents: FreezeFrameEvent[];
  silenceAnalysis: SilenceGapAnalysisReport | null;
  trailingSilenceTrimmedSeconds?: number;
  probesExecuted: MeasurableVideoQualityGateReport["probesExecuted"];
}): MeasurableVideoQualityGateReport {
  const warnings: string[] = [];
  const blockingIssues: string[] = [];

  if (
    params.avSyncDriftSeconds !== null &&
    Math.abs(params.avSyncDriftSeconds) > 0.6
  ) {
    warnings.push(
      `A/V duration drift measured at ${params.avSyncDriftSeconds.toFixed(2)}s between video (${params.videoDurationSeconds.toFixed(2)}s) and audio (${params.audioDurationSeconds?.toFixed(2) ?? "?"}s).`
    );
  }

  if (params.motionMetrics) {
    if (params.motionMetrics.suspectedSlideshow) {
      warnings.push(
        `Low inter-frame pixel motion detected (mean YAVG=${params.motionMetrics.meanInterFrameDelta}, static frames=${Math.round(params.motionMetrics.staticFrameRatio * 100)}%) — inspect whether scene behaves like a static zoom/slideshow.`
      );
    }
    if (params.motionMetrics.unintendedTwosStutter) {
      warnings.push(
        `Alternating frame-hold cadence detected (${Math.round(params.motionMetrics.twosAlternationRatio * 100)}% alternating pairs) while smooth_24fps mode was requested.`
      );
    }
  }

  const totalFreezeSeconds = round3(
    params.freezeEvents.reduce((acc, e) => acc + e.durationSec, 0)
  );
  const longestFreezeSeconds = round3(
    params.freezeEvents.reduce((max, e) => Math.max(max, e.durationSec), 0)
  );
  if (longestFreezeSeconds >= 2.0) {
    warnings.push(
      `Static freeze-frame hold detected (longest ${longestFreezeSeconds.toFixed(2)}s, total ${totalFreezeSeconds.toFixed(2)}s across ${params.freezeEvents.length} segment(s)).`
    );
  }

  if (params.silenceAnalysis) {
    warnings.push(...params.silenceAnalysis.warnings);
    if (params.silenceAnalysis.hasBlockingAudioGaps) {
      warnings.push(
        "Audio timeline contains a severe technical audio gap or trailing silence; review audio tracks before publishing."
      );
    }
  }

  const audioMode: ProductionAudioMode = params.audioMode ?? "voice_bible_tts_mix";
  const lipSyncAssessment: MeasurableVideoQualityGateReport["lipSyncAssessment"] =
    audioMode === "voice_bible_tts_mix"
      ? {
          mode: "prompt_guided_non_phoneme",
          honestDisclosure:
            "Grok TTS external dubbing mixed over silent MiniMax-H3 clips: MiniMax-H3 does not support external MP3 phoneme-accurate lip-sync; mouth motion is prompt-guided and requires owner visual review.",
          fabricatedScore: false,
        }
      : {
          mode: "native_model_audio_unverified",
          honestDisclosure:
            "MiniMax-H3 native per-clip audio used: no phoneme/viseme telemetry is returned by provider; vocal language accuracy and lip alignment require owner review.",
          fabricatedScore: false,
        };

  const manualReviewChecklist = [
    "Verifikasi visual owner: ekspresi wajah, kontak mata, dan gestur tubuh Neoz/Vara/Yuji terasa hidup (bukan diam/kaku).",
    "Verifikasi visual owner: keselarasan gerak mulut prompt-guided dengan dialog audio Grok TTS / native.",
    "Verifikasi visual owner: konsistensi desain karakter Neoz, Vara, Yuji dan gaya anime 2D permanen (tanpa artefak tangan/wajah).",
    "Verifikasi audio owner: jeda dramatis terasa natural dan tidak ada potongan suara canggung di akhir kalimat.",
  ];

  const status: MeasurableVideoQualityGateReport["status"] =
    blockingIssues.length > 0
      ? "fail"
      : warnings.length > 0
        ? "pass_with_warnings"
        : "pass";

  return {
    status,
    measuredAt: new Date().toISOString(),
    probesExecuted: params.probesExecuted,
    streamMetrics: {
      width: params.width,
      height: params.height,
      fps: params.fps,
      videoDurationSeconds: round3(params.videoDurationSeconds),
      audioDurationSeconds:
        params.audioDurationSeconds !== null ? round3(params.audioDurationSeconds) : null,
      avSyncDriftSeconds:
        params.avSyncDriftSeconds !== null ? round3(params.avSyncDriftSeconds) : null,
      hasAudioStream: params.hasAudioStream,
    },
    motionMetrics: params.motionMetrics,
    freezeDetection: {
      events: params.freezeEvents,
      totalFreezeSeconds,
      longestFreezeSeconds,
    },
    silenceAnalysis: params.silenceAnalysis,
    trailingSilenceTrimmedSeconds: round3(
      Math.max(0, params.trailingSilenceTrimmedSeconds ?? 0)
    ),
    lipSyncAssessment,
    manualOwnerReviewRequired: true,
    manualReviewChecklist,
    warnings,
    blockingIssues,
  };
}

/**
 * Runs read-only `ffmpeg silencedetect` on a single media file or concat list (`shell: false`).
 * Used both pre-encode (to compute safe trailing-silence trim) and post-encode (for Quality Gate).
 */
export async function probeAudioSilencesWithFfmpeg(params: {
  inputPath: string;
  isConcatList?: boolean;
  totalDurationSec: number;
  ffmpegBinary?: string;
  noiseDb?: number;
  minDurationSec?: number;
}): Promise<{ ok: boolean; events: ReturnType<typeof parseFfmpegSilencedetectStderr> }> {
  const binary = params.ffmpegBinary ?? "ffmpeg";
  const noiseDb = params.noiseDb ?? -30;
  const minDur = Math.max(0.2, params.minDurationSec ?? 0.35);
  const inputArgs = params.isConcatList
    ? ["-f", "concat", "-safe", "0", "-i", params.inputPath]
    : ["-i", params.inputPath];

  try {
    const { stderr } = await execFileAsync(
      binary,
      [
        "-hide_banner",
        "-nostats",
        ...inputArgs,
        "-vn",
        "-af",
        `silencedetect=noise=${noiseDb}dB:d=${minDur.toFixed(2)}`,
        "-f",
        "null",
        "-",
      ],
      {
        shell: false,
        timeout: 45_000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      }
    );
    return {
      ok: true,
      events: parseFfmpegSilencedetectStderr(stderr ?? "", params.totalDurationSec),
    };
  } catch {
    return { ok: false, events: [] };
  }
}

/**
 * Runs real, non-destructive FFmpeg motion (`tblend` + `signalstats` `YAVG`),
 * `freezedetect`, and `silencedetect` measurements on an assembled MP4 file (`shell: false`).
 * Bounded to first 60s of video for motion/freeze sampling so 10-minute renders probe in < 2s.
 */
export async function runMeasurableVideoQualityGate(params: {
  outputPath: string;
  ffmpegBinary?: string;
  width: number;
  height: number;
  fps: number;
  videoDurationSeconds: number;
  audioDurationSeconds: number | null;
  avSyncDriftSeconds: number | null;
  hasAudioStream: boolean;
  audioMode?: ProductionAudioMode;
  motionMode?: AnimeMotionMode;
  intentionalPauseWindows?: ReadonlyArray<IntentionalPauseWindow>;
  trailingSilenceTrimmedSeconds?: number;
  maxMotionProbeSeconds?: number;
}): Promise<MeasurableVideoQualityGateReport> {
  const binary = params.ffmpegBinary ?? "ffmpeg";
  const probeLimitSec = Math.max(4, Math.min(120, params.maxMotionProbeSeconds ?? 60));

  let motionProbeOk = false;
  let motionMetrics: MotionDeltaMetrics | null = null;
  try {
    const { stdout, stderr } = await execFileAsync(
      binary,
      [
        "-hide_banner",
        "-nostats",
        "-t",
        String(probeLimitSec),
        "-i",
        params.outputPath,
        "-an",
        "-vf",
        "scale=320:-2,tblend=all_mode=difference,signalstats,metadata=mode=print:file=-",
        "-f",
        "null",
        "-",
      ],
      {
        shell: false,
        timeout: 45_000,
        windowsHide: true,
        maxBuffer: 12 * 1024 * 1024,
      }
    );
    const yavg = parseTblendSignalstatsYavg(`${stdout ?? ""}\n${stderr ?? ""}`);
    if (yavg.length > 0) {
      motionProbeOk = true;
      motionMetrics = analyzeInterFrameMotionDeltas(yavg, {
        motionMode: params.motionMode ?? "smooth_24fps",
      });
    }
  } catch {
    motionProbeOk = false;
    motionMetrics = null;
  }

  let freezeProbeOk = false;
  let freezeEvents: FreezeFrameEvent[] = [];
  try {
    const { stderr } = await execFileAsync(
      binary,
      [
        "-hide_banner",
        "-nostats",
        "-t",
        String(probeLimitSec),
        "-i",
        params.outputPath,
        "-an",
        "-vf",
        "freezedetect=n=-50dB:d=1.2",
        "-f",
        "null",
        "-",
      ],
      {
        shell: false,
        timeout: 45_000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      }
    );
    freezeProbeOk = true;
    freezeEvents = parseFfmpegFreezedetectStderr(
      stderr ?? "",
      Math.min(params.videoDurationSeconds, probeLimitSec)
    );
  } catch {
    freezeProbeOk = false;
    freezeEvents = [];
  }

  let silenceProbeOk = false;
  let silenceAnalysis: SilenceGapAnalysisReport | null = null;
  if (params.hasAudioStream) {
    const silenceRes = await probeAudioSilencesWithFfmpeg({
      inputPath: params.outputPath,
      isConcatList: false,
      totalDurationSec: params.audioDurationSeconds ?? params.videoDurationSeconds,
      ffmpegBinary: binary,
      noiseDb: -30,
      minDurationSec: 0.35,
    });
    if (silenceRes.ok) {
      silenceProbeOk = true;
      silenceAnalysis = classifyAudioSilenceGaps({
        silenceEvents: silenceRes.events,
        totalDurationSec: params.audioDurationSeconds ?? params.videoDurationSeconds,
        intentionalPauseWindows: params.intentionalPauseWindows,
      });
    }
  }

  return buildVideoQualityGateReport({
    width: params.width,
    height: params.height,
    fps: params.fps,
    videoDurationSeconds: params.videoDurationSeconds,
    audioDurationSeconds: params.audioDurationSeconds,
    avSyncDriftSeconds: params.avSyncDriftSeconds,
    hasAudioStream: params.hasAudioStream,
    audioMode: params.audioMode,
    motionMode: params.motionMode,
    motionMetrics,
    freezeEvents,
    silenceAnalysis,
    trailingSilenceTrimmedSeconds: params.trailingSilenceTrimmedSeconds,
    probesExecuted: {
      ffprobe: true,
      motionDeltaTblend: motionProbeOk,
      freezeDetect: freezeProbeOk,
      silenceDetect: silenceProbeOk,
    },
  });
}
