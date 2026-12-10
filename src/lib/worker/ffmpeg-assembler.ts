import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  buildFfmpegAudioNormalizeFilter,
  DEFAULT_ANIME_AUDIO_POSTPROCESS,
} from "@/lib/providers/audio-adapter";
import { ProviderError } from "@/lib/providers/errors";
import type { ProductionAspectRatio } from "@/lib/production/types";
import type { TargetExportResolution } from "@/lib/providers/cost-calculator";
import {
  ensurePathInsideDir,
  escapePathForFfmpegFilter,
  MAX_WORKER_TEMP_DIR_BYTES,
  validateLocalMediaFile,
} from "./path-safety";
import type {
  AssemblyAudioInputFile,
  AssemblyAudioTrackKind,
  AssemblyRequest,
  AssemblyResult,
  FfmpegAvailabilityResult,
  MediaAssembler,
  VideoBrandingSpec,
} from "./types";

const execFileAsync = promisify(execFile);

export const FFMPEG_WINDOWS_INSTALL_HINT =
  "FFmpeg belum terpasang di PATH Windows (atau atur FFMPEG_PATH di .env.local). Pasang secara manual: `winget install Gyan.FFmpeg` (lalu buka terminal baru) dan cek dengan `ffmpeg -version`. Lihat panduan lengkap di docs/FFMPEG_WORKER_SETUP.md.";

export const FFMPEG_CLOUD_WORKER_HINT =
  "Vercel Serverless tidak menjalankan FFmpeg. SHAA Productions memakai Local Manual FFmpeg Worker ($0.00/bulan): jalankan `npm run worker:ffmpeg:poll` secara manual di terminal Windows lokal Anda untuk memproses antrean render dari Supabase.";

function sanitizeExecutableOrFontPath(raw: string | undefined | null): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/^['"]|['"]$/g, "").trim();
  if (!cleaned || /[\x00-\x1f\x7f]/.test(cleaned)) return null;
  return cleaned;
}

/**
 * Resolves the FFmpeg executable path cleanly across Windows & Linux:
 *   1. Explicit `binaryPath` parameter (when provided and non-empty)
 *   2. `FFMPEG_PATH` environment variable
 *   3. Default `"ffmpeg"` (resolved via OS `PATH`)
 * NEVER uses a shell; always passed to `execFile(..., { shell: false })`.
 */
export function resolveFfmpegBinaryPath(
  explicitBinaryPath?: string | null,
  source: Record<string, string | undefined> = process.env
): string {
  const fromArg = sanitizeExecutableOrFontPath(explicitBinaryPath);
  if (fromArg) return fromArg;
  const fromEnv = sanitizeExecutableOrFontPath(source.FFMPEG_PATH);
  if (fromEnv) return fromEnv;
  return "ffmpeg";
}

function defaultFileExists(filePath: string): boolean {
  return fsSync.existsSync(/*turbopackIgnore: true*/ filePath);
}

/**
 * Resolves the companion `ffprobe` executable path from a resolved `ffmpeg` path.
 */
export function resolveFfprobeBinaryPath(
  ffmpegBinaryPath?: string | null,
  source: Record<string, string | undefined> = process.env,
  fileExists: (p: string) => boolean = defaultFileExists
): string {
  const resolved = resolveFfmpegBinaryPath(ffmpegBinaryPath, source);
  if (resolved.includes("/") || resolved.includes("\\")) {
    const dir = path.dirname(resolved);
    const exeName = path.basename(resolved).toLowerCase().endsWith(".exe")
      ? "ffprobe.exe"
      : "ffprobe";
    const sibling = path.join(dir, exeName);
    if (fileExists(sibling)) return sibling;
  }
  return "ffprobe";
}

/**
 * Resolves a valid TrueType/OpenType font file for FFmpeg `drawtext` across Windows,
 * Linux, and macOS so Windows builds (e.g. Gyan FFmpeg 9.1 without Fontconfig `fonts.conf`)
 * NEVER crash with `Fontconfig error: Cannot load default config file`.
 */
export function resolveFfmpegFontFile(options?: {
  explicitFontFile?: string | null;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  fileExists?: (p: string) => boolean;
}): string | null {
  if (options?.explicitFontFile === null) return null;
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const fileExists = options?.fileExists ?? defaultFileExists;

  const explicit = sanitizeExecutableOrFontPath(options?.explicitFontFile);
  if (explicit) {
    return explicit;
  }

  const envFont = sanitizeExecutableOrFontPath(env.FFMPEG_FONT_FILE);
  if (envFont && fileExists(envFont)) {
    return envFont;
  }

  const candidates: string[] = [];
  if (platform === "win32") {
    const winDir = sanitizeExecutableOrFontPath(env.WINDIR) ?? "C:\\Windows";
    candidates.push(
      path.win32.join(winDir, "Fonts", "arial.ttf"),
      path.win32.join(winDir, "Fonts", "segoeui.ttf"),
      path.win32.join(winDir, "Fonts", "calibri.ttf"),
      path.win32.join(winDir, "Fonts", "tahoma.ttf")
    );
  } else if (platform === "darwin") {
    candidates.push(
      "/System/Library/Fonts/Supplemental/Arial.ttf",
      "/System/Library/Fonts/Helvetica.ttc"
    );
  } else {
    candidates.push(
      "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
      "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
      "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
      "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
      "/usr/share/fonts/TTF/DejaVuSans.ttf"
    );
  }

  for (const candidate of candidates) {
    if (fileExists(candidate)) {
      return candidate;
    }
  }

  return null;
}

/**
 * Probes whether a local media file contains at least one audio stream via `ffprobe` (`shell: false`).
 * Defaults to `true` only if `ffprobe` itself is unavailable (to preserve legacy behavior).
 */
export async function probeMediaHasAudioStream(
  mediaPath: string,
  ffprobeBinary = "ffprobe"
): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync(
      ffprobeBinary,
      [
        "-v",
        "error",
        "-select_streams",
        "a",
        "-show_entries",
        "stream=index",
        "-of",
        "csv=p=0",
        mediaPath,
      ],
      {
        shell: false,
        timeout: 10_000,
        windowsHide: true,
      }
    );
    return stdout.trim().length > 0;
  } catch {
    return true;
  }
}

export function defaultVolumeForAudioTrackKind(kind: AssemblyAudioTrackKind): number {
  if (kind === "bgm" || kind === "music") return 0.28;
  if (kind === "ambient") return 0.22;
  if (kind === "sfx") return 0.85;
  return 1.0;
}

export function computeExportDimensions(
  exportResolution: TargetExportResolution,
  aspectRatio: ProductionAspectRatio
): { width: number; height: number } {
  if (exportResolution === "720p") {
    return aspectRatio === "9:16"
      ? { width: 720, height: 1280 }
      : { width: 1280, height: 720 };
  }
  return aspectRatio === "9:16"
    ? { width: 1080, height: 1920 }
    : { width: 1920, height: 1080 };
}

export function buildHonestResolutionDisclosure(
  nativeResolution: "768P" | "2K",
  exportResolution: TargetExportResolution,
  fps: number
): string {
  if (nativeResolution === "2K" && exportResolution === "1080p") {
    return `Downscaled 1080P — Native Source 2K (${nativeResolution} downscaled to ${exportResolution} @ ${fps} FPS via Lanczos; NOT claimed as native 1080p source).`;
  }
  if (nativeResolution === "768P" && exportResolution === "720p") {
    return `Downscaled 720P — Native Source 768P (${nativeResolution} downscaled to ${exportResolution} @ ${fps} FPS via Lanczos; NOT claimed as native 720p source).`;
  }
  if (nativeResolution === "768P" && exportResolution === "1080p") {
    return `Upscaled 1080P — Native Source 768P (${nativeResolution} upscaled to ${exportResolution} @ ${fps} FPS via Lanczos; NOT claimed as native 1080p source).`;
  }
  if (nativeResolution === "2K" && exportResolution === "720p") {
    return `Downscaled 720P — Native Source 2K (${nativeResolution} downscaled to ${exportResolution} @ ${fps} FPS via Lanczos; NOT claimed as native 720p source).`;
  }
  return `Source ${nativeResolution} converted to ${exportResolution} @ ${fps} FPS (honest resolution disclosure: source is ${nativeResolution}, not native ${exportResolution}).`;
}

export function normalizeBrandingSpec(
  raw?: Partial<VideoBrandingSpec>
): VideoBrandingSpec {
  const windowSec =
    typeof raw?.endingWindowSeconds === "number" && Number.isFinite(raw.endingWindowSeconds)
      ? Math.max(2, Math.min(5, raw.endingWindowSeconds))
      : 3.5;
  return {
    cornerWatermarkText: "ShaaProduction",
    endingCenterText: "ShaaProduction",
    endingWindowSeconds: windowSec,
    separateEndCard: false,
    cornerPosition: raw?.cornerPosition === "bottom_right" ? "bottom_right" : "top_right",
  };
}

const FFMPEG_CACHE_TTL_MS = 5 * 60 * 1000;
const ffmpegAvailabilityCache = new Map<
  string,
  { expiresAt: number; result: FfmpegAvailabilityResult }
>();

/**
 * Checks whether FFmpeg is installed & callable using `execFile` with `shell: false`.
 * Fast-returns `available: false` on Vercel Serverless (`VERCEL=1`) where local FFmpeg
 * never runs, and caches probes per `binaryPath` for 5 minutes to avoid spawning a child
 * process on every SSR `/production` load. NEVER attempts to auto-install software.
 */
export async function checkFfmpegAvailability(
  binaryPath?: string,
  options?: { bypassCache?: boolean }
): Promise<FfmpegAvailabilityResult> {
  const now = Date.now();
  const checkedAt = new Date(now).toISOString();
  const resolvedBinary = resolveFfmpegBinaryPath(binaryPath);

  if (process.env.VERCEL === "1" && (binaryPath === undefined || binaryPath === "ffmpeg")) {
    return {
      available: false,
      binaryPath: binaryPath ?? resolvedBinary,
      versionLine: null,
      checkedAt,
      installHint: FFMPEG_CLOUD_WORKER_HINT,
    };
  }

  if (!options?.bypassCache) {
    const cached = ffmpegAvailabilityCache.get(resolvedBinary);
    if (cached && cached.expiresAt > now) {
      return cached.result;
    }
  }

  let result: FfmpegAvailabilityResult;
  try {
    const { stdout } = await execFileAsync(resolvedBinary, ["-version"], {
      shell: false,
      timeout: 5000,
      windowsHide: true,
    });
    const firstLine = (stdout ?? "").split(/\r?\n/)[0]?.trim() || "ffmpeg detected";
    result = {
      available: true,
      binaryPath: resolvedBinary,
      versionLine: firstLine,
      checkedAt,
      installHint: "",
    };
  } catch {
    result = {
      available: false,
      binaryPath: resolvedBinary,
      versionLine: null,
      checkedAt,
      installHint: FFMPEG_WINDOWS_INSTALL_HINT,
    };
  }

  ffmpegAvailabilityCache.set(resolvedBinary, {
    expiresAt: now + FFMPEG_CACHE_TTL_MS,
    result,
  });
  return result;
}

/**
 * Escapes fixed static branding text for FFmpeg `drawtext`.
 * Note: Only canonical `ShaaProduction` text is accepted here.
 */
function sanitizeDrawtextLiteral(text: string): string {
  return text.replace(/[^A-Za-z0-9._ -]/g, "").trim() || "ShaaProduction";
}

/**
 * Builds deterministic, shell-free FFmpeg arguments implementing Section J:
 *   - Exact 24 FPS output
 *   - Strict aspect-ratio preservation (scale down + dark `#090A0F` pad, ZERO stretching)
 *   - 2K → 1080p / 768P → 720p crisp Lanczos downscale
 *   - Optional `.ass` anime subtitle burn-in
 *   - Subtle corner watermark `ShaaProduction`
 *   - Centered `ShaaProduction` text during the final 2–5 seconds (NO separate end card!)
 *   - EBU R128 `-14 LUFS` audio loudness normalization (`aresample=48000`) & stereo AAC 192k
 */
export function buildFfmpegAssemblyArgs(params: {
  concatListPath: string;
  outputPath: string;
  subtitlePath?: string | null;
  audioTracks?: AssemblyAudioInputFile[];
  hasNativeClipAudio?: boolean;
  includeNativeClipAudio?: boolean;
  nativeAudioVolume?: number;
  exportResolution: TargetExportResolution;
  aspectRatio: ProductionAspectRatio;
  fps: number;
  totalDurationSeconds: number;
  targetLufs?: number;
  /** `pad` preserves exact aspect ratio with dark #090A0F bars; `crop_fill` cleanly center-crops 16:9->9:16 teasers. */
  framingMode?: "pad" | "crop_fill";
  fontFile?: string | null;
  branding?: Partial<VideoBrandingSpec>;
}): {
  args: string[];
  width: number;
  height: number;
  branding: VideoBrandingSpec;
  fontFile: string | null;
  usesFilterComplex: boolean;
} {
  const { width, height } = computeExportDimensions(
    params.exportResolution,
    params.aspectRatio
  );
  const fps = Math.max(1, Math.min(60, Math.round(params.fps || 24)));
  const branding = normalizeBrandingSpec(params.branding);
  const totalDur = Math.max(4, params.totalDurationSeconds);
  const endWindowStart = Math.max(0, Math.round((totalDur - branding.endingWindowSeconds) * 100) / 100);
  const endWindowEnd = Math.round(totalDur * 100) / 100;

  const cornerText = sanitizeDrawtextLiteral(branding.cornerWatermarkText);
  const centerText = sanitizeDrawtextLiteral(branding.endingCenterText);
  const cornerFontSize = params.exportResolution === "720p" ? 18 : 24;
  const centerFontSize = params.exportResolution === "720p" ? 44 : 62;
  const cornerY = branding.cornerPosition === "bottom_right" ? "h-th-28" : "28";

  const resolvedFontFile =
    params.fontFile === undefined ? resolveFfmpegFontFile() : params.fontFile;
  const fontArg = resolvedFontFile
    ? `:fontfile='${escapePathForFfmpegFilter(resolvedFontFile)}'`
    : "";

  const framingFilters =
    params.framingMode === "crop_fill"
      ? [
          `scale=${width}:${height}:flags=lanczos:force_original_aspect_ratio=increase`,
          `crop=${width}:${height}:(iw-${width})/2:(ih-${height})/2`,
        ]
      : [
          // Aspect-ratio-preserving scale + dark cinematic pad (NEVER stretches characters)
          `scale=${width}:${height}:flags=lanczos:force_original_aspect_ratio=decrease`,
          `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#090A0F`,
        ];

  const videoFilters: string[] = [
    ...framingFilters,
    `fps=${fps}`,
    "setsar=1",
  ];

  if (params.subtitlePath) {
    videoFilters.push(`ass='${escapePathForFfmpegFilter(params.subtitlePath)}'`);
  }

  // Persistent corner watermark `ShaaProduction` (keeps `drawtext=text='ShaaProduction'` prefix + cross-OS `fontfile`)
  videoFilters.push(
    `drawtext=text='${cornerText}'${fontArg}:fontsize=${cornerFontSize}:fontcolor=white@0.48:borderw=1.5:bordercolor=0x090A0F@0.65:x=w-tw-32:y=${cornerY}`
  );

  // Centered `ShaaProduction` overlay during final 2–5 seconds before video ends (no separate end card!)
  videoFilters.push(
    `drawtext=text='${centerText}'${fontArg}:fontsize=${centerFontSize}:fontcolor=white@0.92:borderw=3:bordercolor=0x090A0F@0.85:shadowx=0:shadowy=4:shadowcolor=0xE11D48@0.45:x=(w-text_w)/2:y=(h-text_h)/2:enable='between(t,${endWindowStart},${endWindowEnd})'`
  );

  const audioFilter = buildFfmpegAudioNormalizeFilter({
    ...DEFAULT_ANIME_AUDIO_POSTPROCESS,
    targetIntegratedLufs: params.targetLufs ?? DEFAULT_ANIME_AUDIO_POSTPROCESS.targetIntegratedLufs,
  });

  const activeAudioTracks = (params.audioTracks ?? []).filter(
    (t) => Boolean(t && !t.muted && typeof t.localPath === "string" && t.localPath.trim().length > 0)
  );
  const hasNativeAudio = params.hasNativeClipAudio !== false;
  const includeNativeAudio = hasNativeAudio && params.includeNativeClipAudio !== false;

  // Multi-track external audio mixing (voice-over, BGM, SFX, ambient) via `-filter_complex`
  if (activeAudioTracks.length > 0) {
    const args: string[] = [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      params.concatListPath,
    ];

    for (const track of activeAudioTracks) {
      if (track.loop) {
        args.push("-stream_loop", "-1");
      }
      args.push("-i", track.localPath);
    }

    const filterParts: string[] = [`[0:v]${videoFilters.join(",")}[vout]`];
    const mixInputs: string[] = [];

    if (includeNativeAudio) {
      const nativeVol = Math.max(
        0,
        Math.min(2, Number.isFinite(params.nativeAudioVolume) ? Number(params.nativeAudioVolume) : 1.0)
      );
      filterParts.push(
        `[0:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=${nativeVol.toFixed(3)}[anative]`
      );
      mixInputs.push("[anative]");
    }

    activeAudioTracks.forEach((track, idx) => {
      const inputIdx = idx + 1;
      const startSec = Math.max(
        0,
        (Number.isFinite(track.startOffsetSeconds) ? Number(track.startOffsetSeconds) : 0) +
          (Number.isFinite(track.offsetMs) ? Number(track.offsetMs) / 1000 : 0)
      );
      const delayMs = Math.max(0, Math.round(startSec * 1000));
      const vol = Math.max(
        0,
        Math.min(
          2,
          Number.isFinite(track.volume)
            ? Number(track.volume)
            : defaultVolumeForAudioTrackKind(track.kind)
        )
      );
      const fadeIn = Math.max(
        0,
        Math.min(10, Number.isFinite(track.fadeInSeconds) ? Number(track.fadeInSeconds) : 0)
      );
      const fadeOut = Math.max(
        0,
        Math.min(10, Number.isFinite(track.fadeOutSeconds) ? Number(track.fadeOutSeconds) : 0)
      );

      const chain: string[] = ["aformat=sample_rates=48000:channel_layouts=stereo"];
      if (track.loop) {
        chain.push(`atrim=0:${totalDur.toFixed(3)}`, "asetpts=PTS-STARTPTS");
      }
      chain.push(`volume=${vol.toFixed(3)}`);
      if (fadeIn > 0) {
        chain.push(`afade=t=in:st=0:d=${fadeIn.toFixed(2)}`);
      }
      if (fadeOut > 0) {
        const trackDur =
          typeof track.durationSeconds === "number" &&
          Number.isFinite(track.durationSeconds) &&
          track.durationSeconds > 0
            ? track.durationSeconds
            : Math.max(fadeOut, totalDur - startSec);
        const fadeOutStart = Math.max(0, Math.round((trackDur - fadeOut) * 100) / 100);
        chain.push(`afade=t=out:st=${fadeOutStart.toFixed(2)}:d=${fadeOut.toFixed(2)}`);
      }
      if (delayMs > 0) {
        chain.push(`adelay=${delayMs}|${delayMs}`);
      }

      const outLabel = `[atrak${idx}]`;
      filterParts.push(`[${inputIdx}:a]${chain.join(",")}${outLabel}`);
      mixInputs.push(outLabel);
    });

    if (mixInputs.length === 1) {
      filterParts.push(
        `${mixInputs[0]}apad=whole_dur=${totalDur.toFixed(3)},atrim=0:${totalDur.toFixed(3)},asetpts=PTS-STARTPTS,${audioFilter}[aout]`
      );
    } else {
      filterParts.push(
        `${mixInputs.join("")}amix=inputs=${mixInputs.length}:duration=longest:dropout_transition=0:normalize=0,apad=whole_dur=${totalDur.toFixed(3)},atrim=0:${totalDur.toFixed(3)},asetpts=PTS-STARTPTS,${audioFilter}[aout]`
      );
    }

    args.push(
      "-filter_complex",
      filterParts.join(";"),
      "-map",
      "[vout]",
      "-map",
      "[aout]",
      "-r",
      String(fps),
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      "-c:a",
      "aac",
      "-b:a",
      `${DEFAULT_ANIME_AUDIO_POSTPROCESS.audioBitrateKbps}k`,
      "-ar",
      String(DEFAULT_ANIME_AUDIO_POSTPROCESS.sampleRateHz),
      "-ac",
      "2",
      params.outputPath
    );

    return {
      args,
      width,
      height,
      branding,
      fontFile: resolvedFontFile,
      usesFilterComplex: true,
    };
  }

  // Single-stream path (zero external audio tracks)
  const args: string[] = [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    params.concatListPath,
    "-vf",
    videoFilters.join(","),
  ];

  if (includeNativeAudio) {
    args.push(
      "-af",
      audioFilter,
      "-r",
      String(fps),
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      "-c:a",
      "aac",
      "-b:a",
      `${DEFAULT_ANIME_AUDIO_POSTPROCESS.audioBitrateKbps}k`,
      "-ar",
      String(DEFAULT_ANIME_AUDIO_POSTPROCESS.sampleRateHz),
      "-ac",
      "2",
      params.outputPath
    );
  } else {
    args.push(
      "-an",
      "-r",
      String(fps),
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      params.outputPath
    );
  }

  return {
    args,
    width,
    height,
    branding,
    fontFile: resolvedFontFile,
    usesFilterComplex: false,
  };
}

/**
 * Local modular FFmpeg assembler using `child_process.execFile` with `shell: false`.
 * MUST run only in the separate local/Docker/VPS worker process — NEVER inside Vercel Serverless Functions.
 */
export class LocalFfmpegAssembler implements MediaAssembler {
  public readonly id = "local_ffmpeg";
  private readonly binaryPath: string;
  private readonly ffprobePath: string;
  private readonly fontFile?: string | null;
  private readonly timeoutMs: number;

  constructor(options?: { binaryPath?: string; fontFile?: string | null; timeoutMs?: number }) {
    this.binaryPath = resolveFfmpegBinaryPath(options?.binaryPath);
    this.ffprobePath = resolveFfprobeBinaryPath(this.binaryPath);
    this.fontFile = options?.fontFile;
    this.timeoutMs = options?.timeoutMs ?? 15 * 60 * 1000; // 15 min ceiling
  }

  async checkAvailability(): Promise<FfmpegAvailabilityResult> {
    return checkFfmpegAvailability(this.binaryPath);
  }

  async assemble(request: AssemblyRequest): Promise<AssemblyResult> {
    const started = Date.now();
    if (!request.clips || request.clips.length === 0) {
      throw new ProviderError({
        provider: "ffmpeg",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "At least one clip file is required for FFmpeg assembly.",
      });
    }

    const avail = await this.checkAvailability();
    if (!avail.available) {
      throw new ProviderError({
        provider: "ffmpeg",
        code: "CONFIG_ERROR",
        retryable: false,
        message: avail.installHint || FFMPEG_WINDOWS_INSTALL_HINT,
      });
    }

    // Validate every input path stays inside workDir & enforce temp size ceiling
    const sortedClips = [...request.clips].sort((a, b) => a.clipOrder - b.clipOrder);
    let totalInputBytes = 0;
    const validatedPaths: string[] = [];
    for (const clip of sortedClips) {
      const checked = await validateLocalMediaFile(request.workDir, clip.localPath);
      totalInputBytes += checked.sizeBytes;
      if (totalInputBytes > MAX_WORKER_TEMP_DIR_BYTES) {
        throw new ProviderError({
          provider: "ffmpeg",
          code: "VALIDATION_ERROR",
          retryable: false,
          message: `Total input clip bytes exceed worker temp cap (${MAX_WORKER_TEMP_DIR_BYTES} bytes).`,
        });
      }
      validatedPaths.push(checked.resolvedPath);
    }

    // Validate optional external audio tracks (`voice`, `bgm`, `sfx`, `ambient`) strictly inside workDir
    const validatedAudioTracks: AssemblyAudioInputFile[] = [];
    for (const track of request.audioTracks ?? []) {
      if (track.muted) continue;
      const checkedAudio = await validateLocalMediaFile(request.workDir, track.localPath);
      totalInputBytes += checkedAudio.sizeBytes;
      if (totalInputBytes > MAX_WORKER_TEMP_DIR_BYTES) {
        throw new ProviderError({
          provider: "ffmpeg",
          code: "VALIDATION_ERROR",
          retryable: false,
          message: `Total input media bytes exceed worker temp cap (${MAX_WORKER_TEMP_DIR_BYTES} bytes).`,
        });
      }
      validatedAudioTracks.push({
        ...track,
        localPath: checkedAudio.resolvedPath,
      });
    }

    let safeSubtitlePath: string | null = null;
    if (request.subtitleLocalPath) {
      const checkedSub = await validateLocalMediaFile(
        request.workDir,
        request.subtitleLocalPath,
        16 * 1024 * 1024
      );
      safeSubtitlePath = checkedSub.resolvedPath;
    }

    // Detect whether input clips contain native audio; normalize mixed silent/audio clips before concat
    const clipAudioFlags = await Promise.all(
      validatedPaths.map((p) => probeMediaHasAudioStream(p, this.ffprobePath))
    );
    const anyClipHasAudio = clipAudioFlags.some(Boolean);
    const allClipsHaveAudio = clipAudioFlags.every(Boolean);
    const concatReadyPaths: string[] = [...validatedPaths];

    if (anyClipHasAudio && !allClipsHaveAudio && request.includeNativeClipAudio !== false) {
      for (let i = 0; i < concatReadyPaths.length; i += 1) {
        if (!clipAudioFlags[i]) {
          const paddedPath = ensurePathInsideDir(
            request.workDir,
            `clip-silent-padded-${String(i + 1).padStart(4, "0")}.mp4`
          );
          await execFileAsync(
            this.binaryPath,
            [
              "-y",
              "-hide_banner",
              "-loglevel",
              "error",
              "-i",
              concatReadyPaths[i]!,
              "-f",
              "lavfi",
              "-i",
              "anullsrc=channel_layout=stereo:sample_rate=48000",
              "-c:v",
              "copy",
              "-c:a",
              "aac",
              "-b:a",
              "192k",
              "-shortest",
              paddedPath,
            ],
            {
              shell: false,
              timeout: 60_000,
              windowsHide: true,
            }
          );
          concatReadyPaths[i] = paddedPath;
        }
      }
    }

    const effectiveHasNativeClipAudio =
      request.hasNativeClipAudio !== undefined ? request.hasNativeClipAudio : anyClipHasAudio;

    const safeOutputPath = ensurePathInsideDir(request.workDir, request.outputPath);
    const concatListPath = ensurePathInsideDir(request.workDir, "concat-list.txt");

    const concatBody = concatReadyPaths
      .map((p) => `file '${p.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`)
      .join("\n");
    await fs.writeFile(concatListPath, `${concatBody}\n`, "utf8");

    const totalDurationSeconds = sortedClips.reduce((acc, c) => acc + c.durationSeconds, 0);
    const { args, width, height } = buildFfmpegAssemblyArgs({
      concatListPath,
      outputPath: safeOutputPath,
      subtitlePath: safeSubtitlePath,
      audioTracks: validatedAudioTracks,
      hasNativeClipAudio: effectiveHasNativeClipAudio,
      includeNativeClipAudio: request.includeNativeClipAudio,
      nativeAudioVolume: request.nativeAudioVolume,
      exportResolution: request.exportResolution,
      aspectRatio: request.aspectRatio,
      framingMode: request.framingMode,
      fps: request.fps,
      totalDurationSeconds,
      targetLufs: request.targetLufs,
      fontFile: request.fontFile !== undefined ? request.fontFile : this.fontFile,
      branding: request.branding,
    });

    await request.onProgress?.(40, "running_local_ffmpeg");

    try {
      await execFileAsync(this.binaryPath, args, {
        shell: false,
        timeout: this.timeoutMs,
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
      });
    } catch (err) {
      throw new ProviderError({
        provider: "ffmpeg",
        code: "TASK_FAILED",
        retryable: true,
        message: `FFmpeg assembly failed: ${err instanceof Error ? err.message : "unknown process error"}`,
        cause: err,
      });
    }

    const outChecked = await validateLocalMediaFile(request.workDir, safeOutputPath);
    const outputBytes = new Uint8Array(await fs.readFile(outChecked.resolvedPath));
    const sha256Checksum = crypto.createHash("sha256").update(outputBytes).digest("hex");

    await request.onProgress?.(90, "ffmpeg_output_verified");

    return {
      engine: "local_ffmpeg",
      realFfmpegExecuted: true,
      outputPath: outChecked.resolvedPath,
      outputBytes,
      fileSizeBytes: outputBytes.byteLength,
      sha256Checksum,
      nativeResolution: request.nativeResolution,
      exportResolution: request.exportResolution,
      resolutionDisclosure: buildHonestResolutionDisclosure(
        request.nativeResolution,
        request.exportResolution,
        request.fps
      ),
      width,
      height,
      aspectRatio: request.aspectRatio,
      fps: request.fps,
      totalDurationSeconds,
      brandingApplied: true,
      ffmpegArgs: args,
      durationMs: Date.now() - started,
    };
  }
}

/**
 * Deterministic local-fixture assembler for automated tests when the real FFmpeg binary
 * is not installed. Always marks `engine: "mock_fixture"` and `realFfmpegExecuted: false`
 * so test reports NEVER falsely claim real FFmpeg assembly occurred.
 */
export class MockFixtureAssembler implements MediaAssembler {
  public readonly id = "mock_fixture";

  async checkAvailability(): Promise<FfmpegAvailabilityResult> {
    return {
      available: true,
      binaryPath: "mock-fixture-assembler",
      versionLine: "mock-fixture (non-ffmpeg test harness)",
      checkedAt: new Date().toISOString(),
      installHint: FFMPEG_WINDOWS_INSTALL_HINT,
    };
  }

  async assemble(request: AssemblyRequest): Promise<AssemblyResult> {
    const started = Date.now();
    if (!request.clips || request.clips.length === 0) {
      throw new ProviderError({
        provider: "ffmpeg",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "At least one fixture clip is required.",
      });
    }

    const sorted = [...request.clips].sort((a, b) => a.clipOrder - b.clipOrder);
    const chunks: Uint8Array[] = [];
    for (const clip of sorted) {
      const checked = await validateLocalMediaFile(request.workDir, clip.localPath);
      chunks.push(new Uint8Array(await fs.readFile(checked.resolvedPath)));
    }

    let safeSubtitlePath: string | null = null;
    if (request.subtitleLocalPath) {
      const checkedSub = await validateLocalMediaFile(
        request.workDir,
        request.subtitleLocalPath
      );
      safeSubtitlePath = checkedSub.resolvedPath;
    }

    const validatedAudioTracks: AssemblyAudioInputFile[] = [];
    for (const track of request.audioTracks ?? []) {
      if (track.muted) continue;
      const checkedAudio = await validateLocalMediaFile(request.workDir, track.localPath);
      validatedAudioTracks.push({
        ...track,
        localPath: checkedAudio.resolvedPath,
      });
    }

    const safeOutputPath = ensurePathInsideDir(request.workDir, request.outputPath);
    const totalDurationSeconds = sorted.reduce((acc, c) => acc + c.durationSeconds, 0);
    const { args, width, height } = buildFfmpegAssemblyArgs({
      concatListPath: path.join(request.workDir, "concat-list.txt"),
      outputPath: safeOutputPath,
      subtitlePath: safeSubtitlePath,
      audioTracks: validatedAudioTracks,
      hasNativeClipAudio: request.hasNativeClipAudio,
      includeNativeClipAudio: request.includeNativeClipAudio,
      nativeAudioVolume: request.nativeAudioVolume,
      exportResolution: request.exportResolution,
      aspectRatio: request.aspectRatio,
      framingMode: request.framingMode,
      fps: request.fps,
      totalDurationSeconds,
      targetLufs: request.targetLufs,
      fontFile: request.fontFile,
      branding: request.branding,
    });

    await request.onProgress?.(50, "mock_fixture_concat");

    // Write deterministic synthetic MP4 box header + fixture payload
    const header = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, // ftyp box
      0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00, // mp42
      0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d, // isom
    ]);
    const combined = Buffer.concat([header, ...chunks.map((c) => Buffer.from(c))]);
    await fs.writeFile(safeOutputPath, combined);

    const outputBytes = new Uint8Array(combined);
    const sha256Checksum = crypto.createHash("sha256").update(outputBytes).digest("hex");

    await request.onProgress?.(95, "mock_fixture_complete");

    return {
      engine: "mock_fixture",
      realFfmpegExecuted: false,
      outputPath: safeOutputPath,
      outputBytes,
      fileSizeBytes: outputBytes.byteLength,
      sha256Checksum,
      nativeResolution: request.nativeResolution,
      exportResolution: request.exportResolution,
      resolutionDisclosure: buildHonestResolutionDisclosure(
        request.nativeResolution,
        request.exportResolution,
        request.fps
      ),
      width,
      height,
      aspectRatio: request.aspectRatio,
      fps: request.fps,
      totalDurationSeconds,
      brandingApplied: true,
      ffmpegArgs: args,
      durationMs: Date.now() - started,
    };
  }
}
