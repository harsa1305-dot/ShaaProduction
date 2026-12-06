import type {
  ProductionAspectRatio,
  ProductionJobState,
  ProductionStorageBucket,
} from "@/lib/production/types";
import type { TargetExportResolution } from "@/lib/providers/cost-calculator";

export interface FfmpegAvailabilityResult {
  available: boolean;
  binaryPath: string;
  versionLine: string | null;
  checkedAt: string;
  installHint: string;
}

export interface VideoBrandingSpec {
  /** Subtle corner watermark displayed throughout the episode. */
  cornerWatermarkText: "ShaaProduction";
  /** Centered studio text displayed 2–5 seconds before the final frame (NO separate end card). */
  endingCenterText: "ShaaProduction";
  /** Clamped strictly inside [2, 5] seconds before video end. */
  endingWindowSeconds: number;
  /** Strictly false per SHAA branding specification (no separate end card). */
  separateEndCard: false;
  cornerPosition?: "top_right" | "bottom_right";
}

export interface AssemblyClipInputFile {
  clipOrder: number;
  localPath: string;
  durationSeconds: number;
}

export interface AssemblyRequest {
  workDir: string;
  outputPath: string;
  clips: AssemblyClipInputFile[];
  subtitleLocalPath?: string | null;
  nativeResolution: "768P" | "2K";
  exportResolution: TargetExportResolution;
  aspectRatio: ProductionAspectRatio;
  fps: number;
  targetLufs: number;
  clipCrossfadeSeconds: number;
  branding: VideoBrandingSpec;
  onProgress?: (percent: number, stageLabel: string) => Promise<void> | void;
}

export interface AssemblyResult {
  engine: "local_ffmpeg" | "mock_fixture";
  realFfmpegExecuted: boolean;
  outputPath: string;
  outputBytes: Uint8Array;
  fileSizeBytes: number;
  sha256Checksum: string;
  nativeResolution: "768P" | "2K";
  exportResolution: TargetExportResolution;
  resolutionDisclosure: string;
  width: number;
  height: number;
  aspectRatio: ProductionAspectRatio;
  fps: number;
  totalDurationSeconds: number;
  brandingApplied: boolean;
  ffmpegArgs: string[];
  durationMs: number;
}

/**
 * Decoupled media assembler contract so the worker can seamlessly move from
 * local Windows FFmpeg to a Docker container or dedicated VPS without changing
 * `ProductionOrchestrator` or `ProductionWorkerRunner`.
 */
export interface MediaAssembler {
  readonly id: string;
  checkAvailability(): Promise<FfmpegAvailabilityResult>;
  assemble(request: AssemblyRequest): Promise<AssemblyResult>;
}

export interface ClaimedAssemblyJob {
  id: string;
  userId: string;
  projectId: string;
  episodeId: string | null;
  productionRunId: string;
  jobType: "video_assembly" | "teaser_assembly";
  attemptCount: number;
  maxAttempts: number;
  workerId: string;
  leaseToken: string;
  leaseExpiresAt: string;
  payload: {
    runId: string;
    title: string;
    clipPaths: Array<{
      clipOrder: number;
      bucket: ProductionStorageBucket;
      path: string;
      durationSeconds: number;
    }>;
    subtitleBucket?: ProductionStorageBucket | null;
    subtitlePath?: string | null;
    exportResolution: TargetExportResolution;
    nativeResolution: "768P" | "2K";
    aspectRatio: ProductionAspectRatio;
    fps: number;
    targetLufs?: number;
    clipCrossfadeSeconds?: number;
    branding?: Partial<VideoBrandingSpec>;
  };
}

/**
 * Persistent lease-based job queue contract preventing duplicate work across workers.
 */
export interface WorkerQueuePort {
  claimNextAssemblyJob(params: {
    workerId: string;
    leaseDurationMs: number;
    nowIso: string;
  }): Promise<ClaimedAssemblyJob | null>;
  renewLeaseAndProgress(params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    progress: number;
    leaseExpiresAt: string;
    heartbeatAt: string;
  }): Promise<boolean>;
  completeAssemblyJob(params: {
    job: ClaimedAssemblyJob;
    asset: {
      storageBucket: "exports";
      storagePath: string;
      fileSizeBytes: number;
      sha256Checksum: string;
      nativeResolution: "768P" | "2K";
      exportResolution: TargetExportResolution;
      resolutionDisclosure: string;
      aspectRatio: ProductionAspectRatio;
      fps: number;
      durationSeconds: number;
      brandingApplied: boolean;
      engine: "local_ffmpeg" | "mock_fixture";
    };
    completedAt: string;
  }): Promise<{ videoAssetId: string }>;
  failAssemblyJob(params: {
    job: ClaimedAssemblyJob;
    nextStatus: Extract<ProductionJobState, "retrying" | "failed">;
    nextRetryAt: string | null;
    errorCode: string;
    errorMessage: string;
  }): Promise<void>;
}
