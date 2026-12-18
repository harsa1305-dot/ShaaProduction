import { z } from "zod";
import type { SocialMediaMetadataPackage } from "@/lib/brain/social-metadata-generator";
import type {
  InformationalContentSelection,
  InformationalPresentationStyle,
  InformationalResearchRecord,
  ProductionWorkflowMode,
  ShortFormTargetPlatform,
} from "@/lib/creative/types";
import type { MascotSlug } from "@/lib/mascots/official-mascots";
import type { AnimeMotionMode } from "./anime-motion";
import type { ResolvedVisualProfileConfig } from "./visual-profiles";
import type {
  KiosApiIdTtsModelId,
  TargetExportResolution,
  VideoConversionMethod,
  VideoConversionType,
  VideoGenerationResolution,
} from "@/lib/providers/cost-calculator";
import {
  isPaidVideoGenerationEnabled,
  PAID_VIDEO_GENERATION_ENABLED,
  type VideoProviderId,
} from "@/lib/video/types";
import type { ConfiguredVideoProviderOption } from "@/lib/video/manual-selection";
import type {
  ConfiguredVoiceProviderOption,
  VoiceProviderId,
} from "@/lib/voice/manual-selection";
import type { MascotBilingualAuditionStatus } from "@/lib/voice/expressive-cues";
import {
  isPaidVoiceGenerationEnabled,
  PAID_VOICE_GENERATION_ENABLED,
  type VoicePresetConflictItem,
} from "@/lib/voice/presets";
import type { VoiceIdentityVersionHistoryItem } from "@/lib/voice/voice-service";

export {
  isPaidVideoGenerationEnabled,
  isPaidVoiceGenerationEnabled,
  PAID_VIDEO_GENERATION_ENABLED,
  PAID_VOICE_GENERATION_ENABLED,
};

/** Dual-provider compatible clip duration range (KiosAPI.com 4..15s, Kiosapi.id 4..12s). */
export const PHASE4_MIN_CLIP_SECONDS = 4 as const;
export const PHASE4_MAX_CLIP_SECONDS = 12 as const;
export const PHASE4_DEFAULT_FPS = 24 as const;
export const PHASE4_DEFAULT_AUDIO_LUFS = -14 as const;

export type ProductionJobState =
  | "queued"
  | "processing"
  | "retrying"
  | "completed"
  | "failed"
  | "needs_reconciliation";

export type ProductionRunStage =
  | "planning"
  | "approved"
  | "generating_clips"
  | "syncing_audio"
  | "generating_subtitles"
  | "assembling"
  | "completed"
  | "failed"
  | "needs_reconciliation";

export type ProductionAspectRatio = "16:9" | "9:16";
export type ProductionLanguage = "id" | "en";
export type ProductionAudioMode = "minimax_h3_native" | "voice_bible_tts_mix";
export type ClipContinuityMode = "reference_images" | "last_frame_i2v" | "text_only";
export type TimelineTrackKind = "video" | "voice" | "music" | "sfx" | "subtitle" | "ambient";
export type ProductionStorageBucket =
  | "clips"
  | "audio"
  | "subtitles"
  | "exports"
  | "mascots"
  | "references";

export interface DialogueCueInput {
  id: string;
  speakerSlug: string;
  speakerName: string;
  text: string;
  language: ProductionLanguage;
  startSec: number;
  endSec: number;
  emotion?: string;
  speed?: number;
  pauseBeforeMs?: number;
  pauseAfterMs?: number;
  interruptionMode?: "none" | "tight_turn" | "overlap_interrupt";
  actualAudioDurationSec?: number | null;
  takeVersion?: number;
  lipSyncStatus?: "audio_derived_ready" | "data_unavailable";
  visemeCount?: number;
  voiceProfileId?: string | null;
  providerVoiceId?: string | null;
  audioAssetId?: string | null;
  faceSafeZone?: "bottom_safe" | "lower_occupied";
}

export interface SceneStoryboardPanel {
  panelOrder: number;
  shotType: string;
  framingNotes: string;
  actionDescription: string;
  referenceStoragePath?: string | null;
}

export interface AudioDirectionSpec {
  mood: string;
  bgmCue: string;
  sfxCues: string[];
  ambientCue: string;
  targetLufs: number;
  nativeAudioEnabled: boolean;
}

export interface SubtitleDirectionSpec {
  enabled: boolean;
  language: ProductionLanguage;
  secondaryLanguage?: ProductionLanguage | null;
  position: "bottom_safe" | "top_safe";
  speakerStyled: boolean;
  notes: string;
}

export interface CreativeSceneInput {
  sceneId: string;
  sceneNumber: number;
  title: string;
  durationSeconds: number;
  promptVisual: string;
  cameraDirection: string;
  environmentLock: string;
  continuityNotes: string;
  characterSlugs: string[];
  referenceImagePaths?: string[];
  continueFromPreviousFrame?: boolean;
  storyboards?: SceneStoryboardPanel[];
  dialogueCues: DialogueCueInput[];
  audioDirection: AudioDirectionSpec;
  subtitleDirection: SubtitleDirectionSpec;
}

export interface PlannedClipSpec {
  clipOrder: number;
  sceneId: string;
  sceneNumber: number;
  sceneTitle: string;
  idempotencyKey: string;
  durationSeconds: number;
  startOffsetSeconds: number;
  endOffsetSeconds: number;
  promptVisual: string;
  cameraDirection: string;
  environmentLock: string;
  continuityMode: ClipContinuityMode;
  continuityFromClipOrder: number | null;
  characterSlugs: string[];
  referenceImagePaths: string[];
  dialogueCues: DialogueCueInput[];
  audioDirection: AudioDirectionSpec;
  subtitleDirection: SubtitleDirectionSpec;
  estimatedCostUsd: number;
  estimatedCostIdr: number;
}

/**
 * Strictly separated USD and IDR production estimates.
 * NEVER fabricates a USD<->IDR exchange rate or mixes totals.
 */
export interface DualCurrencyProductionEstimate {
  exportResolution: TargetExportResolution;
  /** Explicit AI generation resolution (`768P` | `2K`), identical to `nativeResolution`. */
  generationResolution: VideoGenerationResolution;
  nativeResolution: "768P" | "2K";
  kiosApiIdOption: "768p" | "2k";
  conversionType: VideoConversionType;
  conversionMethod: VideoConversionMethod;
  conversionLabel: string;
  isUpscaled: boolean;
  scalingMethod: "lanczos";
  resolutionDisclosure: string;
  totalDurationSeconds: number;
  clipCount: number;
  ttsModelId: KiosApiIdTtsModelId;
  totalDialogueChars: number;
  /** Subtotal in USD (Primary KiosAPI.com MiniMax-H3 + DeepSeek LLM Brain reference). */
  usd: {
    videoPrimaryUsd: number;
    videoRatePerSecUsd: number;
    voiceUsd: 0;
    processingLlmUsd: number;
    processingImageUsd: number;
    localFfmpegUsd: 0;
    subtotalUsd: number;
    currency: "USD";
  };
  /** Subtotal in IDR (Secondary Kiosapi.id MiniMax H3 fallback reference + Voice Engine TTS). */
  idr: {
    videoFallbackIdr: number;
    videoRatePerSecIdr: number;
    voiceTtsIdr: number;
    voiceRatePer1kCharsIdr: number;
    localFfmpegIdr: 0;
    /** Active IDR subtotal reflects voice TTS when Primary video is active, plus fallback video if secondary is active. */
    subtotalWhenPrimaryActiveIdr: number;
    subtotalWhenFallbackActiveIdr: number;
    currency: "IDR";
  };
  /** Always false: primary USD and fallback IDR are alternative routing scenarios, NEVER summed. */
  scenariosSummed: false;
  /** Explicit per-provider & per-operation itemized breakdown (video, voice, audio mixing, LLM, 30s teaser). */
  itemizedOperations?: {
    videoPrimary: {
      provider: "kiosapi";
      model: "MiniMax-H3";
      currency: "USD";
      estimatedCostUsd: number;
      rateNote: string;
    };
    videoFallback: {
      provider: "kiosapi_id";
      model: "minimax/h3";
      currency: "IDR";
      estimatedCostIdr: number;
      rateNote: string;
    };
    voiceTts: {
      provider: "kiosapi_id";
      model: KiosApiIdTtsModelId;
      currency: "IDR";
      estimatedCostIdr: number;
      dialogueChars: number;
      rateNote: string;
    };
    audioMixingAndSfx: {
      provider: "local_ffmpeg";
      currency: "NONE";
      estimatedCostUsd: 0;
      estimatedCostIdr: 0;
      notes: string;
    };
    llmBrain: {
      provider: "sumopod";
      model: "DeepSeek V4.1 Flash";
      currency: "USD";
      estimatedCostUsd: number;
    };
    teaser30s: {
      reuseMode: "reused_from_episode_clips";
      extraProviderCostUsd: 0;
      extraProviderCostIdr: 0;
      standalone30sReferenceUsd: number;
      standalone30sReferenceIdr: number;
      notes: string;
    };
  };
  costScenariosNote: string;
  exchangeRateNote: string;
}

export const productionApprovalGateSchema = z
  .object({
    projectId: z.string().uuid(),
    productionRunId: z.string().uuid().optional().nullable(),
    creativeApproved: z.boolean(),
    characterDesignApproved: z.boolean(),
    voiceAssignmentApproved: z.boolean(),
    productionPlanApproved: z.boolean(),
    costEstimateApproved: z.boolean(),
    estimatedCostUsd: z.number().min(0),
    estimatedCostIdr: z.number().min(0),
    /** Optional explicit currency-separated spending caps & stop conditions (Phase 6 WS 6.12). */
    maxBudgetUsd: z.number().min(0).optional(),
    maxBudgetIdr: z.number().min(0).optional(),
    maxClipAttempts: z.number().int().min(1).max(5).optional(),
    maxConsecutiveFailures: z.number().int().min(1).max(10).optional(),
    stopOnCapExceeded: z.boolean().optional(),
    stopOnReconciliation: z.boolean().optional(),
    feedbackNotes: z.string().max(1500).optional().default(""),
  })
  .strict();

export type ProductionApprovalGateInput = z.infer<typeof productionApprovalGateSchema>;

export interface ProductionApprovalRecord {
  id: string;
  userId: string;
  projectId: string;
  approvalType: "stage5_production_start";
  status: "pending" | "approved" | "revision_requested" | "rejected";
  creativeApproved: boolean;
  characterDesignApproved: boolean;
  voiceAssignmentApproved: boolean;
  productionPlanApproved: boolean;
  costEstimateApproved: boolean;
  estimatedCostUsd: number;
  estimatedCostIdr: number;
  maxBudgetUsd?: number | null;
  maxBudgetIdr?: number | null;
  maxClipAttempts?: number | null;
  maxConsecutiveFailures?: number | null;
  stopOnCapExceeded?: boolean;
  stopOnReconciliation?: boolean;
  approvedByUserId: string | null;
  feedbackNotes: string;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProductionRunRecord {
  id: string;
  userId: string;
  projectId: string;
  episodeId: string | null;
  approvalId: string | null;
  parentJobId: string | null;
  idempotencyKey: string;
  title: string;
  storySummary: string;
  status: ProductionJobState;
  stage: ProductionRunStage;
  targetDurationSeconds: number;
  plannedDurationSeconds: number;
  exportResolution: TargetExportResolution;
  nativeResolution: "768P" | "2K";
  resolutionDisclosure: string;
  aspectRatio: ProductionAspectRatio;
  fps: number;
  dialogueLanguage: ProductionLanguage;
  audioMode: ProductionAudioMode;
  estimatedCostUsd: number;
  estimatedCostIdr: number;
  actualCostUsd: number;
  actualCostIdr: number;
  totalClips: number;
  completedClips: number;
  failedClips: number;
  reconcilingClips: number;
  progress: number;
  finalVideoAssetId: string | null;
  teaserVideoAssetId: string | null;
  subtitleId: string | null;
  isMockRun: boolean;
  diagnostics: Record<string, unknown>;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProductionClipRecord {
  id: string;
  userId: string;
  productionRunId: string;
  projectId: string;
  sceneId: string | null;
  clipOrder: number;
  idempotencyKey: string;
  sceneTitle: string;
  promptVisual: string;
  cameraDirection: string;
  environmentLock: string;
  durationSeconds: number;
  continuityMode: ClipContinuityMode;
  continuityFromClipId: string | null;
  lastFrameStoragePath: string | null;
  characterSlugs: string[];
  referenceImagePaths: string[];
  dialogueCues: DialogueCueInput[];
  audioDirection: AudioDirectionSpec;
  subtitleDirection: SubtitleDirectionSpec;
  status: ProductionJobState;
  boundProvider: VideoProviderId | null;
  videoProviderJobId: string | null;
  childJobId: string | null;
  videoAssetId: string | null;
  storageBucket: "clips";
  storagePath: string | null;
  archivedFromSecondary: boolean;
  estimatedCostUsd: number;
  estimatedCostIdr: number;
  actualCostUsd: number | null;
  actualCostIdr: number | null;
  attemptCount: number;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface VideoAssetRecord {
  id: string;
  userId: string;
  projectId: string;
  episodeId: string | null;
  sceneId: string | null;
  productionJobId: string | null;
  videoProviderJobId: string | null;
  assetType:
    | "raw_clip"
    | "continuity_frame"
    | "assembled_episode"
    | "teaser_clip"
    | "short_export";
  sourceProvider: VideoProviderId | "local_ffmpeg" | "cloud_ffmpeg" | null;
  storageBucket: ProductionStorageBucket;
  storagePath: string;
  nativeResolution: string;
  exportResolution: string;
  resolutionDisclosure: string;
  aspectRatio: ProductionAspectRatio;
  fps: number;
  durationSeconds: number;
  fileSizeBytes: number;
  hasNativeAudio: boolean;
  brandingApplied: boolean;
  sourceExpiresAt: string | null;
  archivedAt: string | null;
  sha256Checksum: string | null;
  createdAt: string;
}

export interface TimelineItem {
  id: string;
  label: string;
  startMs: number;
  durationMs: number;
  offsetMs: number;
  volume: number;
  muted: boolean;
  sourceRefId?: string | null;
  speakerSlug?: string | null;
  storageBucket?: ProductionStorageBucket | null;
  storagePath?: string | null;
  notes?: string;
  /** Optional Phase 5 expressive & measured-audio metadata (stored inside tracks_json JSONB). */
  emotion?: string;
  speed?: number;
  pauseBeforeMs?: number;
  pauseAfterMs?: number;
  interruptionMode?: "none" | "tight_turn" | "overlap_interrupt";
  actualAudioDurationMs?: number | null;
  takeVersion?: number;
  lipSyncStatus?: "audio_derived_ready" | "data_unavailable";
  visemeCount?: number;
}

export interface TimelineTrack {
  id: string;
  kind: TimelineTrackKind;
  name: string;
  order: number;
  volume: number;
  muted: boolean;
  locked: boolean;
  items: TimelineItem[];
}

export interface ProductionTimelineRecord {
  id: string;
  userId: string;
  productionRunId: string;
  projectId: string;
  version: number;
  fps: number;
  totalDurationMs: number;
  tracks: TimelineTrack[];
  inspectorNotes: string;
  updatedAt: string;
}

export interface PublishingPackageRecord {
  id?: string;
  productionRunId: string;
  projectId: string;
  language: ProductionLanguage;
  videoTitle: string;
  description: string;
  caption: string;
  hashtags: string[];
  chapters: Array<{ timestamp: string; startSeconds: number; label: string }>;
  thumbnail: {
    sourceMode: "video_frame_with_typography";
    frameBucket: "clips" | "exports" | "references" | null;
    frameStoragePath: string | null;
    frameTimestampSeconds: number;
    headlineText: string;
    subtitleBadge: string;
    accentHex: string;
    paidImageGenerationUsed: false;
  };
  tiktokTeaser30s: {
    targetSeconds: 30;
    selectedSeconds: number;
    aspectRatio: "9:16";
    clipOrders: number[];
    hookTitle: string;
    hookLine?: string;
    selectedMomentSummary?: string;
    pacingNote?: string;
    callToAction?: string;
    separateOutputNotice?: string;
    caption: string;
    hashtags: string[];
  };
  shortFormBundle: {
    youtubeShortsTitle: string;
    youtubeShortsCaption: string;
    tiktokTitle: string;
    tiktokCaption: string;
    hashtags: string[];
  };
  generatedFromCreativeFlowOnly: true;
  /** Optional Informational category & presentation style metadata grounded to project selection. */
  informationalContext?: {
    selectionMode: "auto" | "manual";
    primaryCategory: string;
    supportingCategories: string[];
    primaryPresentationStyle: InformationalPresentationStyle;
    supportingPresentationStyle: InformationalPresentationStyle | null;
    ownerOverridden: boolean;
  } | null;
  /** Distinguishes draft metadata derived from clip plans vs metadata grounded to an assembled final MP4. */
  groundingStatus?: "draft_from_plan" | "grounded_to_final_video";
  finalVideoStoragePath?: string | null;
  teaserVideoStoragePath?: string | null;
  /** Strictly false: owner downloads and publishes manually (zero automated social posting). */
  autoPublishEnabled?: false;
  /** Rich AI Brain v2 / owner-edited social media metadata package persisted in short_form_bundle. */
  socialMetadata?: SocialMediaMetadataPackage | null;
}

export interface CharacterReferenceSummary {
  slug: string;
  name: string;
  isOfficialMascot: boolean;
  officialMascotSlug?: MascotSlug;
  identityLocked: boolean;
  visualSummary: string;
  accentHex: string;
  referenceStoragePath: string | null;
  referenceSignedUrl: string | null;
  voiceApproved: boolean;
  voiceProfileId: string | null;
  voiceVersion?: number | null;
  npcAssignmentId?: string | null;
  providerVoiceId: string | null;
  voiceModelId: string | null;
  approvedSpeed?: number | null;
  baselineSpeed?: number;
  voiceVersionHistory?: VoiceIdentityVersionHistoryItem[];
  bilingualStatus?: MascotBilingualAuditionStatus;
}

export interface ProductionAudioAssetTakeSummary {
  id: string;
  sceneId: string | null;
  dialogueLineId: string;
  speakerSlug: string;
  storageBucket: "audio";
  storagePath: string;
  voiceProfileId: string | null;
  voiceProfileVersion: number | null;
  voiceId: string | null;
  modelId: KiosApiIdTtsModelId;
  language: ProductionLanguage;
  takeVersion: number;
  totalTakeVersions: number;
  isActiveTake: boolean;
  idempotencyHash: string | null;
  durationSeconds: number;
  startOffsetSeconds: number;
  offsetMs: number;
  volumeGain: number;
  estimatedCostIdr: number;
  billedCostIdr: number;
  createdAt: string | null;
}

export interface ProductionVoiceBudgetControlSummary {
  perJobCapIdr: number | null;
  monthlyCapIdr: number | null;
  hardStopEnabled: boolean;
  capsEnforced?: boolean;
  source: "unlimited_owner" | "default" | "owner_override";
}

export interface ProductionRoomSnapshot {
  paidVideoGenerationEnabled: boolean;
  paidVoiceGenerationEnabled: boolean;
  phase4TablesReady: boolean;
  activeVideoProvider: VideoProviderId;
  activeVideoProviderStatus: "primary_active" | "fallback_active" | "degraded";
  /** Locked video provider & model on the active production run (if any). */
  activeRunVideoProvider?: VideoProviderId | null;
  activeRunVideoModel?: string | null;
  /** Configured server-side AI video providers & verified models (zero secrets). */
  configuredVideoProviders?: ConfiguredVideoProviderOption[];
  /** Independent server-side AI voice provider & model state (zero secrets). */
  activeVoiceProvider?: VoiceProviderId;
  activeRunVoiceProvider?: VoiceProviderId | null;
  activeRunVoiceModel?: string | null;
  configuredVoiceProviders?: ConfiguredVoiceProviderOption[];
  ffmpegAvailable: boolean;
  ffmpegVersion: string | null;
  ffmpegInstallHint: string;
  availableProjects: Array<{
    id: string;
    title: string;
    stage: string;
    episodeNumber: number | null;
    generationResolution: VideoGenerationResolution;
    targetResolution: TargetExportResolution;
    targetDurationSeconds: number;
  }>;
  stage3CreativeApprovalStatus: "pending" | "approved" | "revision_requested" | "rejected";
  stage4CharactersApproved: boolean;
  project: {
    id: string;
    episodeId?: string | null;
    title: string;
    episodeTitle: string | null;
    episodeNumber: number | null;
    storySummary: string;
    contentType?: "entertainment" | "informational";
    genres: string[];
    platform: string;
    workflowMode?: ProductionWorkflowMode;
    shortFormPlatforms?: ShortFormTargetPlatform[];
    informationalCategory?: string | null;
    presentationStyle?: InformationalPresentationStyle | null;
    informationalSelection?: InformationalContentSelection | null;
    /** Optional primary visual presenter mascot slug (`null` = tanpa presenter / ensemble cast). */
    presenterSlug: MascotSlug | null;
    /** Multi-presenter list (0..3 unique official mascots). */
    presenterSlugs?: MascotSlug[];
    /** Separate owner-controlled Narrator Voice mascot slug. */
    narratorSlug?: MascotSlug | null;
    /** Selected main cast slugs for this project (multi-character support). */
    mainCastSlugs?: string[];
    dialogueLanguage: ProductionLanguage;
    aspectRatio: ProductionAspectRatio;
    generationResolution?: VideoGenerationResolution;
    targetResolution: TargetExportResolution;
    targetDurationSeconds: number;
    visualProfileConfig?: ResolvedVisualProfileConfig;
    motionMode?: AnimeMotionMode;
    videoProvider?: VideoProviderId | null;
    videoModel?: string | null;
    voiceProvider?: VoiceProviderId | null;
    voiceModel?: string | null;
    researchRecord?: InformationalResearchRecord | null;
  } | null;
  scenes: CreativeSceneInput[];
  characters: CharacterReferenceSummary[];
  approval: ProductionApprovalRecord | null;
  estimate: DualCurrencyProductionEstimate | null;
  activeRun: ProductionRunRecord | null;
  clips: ProductionClipRecord[];
  timeline: ProductionTimelineRecord | null;
  finalVideoAsset: VideoAssetRecord | null;
  teaserVideoAsset: VideoAssetRecord | null;
  subtitleStoragePath: string | null;
  publishingPackage: PublishingPackageRecord | null;
  /** Active non-mock voice takes persisted in `public.audio_assets` (private bucket `audio`, FFmpeg-compatible). */
  voiceAudioTakes?: ProductionAudioAssetTakeSummary[];
  /** Owner-configured IDR spending guardrail for KiosAPI.id TTS synthesis. */
  voiceBudgetControl?: ProductionVoiceBudgetControlSummary;
  /** Detected mascot↔mascot or mascot↔NPC voice preset conflicts (empty = clean). */
  voicePresetConflicts?: VoicePresetConflictItem[];
  voiceReadiness: {
    ready: boolean;
    status: "ready" | "voice_approval_required";
    missingSpeakers: string[];
  };
  audioSyncDiagnostics: {
    targetLufs: number;
    warnings: string[];
    errors: string[];
    lipSyncStatus: "data_unavailable" | "timing_aligned";
  };
}
