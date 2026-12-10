import type { SpokenLanguageCode } from "@/lib/mascots/character-identity-bible";
import type {
  AudioDerivedLipSyncStage,
  VisemeTimestamp,
} from "./localization";

export interface WavProbeResult {
  format: "wav";
  valid: boolean;
  sampleRateHz: number;
  channels: number;
  bitsPerSample: number;
  byteRate: number;
  dataBytes: number;
  durationMs: number;
  durationSeconds: number;
  /** Normalized mono PCM samples in [-1, 1] for deterministic acoustic analysis. */
  pcmSamples: Float32Array;
  error?: string;
}

export interface Mp3ProbeResult {
  format: "mp3";
  valid: boolean;
  sampleRateHz: number;
  bitrateKbps: number;
  frameCount: number;
  durationMs: number;
  durationSeconds: number;
  vbrMode?: "cbr_walk" | "xing" | "vbri";
  error?: string;
}

export interface AudioDurationProbeResult {
  probed: boolean;
  format: "wav" | "mp3" | "unknown";
  sampleRateHz: number | null;
  durationMs: number | null;
  durationSeconds: number | null;
  error?: string;
}

export interface ExtractedAudioVisemeResult extends AudioDerivedLipSyncStage {
  extractionMethod:
    | "pcm_acoustic_envelope_zcr"
    | "unavailable_compressed_format"
    | "unavailable_mock_preview"
    | "unavailable_invalid_source";
  measuredDurationMs: number | null;
  frameCount: number;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length && offset + i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[offset + i]!);
  }
  return out;
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

/**
 * Exact RIFF/WAVE binary parser scanning subchunks (`fmt `, `data`) without
 * assuming a hardcoded 44-byte header offset. Pure TypeScript, zero native deps.
 */
export function probeWavAudioBytes(bytes: Uint8Array): WavProbeResult {
  const empty: WavProbeResult = {
    format: "wav",
    valid: false,
    sampleRateHz: 0,
    channels: 0,
    bitsPerSample: 0,
    byteRate: 0,
    dataBytes: 0,
    durationMs: 0,
    durationSeconds: 0,
    pcmSamples: new Float32Array(0),
  };

  if (bytes.byteLength < 12) {
    return { ...empty, error: "WAV buffer too short." };
  }
  if (readAscii(bytes, 0, 4) !== "RIFF" || readAscii(bytes, 8, 4) !== "WAVE") {
    return { ...empty, error: "Missing RIFF/WAVE magic header." };
  }

  let audioFormat = 0;
  let channels = 0;
  let sampleRateHz = 0;
  let byteRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let cursor = 12;
  while (cursor + 8 <= bytes.byteLength) {
    const chunkId = readAscii(bytes, cursor, 4);
    const chunkSize = readUint32LE(bytes, cursor + 4);
    const payloadStart = cursor + 8;

    if (chunkId === "fmt " && payloadStart + 16 <= bytes.byteLength) {
      audioFormat = readUint16LE(bytes, payloadStart);
      channels = readUint16LE(bytes, payloadStart + 2);
      sampleRateHz = readUint32LE(bytes, payloadStart + 4);
      byteRate = readUint32LE(bytes, payloadStart + 8);
      bitsPerSample = readUint16LE(bytes, payloadStart + 14);
    } else if (chunkId === "data") {
      dataOffset = payloadStart;
      dataSize = Math.min(chunkSize, Math.max(0, bytes.byteLength - payloadStart));
      break;
    }

    // RIFF chunks are word-aligned (padded to even byte boundary)
    cursor = payloadStart + chunkSize + (chunkSize % 2);
  }

  if (
    dataOffset < 0 ||
    sampleRateHz <= 0 ||
    channels <= 0 ||
    bitsPerSample <= 0 ||
    byteRate <= 0
  ) {
    return { ...empty, error: "Incomplete WAV fmt/data chunks." };
  }

  const durationSeconds = Math.round((dataSize / byteRate) * 1000) / 1000;
  const durationMs = Math.round((dataSize / byteRate) * 1000);

  // Extract mono normalized PCM samples for 16-bit PCM (format 1) or 8-bit PCM
  let pcmSamples = new Float32Array(0);
  if (audioFormat === 1 && bitsPerSample === 16) {
    const bytesPerFrame = channels * 2;
    const totalFrames = Math.floor(dataSize / bytesPerFrame);
    pcmSamples = new Float32Array(totalFrames);
    const view = new DataView(bytes.buffer, bytes.byteOffset + dataOffset, dataSize);
    for (let f = 0; f < totalFrames; f += 1) {
      let sum = 0;
      for (let ch = 0; ch < channels; ch += 1) {
        sum += view.getInt16(f * bytesPerFrame + ch * 2, true) / 32768;
      }
      pcmSamples[f] = sum / channels;
    }
  } else if (audioFormat === 1 && bitsPerSample === 8) {
    const totalFrames = Math.floor(dataSize / channels);
    pcmSamples = new Float32Array(totalFrames);
    for (let f = 0; f < totalFrames; f += 1) {
      let sum = 0;
      for (let ch = 0; ch < channels; ch += 1) {
        sum += (bytes[dataOffset + f * channels + ch]! - 128) / 128;
      }
      pcmSamples[f] = sum / channels;
    }
  }

  return {
    format: "wav",
    valid: true,
    sampleRateHz,
    channels,
    bitsPerSample,
    byteRate,
    dataBytes: dataSize,
    durationMs,
    durationSeconds,
    pcmSamples,
  };
}

const MPEG1_L3_BITRATES = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
];
const MPEG2_L3_BITRATES = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
];
const MPEG_SAMPLE_RATES: Record<number, readonly [number, number, number]> = {
  3: [44100, 48000, 32000], // MPEG 1
  2: [22050, 24000, 16000], // MPEG 2
  0: [11025, 12000, 8000], // MPEG 2.5
};

/**
 * Pure TypeScript MPEG-1/2/2.5 Layer III duration parser (handles ID3v2 header,
 * Xing/Info VBR header, VBRI header, and full frame-by-frame walk for CBR/VBR MP3).
 */
export function probeMp3AudioBytes(bytes: Uint8Array): Mp3ProbeResult {
  const empty: Mp3ProbeResult = {
    format: "mp3",
    valid: false,
    sampleRateHz: 0,
    bitrateKbps: 0,
    frameCount: 0,
    durationMs: 0,
    durationSeconds: 0,
  };

  if (bytes.byteLength < 4) {
    return { ...empty, error: "MP3 buffer too short." };
  }

  // Reject obvious JSON/HTML/text upstream error bodies disguised as audio
  const firstNonSpace = (() => {
    for (let i = 0; i < Math.min(32, bytes.byteLength); i += 1) {
      const ch = bytes[i]!;
      if (ch !== 0x20 && ch !== 0x09 && ch !== 0x0a && ch !== 0x0d) return ch;
    }
    return -1;
  })();
  if (firstNonSpace === 0x7b || firstNonSpace === 0x5b || firstNonSpace === 0x3c) {
    return { ...empty, error: "Payload appears to be text/JSON/HTML rather than valid MP3 bytes." };
  }

  // Skip ID3v2 tag (plus optional 10-byte v2.4 footer) if present
  let offset = 0;
  if (readAscii(bytes, 0, 3) === "ID3" && bytes.byteLength >= 10) {
    const id3Flags = bytes[5]!;
    const hasFooter = (id3Flags & 0x10) !== 0;
    const syncSafeSize =
      ((bytes[6]! & 0x7f) << 21) |
      ((bytes[7]! & 0x7f) << 14) |
      ((bytes[8]! & 0x7f) << 7) |
      (bytes[9]! & 0x7f);
    offset = 10 + syncSafeSize + (hasFooter ? 10 : 0);
  }

  // Exclude trailing 128-byte ID3v1 "TAG" block if present
  let audioEnd = bytes.byteLength;
  if (audioEnd - offset >= 128 && readAscii(bytes, audioEnd - 128, 3) === "TAG") {
    audioEnd -= 128;
  }

  // Locate first valid MPEG Layer III frame sync within bounded prefix (max 4 KB after ID3v2)
  let firstFrameOffset = -1;
  const maxScanEnd = Math.min(audioEnd - 4, offset + 4096);
  for (let i = offset; i <= maxScanEnd; i += 1) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1]!;
    const b2 = bytes[i + 2]!;
    const versionBits = (b1 >> 3) & 0x03;
    const layerBits = (b1 >> 1) & 0x03;
    const bitrateIdx = (b2 >> 4) & 0x0f;
    const srIdx = (b2 >> 2) & 0x03;
    if (
      b0 === 0xff &&
      (b1 & 0xe0) === 0xe0 &&
      versionBits !== 1 &&
      layerBits === 1 &&
      bitrateIdx !== 0 &&
      bitrateIdx !== 15 &&
      srIdx !== 3
    ) {
      firstFrameOffset = i;
      break;
    }
  }

  if (firstFrameOffset < 0) {
    return { ...empty, error: "No valid MPEG Layer III sync frame found." };
  }

  let cursor = firstFrameOffset;
  let frameCount = 0;
  let totalDurationSec = 0;
  let primarySampleRate = 0;
  let primaryBitrate = 0;

  while (cursor + 4 <= audioEnd) {
    const b0 = bytes[cursor]!;
    const b1 = bytes[cursor + 1]!;
    const b2 = bytes[cursor + 2]!;
    const b3 = bytes[cursor + 3]!;
    if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) break;

    const versionBits = (b1 >> 3) & 0x03;
    const layerBits = (b1 >> 1) & 0x03;
    const hasCrc = (b1 & 0x01) === 0;
    const bitrateIdx = (b2 >> 4) & 0x0f;
    const srIdx = (b2 >> 2) & 0x03;
    const padding = (b2 >> 1) & 0x01;
    const channelMode = (b3 >> 6) & 0x03;

    if (versionBits === 1 || layerBits !== 1 || srIdx === 3) break;

    const srTable = MPEG_SAMPLE_RATES[versionBits];
    const sampleRate = srTable ? srTable[srIdx]! : 0;
    const bitrateKbps =
      versionBits === 3
        ? MPEG1_L3_BITRATES[bitrateIdx]!
        : MPEG2_L3_BITRATES[bitrateIdx]!;

    if (sampleRate <= 0 || bitrateKbps <= 0) break;

    const samplesPerFrame = versionBits === 3 ? 1152 : 576;
    const frameLength = Math.floor(
      ((samplesPerFrame / 8) * bitrateKbps * 1000) / sampleRate + padding
    );
    if (frameLength < 4 || cursor + frameLength > audioEnd) break;

    if (frameCount === 0) {
      primarySampleRate = sampleRate;
      primaryBitrate = bitrateKbps;

      // Check Xing / Info VBR header on first frame
      const crcLen = hasCrc ? 2 : 0;
      const sideInfoLen =
        versionBits === 3
          ? channelMode === 3
            ? 17
            : 32
          : channelMode === 3
            ? 9
            : 17;
      const xingOffset = cursor + 4 + crcLen + sideInfoLen;
      if (xingOffset + 12 <= cursor + frameLength) {
        const tag = readAscii(bytes, xingOffset, 4);
        if (tag === "Xing" || tag === "Info") {
          const flags = readUint32BE(bytes, xingOffset + 4);
          if ((flags & 0x01) !== 0) {
            const xingFrames = readUint32BE(bytes, xingOffset + 8);
            if (xingFrames > 0) {
              const sec = (xingFrames * samplesPerFrame) / sampleRate;
              return {
                format: "mp3",
                valid: true,
                sampleRateHz: sampleRate,
                bitrateKbps,
                frameCount: xingFrames,
                durationMs: Math.round(sec * 1000),
                durationSeconds: Math.round(sec * 1000) / 1000,
                vbrMode: "xing",
              };
            }
          }
        }
      }

      // Check Fraunhofer VBRI VBR header at fixed offset (header + 32 bytes)
      const vbriOffset = cursor + 4 + 32;
      if (vbriOffset + 18 <= cursor + frameLength && readAscii(bytes, vbriOffset, 4) === "VBRI") {
        const vbriFrames = readUint32BE(bytes, vbriOffset + 14);
        if (vbriFrames > 0) {
          const sec = (vbriFrames * samplesPerFrame) / sampleRate;
          return {
            format: "mp3",
            valid: true,
            sampleRateHz: sampleRate,
            bitrateKbps,
            frameCount: vbriFrames,
            durationMs: Math.round(sec * 1000),
            durationSeconds: Math.round(sec * 1000) / 1000,
            vbrMode: "vbri",
          };
        }
      }
    }

    frameCount += 1;
    totalDurationSec += samplesPerFrame / sampleRate;
    cursor += frameLength;
  }

  if (frameCount === 0 || primarySampleRate <= 0) {
    return { ...empty, error: "Unable to parse MP3 audio frames." };
  }

  return {
    format: "mp3",
    valid: true,
    sampleRateHz: primarySampleRate,
    bitrateKbps: primaryBitrate,
    frameCount,
    durationMs: Math.round(totalDurationSec * 1000),
    durationSeconds: Math.round(totalDurationSec * 1000) / 1000,
    vbrMode: "cbr_walk",
  };
}

/**
 * Probes exact audio duration directly from raw audio bytes (WAV or MP3).
 * Never guesses duration from text length when binary data is available.
 */
export function probeAudioDurationFromBytes(
  bytes: Uint8Array,
  contentTypeHint?: string | null
): AudioDurationProbeResult {
  if (!bytes || bytes.byteLength < 4) {
    return {
      probed: false,
      format: "unknown",
      sampleRateHz: null,
      durationMs: null,
      durationSeconds: null,
      error: "Empty or truncated audio bytes.",
    };
  }

  const hint = (contentTypeHint ?? "").toLowerCase();
  const looksWav =
    (bytes.byteLength >= 12 &&
      readAscii(bytes, 0, 4) === "RIFF" &&
      readAscii(bytes, 8, 4) === "WAVE") ||
    hint.includes("wav");

  if (looksWav) {
    const wav = probeWavAudioBytes(bytes);
    if (wav.valid) {
      return {
        probed: true,
        format: "wav",
        sampleRateHz: wav.sampleRateHz,
        durationMs: wav.durationMs,
        durationSeconds: wav.durationSeconds,
      };
    }
    return {
      probed: false,
      format: "wav",
      sampleRateHz: null,
      durationMs: null,
      durationSeconds: null,
      error: wav.error,
    };
  }

  const looksMp3 =
    readAscii(bytes, 0, 3) === "ID3" ||
    (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) ||
    hint.includes("mpeg") ||
    hint.includes("mp3");

  if (looksMp3) {
    const mp3 = probeMp3AudioBytes(bytes);
    if (mp3.valid) {
      return {
        probed: true,
        format: "mp3",
        sampleRateHz: mp3.sampleRateHz,
        durationMs: mp3.durationMs,
        durationSeconds: mp3.durationSeconds,
      };
    }
    return {
      probed: false,
      format: "mp3",
      sampleRateHz: null,
      durationMs: null,
      durationSeconds: null,
      error: mp3.error,
    };
  }

  return {
    probed: false,
    format: "unknown",
    sampleRateHz: null,
    durationMs: null,
    durationSeconds: null,
    error: "Unsupported audio container format for serverless binary probe.",
  };
}

function classifyAcousticFrameViseme(rms: number, zcr: number): string {
  // Deterministic acoustic energy + zero-crossing rate mapping for anime mouth shapes
  if (rms < 0.015) return "SIL";
  if (rms < 0.045) return zcr > 0.22 ? "FV" : "MBP";
  if (zcr > 0.28) return "FV";
  if (zcr > 0.16) return "EE";
  if (rms >= 0.16) return "AA";
  return "OO";
}

/**
 * Extracts deterministic viseme timestamps strictly from the bytes of final
 * synthesized localized audio (PCM WAV).
 *
 * HARD INVARIANTS (Phase 5 WS 5.6):
 *   - `derivedFromOriginalScript` is ALWAYS `false`.
 *   - `derivedFromReferenceSample` is ALWAYS `false`.
 *   - Rejects `"original_script"` and `"voice_reference_sample"` sources.
 *   - Rejects language mismatch (`audioLanguage !== targetLanguage`).
 *   - Never fabricates visemes from text, mock tones, or compressed MP3 frame sizes.
 */
export function extractVisemesFromLocalizedAudioBytes(params: {
  sourceType: "final_localized_audio" | "original_script" | "voice_reference_sample";
  audioAssetId: string | null;
  audioLanguage: SpokenLanguageCode | null;
  targetLanguage: SpokenLanguageCode;
  isMockPreview: boolean;
  bytes: Uint8Array | null;
  contentType?: string | null;
  frameMs?: number;
}): ExtractedAudioVisemeResult {
  if (params.sourceType !== "final_localized_audio") {
    return {
      source: "unavailable",
      sourceAudioAssetId: null,
      audioLanguage: null,
      visemeTimestamps: [],
      derivedFromOriginalScript: false,
      derivedFromReferenceSample: false,
      status: "data_unavailable",
      extractionMethod: "unavailable_invalid_source",
      measuredDurationMs: null,
      frameCount: 0,
      note:
        "Rejected: lip-sync/visemes MUST derive strictly from final synthesized localized audio, never from original script or voice reference samples.",
    };
  }

  if (params.isMockPreview) {
    return {
      source: "unavailable",
      sourceAudioAssetId: params.audioAssetId,
      audioLanguage: params.audioLanguage,
      visemeTimestamps: [],
      derivedFromOriginalScript: false,
      derivedFromReferenceSample: false,
      status: "data_unavailable",
      extractionMethod: "unavailable_mock_preview",
      measuredDurationMs: null,
      frameCount: 0,
      note:
        "Mock preview audio is synthetic placeholder audio; visemes remain data_unavailable until real localized TTS audio is synthesized.",
    };
  }

  if (!params.audioAssetId || !params.audioLanguage || params.audioLanguage !== params.targetLanguage) {
    return {
      source: "unavailable",
      sourceAudioAssetId: null,
      audioLanguage: params.audioLanguage,
      visemeTimestamps: [],
      derivedFromOriginalScript: false,
      derivedFromReferenceSample: false,
      status: "data_unavailable",
      extractionMethod: "unavailable_invalid_source",
      measuredDurationMs: null,
      frameCount: 0,
      note: `Lip-sync unavailable: final audio asset missing or language (${params.audioLanguage ?? "none"}) does not match target (${params.targetLanguage}).`,
    };
  }

  if (!params.bytes || params.bytes.byteLength < 12) {
    return {
      source: "unavailable",
      sourceAudioAssetId: params.audioAssetId,
      audioLanguage: params.audioLanguage,
      visemeTimestamps: [],
      derivedFromOriginalScript: false,
      derivedFromReferenceSample: false,
      status: "data_unavailable",
      extractionMethod: "unavailable_invalid_source",
      measuredDurationMs: null,
      frameCount: 0,
      note: "Final localized audio bytes are empty or unreadable.",
    };
  }

  const probe = probeAudioDurationFromBytes(params.bytes, params.contentType);
  if (probe.format !== "wav" || !probe.probed) {
    return {
      source: "unavailable",
      sourceAudioAssetId: params.audioAssetId,
      audioLanguage: params.audioLanguage,
      visemeTimestamps: [],
      derivedFromOriginalScript: false,
      derivedFromReferenceSample: false,
      status: "data_unavailable",
      extractionMethod: "unavailable_compressed_format",
      measuredDurationMs: probe.durationMs,
      frameCount: 0,
      note:
        probe.format === "mp3"
          ? "Compressed MP3 duration probed accurately, but serverless acoustic viseme extraction requires uncompressed PCM WAV (request response_format='wav' or run FFmpeg PCM decode in worker). Visemes are never fabricated from text."
          : "Unsupported audio container for acoustic viseme extraction; visemes remain data_unavailable.",
    };
  }

  const wav = probeWavAudioBytes(params.bytes);
  if (!wav.valid || wav.pcmSamples.length === 0) {
    return {
      source: "unavailable",
      sourceAudioAssetId: params.audioAssetId,
      audioLanguage: params.audioLanguage,
      visemeTimestamps: [],
      derivedFromOriginalScript: false,
      derivedFromReferenceSample: false,
      status: "data_unavailable",
      extractionMethod: "unavailable_invalid_source",
      measuredDurationMs: wav.valid ? wav.durationMs : null,
      frameCount: 0,
      note: "WAV file does not contain decodable 8-bit/16-bit PCM samples.",
    };
  }

  const frameMs = Math.max(20, Math.min(100, Math.round(params.frameMs ?? 40)));
  const samplesPerWindow = Math.max(1, Math.floor((wav.sampleRateHz * frameMs) / 1000));
  const rawFrames: VisemeTimestamp[] = [];

  for (let start = 0; start < wav.pcmSamples.length; start += samplesPerWindow) {
    const end = Math.min(wav.pcmSamples.length, start + samplesPerWindow);
    const len = end - start;
    if (len <= 0) break;

    let sumSq = 0;
    let zeroCrossings = 0;
    let prev = wav.pcmSamples[start]!;
    for (let i = start; i < end; i += 1) {
      const s = wav.pcmSamples[i]!;
      sumSq += s * s;
      if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) {
        zeroCrossings += 1;
      }
      prev = s;
    }

    const rms = Math.sqrt(sumSq / len);
    const zcr = zeroCrossings / len;
    const viseme = classifyAcousticFrameViseme(rms, zcr);
    const startSec = Math.round((start / wav.sampleRateHz) * 1000) / 1000;
    const endSec = Math.round((end / wav.sampleRateHz) * 1000) / 1000;
    if (endSec > startSec) {
      rawFrames.push({ startSec, endSec, viseme });
    }
  }

  // Merge adjacent identical visemes into compact smooth intervals
  const merged: VisemeTimestamp[] = [];
  for (const frame of rawFrames) {
    const last = merged[merged.length - 1];
    if (last && last.viseme === frame.viseme && Math.abs(last.endSec - frame.startSec) < 0.002) {
      last.endSec = frame.endSec;
    } else {
      merged.push({ ...frame });
    }
  }

  return {
    source: "final_localized_audio",
    sourceAudioAssetId: params.audioAssetId,
    audioLanguage: params.audioLanguage,
    visemeTimestamps: merged,
    derivedFromOriginalScript: false,
    derivedFromReferenceSample: false,
    status: merged.length > 0 ? "audio_derived_ready" : "data_unavailable",
    extractionMethod: "pcm_acoustic_envelope_zcr",
    measuredDurationMs: wav.durationMs,
    frameCount: rawFrames.length,
    note: `Extracted ${merged.length} acoustic viseme intervals from ${wav.durationMs}ms final localized PCM WAV (${params.audioLanguage}).`,
  };
}
