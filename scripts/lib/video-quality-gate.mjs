/**
 * SHAA Productions — Standalone ESM Measurable Motion & Audio Quality Gate + 3-Category Silence Analyzer.
 *
 * Zero external dependencies (Node built-ins only). 1:1 parity mirror of
 * `src/lib/production/audio-sync.ts` (silence classifier) and
 * `src/lib/production/video-quality-gate.ts` (tblend YAVG motion + freezedetect + quality gate)
 * for `scripts/ffmpeg-worker.mjs`.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx] ?? 0;
}

export function parseFfmpegSilencedetectStderr(stderr, totalDurationSec) {
  const safeTotal = Math.max(0, Number.isFinite(Number(totalDurationSec)) ? Number(totalDurationSec) : 0);
  const intervals = [];
  let openStart = null;

  for (const rawLine of String(stderr ?? "").split(/\r?\n/)) {
    const startMatch = rawLine.match(/silence_start:\s*([-+]?\d+(?:\.\d+)?)/i);
    if (startMatch?.[1]) {
      const parsed = Number.parseFloat(startMatch[1]);
      if (Number.isFinite(parsed)) openStart = Math.max(0, parsed);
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

export function classifyAudioSilenceGaps({
  silenceEvents = [],
  totalDurationSec = 0,
  intentionalPauseWindows = [],
  minTrailingTrimThresholdSec = 0.75,
  trailingReleasePadSec = 0.35,
  minUnintentionalSilenceSec = 0.85,
} = {}) {
  const safeTotal = Math.max(0, Number.isFinite(Number(totalDurationSec)) ? Number(totalDurationSec) : 0);
  const pauseWindows = Array.isArray(intentionalPauseWindows) ? intentionalPauseWindows : [];
  const trailingTrimThreshold = Math.max(0.4, Number(minTrailingTrimThresholdSec) || 0.75);
  const releasePadSec = Math.max(0.15, Math.min(0.6, Number(trailingReleasePadSec) || 0.35));
  const minUnintentionalSec = Math.max(0.4, Number(minUnintentionalSilenceSec) || 0.85);

  const events = [];
  let intentionalPauseCount = 0;
  let unintentionalSilenceCount = 0;
  let technicalAudioGapCount = 0;
  let leadingSilenceSec = 0;
  let trailingSilenceSec = 0;
  let totalUnintentionalSilenceSec = 0;
  let recommendedSafeTrimDurationSec = null;
  let trailingSilencePreservedAsIntentional = false;
  const warnings = [];

  for (const raw of silenceEvents) {
    const startSec = round3(Math.max(0, Number(raw.startSec) || 0));
    const endSec = round3(Math.max(startSec, Number(raw.endSec) || 0));
    const durationSec = round3(
      Number.isFinite(Number(raw.durationSec)) && Number(raw.durationSec) > 0
        ? Number(raw.durationSec)
        : Math.max(0, endSec - startSec)
    );
    if (durationSec < 0.25) continue;

    const reachesEof = Boolean(raw.reachesEof || (safeTotal > 0 && endSec >= safeTotal - 0.15));
    const startsAtBeginning = startSec <= 0.12;

    let matchedPause = null;
    for (const win of pauseWindows) {
      const wStart = Number(win?.startSec ?? 0);
      const wEnd = Number(win?.endSec ?? 0);
      const overlapStart = Math.max(startSec, wStart - 0.25);
      const overlapEnd = Math.min(endSec, wEnd + 0.25);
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
        matchedPauseReason: matchedPause.reason ?? null,
      });
      continue;
    }

    if (reachesEof && durationSec >= 0.5) {
      trailingSilenceSec = Math.max(trailingSilenceSec, durationSec);
      technicalAudioGapCount += 1;
      const shouldTrim =
        startSec >= 1.0 &&
        durationSec >= trailingTrimThreshold &&
        safeTotal > 4.2;
      if (shouldTrim) {
        const candidateEnd = round3(Math.max(4, Math.min(safeTotal, startSec + releasePadSec)));
        if (candidateEnd < safeTotal - 0.25) {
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
    totalDurationSec: safeTotal,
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

export function parseTblendSignalstatsYavg(output) {
  const values = [];
  for (const line of String(output ?? "").split(/\r?\n/)) {
    const match = line.match(/lavfi\.signalstats\.YAVG\s*=\s*([-+]?\d+(?:\.\d+)?)/i);
    if (match?.[1]) {
      const n = Number.parseFloat(match[1]);
      if (Number.isFinite(n) && n >= 0) values.push(round3(n));
    }
  }
  return values;
}

export function analyzeInterFrameMotionDeltas(
  yavgValues,
  { motionMode = "smooth_24fps", staticFrameThreshold = 0.75 } = {}
) {
  const clean = (Array.isArray(yavgValues) ? yavgValues : []).filter(
    (v) => Number.isFinite(v) && v >= 0
  );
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

  const sorted = [...clean].sort((a, b) => a - b);
  const sum = clean.reduce((acc, v) => acc + v, 0);
  const meanInterFrameDelta = round3(sum / clean.length);
  const medianInterFrameDelta = round3(percentile(sorted, 0.5));
  const p10InterFrameDelta = round3(percentile(sorted, 0.1));
  const p90InterFrameDelta = round3(percentile(sorted, 0.9));
  const staticFrameCount = clean.filter((v) => v < staticFrameThreshold).length;
  const staticFrameRatio = round3(staticFrameCount / clean.length);

  let pairCount = 0;
  let alternatingPairs = 0;
  for (let i = 0; i + 1 < clean.length; i += 2) {
    const a = clean[i];
    const b = clean[i + 1];
    pairCount += 1;
    const hi = Math.max(a, b);
    const lo = Math.min(a, b);
    if (hi >= 1.8 && lo <= 1.0 && hi / Math.max(lo, 0.05) >= 3.0) {
      alternatingPairs += 1;
    }
  }
  const twosAlternationRatio = pairCount > 0 ? round3(alternatingPairs / pairCount) : 0;

  return {
    sampleFrameCount: clean.length,
    meanInterFrameDelta,
    medianInterFrameDelta,
    p10InterFrameDelta,
    p90InterFrameDelta,
    staticFrameCount,
    staticFrameRatio,
    twosAlternationRatio,
    suspectedSlideshow:
      clean.length >= 12 && (meanInterFrameDelta < 1.1 || staticFrameRatio > 0.7),
    unintendedTwosStutter:
      motionMode === "smooth_24fps" && clean.length >= 16 && twosAlternationRatio >= 0.45,
  };
}

export function parseFfmpegFreezedetectStderr(stderr, totalDurationSec) {
  const safeTotal = Math.max(0, Number.isFinite(Number(totalDurationSec)) ? Number(totalDurationSec) : 0);
  const events = [];
  let openStart = null;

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

export async function probeAudioSilencesWithFfmpeg({
  inputPath,
  isConcatList = false,
  totalDurationSec = 0,
  ffmpegBinary = "ffmpeg",
  noiseDb = -30,
  minDurationSec = 0.35,
}) {
  const minDur = Math.max(0.2, Number(minDurationSec) || 0.35);
  const inputArgs = isConcatList
    ? ["-f", "concat", "-safe", "0", "-i", inputPath]
    : ["-i", inputPath];
  try {
    const { stderr } = await execFileAsync(
      ffmpegBinary,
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
      { shell: false, timeout: 45_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
    );
    return {
      ok: true,
      events: parseFfmpegSilencedetectStderr(stderr ?? "", totalDurationSec),
    };
  } catch {
    return { ok: false, events: [] };
  }
}

export async function runMeasurableVideoQualityGate({
  outputPath,
  ffmpegBinary = "ffmpeg",
  width,
  height,
  fps,
  videoDurationSeconds,
  audioDurationSeconds = null,
  avSyncDriftSeconds = null,
  hasAudioStream = false,
  audioMode = "voice_bible_tts_mix",
  motionMode = "smooth_24fps",
  intentionalPauseWindows = [],
  trailingSilenceTrimmedSeconds = 0,
  maxMotionProbeSeconds = 60,
}) {
  const probeLimitSec = Math.max(4, Math.min(120, Number(maxMotionProbeSeconds) || 60));

  let motionProbeOk = false;
  let motionMetrics = null;
  try {
    const { stdout, stderr } = await execFileAsync(
      ffmpegBinary,
      [
        "-hide_banner",
        "-nostats",
        "-t",
        String(probeLimitSec),
        "-i",
        outputPath,
        "-an",
        "-vf",
        "scale=320:-2,tblend=all_mode=difference,signalstats,metadata=mode=print:file=-",
        "-f",
        "null",
        "-",
      ],
      { shell: false, timeout: 45_000, windowsHide: true, maxBuffer: 12 * 1024 * 1024 }
    );
    const yavg = parseTblendSignalstatsYavg(`${stdout ?? ""}\n${stderr ?? ""}`);
    if (yavg.length > 0) {
      motionProbeOk = true;
      motionMetrics = analyzeInterFrameMotionDeltas(yavg, { motionMode });
    }
  } catch {
    motionProbeOk = false;
    motionMetrics = null;
  }

  let freezeProbeOk = false;
  let freezeEvents = [];
  try {
    const { stderr } = await execFileAsync(
      ffmpegBinary,
      [
        "-hide_banner",
        "-nostats",
        "-t",
        String(probeLimitSec),
        "-i",
        outputPath,
        "-an",
        "-vf",
        "freezedetect=n=-50dB:d=1.2",
        "-f",
        "null",
        "-",
      ],
      { shell: false, timeout: 45_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
    );
    freezeProbeOk = true;
    freezeEvents = parseFfmpegFreezedetectStderr(
      stderr ?? "",
      Math.min(videoDurationSeconds, probeLimitSec)
    );
  } catch {
    freezeProbeOk = false;
    freezeEvents = [];
  }

  let silenceProbeOk = false;
  let silenceAnalysis = null;
  if (hasAudioStream) {
    const silenceRes = await probeAudioSilencesWithFfmpeg({
      inputPath: outputPath,
      isConcatList: false,
      totalDurationSec: audioDurationSeconds ?? videoDurationSeconds,
      ffmpegBinary,
      noiseDb: -30,
      minDurationSec: 0.35,
    });
    if (silenceRes.ok) {
      silenceProbeOk = true;
      silenceAnalysis = classifyAudioSilenceGaps({
        silenceEvents: silenceRes.events,
        totalDurationSec: audioDurationSeconds ?? videoDurationSeconds,
        intentionalPauseWindows,
      });
    }
  }

  const warnings = [];
  const blockingIssues = [];
  if (avSyncDriftSeconds !== null && Math.abs(avSyncDriftSeconds) > 0.6) {
    warnings.push(
      `A/V duration drift measured at ${Number(avSyncDriftSeconds).toFixed(2)}s between video and audio.`
    );
  }
  if (motionMetrics?.suspectedSlideshow) {
    warnings.push(
      `Low inter-frame pixel motion detected (mean YAVG=${motionMetrics.meanInterFrameDelta}, static frames=${Math.round(motionMetrics.staticFrameRatio * 100)}%).`
    );
  }
  if (motionMetrics?.unintendedTwosStutter) {
    warnings.push(
      `Alternating frame-hold cadence detected (${Math.round(motionMetrics.twosAlternationRatio * 100)}%) while smooth_24fps mode was requested.`
    );
  }
  const totalFreezeSeconds = round3(freezeEvents.reduce((acc, e) => acc + e.durationSec, 0));
  const longestFreezeSeconds = round3(
    freezeEvents.reduce((max, e) => Math.max(max, e.durationSec), 0)
  );
  if (longestFreezeSeconds >= 2.0) {
    warnings.push(
      `Static freeze-frame hold detected (longest ${longestFreezeSeconds.toFixed(2)}s, total ${totalFreezeSeconds.toFixed(2)}s).`
    );
  }
  if (silenceAnalysis) {
    warnings.push(...silenceAnalysis.warnings);
  }

  const lipSyncAssessment =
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

  return {
    status: blockingIssues.length > 0 ? "fail" : warnings.length > 0 ? "pass_with_warnings" : "pass",
    measuredAt: new Date().toISOString(),
    probesExecuted: {
      ffprobe: true,
      motionDeltaTblend: motionProbeOk,
      freezeDetect: freezeProbeOk,
      silenceDetect: silenceProbeOk,
    },
    streamMetrics: {
      width,
      height,
      fps,
      videoDurationSeconds: round3(videoDurationSeconds),
      audioDurationSeconds: audioDurationSeconds !== null ? round3(audioDurationSeconds) : null,
      avSyncDriftSeconds: avSyncDriftSeconds !== null ? round3(avSyncDriftSeconds) : null,
      hasAudioStream,
    },
    motionMetrics,
    freezeDetection: {
      events: freezeEvents,
      totalFreezeSeconds,
      longestFreezeSeconds,
    },
    silenceAnalysis,
    trailingSilenceTrimmedSeconds: round3(Math.max(0, Number(trailingSilenceTrimmedSeconds) || 0)),
    lipSyncAssessment,
    manualOwnerReviewRequired: true,
    manualReviewChecklist: [
      "Verifikasi visual owner: ekspresi wajah, kontak mata, dan gestur tubuh Neoz/Vara/Yuji terasa hidup (bukan diam/kaku).",
      "Verifikasi visual owner: keselarasan gerak mulut prompt-guided dengan dialog audio Grok TTS / native.",
      "Verifikasi visual owner: konsistensi desain karakter Neoz, Vara, Yuji dan gaya anime 2D permanen (tanpa artefak tangan/wajah).",
      "Verifikasi audio owner: jeda dramatis terasa natural dan tidak ada potongan suara canggung di akhir kalimat.",
    ],
    warnings,
    blockingIssues,
  };
}
