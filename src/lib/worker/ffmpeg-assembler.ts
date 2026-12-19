import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  buildEpisodeMotionPlan,
  type AnimeMotionConfig,
} from "@/lib/production/anime-motion";
import { classifyAudioSilenceGaps } from "@/lib/production/audio-sync";
import {
  probeAudioSilencesWithFfmpeg,
  runMeasurableVideoQualityGate,
} from "@/lib/production/video-quality-gate";
import {
  normalizeEntertainmentPaletteId,
  normalizeVisualIntensityId,
  type ResolvedVisualProfileConfig,
} from "@/lib/production/visual-profiles";
import {
  buildFfmpegAudioNormalizeFilter,
  DEFAULT_ANIME_AUDIO_POSTPROCESS,
} from "@/lib/providers/audio-adapter";
import { ProviderError } from "@/lib/providers/errors";
import type { ProductionAspectRatio } from "@/lib/production/types";
import type { TargetExportResolution } from "@/lib/providers/cost-calculator";
import {
  buildModularCompositingFilterGraph,
  DEFAULT_ASSUMED_FFMPEG_FILTERS,
  probeFfmpegAvailableFilters,
  validateAssembledOutputDuration,
  verifyAssembledVideoOutputWithFfprobe,
} from "./compositing-engine";
import { ensurePaperTextureAssetsInDir } from "./paper-textures";
import {
  ensurePathInsideDir,
  escapePathForFfmpegFilter,
  MAX_WORKER_TEMP_DIR_BYTES,
  validateLocalMediaFile,
} from "./path-safety";
import type {
  AssemblyAudioInputFile,
  AssemblyAudioTrackKind,
  AssemblyCompositingReport,
  AssemblyRequest,
  AssemblyResult,
  FfmpegAvailabilityResult,
  FfmpegEncodingProfile,
  MediaAssembler,
  RenderRamMonitorSummary,
  VideoBrandingSpec,
  WorkerResourcePreflightResult,
} from "./types";

const execFileAsync = promisify(execFile);

/** Duration threshold above which 1080p/720p exports switch from short/mid-form VBV to long-form YouTube VBV. */
export const LONG_FORM_VBV_THRESHOLD_SECONDS = 300;
/** Above 64 MB, streaming mode avoids loading the full assembled MP4 into Node.js V8 heap RAM. */
export const STREAM_OUTPUT_BUFFER_THRESHOLD_BYTES = 64 * 1024 * 1024;
/** 30-minute FFmpeg ceiling supporting 10-minute 1080p @ 24 FPS CPU renders (with 5-min heartbeat lease renewal). */
export const DEFAULT_FFMPEG_ASSEMBLY_TIMEOUT_MS = 30 * 60 * 1000;
/** Target byte ceiling (460 MiB) leaving 52 MiB safety margin below MAX_FILE_BYTES (512 MiB). */
const LONG_FORM_SAFE_TARGET_BUDGET_MIB = 460;

/**
 * Computes deterministic, duration-aware H.264 VBV + AAC audio encoding parameters.
 * Shared verbatim with `scripts/ffmpeg-worker.mjs` so TypeScript and Standalone Worker produce
 * identical bitrates and never exceed `MAX_FILE_BYTES` (512 MiB) on 10-minute+ YouTube 1080p renders.
 *
 * - `720p <= 300s`: CRF 18, maxrate 5M, bufsize 10M, audio 192k (unchanged legacy baseline)
 * - `1080p <= 300s`: CRF 18, maxrate 8M, bufsize 16M, audio 192k (verified 5-minute baseline)
 * - `1080p > 300s` (e.g. 600s / 10 min): CRF 19, maxrate 5500k (or tighter above 11 min),
 *   bufsize 2x maxrate, audio 160k — hard ceiling ~404.8 MiB @ 600s (< 512 MiB with >107 MiB margin).
 */
export function resolveFfmpegEncodingProfile(params: {
  exportResolution: TargetExportResolution;
  totalDurationSeconds: number;
}): FfmpegEncodingProfile {
  const dur = Math.max(
    1,
    Number.isFinite(params.totalDurationSeconds) ? Number(params.totalDurationSeconds) : 4
  );
  const budgetKbits = (LONG_FORM_SAFE_TARGET_BUDGET_MIB * 1024 * 1024 * 8) / 1000;

  if (params.exportResolution === "720p") {
    if (dur <= LONG_FORM_VBV_THRESHOLD_SECONDS) {
      return {
        tier: "standard_720p",
        crf: "18",
        maxBitrate: "5M",
        bufSize: "10M",
        maxVideoBitrateKbps: 5000,
        audioBitrateKbps: DEFAULT_ANIME_AUDIO_POSTPROCESS.audioBitrateKbps,
        estimatedMaxOutputBytes: Math.round(
          (((5000 + DEFAULT_ANIME_AUDIO_POSTPROCESS.audioBitrateKbps) * 1000) / 8) * dur
        ),
      };
    }
    const audioKbps = 160;
    const rawVideoKbps = Math.floor(budgetKbits / dur - audioKbps);
    const videoKbps = Math.max(1800, Math.min(3500, Math.floor(rawVideoKbps / 100) * 100));
    return {
      tier: "longform_720p",
      crf: "19",
      maxBitrate: `${videoKbps}k`,
      bufSize: `${videoKbps * 2}k`,
      maxVideoBitrateKbps: videoKbps,
      audioBitrateKbps: audioKbps,
      estimatedMaxOutputBytes: Math.round((((videoKbps + audioKbps) * 1000) / 8) * dur),
    };
  }

  if (dur <= LONG_FORM_VBV_THRESHOLD_SECONDS) {
    return {
      tier: "standard_1080p",
      crf: "18",
      maxBitrate: "8M",
      bufSize: "16M",
      maxVideoBitrateKbps: 8000,
      audioBitrateKbps: DEFAULT_ANIME_AUDIO_POSTPROCESS.audioBitrateKbps,
      estimatedMaxOutputBytes: Math.round(
        (((8000 + DEFAULT_ANIME_AUDIO_POSTPROCESS.audioBitrateKbps) * 1000) / 8) * dur
      ),
    };
  }

  const audioKbps = 160;
  const rawVideoKbps = Math.floor(budgetKbits / dur - audioKbps);
  const videoKbps = Math.max(2500, Math.min(5500, Math.floor(rawVideoKbps / 100) * 100));
  const isUltraLong = videoKbps < 4500;
  return {
    tier: isUltraLong ? "ultra_longform_1080p" : "longform_1080p",
    crf: videoKbps < 4000 ? "20" : "19",
    maxBitrate: `${videoKbps}k`,
    bufSize: `${videoKbps * 2}k`,
    maxVideoBitrateKbps: videoKbps,
    audioBitrateKbps: audioKbps,
    estimatedMaxOutputBytes: Math.round((((videoKbps + audioKbps) * 1000) / 8) * dur),
  };
}

/**
 * Computes SHA-256 hex checksum of a local media file via streaming 1 MB chunks,
 * keeping Node.js RAM overhead constant (~2 MB) even for 400–512 MB MP4 renders.
 */
export async function computeFileSha256Stream(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fsSync.createReadStream(/*turbopackIgnore: true*/ filePath, {
      highWaterMark: 1024 * 1024,
    });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

const MIB = 1024 * 1024;
const GIB = 1024 * 1024 * 1024;

/**
 * Pre-job RAM & temporary disk safety preflight calibrated against real 5-minute & 10-minute
 * 1080p @ 24 FPS benchmarks on local Windows worker hardware.
 * Shared identically with `scripts/ffmpeg-worker.mjs`.
 */
export async function checkWorkerResourcePreflight(params: {
  targetDir: string;
  estimatedDurationSeconds?: number;
  exportResolution?: TargetExportResolution;
  freeMemBytes?: number;
  totalMemBytes?: number;
  freeDiskBytes?: number | null;
}): Promise<WorkerResourcePreflightResult> {
  const dur = Math.max(
    1,
    Number.isFinite(params.estimatedDurationSeconds) ? Number(params.estimatedDurationSeconds) : 60
  );
  const res = params.exportResolution === "720p" ? "720p" : "1080p";
  const isLongForm1080p = res === "1080p" && dur > LONG_FORM_VBV_THRESHOLD_SECONDS;

  const minFreeRamBytes = isLongForm1080p ? 768 * MIB : 512 * MIB;
  const warnFreeRamBytes = isLongForm1080p ? 1536 * MIB : 1024 * MIB;
  const minFreeDiskBytes = isLongForm1080p ? Math.round(2.2 * GIB) : 1 * GIB;
  const warnFreeDiskBytes = isLongForm1080p ? Math.round(3.5 * GIB) : Math.round(2.5 * GIB);

  const freeMemBytes =
    typeof params.freeMemBytes === "number" && Number.isFinite(params.freeMemBytes)
      ? Math.max(0, params.freeMemBytes)
      : os.freemem();
  const totalMemBytes =
    typeof params.totalMemBytes === "number" && Number.isFinite(params.totalMemBytes)
      ? Math.max(0, params.totalMemBytes)
      : os.totalmem();

  let freeDiskBytes: number | null =
    typeof params.freeDiskBytes === "number" && Number.isFinite(params.freeDiskBytes)
      ? Math.max(0, params.freeDiskBytes)
      : null;

  if (freeDiskBytes === null) {
    try {
      await fs.mkdir(/*turbopackIgnore: true*/ params.targetDir, { recursive: true });
      const stat = await fs.statfs(/*turbopackIgnore: true*/ params.targetDir);
      freeDiskBytes = Number(stat.bavail) * Number(stat.bsize);
    } catch {
      freeDiskBytes = null;
    }
  }

  const warnings: string[] = [];
  const blockers: string[] = [];

  const freeRamMb = Math.round(freeMemBytes / MIB);
  const freeDiskGb = freeDiskBytes !== null ? Math.round((freeDiskBytes / GIB) * 100) / 100 : null;

  if (freeMemBytes < minFreeRamBytes) {
    blockers.push(
      `RAM bebas terlalu rendah (${freeRamMb} MB < minimum ${Math.round(minFreeRamBytes / MIB)} MB untuk render ${isLongForm1080p ? "1080p long-form" : res}). Tutup aplikasi berat lain sebelum melanjutkan.`
    );
  } else if (freeMemBytes < warnFreeRamBytes) {
    warnings.push(
      `Peringatan RAM ketat (${freeRamMb} MB bebas; disarankan >= ${Math.round(warnFreeRamBytes / MIB)} MB untuk render ${isLongForm1080p ? "1080p 10 menit" : res}). Pastikan concurrency=1 dan tutup tab browser berat.`
    );
  }

  if (freeDiskBytes === null) {
    warnings.push(
      "Kapasitas disk sementara tidak dapat diverifikasi oleh statfs; pastikan tersedia minimal 3.5 GB ruang kosong pada drive TEMP."
    );
  } else if (freeDiskBytes < minFreeDiskBytes) {
    blockers.push(
      `Ruang disk TEMP terlalu rendah (${freeDiskGb} GB < minimum ${(minFreeDiskBytes / GIB).toFixed(1)} GB). Kosongkan ruang disk sebelum memulai render.`
    );
  } else if (freeDiskBytes < warnFreeDiskBytes) {
    warnings.push(
      `Peringatan disk TEMP ketat (${freeDiskGb} GB bebas; disarankan >= ${(warnFreeDiskBytes / GIB).toFixed(1)} GB untuk klip + intermediate + output 10 menit).`
    );
  }

  return {
    ok: blockers.length === 0,
    isLongForm1080p,
    freeMemBytes,
    totalMemBytes,
    freeDiskBytes,
    thresholds: {
      minFreeRamBytes,
      warnFreeRamBytes,
      minFreeDiskBytes,
      warnFreeDiskBytes,
    },
    warnings,
    blockers,
  };
}

export const DEFAULT_RENDER_RAM_WARN_BYTES = 512 * MIB;
export const DEFAULT_RENDER_RAM_CRITICAL_BYTES = 256 * MIB;

/**
 * Live in-render RAM pressure monitor running alongside FFmpeg assembly.
 * Emits bounded non-destructive warnings when free host RAM drops below 512 MiB (warn)
 * or 256 MiB (critical), without killing a multi-minute render or deleting assets.
 * 100% parity with `startRenderRamMonitor` in `scripts/ffmpeg-worker.mjs`.
 */
export function startRenderRamMonitor(options?: {
  intervalMs?: number;
  warnFreeRamBytes?: number;
  criticalFreeRamBytes?: number;
  getFreeMemBytes?: () => number;
  getTotalMemBytes?: () => number;
  onWarning?: (message: string, severity: "warn" | "critical") => void;
}): {
  sampleNow: () => void;
  stop: () => RenderRamMonitorSummary;
} {
  const intervalMs = Math.max(50, options?.intervalMs ?? 15_000);
  const warnFreeRamBytes = options?.warnFreeRamBytes ?? DEFAULT_RENDER_RAM_WARN_BYTES;
  const criticalFreeRamBytes = options?.criticalFreeRamBytes ?? DEFAULT_RENDER_RAM_CRITICAL_BYTES;
  const getFreeMem = options?.getFreeMemBytes ?? (() => os.freemem());
  const getTotalMem = options?.getTotalMemBytes ?? (() => os.totalmem());

  const totalMem = Math.max(1, getTotalMem());
  let sampleCount = 0;
  let minFreeMemBytes = Number.POSITIVE_INFINITY;
  let peakUsedMemBytes = 0;
  let warningCount = 0;
  let criticalCount = 0;
  const warnings: string[] = [];

  const sampleNow = () => {
    const free = Math.max(0, getFreeMem());
    const used = Math.max(0, totalMem - free);
    sampleCount += 1;
    if (free < minFreeMemBytes) minFreeMemBytes = free;
    if (used > peakUsedMemBytes) peakUsedMemBytes = used;

    const freeMb = Math.round(free / MIB);
    if (free < criticalFreeRamBytes) {
      criticalCount += 1;
      const msg = `Peringatan KRITIS RAM saat render berlangsung (${freeMb} MB bebas < ${Math.round(criticalFreeRamBytes / MIB)} MB). Segera tutup aplikasi berat lain agar FFmpeg tidak OOM.`;
      if (warnings.length < 10) warnings.push(msg);
      options?.onWarning?.(msg, "critical");
    } else if (free < warnFreeRamBytes) {
      warningCount += 1;
      const msg = `Peringatan RAM menipis saat render berlangsung (${freeMb} MB bebas < ${Math.round(warnFreeRamBytes / MIB)} MB). Hindari membuka aplikasi berat hingga render selesai.`;
      if (warnings.length < 10) warnings.push(msg);
      options?.onWarning?.(msg, "warn");
    }
  };

  sampleNow();
  const timer = setInterval(sampleNow, intervalMs);
  timer.unref?.();

  let stopped = false;
  return {
    sampleNow,
    stop: () => {
      if (!stopped) {
        stopped = true;
        clearInterval(timer);
      }
      return {
        sampleCount,
        minFreeMemBytes: Number.isFinite(minFreeMemBytes) ? minFreeMemBytes : 0,
        peakUsedMemBytes,
        warningCount,
        criticalCount,
        criticalPressureObserved: criticalCount > 0,
        warnings: [...warnings],
      };
    },
  };
}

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
 * Probes the actual container duration (in seconds) of a local media file via `ffprobe` (`shell: false`).
 * Used so FFmpeg end-branding timing (`endingWindowSeconds` on the final 2–5s) aligns strictly to the
 * REAL concatenated clip duration rather than planned estimates (e.g. 32.96s actual vs 30.0s planned).
 * Returns `null` if `ffprobe` is unavailable or fails so callers can safely fall back to planned duration.
 */
export async function probeMediaDurationSeconds(
  mediaPath: string,
  ffprobeBinary = "ffprobe"
): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(
      ffprobeBinary,
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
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
    const parsed = Number.parseFloat(stdout.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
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

const VOICE_NON_OVERLAP_GAP_SEC = 0.08;

/**
 * Resolves start offsets for external audio tracks while ensuring consecutive `voice` tracks
 * never overlap when an actual TTS take exceeds the next cue's nominal offset.
 * Non-voice layers (`bgm`, `music`, `sfx`, `ambient`) strictly keep their original offsets.
 */
export function computeNonOverlappingTrackStartSeconds(
  tracks: ReadonlyArray<{
    kind?: string;
    startOffsetSeconds?: number;
    offsetMs?: number;
    durationSeconds?: number | null;
  }>
): Map<number, number> {
  const resolved = new Map<number, number>();
  const voiceEntries: Array<{ idx: number; rawStartSec: number; durationSec: number }> = [];

  tracks.forEach((track, idx) => {
    const rawStartSec = Math.max(
      0,
      (Number.isFinite(Number(track.startOffsetSeconds)) ? Number(track.startOffsetSeconds) : 0) +
        (Number.isFinite(Number(track.offsetMs)) ? Number(track.offsetMs) / 1000 : 0)
    );
    resolved.set(idx, rawStartSec);
    if (track.kind === "voice") {
      const dur =
        track.durationSeconds !== null &&
        track.durationSeconds !== undefined &&
        Number.isFinite(Number(track.durationSeconds)) &&
        Number(track.durationSeconds) > 0
          ? Number(track.durationSeconds)
          : 0;
      voiceEntries.push({ idx, rawStartSec, durationSec: dur });
    }
  });

  voiceEntries.sort((a, b) => a.rawStartSec - b.rawStartSec || a.idx - b.idx);
  let lastVoiceEndSec: number | null = null;
  for (const entry of voiceEntries) {
    const scheduledStart: number =
      lastVoiceEndSec !== null && entry.rawStartSec < lastVoiceEndSec + VOICE_NON_OVERLAP_GAP_SEC
        ? Math.round((lastVoiceEndSec + VOICE_NON_OVERLAP_GAP_SEC) * 1000) / 1000
        : entry.rawStartSec;
    resolved.set(entry.idx, scheduledStart);
    if (entry.durationSec > 0) {
      lastVoiceEndSec = scheduledStart + entry.durationSec;
    }
  }

  return resolved;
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
  /** Explicit subtitle burn-in toggle; when explicitly `false`, subtitles are NEVER burned even if a path was supplied. */
  includeSubtitles?: boolean;
  subtitlePath?: string | null;
  audioTracks?: AssemblyAudioInputFile[];
  hasNativeClipAudio?: boolean;
  includeNativeClipAudio?: boolean;
  nativeAudioVolume?: number;
  exportResolution: TargetExportResolution;
  aspectRatio: ProductionAspectRatio;
  fps: number;
  totalDurationSeconds: number;
  /** Optional safe trimmed duration ceiling (e.g. after trimming non-intentional technical trailing silence). */
  effectiveDurationCapSeconds?: number | null;
  targetLufs?: number;
  /** `pad` preserves exact aspect ratio with dark #090A0F bars; `crop_fill` cleanly center-crops 16:9->9:16 teasers. */
  framingMode?: "pad" | "crop_fill";
  fontFile?: string | null;
  branding?: Partial<VideoBrandingSpec>;
  /** Optional category-aware visual profile (Profile A Informational / Profile B Entertainment). */
  visualProfile?: ResolvedVisualProfileConfig | null;
  /** Optional global Animate-on-Twos cadence applied in the main video graph when all clips share 12-in-24. */
  applyGlobalAnimateOnTwos?: boolean;
  /** Verified FFmpeg filter set from installed binary (defaults to standard FFmpeg 9.1 set). */
  availableFilters?: ReadonlySet<string>;
  /** Optional local path to static PNG or concat-loop `.txt` for Profile B watercolor paper texture. */
  paperTextureInputPath?: string | null;
  paperTextureInputIsConcatLoop?: boolean;
}): {
  args: string[];
  width: number;
  height: number;
  branding: VideoBrandingSpec;
  fontFile: string | null;
  usesFilterComplex: boolean;
  encodingProfile: FfmpegEncodingProfile;
  appliedEffects: string[];
  skippedEffects: string[];
  fallbackDisclosures: string[];
} {
  const { width, height } = computeExportDimensions(
    params.exportResolution,
    params.aspectRatio
  );
  const fps = Math.max(1, Math.min(60, Math.round(params.fps || 24)));
  const branding = normalizeBrandingSpec(params.branding);
  const rawTotalDur = Math.max(4, params.totalDurationSeconds);
  const hasDurationCap =
    typeof params.effectiveDurationCapSeconds === "number" &&
    Number.isFinite(params.effectiveDurationCapSeconds) &&
    params.effectiveDurationCapSeconds >= 4 &&
    params.effectiveDurationCapSeconds < rawTotalDur - 0.1;
  const totalDur = hasDurationCap
    ? Math.round(params.effectiveDurationCapSeconds! * 1000) / 1000
    : rawTotalDur;
  const endWindowStart = Math.max(0, Math.round((totalDur - branding.endingWindowSeconds) * 100) / 100);
  const endWindowEnd = Math.round(totalDur * 100) / 100;

  const cornerText = sanitizeDrawtextLiteral(branding.cornerWatermarkText);
  const centerText = sanitizeDrawtextLiteral(branding.endingCenterText);
  const cornerFontSize = params.exportResolution === "720p" ? 18 : 24;
  const centerFontSize =
    params.aspectRatio === "9:16"
      ? params.exportResolution === "720p"
        ? 34
        : 48
      : params.exportResolution === "720p"
        ? 42
        : 58;
  const cornerY = branding.cornerPosition === "bottom_right" ? "h-th-24" : "24";
  const endingSafeBottomMargin = Math.round(height * 0.1);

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

  const cadenceFilters = params.applyGlobalAnimateOnTwos
    ? ["fps=12:round=near", `fps=${fps}`]
    : [`fps=${fps}`];

  const baseNormFilters: string[] = [
    ...framingFilters,
    ...cadenceFilters,
    "setsar=1",
  ];

  const overlayBrandingFilters: string[] = [];
  const shouldBurnSubtitle =
    Boolean(params.subtitlePath && params.subtitlePath.trim().length > 0) &&
    params.includeSubtitles !== false;
  if (shouldBurnSubtitle && params.subtitlePath) {
    overlayBrandingFilters.push(`ass='${escapePathForFfmpegFilter(params.subtitlePath)}'`);
  }

  // Persistent corner watermark `ShaaProduction` tucked cleanly in safe corner margin
  overlayBrandingFilters.push(
    `drawtext=text='${cornerText}'${fontArg}:fontsize=${cornerFontSize}:fontcolor=white@0.42:borderw=1.5:bordercolor=0x090A0F@0.65:x=w-tw-28:y=${cornerY}`
  );

  // Horizontally centered `ShaaProduction` ending text during final 2–5 seconds in lower-third safe zone
  // (avoids slicing across character faces/torsos while preserving NO separate end card!)
  overlayBrandingFilters.push(
    `drawtext=text='${centerText}'${fontArg}:fontsize=${centerFontSize}:fontcolor=white@0.90:borderw=2.5:bordercolor=0x090A0F@0.85:shadowx=0:shadowy=3:shadowcolor=0xE11D48@0.40:x=(w-text_w)/2:y=h-text_h-${endingSafeBottomMargin}:enable='between(t,${endWindowStart},${endWindowEnd})'`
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
  const hasVisualCompositing = Boolean(params.visualProfile?.flags.enabled);
  const needsFilterComplex = activeAudioTracks.length > 0 || hasVisualCompositing;
  const encodingProfile = resolveFfmpegEncodingProfile({
    exportResolution: params.exportResolution,
    totalDurationSeconds: totalDur,
  });
  const { crf, maxBitrate, bufSize, audioBitrateKbps } = encodingProfile;

  // Modular `-filter_complex` path (supports Visual Profile A/B compositing AND/OR multi-track external audio)
  if (needsFilterComplex) {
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

    let nextInputIdx = 1;
    const audioInputIndices: number[] = [];
    for (const track of activeAudioTracks) {
      if (track.loop) {
        args.push("-stream_loop", "-1");
      }
      args.push("-i", track.localPath);
      audioInputIndices.push(nextInputIdx);
      nextInputIdx += 1;
    }

    let paperTextureInputIndex: number | null = null;
    if (
      hasVisualCompositing &&
      params.visualProfile?.flags.paperTexture &&
      params.paperTextureInputPath
    ) {
      if (params.paperTextureInputIsConcatLoop) {
        args.push(
          "-stream_loop",
          "-1",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          params.paperTextureInputPath
        );
      } else {
        args.push(
          "-loop",
          "1",
          "-framerate",
          String(fps),
          "-i",
          params.paperTextureInputPath
        );
      }
      paperTextureInputIndex = nextInputIdx;
      nextInputIdx += 1;
    }

    const filterParts: string[] = [`[0:v]${baseNormFilters.join(",")}[vnorm]`];
    let preBrandVideoLabel = "[vnorm]";
    let appliedEffects: string[] = [];
    let skippedEffects: string[] = [];
    let fallbackDisclosures: string[] = [];

    if (hasVisualCompositing && params.visualProfile) {
      const cmp = buildModularCompositingFilterGraph({
        inputLabel: "[vnorm]",
        width,
        height,
        fps,
        aspectRatio: params.aspectRatio,
        totalDurationSeconds: totalDur,
        visualProfile: params.visualProfile,
        availableFilters: params.availableFilters ?? DEFAULT_ASSUMED_FFMPEG_FILTERS,
        paperTextureInputIndex,
      });
      filterParts.push(...cmp.filterParts);
      preBrandVideoLabel = cmp.outputLabel;
      appliedEffects = cmp.appliedEffects;
      skippedEffects = cmp.skippedEffects;
      fallbackDisclosures = cmp.fallbackDisclosures;
    }

    filterParts.push(
      `${preBrandVideoLabel}${overlayBrandingFilters.join(",")}[vout]`
    );

    let hasMappedAudio = false;
    if (activeAudioTracks.length > 0) {
      const mixInputs: string[] = [];

      if (includeNativeAudio) {
        const nativeVol = Math.max(
          0,
          Math.min(
            2,
            Number.isFinite(params.nativeAudioVolume) ? Number(params.nativeAudioVolume) : 1.0
          )
        );
        filterParts.push(
          `[0:a]aformat=sample_rates=48000:channel_layouts=stereo,asetpts=N/SR/TB,volume=${nativeVol.toFixed(3)}[anative]`
        );
        mixInputs.push("[anative]");
      }

      // Prevent consecutive external `voice` dialogue tracks from talking over each other
      // when an actual TTS audio take runs longer than the next cue's nominal offset.
      const resolvedTrackStartSec = computeNonOverlappingTrackStartSeconds(activeAudioTracks);

      activeAudioTracks.forEach((track, idx) => {
        const inputIdx = audioInputIndices[idx]!;
        const startSec = resolvedTrackStartSec.get(idx) ?? 0;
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

        const chain: string[] = [
          "aformat=sample_rates=48000:channel_layouts=stereo",
          "asetpts=N/SR/TB",
        ];
        if (track.loop) {
          chain.push(`atrim=0:${totalDur.toFixed(3)}`, "asetpts=N/SR/TB");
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
          `${mixInputs[0]}apad=whole_dur=${totalDur.toFixed(3)},atrim=0:${totalDur.toFixed(3)},asetpts=N/SR/TB,${audioFilter}[aout]`
        );
      } else {
        filterParts.push(
          `${mixInputs.join("")}amix=inputs=${mixInputs.length}:duration=longest:dropout_transition=0:normalize=0,apad=whole_dur=${totalDur.toFixed(3)},atrim=0:${totalDur.toFixed(3)},asetpts=N/SR/TB,${audioFilter}[aout]`
        );
      }
      hasMappedAudio = true;
    } else if (includeNativeAudio) {
      filterParts.push(`[0:a]${audioFilter}[aout]`);
      hasMappedAudio = true;
    }

    args.push("-filter_complex", filterParts.join(";"), "-map", "[vout]");
    if (hasMappedAudio) {
      args.push("-map", "[aout]");
    } else {
      args.push("-an");
    }

    args.push(
      "-r",
      String(fps),
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      crf,
      "-maxrate",
      maxBitrate,
      "-bufsize",
      bufSize,
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart"
    );

    if (hasMappedAudio) {
      args.push(
        "-c:a",
        "aac",
        "-b:a",
        `${audioBitrateKbps}k`,
        "-ar",
        String(DEFAULT_ANIME_AUDIO_POSTPROCESS.sampleRateHz),
        "-ac",
        "2"
      );
    }

    if (hasDurationCap) {
      args.push("-t", totalDur.toFixed(3));
    }

    args.push(params.outputPath);

    return {
      args,
      width,
      height,
      branding,
      fontFile: resolvedFontFile,
      usesFilterComplex: true,
      encodingProfile,
      appliedEffects,
      skippedEffects,
      fallbackDisclosures,
    };
  }

  // Legacy single-stream pass-through path (zero external audio tracks & compositing off)
  const videoFilters = [...baseNormFilters, ...overlayBrandingFilters];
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
      crf,
      "-maxrate",
      maxBitrate,
      "-bufsize",
      bufSize,
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      "-c:a",
      "aac",
      "-b:a",
      `${audioBitrateKbps}k`,
      "-ar",
      String(DEFAULT_ANIME_AUDIO_POSTPROCESS.sampleRateHz),
      "-ac",
      "2",
      ...(hasDurationCap ? ["-t", totalDur.toFixed(3)] : []),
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
      crf,
      "-maxrate",
      maxBitrate,
      "-bufsize",
      bufSize,
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      ...(hasDurationCap ? ["-t", totalDur.toFixed(3)] : []),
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
    encodingProfile,
    appliedEffects: [],
    skippedEffects: [],
    fallbackDisclosures: [],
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
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_FFMPEG_ASSEMBLY_TIMEOUT_MS; // 30 min ceiling for long-form 1080p renders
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

    // Validate every input path stays inside workDir, reject duplicate clip orders, & verify clip completeness
    const sortedClips = [...request.clips].sort((a, b) => a.clipOrder - b.clipOrder);
    const seenOrders = new Set<number>();
    for (const clip of sortedClips) {
      if (seenOrders.has(clip.clipOrder)) {
        throw new ProviderError({
          provider: "ffmpeg",
          code: "VALIDATION_ERROR",
          retryable: false,
          message: `Duplicate clipOrder ${clip.clipOrder} detected in assembly input clips.`,
        });
      }
      seenOrders.add(clip.clipOrder);
    }
    if (
      typeof request.expectedClipCount === "number" &&
      request.expectedClipCount > 0 &&
      sortedClips.length < request.expectedClipCount
    ) {
      throw new ProviderError({
        provider: "ffmpeg",
        code: "TASK_NOT_READY",
        retryable: false,
        message: `Incomplete assembly input: received ${sortedClips.length}/${request.expectedClipCount} clip(s). Cannot mark incomplete render completed.`,
      });
    }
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
    if (request.subtitleLocalPath && request.includeSubtitles !== false) {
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

    const clipHasAudioForConcat = [...clipAudioFlags];
    const generatedIntermediatePaths = new Set<string>();
    const cleanupReplacedPathIfDisposable = async (replacedPath: string) => {
      const canDelete =
        request.cleanupReplacedSourceClips === true || generatedIntermediatePaths.has(replacedPath);
      if (!canDelete) return;
      if (concatReadyPaths.includes(replacedPath)) return;
      try {
        const safePath = ensurePathInsideDir(request.workDir, replacedPath);
        await fs.unlink(/*turbopackIgnore: true*/ safePath);
        generatedIntermediatePaths.delete(replacedPath);
      } catch {
        // Best-effort temp cleanup; job directory is also cleaned in finally.
      }
    };

    if (anyClipHasAudio && !allClipsHaveAudio && request.includeNativeClipAudio !== false) {
      for (let i = 0; i < concatReadyPaths.length; i += 1) {
        if (!clipHasAudioForConcat[i]) {
          const previousPath = concatReadyPaths[i]!;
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
              previousPath,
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
          clipHasAudioForConcat[i] = true;
          generatedIntermediatePaths.add(paddedPath);
          await cleanupReplacedPathIfDisposable(previousPath);
        }
      }
    }

    const effectiveHasNativeClipAudio =
      request.hasNativeClipAudio !== undefined ? request.hasNativeClipAudio : anyClipHasAudio;

    // Phase 3: Selective per-clip Anime Motion Cadence (Animate-on-Twos 12-in-24 vs Smooth 24 FPS)
    const effectiveMotionConfig: Partial<AnimeMotionConfig> = request.motionConfig ?? {
      mode: "smooth_24fps",
      targetOutputFps: request.fps || 24,
    };
    const motionPlan = buildEpisodeMotionPlan(
      sortedClips.map((c) => ({
        clipOrder: c.clipOrder,
        cameraDirection: c.cameraDirection,
        promptVisual: c.promptVisual,
        shotType: c.shotType,
        hasSpokenDialogue: c.hasSpokenDialogue,
        dialogueWordCount: c.dialogueWordCount,
        durationSeconds: c.durationSeconds,
      })),
      { ...effectiveMotionConfig, targetOutputFps: request.fps || 24 }
    );
    const clipPlans =
      request.clipMotionPlans && request.clipMotionPlans.length === sortedClips.length
        ? request.clipMotionPlans
        : motionPlan.clips;

    const allClipsUseTwos =
      clipPlans.length > 0 &&
      clipPlans.every((p) => p.treatment === "character_acting_twos_12_in_24");
    const hasMixedMotionCadence =
      !allClipsUseTwos &&
      clipPlans.some((p) => p.treatment === "character_acting_twos_12_in_24");

    // Apply 12-in-24 held cadence selectively ONLY to slow character acting clips when mixed with
    // fast camera pans / lip-sync close-ups (never blanket-reduces camera pans or speaking close-ups!)
    if (hasMixedMotionCadence) {
      const targetOutFps = Math.max(12, Math.min(60, Math.round(request.fps || 24)));
      for (let i = 0; i < concatReadyPaths.length; i += 1) {
        if (clipPlans[i]?.treatment === "character_acting_twos_12_in_24") {
          const previousPath = concatReadyPaths[i]!;
          const twosPath = ensurePathInsideDir(
            request.workDir,
            `clip-twos-${String(i + 1).padStart(4, "0")}.mp4`
          );
          await execFileAsync(
            this.binaryPath,
            [
              "-y",
              "-hide_banner",
              "-loglevel",
              "error",
              "-i",
              previousPath,
              "-vf",
              `fps=12:round=near,fps=${targetOutFps}`,
              "-c:v",
              "libx264",
              "-preset",
              "veryfast",
              "-crf",
              "18",
              "-maxrate",
              "8M",
              "-bufsize",
              "16M",
              "-pix_fmt",
              "yuv420p",
              ...(clipHasAudioForConcat[i] ? ["-c:a", "copy"] : ["-an"]),
              twosPath,
            ],
            {
              shell: false,
              timeout: 120_000,
              windowsHide: true,
            }
          );
          concatReadyPaths[i] = twosPath;
          generatedIntermediatePaths.add(twosPath);
          await cleanupReplacedPathIfDisposable(previousPath);
        }
      }
    }

    // Normalize any legacy intensity/palette in queued visualProfile payloads identically to standalone ESM worker
    const normalizedVisualProfile: ResolvedVisualProfileConfig | null = request.visualProfile
      ? {
          ...request.visualProfile,
          intensity:
            normalizeVisualIntensityId(request.visualProfile.intensity) ??
            request.visualProfile.intensity,
          entertainmentPalette:
            request.visualProfile.entertainmentPalette !== null
              ? (normalizeEntertainmentPaletteId(request.visualProfile.entertainmentPalette) ??
                  request.visualProfile.entertainmentPalette)
              : null,
        }
      : null;

    // Phase 2: Probe actual installed FFmpeg filter compatibility + prepare optional paper textures when opted in
    const availableFilters = normalizedVisualProfile?.flags.enabled
      ? await probeFfmpegAvailableFilters(this.binaryPath)
      : DEFAULT_ASSUMED_FFMPEG_FILTERS;

    let paperTextureInputPath: string | null = null;
    let paperTextureInputIsConcatLoop = false;
    if (
      normalizedVisualProfile?.flags.enabled &&
      normalizedVisualProfile.flags.paperTexture &&
      normalizedVisualProfile.params.paperTextureOpacity > 0
    ) {
      const texDir = ensurePathInsideDir(request.workDir, "paper-textures");
      const texPaths = await ensurePaperTextureAssetsInDir(texDir, {
        width: 480,
        height: 270,
      });
      if (
        normalizedVisualProfile.params.paperTextureCadence === "held_6fps" &&
        texPaths.length >= 2
      ) {
        const loopListPath = ensurePathInsideDir(request.workDir, "paper-texture-loop.txt");
        const loopLines = [
          ...texPaths.flatMap((tp) => [
            `file '${tp.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`,
            "duration 0.166667",
          ]),
          `file '${texPaths[texPaths.length - 1]!.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`,
        ];
        await fs.writeFile(loopListPath, `${loopLines.join("\n")}\n`, "utf8");
        paperTextureInputPath = loopListPath;
        paperTextureInputIsConcatLoop = true;
      } else {
        const chosenIdx = normalizedVisualProfile.params.paperTextureVariantIndex ?? 0;
        paperTextureInputPath = texPaths[chosenIdx] ?? texPaths[0] ?? null;
        paperTextureInputIsConcatLoop = false;
      }
    }

    const safeOutputPath = ensurePathInsideDir(request.workDir, request.outputPath);
    const concatListPath = ensurePathInsideDir(request.workDir, "concat-list.txt");

    const concatBody = concatReadyPaths
      .map((p) => `file '${p.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`)
      .join("\n");
    await fs.writeFile(concatListPath, `${concatBody}\n`, "utf8");

    // Probe ACTUAL clip durations via ffprobe so final 2–5s `ShaaProduction` end-branding
    // lands strictly on the real final seconds (e.g. 29.46s–32.96s on 32.96s clips, NOT 26.5s–30.0s!)
    const probedDurations = await Promise.all(
      concatReadyPaths.map((p) => probeMediaDurationSeconds(p, this.ffprobePath))
    );
    const totalDurationSeconds =
      Math.round(
        sortedClips.reduce((acc, c, idx) => {
          const actual = probedDurations[idx];
          return acc + (typeof actual === "number" && actual > 0 ? actual : c.durationSeconds);
        }, 0) * 100
      ) / 100;

    // Safe automatic trimming of non-intentional technical trailing silence BEFORE final encode
    // (strictly preserves AI Director intentional dramatic pauses!)
    const intentionalPauseWindows = request.intentionalPauseWindows ?? [];
    const shouldTrimTail = request.trimTechnicalTrailingSilence !== false;
    const expectAudioStream =
      validatedAudioTracks.length > 0 ||
      (effectiveHasNativeClipAudio && request.includeNativeClipAudio !== false);
    let effectiveDurationCapSeconds: number | null = null;
    let trailingSilenceTrimmedSeconds = 0;

    if (shouldTrimTail && expectAudioStream && totalDurationSeconds > 4.5) {
      const usingOnlyExternalAudio =
        validatedAudioTracks.length > 0 &&
        (!effectiveHasNativeClipAudio || request.includeNativeClipAudio === false);
      if (usingOnlyExternalAudio) {
        const hasLoopingAudio = validatedAudioTracks.some((t) => Boolean(t.loop));
        const nonLoopingTracks = hasLoopingAudio
          ? []
          : validatedAudioTracks.filter((t) => !t.loop);
        if (nonLoopingTracks.length > 0) {
          const probedTracks = await Promise.all(
            nonLoopingTracks.map(async (t) => {
              const probed = await probeMediaDurationSeconds(t.localPath, this.ffprobePath);
              const dur =
                typeof probed === "number" && probed > 0
                  ? probed
                  : typeof t.durationSeconds === "number" && t.durationSeconds > 0
                    ? t.durationSeconds
                    : 0;
              return { ...t, durationSeconds: dur };
            })
          );
          const scheduledStarts = computeNonOverlappingTrackStartSeconds(probedTracks);
          const trackDurs = probedTracks.map((t, idx) =>
            t.durationSeconds > 0 ? (scheduledStarts.get(idx) ?? 0) + t.durationSeconds : 0
          );
          const lastAudibleEnd = Math.max(0, ...trackDurs);
          if (lastAudibleEnd >= 1.0 && totalDurationSeconds - lastAudibleEnd >= 0.75) {
            const tailReport = classifyAudioSilenceGaps({
              silenceEvents: [
                {
                  startSec: lastAudibleEnd,
                  endSec: totalDurationSeconds,
                  durationSec: totalDurationSeconds - lastAudibleEnd,
                  reachesEof: true,
                },
              ],
              totalDurationSec: totalDurationSeconds,
              intentionalPauseWindows,
            });
            if (
              tailReport.recommendedSafeTrimDurationSec !== null &&
              tailReport.recommendedSafeTrimDurationSec >= 4 &&
              tailReport.recommendedSafeTrimDurationSec < totalDurationSeconds - 0.25
            ) {
              effectiveDurationCapSeconds = tailReport.recommendedSafeTrimDurationSec;
              trailingSilenceTrimmedSeconds =
                Math.round((totalDurationSeconds - effectiveDurationCapSeconds) * 1000) / 1000;
            }
          }
        }
      } else if (validatedAudioTracks.length === 0 && effectiveHasNativeClipAudio) {
        const preProbe = await probeAudioSilencesWithFfmpeg({
          inputPath: concatListPath,
          isConcatList: true,
          totalDurationSec: totalDurationSeconds,
          ffmpegBinary: this.binaryPath,
          noiseDb: -30,
          minDurationSec: 0.35,
        });
        if (preProbe.ok && preProbe.events.length > 0) {
          const tailReport = classifyAudioSilenceGaps({
            silenceEvents: preProbe.events,
            totalDurationSec: totalDurationSeconds,
            intentionalPauseWindows,
          });
          if (
            tailReport.recommendedSafeTrimDurationSec !== null &&
            tailReport.recommendedSafeTrimDurationSec >= 4 &&
            tailReport.recommendedSafeTrimDurationSec < totalDurationSeconds - 0.25
          ) {
            effectiveDurationCapSeconds = tailReport.recommendedSafeTrimDurationSec;
            trailingSilenceTrimmedSeconds =
              Math.round((totalDurationSeconds - effectiveDurationCapSeconds) * 1000) / 1000;
          }
        }
      }
    }

    const effectivePlannedDurationSeconds =
      effectiveDurationCapSeconds ?? totalDurationSeconds;

    const built = buildFfmpegAssemblyArgs({
      concatListPath,
      outputPath: safeOutputPath,
      includeSubtitles: request.includeSubtitles ?? Boolean(safeSubtitlePath),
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
      effectiveDurationCapSeconds,
      targetLufs: request.targetLufs,
      fontFile: request.fontFile !== undefined ? request.fontFile : this.fontFile,
      branding: request.branding,
      visualProfile: normalizedVisualProfile,
      applyGlobalAnimateOnTwos: allClipsUseTwos,
      availableFilters,
      paperTextureInputPath,
      paperTextureInputIsConcatLoop,
    });
    const { args, width, height } = built;

    await request.onProgress?.(40, "running_local_ffmpeg");

    const ramMonitor = startRenderRamMonitor({
      intervalMs: 15_000,
    });
    let ramMonitorSummary: RenderRamMonitorSummary;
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
    } finally {
      ramMonitorSummary = ramMonitor.stop();
    }

    const outChecked = await validateLocalMediaFile(request.workDir, safeOutputPath);

    // Mandatory post-render ffprobe verification (Section 11.2 + End-to-End Duration Validation):
    // NEVER treat FFmpeg exit code 0 as success without verifying actual streams, codec, dimensions, FPS, duration & sync!
    const outputVerification = await verifyAssembledVideoOutputWithFfprobe({
      outputPath: outChecked.resolvedPath,
      expectedWidth: width,
      expectedHeight: height,
      expectedFps: Math.max(1, Math.min(60, Math.round(request.fps || 24))),
      expectedMinDurationSeconds: Math.max(0.5, effectivePlannedDurationSeconds * 0.85),
      expectedMaxDurationSeconds: Math.max(
        effectivePlannedDurationSeconds + 2.5,
        effectivePlannedDurationSeconds * 1.15
      ),
      expectAudioStream,
      ffprobeBinary: this.ffprobePath,
    });

    if (!outputVerification.verified) {
      throw new ProviderError({
        provider: "ffmpeg",
        code: "TASK_FAILED",
        retryable: true,
        message: `Assembled output failed ffprobe verification: ${outputVerification.issues.join("; ")}`,
      });
    }

    const durationValidation = validateAssembledOutputDuration({
      requestedDurationSeconds:
        trailingSilenceTrimmedSeconds > 0
          ? effectivePlannedDurationSeconds
          : typeof request.requestedTargetDurationSeconds === "number" &&
              request.requestedTargetDurationSeconds > 0
            ? request.requestedTargetDurationSeconds
            : effectivePlannedDurationSeconds,
      plannedDurationSeconds: effectivePlannedDurationSeconds,
      actualDurationSeconds: outputVerification.durationSeconds,
      expectedClipCount: request.expectedClipCount ?? sortedClips.length,
      assembledClipCount: sortedClips.length,
      requestedVideoCount: request.requestedVideoCount ?? 1,
    });

    if (!durationValidation.passed) {
      throw new ProviderError({
        provider: "ffmpeg",
        code: "TASK_FAILED",
        retryable: true,
        message: `Assembled output failed duration validation: ${durationValidation.issues.join("; ")}`,
      });
    }

    // Measurable Motion, Freeze-Frame, and 3-Category Silence Quality Gate (non-destructive)
    const qualityGate = await runMeasurableVideoQualityGate({
      outputPath: outChecked.resolvedPath,
      ffmpegBinary: this.binaryPath,
      width: outputVerification.width,
      height: outputVerification.height,
      fps: outputVerification.fps,
      videoDurationSeconds: outputVerification.durationSeconds,
      audioDurationSeconds: outputVerification.audioDurationSeconds,
      avSyncDriftSeconds: outputVerification.audioSyncDriftSeconds,
      hasAudioStream: outputVerification.hasAudioStream,
      audioMode: request.audioMode ?? (validatedAudioTracks.length > 0 ? "voice_bible_tts_mix" : "minimax_h3_native"),
      motionMode: motionPlan.config.mode,
      intentionalPauseWindows,
      trailingSilenceTrimmedSeconds,
    });

    const sha256Checksum = await computeFileSha256Stream(outChecked.resolvedPath);
    const shouldBufferInMemory =
      request.omitOutputBytesInMemory === true
        ? false
        : request.omitOutputBytesInMemory === false
          ? true
          : outChecked.sizeBytes <= STREAM_OUTPUT_BUFFER_THRESHOLD_BYTES;
    const outputBytes = shouldBufferInMemory
      ? new Uint8Array(await fs.readFile(/*turbopackIgnore: true*/ outChecked.resolvedPath))
      : new Uint8Array(0);
    const renderDurationMs = Math.max(1, Date.now() - started);
    const secondsPerVideoMinute =
      Math.round(((renderDurationMs / 1000) / Math.max(1, totalDurationSeconds)) * 60 * 100) / 100;

    const compositingReport: AssemblyCompositingReport = {
      profile: normalizedVisualProfile?.flags.enabled
        ? normalizedVisualProfile.profile
        : "passthrough",
      intensity: normalizedVisualProfile?.flags.enabled
        ? normalizedVisualProfile.intensity
        : "none",
      entertainmentPalette: normalizedVisualProfile?.entertainmentPalette ?? null,
      appliedEffects: built.appliedEffects,
      skippedEffects: built.skippedEffects,
      fallbackDisclosures: built.fallbackDisclosures,
      motionSummary: {
        mode: motionPlan.config.mode,
        twosClipCount: clipPlans.filter(
          (p) => p.treatment === "character_acting_twos_12_in_24"
        ).length,
        smoothClipCount: clipPlans.filter(
          (p) => p.treatment === "camera_smooth_24fps"
        ).length,
        lipSyncProtectedCount: clipPlans.filter(
          (p) => p.treatment === "lip_sync_protected_24fps"
        ).length,
      },
    };

    await request.onProgress?.(90, "ffmpeg_output_verified");

    const finalReportedDuration =
      typeof outputVerification.durationSeconds === "number" &&
      outputVerification.durationSeconds > 0
        ? Math.round(outputVerification.durationSeconds * 100) / 100
        : totalDurationSeconds;

    return {
      engine: "local_ffmpeg",
      realFfmpegExecuted: true,
      outputPath: outChecked.resolvedPath,
      outputBytes,
      outputBufferedInMemory: shouldBufferInMemory,
      fileSizeBytes: outChecked.sizeBytes,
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
      totalDurationSeconds: finalReportedDuration,
      brandingApplied: true,
      ffmpegArgs: args,
      durationMs: renderDurationMs,
      encodingProfile: built.encodingProfile,
      compositingReport,
      outputVerification,
      durationValidation,
      trailingSilenceTrimmedSeconds,
      qualityGate,
      performanceMetrics: {
        renderDurationMs,
        secondsPerVideoMinute,
        outputSizeBytes: outChecked.sizeBytes,
        inputTotalBytes: totalInputBytes,
        ramMonitor: ramMonitorSummary,
      },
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
    if (request.subtitleLocalPath && request.includeSubtitles !== false) {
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
