import type {
  AnimeMotionConfig,
  ClipMotionPlanItem,
} from "@/lib/production/anime-motion";
import type { IntentionalPauseWindow } from "@/lib/production/audio-sync";
import type { MeasurableVideoQualityGateReport } from "@/lib/production/video-quality-gate";
import type { ResolvedVisualProfileConfig } from "@/lib/production/visual-profiles";
import type {
  ProductionAspectRatio,
  ProductionAudioMode,
  ProductionJobState,
  ProductionStorageBucket,
} from "@/lib/production/types";
import type { TargetExportResolution } from "@/lib/providers/cost-calculator";
import type { AssembledOutputVerification } from "./compositing-engine";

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

export type AssemblyAudioTrackKind = "voice" | "bgm" | "music" | "sfx" | "ambient";

export interface AssemblyAudioPathPayload {
  id?: string;
  kind: AssemblyAudioTrackKind;
  bucket?: ProductionStorageBucket;
  path: string;
  startOffsetSeconds?: number;
  offsetMs?: number;
  durationSeconds?: number | null;
  volume?: number;
  fadeInSeconds?: number;
  fadeOutSeconds?: number;
  loop?: boolean;
  muted?: boolean;
}

export interface AssemblyAudioInputFile {
  id?: string;
  kind: AssemblyAudioTrackKind;
  localPath: string;
  startOffsetSeconds?: number;
  offsetMs?: number;
  durationSeconds?: number | null;
  volume?: number;
  fadeInSeconds?: number;
  fadeOutSeconds?: number;
  loop?: boolean;
  muted?: boolean;
}

export interface AssemblyClipInputFile {
  clipOrder: number;
  localPath: string;
  durationSeconds: number;
  /** Optional scene metadata enabling per-clip selective Animate-on-Twos vs smooth 24 FPS cadence. */
  cameraDirection?: string;
  promptVisual?: string;
  shotType?: string;
  hasSpokenDialogue?: boolean;
  dialogueWordCount?: number;
}

export interface AssemblyCompositingReport {
  profile: ResolvedVisualProfileConfig["profile"] | "passthrough";
  intensity: ResolvedVisualProfileConfig["intensity"] | "none";
  entertainmentPalette: ResolvedVisualProfileConfig["entertainmentPalette"];
  appliedEffects: string[];
  skippedEffects: string[];
  fallbackDisclosures: string[];
  motionSummary: {
    mode: AnimeMotionConfig["mode"];
    twosClipCount: number;
    smoothClipCount: number;
    lipSyncProtectedCount: number;
  };
}

export interface RenderRamMonitorSummary {
  sampleCount: number;
  minFreeMemBytes: number;
  peakUsedMemBytes: number;
  warningCount: number;
  criticalCount: number;
  criticalPressureObserved: boolean;
  warnings: string[];
}

export interface AssemblyPerformanceMetrics {
  renderDurationMs: number;
  secondsPerVideoMinute: number;
  outputSizeBytes: number;
  inputTotalBytes: number;
  ramMonitor?: RenderRamMonitorSummary;
}

export type FfmpegEncodingProfileTier =
  | "standard_720p"
  | "longform_720p"
  | "standard_1080p"
  | "longform_1080p"
  | "ultra_longform_1080p";

export interface FfmpegEncodingProfile {
  tier: FfmpegEncodingProfileTier;
  crf: string;
  maxBitrate: string;
  bufSize: string;
  maxVideoBitrateKbps: number;
  audioBitrateKbps: number;
  estimatedMaxOutputBytes: number;
}

export interface WorkerResourcePreflightResult {
  ok: boolean;
  isLongForm1080p: boolean;
  freeMemBytes: number;
  totalMemBytes: number;
  freeDiskBytes: number | null;
  thresholds: {
    minFreeRamBytes: number;
    warnFreeRamBytes: number;
    minFreeDiskBytes: number;
    warnFreeDiskBytes: number;
  };
  warnings: string[];
  blockers: string[];
}

export interface AssemblyDurationValidationReport {
  requestedDurationSeconds: number;
  plannedDurationSeconds: number;
  actualDurationSeconds: number;
  deltaSeconds: number;
  withinOneSecond: boolean;
  expectedClipCount: number;
  assembledClipCount: number;
  requestedVideoCount: number;
  actualFinalVideoCount: 1;
  passed: boolean;
  issues: string[];
}

export interface AssemblyRequest {
  workDir: string;
  outputPath: string;
  clips: AssemblyClipInputFile[];
  /** Authoritative requested duration target for end-to-end validation (seconds). */
  requestedTargetDurationSeconds?: number;
  /** Expected total clips in this run so incomplete clip sets NEVER pass as completed! */
  expectedClipCount?: number;
  /** Expected final video count (default 1 — clips assemble into ONE final video). */
  requestedVideoCount?: number;
  audioTracks?: AssemblyAudioInputFile[];
  /** Explicit opt-in required to burn `.ass` subtitles (STRICTLY `false` by default). */
  includeSubtitles?: boolean;
  subtitleLocalPath?: string | null;
  nativeResolution: "768P" | "2K";
  exportResolution: TargetExportResolution;
  aspectRatio: ProductionAspectRatio;
  framingMode?: "pad" | "crop_fill";
  fps: number;
  targetLufs: number;
  clipCrossfadeSeconds: number;
  includeNativeClipAudio?: boolean;
  nativeAudioVolume?: number;
  hasNativeClipAudio?: boolean;
  fontFile?: string | null;
  /** Optional category-aware visual compositing profile (Profile A Informational / Profile B Entertainment). */
  visualProfile?: ResolvedVisualProfileConfig | null;
  /** Optional Anime Motion Engine configuration (Smooth 24 FPS default, optional 12-in-24). */
  motionConfig?: Partial<AnimeMotionConfig> | null;
  /** Optional pre-computed per-clip motion plan overrides. */
  clipMotionPlans?: ClipMotionPlanItem[];
  /** Optional audio pipeline mode for honest quality-gate lip-sync disclosure. */
  audioMode?: ProductionAudioMode;
  /** AI Director intentional dramatic pause windows that MUST NEVER be trimmed as dead air. */
  intentionalPauseWindows?: IntentionalPauseWindow[];
  /** Safely trims non-intentional technical trailing silence at video end (default true). */
  trimTechnicalTrailingSilence?: boolean;
  /**
   * When true, disposable source clips inside `workDir` that are replaced by
   * intermediate pre-passes (`clip-silent-padded-*`, `clip-twos-*`) are unlinked
   * immediately to keep peak temporary disk usage under `MAX_WORKER_TEMP_DIR_BYTES`.
   * Default `false` so direct caller-owned clip fixtures are never mutated.
   */
  cleanupReplacedSourceClips?: boolean;
  /**
   * When true, skips buffering the entire output MP4 into Node.js V8 memory
   * (`outputBytes` returns an empty `Uint8Array(0)` while `fileSizeBytes`,
   * `sha256Checksum`, and `outputPath` remain exact via streaming SHA-256).
   */
  omitOutputBytesInMemory?: boolean;
  branding: VideoBrandingSpec;
  onProgress?: (percent: number, stageLabel: string) => Promise<void> | void;
}

export interface AssemblyResult {
  engine: "local_ffmpeg" | "mock_fixture";
  realFfmpegExecuted: boolean;
  outputPath: string;
  outputBytes: Uint8Array;
  /** False when large output stayed on disk (streaming mode) instead of buffering in RAM. */
  outputBufferedInMemory?: boolean;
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
  encodingProfile?: FfmpegEncodingProfile;
  compositingReport?: AssemblyCompositingReport;
  outputVerification?: AssembledOutputVerification;
  durationValidation?: AssemblyDurationValidationReport;
  trailingSilenceTrimmedSeconds?: number;
  qualityGate?: MeasurableVideoQualityGateReport;
  performanceMetrics?: AssemblyPerformanceMetrics;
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
      cameraDirection?: string;
      promptVisual?: string;
      shotType?: string;
      hasSpokenDialogue?: boolean;
      dialogueWordCount?: number;
    }>;
    audioPaths?: AssemblyAudioPathPayload[];
    /** Explicit owner opt-in required to burn subtitles (strictly `false` by default). */
    includeSubtitles?: boolean;
    subtitleBucket?: ProductionStorageBucket | null;
    subtitlePath?: string | null;
    exportResolution: TargetExportResolution;
    nativeResolution: "768P" | "2K";
    aspectRatio: ProductionAspectRatio;
    framingMode?: "pad" | "crop_fill";
    fps: number;
    targetLufs?: number;
    clipCrossfadeSeconds?: number;
    includeNativeClipAudio?: boolean;
    nativeAudioVolume?: number;
    visualProfile?: ResolvedVisualProfileConfig | null;
    motionConfig?: Partial<AnimeMotionConfig> | null;
    audioMode?: ProductionAudioMode;
    intentionalPauseWindows?: IntentionalPauseWindow[];
    trimTechnicalTrailingSilence?: boolean;
    branding?: Partial<VideoBrandingSpec>;
    /** End-to-end duration & output-count contract carried inside existing JSONB payload. */
    requestedTargetDurationSeconds?: number;
    expectedClipCount?: number;
    requestedVideoCount?: number;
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
      durationValidation?: AssemblyDurationValidationReport;
      trailingSilenceTrimmedSeconds?: number;
      qualityGate?: MeasurableVideoQualityGateReport;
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
