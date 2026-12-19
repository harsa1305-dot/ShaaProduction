import { execFile } from "node:child_process";
import fsSync from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildFfmpegAssemblyArgs,
  buildHonestResolutionDisclosure,
  checkFfmpegAvailability,
  FFMPEG_CLOUD_WORKER_HINT,
  LocalFfmpegAssembler,
  ProductionWorkerRunner,
  resolveFfmpegBinaryPath,
  resolveFfmpegFontFile,
  resolveFfprobeBinaryPath,
  type AssemblyAudioInputFile,
  type ClaimedAssemblyJob,
  type WorkerQueuePort,
} from "@/lib/worker";
import {
  PAID_VIDEO_GENERATION_ENABLED,
  PAID_VOICE_GENERATION_ENABLED,
} from "@/lib/production/types";
import type { ProductionStoragePort } from "@/lib/production/storage-service";
import { ProviderError } from "@/lib/providers/errors";

const execFileAsync = promisify(execFile);

const mockRequireVerifiedOwnerApi = vi.fn();
const mockCreateSupabaseServerClient = vi.fn();
const mockPrepareSubtitlesAndEnqueueAssembly = vi.fn();

vi.mock("@/lib/supabase/owner-auth", () => ({
  requireVerifiedOwnerApi: (...args: unknown[]) => mockRequireVerifiedOwnerApi(...args),
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: (...args: unknown[]) => mockCreateSupabaseServerClient(...args),
  createSupabaseAdminClient: vi.fn(() => null),
}));

vi.mock("@/lib/production/production-repository", () => ({
  createServerProductionOrchestrator: () => ({
    prepareSubtitlesAndEnqueueAssembly: (...args: unknown[]) =>
      mockPrepareSubtitlesAndEnqueueAssembly(...args),
  }),
}));

async function importFfmpegWorkerScript() {
  const abs = path.resolve(process.cwd(), "scripts", "ffmpeg-worker.mjs");
  return import(pathToFileURL(abs).href) as Promise<{
    parseCliArgs: (
      argv: string[],
      env?: Record<string, string | undefined>
    ) => {
      mode: string;
      pollSeconds: number;
      leaseSeconds: number;
      shutdownGraceSeconds: number;
      healthPort: number | null;
      workerId: string;
      tempDir: string;
      exportDeliveryMode: "local_direct" | "cloud_storage";
      localExportsDir: string;
      cleanupCloudTempMedia: boolean;
    };
    buildCleanLocalExportFileName: (opts?: {
      title?: string;
      jobType?: string;
      exportResolution?: string;
      runId?: string;
      jobId?: string;
    }) => string;
    startLocalHealthServer: (opts: {
      port: number;
      getStatus: () => Record<string, unknown>;
    }) => Promise<{ port: number; close: () => Promise<void> }>;
    runWorkerTick: (opts: Record<string, unknown>) => Promise<{
      status: string;
      jobId: string | null;
      exportStoragePath?: string;
      deliveryMode?: "local_direct" | "cloud_storage";
      localFilePath?: string | null;
      cleanedClipCount?: number;
      cleanedAudioCount?: number;
      errorCode?: string;
      nextRetryAt?: string | null;
      workDir?: string;
      workDirCleaned: boolean;
    }>;
    resolveFfmpegBinaryPath: (b?: string, env?: Record<string, string | undefined>) => string;
    resolveFfmpegFontFile: (opts?: {
      explicitFontFile?: string | null;
      env?: Record<string, string | undefined>;
      platform?: NodeJS.Platform;
      fileExists?: (p: string) => boolean;
    }) => string | null;
    buildHonestResolutionDisclosure: (
      nativeRes: "768P" | "2K",
      exportRes: "720p" | "1080p",
      fps: number
    ) => string;
    buildFfmpegArgs: (params: Record<string, unknown>) => {
      args: string[];
      width: number;
      height: number;
      fps: number;
      separateEndCard: boolean;
      fontFile: string | null;
      usesFilterComplex: boolean;
    };
    createRealFfmpegAssembler: (opts?: {
      binaryPath?: string;
      fontFile?: string | null;
      timeoutMs?: number;
    }) => {
      id: string;
      realFfmpegExecuted: boolean;
      assemble: (req: Record<string, unknown>) => Promise<{
        engine: string;
        realFfmpegExecuted: boolean;
        outputBytes: Uint8Array;
        fileSizeBytes: number;
        sha256Checksum: string;
        width: number;
        height: number;
        fps: number;
        totalDurationSeconds: number;
        brandingApplied: boolean;
        resolutionDisclosure: string;
        ffmpegArgs: string[];
      }>;
    };
    runMockSelfTest: () => Promise<{ ok: boolean; checks: string[]; realFfmpegExecuted: boolean }>;
  }>;
}

function findInstalledFfmpegBinaryForLocalTest(): string | null {
  const fromEnv = resolveFfmpegBinaryPath(undefined, process.env);
  if (fromEnv !== "ffmpeg" && fsSync.existsSync(fromEnv)) return fromEnv;

  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    const pkgRoot = path.join(localAppData, "Microsoft", "WinGet", "Packages");
    if (fsSync.existsSync(pkgRoot)) {
      for (const entry of fsSync.readdirSync(pkgRoot)) {
        if (!entry.toLowerCase().includes("gyan.ffmpeg")) continue;
        const pkgDir = path.join(pkgRoot, entry);
        for (const sub of fsSync.readdirSync(pkgDir)) {
          const candidate = path.join(pkgDir, sub, "bin", "ffmpeg.exe");
          if (fsSync.existsSync(candidate)) return candidate;
        }
      }
    }
  }
  return "ffmpeg";
}

async function isExecutableAvailable(bin: string): Promise<boolean> {
  try {
    await execFileAsync(bin, ["-version"], { shell: false, timeout: 5000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const RUN_ID = "33333333-3333-4333-8333-333333333333";

describe("SHAA Productions — Cross-OS FFmpeg Worker, Multi-Track Audio Mixing & /api/production/assemble", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("1. keeps paid generation hard-locked OFF ($0.00 / Rp 0)", () => {
    expect(PAID_VIDEO_GENERATION_ENABLED).toBe(false);
    expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);
  });

  it("2. resolves FFMPEG_PATH, companion ffprobe, and cross-OS FFMPEG_FONT_FILE cleanly", async () => {
    const worker = await importFfmpegWorkerScript();

    // FFMPEG_PATH env override & sanitization
    expect(
      resolveFfmpegBinaryPath(undefined, { FFMPEG_PATH: ' "C:\\ffmpeg\\bin\\ffmpeg.exe" ' })
    ).toBe("C:\\ffmpeg\\bin\\ffmpeg.exe");
    expect(
      worker.resolveFfmpegBinaryPath(undefined, { FFMPEG_PATH: "/usr/local/bin/ffmpeg" })
    ).toBe("/usr/local/bin/ffmpeg");
    expect(resolveFfmpegBinaryPath(undefined, { FFMPEG_PATH: "bad\0path" })).toBe("ffmpeg");

    // Companion ffprobe resolution
    expect(
      resolveFfprobeBinaryPath(
        "C:\\tools\\ffmpeg\\bin\\ffmpeg.exe",
        {},
        (p) => p.endsWith("ffprobe.exe")
      )
    ).toBe("C:\\tools\\ffmpeg\\bin\\ffprobe.exe");

    // Windows default font fallback (prevents Fontconfig crash on Gyan FFmpeg 9.1)
    const winFont = resolveFfmpegFontFile({
      env: { WINDIR: "C:\\Windows" },
      platform: "win32",
      fileExists: (p) => p.toLowerCase().endsWith("arial.ttf"),
    });
    expect(winFont).toBe("C:\\Windows\\Fonts\\arial.ttf");

    // Linux default font fallback
    const linuxFont = resolveFfmpegFontFile({
      env: {},
      platform: "linux",
      fileExists: (p) => p === "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    });
    expect(linuxFont).toBe("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf");

    // FFMPEG_FONT_FILE override takes precedence when file exists
    const envFont = worker.resolveFfmpegFontFile({
      env: { FFMPEG_FONT_FILE: "/custom/fonts/AnimeSans.ttf" },
      platform: "linux",
      fileExists: (p) => p === "/custom/fonts/AnimeSans.ttf",
    });
    expect(envFont).toBe("/custom/fonts/AnimeSans.ttf");

    // Vercel Serverless cloud hint stays separated from Windows PATH hint
    const prevVercel = process.env.VERCEL;
    process.env.VERCEL = "1";
    try {
      const cloudAvail = await checkFfmpegAvailability("ffmpeg");
      expect(cloudAvail.available).toBe(false);
      expect(cloudAvail.installHint).toBe(FFMPEG_CLOUD_WORKER_HINT);
      expect(cloudAvail.installHint).toContain("Vercel Serverless");
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
    }
  });

  it("3. syncs framingMode, resolution disclosure labels, and fontfile drawtext across worker & assembler", async () => {
    const worker = await importFfmpegWorkerScript();

    // Resolution disclosure parity for all 4 combinations (especially 768P -> 1080p upscale!)
    for (const [nativeRes, exportRes] of [
      ["768P", "1080p"],
      ["2K", "1080p"],
      ["768P", "720p"],
      ["2K", "720p"],
    ] as const) {
      expect(worker.buildHonestResolutionDisclosure(nativeRes, exportRes, 24)).toBe(
        buildHonestResolutionDisclosure(nativeRes, exportRes, 24)
      );
    }
    expect(worker.buildHonestResolutionDisclosure("768P", "1080p", 24)).toContain(
      "Upscaled 1080P — Native Source 768P"
    );

    // Both assembler and worker generate identical crop_fill + drawtext fontfile syntax
    const fontPath = "C:\\Windows\\Fonts\\arial.ttf";
    const tsBuilt = buildFfmpegAssemblyArgs({
      concatListPath: "C:/tmp/concat.txt",
      outputPath: "C:/tmp/out.mp4",
      subtitlePath: "C:/tmp/sub.ass",
      exportResolution: "1080p",
      aspectRatio: "9:16",
      framingMode: "crop_fill",
      fps: 24,
      totalDurationSeconds: 18,
      fontFile: fontPath,
    });
    const mjsBuilt = worker.buildFfmpegArgs({
      concatListPath: "C:/tmp/concat.txt",
      outputPath: "C:/tmp/out.mp4",
      subtitlePath: "C:/tmp/sub.ass",
      exportResolution: "1080p",
      aspectRatio: "9:16",
      framingMode: "crop_fill",
      fps: 24,
      totalDurationSeconds: 18,
      fontFile: fontPath,
    });

    const tsVf = tsBuilt.args[tsBuilt.args.indexOf("-vf") + 1] ?? "";
    const mjsVf = mjsBuilt.args[mjsBuilt.args.indexOf("-vf") + 1] ?? "";
    expect(tsVf).toContain("crop=1080:1920:(iw-1080)/2:(ih-1920)/2");
    expect(mjsVf).toContain("crop=1080:1920:(iw-1080)/2:(ih-1920)/2");
    expect(tsVf).toContain("drawtext=text='ShaaProduction':fontfile='C\\:/Windows/Fonts/arial.ttf'");
    expect(mjsVf).toContain("drawtext=text='ShaaProduction':fontfile='C\\:/Windows/Fonts/arial.ttf'");
  });

  it("4. builds multi-track filter_complex (voice + BGM + SFX) for both native-audio and silent videos", async () => {
    const worker = await importFfmpegWorkerScript();
    const audioTracks: AssemblyAudioInputFile[] = [
      {
        id: "vo-1",
        kind: "voice",
        localPath: "C:/tmp/voice.mp3",
        startOffsetSeconds: 0.5,
        offsetMs: 100,
        durationSeconds: 4.5,
        volume: 1.0,
        fadeInSeconds: 0.05,
        fadeOutSeconds: 0.1,
      },
      {
        id: "bgm-1",
        kind: "bgm",
        localPath: "C:/tmp/bgm.mp3",
        startOffsetSeconds: 0,
        durationSeconds: 18,
        volume: 0.25,
        fadeInSeconds: 1.0,
        fadeOutSeconds: 1.5,
        loop: true,
      },
      {
        id: "sfx-1",
        kind: "sfx",
        localPath: "C:/tmp/sfx.wav",
        startOffsetSeconds: 2.0,
        durationSeconds: 0.8,
        volume: 0.85,
      },
    ];

    // Case A: Video WITHOUT native audio receives mixed voice + BGM + SFX without referencing [0:a]
    const silentArgs = buildFfmpegAssemblyArgs({
      concatListPath: "C:/tmp/concat.txt",
      outputPath: "C:/tmp/out-silent-mix.mp4",
      subtitlePath: "C:/tmp/sub.ass",
      audioTracks,
      hasNativeClipAudio: false,
      exportResolution: "1080p",
      aspectRatio: "9:16",
      fps: 24,
      totalDurationSeconds: 18,
      targetLufs: -14,
      fontFile: "C:\\Windows\\Fonts\\arial.ttf",
    });

    expect(silentArgs.usesFilterComplex).toBe(true);
    const fcSilent = silentArgs.args[silentArgs.args.indexOf("-filter_complex") + 1] ?? "";
    expect(fcSilent).not.toContain("[0:a]");
    expect(fcSilent).toContain("[1:a]");
    expect(fcSilent).toContain("[2:a]");
    expect(fcSilent).toContain("[3:a]");
    expect(fcSilent).toContain("adelay=600|600");
    expect(fcSilent).toContain("adelay=2000|2000");
    expect(fcSilent).toContain("afade=t=in:st=0:d=1.00");
    expect(fcSilent).toContain("afade=t=out:st=16.50:d=1.50");
    expect(fcSilent).toContain("volume=0.250");
    expect(fcSilent).toContain("amix=inputs=3:duration=longest:dropout_transition=0:normalize=0");
    expect(fcSilent).toContain(
      "loudnorm=I=-14:TP=-1.5:LRA=7,aresample=48000,asetpts=N/SR/TB[aout]"
    );
    expect(silentArgs.args).toContain("-stream_loop");

    // Case B: Video WITH native audio mixes [0:a] + external tracks (4 total inputs)
    const nativeMixMjs = worker.buildFfmpegArgs({
      concatListPath: "C:/tmp/concat.txt",
      outputPath: "C:/tmp/out-native-mix.mp4",
      audioTracks,
      hasNativeClipAudio: true,
      includeNativeClipAudio: true,
      nativeAudioVolume: 0.15,
      exportResolution: "1080p",
      aspectRatio: "9:16",
      fps: 24,
      totalDurationSeconds: 18,
      targetLufs: -14,
      fontFile: "C:\\Windows\\Fonts\\arial.ttf",
    });
    expect(nativeMixMjs.usesFilterComplex).toBe(true);
    const fcNative = nativeMixMjs.args[nativeMixMjs.args.indexOf("-filter_complex") + 1] ?? "";
    expect(fcNative).toContain(
      "[0:a]aformat=sample_rates=48000:channel_layouts=stereo,asetpts=N/SR/TB,volume=0.150[anative]"
    );
    expect(fcNative).toContain("amix=inputs=4:duration=longest:dropout_transition=0:normalize=0");

    // Case C: Silent video with ZERO external tracks cleanly uses `-an`
    const pureSilent = buildFfmpegAssemblyArgs({
      concatListPath: "C:/tmp/concat.txt",
      outputPath: "C:/tmp/out-video-only.mp4",
      hasNativeClipAudio: false,
      exportResolution: "720p",
      aspectRatio: "16:9",
      fps: 24,
      totalDurationSeconds: 10,
      fontFile: "C:\\Windows\\Fonts\\arial.ttf",
    });
    expect(pureSilent.usesFilterComplex).toBe(false);
    expect(pureSilent.args).toContain("-an");
    expect(pureSilent.args).not.toContain("-af");
  });

  it("5. downloads private bucket audioPaths in ProductionWorkerRunner and forwards framingMode", async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-worker-audio-test-"));
    try {
      const blobs = new Map<string, Uint8Array>([
        [`clips/${OWNER_ID}/${PROJECT_ID}/c1.mp4`, new Uint8Array(Buffer.from("CLIP_1"))],
        [`audio/${OWNER_ID}/${PROJECT_ID}/vo1.mp3`, new Uint8Array(Buffer.from("VOICE_1"))],
        [`audio/${OWNER_ID}/${PROJECT_ID}/bgm1.wav`, new Uint8Array(Buffer.from("BGM_1"))],
      ]);

      const storage: ProductionStoragePort = {
        async upload({ bucket, path: p, bytes, contentType }) {
          blobs.set(`${bucket}/${p}`, bytes);
          return {
            bucket,
            path: p,
            byteLength: bytes.byteLength,
            contentType,
            sha256Checksum: "a".repeat(64),
          };
        },
        async download({ bucket, path: p }) {
          const hit = blobs.get(`${bucket}/${p}`);
          if (!hit) throw new Error(`Missing blob ${bucket}/${p}`);
          return { bytes: hit, byteLength: hit.byteLength };
        },
        async createSignedUrl({ bucket, path: p }) {
          return {
            bucket,
            path: p,
            signedUrl: "https://example.supabase.co/signed",
            expiresInSeconds: 300,
            expiresAt: new Date().toISOString(),
          };
        },
        async exists({ bucket, path: p }) {
          return blobs.has(`${bucket}/${p}`);
        },
      };

      const job: ClaimedAssemblyJob = {
        id: "job-audio-1",
        userId: OWNER_ID,
        projectId: PROJECT_ID,
        episodeId: null,
        productionRunId: RUN_ID,
        jobType: "video_assembly",
        attemptCount: 1,
        maxAttempts: 3,
        workerId: "w-1",
        leaseToken: "lease-1",
        leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        payload: {
          runId: RUN_ID,
          title: "Audio Test",
          clipPaths: [
            {
              clipOrder: 1,
              bucket: "clips",
              path: `${OWNER_ID}/${PROJECT_ID}/c1.mp4`,
              durationSeconds: 6,
            },
          ],
          audioPaths: [
            {
              id: "vo-1",
              kind: "voice",
              bucket: "audio",
              path: `${OWNER_ID}/${PROJECT_ID}/vo1.mp3`,
              startOffsetSeconds: 0.4,
              volume: 1.0,
            },
            {
              id: "bgm-1",
              kind: "bgm",
              bucket: "audio",
              path: `${OWNER_ID}/${PROJECT_ID}/bgm1.wav`,
              volume: 0.25,
              loop: true,
            },
          ],
          exportResolution: "1080p",
          nativeResolution: "768P",
          aspectRatio: "9:16",
          framingMode: "crop_fill",
          fps: 24,
          targetLufs: -14,
          includeNativeClipAudio: false,
        },
      };

      let claimedOnce = false;
      const queue: WorkerQueuePort = {
        async claimNextAssemblyJob() {
          if (claimedOnce) return null;
          claimedOnce = true;
          return job;
        },
        async renewLeaseAndProgress() {
          return true;
        },
        async completeAssemblyJob() {
          return { videoAssetId: "asset-final-1" };
        },
        async failAssemblyJob() {},
      };

      let capturedAudioCount = 0;
      let capturedFraming: string | undefined;
      let capturedIncludeNative: boolean | undefined;

      const runner = new ProductionWorkerRunner({
        workerId: "w-1",
        queue,
        storage,
        tempRootDir: tempRoot,
        resourcePreflightFn: async () => ({
          ok: true,
          isLongForm1080p: false,
          freeMemBytes: 4 * 1024 * 1024 * 1024,
          totalMemBytes: 8 * 1024 * 1024 * 1024,
          freeDiskBytes: 20 * 1024 * 1024 * 1024,
          thresholds: {
            minFreeRamBytes: 512 * 1024 * 1024,
            warnFreeRamBytes: 1024 * 1024 * 1024,
            minFreeDiskBytes: 1024 * 1024 * 1024,
            warnFreeDiskBytes: 2 * 1024 * 1024 * 1024,
          },
          warnings: [],
          blockers: [],
        }),
        assembler: {
          id: "spy_assembler",
          async checkAvailability() {
            return {
              available: true,
              binaryPath: "spy",
              versionLine: "spy",
              checkedAt: new Date().toISOString(),
              installHint: "",
            };
          },
          async assemble(req) {
            capturedAudioCount = req.audioTracks?.length ?? 0;
            capturedFraming = req.framingMode;
            capturedIncludeNative = req.includeNativeClipAudio;
            expect(req.audioTracks?.[0]?.localPath.endsWith(".mp3")).toBe(true);
            expect(req.audioTracks?.[1]?.localPath.endsWith(".wav")).toBe(true);
            return {
              engine: "mock_fixture",
              realFfmpegExecuted: false,
              outputPath: req.outputPath,
              outputBytes: new Uint8Array([0, 1, 2, 3]),
              fileSizeBytes: 4,
              sha256Checksum: "b".repeat(64),
              nativeResolution: req.nativeResolution,
              exportResolution: req.exportResolution,
              resolutionDisclosure: buildHonestResolutionDisclosure("768P", "1080p", 24),
              width: 1080,
              height: 1920,
              aspectRatio: "9:16",
              fps: 24,
              totalDurationSeconds: 6,
              brandingApplied: true,
              ffmpegArgs: [],
              durationMs: 1,
            };
          },
        },
      });

      const res = await runner.processNextJob();
      expect(res.processed).toBe(true);
      expect(res.outcome).toBe("completed");
      expect(capturedAudioCount).toBe(2);
      expect(capturedFraming).toBe("crop_fill");
      expect(capturedIncludeNative).toBe(false);
    } finally {
      await fsp.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("6. enforces owner-only auth, anti-spoofing, and audioPaths forwarding on POST /api/production/assemble", async () => {
    const { POST } = await import("@/app/api/production/assemble/route");

    // 6a. Unauthenticated -> 401
    mockRequireVerifiedOwnerApi.mockResolvedValueOnce({
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const unauthRes = await POST(
      new NextRequest("http://localhost/api/production/assemble", {
        method: "POST",
        body: JSON.stringify({ runId: RUN_ID }),
      })
    );
    expect(unauthRes.status).toBe(401);

    // 6b. Client user_id spoofing -> 400
    mockRequireVerifiedOwnerApi.mockResolvedValueOnce({
      ok: true,
      ownerId: OWNER_ID,
      ownerEmail: "owner@shaa.local",
    });
    const spoofRes = await POST(
      new NextRequest("http://localhost/api/production/assemble", {
        method: "POST",
        body: JSON.stringify({ runId: RUN_ID, user_id: "99999999-9999-4999-8999-999999999999" }),
      })
    );
    expect(spoofRes.status).toBe(400);

    // 6c. Incomplete clips -> 409 TASK_NOT_READY
    mockRequireVerifiedOwnerApi.mockResolvedValueOnce({
      ok: true,
      ownerId: OWNER_ID,
      ownerEmail: "owner@shaa.local",
    });
    mockCreateSupabaseServerClient.mockResolvedValueOnce(null);
    mockPrepareSubtitlesAndEnqueueAssembly.mockRejectedValueOnce(
      new ProviderError({
        provider: "ffmpeg",
        code: "TASK_NOT_READY",
        retryable: false,
        message: "Clips not completed yet.",
      })
    );
    const notReadyRes = await POST(
      new NextRequest("http://localhost/api/production/assemble", {
        method: "POST",
        body: JSON.stringify({ runId: RUN_ID }),
      })
    );
    expect(notReadyRes.status).toBe(409);

    // 6d. Authorized success with active private bucket `audio` tracks (filters out cross-owner & inactive takes)
    mockRequireVerifiedOwnerApi.mockResolvedValueOnce({
      ok: true,
      ownerId: OWNER_ID,
      ownerEmail: "owner@shaa.local",
    });
    mockCreateSupabaseServerClient.mockResolvedValueOnce({
      from(table: string) {
        if (table === "production_runs") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { project_id: PROJECT_ID }, error: null }),
                }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                in: () => ({
                  order: () => ({
                    limit: async () => ({
                      data: [
                        {
                          id: "aud-1",
                          asset_type: "voice_track",
                          storage_bucket: "audio",
                          storage_path: `${OWNER_ID}/${PROJECT_ID}/neoz-line1.mp3`,
                          duration_seconds: 3.2,
                          offset_ms: 250,
                          volume_gain: 1.0,
                          metadata: { startOffsetSeconds: 0.5, isActiveTake: true },
                        },
                        {
                          id: "aud-bgm",
                          asset_type: "bgm_track",
                          storage_bucket: "audio",
                          storage_path: `${OWNER_ID}/${PROJECT_ID}/rooftop-bgm.mp3`,
                          duration_seconds: 18,
                          offset_ms: 0,
                          volume_gain: 0.28,
                          metadata: { fadeInSeconds: 1.0, fadeOutSeconds: 1.5, loop: true },
                        },
                        {
                          id: "aud-inactive",
                          asset_type: "voice_track",
                          storage_bucket: "audio",
                          storage_path: `${OWNER_ID}/${PROJECT_ID}/old-take.mp3`,
                          metadata: { isActiveTake: false },
                        },
                        {
                          id: "aud-cross-owner",
                          asset_type: "sfx_track",
                          storage_bucket: "audio",
                          storage_path: `other-user/${PROJECT_ID}/evil.wav`,
                          metadata: {},
                        },
                      ],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          }),
        };
      },
    });
    mockPrepareSubtitlesAndEnqueueAssembly.mockResolvedValueOnce({
      run: { id: RUN_ID, stage: "assembling", status: "processing", progress: 85 },
      subtitleStoragePath: `${OWNER_ID}/runs/${RUN_ID}/ep-id.ass`,
      subtitleCueCount: 3,
      assemblyJob: { id: "job-asm-1", status: "queued" },
      created: true,
    });

    const okRes = await POST(
      new NextRequest("http://localhost/api/production/assemble", {
        method: "POST",
        body: JSON.stringify({ runId: RUN_ID, framingMode: "pad" }),
      })
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Cache-Control")).toBe("private, no-store");
    const okBody = (await okRes.json()) as {
      ok: boolean;
      audioTrackCount: number;
      billedCostUsd: number;
      billedCostIdr: number;
    };
    expect(okBody.ok).toBe(true);
    expect(okBody.audioTrackCount).toBe(2); // inactive & cross-owner filtered out!
    expect(okBody.billedCostUsd).toBe(0);
    expect(okBody.billedCostIdr).toBe(0);
    expect(mockPrepareSubtitlesAndEnqueueAssembly).toHaveBeenCalledWith(
      OWNER_ID,
      RUN_ID,
      expect.objectContaining({
        framingMode: "pad",
        audioPaths: expect.arrayContaining([
          expect.objectContaining({ id: "aud-1", kind: "voice" }),
          expect.objectContaining({ id: "aud-bgm", kind: "bgm", loop: true }),
        ]),
      })
    );
  });

  it("7. executes REAL local FFmpeg 9.1 assembly on Windows (native audio, silent video + VO/BGM/SFX, mixed clips, subtitle, 2x ShaaProduction watermark, ffprobe)", async () => {
    const ffmpegBin = findInstalledFfmpegBinaryForLocalTest();
    if (!ffmpegBin || !(await isExecutableAvailable(ffmpegBin))) {
      // Skip only on CI/containers without FFmpeg binary; runs live on owner's Windows with FFmpeg 9.1
      return;
    }
    const ffprobeBin = resolveFfprobeBinaryPath(ffmpegBin);
    const worker = await importFfmpegWorkerScript();
    const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-ffmpeg91-real-"));

    try {
      // Synthesize $0.00 local clips + VO + BGM + SFX + anime .ass subtitle
      const clipWithAudio1 = path.join(workDir, "clip-native-1.mp4");
      const clipWithAudio2 = path.join(workDir, "clip-native-2.mp4");
      const clipSilent1 = path.join(workDir, "clip-silent-1.mp4");
      const clipSilent2 = path.join(workDir, "clip-silent-2.mp4");
      const clipLandscape = path.join(workDir, "clip-16x9.mp4");
      const voiceOverPath = path.join(workDir, "voice-neoz.mp3");
      const bgmPath = path.join(workDir, "bgm-dusk.mp3");
      const sfxPath = path.join(workDir, "sfx-whoosh.wav");
      const subPath = path.join(workDir, "episode.ass");

      await Promise.all([
        execFileAsync(
          ffmpegBin,
          [
            "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "testsrc2=size=768x1366:rate=24:duration=3",
            "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=3",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-shortest", clipWithAudio1,
          ],
          { shell: false }
        ),
        execFileAsync(
          ffmpegBin,
          [
            "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "testsrc2=size=768x1366:rate=24:duration=3",
            "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=3",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-shortest", clipWithAudio2,
          ],
          { shell: false }
        ),
        execFileAsync(
          ffmpegBin,
          [
            "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "testsrc2=size=768x1366:rate=24:duration=3",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            "-an", clipSilent1,
          ],
          { shell: false }
        ),
        execFileAsync(
          ffmpegBin,
          [
            "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "testsrc2=size=768x1366:rate=24:duration=3",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            "-an", clipSilent2,
          ],
          { shell: false }
        ),
        execFileAsync(
          ffmpegBin,
          [
            "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=24:duration=3",
            "-f", "lavfi", "-i", "sine=frequency=260:sample_rate=48000:duration=3",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-shortest", clipLandscape,
          ],
          { shell: false }
        ),
        execFileAsync(
          ffmpegBin,
          [
            "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=2.5",
            "-ac", "1", "-c:a", "libmp3lame", "-b:a", "128k", voiceOverPath,
          ],
          { shell: false }
        ),
        execFileAsync(
          ffmpegBin,
          [
            "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "sine=frequency=165:sample_rate=48000:duration=4",
            "-ac", "2", "-c:a", "libmp3lame", "-b:a", "128k", bgmPath,
          ],
          { shell: false }
        ),
        execFileAsync(
          ffmpegBin,
          [
            "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=0.6",
            "-ac", "1", "-c:a", "pcm_s16le", sfxPath,
          ],
          { shell: false }
        ),
        fsp.writeFile(
          subPath,
          [
            "[Script Info]",
            "ScriptType: v4.00+",
            "PlayResX: 1080",
            "PlayResY: 1920",
            "",
            "[V4+ Styles]",
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
            "Style: Neoz,Arial,54,&H00FFFFFF,&H000000FF,&H000F0A09,&H80000000,1,0,0,0,100,100,0,0,1,3,1,2,48,48,180,1",
            "",
            "[Events]",
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
            "Dialogue: 0,0:00:00.30,0:00:02.70,Neoz,Neoz,0,0,0,,Hmph. Jangan buang waktu.",
            "Dialogue: 0,0:00:03.20,0:00:05.70,Neoz,Vara,0,0,0,,Tenang, semua adegan sudah rapi.",
            "",
          ].join("\n"),
          "utf8"
        ),
      ]);

      const sharedAudioTracks: AssemblyAudioInputFile[] = [
        {
          id: "vo-neoz",
          kind: "voice",
          localPath: voiceOverPath,
          startOffsetSeconds: 0.4,
          durationSeconds: 2.5,
          volume: 1.0,
          fadeInSeconds: 0.05,
          fadeOutSeconds: 0.1,
        },
        {
          id: "bgm-main",
          kind: "bgm",
          localPath: bgmPath,
          startOffsetSeconds: 0,
          volume: 0.25,
          fadeInSeconds: 0.5,
          fadeOutSeconds: 0.8,
          loop: true,
        },
        {
          id: "sfx-hit",
          kind: "sfx",
          localPath: sfxPath,
          startOffsetSeconds: 2.2,
          durationSeconds: 0.6,
          volume: 0.85,
        },
      ];

      const probeJson = async (filePath: string) => {
        const { stdout } = await execFileAsync(
          ffprobeBin,
          [
            "-v",
            "error",
            "-show_entries",
            "format=duration,size:stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels",
            "-of",
            "json",
            filePath,
          ],
          { shell: false }
        );
        return JSON.parse(stdout) as {
          format: { duration: string; size: string };
          streams: Array<{
            codec_type: string;
            codec_name: string;
            width?: number;
            height?: number;
            r_frame_rate?: string;
            sample_rate?: string;
            channels?: number;
          }>;
        };
      };

      // A. LocalFfmpegAssembler: 2 clips WITH native audio + VO + BGM + SFX + .ass + 2x ShaaProduction watermark
      const tsAssembler = new LocalFfmpegAssembler({ binaryPath: ffmpegBin });
      const resNative = await tsAssembler.assemble({
        workDir,
        outputPath: path.join(workDir, "real-native-mix.mp4"),
        clips: [
          { clipOrder: 1, localPath: clipWithAudio1, durationSeconds: 3 },
          { clipOrder: 2, localPath: clipWithAudio2, durationSeconds: 3 },
        ],
        audioTracks: sharedAudioTracks,
        subtitleLocalPath: subPath,
        nativeResolution: "768P",
        exportResolution: "1080p",
        aspectRatio: "9:16",
        framingMode: "pad",
        fps: 24,
        targetLufs: -14,
        clipCrossfadeSeconds: 0.18,
        includeNativeClipAudio: true,
        nativeAudioVolume: 0.15,
        branding: {
          cornerWatermarkText: "ShaaProduction",
          endingCenterText: "ShaaProduction",
          endingWindowSeconds: 3,
          separateEndCard: false,
        },
      });
      expect(resNative.realFfmpegExecuted).toBe(true);
      expect(resNative.resolutionDisclosure).toContain("Upscaled 1080P — Native Source 768P");
      expect(resNative.sha256Checksum).toMatch(/^[a-f0-9]{64}$/);
      const probeNative = await probeJson(resNative.outputPath);
      const vNative = probeNative.streams.find((s) => s.codec_type === "video");
      const aNative = probeNative.streams.find((s) => s.codec_type === "audio");
      expect(vNative?.codec_name).toBe("h264");
      expect(vNative?.width).toBe(1080);
      expect(vNative?.height).toBe(1920);
      expect(vNative?.r_frame_rate).toBe("24/1");
      expect(aNative?.codec_name).toBe("aac");
      expect(aNative?.sample_rate).toBe("48000");
      expect(aNative?.channels).toBe(2);
      expect(Number(probeNative.format.duration)).toBeGreaterThanOrEqual(5.8);
      expect(Number(probeNative.format.duration)).toBeLessThanOrEqual(6.3);

      // B. scripts/ffmpeg-worker.mjs: 2 SILENT clips (no native audio!) + VO + BGM + SFX + .ass + 2x ShaaProduction watermark
      const workerAssembler = worker.createRealFfmpegAssembler({ binaryPath: ffmpegBin });
      const resSilentWithExtAudio = await workerAssembler.assemble({
        workDir,
        clips: [
          { clipOrder: 1, localPath: clipSilent1, durationSeconds: 3 },
          { clipOrder: 2, localPath: clipSilent2, durationSeconds: 3 },
        ],
        audioTracks: sharedAudioTracks,
        subtitleLocalPath: subPath,
        outputFileName: "real-silent-plus-ext-audio.mp4",
        nativeResolution: "768P",
        exportResolution: "1080p",
        aspectRatio: "9:16",
        framingMode: "pad",
        fps: 24,
        targetLufs: -14,
        endingWindowSeconds: 3,
        cornerPosition: "top_right",
      });
      expect(resSilentWithExtAudio.realFfmpegExecuted).toBe(true);
      expect(resSilentWithExtAudio.resolutionDisclosure).toContain(
        "Upscaled 1080P — Native Source 768P"
      );
      const outSilentMix = path.join(workDir, "real-silent-plus-ext-audio.mp4");
      const probeSilentMix = await probeJson(outSilentMix);
      const vSilentMix = probeSilentMix.streams.find((s) => s.codec_type === "video");
      const aSilentMix = probeSilentMix.streams.find((s) => s.codec_type === "audio");
      expect(vSilentMix?.codec_name).toBe("h264");
      expect(vSilentMix?.width).toBe(1080);
      expect(vSilentMix?.height).toBe(1920);
      expect(vSilentMix?.r_frame_rate).toBe("24/1");
      expect(aSilentMix?.codec_name).toBe("aac");
      expect(aSilentMix?.sample_rate).toBe("48000");
      expect(aSilentMix?.channels).toBe(2);
      expect(Number(probeSilentMix.format.duration)).toBeGreaterThanOrEqual(5.8);
      expect(Number(probeSilentMix.format.duration)).toBeLessThanOrEqual(6.3);

      // Verify mixed audio on the previously silent video has real non-silent acoustic energy (`volumedetect`)
      const { stderr: volStderr } = await execFileAsync(
        ffmpegBin,
        ["-hide_banner", "-i", outSilentMix, "-af", "volumedetect", "-f", "null", "-"],
        { shell: false }
      );
      const meanVolMatch = /mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i.exec(volStderr);
      expect(meanVolMatch).not.toBeNull();
      expect(Number(meanVolMatch?.[1])).toBeGreaterThan(-40);

      // B2. Pure silent video (no native audio AND zero external audio) cleanly renders video-only MP4 + 2x watermarks
      const resVideoOnly = await workerAssembler.assemble({
        workDir,
        clips: [{ clipOrder: 1, localPath: clipSilent1, durationSeconds: 3 }],
        audioTracks: [],
        subtitleLocalPath: subPath,
        outputFileName: "real-pure-silent.mp4",
        nativeResolution: "768P",
        exportResolution: "1080p",
        aspectRatio: "9:16",
        framingMode: "pad",
        fps: 24,
        targetLufs: -14,
        endingWindowSeconds: 2,
        cornerPosition: "top_right",
      });
      expect(resVideoOnly.realFfmpegExecuted).toBe(true);
      const probeVideoOnly = await probeJson(path.join(workDir, "real-pure-silent.mp4"));
      expect(probeVideoOnly.streams.find((s) => s.codec_type === "video")?.codec_name).toBe("h264");
      expect(probeVideoOnly.streams.find((s) => s.codec_type === "audio")).toBeUndefined();

      // C. Mixed clips (clip 1 HAS native audio, clip 2 SILENT) + crop_fill 16:9->9:16 + BGM
      const resMixed = await tsAssembler.assemble({
        workDir,
        outputPath: path.join(workDir, "real-mixed-cropfill.mp4"),
        clips: [
          { clipOrder: 1, localPath: clipLandscape, durationSeconds: 3 },
          { clipOrder: 2, localPath: clipSilent2, durationSeconds: 3 },
        ],
        audioTracks: [sharedAudioTracks[1]!],
        subtitleLocalPath: null,
        nativeResolution: "2K",
        exportResolution: "1080p",
        aspectRatio: "9:16",
        framingMode: "crop_fill",
        fps: 24,
        targetLufs: -14,
        clipCrossfadeSeconds: 0.18,
        branding: {
          cornerWatermarkText: "ShaaProduction",
          endingCenterText: "ShaaProduction",
          endingWindowSeconds: 2.5,
          separateEndCard: false,
        },
      });
      const probeMixed = await probeJson(resMixed.outputPath);
      expect(probeMixed.streams.find((s) => s.codec_type === "video")?.width).toBe(1080);
      expect(probeMixed.streams.find((s) => s.codec_type === "video")?.height).toBe(1920);
      expect(probeMixed.streams.find((s) => s.codec_type === "audio")?.codec_name).toBe("aac");
    } finally {
      await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }, 60_000);

  it("8. validates cloud worker env config, localhost-only health probe, fast SIGTERM recovery, Docker packaging, and UI auto-polling", async () => {
    const worker = await importFfmpegWorkerScript();

    // 8a. Cloud environment variable parsing + CLI flag precedence
    const envParsed = worker.parseCliArgs(["--poll"], {
      WORKER_ID: "shaa-cloud-01",
      WORKER_POLL_SECONDS: "15",
      WORKER_LEASE_SECONDS: "420",
      WORKER_SHUTDOWN_GRACE_SEC: "45",
      WORKER_HEALTH_PORT: "8080",
      WORKER_TEMP_DIR: path.join(os.tmpdir(), "shaa-cloud-tmp"),
    });
    expect(envParsed.mode).toBe("poll");
    expect(envParsed.workerId).toBe("shaa-cloud-01");
    expect(envParsed.pollSeconds).toBe(15);
    expect(envParsed.leaseSeconds).toBe(420);
    expect(envParsed.shutdownGraceSeconds).toBe(45);
    expect(envParsed.healthPort).toBe(8080);

    const cliOverride = worker.parseCliArgs(
      ["--poll=20", "--shutdown-grace-sec=60", "--health-port=9090"],
      { WORKER_POLL_SECONDS: "15", WORKER_SHUTDOWN_GRACE_SEC: "45", WORKER_HEALTH_PORT: "8080" }
    );
    expect(cliOverride.pollSeconds).toBe(20);
    expect(cliOverride.shutdownGraceSeconds).toBe(60);
    expect(cliOverride.healthPort).toBe(9090);

    // 8b. Localhost-only health server (`127.0.0.1`) returns 200 JSON without exposing secrets
    const health = await worker.startLocalHealthServer({
      port: 0,
      getStatus: () => ({
        ok: true,
        status: "idle",
        workerId: "shaa-cloud-01",
        paidApiCalls: 0,
      }),
    });
    try {
      const res = await fetch(`http://127.0.0.1:${health.port}/health`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; status: string; paidApiCalls: number };
      expect(body.ok).toBe(true);
      expect(body.status).toBe("idle");
      expect(body.paidApiCalls).toBe(0);
    } finally {
      await health.close();
    }

    // 8c. Graceful SIGTERM abort releases job immediately (`WORKER_RESTARTED` -> `retrying` @ now) & cleans temp dir
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-cloud-grace-"));
    try {
      const fixedNow = new Date("2026-12-11T00:00:00.000Z");
      const abortController = new AbortController();
      let failedUpdate: Record<string, unknown> | null = null;
      const tickRes = await worker.runWorkerTick({
        workerId: "shaa-cloud-01",
        tempRootDir: tempRoot,
        nowFn: () => fixedNow,
        abortSignal: abortController.signal,
        queue: {
          async claimNextAssemblyJob() {
            return {
              id: "job-sigterm-1",
              userId: OWNER_ID,
              projectId: PROJECT_ID,
              episodeId: null,
              productionRunId: RUN_ID,
              jobType: "video_assembly",
              attemptCount: 3, // Even on maxAttempts, a clean worker restart recovers immediately!
              maxAttempts: 3,
              workerId: "shaa-cloud-01",
              leaseToken: "lease-sigterm",
              leaseExpiresAt: new Date(fixedNow.getTime() + 300_000).toISOString(),
              payload: {
                clipPaths: [
                  {
                    clipOrder: 1,
                    bucket: "clips",
                    path: `${OWNER_ID}/${PROJECT_ID}/c1.mp4`,
                    durationSeconds: 6,
                  },
                ],
              },
            };
          },
          async renewLeaseAndProgress() {
            return true;
          },
          async completeAssemblyJob() {
            return { videoAssetId: "unused" };
          },
          async failAssemblyJob(patch: Record<string, unknown>) {
            failedUpdate = patch;
          },
        },
        storage: {
          async download() {
            return new Uint8Array(Buffer.from("MOCK_CLIP"));
          },
          async upload() {
            return { bucket: "exports", storagePath: "unused", byteLength: 0 };
          },
        },
        assembler: {
          id: "abort_spy",
          realFfmpegExecuted: false,
          async assemble() {
            abortController.abort();
            const err = new Error("Aborted by SIGTERM") as Error & {
              code?: string;
              retryable?: boolean;
              immediateRecovery?: boolean;
            };
            err.code = "WORKER_RESTARTED";
            err.retryable = true;
            err.immediateRecovery = true;
            throw err;
          },
        },
      });
      expect(tickRes.status).toBe("retrying");
      expect(tickRes.errorCode).toBe("WORKER_RESTARTED");
      expect(tickRes.nextRetryAt).toBe(fixedNow.toISOString());
      expect(failedUpdate).toEqual(
        expect.objectContaining({
          nextStatus: "retrying",
          nextRetryAt: fixedNow.toISOString(),
          errorCode: "WORKER_RESTARTED",
        })
      );
      if (tickRes.workDir) {
        expect(fsSync.existsSync(tickRes.workDir)).toBe(false);
      }
    } finally {
      await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    }

    // 8d. Static verification of Cloud Worker Dockerfile, .dockerignore, Railway config, and UI auto-polling
    const dockerfile = fsSync.readFileSync(path.resolve(process.cwd(), "worker", "Dockerfile"), "utf8");
    const dockerignore = fsSync.readFileSync(path.resolve(process.cwd(), ".dockerignore"), "utf8");
    const railwayJson = JSON.parse(
      fsSync.readFileSync(path.resolve(process.cwd(), "worker", "railway.json"), "utf8")
    ) as { build: { dockerfilePath: string }; deploy: { numReplicas: number } };
    const workerPkg = JSON.parse(
      fsSync.readFileSync(path.resolve(process.cwd(), "worker", "package.json"), "utf8")
    ) as { dependencies: Record<string, string> };
    const prodClient = fsSync.readFileSync(
      path.resolve(process.cwd(), "src", "components", "ProductionRoomClient.tsx"),
      "utf8"
    );

    expect(dockerfile).toContain("mwader/static-ffmpeg:9.1");
    expect(dockerfile).toContain("fonts-dejavu-core");
    expect(dockerfile).toContain("USER node");
    expect(dockerfile).toContain("FFMPEG_PATH=/usr/local/bin/ffmpeg");
    expect(dockerfile).toContain("FFMPEG_FONT_FILE=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf");
    expect(dockerfile).toContain("STOPSIGNAL SIGTERM");
    expect(dockerfile).toContain("HEALTHCHECK");
    expect(dockerfile).not.toMatch(/sb_secret_|sk-|kios_live_/i);

    expect(dockerignore).toContain(".env");
    expect(dockerignore).toContain(".env.*");
    expect(dockerignore).toContain(".git");

    expect(railwayJson.build.dockerfilePath).toBe("worker/Dockerfile");
    expect(railwayJson.deploy.numReplicas).toBe(1);
    expect(Object.keys(workerPkg.dependencies)).toEqual(["@supabase/supabase-js"]);

    // Root vercel.json (owner-approved for Fluid Compute) contains strictly fluid: true and zero secrets
    const vercelJsonPath = path.resolve(process.cwd(), "vercel.json");
    if (fsSync.existsSync(vercelJsonPath)) {
      const parsedVercel = JSON.parse(fsSync.readFileSync(vercelJsonPath, "utf8")) as Record<string, unknown>;
      expect(parsedVercel.fluid).toBe(true);
      expect(JSON.stringify(parsedVercel)).not.toMatch(/sb_secret_|sk-|kios_live_/i);
    }

    // Production Room auto-polls snapshot while active and cleans up cleanly
    expect(prodClient).toContain("/api/production/snapshot?project=");
    expect(prodClient).toContain("document.visibilityState");
    expect(prodClient).toContain("window.clearInterval");
  });

  it("9. delivers full-quality MP4 straight to local Downloads in local_direct mode (zero 50 MB cloud upload) and cleans temporary clips ONLY after verified save", async () => {
    const worker = await importFfmpegWorkerScript();
    const { buildFinalVideoLibraryItems, isLocalExportStoragePath } = await import(
      "@/lib/studio/final-video-library"
    );

    // Default CLI mode is local_direct; cloud_storage remains opt-in
    const defArgs = worker.parseCliArgs(["--once"], {});
    expect(defArgs.exportDeliveryMode).toBe("local_direct");
    expect(defArgs.cleanupCloudTempMedia).toBe(true);
    const cloudArgs = worker.parseCliArgs(["--once", "--export-mode=cloud_storage"], {});
    expect(cloudArgs.exportDeliveryMode).toBe("cloud_storage");

    const fileName = worker.buildCleanLocalExportFileName({
      title: "Mitologi Yunani: Awal Semesta",
      jobType: "video_assembly",
      exportResolution: "1080p",
      runId: RUN_ID,
    });
    expect(fileName).toBe(`mitologi-yunani-awal-semesta-episode-final-1080p-${RUN_ID.slice(0, 8)}.mp4`);

    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-local-direct-tmp-"));
    const localExportsDir = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-local-direct-out-"));
    try {
      const fixedNow = new Date("2026-12-19T14:30:00.000Z");
      const uploadCalls: string[] = [];
      const removedByBucket: Record<string, string[]> = {};
      let completedAsset: Record<string, unknown> | null = null;
      let cleanupRecorded = null as Record<string, unknown> | null;

      const tickRes = await worker.runWorkerTick({
        workerId: "shaa-local-01",
        tempRootDir: tempRoot,
        exportDeliveryMode: "local_direct",
        localExportsDir,
        cleanupCloudTempMedia: true,
        nowFn: () => fixedNow,
        resourcePreflightFn: async () => ({
          ok: true,
          warnings: [],
          blockers: [],
          freeMemBytes: 4 * 1024 * 1024 * 1024,
          totalMemBytes: 8 * 1024 * 1024 * 1024,
          freeDiskBytes: 20 * 1024 * 1024 * 1024,
        }),
        queue: {
          async claimNextAssemblyJob() {
            return {
              id: "job-local-direct-1",
              userId: OWNER_ID,
              projectId: PROJECT_ID,
              episodeId: null,
              productionRunId: RUN_ID,
              jobType: "video_assembly",
              attemptCount: 1,
              maxAttempts: 3,
              workerId: "shaa-local-01",
              leaseToken: "lease-local-1",
              leaseExpiresAt: new Date(fixedNow.getTime() + 300_000).toISOString(),
              payload: {
                title: "Mitologi Yunani",
                exportResolution: "1080p",
                nativeResolution: "2K",
                aspectRatio: "16:9",
                clipPaths: [
                  {
                    clipOrder: 1,
                    bucket: "clips",
                    path: `${OWNER_ID}/runs/${RUN_ID}/clip-001-kiosapi.mp4`,
                    durationSeconds: 8,
                  },
                  {
                    clipOrder: 2,
                    bucket: "clips",
                    path: `${OWNER_ID}/runs/${RUN_ID}/clip-002-kiosapi.mp4`,
                    durationSeconds: 7,
                  },
                ],
                audioPaths: [
                  {
                    id: "aud-1",
                    kind: "voice",
                    bucket: "audio",
                    path: `${OWNER_ID}/projects/${PROJECT_ID}/dialogue-line-1.mp3`,
                    startOffsetSeconds: 0,
                    durationSeconds: 3,
                  },
                  {
                    id: "aud-bible-should-never-delete",
                    kind: "voice",
                    bucket: "audio",
                    path: `${OWNER_ID}/auditions/neoz-leo.mp3`,
                    startOffsetSeconds: 3,
                    durationSeconds: 2,
                  },
                ],
              },
            };
          },
          async renewLeaseAndProgress() {
            return true;
          },
          async completeAssemblyJob({ asset }: { asset: Record<string, unknown> }) {
            completedAsset = asset;
            return { videoAssetId: "asset-local-1" };
          },
          async recordRunLocalExportCleanup({
            cleanupPatch,
          }: {
            cleanupPatch: Record<string, unknown>;
          }) {
            cleanupRecorded = cleanupPatch;
          },
          async failAssemblyJob() {
            throw new Error("Should not fail in local_direct mode");
          },
        },
        storage: {
          async download() {
            return new Uint8Array(Buffer.from("MOCK_MEDIA_BYTES_FOR_LOCAL_DIRECT"));
          },
          async upload() {
            uploadCalls.push("upload");
            throw new Error("Cloud upload must NEVER be called in local_direct mode!");
          },
          async uploadFromFile() {
            uploadCalls.push("uploadFromFile");
            throw new Error("Cloud TUS upload must NEVER be called in local_direct mode!");
          },
          async removeObjects({ bucket, paths }: { bucket: string; paths: string[] }) {
            removedByBucket[bucket] = [...(removedByBucket[bucket] ?? []), ...paths];
            return { removed: paths, skipped: [] };
          },
        },
        assembler: {
          id: "mock_local_direct",
          realFfmpegExecuted: false,
          async assemble({ workDir, outputFileName }: { workDir: string; outputFileName: string }) {
            const outPath = path.join(workDir, outputFileName);
            const payloadBytes = Buffer.from("VERIFIED_FULL_QUALITY_CRF18_MP4_DATA");
            await fsp.writeFile(outPath, payloadBytes);
            const cryptoMod = await import("node:crypto");
            const sha = cryptoMod.createHash("sha256").update(payloadBytes).digest("hex");
            return {
              engine: "mock_local_direct",
              realFfmpegExecuted: false,
              outputPath: outPath,
              outputBytes: null,
              fileSizeBytes: payloadBytes.byteLength,
              sha256Checksum: sha,
              width: 1920,
              height: 1080,
              fps: 24,
              totalDurationSeconds: 15,
              brandingApplied: true,
              resolutionDisclosure: "2K -> 1080p @ 24 FPS",
              ffmpegArgs: [],
            };
          },
        },
      });

      expect(tickRes.status).toBe("completed");
      expect(tickRes.deliveryMode).toBe("local_direct");
      expect(uploadCalls).toEqual([]);
      expect(tickRes.localFilePath).toBeTruthy();
      expect(fsSync.existsSync(tickRes.localFilePath as string)).toBe(true);
      expect(isLocalExportStoragePath(tickRes.exportStoragePath)).toBe(true);
      expect(tickRes.cleanedClipCount).toBe(2);
      expect(tickRes.cleanedAudioCount).toBe(1);
      expect(removedByBucket.clips).toEqual([
        `${OWNER_ID}/runs/${RUN_ID}/clip-001-kiosapi.mp4`,
        `${OWNER_ID}/runs/${RUN_ID}/clip-002-kiosapi.mp4`,
      ]);
      // Voice Bible `/auditions/` path MUST NEVER be deleted!
      expect(removedByBucket.audio).toEqual([
        `${OWNER_ID}/projects/${PROJECT_ID}/dialogue-line-1.mp3`,
      ]);
      expect(completedAsset).not.toBeNull();
      expect(cleanupRecorded?.storageCleanedUp).toBe(true);

      // Library builder preserves local_direct exports even when cloud `verifiedStoragePaths` is empty
      const localExportPath = tickRes.exportStoragePath ?? "";
      const libItems = buildFinalVideoLibraryItems({
        runs: [
          {
            id: RUN_ID,
            project_id: PROJECT_ID,
            episode_id: null,
            title: "Mitologi Yunani",
            status: "completed",
            final_video_asset_id: "asset-local-1",
            teaser_video_asset_id: null,
            diagnostics: {
              localExport: {
                deliveryMode: "local_direct",
                localFilePath: tickRes.localFilePath,
                storageCleanedUp: true,
              },
            },
            completed_at: fixedNow.toISOString(),
            created_at: fixedNow.toISOString(),
          },
        ],
        assets: [
          {
            id: "asset-local-1",
            project_id: PROJECT_ID,
            episode_id: null,
            asset_type: "assembled_episode",
            storage_bucket: "exports",
            storage_path: localExportPath,
            native_resolution: "2K",
            export_resolution: "1080p",
            resolution_disclosure: "2K -> 1080p",
            aspect_ratio: "16:9",
            fps: 24,
            duration_seconds: 15,
            file_size_bytes: 36,
            has_native_audio: true,
            branding_applied: true,
            archived_at: fixedNow.toISOString(),
            created_at: fixedNow.toISOString(),
          },
        ],
        projects: [
          {
            id: PROJECT_ID,
            series_id: null,
            title: "Mitologi Yunani",
            content_type: "informational",
            genres: ["mythology"],
            dialogue_language: "id",
            platform: "youtube",
            packaging: {},
          },
        ],
        episodes: [],
        series: [],
        verifiedStoragePaths: new Set<string>(),
      });

      expect(libItems).toHaveLength(1);
      expect(libItems[0]?.deliveryMode).toBe("local_direct");
      expect(libItems[0]?.localFilePath).toBe(tickRes.localFilePath);
      expect(libItems[0]?.storageCleanedUp).toBe(true);
    } finally {
      await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
      await fsp.rm(localExportsDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
