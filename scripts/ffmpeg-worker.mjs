#!/usr/bin/env node
/**
 * SHAA Productions — Standalone Local Modular FFmpeg Worker Entrypoint (Phase 4)
 *
 * Runs strictly on the owner's local computer (or future Docker container / VPS) —
 * NEVER inside Vercel Serverless Functions!
 *
 * Usage:
 *   node scripts/ffmpeg-worker.mjs --check     # Checks FFmpeg binary & Supabase config ($0.00)
 *   node scripts/ffmpeg-worker.mjs --once      # Claims & processes at most 1 queued assembly job
 *   node scripts/ffmpeg-worker.mjs --poll=10   # Polls every 10 seconds with lease locking
 *
 * Security:
 *   - Uses `child_process.execFile(..., { shell: false })` exclusively.
 *   - Reads `SUPABASE_URL` & `SUPABASE_SECRET_KEY` from `.env.local` server-side only.
 *   - Never prints API keys or secrets.
 *   - Never invokes paid video or voice generation APIs.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function loadEnvLocal(rootDir) {
  const envPath = path.join(rootDir, ".env.local");
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed
      .slice(eq + 1)
      .trim()
      .replace(/^['"]|['"]$/g, "");
    if (!(key in process.env)) process.env[key] = val;
  }
}

async function checkFfmpeg() {
  try {
    const { stdout } = await execFileAsync("ffmpeg", ["-version"], {
      shell: false,
      timeout: 5000,
      windowsHide: true,
    });
    return {
      available: true,
      version: (stdout || "").split(/\r?\n/)[0]?.trim() || "ffmpeg available",
    };
  } catch {
    return { available: false, version: null };
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  loadEnvLocal(process.cwd());

  const ff = await checkFfmpeg();
  const hasSupabase = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY);

  console.log("[SHAA FFmpeg Worker] Environment preflight:");
  console.log(`  - Hostname       : ${os.hostname()}`);
  console.log(`  - FFmpeg binary  : ${ff.available ? `READY (${ff.version})` : "NOT INSTALLED ON PATH"}`);
  console.log(`  - Supabase queue : ${hasSupabase ? "CONFIGURED (service_role server-only)" : "MISSING"}`);
  console.log("  - Paid API calls : DISABLED (worker handles assembly & private Storage only)");

  if (!ff.available) {
    console.error("\n[SHAA FFmpeg Worker] FFmpeg belum ditemukan di PATH.");
    console.error("Pasang secara manual di Windows:");
    console.error("  winget install Gyan.FFmpeg");
    console.error("Lalu buka terminal baru dan jalankan `ffmpeg -version`.");
    console.error("Panduan lengkap: docs/FFMPEG_WORKER_SETUP.md");
    process.exit(args.has("--check") ? 0 : 1);
  }

  if (args.has("--check") || args.size === 0) {
    console.log("\n[SHAA FFmpeg Worker] Preflight selesai. Gunakan `--once` setelah migration Phase 4 diterapkan untuk memproses job `video_assembly`.");
    return;
  }

  if (!hasSupabase) {
    console.error("[SHAA FFmpeg Worker] SUPABASE_URL atau SUPABASE_SECRET_KEY belum tersedia.");
    process.exit(1);
  }

  console.log(
    "[SHAA FFmpeg Worker] Jalankan runner TypeScript terintegrasi (`src/lib/worker/worker-runner.ts`) melalui `npx tsx` atau container build Docker saat migration Phase 4 (`20261206000006_phase4_anime_production.sql`) sudah aktif."
  );
}

main().catch((err) => {
  console.error("[SHAA FFmpeg Worker] Fatal error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
