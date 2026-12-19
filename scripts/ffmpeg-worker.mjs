#!/usr/bin/env node
/**
 * SHAA Productions — Executable Standalone Local Modular FFmpeg Worker (Phase 4)
 *
 * Runs strictly on the owner's local computer, Docker container, or dedicated VPS —
 * NEVER inside Vercel Serverless Functions!
 *
 * Usage:
 *   node scripts/ffmpeg-worker.mjs --check          # Checks FFmpeg binary & fail-closed Supabase guard ($0.00)
 *   node scripts/ffmpeg-worker.mjs --once           # Claims & processes at most 1 queued assembly job
 *   node scripts/ffmpeg-worker.mjs --poll=10        # Polls every 10s with lease locking & heartbeat
 *   node scripts/ffmpeg-worker.mjs --mock-self-test # Runs local in-memory runtime self-test ($0.00)
 *
 * Optional flags:
 *   --env-file=<path>    Load explicit env file ONLY (strictly disables .env.local fallback)
 *   --worker-id=<id>     Custom worker identifier
 *   --temp-dir=<path>    Base temporary directory for job workspaces
 *   --lease-sec=<sec>    Lease duration in seconds (default: 300, range: 30..1800)
 *
 * Fail-Closed Target Guards (enforced on --check, --once, --poll before any DB client init):
 *   - EXPECTED_SUPABASE_PROJECT_REF   : Required explicit target project ref (prevents silent Production fallback)
 *   - FORBIDDEN_SUPABASE_PROJECT_REF  : Comma/whitespace-separated denied project ref(s) (always wins)
 *
 * Security:
 *   - Exclusively invokes `child_process.execFile("ffmpeg", args, { shell: false })`.
 *   - Strict path-traversal & symlink blocking (`ensureSafeChildPath`, `validateLocalFile`).
 *   - Strict file-size cap (512 MB/file) & temp workspace cap (2 GB/job).
 *   - Private Supabase Storage buckets only (`clips`, `subtitles`, `exports`).
 *   - Optimistic compare-and-swap lease locking on `public.production_jobs` + stale-lease recovery.
 *   - Sanitizes secrets from logs & error messages; NEVER calls paid video/voice APIs.
 */

import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  buildModularCompositingFilterGraph,
  classifyClipMotionCadence,
  DEFAULT_ASSUMED_FFMPEG_FILTERS,
  ensurePaperTextureAssetsInDir,
  normalizeVisualProfileConfig,
  probeFfmpegAvailableFilters,
  verifyAssembledVideoOutputWithFfprobe,
} from "./lib/anime-compositing.mjs";
import {
  TUS_CHUNK_SIZE_BYTES,
  TUS_RESUMABLE_THRESHOLD_BYTES,
  uploadFileViaTusResumable,
} from "./lib/tus-upload.mjs";
import {
  classifyAudioSilenceGaps,
  probeAudioSilencesWithFfmpeg,
  runMeasurableVideoQualityGate,
} from "./lib/video-quality-gate.mjs";

const execFileAsync = promisify(execFile);

export const MAX_FILE_BYTES = 512 * 1024 * 1024; // 512 MB per media file
export const MAX_TEMP_DIR_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB per job temp workspace
export const MAX_SUBTITLE_BYTES = 16 * 1024 * 1024; // 16 MB per .ass file
export const LONG_FORM_VBV_THRESHOLD_SECONDS = 300; // > 5 min switches to long-form YouTube VBV
export const STREAM_OUTPUT_BUFFER_THRESHOLD_BYTES = 64 * 1024 * 1024; // 64 MB RAM-buffer ceiling
export const DEFAULT_LEASE_SECONDS = 300;
export const DEFAULT_POLL_SECONDS = 10;
export const DEFAULT_SHUTDOWN_GRACE_SECONDS = 25;
export const DEFAULT_FFMPEG_TIMEOUT_MS = 30 * 60 * 1000; // 30 min ceiling for 10-min 1080p renders
export const DEFAULT_LOCAL_EXPORTS_DIR = path.join(os.homedir(), "Downloads", "ShaaProduction");
const PROTECTED_CLOUD_CLEANUP_BUCKETS = new Set(["mascots", "references"]);
const CLEANABLE_TEMP_CLOUD_BUCKETS = new Set(["clips", "audio", "subtitles"]);
const LONG_FORM_SAFE_TARGET_BUDGET_MIB = 460; // Leaves 52 MiB margin under 512 MiB MAX_FILE_BYTES

/**
 * Builds a clean, collision-safe, human-readable filename for direct local exports
 * (e.g. `mitologi-yunani-episode-final-1080p-d2402847.mp4`).
 */
export function buildCleanLocalExportFileName({
  title = "",
  jobType = "video_assembly",
  exportResolution = "1080p",
  runId = "",
  jobId = "",
} = {}) {
  const slug =
    String(title ?? "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\x00-\x7F]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "shaa-anime";
  const kind = jobType === "teaser_assembly" ? "teaser-30s" : "episode-final";
  const res = exportResolution === "720p" ? "720p" : "1080p";
  const shortId =
    String(runId || jobId || "export")
      .replace(/[^a-zA-Z0-9]/g, "")
      .slice(0, 8) || "export";
  return `${slug}-${kind}-${res}-${shortId}.mp4`;
}

/**
 * Duration-aware H.264 VBV + AAC audio profile — 100% parity with
 * `resolveFfmpegEncodingProfile` in `src/lib/worker/ffmpeg-assembler.ts`.
 */
export function resolveFfmpegEncodingProfile({ exportResolution = "1080p", totalDurationSeconds = 4 } = {}) {
  const dur = Math.max(1, Number.isFinite(Number(totalDurationSeconds)) ? Number(totalDurationSeconds) : 4);
  const budgetKbits = (LONG_FORM_SAFE_TARGET_BUDGET_MIB * 1024 * 1024 * 8) / 1000;

  if (exportResolution === "720p") {
    if (dur <= LONG_FORM_VBV_THRESHOLD_SECONDS) {
      return {
        tier: "standard_720p",
        crf: "18",
        maxBitrate: "5M",
        bufSize: "10M",
        maxVideoBitrateKbps: 5000,
        audioBitrateKbps: 192,
        estimatedMaxOutputBytes: Math.round((((5000 + 192) * 1000) / 8) * dur),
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
      audioBitrateKbps: 192,
      estimatedMaxOutputBytes: Math.round((((8000 + 192) * 1000) / 8) * dur),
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
 * Computes SHA-256 hex digest using 1 MB streaming chunks (constant ~2 MB RAM even for 500 MB MP4).
 */
export async function computeFileSha256Stream(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

const MIB = 1024 * 1024;
const GIB = 1024 * 1024 * 1024;

/**
 * Pre-job RAM & temporary disk safety preflight calibrated against real 5-min & 10-min
 * 1080p @ 24 FPS benchmarks. 100% parity with `checkWorkerResourcePreflight` in TypeScript.
 */
export async function checkWorkerResourcePreflight({
  targetDir,
  estimatedDurationSeconds = 60,
  exportResolution = "1080p",
  freeMemBytes,
  totalMemBytes,
  freeDiskBytes,
} = {}) {
  const dur = Math.max(
    1,
    Number.isFinite(Number(estimatedDurationSeconds)) ? Number(estimatedDurationSeconds) : 60
  );
  const res = exportResolution === "720p" ? "720p" : "1080p";
  const isLongForm1080p = res === "1080p" && dur > LONG_FORM_VBV_THRESHOLD_SECONDS;

  const minFreeRamBytes = isLongForm1080p ? 768 * MIB : 512 * MIB;
  const warnFreeRamBytes = isLongForm1080p ? 1536 * MIB : 1024 * MIB;
  const minFreeDiskBytes = isLongForm1080p ? Math.round(2.2 * GIB) : 1 * GIB;
  const warnFreeDiskBytes = isLongForm1080p ? Math.round(3.5 * GIB) : Math.round(2.5 * GIB);

  const actualFreeMem =
    typeof freeMemBytes === "number" && Number.isFinite(freeMemBytes)
      ? Math.max(0, freeMemBytes)
      : os.freemem();
  const actualTotalMem =
    typeof totalMemBytes === "number" && Number.isFinite(totalMemBytes)
      ? Math.max(0, totalMemBytes)
      : os.totalmem();

  let actualFreeDisk =
    typeof freeDiskBytes === "number" && Number.isFinite(freeDiskBytes)
      ? Math.max(0, freeDiskBytes)
      : null;

  if (actualFreeDisk === null && targetDir) {
    try {
      await fsp.mkdir(targetDir, { recursive: true });
      const stat = await fsp.statfs(targetDir);
      actualFreeDisk = Number(stat.bavail) * Number(stat.bsize);
    } catch {
      actualFreeDisk = null;
    }
  }

  const warnings = [];
  const blockers = [];
  const freeRamMb = Math.round(actualFreeMem / MIB);
  const freeDiskGb =
    actualFreeDisk !== null ? Math.round((actualFreeDisk / GIB) * 100) / 100 : null;

  if (actualFreeMem < minFreeRamBytes) {
    blockers.push(
      `RAM bebas terlalu rendah (${freeRamMb} MB < minimum ${Math.round(minFreeRamBytes / MIB)} MB untuk render ${isLongForm1080p ? "1080p long-form" : res}). Tutup aplikasi berat lain sebelum melanjutkan.`
    );
  } else if (actualFreeMem < warnFreeRamBytes) {
    warnings.push(
      `Peringatan RAM ketat (${freeRamMb} MB bebas; disarankan >= ${Math.round(warnFreeRamBytes / MIB)} MB untuk render ${isLongForm1080p ? "1080p 10 menit" : res}). Pastikan concurrency=1 dan tutup tab browser berat.`
    );
  }

  if (actualFreeDisk === null) {
    warnings.push(
      "Kapasitas disk sementara tidak dapat diverifikasi oleh statfs; pastikan tersedia minimal 3.5 GB ruang kosong pada drive TEMP."
    );
  } else if (actualFreeDisk < minFreeDiskBytes) {
    blockers.push(
      `Ruang disk TEMP terlalu rendah (${freeDiskGb} GB < minimum ${(minFreeDiskBytes / GIB).toFixed(1)} GB). Kosongkan ruang disk sebelum memulai render.`
    );
  } else if (actualFreeDisk < warnFreeDiskBytes) {
    warnings.push(
      `Peringatan disk TEMP ketat (${freeDiskGb} GB bebas; disarankan >= ${(warnFreeDiskBytes / GIB).toFixed(1)} GB untuk klip + intermediate + output 10 menit).`
    );
  }

  return {
    ok: blockers.length === 0,
    isLongForm1080p,
    freeMemBytes: actualFreeMem,
    totalMemBytes: actualTotalMem,
    freeDiskBytes: actualFreeDisk,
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
 * 100% parity with `startRenderRamMonitor` in `src/lib/worker/ffmpeg-assembler.ts`.
 */
export function startRenderRamMonitor({
  intervalMs = 15_000,
  warnFreeRamBytes = DEFAULT_RENDER_RAM_WARN_BYTES,
  criticalFreeRamBytes = DEFAULT_RENDER_RAM_CRITICAL_BYTES,
  getFreeMemBytes = () => os.freemem(),
  getTotalMemBytes = () => os.totalmem(),
  onWarning,
} = {}) {
  const safeIntervalMs = Math.max(50, intervalMs);
  const totalMem = Math.max(1, getTotalMemBytes());
  let sampleCount = 0;
  let minFreeMemBytes = Number.POSITIVE_INFINITY;
  let peakUsedMemBytes = 0;
  let warningCount = 0;
  let criticalCount = 0;
  const warnings = [];

  const sampleNow = () => {
    const free = Math.max(0, getFreeMemBytes());
    const used = Math.max(0, totalMem - free);
    sampleCount += 1;
    if (free < minFreeMemBytes) minFreeMemBytes = free;
    if (used > peakUsedMemBytes) peakUsedMemBytes = used;

    const freeMb = Math.round(free / MIB);
    if (free < criticalFreeRamBytes) {
      criticalCount += 1;
      const msg = `Peringatan KRITIS RAM saat render berlangsung (${freeMb} MB bebas < ${Math.round(criticalFreeRamBytes / MIB)} MB). Segera tutup aplikasi berat lain agar FFmpeg tidak OOM.`;
      if (warnings.length < 10) warnings.push(msg);
      onWarning?.(msg, "critical");
    } else if (free < warnFreeRamBytes) {
      warningCount += 1;
      const msg = `Peringatan RAM menipis saat render berlangsung (${freeMb} MB bebas < ${Math.round(warnFreeRamBytes / MIB)} MB). Hindari membuka aplikasi berat hingga render selesai.`;
      if (warnings.length < 10) warnings.push(msg);
      onWarning?.(msg, "warn");
    }
  };

  sampleNow();
  const timer = setInterval(sampleNow, safeIntervalMs);
  timer.unref?.();

  let stopped = false;
  return {
    sampleNow,
    stop() {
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
export const WINDOWS_INSTALL_HINT =
  "FFmpeg belum terpasang di PATH Windows (atau atur FFMPEG_PATH di .env.local). Pasang secara manual: `winget install Gyan.FFmpeg` (lalu buka terminal baru) dan cek dengan `ffmpeg -version`. Panduan: docs/FFMPEG_WORKER_SETUP.md.";

const ALLOWED_AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".aac", ".m4a", ".ogg", ".flac"]);

function sanitizeExecutableOrFontPath(raw) {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/^['"]|['"]$/g, "").trim();
  if (!cleaned || /[\x00-\x1f\x7f]/.test(cleaned)) return null;
  return cleaned;
}

export function resolveFfmpegBinaryPath(explicitBinaryPath, env = process.env) {
  const fromArg = sanitizeExecutableOrFontPath(explicitBinaryPath);
  if (fromArg) return fromArg;
  const fromEnv = sanitizeExecutableOrFontPath(env?.FFMPEG_PATH);
  if (fromEnv) return fromEnv;
  return "ffmpeg";
}

export function resolveFfprobeBinaryPath(
  ffmpegBinaryPath,
  env = process.env,
  fileExists = fs.existsSync
) {
  const resolved = resolveFfmpegBinaryPath(ffmpegBinaryPath, env);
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

export function resolveFfmpegFontFile({
  explicitFontFile,
  env = process.env,
  platform = process.platform,
  fileExists = fs.existsSync,
} = {}) {
  if (explicitFontFile === null) return null;
  const fromArg = sanitizeExecutableOrFontPath(explicitFontFile);
  if (fromArg) return fromArg;

  const fromEnv = sanitizeExecutableOrFontPath(env?.FFMPEG_FONT_FILE);
  if (fromEnv && fileExists(fromEnv)) return fromEnv;

  const candidates = [];
  if (platform === "win32") {
    const winDir = sanitizeExecutableOrFontPath(env?.WINDIR) || "C:\\Windows";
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
    if (fileExists(candidate)) return candidate;
  }
  return null;
}

export function defaultVolumeForAudioTrackKind(kind) {
  if (kind === "bgm" || kind === "music") return 0.28;
  if (kind === "ambient") return 0.22;
  if (kind === "sfx") return 0.85;
  return 1.0;
}

function resolveSafeAudioExtension(storagePath) {
  const ext = path.extname(String(storagePath ?? "")).toLowerCase();
  return ALLOWED_AUDIO_EXTENSIONS.has(ext) ? ext : ".mp3";
}

export async function probeMediaDurationSeconds(mediaPath, ffprobeBinary = "ffprobe") {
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
      { shell: false, timeout: 10_000, windowsHide: true }
    );
    const parsed = Number.parseFloat((stdout || "").trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export async function probeMediaHasAudioStream(mediaPath, ffprobeBinary = "ffprobe") {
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
      { shell: false, timeout: 10_000, windowsHide: true }
    );
    return (stdout || "").trim().length > 0;
  } catch {
    return true;
  }
}

/**
 * Redacts API keys, JWTs, bearer tokens, and Supabase secret keys before logging/storing.
 */
export function sanitizeSecrets(input) {
  const str = typeof input === "string" ? input : String(input ?? "");
  return str
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]")
    .replace(
      /\b(sk|sb_secret|sb_publishable|sbp|kios_live|kios_test)_[A-Za-z0-9._-]{8,}\b/g,
      "$1_[REDACTED]"
    )
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}\b/g, "[JWT_REDACTED]")
    .replace(/([?&](?:token|key|apikey|api_key|secret|signature)=)[^&\s]+/gi, "$1[REDACTED]");
}

const SUPABASE_PROJECT_REF_REGEX = /^[a-z0-9][a-z0-9-]{3,62}$/;
const ALLOWED_SUPABASE_HOST_SUFFIXES = new Set([
  "supabase.co",
  "supabase.in",
  "supabase.net",
]);

/**
 * Masks a Supabase project reference (e.g. `abcd1234567890wxyz` -> `abcd****wxyz`).
 * Never exposes the full ref, URL, or credentials.
 */
export function maskSupabaseProjectRef(rawRef) {
  const ref = typeof rawRef === "string" ? rawRef.trim().toLowerCase() : "";
  if (!ref) return "(none)";
  if (ref.length <= 4) return "****";
  if (ref.length <= 8) return `${ref.slice(0, 2)}****${ref.slice(-2)}`;
  return `${ref.slice(0, 4)}****${ref.slice(-4)}`;
}

/**
 * Extracts and validates the Supabase project reference from a hosted `SUPABASE_URL`.
 * Rejects empty, non-HTTPS, or non-Supabase URLs (fail-closed).
 */
export function extractSupabaseProjectRef(rawUrl) {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) {
    return {
      ok: false,
      code: "MISSING_SUPABASE_URL",
      normalizedUrl: null,
      projectRef: null,
      maskedRef: "(none)",
      hostSuffix: null,
    };
  }

  const normalized = trimmed.replace(/\/rest\/v1\/?$/i, "").replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    return {
      ok: false,
      code: "INVALID_SUPABASE_URL",
      normalizedUrl: null,
      projectRef: null,
      maskedRef: "(invalid)",
      hostSuffix: null,
    };
  }

  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      code: "INVALID_SUPABASE_URL",
      normalizedUrl: null,
      projectRef: null,
      maskedRef: "(invalid)",
      hostSuffix: null,
    };
  }

  const parts = parsed.hostname.toLowerCase().split(".");
  const candidateRef = parts[0] ?? "";
  const suffix = parts.slice(1).join(".");
  if (
    parts.length < 3 ||
    !ALLOWED_SUPABASE_HOST_SUFFIXES.has(suffix) ||
    !SUPABASE_PROJECT_REF_REGEX.test(candidateRef)
  ) {
    return {
      ok: false,
      code: "INVALID_SUPABASE_URL",
      normalizedUrl: null,
      projectRef: null,
      maskedRef: "(invalid)",
      hostSuffix: null,
    };
  }

  return {
    ok: true,
    code: "OK",
    normalizedUrl: parsed.origin,
    projectRef: candidateRef,
    maskedRef: maskSupabaseProjectRef(candidateRef),
    hostSuffix: `.${suffix}`,
  };
}

function normalizeProjectRefToken(rawToken, { allowUrl = false } = {}) {
  const trimmed = typeof rawToken === "string" ? rawToken.trim() : "";
  if (!trimmed) return null;
  if (allowUrl && /^https?:\/\//i.test(trimmed)) {
    const extracted = extractSupabaseProjectRef(trimmed);
    return extracted.ok ? extracted.projectRef : null;
  }
  const lower = trimmed.toLowerCase();
  if (!SUPABASE_PROJECT_REF_REGEX.test(lower)) return null;
  return lower;
}

/**
 * Parses `FORBIDDEN_SUPABASE_PROJECT_REF` (single ref or comma/semicolon/whitespace list).
 * Accepts either plain project refs or full Supabase HTTPS URLs so blocking cannot be bypassed.
 */
export function parseForbiddenProjectRefs(rawValue) {
  const text = typeof rawValue === "string" ? rawValue.trim() : "";
  if (!text) return { refs: [], invalidTokens: [] };

  const seen = new Set();
  const invalidTokens = [];
  for (const token of text.split(/[\s,;]+/)) {
    const cleaned = token.trim();
    if (!cleaned) continue;
    const normalized = normalizeProjectRefToken(cleaned, { allowUrl: true });
    if (!normalized) {
      invalidTokens.push(maskSupabaseProjectRef(cleaned));
    } else {
      seen.add(normalized);
    }
  }

  return { refs: [...seen], invalidTokens };
}

/**
 * Fail-closed target Supabase guard evaluated BEFORE initializing any Supabase client,
 * queue adapter, or Storage adapter on `--check`, `--once`, and `--poll`.
 *
 * Guarantees:
 *   1. Valid HTTPS hosted `SUPABASE_URL` must be present.
 *   2. `FORBIDDEN_SUPABASE_PROJECT_REF` always wins — even if `EXPECTED_SUPABASE_PROJECT_REF`
 *      matches the forbidden ref (prevents accidental Production access).
 *   3. `EXPECTED_SUPABASE_PROJECT_REF` is mandatory and must exactly match the target ref
 *      (eliminates silent fallback to `.env.local` / Production).
 *   4. Only masked project references (`xxxx****yyyy`) are ever returned in messages/metadata.
 */
export function validateSupabaseTargetGuard(env = process.env) {
  const hasSecretKey = Boolean(
    typeof env?.SUPABASE_SECRET_KEY === "string" && env.SUPABASE_SECRET_KEY.trim().length > 0
  );
  const extracted = extractSupabaseProjectRef(env?.SUPABASE_URL);
  const forbidden = parseForbiddenProjectRefs(env?.FORBIDDEN_SUPABASE_PROJECT_REF);

  const rawExpected =
    typeof env?.EXPECTED_SUPABASE_PROJECT_REF === "string"
      ? env.EXPECTED_SUPABASE_PROJECT_REF.trim()
      : "";
  const normalizedExpected = rawExpected
    ? normalizeProjectRefToken(rawExpected, { allowUrl: false })
    : null;
  const maskedExpectedRef = rawExpected
    ? normalizedExpected
      ? maskSupabaseProjectRef(normalizedExpected)
      : "(invalid)"
    : null;

  if (!extracted.ok) {
    return {
      ok: false,
      code: extracted.code,
      normalizedUrl: null,
      maskedActualRef: extracted.maskedRef,
      maskedExpectedRef,
      forbiddenConfiguredCount: forbidden.refs.length,
      hasSecretKey,
      message:
        extracted.code === "MISSING_SUPABASE_URL"
          ? "DITOLAK (fail-closed): SUPABASE_URL belum tersedia. Worker tidak akan melakukan fallback diam-diam ke Production."
          : "DITOLAK (fail-closed): SUPABASE_URL tidak valid (harus HTTPS proyek Supabase yang valid).",
    };
  }

  if (forbidden.invalidTokens.length > 0) {
    return {
      ok: false,
      code: "INVALID_FORBIDDEN_PROJECT_REF",
      normalizedUrl: null,
      maskedActualRef: extracted.maskedRef,
      maskedExpectedRef,
      forbiddenConfiguredCount: forbidden.refs.length,
      hasSecretKey,
      message:
        "DITOLAK (fail-closed): FORBIDDEN_SUPABASE_PROJECT_REF mengandung format project ref tidak valid; perbaiki sebelum menjalankan worker.",
    };
  }

  if (forbidden.refs.includes(extracted.projectRef)) {
    return {
      ok: false,
      code: "FORBIDDEN_SUPABASE_PROJECT",
      normalizedUrl: null,
      maskedActualRef: extracted.maskedRef,
      maskedExpectedRef,
      forbiddenConfiguredCount: forbidden.refs.length,
      hasSecretKey,
      message: `DITOLAK (fail-closed): target Supabase (${extracted.maskedRef}) termasuk dalam FORBIDDEN_SUPABASE_PROJECT_REF. Koneksi diblokir sebelum inisialisasi queue adapter.`,
    };
  }

  if (!rawExpected) {
    return {
      ok: false,
      code: "MISSING_EXPECTED_PROJECT_REF",
      normalizedUrl: null,
      maskedActualRef: extracted.maskedRef,
      maskedExpectedRef: null,
      forbiddenConfiguredCount: forbidden.refs.length,
      hasSecretKey,
      message: `DITOLAK (fail-closed): EXPECTED_SUPABASE_PROJECT_REF kosong atau tidak tersedia (target terdeteksi: ${extracted.maskedRef}). Tetapkan EXPECTED_SUPABASE_PROJECT_REF secara eksplisit untuk mencegah koneksi diam-diam ke Production.`,
    };
  }

  if (!normalizedExpected) {
    return {
      ok: false,
      code: "INVALID_EXPECTED_PROJECT_REF",
      normalizedUrl: null,
      maskedActualRef: extracted.maskedRef,
      maskedExpectedRef: "(invalid)",
      forbiddenConfiguredCount: forbidden.refs.length,
      hasSecretKey,
      message:
        "DITOLAK (fail-closed): format EXPECTED_SUPABASE_PROJECT_REF tidak valid (gunakan project ref alfanumerik 4–63 karakter tanpa URL).",
    };
  }

  if (forbidden.refs.includes(normalizedExpected)) {
    return {
      ok: false,
      code: "FORBIDDEN_SUPABASE_PROJECT",
      normalizedUrl: null,
      maskedActualRef: extracted.maskedRef,
      maskedExpectedRef,
      forbiddenConfiguredCount: forbidden.refs.length,
      hasSecretKey,
      message: `DITOLAK (fail-closed): EXPECTED_SUPABASE_PROJECT_REF (${maskedExpectedRef}) tercantum dalam FORBIDDEN_SUPABASE_PROJECT_REF.`,
    };
  }

  if (extracted.projectRef !== normalizedExpected) {
    return {
      ok: false,
      code: "SUPABASE_PROJECT_REF_MISMATCH",
      normalizedUrl: null,
      maskedActualRef: extracted.maskedRef,
      maskedExpectedRef,
      forbiddenConfiguredCount: forbidden.refs.length,
      hasSecretKey,
      message: `DITOLAK (fail-closed): target Supabase (${extracted.maskedRef}) tidak cocok dengan EXPECTED_SUPABASE_PROJECT_REF (${maskedExpectedRef}).`,
    };
  }

  return {
    ok: true,
    code: "OK",
    normalizedUrl: extracted.normalizedUrl,
    maskedActualRef: extracted.maskedRef,
    maskedExpectedRef,
    forbiddenConfiguredCount: forbidden.refs.length,
    hasSecretKey,
    message: `Target Supabase terverifikasi (${extracted.maskedRef} === expected ${maskedExpectedRef}).`,
  };
}

/**
 * Parses `.env`-formatted text into key/value pairs without mutating `process.env`.
 */
export function parseEnvContent(raw) {
  const entries = {};
  for (const line of String(raw ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const withoutExport = trimmed.startsWith("export ")
      ? trimmed.slice("export ".length).trim()
      : trimmed;
    const eq = withoutExport.indexOf("=");
    if (eq <= 0) continue;
    const key = withoutExport.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = withoutExport.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    entries[key] = val;
  }
  return entries;
}

/**
 * Loads `.env.local` server-side values without overwriting already-exported env vars.
 */
export function loadEnvLocal(rootDir, targetEnv = process.env) {
  const envPath = path.join(rootDir, ".env.local");
  if (!fs.existsSync(envPath)) {
    return { loaded: false, filePath: envPath, keysLoaded: [] };
  }
  const parsed = parseEnvContent(fs.readFileSync(envPath, "utf8"));
  const keysLoaded = [];
  for (const [key, val] of Object.entries(parsed)) {
    if (!(key in targetEnv)) {
      targetEnv[key] = val;
      keysLoaded.push(key);
    }
  }
  return { loaded: true, filePath: envPath, keysLoaded };
}

/**
 * Detects whether Node.js itself was invoked with `--env-file` / `--env-file-if-exists`
 * (before the script path), so `.env.local` fallback is strictly blocked in that case too.
 */
export function hasNodeExecEnvFileFlag(execArgv = process.execArgv) {
  if (!Array.isArray(execArgv)) return false;
  return execArgv.some(
    (arg) =>
      arg === "--env-file" ||
      arg.startsWith("--env-file=") ||
      arg === "--env-file-if-exists" ||
      arg.startsWith("--env-file-if-exists=")
  );
}

/**
 * Loads worker environment variables with strict fail-closed isolation:
 *   - When `envFile` is specified (via `--env-file=<path>`), ONLY that file is loaded.
 *     `.env.local` is STRICTLY NEVER read or used as fallback — even if the file is missing
 *     or omits keys.
 *   - When Node itself was launched with `--env-file` (`execArgv`), `.env.local` is ALSO
 *     strictly disabled so missing keys never silently fall back to `.env.local`.
 *   - When neither is specified, preserves `.env.local` loading (still subject to
 *     `validateSupabaseTargetGuard` so Production can never be targeted silently).
 */
export function loadWorkerEnv({
  rootDir = process.cwd(),
  envFile = null,
  envFileError = null,
  execArgv = process.execArgv,
  targetEnv = process.env,
} = {}) {
  if (envFileError) {
    return {
      ok: false,
      code: "INVALID_ENV_FILE",
      source: "explicit_env_file",
      filePath: null,
      fallbackToEnvLocalBlocked: true,
      keysLoaded: [],
      message: `DITOLAK (fail-closed): ${envFileError} Worker tidak akan fallback ke .env.local.`,
    };
  }

  if (envFile !== null) {
    const cleaned = sanitizeExecutableOrFontPath(envFile);
    if (!cleaned) {
      return {
        ok: false,
        code: "INVALID_ENV_FILE",
        source: "explicit_env_file",
        filePath: null,
        fallbackToEnvLocalBlocked: true,
        keysLoaded: [],
        message:
          "DITOLAK (fail-closed): nilai --env-file tidak valid atau kosong. Worker tidak akan fallback ke .env.local.",
      };
    }

    const resolvedPath = path.resolve(rootDir, cleaned);
    let stat;
    try {
      stat = fs.statSync(resolvedPath);
    } catch {
      return {
        ok: false,
        code: "ENV_FILE_NOT_FOUND",
        source: "explicit_env_file",
        filePath: resolvedPath,
        fallbackToEnvLocalBlocked: true,
        keysLoaded: [],
        message: `DITOLAK (fail-closed): file environment '${cleaned}' tidak ditemukan (${resolvedPath}). Worker berhenti tanpa fallback ke .env.local.`,
      };
    }

    if (!stat.isFile()) {
      return {
        ok: false,
        code: "INVALID_ENV_FILE",
        source: "explicit_env_file",
        filePath: resolvedPath,
        fallbackToEnvLocalBlocked: true,
        keysLoaded: [],
        message: `DITOLAK (fail-closed): target --env-file bukan file reguler (${resolvedPath}). Worker berhenti tanpa fallback ke .env.local.`,
      };
    }

    let raw;
    try {
      raw = fs.readFileSync(resolvedPath, "utf8");
    } catch (err) {
      return {
        ok: false,
        code: "ENV_FILE_UNREADABLE",
        source: "explicit_env_file",
        filePath: resolvedPath,
        fallbackToEnvLocalBlocked: true,
        keysLoaded: [],
        message: `DITOLAK (fail-closed): gagal membaca --env-file (${sanitizeSecrets(err instanceof Error ? err.message : String(err))}). Worker berhenti tanpa fallback ke .env.local.`,
      };
    }

    const parsed = parseEnvContent(raw);
    const keysLoaded = [];
    for (const [key, val] of Object.entries(parsed)) {
      if (!(key in targetEnv)) {
        targetEnv[key] = val;
        keysLoaded.push(key);
      }
    }

    return {
      ok: true,
      code: "OK",
      source: "explicit_env_file",
      filePath: resolvedPath,
      fallbackToEnvLocalBlocked: true,
      keysLoaded,
      message: `Loaded explicit env file (${path.basename(resolvedPath)}); .env.local disabled.`,
    };
  }

  if (hasNodeExecEnvFileFlag(execArgv)) {
    return {
      ok: true,
      code: "OK",
      source: "node_exec_env_file",
      filePath: null,
      fallbackToEnvLocalBlocked: true,
      keysLoaded: [],
      message: "Using Node --env-file environment; .env.local disabled.",
    };
  }

  const localRes = loadEnvLocal(rootDir, targetEnv);
  return {
    ok: true,
    code: "OK",
    source: localRes.loaded ? "env_local" : "process_env",
    filePath: localRes.loaded ? localRes.filePath : null,
    fallbackToEnvLocalBlocked: false,
    keysLoaded: localRes.keysLoaded,
    message: localRes.loaded
      ? "Loaded default .env.local (protected by fail-closed Supabase target guard)."
      : "Using process environment only (no .env.local found).",
  };
}

/**
 * Parses CLI flags and optional cloud environment variables into normalized runtime options.
 * CLI flags take precedence over environment variables.
 */
export function parseCliArgs(argv, env = process.env) {
  const envPoll = Number(env?.WORKER_POLL_SECONDS);
  const envLease = Number(env?.WORKER_LEASE_SECONDS);
  const envGrace = Number(env?.WORKER_SHUTDOWN_GRACE_SEC);
  const envHealthPort = Number(env?.WORKER_HEALTH_PORT);
  const envWorkerId = typeof env?.WORKER_ID === "string" ? env.WORKER_ID.trim() : "";
  const envTempDir = typeof env?.WORKER_TEMP_DIR === "string" ? env.WORKER_TEMP_DIR.trim() : "";
  const envExportModeRaw =
    typeof env?.SHAA_EXPORT_DELIVERY_MODE === "string"
      ? env.SHAA_EXPORT_DELIVERY_MODE.trim().toLowerCase()
      : "";
  const envLocalExportsDir =
    typeof env?.SHAA_LOCAL_EXPORTS_DIR === "string" ? env.SHAA_LOCAL_EXPORTS_DIR.trim() : "";
  const envCleanupTempRaw =
    typeof env?.SHAA_CLEANUP_TEMP_CLOUD_MEDIA === "string"
      ? env.SHAA_CLEANUP_TEMP_CLOUD_MEDIA.trim().toLowerCase()
      : "";

  const opts = {
    mode: "check",
    envFile: null,
    envFileError: null,
    exportDeliveryMode:
      envExportModeRaw === "cloud_storage" ? "cloud_storage" : "local_direct",
    localExportsDir: envLocalExportsDir
      ? path.resolve(envLocalExportsDir)
      : DEFAULT_LOCAL_EXPORTS_DIR,
    cleanupCloudTempMedia: !(envCleanupTempRaw === "false" || envCleanupTempRaw === "0"),
    pollSeconds:
      Number.isFinite(envPoll) && envPoll > 0
        ? Math.max(2, Math.min(300, Math.round(envPoll)))
        : DEFAULT_POLL_SECONDS,
    leaseSeconds:
      Number.isFinite(envLease) && envLease > 0
        ? Math.max(30, Math.min(1800, Math.round(envLease)))
        : DEFAULT_LEASE_SECONDS,
    shutdownGraceSeconds:
      Number.isFinite(envGrace) && envGrace > 0
        ? Math.max(5, Math.min(300, Math.round(envGrace)))
        : DEFAULT_SHUTDOWN_GRACE_SECONDS,
    healthPort:
      Number.isFinite(envHealthPort) && envHealthPort >= 1024 && envHealthPort <= 65535
        ? Math.round(envHealthPort)
        : null,
    workerId: (
      envWorkerId || `shaa-worker-${os.hostname()}-${process.pid}`
    )
      .replace(/[^A-Za-z0-9._-]/g, "_")
      .slice(0, 80),
    tempDir: envTempDir
      ? path.resolve(envTempDir)
      : path.join(os.tmpdir(), "shaa-ffmpeg-worker"),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") {
      opts.mode = "check";
    } else if (arg === "--once") {
      opts.mode = "once";
    } else if (arg === "--mock-self-test") {
      opts.mode = "mock_self_test";
    } else if (arg === "--poll") {
      opts.mode = "poll";
    } else if (arg.startsWith("--poll=")) {
      opts.mode = "poll";
      const parsed = Number(arg.slice("--poll=".length));
      if (Number.isFinite(parsed)) {
        opts.pollSeconds = Math.max(2, Math.min(300, Math.round(parsed)));
      }
    } else if (arg === "--env-file") {
      if (opts.envFile !== null || opts.envFileError) {
        opts.envFileError = "Flag --env-file tidak boleh diberikan lebih dari satu kali.";
        continue;
      }
      const nextVal = argv[i + 1];
      if (!nextVal || nextVal.startsWith("--")) {
        opts.envFile = "";
        opts.envFileError = "Flag --env-file membutuhkan path file environment yang valid.";
      } else {
        i += 1;
        const cleaned = sanitizeExecutableOrFontPath(nextVal);
        if (!cleaned) {
          opts.envFile = "";
          opts.envFileError = "Path --env-file tidak valid atau mengandung karakter terlarang.";
        } else {
          opts.envFile = cleaned;
        }
      }
    } else if (arg.startsWith("--env-file=")) {
      if (opts.envFile !== null || opts.envFileError) {
        opts.envFileError = "Flag --env-file tidak boleh diberikan lebih dari satu kali.";
        continue;
      }
      const rawVal = arg.slice("--env-file=".length);
      const cleaned = sanitizeExecutableOrFontPath(rawVal);
      if (!cleaned) {
        opts.envFile = "";
        opts.envFileError = "Flag --env-file= tidak boleh kosong atau mengandung karakter terlarang.";
      } else {
        opts.envFile = cleaned;
      }
    } else if (arg.startsWith("--worker-id=")) {
      const val = arg.slice("--worker-id=".length).trim();
      if (val) opts.workerId = val.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
    } else if (arg.startsWith("--temp-dir=")) {
      const val = arg.slice("--temp-dir=".length).trim();
      if (val) opts.tempDir = path.resolve(val);
    } else if (arg.startsWith("--lease-sec=")) {
      const parsed = Number(arg.slice("--lease-sec=".length));
      if (Number.isFinite(parsed)) {
        opts.leaseSeconds = Math.max(30, Math.min(1800, Math.round(parsed)));
      }
    } else if (arg.startsWith("--shutdown-grace-sec=")) {
      const parsed = Number(arg.slice("--shutdown-grace-sec=".length));
      if (Number.isFinite(parsed)) {
        opts.shutdownGraceSeconds = Math.max(5, Math.min(300, Math.round(parsed)));
      }
    } else if (arg.startsWith("--health-port=")) {
      const parsed = Number(arg.slice("--health-port=".length));
      if (Number.isFinite(parsed) && parsed >= 1024 && parsed <= 65535) {
        opts.healthPort = Math.round(parsed);
      }
    } else if (arg.startsWith("--export-mode=")) {
      const val = arg.slice("--export-mode=".length).trim().toLowerCase();
      if (val === "local_direct" || val === "cloud_storage") {
        opts.exportDeliveryMode = val;
      }
    } else if (arg.startsWith("--exports-dir=")) {
      const val = arg.slice("--exports-dir=".length).trim();
      if (val) opts.localExportsDir = path.resolve(val);
    } else if (arg === "--keep-temp-cloud-media") {
      opts.cleanupCloudTempMedia = false;
    }
  }

  return opts;
}

/**
 * Starts a strictly localhost-bound (`127.0.0.1`) liveness endpoint for Docker `HEALTHCHECK`
 * or Vercel Daemons `livenessProbe`. NEVER binds `0.0.0.0`, NEVER accepts mutations, and
 * NEVER exposes credentials or environment secrets.
 */
export async function startLocalHealthServer({ port, getStatus }) {
  const server = http.createServer((req, res) => {
    const pathname = (req.url || "/").split("?")[0];
    if (req.method === "GET" && (pathname === "/health" || pathname === "/")) {
      const body = JSON.stringify(getStatus());
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(body);
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "Not Found" }));
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const boundPort = typeof addr === "object" && addr ? addr.port : port;
  return {
    port: boundPort,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}

/**
 * Enforces owner-prefixed, traversal-free Supabase Storage object paths.
 */
export function validateStorageObjectPath(ownerId, storagePath) {
  if (typeof ownerId !== "string" || ownerId.trim().length < 4) {
    throw new Error("Invalid ownerId for storage object path.");
  }
  if (typeof storagePath !== "string" || storagePath.trim().length === 0) {
    throw new Error("Storage path cannot be empty.");
  }
  if (
    storagePath.includes("..") ||
    storagePath.includes("\\") ||
    storagePath.startsWith("/") ||
    /[\x00-\x1f\x7f]/.test(storagePath)
  ) {
    throw new Error(`Unsafe storage object path rejected: ${storagePath}`);
  }
  const prefix = `${ownerId}/`;
  if (!storagePath.startsWith(prefix)) {
    throw new Error(`Cross-owner storage path rejected: ${storagePath}`);
  }
  return storagePath;
}

/**
 * Ensures `candidate` resolves strictly inside `baseDir` (blocks path traversal).
 */
export function ensureSafeChildPath(baseDir, candidate) {
  if (typeof candidate !== "string" || candidate.length === 0 || candidate.includes("\0")) {
    throw new Error("Invalid file path candidate.");
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, candidate);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path traversal rejected: '${candidate}' escapes workspace.`);
  }
  return resolvedTarget;
}

/**
 * Validates that a local media file exists strictly inside `workDir`, is NOT a symlink,
 * is a regular file, and stays within `maxBytes`.
 */
export async function validateLocalFile(workDir, candidate, maxBytes = MAX_FILE_BYTES) {
  const resolvedPath = ensureSafeChildPath(workDir, candidate);
  const stat = await fsp.lstat(resolvedPath);
  if (stat.isSymbolicLink()) {
    throw new Error(`Symlink input rejected for security: ${candidate}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Non-regular file rejected: ${candidate}`);
  }
  if (stat.size <= 0) {
    throw new Error(`Empty media file rejected: ${candidate}`);
  }
  if (stat.size > maxBytes) {
    throw new Error(`File exceeds worker size limit (${stat.size} > ${maxBytes} bytes).`);
  }
  const realBase = await fsp.realpath(workDir);
  const realTarget = await fsp.realpath(resolvedPath);
  const realRel = path.relative(realBase, realTarget);
  if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) {
    throw new Error(`Realpath escape rejected: ${candidate}`);
  }
  return { resolvedPath: realTarget, sizeBytes: stat.size };
}

/**
 * Escapes an absolute local path for FFmpeg `ass='...'` filtergraph syntax.
 */
function escapePathForFfmpegFilter(filePath) {
  return filePath
    .replace(/\\/g, "/")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

/**
 * Computes bounded exponential backoff in ms (`15s`, `30s`, `60s`, ... capped at `1800s`).
 */
export function computeRetryBackoffMs(attemptCount) {
  const safeAttempt = Math.max(1, Math.round(attemptCount));
  const seconds = Math.min(1800, 15 * 2 ** (safeAttempt - 1));
  return seconds * 1000;
}

export function computeExportDimensions(exportResolution, aspectRatio) {
  if (exportResolution === "720p") {
    return aspectRatio === "9:16"
      ? { width: 720, height: 1280 }
      : { width: 1280, height: 720 };
  }
  return aspectRatio === "9:16"
    ? { width: 1080, height: 1920 }
    : { width: 1920, height: 1080 };
}

export function buildHonestResolutionDisclosure(nativeResolution, exportResolution, fps) {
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

const VOICE_NON_OVERLAP_GAP_SEC = 0.08;

/**
 * Resolves start offsets for external audio tracks while ensuring consecutive `voice` tracks
 * never overlap when an actual TTS take exceeds the next cue's nominal offset.
 * Non-voice layers (`bgm`, `music`, `sfx`, `ambient`) strictly keep their original offsets.
 */
export function computeNonOverlappingTrackStartSeconds(tracks = []) {
  const resolved = new Map();
  const voiceEntries = [];

  (Array.isArray(tracks) ? tracks : []).forEach((track, idx) => {
    const rawStartSec = Math.max(
      0,
      (Number.isFinite(Number(track?.startOffsetSeconds)) ? Number(track.startOffsetSeconds) : 0) +
        (Number.isFinite(Number(track?.offsetMs)) ? Number(track.offsetMs) / 1000 : 0)
    );
    resolved.set(idx, rawStartSec);
    if (track?.kind === "voice") {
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
  let lastVoiceEndSec = null;
  for (const entry of voiceEntries) {
    const scheduledStart =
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
 * Builds deterministic, shell-free FFmpeg arguments matching `src/lib/worker/ffmpeg-assembler.ts`:
 *   - 24 FPS output
 *   - Aspect-ratio-preserving Lanczos scaling (`pad` `#090A0F` or `crop_fill` center crop)
 *   - Optional `.ass` anime subtitle burn-in
 *   - Cross-OS `fontfile` resolution for `drawtext` (prevents Windows Fontconfig crash)
 *   - Subtle persistent corner watermark `ShaaProduction` + 2–5s centered ending text (NO end card)
 *   - Multi-track external audio mixing (`voice`, `bgm`, `sfx`, `ambient`) via `-filter_complex`
 *     (`adelay`, `volume`, `afade`, `amix`, `apad`, `atrim`, `loudnorm`) supporting videos
 *     both WITH and WITHOUT native audio!
 */
export function buildFfmpegArgs({
  concatListPath,
  outputPath,
  includeSubtitles = undefined,
  subtitlePath = null,
  audioTracks = [],
  hasNativeClipAudio = true,
  includeNativeClipAudio = true,
  nativeAudioVolume = 1.0,
  exportResolution = "1080p",
  aspectRatio = "16:9",
  framingMode = "pad",
  fps = 24,
  totalDurationSeconds = 24,
  effectiveDurationCapSeconds = null,
  targetLufs = -14,
  endingWindowSeconds = 3.5,
  cornerPosition = "top_right",
  fontFile = undefined,
  visualProfile = null,
  applyGlobalAnimateOnTwos = false,
  availableFilters = DEFAULT_ASSUMED_FFMPEG_FILTERS,
  paperTextureInputPath = null,
  paperTextureInputIsConcatLoop = false,
}) {
  const { width, height } = computeExportDimensions(exportResolution, aspectRatio);
  const safeFps = Math.max(1, Math.min(60, Math.round(fps || 24)));
  const rawTotalDur = Math.max(4, Number(totalDurationSeconds) || 24);
  const hasDurationCap =
    typeof effectiveDurationCapSeconds === "number" &&
    Number.isFinite(effectiveDurationCapSeconds) &&
    effectiveDurationCapSeconds >= 4 &&
    effectiveDurationCapSeconds < rawTotalDur - 0.1;
  const totalDur = hasDurationCap
    ? Math.round(effectiveDurationCapSeconds * 1000) / 1000
    : rawTotalDur;
  const windowSec = Math.max(2, Math.min(5, Number(endingWindowSeconds) || 3.5));
  const endWindowStart = Math.max(0, Math.round((totalDur - windowSec) * 100) / 100);
  const endWindowEnd = Math.round(totalDur * 100) / 100;

  const cornerFontSize = exportResolution === "720p" ? 18 : 24;
  const centerFontSize =
    aspectRatio === "9:16"
      ? exportResolution === "720p"
        ? 34
        : 48
      : exportResolution === "720p"
        ? 42
        : 58;
  const cornerY = cornerPosition === "bottom_right" ? "h-th-24" : "24";
  const endingSafeBottomMargin = Math.round(height * 0.1);
  const brandText = "ShaaProduction";

  const resolvedFontFile =
    fontFile === undefined ? resolveFfmpegFontFile() : fontFile;
  const fontArg = resolvedFontFile
    ? `:fontfile='${escapePathForFfmpegFilter(resolvedFontFile)}'`
    : "";

  const framingFilters =
    framingMode === "crop_fill"
      ? [
          `scale=${width}:${height}:flags=lanczos:force_original_aspect_ratio=increase`,
          `crop=${width}:${height}:(iw-${width})/2:(ih-${height})/2`,
        ]
      : [
          `scale=${width}:${height}:flags=lanczos:force_original_aspect_ratio=decrease`,
          `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#090A0F`,
        ];

  const cadenceFilters = applyGlobalAnimateOnTwos
    ? ["fps=12:round=near", `fps=${safeFps}`]
    : [`fps=${safeFps}`];

  const baseNormFilters = [...framingFilters, ...cadenceFilters, "setsar=1"];

  const overlayBrandingFilters = [];
  const shouldBurnSubtitle =
    Boolean(subtitlePath && String(subtitlePath).trim().length > 0) &&
    includeSubtitles !== false;
  if (shouldBurnSubtitle) {
    overlayBrandingFilters.push(`ass='${escapePathForFfmpegFilter(subtitlePath)}'`);
  }

  // Persistent corner watermark `ShaaProduction` tucked cleanly in safe corner margin
  overlayBrandingFilters.push(
    `drawtext=text='${brandText}'${fontArg}:fontsize=${cornerFontSize}:fontcolor=white@0.42:borderw=1.5:bordercolor=0x090A0F@0.65:x=w-tw-28:y=${cornerY}`
  );

  // Horizontally centered `ShaaProduction` ending text during final 2–5s in lower-third safe zone (NO separate end card!)
  overlayBrandingFilters.push(
    `drawtext=text='${brandText}'${fontArg}:fontsize=${centerFontSize}:fontcolor=white@0.90:borderw=2.5:bordercolor=0x090A0F@0.85:shadowx=0:shadowy=3:shadowcolor=0xE11D48@0.40:x=(w-text_w)/2:y=h-text_h-${endingSafeBottomMargin}:enable='between(t,${endWindowStart},${endWindowEnd})'`
  );

  const audioFilter = `loudnorm=I=${Number(targetLufs) || -14}:TP=-1.5:LRA=7,aresample=48000,asetpts=N/SR/TB`;

  const activeAudioTracks = (Array.isArray(audioTracks) ? audioTracks : []).filter(
    (t) => Boolean(t && !t.muted && typeof t.localPath === "string" && t.localPath.trim().length > 0)
  );
  const useNativeAudio = hasNativeClipAudio !== false && includeNativeClipAudio !== false;
  const hasVisualCompositing = Boolean(visualProfile?.flags?.enabled);
  const needsFilterComplex = activeAudioTracks.length > 0 || hasVisualCompositing;
  // Duration-aware constrained VBV ceiling (aligned with YouTube/TikTok 1080p24 SDR) keeps both
  // 5-minute and 10-minute+ renders strictly below MAX_FILE_BYTES (512 MB) with 100% TS parity.
  const encodingProfile = resolveFfmpegEncodingProfile({
    exportResolution,
    totalDurationSeconds: totalDur,
  });
  const { crf, maxBitrate, bufSize, audioBitrateKbps } = encodingProfile;

  if (needsFilterComplex) {
    const args = [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      concatListPath,
    ];

    let nextInputIdx = 1;
    const audioInputIndices = [];
    for (const track of activeAudioTracks) {
      if (track.loop) {
        args.push("-stream_loop", "-1");
      }
      args.push("-i", track.localPath);
      audioInputIndices.push(nextInputIdx);
      nextInputIdx += 1;
    }

    let paperTextureInputIndex = null;
    if (hasVisualCompositing && visualProfile?.flags?.paperTexture && paperTextureInputPath) {
      if (paperTextureInputIsConcatLoop) {
        args.push("-stream_loop", "-1", "-f", "concat", "-safe", "0", "-i", paperTextureInputPath);
      } else {
        args.push("-loop", "1", "-framerate", String(safeFps), "-i", paperTextureInputPath);
      }
      paperTextureInputIndex = nextInputIdx;
      nextInputIdx += 1;
    }

    const filterParts = [`[0:v]${baseNormFilters.join(",")}[vnorm]`];
    let preBrandVideoLabel = "[vnorm]";
    let appliedEffects = [];
    let skippedEffects = [];
    let fallbackDisclosures = [];

    if (hasVisualCompositing) {
      const cmp = buildModularCompositingFilterGraph({
        inputLabel: "[vnorm]",
        width,
        height,
        fps: safeFps,
        aspectRatio,
        visualProfile,
        availableFilters,
        paperTextureInputIndex,
      });
      filterParts.push(...cmp.filterParts);
      preBrandVideoLabel = cmp.outputLabel;
      appliedEffects = cmp.appliedEffects;
      skippedEffects = cmp.skippedEffects;
      fallbackDisclosures = cmp.fallbackDisclosures;
    }

    filterParts.push(`${preBrandVideoLabel}${overlayBrandingFilters.join(",")}[vout]`);

    let hasMappedAudio = false;
    if (activeAudioTracks.length > 0) {
      const mixInputs = [];

      if (useNativeAudio) {
        const nativeVol = Math.max(
          0,
          Math.min(2, Number.isFinite(Number(nativeAudioVolume)) ? Number(nativeAudioVolume) : 1.0)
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
        const inputIdx = audioInputIndices[idx];
        const startSec = resolvedTrackStartSec.get(idx) ?? 0;
        const delayMs = Math.max(0, Math.round(startSec * 1000));
        const vol = Math.max(
          0,
          Math.min(
            2,
            track.volume !== undefined && Number.isFinite(Number(track.volume))
              ? Number(track.volume)
              : defaultVolumeForAudioTrackKind(track.kind)
          )
        );
        const fadeIn = Math.max(
          0,
          Math.min(10, Number.isFinite(Number(track.fadeInSeconds)) ? Number(track.fadeInSeconds) : 0)
        );
        const fadeOut = Math.max(
          0,
          Math.min(10, Number.isFinite(Number(track.fadeOutSeconds)) ? Number(track.fadeOutSeconds) : 0)
        );

        const chain = [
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
            track.durationSeconds !== null &&
            track.durationSeconds !== undefined &&
            Number.isFinite(Number(track.durationSeconds)) &&
            Number(track.durationSeconds) > 0
              ? Number(track.durationSeconds)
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
    } else if (useNativeAudio) {
      filterParts.push(`[0:a]${audioFilter}[aout]`);
      hasMappedAudio = true;
    }

    args.push("-filter_complex", filterParts.join(";"), "-map", "[vout]");
    if (hasMappedAudio) args.push("-map", "[aout]");
    else args.push("-an");

    args.push(
      "-r",
      String(safeFps),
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
      args.push("-c:a", "aac", "-b:a", `${audioBitrateKbps}k`, "-ar", "48000", "-ac", "2");
    }

    if (hasDurationCap) {
      args.push("-t", totalDur.toFixed(3));
    }

    args.push(outputPath);

    return {
      args,
      width,
      height,
      fps: safeFps,
      separateEndCard: false,
      fontFile: resolvedFontFile,
      usesFilterComplex: true,
      encodingProfile,
      appliedEffects,
      skippedEffects,
      fallbackDisclosures,
    };
  }

  const videoFilters = [...baseNormFilters, ...overlayBrandingFilters];
  const args = [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    concatListPath,
    "-vf",
    videoFilters.join(","),
  ];

  if (useNativeAudio) {
    args.push(
      "-af",
      audioFilter,
      "-r",
      String(safeFps),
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
      "48000",
      "-ac",
      "2",
      ...(hasDurationCap ? ["-t", totalDur.toFixed(3)] : []),
      outputPath
    );
  } else {
    args.push(
      "-an",
      "-r",
      String(safeFps),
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
      outputPath
    );
  }

  return {
    args,
    width,
    height,
    fps: safeFps,
    separateEndCard: false,
    fontFile: resolvedFontFile,
    usesFilterComplex: false,
    encodingProfile,
    appliedEffects: [],
    skippedEffects: [],
    fallbackDisclosures: [],
  };
}

/**
 * Checks whether FFmpeg binary is available using `execFile(..., { shell: false })`.
 * Respects `FFMPEG_PATH` env override when `binaryPath` is omitted. NEVER auto-installs software.
 */
export async function checkFfmpegBinary(binaryPath) {
  const resolvedBinary = resolveFfmpegBinaryPath(binaryPath);
  try {
    const { stdout } = await execFileAsync(resolvedBinary, ["-version"], {
      shell: false,
      timeout: 5000,
      windowsHide: true,
    });
    return {
      available: true,
      binaryPath: resolvedBinary,
      version: (stdout || "").split(/\r?\n/)[0]?.trim() || "ffmpeg available",
    };
  } catch {
    return { available: false, binaryPath: resolvedBinary, version: null };
  }
}

async function recordWorkerRunGuardLog(
  supabaseClient,
  { userId, projectId, jobId, endpoint, message, metadata }
) {
  try {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        String(userId ?? "")
      )
    ) {
      return;
    }
    await supabaseClient.from("provider_logs").insert({
      user_id: userId,
      project_id: projectId ?? null,
      production_job_id: jobId ?? null,
      provider: "ffmpeg",
      endpoint,
      http_method: "PUT",
      http_status: 200,
      model_id: null,
      duration_ms: 0,
      success: true,
      error_message: message ? sanitizeSecrets(message) : null,
      sanitized_metadata: metadata ?? {},
    });
  } catch {
    // Non-throwing operational log helper
  }
}

/**
 * Idempotent lifecycle sync after an `assembled_episode` completes and persists a verified
 * `video_assets` row. Mirrors `syncProjectLifecycleAfterRunCompletion` in TypeScript:
 *   - Completes stuck `parent_production` job (`status = 'completed'`, `progress = 100`)
 *   - Marks completed episode `status = 'completed'`
 *   - Updates `series.completed_episodes` / `status`
 *   - Transitions `projects.stage = 'completed'` ONLY when ALL planned episodes have verified
 *     final assets (never marks multi-episode projects complete early!)
 *   - NEVER mutates `production_runs.completed_at` and NEVER deletes data.
 */
async function syncProjectLifecycleOnWorkerCompletion(
  supabaseClient,
  { userId, projectId, productionRunId, episodeId, completedAt }
) {
  try {
    await supabaseClient
      .from("production_jobs")
      .update({ status: "completed", progress: 100, completed_at: completedAt })
      .eq("user_id", userId)
      .eq("production_run_id", productionRunId)
      .eq("job_type", "parent_production")
      .neq("status", "completed");

    const [projRes, epRes, runsRes, assetsRes] = await Promise.all([
      supabaseClient
        .from("projects")
        .select("id, series_id, stage")
        .eq("user_id", userId)
        .eq("id", projectId)
        .maybeSingle(),
      supabaseClient
        .from("episodes")
        .select("id, series_id, project_id, episode_number, status")
        .eq("user_id", userId)
        .eq("project_id", projectId),
      supabaseClient
        .from("production_runs")
        .select("id, episode_id, status, final_video_asset_id")
        .eq("user_id", userId)
        .eq("project_id", projectId),
      supabaseClient
        .from("video_assets")
        .select("id, storage_bucket, storage_path, file_size_bytes")
        .eq("user_id", userId)
        .eq("project_id", projectId)
        .in("asset_type", ["assembled_episode", "short_export"]),
    ]);

    if (projRes?.error || !projRes?.data) return;
    const projectRow = projRes.data;
    const projectEpisodes = Array.isArray(epRes?.data) ? epRes.data : [];
    const targetEpisodeId =
      episodeId || (projectEpisodes.length === 1 ? String(projectEpisodes[0].id) : null);

    if (targetEpisodeId) {
      await supabaseClient
        .from("episodes")
        .update({ status: "completed" })
        .eq("user_id", userId)
        .eq("id", targetEpisodeId)
        .neq("status", "completed");
    }

    const validAssetIds = new Set(
      (Array.isArray(assetsRes?.data) ? assetsRes.data : [])
        .filter(
          (a) =>
            a &&
            a.storage_bucket === "exports" &&
            typeof a.storage_path === "string" &&
            a.storage_path.trim().length > 0 &&
            Number(a.file_size_bytes ?? 0) > 0
        )
        .map((a) => String(a.id))
    );
    const runs = Array.isArray(runsRes?.data) ? runsRes.data : [];
    const hasActiveRun = runs.some((r) =>
      ["queued", "processing", "retrying", "needs_reconciliation"].includes(String(r.status ?? ""))
    );
    const completedRunsWithAsset = runs.filter(
      (r) =>
        String(r.status ?? "") === "completed" &&
        typeof r.final_video_asset_id === "string" &&
        validAssetIds.has(r.final_video_asset_id)
    );

    let seriesTarget = null;
    let allSeriesEpisodes = projectEpisodes;
    if (projectRow.series_id) {
      const [sRes, sEpRes] = await Promise.all([
        supabaseClient
          .from("series")
          .select("id, target_episodes")
          .eq("user_id", userId)
          .eq("id", projectRow.series_id)
          .maybeSingle(),
        supabaseClient
          .from("episodes")
          .select("id, status")
          .eq("user_id", userId)
          .eq("series_id", projectRow.series_id),
      ]);
      if (sRes?.data?.target_episodes) {
        seriesTarget = Math.max(1, Number(sRes.data.target_episodes));
      }
      if (Array.isArray(sEpRes?.data)) {
        allSeriesEpisodes = sEpRes.data;
      }
    }

    const plannedForProject =
      seriesTarget && allSeriesEpisodes.length <= projectEpisodes.length
        ? seriesTarget
        : Math.max(1, projectEpisodes.length);
    const doneForProject =
      projectEpisodes.length > 0
        ? projectEpisodes.filter(
            (ep) =>
              String(ep.id) === targetEpisodeId ||
              String(ep.status ?? "") === "completed" ||
              (plannedForProject === 1 && completedRunsWithAsset.length > 0)
          ).length
        : completedRunsWithAsset.length > 0
          ? 1
          : 0;

    if (
      !hasActiveRun &&
      completedRunsWithAsset.length > 0 &&
      doneForProject >= plannedForProject &&
      String(projectRow.stage ?? "") !== "completed"
    ) {
      await supabaseClient
        .from("projects")
        .update({ stage: "completed" })
        .eq("user_id", userId)
        .eq("id", projectId);
    }

    if (projectRow.series_id) {
      const doneSeriesEps = allSeriesEpisodes.filter(
        (ep) => String(ep.id) === targetEpisodeId || String(ep.status ?? "") === "completed"
      ).length;
      const effectiveTarget = Math.max(1, seriesTarget ?? allSeriesEpisodes.length ?? 1);
      await supabaseClient
        .from("series")
        .update({
          completed_episodes: Math.min(effectiveTarget, doneSeriesEps),
          status: doneSeriesEps >= effectiveTarget ? "completed" : "active",
        })
        .eq("user_id", userId)
        .eq("id", projectRow.series_id);
    }
  } catch {
    // Non-fatal on minimal unit-test mocks; completed run & asset remain safely committed.
  }
}

/**
 * Creates the persistent Supabase queue adapter implementing optimistic CAS lease-locking
 * and stale-lease recovery over `public.production_jobs`.
 */
export function createSupabaseQueueAdapter(supabaseClient) {
  return {
    async claimNextAssemblyJob({ workerId, leaseDurationMs, nowIso }) {
      const { data: candidates, error } = await supabaseClient
        .from("production_jobs")
        .select("*")
        .in("job_type", ["video_assembly", "teaser_assembly"])
        .in("status", ["queued", "retrying", "processing"])
        .order("created_at", { ascending: true })
        .limit(10);

      if (error) {
        throw new Error(`Queue poll failed: ${sanitizeSecrets(error.message)}`);
      }
      if (!Array.isArray(candidates) || candidates.length === 0) return null;

      const nowMs = Date.parse(nowIso);
      const eligible = candidates.find((row) => {
        const st = String(row.status);
        const nextRetry =
          typeof row.next_retry_at === "string" ? Date.parse(row.next_retry_at) : null;
        const leaseExp =
          typeof row.lease_expires_at === "string"
            ? Date.parse(row.lease_expires_at)
            : null;
        if (st === "queued") return true;
        if (st === "retrying") return nextRetry === null || nextRetry <= nowMs;
        if (st === "processing") return leaseExp !== null && leaseExp <= nowMs;
        return false;
      });

      if (!eligible) return null;

      const leaseToken = crypto.randomUUID();
      const leaseExpiresAt = new Date(nowMs + leaseDurationMs).toISOString();
      const nextAttempt = Math.max(0, Number(eligible.attempt_count ?? 0)) + 1;

      const { data: claimed, error: claimErr } = await supabaseClient
        .from("production_jobs")
        .update({
          status: "processing",
          worker_id: workerId,
          lease_token: leaseToken,
          lease_expires_at: leaseExpiresAt,
          heartbeat_at: nowIso,
          started_at: eligible.started_at ?? nowIso,
          attempt_count: nextAttempt,
        })
        .eq("id", String(eligible.id))
        .eq("status", String(eligible.status))
        .eq("updated_at", String(eligible.updated_at))
        .select("*")
        .maybeSingle();

      if (claimErr || !claimed) return null;

      return {
        id: String(claimed.id),
        userId: String(claimed.user_id),
        projectId: String(claimed.project_id),
        episodeId: typeof claimed.episode_id === "string" ? claimed.episode_id : null,
        productionRunId: String(claimed.production_run_id ?? ""),
        jobType:
          claimed.job_type === "teaser_assembly" ? "teaser_assembly" : "video_assembly",
        attemptCount: Number(claimed.attempt_count ?? nextAttempt),
        maxAttempts: Math.max(1, Number(claimed.max_attempts ?? 3)),
        workerId,
        leaseToken,
        leaseExpiresAt,
        recoveredFromStaleLease: String(eligible.status) === "processing",
        payload: claimed.request_payload ?? {},
      };
    },

    async renewLeaseAndProgress({
      jobId,
      workerId,
      leaseToken,
      progress,
      leaseExpiresAt,
      heartbeatAt,
    }) {
      const { data, error } = await supabaseClient
        .from("production_jobs")
        .update({
          progress: Math.max(0, Math.min(100, Math.round(progress))),
          lease_expires_at: leaseExpiresAt,
          heartbeat_at: heartbeatAt,
        })
        .eq("id", jobId)
        .eq("worker_id", workerId)
        .eq("lease_token", leaseToken)
        .eq("status", "processing")
        .select("id")
        .maybeSingle();

      return !error && Boolean(data?.id);
    },

    async completeAssemblyJob({ job, asset, completedAt }) {
      const isTeaser = job.jobType === "teaser_assembly";
      const assetType = isTeaser ? "teaser_clip" : "assembled_episode";

      // Lease ownership pre-check BEFORE inserting video_assets so a stale worker never writes orphan assets
      const { data: activeLease, error: leaseCheckErr } = await supabaseClient
        .from("production_jobs")
        .select("id")
        .eq("id", job.id)
        .eq("worker_id", job.workerId)
        .eq("lease_token", job.leaseToken)
        .eq("status", "processing")
        .maybeSingle();

      if (leaseCheckErr) {
        const err = new Error(
          `Failed to verify active job lease before completion: ${sanitizeSecrets(leaseCheckErr.message)}`
        );
        err.code = "DB_TRANSIENT_ERROR";
        err.retryable = true;
        throw err;
      }

      if (!activeLease?.id) {
        const err = new Error(
          `Stale worker lease detected for job '${job.id}'; skipping video_assets insert and completion.`
        );
        err.code = "LEASE_LOST";
        err.retryable = false;
        throw err;
      }

      // Idempotency guard: reuse existing video_assets row for this job if retry recovered post-insert
      const { data: existingAsset, error: existingErr } = await supabaseClient
        .from("video_assets")
        .select("id")
        .eq("user_id", job.userId)
        .eq("production_job_id", job.id)
        .eq("asset_type", assetType)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (existingErr) {
        const err = new Error(
          `Failed to check existing video_assets row for idempotency: ${sanitizeSecrets(existingErr.message)}`
        );
        err.code = "DB_TRANSIENT_ERROR";
        err.retryable = true;
        throw err;
      }

      let videoAssetId;
      if (existingAsset?.id) {
        videoAssetId = String(existingAsset.id);
      } else {
        const { data: assetRow, error: assetErr } = await supabaseClient
          .from("video_assets")
          .insert({
            user_id: job.userId,
            project_id: job.projectId,
            episode_id: job.episodeId,
            production_job_id: job.id,
            asset_type: assetType,
            source_provider: "local_ffmpeg",
            storage_bucket: asset.storageBucket,
            storage_path: asset.storagePath,
            native_resolution: asset.nativeResolution,
            export_resolution: asset.exportResolution,
            resolution_disclosure: asset.resolutionDisclosure,
            aspect_ratio: asset.aspectRatio,
            fps: asset.fps,
            duration_seconds: asset.durationSeconds,
            file_size_bytes: asset.fileSizeBytes,
            has_native_audio: true,
            branding_applied: asset.brandingApplied,
            archived_at: completedAt,
            sha256_checksum: asset.sha256Checksum,
          })
          .select("id")
          .single();

        if (assetErr || !assetRow?.id) {
          const err = new Error(
            `Failed to insert video_assets row: ${sanitizeSecrets(assetErr?.message ?? "No row")}`
          );
          err.code = "DB_TRANSIENT_ERROR";
          err.retryable = true;
          throw err;
        }

        videoAssetId = String(assetRow.id);
      }

      // Verified CAS completion on production_jobs: MUST return updated row before mutating production_runs
      const { data: completedJob, error: jobErr } = await supabaseClient
        .from("production_jobs")
        .update({
          status: "completed",
          progress: 100,
          lease_token: null,
          lease_expires_at: null,
          completed_at: completedAt,
          result_payload: {
            videoAssetId,
            storagePath: asset.storagePath,
            sha256Checksum: asset.sha256Checksum,
            engine: asset.engine,
            realFfmpegExecuted: asset.realFfmpegExecuted,
            ...(asset.localExport ? { localExport: asset.localExport } : {}),
            ...(typeof asset.trailingSilenceTrimmedSeconds === "number"
              ? { trailingSilenceTrimmedSeconds: asset.trailingSilenceTrimmedSeconds }
              : {}),
            ...(asset.qualityGate ? { qualityGate: asset.qualityGate } : {}),
          },
        })
        .eq("id", job.id)
        .eq("worker_id", job.workerId)
        .eq("lease_token", job.leaseToken)
        .eq("status", "processing")
        .select("id")
        .maybeSingle();

      if (jobErr) {
        const err = new Error(`Failed to mark job completed: ${sanitizeSecrets(jobErr.message)}`);
        err.code = "DB_TRANSIENT_ERROR";
        err.retryable = true;
        throw err;
      }

      if (!completedJob?.id) {
        const err = new Error(
          `Stale worker lease on job '${job.id}' during completion CAS update; production_runs left untouched.`
        );
        err.code = "LEASE_LOST";
        err.retryable = false;
        throw err;
      }

      if (job.productionRunId) {
        const { data: currentRun, error: readRunErr } = await supabaseClient
          .from("production_runs")
          .select("id, status, completed_at, final_video_asset_id, teaser_video_asset_id, diagnostics")
          .eq("user_id", job.userId)
          .eq("id", job.productionRunId)
          .maybeSingle();

        if (readRunErr) {
          const err = new Error(
            `Failed to inspect production_runs before completion: ${sanitizeSecrets(readRunErr.message)}`
          );
          err.code = "DB_TRANSIENT_ERROR";
          err.retryable = true;
          throw err;
        }

        if (!currentRun) {
          const err = new Error(
            `Production run '${job.productionRunId}' not found after assembly completion.`
          );
          err.code = "NOT_FOUND";
          err.retryable = false;
          throw err;
        }

        const existingFinalAssetId =
          typeof currentRun.final_video_asset_id === "string" &&
          currentRun.final_video_asset_id.length > 0
            ? currentRun.final_video_asset_id
            : null;

        if (isTeaser) {
          const prevDiag =
            currentRun.diagnostics &&
            typeof currentRun.diagnostics === "object" &&
            !Array.isArray(currentRun.diagnostics)
              ? currentRun.diagnostics
              : {};
          const teaserUpdate = {
            teaser_video_asset_id: videoAssetId,
            ...(asset.localExport
              ? { diagnostics: { ...prevDiag, localTeaserExport: asset.localExport } }
              : {}),
          };
          const { data: updatedTeaserRun, error: runErr } = await supabaseClient
            .from("production_runs")
            .update(teaserUpdate)
            .eq("user_id", job.userId)
            .eq("id", job.productionRunId)
            .select("id")
            .maybeSingle();

          if (runErr || !updatedTeaserRun?.id) {
            const err = new Error(
              `Failed to attach teaser asset on production_runs: ${sanitizeSecrets(runErr?.message ?? "Conditional update matched 0 rows")}`
            );
            err.code = "DB_TRANSIENT_ERROR";
            err.retryable = true;
            throw err;
          }
        } else if (currentRun.status === "completed") {
          await recordWorkerRunGuardLog(supabaseClient, {
            userId: job.userId,
            projectId: job.projectId,
            jobId: job.id,
            endpoint: "worker.completeAssemblyJob",
            message: `Skipped duplicate completion update on already-completed run '${job.productionRunId}'.`,
            metadata: {
              event: "completed_run_duplicate_completion_skipped",
              productionRunId: job.productionRunId,
              jobId: job.id,
              preservedCompletedAt: currentRun.completed_at ?? null,
              preservedFinalVideoAssetId: existingFinalAssetId,
              incomingVideoAssetId: videoAssetId,
            },
          });
          return { videoAssetId: existingFinalAssetId ?? videoAssetId };
        } else {
          const prevDiag =
            currentRun.diagnostics &&
            typeof currentRun.diagnostics === "object" &&
            !Array.isArray(currentRun.diagnostics)
              ? currentRun.diagnostics
              : {};
          const runUpdatePayload = {
            final_video_asset_id: videoAssetId,
            status: "completed",
            stage: "completed",
            progress: 100,
            completed_at: completedAt,
            error_code: null,
            error_message: null,
            ...(asset.localExport
              ? { diagnostics: { ...prevDiag, localExport: asset.localExport } }
              : {}),
          };
          const { data: updatedRun, error: runErr } = await supabaseClient
            .from("production_runs")
            .update(runUpdatePayload)
            .eq("user_id", job.userId)
            .eq("id", job.productionRunId)
            .neq("status", "completed")
            .select("id")
            .maybeSingle();

          if (runErr) {
            const err = new Error(
              `Failed to update production_runs after completion: ${sanitizeSecrets(runErr.message)}`
            );
            err.code = "DB_TRANSIENT_ERROR";
            err.retryable = true;
            throw err;
          }

          if (!updatedRun?.id) {
            const { data: rereadRun, error: rereadErr } = await supabaseClient
              .from("production_runs")
              .select("id, status, completed_at, final_video_asset_id")
              .eq("user_id", job.userId)
              .eq("id", job.productionRunId)
              .maybeSingle();

            if (rereadErr) {
              const err = new Error(
                `Failed to re-check production_runs after 0-row conditional update: ${sanitizeSecrets(rereadErr.message)}`
              );
              err.code = "DB_TRANSIENT_ERROR";
              err.retryable = true;
              throw err;
            }

            if (rereadRun?.status === "completed") {
              const preservedAssetId =
                typeof rereadRun.final_video_asset_id === "string" &&
                rereadRun.final_video_asset_id.length > 0
                  ? rereadRun.final_video_asset_id
                  : null;
              await recordWorkerRunGuardLog(supabaseClient, {
                userId: job.userId,
                projectId: job.projectId,
                jobId: job.id,
                endpoint: "worker.completeAssemblyJob",
                message: `Concurrent completion preserved on run '${job.productionRunId}'.`,
                metadata: {
                  event: "completed_run_concurrent_completion_skipped",
                  productionRunId: job.productionRunId,
                  jobId: job.id,
                  preservedCompletedAt: rereadRun.completed_at ?? null,
                  preservedFinalVideoAssetId: preservedAssetId,
                  incomingVideoAssetId: videoAssetId,
                },
              });
              return { videoAssetId: preservedAssetId ?? videoAssetId };
            }

            const err = new Error(
              `Conditional completion update on production_runs matched 0 rows for '${job.productionRunId}'.`
            );
            err.code = "DB_TRANSIENT_ERROR";
            err.retryable = true;
            throw err;
          }
        }

        if (!isTeaser) {
          await syncProjectLifecycleOnWorkerCompletion(supabaseClient, {
            userId: job.userId,
            projectId: job.projectId,
            productionRunId: job.productionRunId,
            episodeId: job.episodeId,
            completedAt,
          });
        }
      }

      return { videoAssetId };
    },

    async recordRunLocalExportCleanup({ userId, productionRunId, cleanupPatch }) {
      if (!productionRunId || !cleanupPatch) return;
      try {
        const { data: row } = await supabaseClient
          .from("production_runs")
          .select("diagnostics")
          .eq("user_id", userId)
          .eq("id", productionRunId)
          .maybeSingle();
        const prevDiag =
          row?.diagnostics &&
          typeof row.diagnostics === "object" &&
          !Array.isArray(row.diagnostics)
            ? row.diagnostics
            : {};
        const prevLocal =
          prevDiag.localExport &&
          typeof prevDiag.localExport === "object" &&
          !Array.isArray(prevDiag.localExport)
            ? prevDiag.localExport
            : {};
        // Only updates `diagnostics` (never alters `status`, `completed_at`, or `final_video_asset_id`)
        await supabaseClient
          .from("production_runs")
          .update({
            diagnostics: {
              ...prevDiag,
              localExport: {
                ...prevLocal,
                ...cleanupPatch,
              },
            },
          })
          .eq("user_id", userId)
          .eq("id", productionRunId);
      } catch {
        // Non-fatal operational diagnostic update; completed run & saved local MP4 remain safe.
      }
    },

    async failAssemblyJob({ job, nextStatus, nextRetryAt, errorCode, errorMessage }) {
      // Guard with lease_token + status <> 'completed' AND verify updated row so stale workers NEVER corrupt active/completed runs
      const { data: failedJob } = await supabaseClient
        .from("production_jobs")
        .update({
          status: nextStatus,
          next_retry_at: nextRetryAt,
          lease_token: null,
          lease_expires_at: null,
          error_code: errorCode,
          error_message: sanitizeSecrets(errorMessage),
        })
        .eq("id", job.id)
        .eq("lease_token", job.leaseToken)
        .neq("status", "completed")
        .select("id")
        .maybeSingle();

      // Teaser failures, stale leases, or preflight errors must NEVER corrupt an active or completed production run
      if (
        failedJob?.id &&
        job.productionRunId &&
        nextStatus === "failed" &&
        job.jobType !== "teaser_assembly"
      ) {
        const { data: currentRun } = await supabaseClient
          .from("production_runs")
          .select("id, status, final_video_asset_id")
          .eq("user_id", job.userId)
          .eq("id", job.productionRunId)
          .maybeSingle();

        if (
          currentRun?.status === "completed" ||
          Boolean(currentRun?.final_video_asset_id)
        ) {
          await recordWorkerRunGuardLog(supabaseClient, {
            userId: job.userId,
            projectId: job.projectId,
            jobId: job.id,
            endpoint: "worker.failAssemblyJob",
            message: `Skipped failure transition on already-completed run '${job.productionRunId}'.`,
            metadata: {
              event: "completed_run_late_failure_skipped",
              productionRunId: job.productionRunId,
              jobId: job.id,
              errorCode,
            },
          });
          return;
        }

        const { data: failedRun, error: failRunErr } = await supabaseClient
          .from("production_runs")
          .update({
            status: "failed",
            stage: "failed",
            error_code: errorCode,
            error_message: sanitizeSecrets(errorMessage),
          })
          .eq("user_id", job.userId)
          .eq("id", job.productionRunId)
          .neq("status", "completed")
          .is("final_video_asset_id", null)
          .select("id")
          .maybeSingle();

        if (failRunErr) {
          const err = new Error(
            `Failed to record failure on production_runs '${job.productionRunId}': ${sanitizeSecrets(failRunErr.message)}`
          );
          err.code = "DB_TRANSIENT_ERROR";
          err.retryable = true;
          throw err;
        }
        if (!failedRun?.id) {
          await recordWorkerRunGuardLog(supabaseClient, {
            userId: job.userId,
            projectId: job.projectId,
            jobId: job.id,
            endpoint: "worker.failAssemblyJob",
            message: `Conditional failure update matched 0 rows (run '${job.productionRunId}' likely completed concurrently).`,
            metadata: {
              event: "completed_run_concurrent_failure_skipped",
              productionRunId: job.productionRunId,
              jobId: job.id,
              errorCode,
            },
          });
        }
      }
    },
  };
}

/**
 * Private Supabase Storage adapter (`clips`, `subtitles`, `exports`).
 */
export function createSupabaseStorageAdapter(supabaseClient, tusOptions = {}) {
  const supabaseUrl = tusOptions.supabaseUrl || null;
  const supabaseSecretKey = tusOptions.supabaseSecretKey || null;
  const tusThresholdBytes = tusOptions.tusThresholdBytes ?? TUS_RESUMABLE_THRESHOLD_BYTES;
  const defaultChunkSizeBytes = tusOptions.chunkSizeBytes ?? TUS_CHUNK_SIZE_BYTES;
  const fetchImpl = tusOptions.fetchImpl ?? fetch;

  return {
    async download({ ownerId, bucket, storagePath }) {
      const safePath = validateStorageObjectPath(ownerId, storagePath);
      const { data, error } = await supabaseClient.storage.from(bucket).download(safePath);
      if (error || !data) {
        throw new Error(
          `Storage download failed (${bucket}/${safePath}): ${sanitizeSecrets(error?.message ?? "No data")}`
        );
      }
      const arrBuf = await data.arrayBuffer();
      if (arrBuf.byteLength > MAX_FILE_BYTES) {
        throw new Error(`Downloaded asset exceeds 512 MB cap (${arrBuf.byteLength} bytes).`);
      }
      return new Uint8Array(arrBuf);
    },

    async upload({ ownerId, bucket, storagePath, bytes, contentType }) {
      const safePath = validateStorageObjectPath(ownerId, storagePath);
      const { error } = await supabaseClient.storage.from(bucket).upload(safePath, bytes, {
        contentType,
        upsert: true,
      });
      if (error) {
        throw new Error(
          `Storage upload failed (${bucket}/${safePath}): ${sanitizeSecrets(error.message)}`
        );
      }
      return { bucket, storagePath: safePath, byteLength: bytes.byteLength, uploadMode: "buffer" };
    },

    async uploadFromFile({
      ownerId,
      bucket,
      storagePath,
      localFilePath,
      fileSizeBytes,
      contentType,
      resumeUploadUrl = null,
      chunkSizeBytes,
      abortSignal,
      onTusSessionCreated,
      onUploadProgress,
    }) {
      const safePath = validateStorageObjectPath(ownerId, storagePath);
      const stat = await fsp.stat(localFilePath);
      if (stat.size > MAX_FILE_BYTES) {
        throw new Error(`Export file exceeds 512 MB cap (${stat.size} bytes).`);
      }

      // Large exports (> 6 MiB) automatically use official 6 MiB TUS Resumable Upload when endpoint credentials are provided
      if (stat.size > tusThresholdBytes && supabaseUrl && supabaseSecretKey) {
        const tusRes = await uploadFileViaTusResumable({
          supabaseUrl,
          apiKey: supabaseSecretKey,
          bucket,
          objectPath: safePath,
          localFilePath,
          contentType,
          upsert: true,
          cacheControl: "3600",
          chunkSizeBytes: chunkSizeBytes ?? defaultChunkSizeBytes,
          resumeUploadUrl,
          abortSignal,
          fetchImpl,
          onSessionCreated: onTusSessionCreated,
          onChunkProgress: onUploadProgress
            ? async (info) => {
                await onUploadProgress({
                  uploadedBytes: info.uploadedBytes,
                  totalBytes: info.totalBytes,
                  tusUploadUrl: info.tusUploadUrl,
                });
              }
            : undefined,
        });
        return {
          bucket,
          storagePath: safePath,
          byteLength: fileSizeBytes ?? tusRes.fileSizeBytes,
          uploadMode: "tus_resumable",
          tusUploadUrl: tusRes.uploadUrl,
          resumedFromOffset: tusRes.resumedFromOffset,
        };
      }

      const stream = fs.createReadStream(localFilePath, { highWaterMark: 1024 * 1024 });
      try {
        const { error } = await supabaseClient.storage.from(bucket).upload(safePath, stream, {
          contentType,
          upsert: true,
          duplex: "half",
        });
        if (error) {
          throw new Error(
            `Streaming storage upload failed (${bucket}/${safePath}): ${sanitizeSecrets(error.message)}`
          );
        }
      } finally {
        stream.destroy();
      }
      return {
        bucket,
        storagePath: safePath,
        byteLength: fileSizeBytes ?? stat.size,
        uploadMode: "stream_direct",
        tusUploadUrl: null,
        resumedFromOffset: 0,
      };
    },

    async exists({ ownerId, bucket, storagePath }) {
      const safePath = validateStorageObjectPath(ownerId, storagePath);
      const lastSlash = safePath.lastIndexOf("/");
      const folder = lastSlash >= 0 ? safePath.slice(0, lastSlash) : "";
      const fileName = lastSlash >= 0 ? safePath.slice(lastSlash + 1) : safePath;
      const { data, error } = await supabaseClient.storage.from(bucket).list(folder, {
        limit: 5,
        search: fileName,
      });
      if (error || !Array.isArray(data)) return false;
      return data.some((entry) => entry?.name === fileName);
    },

    /**
     * Safely removes ONLY temporary per-run cloud media objects (e.g. `clips` / episode dialogue
     * `audio`) after a final MP4 is verified saved locally.
     * STRICTLY forbids `mascots`, `references`, and Voice Bible `/auditions/` paths!
     */
    async removeObjects({ ownerId, bucket, paths }) {
      if (
        PROTECTED_CLOUD_CLEANUP_BUCKETS.has(bucket) ||
        !CLEANABLE_TEMP_CLOUD_BUCKETS.has(bucket)
      ) {
        return { removed: [], skipped: Array.isArray(paths) ? paths : [] };
      }
      const uniqueSafe = [];
      const seen = new Set();
      for (const raw of Array.isArray(paths) ? paths : []) {
        if (typeof raw !== "string" || !raw.trim()) continue;
        // Never remove Voice Bible auditions or mascot/reference paths
        if (/\/(?:auditions|voice-bible|mascots|references)\//i.test(raw)) continue;
        try {
          const safe = validateStorageObjectPath(ownerId, raw.trim());
          if (!seen.has(safe)) {
            seen.add(safe);
            uniqueSafe.push(safe);
          }
        } catch {
          // Skip invalid or cross-owner paths defensively
        }
      }
      if (uniqueSafe.length === 0) return { removed: [], skipped: [] };
      const { error } = await supabaseClient.storage.from(bucket).remove(uniqueSafe);
      if (error) {
        throw new Error(
          `Storage cleanup failed (${bucket}): ${sanitizeSecrets(error.message)}`
        );
      }
      return { removed: uniqueSafe, skipped: [] };
    },
  };
}

/**
 * Default real FFmpeg assembler backed strictly by `execFile(binaryPath, args, { shell: false })`.
 */
export function createRealFfmpegAssembler(options = {}) {
  const binaryPath = resolveFfmpegBinaryPath(options.binaryPath);
  const ffprobePath = resolveFfprobeBinaryPath(binaryPath);
  const defaultFontFile = options.fontFile;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FFMPEG_TIMEOUT_MS;

  return {
    id: "local_ffmpeg",
    realFfmpegExecuted: true,
    async assemble({
      workDir,
      clips,
      audioTracks = [],
      includeSubtitles = undefined,
      subtitleLocalPath,
      outputFileName,
      nativeResolution,
      exportResolution,
      aspectRatio,
      framingMode = "pad",
      fps,
      targetLufs,
      includeNativeClipAudio = true,
      nativeAudioVolume = 1.0,
      hasNativeClipAudio,
      fontFile,
      endingWindowSeconds,
      cornerPosition,
      visualProfile = null,
      motionConfig = null,
      audioMode = undefined,
      intentionalPauseWindows = [],
      trimTechnicalTrailingSilence = true,
      cleanupReplacedSourceClips = false,
      streamOutputOnly = false,
      abortSignal,
    }) {
      const renderStarted = Date.now();
      const sorted = [...clips].sort((a, b) => a.clipOrder - b.clipOrder);
      let totalInputBytes = 0;
      const verifiedPaths = [];
      for (const c of sorted) {
        const checked = await validateLocalFile(workDir, c.localPath, MAX_FILE_BYTES);
        totalInputBytes += checked.sizeBytes;
        if (totalInputBytes > MAX_TEMP_DIR_BYTES) {
          const err = new Error("Total input clip bytes exceed 2 GB worker temp cap.");
          err.code = "VALIDATION_ERROR";
          err.retryable = false;
          throw err;
        }
        verifiedPaths.push(checked.resolvedPath);
      }

      const verifiedAudioTracks = [];
      for (const track of Array.isArray(audioTracks) ? audioTracks : []) {
        if (!track || track.muted) continue;
        const checkedAudio = await validateLocalFile(workDir, track.localPath, MAX_FILE_BYTES);
        totalInputBytes += checkedAudio.sizeBytes;
        if (totalInputBytes > MAX_TEMP_DIR_BYTES) {
          const err = new Error("Total input media bytes exceed 2 GB worker temp cap.");
          err.code = "VALIDATION_ERROR";
          err.retryable = false;
          throw err;
        }
        verifiedAudioTracks.push({
          ...track,
          localPath: checkedAudio.resolvedPath,
        });
      }

      let safeSubPath = null;
      if (subtitleLocalPath && includeSubtitles !== false) {
        const checkedSub = await validateLocalFile(
          workDir,
          subtitleLocalPath,
          MAX_SUBTITLE_BYTES
        );
        safeSubPath = checkedSub.resolvedPath;
      }

      const clipAudioFlags = await Promise.all(
        verifiedPaths.map((p) => probeMediaHasAudioStream(p, ffprobePath))
      );
      const anyClipHasAudio = clipAudioFlags.some(Boolean);
      const allClipsHaveAudio = clipAudioFlags.every(Boolean);
      const concatReadyPaths = [...verifiedPaths];
      const clipHasAudioForConcat = [...clipAudioFlags];
      const generatedIntermediatePaths = new Set();

      const cleanupReplacedPathIfDisposable = async (replacedPath) => {
        const canDelete =
          cleanupReplacedSourceClips === true || generatedIntermediatePaths.has(replacedPath);
        if (!canDelete) return;
        if (concatReadyPaths.includes(replacedPath)) return;
        try {
          const safePath = ensureSafeChildPath(workDir, replacedPath);
          await fsp.unlink(safePath);
          generatedIntermediatePaths.delete(replacedPath);
        } catch {
          // Best-effort temp cleanup; workDir is removed in finally.
        }
      };

      if (anyClipHasAudio && !allClipsHaveAudio && includeNativeClipAudio !== false) {
        for (let i = 0; i < concatReadyPaths.length; i += 1) {
          if (!clipHasAudioForConcat[i]) {
            const previousPath = concatReadyPaths[i];
            const paddedPath = ensureSafeChildPath(
              workDir,
              `clip-silent-padded-${String(i + 1).padStart(4, "0")}.mp4`
            );
            await execFileAsync(
              binaryPath,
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
              { shell: false, timeout: 60_000, windowsHide: true }
            );
            concatReadyPaths[i] = paddedPath;
            clipHasAudioForConcat[i] = true;
            generatedIntermediatePaths.add(paddedPath);
            await cleanupReplacedPathIfDisposable(previousPath);
          }
        }
      }

      const effectiveHasNativeClipAudio =
        hasNativeClipAudio !== undefined ? hasNativeClipAudio : anyClipHasAudio;

      // Selective per-clip Anime Motion Cadence (12-in-24 Animate-on-Twos vs smooth 24 FPS)
      const clipPlans = sorted.map((c) =>
        classifyClipMotionCadence(c, { ...(motionConfig || {}), targetOutputFps: fps || 24 })
      );
      const allClipsUseTwos =
        clipPlans.length > 0 &&
        clipPlans.every((p) => p.treatment === "character_acting_twos_12_in_24");
      const hasMixedMotionCadence =
        !allClipsUseTwos &&
        clipPlans.some((p) => p.treatment === "character_acting_twos_12_in_24");

      if (hasMixedMotionCadence) {
        const targetOutFps = Math.max(12, Math.min(60, Math.round(fps || 24)));
        for (let i = 0; i < concatReadyPaths.length; i += 1) {
          if (clipPlans[i]?.treatment === "character_acting_twos_12_in_24") {
            const previousPath = concatReadyPaths[i];
            const twosPath = ensureSafeChildPath(
              workDir,
              `clip-twos-${String(i + 1).padStart(4, "0")}.mp4`
            );
            await execFileAsync(
              binaryPath,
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
              { shell: false, timeout: 120_000, windowsHide: true }
            );
            concatReadyPaths[i] = twosPath;
            generatedIntermediatePaths.add(twosPath);
            await cleanupReplacedPathIfDisposable(previousPath);
          }
        }
      }

      const normalizedVisualProfile = normalizeVisualProfileConfig(visualProfile);
      const availableFilters = normalizedVisualProfile?.flags?.enabled
        ? await probeFfmpegAvailableFilters(binaryPath)
        : DEFAULT_ASSUMED_FFMPEG_FILTERS;

      let paperTextureInputPath = null;
      let paperTextureInputIsConcatLoop = false;
      if (
        normalizedVisualProfile?.flags?.enabled &&
        normalizedVisualProfile?.flags?.paperTexture &&
        Number(normalizedVisualProfile?.params?.paperTextureOpacity) > 0
      ) {
        const texDir = ensureSafeChildPath(workDir, "paper-textures");
        const texPaths = await ensurePaperTextureAssetsInDir(texDir, { width: 480, height: 270 });
        if (normalizedVisualProfile.params.paperTextureCadence === "held_6fps" && texPaths.length >= 2) {
          const loopListPath = ensureSafeChildPath(workDir, "paper-texture-loop.txt");
          const loopLines = [
            ...texPaths.flatMap((tp) => [
              `file '${tp.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`,
              "duration 0.166667",
            ]),
            `file '${texPaths[texPaths.length - 1].replace(/\\/g, "/").replace(/'/g, "'\\''")}'`,
          ];
          await fsp.writeFile(loopListPath, `${loopLines.join("\n")}\n`, "utf8");
          paperTextureInputPath = loopListPath;
          paperTextureInputIsConcatLoop = true;
        } else {
          const idx = Number(normalizedVisualProfile.params.paperTextureVariantIndex) || 0;
          paperTextureInputPath = texPaths[idx] ?? texPaths[0] ?? null;
          paperTextureInputIsConcatLoop = false;
        }
      }

      const concatListPath = ensureSafeChildPath(workDir, "concat-list.txt");
      const concatBody = concatReadyPaths
        .map((p) => `file '${p.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`)
        .join("\n");
      await fsp.writeFile(concatListPath, `${concatBody}\n`, "utf8");

      const outputPath = ensureSafeChildPath(workDir, outputFileName);
      // Probe ACTUAL clip durations so final 2–5s `ShaaProduction` end-branding lands strictly
      // on the real final seconds (e.g. 29.46s–32.96s on 32.96s clips, NOT 26.5s–30.0s!)
      const probedDurations = await Promise.all(
        concatReadyPaths.map((p) => probeMediaDurationSeconds(p, ffprobePath))
      );
      const totalDurationSeconds =
        Math.round(
          sorted.reduce((acc, c, idx) => {
            const actual = probedDurations[idx];
            return acc + (typeof actual === "number" && actual > 0 ? actual : Math.max(1, Number(c.durationSeconds) || 4));
          }, 0) * 100
        ) / 100;

      // Safe automatic trimming of non-intentional technical trailing silence BEFORE final encode
      // (strictly preserves AI Director intentional dramatic pauses!)
      const safePauseWindows = Array.isArray(intentionalPauseWindows) ? intentionalPauseWindows : [];
      const expectAudioStream =
        verifiedAudioTracks.length > 0 ||
        (effectiveHasNativeClipAudio && includeNativeClipAudio !== false);
      let effectiveDurationCapSeconds = null;
      let trailingSilenceTrimmedSeconds = 0;

      if (trimTechnicalTrailingSilence !== false && expectAudioStream && totalDurationSeconds > 4.5) {
        const usingOnlyExternalAudio =
          verifiedAudioTracks.length > 0 &&
          (!effectiveHasNativeClipAudio || includeNativeClipAudio === false);
        if (usingOnlyExternalAudio) {
          const hasLoopingAudio = verifiedAudioTracks.some((t) => Boolean(t.loop));
          const nonLoopingTracks = hasLoopingAudio
            ? []
            : verifiedAudioTracks.filter((t) => !t.loop);
          if (nonLoopingTracks.length > 0) {
            const probedTracks = await Promise.all(
              nonLoopingTracks.map(async (t) => {
                const probed = await probeMediaDurationSeconds(t.localPath, ffprobePath);
                const dur =
                  typeof probed === "number" && probed > 0
                    ? probed
                    : Number.isFinite(Number(t.durationSeconds)) && Number(t.durationSeconds) > 0
                      ? Number(t.durationSeconds)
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
                intentionalPauseWindows: safePauseWindows,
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
        } else if (verifiedAudioTracks.length === 0 && effectiveHasNativeClipAudio) {
          const preProbe = await probeAudioSilencesWithFfmpeg({
            inputPath: concatListPath,
            isConcatList: true,
            totalDurationSec: totalDurationSeconds,
            ffmpegBinary: binaryPath,
            noiseDb: -30,
            minDurationSec: 0.35,
          });
          if (preProbe.ok && preProbe.events.length > 0) {
            const tailReport = classifyAudioSilenceGaps({
              silenceEvents: preProbe.events,
              totalDurationSec: totalDurationSeconds,
              intentionalPauseWindows: safePauseWindows,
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

      const built = buildFfmpegArgs({
        concatListPath,
        outputPath,
        includeSubtitles: includeSubtitles ?? Boolean(safeSubPath),
        subtitlePath: safeSubPath,
        audioTracks: verifiedAudioTracks,
        hasNativeClipAudio: effectiveHasNativeClipAudio,
        includeNativeClipAudio,
        nativeAudioVolume,
        exportResolution,
        aspectRatio,
        framingMode,
        fps,
        totalDurationSeconds,
        effectiveDurationCapSeconds,
        targetLufs,
        endingWindowSeconds,
        cornerPosition,
        fontFile: fontFile !== undefined ? fontFile : defaultFontFile,
        visualProfile: normalizedVisualProfile,
        applyGlobalAnimateOnTwos: allClipsUseTwos,
        availableFilters,
        paperTextureInputPath,
        paperTextureInputIsConcatLoop,
      });
      const { args, width, height, fps: safeFps } = built;

      const ramMonitor = startRenderRamMonitor({
        intervalMs: 15_000,
        onWarning: (msg, severity) => {
          console.warn(
            `[SHAA FFmpeg Worker] [RAM MONITOR ${severity.toUpperCase()}] ${msg}`
          );
        },
      });
      let ramMonitorSummary;
      try {
        await execFileAsync(binaryPath, args, {
          shell: false,
          timeout: timeoutMs,
          signal: abortSignal,
          windowsHide: true,
          maxBuffer: 10 * 1024 * 1024,
        });
      } catch (err) {
        if (abortSignal?.aborted || (err && typeof err === "object" && err.name === "AbortError")) {
          const aborted = new Error(
            "Worker shutdown signal received during FFmpeg assembly; releasing job immediately for recovery."
          );
          aborted.code = "WORKER_RESTARTED";
          aborted.retryable = true;
          aborted.immediateRecovery = true;
          throw aborted;
        }
        const wrapped = new Error(
          `FFmpeg assembly failed: ${sanitizeSecrets(err instanceof Error ? err.message : String(err))}`
        );
        wrapped.code = "FFMPEG_FAILED";
        wrapped.retryable = true;
        throw wrapped;
      } finally {
        ramMonitorSummary = ramMonitor.stop();
      }

      const outChecked = await validateLocalFile(workDir, outputPath, MAX_FILE_BYTES);
      const outputVerification = await verifyAssembledVideoOutputWithFfprobe({
        outputPath: outChecked.resolvedPath,
        expectedWidth: width,
        expectedHeight: height,
        expectedFps: safeFps,
        expectedMinDurationSeconds: Math.max(0.5, effectivePlannedDurationSeconds * 0.85),
        expectAudioStream,
        ffprobeBinary: ffprobePath,
      });
      if (!outputVerification.verified) {
        const err = new Error(
          `Output verification failed via ffprobe: ${outputVerification.issues.join("; ")}`
        );
        err.code = "OUTPUT_VERIFICATION_FAILED";
        err.retryable = true;
        throw err;
      }

      const resolvedMotionMode = motionConfig?.mode ?? "smooth_24fps";
      const qualityGate = await runMeasurableVideoQualityGate({
        outputPath: outChecked.resolvedPath,
        ffmpegBinary: binaryPath,
        width: outputVerification.width,
        height: outputVerification.height,
        fps: outputVerification.fps,
        videoDurationSeconds: outputVerification.durationSeconds,
        audioDurationSeconds: outputVerification.audioDurationSeconds,
        avSyncDriftSeconds: outputVerification.audioSyncDriftSeconds,
        hasAudioStream: outputVerification.hasAudioStream,
        audioMode:
          audioMode ??
          (verifiedAudioTracks.length > 0 ? "voice_bible_tts_mix" : "minimax_h3_native"),
        motionMode: resolvedMotionMode,
        intentionalPauseWindows: safePauseWindows,
        trailingSilenceTrimmedSeconds,
      });

      const sha256Checksum = await computeFileSha256Stream(outChecked.resolvedPath);
      const shouldBufferInMemory =
        !streamOutputOnly && outChecked.sizeBytes <= STREAM_OUTPUT_BUFFER_THRESHOLD_BYTES;
      const outputBytes = shouldBufferInMemory
        ? new Uint8Array(await fsp.readFile(outChecked.resolvedPath))
        : null;
      const renderDurationMs = Math.max(1, Date.now() - renderStarted);
      const secondsPerVideoMinute =
        Math.round(((renderDurationMs / 1000) / Math.max(1, effectivePlannedDurationSeconds)) * 60 * 100) /
        100;

      const compositingReport = {
        profile: normalizedVisualProfile?.flags?.enabled
          ? normalizedVisualProfile.profile
          : "passthrough",
        intensity: normalizedVisualProfile?.flags?.enabled
          ? normalizedVisualProfile.intensity
          : "none",
        entertainmentPalette: normalizedVisualProfile?.flags?.enabled
          ? (normalizedVisualProfile.entertainmentPalette ?? null)
          : null,
        appliedEffects: built.appliedEffects,
        skippedEffects: built.skippedEffects,
        fallbackDisclosures: built.fallbackDisclosures,
        motionSummary: {
          mode: resolvedMotionMode,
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

      const finalReportedDuration =
        typeof outputVerification.durationSeconds === "number" &&
        outputVerification.durationSeconds > 0
          ? Math.round(outputVerification.durationSeconds * 100) / 100
          : effectivePlannedDurationSeconds;

      return {
        engine: "local_ffmpeg",
        realFfmpegExecuted: true,
        outputPath: outChecked.resolvedPath,
        outputBytes,
        outputBufferedInMemory: shouldBufferInMemory,
        fileSizeBytes: outChecked.sizeBytes,
        sha256Checksum,
        width,
        height,
        fps: safeFps,
        totalDurationSeconds: finalReportedDuration,
        brandingApplied: true,
        resolutionDisclosure: buildHonestResolutionDisclosure(
          nativeResolution,
          exportResolution,
          safeFps
        ),
        ffmpegArgs: args,
        encodingProfile: built.encodingProfile,
        appliedEffects: built.appliedEffects,
        skippedEffects: built.skippedEffects,
        fallbackDisclosures: built.fallbackDisclosures,
        compositingReport,
        outputVerification,
        trailingSilenceTrimmedSeconds,
        qualityGate,
        renderDurationMs,
        performanceMetrics: {
          renderDurationMs,
          secondsPerVideoMinute,
          outputSizeBytes: outChecked.sizeBytes,
          inputTotalBytes: totalInputBytes,
          ramMonitor: ramMonitorSummary,
        },
      };
    },
  };
}

/**
 * Claims and executes at most ONE eligible assembly job, handling heartbeat/progress,
 * private Storage download/upload, SHA-256 verification, bounded exponential retry,
 * and guaranteed temp workspace cleanup in `finally`.
 */
export async function runWorkerTick({
  queue,
  storage,
  assembler,
  workerId,
  tempRootDir,
  preservedExportsDir,
  exportDeliveryMode = "cloud_storage",
  localExportsDir = DEFAULT_LOCAL_EXPORTS_DIR,
  cleanupCloudTempMedia = true,
  leaseDurationMs = DEFAULT_LEASE_SECONDS * 1000,
  nowFn = () => new Date(),
  heartbeatIntervalMs = 0,
  resourcePreflightFn = checkWorkerResourcePreflight,
  warn = console.warn,
  abortSignal,
  onJobLifecycle,
}) {
  const nowIso = nowFn().toISOString();
  const job = await queue.claimNextAssemblyJob({
    workerId,
    leaseDurationMs,
    nowIso,
  });

  if (!job) {
    return { status: "idle", jobId: null, workDirCleaned: true };
  }

  onJobLifecycle?.("claimed", job.id);

  await fsp.mkdir(tempRootDir, { recursive: true });
  const resolvedPreservedDir = path.resolve(
    preservedExportsDir ?? path.join(tempRootDir, "preserved-exports")
  );
  const safeJobToken = `${job.id}-${crypto.randomBytes(4).toString("hex")}`.replace(
    /[^A-Za-z0-9._-]/g,
    "_"
  );
  const safeJobPrefix = String(job.id).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "job";
  const workDir = ensureSafeChildPath(tempRootDir, safeJobToken);
  await fsp.mkdir(workDir, { recursive: true });

  let currentProgress = 10;
  let heartbeatTimer = null;
  let preservedLocalOutputPath = null;
  let preservedMetaPath = null;
  let preservedTusUploadUrl = null;
  let preservedTusOffset = 0;
  let reusedPreservedRender = false;
  let reusedCompletedUpload = false;
  let preservedUploadResult = null;
  let resourceWarnings = [];

  const pushProgress = async (pct) => {
    currentProgress = pct;
    const t = nowFn();
    const ok = await queue.renewLeaseAndProgress({
      jobId: job.id,
      workerId,
      leaseToken: job.leaseToken,
      progress: pct,
      leaseExpiresAt: new Date(t.getTime() + leaseDurationMs).toISOString(),
      heartbeatAt: t.toISOString(),
    });
    if (!ok) {
      const err = new Error(`Lost worker lease on job '${job.id}'.`);
      err.code = "LEASE_LOST";
      err.retryable = false;
      throw err;
    }
  };

  if (heartbeatIntervalMs > 0) {
    heartbeatTimer = setInterval(() => {
      const t = nowFn();
      void queue.renewLeaseAndProgress({
        jobId: job.id,
        workerId,
        leaseToken: job.leaseToken,
        progress: currentProgress,
        leaseExpiresAt: new Date(t.getTime() + leaseDurationMs).toISOString(),
        heartbeatAt: t.toISOString(),
      });
    }, heartbeatIntervalMs);
    heartbeatTimer.unref?.();
  }

  try {
    const payload = job.payload ?? {};
    // Accept both canonical orchestrator `clipPaths` ({ bucket, path }) and legacy `clips` ({ storageBucket, storagePath })
    const rawClipEntries = Array.isArray(payload.clipPaths)
      ? payload.clipPaths
      : Array.isArray(payload.clips)
        ? payload.clips
        : [];
    const clipEntries = rawClipEntries;
    if (clipEntries.length === 0) {
      const err = new Error("Assembly job request_payload contains zero clips.");
      err.code = "VALIDATION_ERROR";
      err.retryable = false;
      throw err;
    }
    const seenOrders = new Set();
    for (const c of clipEntries) {
      const ord = Number(c?.clipOrder);
      if (Number.isFinite(ord)) {
        if (seenOrders.has(ord)) {
          const err = new Error(`Duplicate clipOrder ${ord} detected in assembly job payload.`);
          err.code = "VALIDATION_ERROR";
          err.retryable = false;
          throw err;
        }
        seenOrders.add(ord);
      }
    }
    if (
      typeof payload.expectedClipCount === "number" &&
      payload.expectedClipCount > 0 &&
      clipEntries.length < payload.expectedClipCount
    ) {
      const err = new Error(
        `Incomplete assembly job payload: ${clipEntries.length}/${payload.expectedClipCount} clips present.`
      );
      err.code = "TASK_NOT_READY";
      err.retryable = false;
      throw err;
    }

    const exportResolution = payload.exportResolution === "720p" ? "720p" : "1080p";
    const nativeResolution =
      payload.nativeResolution === "2K"
        ? "2K"
        : payload.nativeResolution === "768P"
          ? "768P"
          : exportResolution === "720p"
            ? "768P"
            : "2K";
    const aspectRatio = payload.aspectRatio === "9:16" ? "9:16" : "16:9";
    const framingMode = payload.framingMode === "crop_fill" ? "crop_fill" : "pad";
    const fps = Number(payload.fps ?? 24);
    const targetLufs = Number(payload.targetLufs ?? -14);
    const includeNativeClipAudio = payload.includeNativeClipAudio !== false;
    const nativeAudioVolume =
      payload.nativeAudioVolume !== undefined ? Number(payload.nativeAudioVolume) : 1.0;
    const outputFileName =
      job.jobType === "teaser_assembly" ? "teaser-30s.mp4" : "episode-final.mp4";
    const estimatedDurationSeconds = clipEntries.reduce(
      (acc, c) => acc + Math.max(1, Number(c.durationSeconds ?? 6)),
      0
    );

    const isLocalDirectExport = exportDeliveryMode === "local_direct";
    const cleanLocalFileName = buildCleanLocalExportFileName({
      title: payload.title ?? payload.projectTitle ?? "",
      jobType: job.jobType,
      exportResolution,
      runId: job.productionRunId,
      jobId: job.id,
    });
    const safeRunSegment =
      String(job.productionRunId || job.id).replace(/[^A-Za-z0-9_-]/g, "_") || "run";
    const defaultExportPath = isLocalDirectExport
      ? `${job.userId}/local-exports/${safeRunSegment}/${cleanLocalFileName}`
      : `${job.userId}/${job.projectId}/${job.productionRunId || job.id}/${outputFileName}`;
    const exportStoragePath = validateStorageObjectPath(
      job.userId,
      !isLocalDirectExport &&
        typeof payload.outputStoragePath === "string" &&
        payload.outputStoragePath.trim()
        ? payload.outputStoragePath.trim()
        : defaultExportPath
    );

    const candidatePreservedPath = ensureSafeChildPath(
      resolvedPreservedDir,
      `${safeJobPrefix}-${outputFileName}`
    );
    const candidatePreservedMetaPath = ensureSafeChildPath(
      resolvedPreservedDir,
      `${safeJobPrefix}-${outputFileName}.meta.json`
    );

    // 0. Check for an already-verified preserved local render from a prior upload OR DB completion failure
    let assembled = null;
    try {
      const metaRaw = await fsp.readFile(candidatePreservedMetaPath, "utf8");
      const meta = JSON.parse(metaRaw);
      if (meta?.jobId === job.id && meta?.sha256Checksum && meta?.fileSizeBytes) {
        const st = await fsp.stat(candidatePreservedPath);
        if (st.isFile() && st.size === meta.fileSizeBytes) {
          const actualSha = await computeFileSha256Stream(candidatePreservedPath);
          if (actualSha === meta.sha256Checksum) {
            reusedPreservedRender = true;
            preservedLocalOutputPath = candidatePreservedPath;
            preservedMetaPath = candidatePreservedMetaPath;
            preservedTusUploadUrl =
              typeof meta.tusUploadUrl === "string" && meta.tusUploadUrl.length > 0
                ? meta.tusUploadUrl
                : null;
            preservedTusOffset = Number(meta.tusLastConfirmedOffset ?? 0) || 0;
            if (
              meta.uploadCompleted === true &&
              typeof meta.uploadedStoragePath === "string" &&
              meta.uploadedStoragePath === exportStoragePath
            ) {
              let remoteStillExists = true;
              if (typeof storage.exists === "function") {
                try {
                  remoteStillExists = await storage.exists({
                    ownerId: job.userId,
                    bucket: "exports",
                    storagePath: exportStoragePath,
                  });
                } catch {
                  // Fall back safely to re-uploading the preserved local render if exists check transiently fails
                  remoteStillExists = false;
                }
              }
              if (remoteStillExists) {
                reusedCompletedUpload = true;
                preservedUploadResult = {
                  bucket: "exports",
                  storagePath: exportStoragePath,
                  byteLength: Number(meta.uploadedByteLength ?? st.size) || st.size,
                  uploadMode: meta.uploadMode ?? "tus_resumable",
                  tusUploadUrl: preservedTusUploadUrl,
                  resumedFromOffset: 0,
                };
              }
            }
            assembled = {
              engine: meta.engine ?? "local_ffmpeg",
              realFfmpegExecuted: Boolean(meta.realFfmpegExecuted),
              outputPath: candidatePreservedPath,
              outputBytes: null,
              outputBufferedInMemory: false,
              fileSizeBytes: st.size,
              sha256Checksum: actualSha,
              width: meta.width ?? 1920,
              height: meta.height ?? 1080,
              fps: meta.fps ?? fps,
              totalDurationSeconds: meta.totalDurationSeconds ?? estimatedDurationSeconds,
              brandingApplied: meta.brandingApplied ?? true,
              resolutionDisclosure:
                meta.resolutionDisclosure ??
                buildHonestResolutionDisclosure(nativeResolution, exportResolution, fps),
              ffmpegArgs: Array.isArray(meta.ffmpegArgs) ? meta.ffmpegArgs : [],
            };
          }
        }
      }
    } catch {
      // No preserved render present; run normal preflight + assembly.
    }

    const supportsStreamingUpload = typeof storage.uploadFromFile === "function";

    if (!assembled) {
      // 0b. Pre-job RAM & temporary disk safety preflight BEFORE downloading clips or invoking FFmpeg
      const preflight = await resourcePreflightFn({
        targetDir: tempRootDir,
        estimatedDurationSeconds,
        exportResolution,
      });
      resourceWarnings = [...preflight.warnings];
      for (const w of preflight.warnings) {
        warn?.(`[SHAA FFmpeg Worker] [WARN] ${w}`);
      }
      if (!preflight.ok) {
        const err = new Error(
          `Preflight sumber daya lokal gagal sebelum render dimulai: ${preflight.blockers.join(" ")}`
        );
        err.code = "INSUFFICIENT_RESOURCES";
        err.retryable = true;
        throw err;
      }

      await pushProgress(15);

      let downloadedTotalBytes = 0;
      const localClips = [];
      for (let i = 0; i < clipEntries.length; i += 1) {
        const c = clipEntries[i];
        const clipOrder = Math.max(1, Number(c.clipOrder ?? i + 1));
        const rawPath = typeof c.path === "string" && c.path.length > 0 ? c.path : c.storagePath;
        const storagePath = validateStorageObjectPath(job.userId, String(rawPath ?? ""));
        const bucket =
          typeof c.bucket === "string" && c.bucket.length > 0
            ? c.bucket
            : typeof c.storageBucket === "string" && c.storageBucket.length > 0
              ? c.storageBucket
              : "clips";
        const bytes = await storage.download({ ownerId: job.userId, bucket, storagePath });
        downloadedTotalBytes += bytes.byteLength;
        if (downloadedTotalBytes > MAX_TEMP_DIR_BYTES) {
          const err = new Error("Downloaded clips exceed 2 GB worker workspace cap.");
          err.code = "VALIDATION_ERROR";
          err.retryable = false;
          throw err;
        }
        const localName = `clip-${String(clipOrder).padStart(4, "0")}.mp4`;
        const localPath = ensureSafeChildPath(workDir, localName);
        await fsp.writeFile(localPath, bytes);
        localClips.push({
          clipOrder,
          durationSeconds: Number(c.durationSeconds ?? 6),
          localPath,
          cameraDirection: typeof c.cameraDirection === "string" ? c.cameraDirection : undefined,
          promptVisual: typeof c.promptVisual === "string" ? c.promptVisual : undefined,
          shotType: typeof c.shotType === "string" ? c.shotType : undefined,
          hasSpokenDialogue: Boolean(c.hasSpokenDialogue),
          dialogueWordCount: Number(c.dialogueWordCount ?? 0),
        });
      }

      // Owner policy: subtitles are strictly OFF by default unless `includeSubtitles === true`.
      let subtitleLocalPath = null;
      const rawSubtitlePath = payload.subtitlePath ?? payload.subtitleStoragePath ?? null;
      const shouldUseSubtitles = payload.includeSubtitles === true && Boolean(rawSubtitlePath);
      if (shouldUseSubtitles && rawSubtitlePath) {
        const safeSubStorage = validateStorageObjectPath(
          job.userId,
          String(rawSubtitlePath)
        );
        const subtitleBucket =
          typeof payload.subtitleBucket === "string" && payload.subtitleBucket.length > 0
            ? payload.subtitleBucket
            : "subtitles";
        const subBytes = await storage.download({
          ownerId: job.userId,
          bucket: subtitleBucket,
          storagePath: safeSubStorage,
        });
        if (subBytes.byteLength > MAX_SUBTITLE_BYTES) {
          const err = new Error("Subtitle .ass exceeds 16 MB limit.");
          err.code = "VALIDATION_ERROR";
          err.retryable = false;
          throw err;
        }
        subtitleLocalPath = ensureSafeChildPath(workDir, "subtitles.ass");
        await fsp.writeFile(subtitleLocalPath, subBytes);
      }

      const localAudioTracks = [];
      const rawAudioEntries = Array.isArray(payload.audioPaths) ? payload.audioPaths : [];
      for (let i = 0; i < rawAudioEntries.length; i += 1) {
        const a = rawAudioEntries[i];
        if (!a || a.muted) continue;
        const rawAudioPath =
          typeof a.path === "string" && a.path.length > 0 ? a.path : a.storagePath;
        const safeAudioStorage = validateStorageObjectPath(job.userId, String(rawAudioPath ?? ""));
        const audioBucket =
          typeof a.bucket === "string" && a.bucket.length > 0
            ? a.bucket
            : typeof a.storageBucket === "string" && a.storageBucket.length > 0
              ? a.storageBucket
              : "audio";
        const audioBytes = await storage.download({
          ownerId: job.userId,
          bucket: audioBucket,
          storagePath: safeAudioStorage,
        });
        downloadedTotalBytes += audioBytes.byteLength;
        if (downloadedTotalBytes > MAX_TEMP_DIR_BYTES) {
          const err = new Error("Downloaded clips and audio exceed 2 GB worker workspace cap.");
          err.code = "VALIDATION_ERROR";
          err.retryable = false;
          throw err;
        }
        const ext = resolveSafeAudioExtension(safeAudioStorage);
        const localAudioName = `audio-${String(i + 1).padStart(4, "0")}${ext}`;
        const localAudioPath = ensureSafeChildPath(workDir, localAudioName);
        await fsp.writeFile(localAudioPath, audioBytes);
        localAudioTracks.push({
          id: a.id,
          kind: a.kind || "voice",
          localPath: localAudioPath,
          startOffsetSeconds: a.startOffsetSeconds,
          offsetMs: a.offsetMs,
          durationSeconds: a.durationSeconds,
          volume: a.volume,
          fadeInSeconds: a.fadeInSeconds,
          fadeOutSeconds: a.fadeOutSeconds,
          loop: Boolean(a.loop),
          muted: false,
        });
      }

      await pushProgress(40);

      assembled = await assembler.assemble({
        workDir,
        clips: localClips,
        audioTracks: localAudioTracks,
        includeSubtitles: shouldUseSubtitles,
        subtitleLocalPath,
        outputFileName,
        nativeResolution,
        exportResolution,
        aspectRatio,
        framingMode,
        fps,
        targetLufs,
        includeNativeClipAudio,
        nativeAudioVolume,
        endingWindowSeconds: payload.branding?.endingWindowSeconds ?? 3.5,
        cornerPosition: payload.branding?.cornerPosition ?? "top_right",
        visualProfile: payload.visualProfile ?? null,
        motionConfig: payload.motionConfig ?? null,
        audioMode: payload.audioMode,
        intentionalPauseWindows: Array.isArray(payload.intentionalPauseWindows)
          ? payload.intentionalPauseWindows
          : [],
        trimTechnicalTrailingSilence: payload.trimTechnicalTrailingSilence !== false,
        cleanupReplacedSourceClips: true,
        streamOutputOnly: supportsStreamingUpload,
        abortSignal,
      });
    }

    await pushProgress(80);

    let activeTusUploadUrl = preservedTusUploadUrl;
    let activeTusOffset = preservedTusOffset;
    const persistPreservedLocalRender = async ({
      uploadCompleted,
      uploadedStoragePath,
      uploadedByteLength,
      uploadMode,
    }) => {
      try {
        await fsp.mkdir(resolvedPreservedDir, { recursive: true });
        if (!reusedPreservedRender) {
          const sourcePath = assembled.outputPath
            ? assembled.outputPath
            : ensureSafeChildPath(workDir, outputFileName);
          if (fs.existsSync(sourcePath)) {
            try {
              await fsp.rename(sourcePath, candidatePreservedPath);
            } catch {
              await fsp.copyFile(sourcePath, candidatePreservedPath);
            }
          } else if (assembled.outputBytes) {
            await fsp.writeFile(candidatePreservedPath, assembled.outputBytes);
          }
        }
        if (fs.existsSync(candidatePreservedPath)) {
          await fsp.writeFile(
            candidatePreservedMetaPath,
            JSON.stringify(
              {
                jobId: job.id,
                exportStoragePath,
                sha256Checksum: assembled.sha256Checksum,
                fileSizeBytes: assembled.fileSizeBytes,
                tusUploadUrl: activeTusUploadUrl,
                tusLastConfirmedOffset: activeTusOffset,
                uploadCompleted: Boolean(uploadCompleted),
                uploadedStoragePath: uploadedStoragePath ?? null,
                uploadedByteLength: Number(uploadedByteLength ?? 0) || 0,
                uploadMode: uploadMode ?? null,
                nativeResolution,
                exportResolution,
                resolutionDisclosure: assembled.resolutionDisclosure,
                width: assembled.width,
                height: assembled.height,
                aspectRatio,
                fps: assembled.fps,
                totalDurationSeconds: assembled.totalDurationSeconds,
                brandingApplied: assembled.brandingApplied,
                engine: assembled.engine,
                realFfmpegExecuted: assembled.realFfmpegExecuted,
                preservedAt: nowFn().toISOString(),
              },
              null,
              2
            ),
            "utf8"
          );
          preservedLocalOutputPath = candidatePreservedPath;
          preservedMetaPath = candidatePreservedMetaPath;
        }
      } catch {
        // Best-effort preservation; caller rethrows original error.
      }
    };

    let uploadResult = null;
    let savedLocalExportMeta = null;

    if (isLocalDirectExport) {
      // LOCAL-DIRECT MODE: Save full-quality MP4 straight to owner's Downloads folder
      // (zero Supabase Storage `exports` upload -> zero 50 MB Free Tier limit, full CRF 18 quality!).
      const resolvedLocalDir = path.resolve(localExportsDir || DEFAULT_LOCAL_EXPORTS_DIR);
      await fsp.mkdir(resolvedLocalDir, { recursive: true });
      const finalLocalPath = ensureSafeChildPath(resolvedLocalDir, cleanLocalFileName);
      const stagingLocalPath = ensureSafeChildPath(
        resolvedLocalDir,
        `${cleanLocalFileName}.tmp-${crypto.randomBytes(4).toString("hex")}`
      );
      try {
        if (assembled.outputPath && fs.existsSync(assembled.outputPath)) {
          await fsp.copyFile(assembled.outputPath, stagingLocalPath);
        } else if (assembled.outputBytes) {
          await fsp.writeFile(stagingLocalPath, assembled.outputBytes);
        } else {
          const fallbackPath = ensureSafeChildPath(workDir, outputFileName);
          await fsp.copyFile(fallbackPath, stagingLocalPath);
        }
        await fsp.rename(stagingLocalPath, finalLocalPath);
      } catch (localSaveErr) {
        await fsp.unlink(stagingLocalPath).catch(() => {});
        await persistPreservedLocalRender({
          uploadCompleted: false,
          uploadedStoragePath: null,
          uploadedByteLength: 0,
          uploadMode: "local_direct",
        });
        throw localSaveErr;
      }

      // Mandatory integrity verification on final disk file BEFORE DB completion or cloud clip cleanup!
      const savedStat = await fsp.stat(finalLocalPath);
      const savedSha = await computeFileSha256Stream(finalLocalPath);
      if (
        !savedStat.isFile() ||
        savedStat.size <= 0 ||
        savedStat.size !== assembled.fileSizeBytes ||
        savedSha !== assembled.sha256Checksum
      ) {
        await fsp.unlink(finalLocalPath).catch(() => {});
        const err = new Error(
          `Local export verification failed for '${finalLocalPath}' (size=${savedStat.size}, expected=${assembled.fileSizeBytes}).`
        );
        err.code = "LOCAL_EXPORT_VERIFY_FAILED";
        err.retryable = true;
        throw err;
      }

      await pushProgress(92);
      uploadResult = {
        bucket: "exports",
        storagePath: exportStoragePath,
        byteLength: savedStat.size,
        uploadMode: "local_direct",
        tusUploadUrl: null,
        resumedFromOffset: 0,
      };
      savedLocalExportMeta = {
        deliveryMode: "local_direct",
        localFilePath: finalLocalPath,
        fileName: cleanLocalFileName,
        fileSizeBytes: savedStat.size,
        sha256Checksum: savedSha,
        savedAt: nowFn().toISOString(),
        storageCleanedUp: false,
        cleanedClipCount: 0,
        cleanedAudioCount: 0,
      };
    } else if (reusedCompletedUpload && preservedUploadResult) {
      uploadResult = preservedUploadResult;
    } else {
      try {
        if (supportsStreamingUpload && assembled.outputPath) {
          uploadResult = await storage.uploadFromFile({
            ownerId: job.userId,
            bucket: "exports",
            storagePath: exportStoragePath,
            localFilePath: assembled.outputPath,
            fileSizeBytes: assembled.fileSizeBytes,
            contentType: "video/mp4",
            resumeUploadUrl: activeTusUploadUrl,
            abortSignal,
            onTusSessionCreated: (url) => {
              activeTusUploadUrl = url;
            },
            onUploadProgress: async (info) => {
              activeTusOffset = info.uploadedBytes;
              if (info.tusUploadUrl) activeTusUploadUrl = info.tusUploadUrl;
              const pct =
                info.totalBytes > 0
                  ? 80 + Math.min(18, Math.floor((info.uploadedBytes / info.totalBytes) * 18))
                  : 85;
              await pushProgress(pct);
            },
          });
        } else {
          const uploadBytes =
            assembled.outputBytes ?? new Uint8Array(await fsp.readFile(assembled.outputPath));
          uploadResult = await storage.upload({
            ownerId: job.userId,
            bucket: "exports",
            storagePath: exportStoragePath,
            bytes: uploadBytes,
            contentType: "video/mp4",
          });
        }
      } catch (uploadErr) {
        if (uploadErr && typeof uploadErr === "object") {
          if ("tusUploadUrl" in uploadErr && typeof uploadErr.tusUploadUrl === "string") {
            activeTusUploadUrl = uploadErr.tusUploadUrl;
          }
          if (
            "lastConfirmedOffset" in uploadErr &&
            typeof uploadErr.lastConfirmedOffset === "number"
          ) {
            activeTusOffset = uploadErr.lastConfirmedOffset;
          }
        }
        // CRITICAL: Preserve verified local render + active TUS resume URL BEFORE finally cleans up workDir!
        await persistPreservedLocalRender({
          uploadCompleted: false,
          uploadedStoragePath: null,
          uploadedByteLength: 0,
          uploadMode: null,
        });
        throw uploadErr;
      }
    }

    const completedAt = nowFn().toISOString();
    let videoAssetId;
    try {
      const completed = await queue.completeAssemblyJob({
        job,
        asset: {
          storageBucket: "exports",
          storagePath: exportStoragePath,
          fileSizeBytes: assembled.fileSizeBytes,
          sha256Checksum: assembled.sha256Checksum,
          nativeResolution,
          exportResolution,
          resolutionDisclosure: assembled.resolutionDisclosure,
          aspectRatio,
          fps: assembled.fps,
          durationSeconds: assembled.totalDurationSeconds,
          brandingApplied: assembled.brandingApplied,
          engine: assembled.engine,
          realFfmpegExecuted: assembled.realFfmpegExecuted,
          ...(savedLocalExportMeta ? { localExport: savedLocalExportMeta } : {}),
          ...(typeof assembled.trailingSilenceTrimmedSeconds === "number"
            ? { trailingSilenceTrimmedSeconds: assembled.trailingSilenceTrimmedSeconds }
            : {}),
          ...(assembled.qualityGate ? { qualityGate: assembled.qualityGate } : {}),
        },
        completedAt,
      });
      videoAssetId = completed.videoAssetId;
    } catch (completeErr) {
      const isLeaseLost = Boolean(
        completeErr &&
          typeof completeErr === "object" &&
          "code" in completeErr &&
          completeErr.code === "LEASE_LOST"
      );
      if (!isLeaseLost) {
        await persistPreservedLocalRender({
          uploadCompleted: true,
          uploadedStoragePath: exportStoragePath,
          uploadedByteLength: uploadResult?.byteLength ?? assembled.fileSizeBytes,
          uploadMode: uploadResult?.uploadMode ?? "tus_resumable",
        });
      }
      throw completeErr;
    }

    // Post-completion cloud temp media cleanup (ONLY in `local_direct` mode, ONLY after local MP4
    // checksum & DB completion succeeded, NEVER touches mascots/references/auditions or other runs!).
    let cleanedClipCount = 0;
    let cleanedAudioCount = 0;
    if (
      isLocalDirectExport &&
      cleanupCloudTempMedia &&
      job.jobType !== "teaser_assembly" &&
      typeof storage.removeObjects === "function"
    ) {
      try {
        const tempClipPaths = [];
        for (const c of clipEntries) {
          const bucket =
            typeof c?.bucket === "string" && c.bucket
              ? c.bucket
              : typeof c?.storageBucket === "string" && c.storageBucket
                ? c.storageBucket
                : "clips";
          const rawPath = typeof c?.path === "string" && c.path ? c.path : c?.storagePath;
          if (bucket === "clips" && typeof rawPath === "string" && rawPath.trim()) {
            tempClipPaths.push(rawPath.trim());
          }
        }
        if (tempClipPaths.length > 0) {
          const clipRes = await storage.removeObjects({
            ownerId: job.userId,
            bucket: "clips",
            paths: tempClipPaths,
          });
          cleanedClipCount = Array.isArray(clipRes?.removed) ? clipRes.removed.length : 0;
        }

        const rawAudioEntries = Array.isArray(payload.audioPaths) ? payload.audioPaths : [];
        const tempAudioPaths = [];
        for (const a of rawAudioEntries) {
          const bucket =
            typeof a?.bucket === "string" && a.bucket
              ? a.bucket
              : typeof a?.storageBucket === "string" && a.storageBucket
                ? a.storageBucket
                : "audio";
          const rawPath = typeof a?.path === "string" && a.path ? a.path : a?.storagePath;
          if (
            bucket === "audio" &&
            typeof rawPath === "string" &&
            rawPath.trim() &&
            !/\/(?:auditions|voice-bible|mascots|references)\//i.test(rawPath)
          ) {
            tempAudioPaths.push(rawPath.trim());
          }
        }
        if (tempAudioPaths.length > 0) {
          const audioRes = await storage.removeObjects({
            ownerId: job.userId,
            bucket: "audio",
            paths: tempAudioPaths,
          });
          cleanedAudioCount = Array.isArray(audioRes?.removed) ? audioRes.removed.length : 0;
        }

        if (savedLocalExportMeta) {
          savedLocalExportMeta = {
            ...savedLocalExportMeta,
            storageCleanedUp: true,
            cleanedClipCount,
            cleanedAudioCount,
            cleanedAt: nowFn().toISOString(),
          };
          if (typeof queue.recordRunLocalExportCleanup === "function" && job.productionRunId) {
            await queue.recordRunLocalExportCleanup({
              userId: job.userId,
              productionRunId: job.productionRunId,
              cleanupPatch: {
                storageCleanedUp: true,
                cleanedClipCount,
                cleanedAudioCount,
                cleanedAt: savedLocalExportMeta.cleanedAt,
              },
            });
          }
        }
      } catch (cleanupErr) {
        warn?.(
          `[SHAA FFmpeg Worker] [WARN] Non-fatal temp cloud media cleanup issue (local MP4 safely saved): ${sanitizeSecrets(cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr))}`
        );
      }
    }

    // Clean preserved local copy ONLY after both delivery (local save or Storage upload) and DB completion succeeded
    if (preservedLocalOutputPath) {
      await fsp.unlink(preservedLocalOutputPath).catch(() => {});
    }
    if (preservedMetaPath) {
      await fsp.unlink(preservedMetaPath).catch(() => {});
    }

    return {
      status: "completed",
      jobId: job.id,
      videoAssetId,
      exportStoragePath,
      deliveryMode: isLocalDirectExport ? "local_direct" : "cloud_storage",
      localFilePath: savedLocalExportMeta?.localFilePath ?? null,
      cleanedClipCount,
      cleanedAudioCount,
      uploadMode: uploadResult?.uploadMode ?? "stream_direct",
      resumedFromOffset: uploadResult?.resumedFromOffset ?? 0,
      preservedLocalOutputPath: null,
      reusedPreservedRender,
      reusedCompletedUpload,
      resourceWarnings,
      sha256Checksum: assembled.sha256Checksum,
      fileSizeBytes: assembled.fileSizeBytes,
      engine: assembled.engine,
      realFfmpegExecuted: assembled.realFfmpegExecuted,
      recoveredFromStaleLease: Boolean(job.recoveredFromStaleLease),
      ffmpegArgs: assembled.ffmpegArgs,
      workDir,
      workDirCleaned: true,
    };
  } catch (err) {
    const isShutdownRecovery = Boolean(
      abortSignal?.aborted ||
        (err &&
          typeof err === "object" &&
          (("immediateRecovery" in err && err.immediateRecovery === true) ||
            ("code" in err && err.code === "WORKER_RESTARTED")))
    );
    const errorCode = isShutdownRecovery
      ? "WORKER_RESTARTED"
      : err && typeof err === "object" && "code" in err && typeof err.code === "string"
        ? err.code
        : "WORKER_ERROR";
    const retryable = isShutdownRecovery
      ? true
      : err && typeof err === "object" && "retryable" in err
        ? Boolean(err.retryable)
        : true;
    const baseErrorMessage = sanitizeSecrets(err instanceof Error ? err.message : String(err));
    const errorMessage = preservedLocalOutputPath
      ? `${baseErrorMessage} [Local render preserved safely at: ${preservedLocalOutputPath}]`
      : baseErrorMessage;

    const shouldRetry = isShutdownRecovery || (retryable && job.attemptCount < job.maxAttempts);
    const nextStatus = shouldRetry ? "retrying" : "failed";
    const nextRetryAt = shouldRetry
      ? isShutdownRecovery
        ? nowFn().toISOString()
        : new Date(nowFn().getTime() + computeRetryBackoffMs(job.attemptCount)).toISOString()
      : null;

    // Never attempt to mark a job failed when its lease was already lost to another worker or completed
    if (errorCode !== "LEASE_LOST") {
      await queue.failAssemblyJob({
        job,
        nextStatus,
        nextRetryAt,
        errorCode,
        errorMessage,
      });
    }

    return {
      status: nextStatus,
      jobId: job.id,
      errorCode,
      errorMessage,
      preservedLocalOutputPath,
      reusedPreservedRender,
      reusedCompletedUpload,
      resourceWarnings,
      attemptCount: job.attemptCount,
      nextRetryAt,
      workDir,
      workDirCleaned: true,
    };
  } finally {
    onJobLifecycle?.("released", job.id);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Self-contained local runtime verification (`--mock-self-test`).
 * Zero live DB writes, zero paid API calls, explicit `realFfmpegExecuted: false`!
 */
export async function runMockSelfTest() {
  const ownerId = "00000000-0000-4000-8000-000000000001";
  const projectId = "00000000-0000-4000-8000-000000000010";
  const runId = "00000000-0000-4000-8000-000000000099";
  const tempRootDir = path.join(
    os.tmpdir(),
    `shaa-worker-selftest-${crypto.randomBytes(4).toString("hex")}`
  );
  const checks = [];

  try {
    // 1. Path traversal & cross-owner check
    let traversalBlocked = false;
    try {
      ensureSafeChildPath(tempRootDir, "../../etc/passwd");
    } catch {
      traversalBlocked = true;
    }
    let crossOwnerBlocked = false;
    try {
      validateStorageObjectPath(ownerId, "other-owner/clip.mp4");
    } catch {
      crossOwnerBlocked = true;
    }
    if (!traversalBlocked || !crossOwnerBlocked) {
      throw new Error("Path safety check failed.");
    }
    checks.push("path_traversal_and_cross_owner_blocked");

    // 2. In-memory queue + storage harness
    const blobs = new Map();
    blobs.set(
      `clips/${ownerId}/${projectId}/clip-1.mp4`,
      new Uint8Array(Buffer.from("MOCK_MP4_CLIP_01_PAYLOAD"))
    );
    blobs.set(
      `clips/${ownerId}/${projectId}/clip-2.mp4`,
      new Uint8Array(Buffer.from("MOCK_MP4_CLIP_02_PAYLOAD"))
    );
    blobs.set(
      `subtitles/${ownerId}/${projectId}/ep01.ass`,
      new Uint8Array(
        Buffer.from(
          "[Script Info]\nTitle: SelfTest\n[Events]\nDialogue: 0,0:00:00.00,0:00:02.00,Neoz,,0,0,0,,Test\n"
        )
      )
    );

    const storage = {
      async download({ ownerId: oid, bucket, storagePath }) {
        const safe = validateStorageObjectPath(oid, storagePath);
        const found = blobs.get(`${bucket}/${safe}`);
        if (!found) throw new Error(`Missing fixture blob: ${bucket}/${safe}`);
        return found;
      },
      async upload({ ownerId: oid, bucket, storagePath, bytes }) {
        const safe = validateStorageObjectPath(oid, storagePath);
        blobs.set(`${bucket}/${safe}`, bytes);
        return { bucket, storagePath: safe, byteLength: bytes.byteLength };
      },
    };

    const mockJobs = [
      {
        id: "job-selftest-1",
        userId: ownerId,
        projectId,
        episodeId: null,
        productionRunId: runId,
        jobType: "video_assembly",
        status: "queued",
        progress: 0,
        attemptCount: 0,
        maxAttempts: 3,
        nextRetryAt: null,
        workerId: null,
        leaseToken: null,
        leaseExpiresAt: null,
        payload: {
          nativeResolution: "2K",
          exportResolution: "1080p",
          aspectRatio: "16:9",
          fps: 24,
          targetLufs: -14,
          subtitleStoragePath: `${ownerId}/${projectId}/ep01.ass`,
          clips: [
            {
              clipOrder: 1,
              durationSeconds: 8,
              storageBucket: "clips",
              storagePath: `${ownerId}/${projectId}/clip-1.mp4`,
            },
            {
              clipOrder: 2,
              durationSeconds: 8,
              storageBucket: "clips",
              storagePath: `${ownerId}/${projectId}/clip-2.mp4`,
            },
          ],
        },
      },
    ];

    const completedAssets = [];
    const queue = {
      async claimNextAssemblyJob({ workerId, leaseDurationMs, nowIso }) {
        const nowMs = Date.parse(nowIso);
        const found = mockJobs.find((j) => {
          if (j.status === "queued") return true;
          if (j.status === "retrying") {
            return !j.nextRetryAt || Date.parse(j.nextRetryAt) <= nowMs;
          }
          if (j.status === "processing") {
            return j.leaseExpiresAt && Date.parse(j.leaseExpiresAt) <= nowMs;
          }
          return false;
        });
        if (!found) return null;
        const recovered = found.status === "processing";
        found.status = "processing";
        found.workerId = workerId;
        found.leaseToken = crypto.randomUUID();
        found.leaseExpiresAt = new Date(nowMs + leaseDurationMs).toISOString();
        found.attemptCount += 1;
        return { ...found, recoveredFromStaleLease: recovered };
      },
      async renewLeaseAndProgress({ jobId, workerId, leaseToken, progress, leaseExpiresAt }) {
        const j = mockJobs.find(
          (row) =>
            row.id === jobId &&
            row.workerId === workerId &&
            row.leaseToken === leaseToken &&
            row.status === "processing"
        );
        if (!j) return false;
        j.progress = progress;
        j.leaseExpiresAt = leaseExpiresAt;
        return true;
      },
      async completeAssemblyJob({ job, asset }) {
        const j = mockJobs.find((row) => row.id === job.id);
        j.status = "completed";
        j.progress = 100;
        j.leaseToken = null;
        j.leaseExpiresAt = null;
        const videoAssetId = `asset-${completedAssets.length + 1}`;
        completedAssets.push({ videoAssetId, ...asset });
        return { videoAssetId };
      },
      async failAssemblyJob({ job, nextStatus, nextRetryAt, errorCode, errorMessage }) {
        const j = mockJobs.find((row) => row.id === job.id);
        j.status = nextStatus;
        j.nextRetryAt = nextRetryAt;
        j.leaseToken = null;
        j.leaseExpiresAt = null;
        j.errorCode = errorCode;
        j.errorMessage = errorMessage;
      },
    };

    const mockFixtureAssembler = {
      id: "mock_fixture",
      realFfmpegExecuted: false,
      async assemble({
        workDir,
        clips,
        subtitleLocalPath,
        outputFileName,
        nativeResolution,
        exportResolution,
        aspectRatio,
        fps,
        targetLufs,
      }) {
        const buffers = [];
        for (const c of clips) {
          const checked = await validateLocalFile(workDir, c.localPath);
          buffers.push(await fsp.readFile(checked.resolvedPath));
        }
        const totalDurationSeconds = clips.reduce((a, c) => a + c.durationSeconds, 0);
        const outputPath = ensureSafeChildPath(workDir, outputFileName);
        const { args, width, height, fps: safeFps } = buildFfmpegArgs({
          concatListPath: ensureSafeChildPath(workDir, "concat-list.txt"),
          outputPath,
          subtitlePath: subtitleLocalPath,
          exportResolution,
          aspectRatio,
          fps,
          totalDurationSeconds,
          targetLufs,
        });
        const ftyp = Buffer.from([
          0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
        ]);
        const combined = new Uint8Array(Buffer.concat([ftyp, ...buffers]));
        await fsp.writeFile(outputPath, combined);
        const sha256Checksum = crypto.createHash("sha256").update(combined).digest("hex");
        return {
          engine: "mock_fixture",
          realFfmpegExecuted: false,
          outputBytes: combined,
          fileSizeBytes: combined.byteLength,
          sha256Checksum,
          width,
          height,
          fps: safeFps,
          totalDurationSeconds,
          brandingApplied: true,
          resolutionDisclosure: buildHonestResolutionDisclosure(
            nativeResolution,
            exportResolution,
            safeFps
          ),
          ffmpegArgs: args,
        };
      },
    };

    // 3. Test duplicate-claim prevention (worker B cannot claim while worker A holds lease)
    const now0 = new Date("2026-12-06T12:00:00.000Z");
    const claimA = await queue.claimNextAssemblyJob({
      workerId: "worker-a",
      leaseDurationMs: 60_000,
      nowIso: now0.toISOString(),
    });
    const claimB = await queue.claimNextAssemblyJob({
      workerId: "worker-b",
      leaseDurationMs: 60_000,
      nowIso: new Date(now0.getTime() + 10_000).toISOString(),
    });
    if (!claimA || claimB !== null) {
      throw new Error("Duplicate-claim prevention failed.");
    }
    checks.push("duplicate_claim_prevented");

    // 3b. Verify resource preflight guard deterministically (blocks critically low RAM/disk)
    const lowResCheck = await checkWorkerResourcePreflight({
      targetDir: tempRootDir,
      estimatedDurationSeconds: 600,
      exportResolution: "1080p",
      freeMemBytes: 256 * MIB,
      totalMemBytes: 8 * GIB,
      freeDiskBytes: 512 * MIB,
    });
    if (lowResCheck.ok || lowResCheck.blockers.length < 2) {
      throw new Error("Resource preflight guard check failed.");
    }
    const selfTestPreflight = () =>
      checkWorkerResourcePreflight({
        targetDir: tempRootDir,
        estimatedDurationSeconds: 16,
        exportResolution: "1080p",
        freeMemBytes: 2 * GIB,
        totalMemBytes: 8 * GIB,
        freeDiskBytes: 20 * GIB,
      });

    // 4. Test stale-lease recovery & full worker tick after lease expires
    const afterExpiry = new Date(now0.getTime() + 120_000);
    const tickRes = await runWorkerTick({
      queue,
      storage,
      assembler: mockFixtureAssembler,
      workerId: "worker-b",
      tempRootDir,
      leaseDurationMs: 60_000,
      nowFn: () => afterExpiry,
      resourcePreflightFn: selfTestPreflight,
    });
    if (
      tickRes.status !== "completed" ||
      !tickRes.recoveredFromStaleLease ||
      tickRes.realFfmpegExecuted !== false ||
      !tickRes.sha256Checksum ||
      tickRes.sha256Checksum.length !== 64
    ) {
      throw new Error(`Stale-lease recovery tick failed: ${JSON.stringify(tickRes)}`);
    }
    if (fs.existsSync(tickRes.workDir)) {
      throw new Error("Temp workspace directory was NOT cleaned up after completion.");
    }
    const vfIdx = tickRes.ffmpegArgs.indexOf("-vf");
    const vfStr = vfIdx >= 0 ? tickRes.ffmpegArgs[vfIdx + 1] : "";
    const afIdx = tickRes.ffmpegArgs.indexOf("-af");
    const afStr = afIdx >= 0 ? tickRes.ffmpegArgs[afIdx + 1] : "";
    if (
      !vfStr.includes("flags=lanczos:force_original_aspect_ratio=decrease") ||
      !vfStr.includes("color=#090A0F") ||
      !vfStr.includes("fps=24") ||
      !vfStr.includes("ShaaProduction") ||
      !vfStr.includes("between(t,") ||
      !afStr.includes("loudnorm=I=-14")
    ) {
      throw new Error("FFmpeg filtergraph validation failed.");
    }
    checks.push("stale_lease_recovered_and_completed");
    checks.push("ffmpeg_filtergraph_24fps_lanczos_14lufs_branding_verified");
    checks.push("temp_dir_cleaned_on_success");

    // 5. Test bounded exponential retry & terminal failure + temp cleanup on error
    mockJobs.push({
      id: "job-selftest-retry",
      userId: ownerId,
      projectId,
      episodeId: null,
      productionRunId: runId,
      jobType: "teaser_assembly",
      status: "queued",
      progress: 0,
      attemptCount: 0,
      maxAttempts: 2,
      nextRetryAt: null,
      workerId: null,
      leaseToken: null,
      leaseExpiresAt: null,
      payload: {
        clips: [
          {
            clipOrder: 1,
            durationSeconds: 6,
            storageBucket: "clips",
            storagePath: `${ownerId}/${projectId}/clip-1.mp4`,
          },
        ],
      },
    });

    const failingAssembler = {
      id: "mock_fail",
      realFfmpegExecuted: false,
      async assemble() {
        const e = new Error("Simulated transient error Bearer sk_secret_test_12345");
        e.code = "FFMPEG_FAILED";
        e.retryable = true;
        throw e;
      },
    };

    const fail1 = await runWorkerTick({
      queue,
      storage,
      assembler: failingAssembler,
      workerId: "worker-c",
      tempRootDir,
      nowFn: () => afterExpiry,
      resourcePreflightFn: selfTestPreflight,
    });
    if (
      fail1.status !== "retrying" ||
      !fail1.nextRetryAt ||
      fail1.errorMessage.includes("sk_secret_test") ||
      fs.existsSync(fail1.workDir)
    ) {
      throw new Error(`Retry attempt 1 check failed: ${JSON.stringify(fail1)}`);
    }

    const afterBackoff = new Date(Date.parse(fail1.nextRetryAt) + 1000);
    const fail2 = await runWorkerTick({
      queue,
      storage,
      assembler: failingAssembler,
      workerId: "worker-c",
      tempRootDir,
      nowFn: () => afterBackoff,
      resourcePreflightFn: selfTestPreflight,
    });
    if (fail2.status !== "failed" || fail2.nextRetryAt !== null || fs.existsSync(fail2.workDir)) {
      throw new Error(`Terminal failure check failed: ${JSON.stringify(fail2)}`);
    }
    checks.push("retry_backoff_secret_redaction_and_cleanup_verified");

    return {
      ok: true,
      realFfmpegExecuted: false,
      liveDbTouched: false,
      paidApiCalls: 0,
      checks,
      uploadedExportKey: `exports/${tickRes.exportStoragePath}`,
      sha256Checksum: tickRes.sha256Checksum,
    };
  } finally {
    await fsp.rm(tempRootDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Executes the worker startup preflight and fail-closed Supabase target guard
 * BEFORE initializing any Supabase client, queue adapter, or Storage adapter.
 *
 * Extracted as an injectable helper so unit tests can verify `--check`, `--once`,
 * and `--poll` fail-closed behavior with zero live database connections or paid API calls.
 */
export async function runWorkerStartup({
  argv = process.argv.slice(2),
  execArgv = process.execArgv,
  cwd = process.cwd(),
  env = process.env,
  checkBinaryFn = (bin) => checkFfmpegBinary(bin),
  resolveFontFn = (opts) => resolveFfmpegFontFile(opts),
  createSupabaseClientFn,
  createQueueAdapterFn = createSupabaseQueueAdapter,
  createStorageAdapterFn = createSupabaseStorageAdapter,
  createAssemblerFn = createRealFfmpegAssembler,
  runTickFn = runWorkerTick,
  log = console.log,
  warn = console.warn,
  errorLog = console.error,
} = {}) {
  const initialOpts = parseCliArgs(argv, env);

  // Pure in-memory self-test NEVER loads `.env.local` or connects to Supabase
  if (initialOpts.mode === "mock_self_test") {
    const result = await runMockSelfTest();
    log("[SHAA FFmpeg Worker] --mock-self-test PASS");
    log(JSON.stringify(result, null, 2));
    return { exitCode: 0, mode: "mock_self_test", guard: null, envLoad: null };
  }

  // 1. Load environment strictly respecting `--env-file` (NEVER fallback to `.env.local`)
  const envLoad = loadWorkerEnv({
    rootDir: cwd,
    envFile: initialOpts.envFile,
    envFileError: initialOpts.envFileError,
    execArgv,
    targetEnv: env,
  });

  if (!envLoad.ok) {
    errorLog(`[SHAA FFmpeg Worker] ${envLoad.message}`);
    return {
      exitCode: 1,
      mode: initialOpts.mode,
      code: envLoad.code,
      envLoad,
      guard: null,
      clientInitialized: false,
    };
  }

  // Re-parse CLI opts after loading env file so WORKER_ID / WORKER_POLL_SECONDS / etc. apply
  const opts = parseCliArgs(argv, env);
  const resolvedBin = resolveFfmpegBinaryPath(undefined, env);
  const ff = await checkBinaryFn(resolvedBin);
  const resolvedFont = resolveFontFn({ env });

  // 2. Fail-closed Supabase target guard (enforced on --check, --once, and --poll!)
  const guard = validateSupabaseTargetGuard(env);
  const envSourceLabel =
    envLoad.source === "explicit_env_file"
      ? `explicit (${path.basename(envLoad.filePath || opts.envFile || "")}; .env.local disabled)`
      : envLoad.source === "node_exec_env_file"
        ? "node --env-file (.env.local disabled)"
        : envLoad.source === "env_local"
          ? "default (.env.local)"
          : "process.env only";

  const startupResources = await checkWorkerResourcePreflight({
    targetDir: opts.tempDir,
    estimatedDurationSeconds: 600,
    exportResolution: "1080p",
  });
  const startupFreeRamGb = Math.round((startupResources.freeMemBytes / GIB) * 100) / 100;
  const startupTotalRamGb = Math.round((startupResources.totalMemBytes / GIB) * 100) / 100;
  const startupFreeDiskGb =
    startupResources.freeDiskBytes !== null
      ? Math.round((startupResources.freeDiskBytes / GIB) * 100) / 100
      : null;

  log("[SHAA FFmpeg Worker] Environment preflight:");
  log(`  - Worker ID      : ${opts.workerId}`);
  log(`  - Mode           : ${opts.mode}`);
  log(`  - Concurrency    : 1 (hard-locked for 10-minute 1080p RAM/CPU safety)`);
  log(`  - Env source     : ${envSourceLabel}`);
  log(`  - Temp Root      : ${opts.tempDir}`);
  log(
    `  - Export Delivery: ${opts.exportDeliveryMode === "local_direct" ? `LOCAL_DIRECT -> ${opts.localExportsDir} (full CRF 18, bebas batas 50 MB; temp cloud cleanup=${opts.cleanupCloudTempMedia ? "ON" : "OFF"})` : "CLOUD_STORAGE (Supabase exports bucket)"}`
  );
  log(
    `  - Host Resources : RAM free ${startupFreeRamGb} / ${startupTotalRamGb} GB | TEMP disk free ${startupFreeDiskGb !== null ? `${startupFreeDiskGb} GB` : "unknown"}`
  );
  log(
    `  - FFmpeg binary  : ${ff.available ? `READY (${ff.binaryPath} -> ${ff.version})` : `NOT INSTALLED ON PATH (${ff.binaryPath})`}`
  );
  log(
    `  - Drawtext font  : ${resolvedFont ? `READY (${resolvedFont})` : "DEFAULT FONTCONFIG (set FFMPEG_FONT_FILE if needed)"}`
  );
  log(
    `  - Supabase ref   : ${guard.maskedActualRef} (expected: ${guard.maskedExpectedRef ?? "(missing)"}, forbidden guards: ${guard.forbiddenConfiguredCount})`
  );
  log(`  - Supabase guard : ${guard.ok ? "VERIFIED (fail-closed)" : `BLOCKED (${guard.code})`}`);
  log(
    `  - Supabase queue : ${guard.ok && guard.hasSecretKey ? "CONFIGURED (service_role server-only)" : guard.hasSecretKey ? "BLOCKED BY TARGET GUARD" : "MISSING SUPABASE_SECRET_KEY"}`
  );
  log("  - Paid API calls : DISABLED ($0.00 / Rp 0 — assembly & private Storage only)");
  for (const w of [...startupResources.warnings, ...startupResources.blockers]) {
    warn(`  - [RESOURCE WARN] ${w}`);
  }

  if (!guard.ok) {
    errorLog(`\n[SHAA FFmpeg Worker] ${guard.message}`);
    errorLog("Operasi dihentikan dengan exit code 1 sebelum inisialisasi queue adapter atau database.");
    return {
      exitCode: 1,
      mode: opts.mode,
      code: guard.code,
      envLoad,
      guard,
      clientInitialized: false,
    };
  }

  if (opts.mode === "check") {
    if (!ff.available) {
      warn(`\n[SHAA FFmpeg Worker] ${WINDOWS_INSTALL_HINT}`);
      warn(
        "Untuk memverifikasi runtime worker lokal tanpa FFmpeg, jalankan: npm run worker:ffmpeg:test"
      );
    } else if (!guard.hasSecretKey) {
      warn(
        "\n[SHAA FFmpeg Worker] Target Supabase terverifikasi, namun SUPABASE_SECRET_KEY belum tersedia."
      );
    } else {
      log(
        `\n[SHAA FFmpeg Worker] Siap pada target ${guard.maskedActualRef}. Gunakan \`--once\` atau \`--poll=10\` untuk memproses antrean.`
      );
    }
    return {
      exitCode: 0,
      mode: "check",
      code: "OK",
      envLoad,
      guard,
      clientInitialized: false,
    };
  }

  if (!ff.available) {
    errorLog(`\n[SHAA FFmpeg Worker] ${WINDOWS_INSTALL_HINT}`);
    errorLog("Tidak ada job yang diklaim karena binary FFmpeg belum tersedia.");
    return {
      exitCode: 1,
      mode: opts.mode,
      code: "FFMPEG_UNAVAILABLE",
      envLoad,
      guard,
      clientInitialized: false,
    };
  }

  if (!guard.hasSecretKey || !guard.normalizedUrl) {
    errorLog(
      "[SHAA FFmpeg Worker] SUPABASE_URL atau SUPABASE_SECRET_KEY belum tersedia pada sumber environment aktif."
    );
    return {
      exitCode: 1,
      mode: opts.mode,
      code: "MISSING_SUPABASE_SECRET_KEY",
      envLoad,
      guard,
      clientInitialized: false,
    };
  }

  const supabaseSecretKey = String(env.SUPABASE_SECRET_KEY).trim();
  const supabase = createSupabaseClientFn
    ? await createSupabaseClientFn(guard.normalizedUrl, supabaseSecretKey)
    : await (async () => {
        const { createClient } = await import("@supabase/supabase-js");
        return createClient(guard.normalizedUrl, supabaseSecretKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
      })();

  const queue = createQueueAdapterFn(supabase);
  const storage = createStorageAdapterFn(supabase, {
    supabaseUrl: guard.normalizedUrl,
    supabaseSecretKey,
  });
  const assembler = createAssemblerFn({ binaryPath: resolvedBin, fontFile: resolvedFont });
  const leaseDurationMs = opts.leaseSeconds * 1000;
  const heartbeatIntervalMs = Math.max(10_000, Math.floor(leaseDurationMs / 3));

  if (opts.mode === "once") {
    const res = await runTickFn({
      queue,
      storage,
      assembler,
      workerId: opts.workerId,
      tempRootDir: opts.tempDir,
      exportDeliveryMode: opts.exportDeliveryMode,
      localExportsDir: opts.localExportsDir,
      cleanupCloudTempMedia: opts.cleanupCloudTempMedia,
      leaseDurationMs,
      heartbeatIntervalMs,
    });
    log(
      `[SHAA FFmpeg Worker] --once result: ${res.status}${res.jobId ? ` (job=${res.jobId})` : ""}${res.localFilePath ? ` | SAVED LOCAL: ${res.localFilePath}` : ""}${res.cleanedClipCount ? ` | cloud clips cleaned=${res.cleanedClipCount}` : ""}`
    );
    return {
      exitCode: res.status === "failed" ? 1 : 0,
      mode: "once",
      code: res.status === "failed" ? "JOB_FAILED" : "OK",
      envLoad,
      guard,
      clientInitialized: true,
    };
  }

  // Polling loop with graceful SIGINT / SIGTERM shutdown, fast restart lease release, and optional localhost liveness probe
  let stopping = false;
  let wakeSleep = null;
  let activeJobId = null;
  let lastPollAt = new Date().toISOString();
  const startedAtMs = Date.now();
  let activeAbortController = null;
  let shutdownGraceTimer = null;

  let healthServer = null;
  if (opts.healthPort) {
    healthServer = await startLocalHealthServer({
      port: opts.healthPort,
      getStatus: () => ({
        ok: true,
        status: stopping ? "stopping" : activeJobId ? "processing" : "idle",
        workerId: opts.workerId,
        targetSupabaseRef: guard.maskedActualRef,
        activeJobId,
        lastPollAt,
        uptimeSeconds: Math.round((Date.now() - startedAtMs) / 1000),
        ffmpegAvailable: ff.available,
        paidApiCalls: 0,
      }),
    });
    log(
      `[SHAA FFmpeg Worker] Local liveness endpoint listening on http://127.0.0.1:${healthServer.port}/health`
    );
  }

  const handleSignal = (sig) => {
    if (stopping) return;
    stopping = true;
    log(
      `\n[SHAA FFmpeg Worker] Received ${sig}; stopping new claims (grace=${opts.shutdownGraceSeconds}s)...`
    );
    if (wakeSleep) wakeSleep();
    if (activeJobId && activeAbortController) {
      shutdownGraceTimer = setTimeout(() => {
        if (activeJobId && activeAbortController && !activeAbortController.signal.aborted) {
          warn(
            `[SHAA FFmpeg Worker] Grace window (${opts.shutdownGraceSeconds}s) reached; releasing job=${activeJobId} immediately for next worker restart...`
          );
          activeAbortController.abort();
        }
      }, opts.shutdownGraceSeconds * 1000);
      shutdownGraceTimer.unref?.();
    }
  };
  process.on("SIGINT", () => handleSignal("SIGINT"));
  process.on("SIGTERM", () => handleSignal("SIGTERM"));

  log(
    `[SHAA FFmpeg Worker] Polling target ${guard.maskedActualRef} every ${opts.pollSeconds}s (lease=${opts.leaseSeconds}s, concurrency=1, grace=${opts.shutdownGraceSeconds}s). Press Ctrl+C to stop.`
  );

  let initialPollLogged = false;
  try {
    while (!stopping) {
      lastPollAt = new Date().toISOString();
      activeAbortController = new AbortController();
      try {
        const res = await runTickFn({
          queue,
          storage,
          assembler,
          workerId: opts.workerId,
          tempRootDir: opts.tempDir,
          exportDeliveryMode: opts.exportDeliveryMode,
          localExportsDir: opts.localExportsDir,
          cleanupCloudTempMedia: opts.cleanupCloudTempMedia,
          leaseDurationMs,
          heartbeatIntervalMs,
          abortSignal: activeAbortController.signal,
          onJobLifecycle: (phase, jobId) => {
            activeJobId = phase === "claimed" ? jobId : null;
          },
        });
        if (res.status !== "idle") {
          initialPollLogged = true;
          log(
            `[SHAA FFmpeg Worker] job=${res.jobId} status=${res.status}${res.localFilePath ? ` saved=${res.localFilePath}` : res.exportStoragePath ? ` path=${res.exportStoragePath}` : ""}${res.cleanedClipCount ? ` cleanedClips=${res.cleanedClipCount}` : ""}`
          );
          if (!stopping) continue; // Immediately check for next queued job when busy
        } else if (!initialPollLogged) {
          initialPollLogged = true;
          log(
            `[SHAA FFmpeg Worker] Connected to Supabase queue ${guard.maskedActualRef} (initial poll OK — status=idle, waiting for queued jobs).`
          );
        }
      } catch (err) {
        errorLog(
          `[SHAA FFmpeg Worker] Poll cycle error: ${sanitizeSecrets(err instanceof Error ? err.message : String(err))}`
        );
      } finally {
        activeJobId = null;
        activeAbortController = null;
        if (shutdownGraceTimer) {
          clearTimeout(shutdownGraceTimer);
          shutdownGraceTimer = null;
        }
      }

      if (stopping) break;
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          wakeSleep = null;
          resolve();
        }, opts.pollSeconds * 1000);
        wakeSleep = () => {
          clearTimeout(timer);
          wakeSleep = null;
          resolve();
        };
      });
    }
  } finally {
    if (healthServer) {
      await healthServer.close();
    }
  }

  log("[SHAA FFmpeg Worker] Stopped cleanly.");
  return {
    exitCode: 0,
    mode: "poll",
    code: "OK",
    envLoad,
    guard,
    clientInitialized: true,
  };
}

async function main() {
  const result = await runWorkerStartup({
    argv: process.argv.slice(2),
    cwd: process.cwd(),
    env: process.env,
  });
  if (result.exitCode !== 0) {
    process.exit(result.exitCode);
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
}

if (isMainModule()) {
  main().catch((err) => {
    console.error(
      "[SHAA FFmpeg Worker] Fatal error:",
      sanitizeSecrets(err instanceof Error ? err.message : String(err))
    );
    process.exit(1);
  });
}
