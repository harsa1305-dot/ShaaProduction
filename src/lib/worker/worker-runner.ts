import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildFinalExportPath,
  type ProductionStoragePort,
} from "@/lib/production/storage-service";
import { PHASE4_DEFAULT_AUDIO_LUFS } from "@/lib/production/types";
import { ProviderError } from "@/lib/providers/errors";
import { normalizeBrandingSpec } from "./ffmpeg-assembler";
import {
  assertSafeFileNameSegment,
  cleanupWorkerJobDir,
  ensurePathInsideDir,
  MAX_WORKER_TEMP_DIR_BYTES,
} from "./path-safety";
import type {
  AssemblyAudioInputFile,
  AssemblyClipInputFile,
  AssemblyResult,
  ClaimedAssemblyJob,
  MediaAssembler,
  WorkerQueuePort,
} from "./types";

const ALLOWED_AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".aac", ".m4a", ".ogg", ".flac"]);

function resolveSafeAudioExtension(storagePath: string): string {
  const ext = path.extname(storagePath).toLowerCase();
  return ALLOWED_AUDIO_EXTENSIONS.has(ext) ? ext : ".mp3";
}

export interface ProductionWorkerRunnerOptions {
  workerId?: string;
  queue: WorkerQueuePort;
  storage: ProductionStoragePort;
  assembler: MediaAssembler;
  tempRootDir?: string;
  leaseDurationMs?: number;
  /** Strictly bounded concurrency (default 1, hard cap 2). */
  maxConcurrentJobs?: number;
  now?: () => Date;
}

export interface WorkerTickResult {
  processed: boolean;
  jobId?: string;
  outcome?: "completed" | "retrying" | "failed";
  videoAssetId?: string;
  exportStoragePath?: string;
  assemblyResult?: AssemblyResult;
  errorMessage?: string;
  tempDirCleaned: boolean;
}

/**
 * Modular, lease-locked async worker runner for Phase 4 video assembly.
 *
 * Designed to execute as a standalone local Windows process (or future Docker/VPS worker),
 * NEVER inside a Vercel Serverless Function request:
 *   - Claims jobs atomically via lease tokens so two workers never process the same job.
 *   - Downloads source clips & `.ass` subtitle from private Supabase Storage.
 *   - Validates local paths (path traversal blocked) and enforces temp disk size cap.
 *   - Runs injected `MediaAssembler` (`LocalFfmpegAssembler` or `MockFixtureAssembler`).
 *   - Uploads final MP4 into private `exports` bucket with SHA-256 checksum.
 *   - Always cleans up temporary files in `finally`.
 *   - Applies bounded retry with exponential backoff on retryable errors.
 */
export class ProductionWorkerRunner {
  public readonly workerId: string;
  public readonly maxConcurrentJobs: number;
  private readonly queue: WorkerQueuePort;
  private readonly storage: ProductionStoragePort;
  private readonly assembler: MediaAssembler;
  private readonly tempRootDir: string;
  private readonly leaseDurationMs: number;
  private readonly now: () => Date;
  private activeCount = 0;

  constructor(options: ProductionWorkerRunnerOptions) {
    this.workerId =
      options.workerId?.trim() || `shaa-worker-${os.hostname()}-${crypto.randomUUID().slice(0, 8)}`;
    this.queue = options.queue;
    this.storage = options.storage;
    this.assembler = options.assembler;
    this.tempRootDir = path.resolve(
      options.tempRootDir ?? path.join(os.tmpdir(), "shaa-production-worker")
    );
    this.leaseDurationMs = Math.max(30_000, options.leaseDurationMs ?? 5 * 60 * 1000);
    this.maxConcurrentJobs = Math.max(1, Math.min(2, options.maxConcurrentJobs ?? 1));
    this.now = options.now ?? (() => new Date());
  }

  getActiveJobCount(): number {
    return this.activeCount;
  }

  async processNextJob(): Promise<WorkerTickResult> {
    if (this.activeCount >= this.maxConcurrentJobs) {
      return { processed: false, tempDirCleaned: true };
    }

    const nowDate = this.now();
    const claimed = await this.queue.claimNextAssemblyJob({
      workerId: this.workerId,
      leaseDurationMs: this.leaseDurationMs,
      nowIso: nowDate.toISOString(),
    });

    if (!claimed) {
      return { processed: false, tempDirCleaned: true };
    }

    this.activeCount += 1;
    try {
      return await this.executeClaimedJob(claimed);
    } finally {
      this.activeCount -= 1;
    }
  }

  private async executeClaimedJob(job: ClaimedAssemblyJob): Promise<WorkerTickResult> {
    await fs.mkdir(this.tempRootDir, { recursive: true });
    const safeFolder = assertSafeFileNameSegment(
      `job-${job.id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48)}-${Date.now()}`
    );
    const jobDir = ensurePathInsideDir(this.tempRootDir, safeFolder);
    await fs.mkdir(jobDir, { recursive: true });

    let tempDirCleaned = false;

    const renew = async (progress: number) => {
      const t = this.now();
      const ok = await this.queue.renewLeaseAndProgress({
        jobId: job.id,
        workerId: this.workerId,
        leaseToken: job.leaseToken,
        progress: Math.max(0, Math.min(100, Math.round(progress))),
        leaseExpiresAt: new Date(t.getTime() + this.leaseDurationMs).toISOString(),
        heartbeatAt: t.toISOString(),
      });
      if (!ok) {
        throw new ProviderError({
          provider: "ffmpeg",
          code: "TASK_FAILED",
          retryable: false,
          message: `Lost worker lease on job '${job.id}' (lease token invalidated).`,
        });
      }
    };

    try {
      if (!job.payload.clipPaths || job.payload.clipPaths.length === 0) {
        throw new ProviderError({
          provider: "ffmpeg",
          code: "VALIDATION_ERROR",
          retryable: false,
          message: "Assembly job payload contains 0 input clips.",
        });
      }

      await renew(10);

      // 1. Download source clips strictly under jobDir with temp byte cap
      let downloadedTotalBytes = 0;
      const localClips: AssemblyClipInputFile[] = [];
      const ordered = [...job.payload.clipPaths].sort((a, b) => a.clipOrder - b.clipOrder);

      for (const item of ordered) {
        const dl = await this.storage.download({
          ownerId: job.userId,
          bucket: item.bucket,
          path: item.path,
        });
        downloadedTotalBytes += dl.byteLength;
        if (downloadedTotalBytes > MAX_WORKER_TEMP_DIR_BYTES) {
          throw new ProviderError({
            provider: "ffmpeg",
            code: "VALIDATION_ERROR",
            retryable: false,
            message: "Downloaded clip bytes exceed worker temporary directory cap.",
          });
        }
        const fileName = assertSafeFileNameSegment(
          `clip-${String(item.clipOrder).padStart(3, "0")}.mp4`
        );
        const localPath = ensurePathInsideDir(jobDir, fileName);
        await fs.writeFile(localPath, dl.bytes);
        localClips.push({
          clipOrder: item.clipOrder,
          localPath,
          durationSeconds: item.durationSeconds,
        });
      }

      // 2. Download optional `.ass` subtitle from private `subtitles` bucket
      let subtitleLocalPath: string | null = null;
      if (job.payload.subtitlePath) {
        const subDl = await this.storage.download({
          ownerId: job.userId,
          bucket: job.payload.subtitleBucket ?? "subtitles",
          path: job.payload.subtitlePath,
        });
        subtitleLocalPath = ensurePathInsideDir(jobDir, "subtitles.ass");
        await fs.writeFile(subtitleLocalPath, subDl.bytes);
      }

      // 2b. Download optional external audio tracks (`voice`, `bgm`, `sfx`, `ambient`) from private `audio` bucket
      const localAudioTracks: AssemblyAudioInputFile[] = [];
      const rawAudioEntries = Array.isArray(job.payload.audioPaths) ? job.payload.audioPaths : [];
      for (let i = 0; i < rawAudioEntries.length; i += 1) {
        const entry = rawAudioEntries[i]!;
        if (entry.muted) continue;
        const audioBucket = entry.bucket ?? "audio";
        const audioDl = await this.storage.download({
          ownerId: job.userId,
          bucket: audioBucket,
          path: entry.path,
        });
        downloadedTotalBytes += audioDl.byteLength;
        if (downloadedTotalBytes > MAX_WORKER_TEMP_DIR_BYTES) {
          throw new ProviderError({
            provider: "ffmpeg",
            code: "VALIDATION_ERROR",
            retryable: false,
            message: "Downloaded audio & clip bytes exceed worker temporary directory cap.",
          });
        }
        const ext = resolveSafeAudioExtension(entry.path);
        const audioFileName = assertSafeFileNameSegment(
          `audio-${String(i + 1).padStart(3, "0")}${ext}`
        );
        const audioLocalPath = ensurePathInsideDir(jobDir, audioFileName);
        await fs.writeFile(audioLocalPath, audioDl.bytes);
        localAudioTracks.push({
          id: entry.id,
          kind: entry.kind,
          localPath: audioLocalPath,
          startOffsetSeconds: entry.startOffsetSeconds,
          offsetMs: entry.offsetMs,
          durationSeconds: entry.durationSeconds,
          volume: entry.volume,
          fadeInSeconds: entry.fadeInSeconds,
          fadeOutSeconds: entry.fadeOutSeconds,
          loop: entry.loop,
          muted: false,
        });
      }

      await renew(30);

      // 3. Execute decoupled MediaAssembler (`LocalFfmpegAssembler` / `MockFixtureAssembler`)
      const outFileName = assertSafeFileNameSegment(
        `${job.jobType === "teaser_assembly" ? "teaser-30s" : "episode"}-${job.payload.exportResolution}.mp4`
      );
      const outputLocalPath = ensurePathInsideDir(jobDir, outFileName);

      const assemblyResult = await this.assembler.assemble({
        workDir: jobDir,
        outputPath: outputLocalPath,
        clips: localClips,
        audioTracks: localAudioTracks,
        subtitleLocalPath,
        nativeResolution: job.payload.nativeResolution,
        exportResolution: job.payload.exportResolution,
        aspectRatio: job.payload.aspectRatio,
        framingMode: job.payload.framingMode,
        fps: job.payload.fps || 24,
        targetLufs: job.payload.targetLufs ?? PHASE4_DEFAULT_AUDIO_LUFS,
        clipCrossfadeSeconds: job.payload.clipCrossfadeSeconds ?? 0.18,
        includeNativeClipAudio: job.payload.includeNativeClipAudio,
        nativeAudioVolume: job.payload.nativeAudioVolume,
        branding: normalizeBrandingSpec(job.payload.branding),
        onProgress: async (pct) => {
          const mapped = 30 + Math.round((pct / 100) * 55);
          await renew(mapped);
        },
      });

      await renew(90);

      // 4. Upload assembled MP4 to private `exports` bucket (never store video binaries in Postgres!)
      const exportPath = buildFinalExportPath({
        ownerId: job.userId,
        runId: job.productionRunId,
        kind: job.jobType === "teaser_assembly" ? "teaser_30s" : "episode",
        exportResolution: job.payload.exportResolution,
      });

      const uploaded = await this.storage.upload({
        ownerId: job.userId,
        bucket: "exports",
        path: exportPath,
        bytes: assemblyResult.outputBytes,
        contentType: "video/mp4",
        upsert: true,
      });

      // 5. Commit completion + video_assets metadata
      const completed = await this.queue.completeAssemblyJob({
        job,
        asset: {
          storageBucket: "exports",
          storagePath: uploaded.path,
          fileSizeBytes: uploaded.byteLength,
          sha256Checksum: uploaded.sha256Checksum,
          nativeResolution: assemblyResult.nativeResolution,
          exportResolution: assemblyResult.exportResolution,
          resolutionDisclosure: assemblyResult.resolutionDisclosure,
          aspectRatio: assemblyResult.aspectRatio,
          fps: assemblyResult.fps,
          durationSeconds: assemblyResult.totalDurationSeconds,
          brandingApplied: assemblyResult.brandingApplied,
          engine: assemblyResult.engine,
        },
        completedAt: this.now().toISOString(),
      });

      return {
        processed: true,
        jobId: job.id,
        outcome: "completed",
        videoAssetId: completed.videoAssetId,
        exportStoragePath: uploaded.path,
        assemblyResult,
        tempDirCleaned: true,
      };
    } catch (err) {
      const errorCode = err instanceof ProviderError ? err.code : "TASK_FAILED";
      const retryable = err instanceof ProviderError ? err.retryable : true;
      const errorMessage = err instanceof Error ? err.message : "Worker assembly failed";

      const canRetry = retryable && job.attemptCount < job.maxAttempts;
      const backoffMs = Math.min(10 * 60 * 1000, 15_000 * 2 ** Math.max(0, job.attemptCount - 1));
      const nextRetryAt = canRetry
        ? new Date(this.now().getTime() + backoffMs).toISOString()
        : null;

      await this.queue.failAssemblyJob({
        job,
        nextStatus: canRetry ? "retrying" : "failed",
        nextRetryAt,
        errorCode,
        errorMessage,
      });

      return {
        processed: true,
        jobId: job.id,
        outcome: canRetry ? "retrying" : "failed",
        errorMessage,
        tempDirCleaned: true,
      };
    } finally {
      try {
        await cleanupWorkerJobDir(this.tempRootDir, jobDir);
        tempDirCleaned = true;
      } catch {
        tempDirCleaned = false;
      }
      void tempDirCleaned;
    }
  }
}
