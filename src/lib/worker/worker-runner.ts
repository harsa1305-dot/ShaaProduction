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
import {
  checkWorkerResourcePreflight,
  computeFileSha256Stream,
  normalizeBrandingSpec,
} from "./ffmpeg-assembler";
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
  WorkerResourcePreflightResult,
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
  /** Optional directory where verified local MP4 outputs are preserved if upload fails. */
  preservedExportsDir?: string;
  leaseDurationMs?: number;
  /** Strictly locked to 1 for local CPU/RAM safety on 5–10 minute 1080p renders. */
  maxConcurrentJobs?: number;
  /** Optional injectable pre-job RAM/disk preflight check (defaults to real OS `freemem` + `statfs`). */
  resourcePreflightFn?: (params: {
    targetDir: string;
    estimatedDurationSeconds: number;
    exportResolution: "720p" | "1080p";
  }) => Promise<WorkerResourcePreflightResult>;
  now?: () => Date;
}

export interface WorkerTickResult {
  processed: boolean;
  jobId?: string;
  outcome?: "completed" | "retrying" | "failed";
  videoAssetId?: string;
  exportStoragePath?: string;
  /** Non-null when upload or DB completion failed after render succeeded: verified local MP4 was preserved safely. */
  preservedLocalOutputPath?: string | null;
  /** True when a retry reused an already-preserved verified local MP4 instead of re-rendering. */
  reusedPreservedRender?: boolean;
  /** True when a retry skipped redundant Storage re-upload because a prior upload already succeeded before DB error. */
  reusedCompletedUpload?: boolean;
  resourceWarnings?: string[];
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
  private readonly preservedExportsDir: string;
  private readonly leaseDurationMs: number;
  private readonly resourcePreflightFn: (params: {
    targetDir: string;
    estimatedDurationSeconds: number;
    exportResolution: "720p" | "1080p";
  }) => Promise<WorkerResourcePreflightResult>;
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
    this.preservedExportsDir = path.resolve(
      options.preservedExportsDir ?? path.join(this.tempRootDir, "preserved-exports")
    );
    this.leaseDurationMs = Math.max(30_000, options.leaseDurationMs ?? 5 * 60 * 1000);
    // Hard-locked to 1 concurrent job to prevent OOM / CPU contention on 10-minute 1080p renders.
    this.maxConcurrentJobs = 1;
    this.resourcePreflightFn =
      options.resourcePreflightFn ?? ((p) => checkWorkerResourcePreflight(p));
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
    let preservedLocalOutputPath: string | null = null;
    let preservedMetaPath: string | null = null;
    let preservedTusUploadUrl: string | null = null;
    let preservedTusOffset = 0;
    let reusedPreservedRender = false;
    let reusedCompletedUpload = false;
    let preservedUploadedMetadata: {
      path: string;
      byteLength: number;
      sha256Checksum: string;
      uploadMode?: "buffer" | "stream_direct" | "tus_resumable";
    } | null = null;
    let resourceWarnings: string[] = [];

    const safeJobPrefix = assertSafeFileNameSegment(
      job.id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "job"
    );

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
          code: "LEASE_LOST",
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

      const estimatedDurationSeconds = job.payload.clipPaths.reduce(
        (acc, c) => acc + Math.max(1, Number(c.durationSeconds) || 4),
        0
      );
      const outFileName = assertSafeFileNameSegment(
        `${job.jobType === "teaser_assembly" ? "teaser-30s" : "episode"}-${job.payload.exportResolution}.mp4`
      );
      const exportPath = buildFinalExportPath({
        ownerId: job.userId,
        runId: job.productionRunId,
        kind: job.jobType === "teaser_assembly" ? "teaser_30s" : "episode",
        exportResolution: job.payload.exportResolution,
      });
      const candidatePreservedPath = ensurePathInsideDir(
        this.preservedExportsDir,
        `${safeJobPrefix}-${outFileName}`
      );
      const candidatePreservedMetaPath = ensurePathInsideDir(
        this.preservedExportsDir,
        `${safeJobPrefix}-${outFileName}.meta.json`
      );

      // 0. Check for an already-verified preserved local render from a prior upload OR DB completion failure
      let assemblyResult: AssemblyResult | null = null;
      try {
        const metaRaw = await fs.readFile(candidatePreservedMetaPath, "utf8");
        const meta = JSON.parse(metaRaw) as {
          jobId?: string;
          exportStoragePath?: string;
          sha256Checksum?: string;
          fileSizeBytes?: number;
          tusUploadUrl?: string | null;
          tusLastConfirmedOffset?: number;
          uploadCompleted?: boolean;
          uploadedStoragePath?: string | null;
          uploadedByteLength?: number;
          uploadMode?: "buffer" | "stream_direct" | "tus_resumable" | null;
          nativeResolution?: "768P" | "2K";
          exportResolution?: "720p" | "1080p";
          resolutionDisclosure?: string;
          width?: number;
          height?: number;
          aspectRatio?: "16:9" | "9:16";
          fps?: number;
          totalDurationSeconds?: number;
          brandingApplied?: boolean;
          engine?: "local_ffmpeg" | "mock_fixture";
          realFfmpegExecuted?: boolean;
        };
        if (meta.jobId === job.id && meta.sha256Checksum && meta.fileSizeBytes) {
          const st = await fs.stat(candidatePreservedPath);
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
                meta.uploadedStoragePath === exportPath
              ) {
                let remoteStillExists = true;
                if (typeof this.storage.exists === "function") {
                  try {
                    remoteStillExists = await this.storage.exists({
                      ownerId: job.userId,
                      bucket: "exports",
                      path: exportPath,
                    });
                  } catch {
                    // Fall back safely to re-uploading the preserved local render if exists check transiently fails
                    remoteStillExists = false;
                  }
                }
                if (remoteStillExists) {
                  reusedCompletedUpload = true;
                  preservedUploadedMetadata = {
                    path: exportPath,
                    byteLength: Number(meta.uploadedByteLength ?? st.size) || st.size,
                    sha256Checksum: actualSha,
                    uploadMode: meta.uploadMode ?? "tus_resumable",
                  };
                }
              }
              assemblyResult = {
                engine: meta.engine ?? "local_ffmpeg",
                realFfmpegExecuted: Boolean(meta.realFfmpegExecuted),
                outputPath: candidatePreservedPath,
                outputBytes: new Uint8Array(0),
                outputBufferedInMemory: false,
                fileSizeBytes: st.size,
                sha256Checksum: actualSha,
                nativeResolution: meta.nativeResolution ?? job.payload.nativeResolution,
                exportResolution: meta.exportResolution ?? job.payload.exportResolution,
                resolutionDisclosure: meta.resolutionDisclosure ?? "",
                width: meta.width ?? 1920,
                height: meta.height ?? 1080,
                aspectRatio: meta.aspectRatio ?? job.payload.aspectRatio,
                fps: meta.fps ?? (job.payload.fps || 24),
                totalDurationSeconds: meta.totalDurationSeconds ?? estimatedDurationSeconds,
                brandingApplied: meta.brandingApplied ?? true,
                ffmpegArgs: [],
                durationMs: 0,
              };
            }
          }
        }
      } catch {
        // No valid preserved render; proceed with preflight + normal render.
      }

      if (!assemblyResult) {
        // 0b. Pre-job RAM & temporary disk safety preflight BEFORE downloading clips or spawning FFmpeg
        const preflight = await this.resourcePreflightFn({
          targetDir: this.tempRootDir,
          estimatedDurationSeconds,
          exportResolution: job.payload.exportResolution,
        });
        resourceWarnings = [...preflight.warnings];
        if (!preflight.ok) {
          throw new ProviderError({
            provider: "ffmpeg",
            code: "INSUFFICIENT_RESOURCES",
            retryable: true,
            message: `Preflight sumber daya lokal gagal sebelum render dimulai: ${preflight.blockers.join(" ")}`,
          });
        }

        await renew(10);

        // 1. Validate unique clip ordering & download source clips strictly under jobDir with temp byte cap
        let downloadedTotalBytes = 0;
        const localClips: AssemblyClipInputFile[] = [];
        const ordered = [...job.payload.clipPaths].sort((a, b) => a.clipOrder - b.clipOrder);
        const seenClipOrders = new Set<number>();
        for (const item of ordered) {
          if (seenClipOrders.has(item.clipOrder)) {
            throw new ProviderError({
              provider: "ffmpeg",
              code: "VALIDATION_ERROR",
              retryable: false,
              message: `Duplicate clipOrder ${item.clipOrder} rejected before FFmpeg assembly.`,
            });
          }
          seenClipOrders.add(item.clipOrder);
        }
        if (
          typeof job.payload.expectedClipCount === "number" &&
          job.payload.expectedClipCount > 0 &&
          ordered.length < job.payload.expectedClipCount
        ) {
          throw new ProviderError({
            provider: "ffmpeg",
            code: "TASK_NOT_READY",
            retryable: false,
            message: `Incomplete assembly payload: ${ordered.length}/${job.payload.expectedClipCount} clip(s) present.`,
          });
        }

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
            cameraDirection: item.cameraDirection,
            promptVisual: item.promptVisual,
            shotType: item.shotType,
            hasSpokenDialogue: item.hasSpokenDialogue,
            dialogueWordCount: item.dialogueWordCount,
          });
        }

        // 2. Download optional `.ass` subtitle ONLY when explicitly opted in (`includeSubtitles: true`)
        // Subtitles are strictly OFF by default across the entire SHAA rendering pipeline.
        let subtitleLocalPath: string | null = null;
        const shouldUseSubtitles =
          job.payload.includeSubtitles === true && Boolean(job.payload.subtitlePath);
        if (shouldUseSubtitles && job.payload.subtitlePath) {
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
        const outputLocalPath = ensurePathInsideDir(jobDir, outFileName);
        const supportsStreamingUpload = typeof this.storage.uploadFromFile === "function";

        assemblyResult = await this.assembler.assemble({
          workDir: jobDir,
          outputPath: outputLocalPath,
          clips: localClips,
          requestedTargetDurationSeconds:
            job.payload.requestedTargetDurationSeconds ?? estimatedDurationSeconds,
          expectedClipCount: job.payload.expectedClipCount ?? localClips.length,
          requestedVideoCount: job.payload.requestedVideoCount ?? 1,
          audioTracks: localAudioTracks,
          includeSubtitles: shouldUseSubtitles,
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
          visualProfile: job.payload.visualProfile ?? null,
          motionConfig: job.payload.motionConfig ?? null,
          audioMode: job.payload.audioMode,
          intentionalPauseWindows: job.payload.intentionalPauseWindows ?? [],
          trimTechnicalTrailingSilence: job.payload.trimTechnicalTrailingSilence !== false,
          cleanupReplacedSourceClips: true,
          omitOutputBytesInMemory: supportsStreamingUpload,
          branding: normalizeBrandingSpec(job.payload.branding),
          onProgress: async (pct) => {
            const mapped = 30 + Math.round((pct / 100) * 55);
            await renew(mapped);
          },
        });
      }

      await renew(90);

      // Helper: safely preserve verified local MP4 + sidecar metadata outside workDir BEFORE finally deletes workDir
      let activeTusUploadUrl: string | null = preservedTusUploadUrl;
      let activeTusOffset = preservedTusOffset;
      const persistPreservedLocalRender = async (state: {
        uploadCompleted: boolean;
        uploadedStoragePath: string | null;
        uploadedByteLength: number;
        uploadMode: "buffer" | "stream_direct" | "tus_resumable" | null;
      }) => {
        try {
          await fs.mkdir(this.preservedExportsDir, { recursive: true });
          if (!reusedPreservedRender && assemblyResult.outputPath) {
            try {
              await fs.rename(assemblyResult.outputPath, candidatePreservedPath);
            } catch {
              await fs.copyFile(assemblyResult.outputPath, candidatePreservedPath);
            }
          }
          await fs.writeFile(
            candidatePreservedMetaPath,
            JSON.stringify(
              {
                jobId: job.id,
                exportStoragePath: exportPath,
                sha256Checksum: assemblyResult.sha256Checksum,
                fileSizeBytes: assemblyResult.fileSizeBytes,
                tusUploadUrl: activeTusUploadUrl,
                tusLastConfirmedOffset: activeTusOffset,
                uploadCompleted: state.uploadCompleted,
                uploadedStoragePath: state.uploadedStoragePath,
                uploadedByteLength: state.uploadedByteLength,
                uploadMode: state.uploadMode,
                nativeResolution: assemblyResult.nativeResolution,
                exportResolution: assemblyResult.exportResolution,
                resolutionDisclosure: assemblyResult.resolutionDisclosure,
                width: assemblyResult.width,
                height: assemblyResult.height,
                aspectRatio: assemblyResult.aspectRatio,
                fps: assemblyResult.fps,
                totalDurationSeconds: assemblyResult.totalDurationSeconds,
                brandingApplied: assemblyResult.brandingApplied,
                engine: assemblyResult.engine,
                realFfmpegExecuted: assemblyResult.realFfmpegExecuted,
                preservedAt: this.now().toISOString(),
              },
              null,
              2
            ),
            "utf8"
          );
          preservedLocalOutputPath = candidatePreservedPath;
          preservedMetaPath = candidatePreservedMetaPath;
        } catch {
          // Best-effort preservation; original error will still be rethrown by caller.
        }
      };

      // 4. Upload assembled MP4 to private `exports` bucket (skip redundant upload if prior attempt uploaded 100% before DB error!)
      const supportsStreamingUpload = typeof this.storage.uploadFromFile === "function";
      let uploaded: {
        path: string;
        byteLength: number;
        sha256Checksum: string;
        uploadMode?: "buffer" | "stream_direct" | "tus_resumable";
      };
      if (reusedCompletedUpload && preservedUploadedMetadata) {
        uploaded = preservedUploadedMetadata;
      } else {
        try {
          uploaded =
            supportsStreamingUpload && this.storage.uploadFromFile
              ? await this.storage.uploadFromFile({
                  ownerId: job.userId,
                  bucket: "exports",
                  path: exportPath,
                  localFilePath: assemblyResult.outputPath,
                  fileSizeBytes: assemblyResult.fileSizeBytes,
                  sha256Checksum: assemblyResult.sha256Checksum,
                  contentType: "video/mp4",
                  upsert: true,
                  resumeUploadUrl: activeTusUploadUrl,
                  onTusSessionCreated: (url) => {
                    activeTusUploadUrl = url;
                  },
                  onUploadProgress: async (info) => {
                    activeTusOffset = info.uploadedBytes;
                    if (info.tusUploadUrl) activeTusUploadUrl = info.tusUploadUrl;
                    const pct =
                      info.totalBytes > 0
                        ? 90 + Math.min(9, Math.floor((info.uploadedBytes / info.totalBytes) * 9))
                        : 90;
                    await renew(pct);
                  },
                })
              : await this.storage.upload({
                  ownerId: job.userId,
                  bucket: "exports",
                  path: exportPath,
                  bytes:
                    assemblyResult.outputBytes.byteLength > 0 || assemblyResult.fileSizeBytes === 0
                      ? assemblyResult.outputBytes
                      : new Uint8Array(await fs.readFile(assemblyResult.outputPath)),
                  contentType: "video/mp4",
                  upsert: true,
                });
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
          // CRITICAL: Preserve verified local render + TUS resume session BEFORE finally removes workDir!
          await persistPreservedLocalRender({
            uploadCompleted: false,
            uploadedStoragePath: null,
            uploadedByteLength: 0,
            uploadMode: null,
          });
          throw uploadErr;
        }
      }

      // 5. Commit completion + video_assets metadata (preserve local MP4 + uploadCompleted flag if DB write fails transiently!)
      let completed: { videoAssetId: string };
      try {
        completed = await this.queue.completeAssemblyJob({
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
            durationValidation: assemblyResult.durationValidation,
            trailingSilenceTrimmedSeconds: assemblyResult.trailingSilenceTrimmedSeconds,
            qualityGate: assemblyResult.qualityGate,
          },
          completedAt: this.now().toISOString(),
        });
      } catch (completeErr) {
        const isLeaseLost =
          (completeErr instanceof ProviderError && completeErr.code === "LEASE_LOST") ||
          (completeErr !== null &&
            typeof completeErr === "object" &&
            "code" in completeErr &&
            (completeErr as { code?: unknown }).code === "LEASE_LOST");
        if (!isLeaseLost) {
          await persistPreservedLocalRender({
            uploadCompleted: true,
            uploadedStoragePath: uploaded.path,
            uploadedByteLength: uploaded.byteLength,
            uploadMode: uploaded.uploadMode ?? "tus_resumable",
          });
        }
        throw completeErr;
      }

      // Only delete preserved local export copy AFTER Supabase Storage + DB completion both succeeded
      if (preservedLocalOutputPath) {
        await fs.unlink(preservedLocalOutputPath).catch(() => {});
      }
      if (preservedMetaPath) {
        await fs.unlink(preservedMetaPath).catch(() => {});
      }

      return {
        processed: true,
        jobId: job.id,
        outcome: "completed",
        videoAssetId: completed.videoAssetId,
        exportStoragePath: uploaded.path,
        preservedLocalOutputPath: null,
        reusedPreservedRender,
        reusedCompletedUpload,
        resourceWarnings,
        assemblyResult,
        tempDirCleaned: true,
      };
    } catch (err) {
      const errorCode = err instanceof ProviderError ? err.code : "TASK_FAILED";
      const retryable = err instanceof ProviderError ? err.retryable : true;
      const baseErrorMessage = err instanceof Error ? err.message : "Worker assembly failed";
      const errorMessage = preservedLocalOutputPath
        ? `${baseErrorMessage} [Local render preserved safely at: ${preservedLocalOutputPath}]`
        : baseErrorMessage;

      const canRetry = retryable && job.attemptCount < job.maxAttempts;
      const backoffMs = Math.min(10 * 60 * 1000, 15_000 * 2 ** Math.max(0, job.attemptCount - 1));
      const nextRetryAt = canRetry
        ? new Date(this.now().getTime() + backoffMs).toISOString()
        : null;

      // Never attempt to fail a job whose lease is already lost to another worker or completed
      if (errorCode !== "LEASE_LOST") {
        await this.queue.failAssemblyJob({
          job,
          nextStatus: canRetry ? "retrying" : "failed",
          nextRetryAt,
          errorCode,
          errorMessage,
        });
      }

      return {
        processed: true,
        jobId: job.id,
        outcome: canRetry ? "retrying" : "failed",
        preservedLocalOutputPath,
        reusedPreservedRender,
        reusedCompletedUpload,
        resourceWarnings,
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
