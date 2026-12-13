import { z } from "zod";
import { checkDistinctMascotVoiceIds } from "@/lib/mascots/character-identity-bible";
import { OFFICIAL_MASCOTS, type MascotSlug } from "@/lib/mascots/official-mascots";
import {
  calculateKiosApiIdTtsCostIdr,
  PRIMARY_TTS_MODEL_ID,
  type KiosApiIdTtsModelId,
} from "@/lib/providers/cost-calculator";
import { ProviderError } from "@/lib/providers/errors";
import type { KiosApiIdAdapter } from "@/lib/providers/kiosapi-id";
import {
  isVoiceIdCompatibleWithModel,
  type KiosApiIdIndonesianVoiceId,
} from "@/lib/providers/voice-presets";
import { probeAudioDurationFromBytes } from "./audio-analysis";
import {
  assertVoiceBudgetCap,
  clampExpressiveSpeed,
  computeMascotBilingualAuditionStatus,
  estimateVoiceBatchWithCapIdr,
  EXPRESSIVE_SPEED_MAX,
  EXPRESSIVE_SPEED_MIN,
  getCharacterBaselineSpeed,
  type MascotBilingualAuditionStatus,
} from "./expressive-cues";
import { generateMockPreviewAudioWav } from "./mock-audio";
import {
  AUDITION_EVALUATION_CRITERIA,
  computeAuditionOverallScore,
  getAuditionScriptForCharacter,
  getAvailableNpcVoicePresets,
  isVerifiedIndonesianVoiceId,
  PAID_VOICE_GENERATION_ENABLED,
  resolveVoiceForEpisode,
  type AuditionEvaluationScores,
} from "./presets";

export {
  getAuditionScriptForCharacter,
  getAvailableNpcVoicePresets,
  resolveVoiceForEpisode,
};

export const VOICE_AUDIO_STORAGE_BUCKET = "audio" as const;

export const runAuditionSchema = z.object({
  characterSlug: z.string().trim().min(1).max(60),
  characterName: z.string().trim().min(1).max(80),
  voiceId: z.string().trim().min(1),
  modelId: z
    .enum(["xai/grok-tts", "minimax/speech-2.8-turbo", "minimax/speech-2.8-hd"])
    .default(PRIMARY_TTS_MODEL_ID),
  sampleType: z
    .enum(["shared_script", "character_script", "custom"])
    .default("shared_script"),
  scriptText: z.string().trim().min(5).max(8000),
  language: z.enum(["id", "en"]).default("id"),
  speed: z.number().min(0.25).max(4.0).default(1.0),
  /** Optional hard IDR budget cap enforced before any paid audition synthesis. */
  maxCapIdr: z.number().nonnegative().optional(),
  /**
   * 'mock_preview' is safe ($0 / Rp 0).
   * 'live_paid' is hard-blocked while PAID_VOICE_GENERATION_ENABLED === false.
   */
  executionMode: z.enum(["mock_preview", "live_paid"]).default("mock_preview"),
});

export type RunAuditionInput = z.input<typeof runAuditionSchema>;

export interface AuditionSampleRecord {
  id: string;
  characterSlug: string;
  characterName: string;
  provider: "kiosapi_id" | "mock_preview";
  modelId: KiosApiIdTtsModelId;
  voiceId: KiosApiIdIndonesianVoiceId;
  language: "id" | "en";
  sampleType: "shared_script" | "character_script" | "custom";
  scriptText: string;
  inputChars: number;
  speed: number;
  storageBucket: typeof VOICE_AUDIO_STORAGE_BUCKET;
  storagePath: string;
  contentType: string;
  durationSeconds: number;
  estimatedCostIdr: number;
  actualCostIdr: number;
  isMockPreview: boolean;
  evaluationScores: AuditionEvaluationScores;
  overallScore: number | null;
  evaluationNotes: string;
  /** Server timestamp when private Storage audio bytes were streamed via a valid playback session. */
  audioAccessedAt: string | null;
  /** Server timestamp when a valid playback session passed completion validation (after `ended` + min duration). */
  playbackCompletedAt: string | null;
  /** Mirror of `playbackCompletedAt` kept for compatibility; NEVER stamped on audio access alone. */
  listenedAt: string | null;
  ownerDecision: "pending" | "shortlisted" | "approved" | "rejected";
  createdAt: string;
}

/**
 * Exhaustive list of all 27 non-`updated_at` columns on `public.voice_profiles`
 * (21 from Phase 1 + 6 from Phase 2). When `is_locked = true` or `approved_status = 'approved'`,
 * NONE of these columns may be altered in-place; only technical `updated_at` may change.
 */
export const VOICE_PROFILE_IMMUTABLE_COLUMNS = [
  "id",
  "user_id",
  "character_id",
  "version",
  "is_locked",
  "provider",
  "provider_voice_id",
  "language",
  "pitch",
  "timbre",
  "resonance",
  "articulation",
  "tempo",
  "intonation",
  "characteristics",
  "laugh_style",
  "cry_style",
  "shout_style",
  "whisper_style",
  "approved_at",
  "created_at",
  "character_name",
  "model_id",
  "approved_status",
  "personality_profile",
  "is_recurring_npc",
  "series_id",
] as const;

/**
 * Mirrors PostgreSQL `protect_locked_voice_profiles()` full-row immutability semantics:
 * rejects modifying ANY column other than technical `updated_at` on a locked/approved row,
 * and rejects changing `user_id` on any row.
 */
export function assertLockedVoiceProfileRowUpdateAllowed(
  oldRow: Record<string, unknown>,
  newRow: Record<string, unknown>
): void {
  if (JSON.stringify(newRow.user_id ?? null) !== JSON.stringify(oldRow.user_id ?? null)) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Ownership Protection: user_id on voice_profiles cannot be changed.",
    });
  }

  const isImmutable =
    oldRow.is_locked === true || oldRow.approved_status === "approved";
  if (!isImmutable) return;

  const allKeys = new Set([...Object.keys(oldRow), ...Object.keys(newRow)]);
  for (const key of allKeys) {
    if (key === "updated_at") continue;
    const oldVal = JSON.stringify(oldRow[key] ?? null);
    const newVal = JSON.stringify(newRow[key] ?? null);
    if (oldVal !== newVal) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Voice Version Protection: locked/approved voice_profiles column '${key}' is immutable. Create a new version instead.`,
      });
    }
  }
}

export function assertLockedVoiceProfileDeleteAllowed(
  oldRow: Record<string, unknown>
): void {
  if (oldRow.is_locked === true || oldRow.approved_status === "approved") {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Voice Version Protection: locked or approved voice_profiles rows cannot be deleted.",
    });
  }
}

/**
 * Computes minimum elapsed wall-clock milliseconds required between server-verified
 * `audio_accessed_at` and server-verified `playback_completed_at` (~70% of clip duration,
 * clamped between 500ms and 30,000ms) so instant completion spoofing after fetch is blocked.
 */
export function computeMinimumPlaybackMs(
  durationSeconds: number | null | undefined
): number {
  const safeDuration =
    typeof durationSeconds === "number" && Number.isFinite(durationSeconds) && durationSeconds > 0
      ? durationSeconds
      : 1.2;
  return Math.max(500, Math.min(Math.round(safeDuration * 700), 30_000));
}

export const playbackCompletionSchema = z
  .object({
    playbackSessionId: z.string().uuid(),
    playbackToken: z.string().trim().min(32).max(128),
  })
  .strict();

export interface VoiceIdentityVersionHistoryItem {
  version: number;
  voiceId: KiosApiIdIndonesianVoiceId | null;
  modelId: KiosApiIdTtsModelId;
  language: "id" | "en";
  approvedSpeed: number | null;
  approvedStatus: "draft" | "auditioning" | "approved" | "rejected";
  isLocked: boolean;
  approvedAt: string | null;
}

export interface VoiceIdentityBibleEntry {
  characterSlug: MascotSlug;
  characterName: string;
  /** Primary key of the active `public.voice_profiles` row in Supabase (null before first DB row). */
  voiceProfileId?: string | null;
  provider: "kiosapi_id";
  modelId: KiosApiIdTtsModelId;
  approvedVoiceId: KiosApiIdIndonesianVoiceId | null;
  voiceVersion: number;
  approvedStatus: "draft" | "auditioning" | "approved" | "rejected";
  isLocked: boolean;
  approvedAt: string | null;
  /** Authenticated owner UUID who approved and locked this Voice ID. */
  approvedBy?: string | null;
  /** Optional project UUID bound to the explicit approval action. */
  approvedProjectId?: string | null;
  /** True when owner explicitly unlocked a previously locked mascot to assign a new version. */
  unlockedForChange?: boolean;
  /** Previously locked Voice ID kept for transparency while an explicit change unlock is active. */
  previousApprovedVoiceId?: KiosApiIdIndonesianVoiceId | null;
  /** Owner-approved speaking speed stored in `voice_profiles.personality_profile.approvedSpeed`. */
  approvedSpeed?: number | null;
  /** Effective baseline speed (`approvedSpeed` when set, otherwise canonical mascot baseline). */
  baselineSpeed?: number;
  /** Immutable version history from `voice_profiles` (newest version first). */
  versionHistory?: VoiceIdentityVersionHistoryItem[];
  /** Per-language (`id-ID` / `en-US`) audition readiness computed strictly from real non-mock auditions. */
  bilingualStatus?: MascotBilingualAuditionStatus;
  personalityProfile: {
    traitsId: string[];
    traitsEn: string[];
    desiredVoice: string;
    avoid: string;
    approvedSpeed?: number | null;
    approvedBy?: string | null;
    approvedProjectId?: string | null;
    approvedAuditionId?: string | null;
    unlockedBy?: string | null;
    unlockedAt?: string | null;
    unlockReason?: string | null;
    previousLockedVersion?: number | null;
    previousLockedVoiceId?: string | null;
  };
}

export interface NpcVoiceAssignmentRecord {
  id: string;
  seriesId: string | null;
  npcName: string;
  npcRole: string;
  isRecurring: boolean;
  provider: "kiosapi_id";
  modelId: KiosApiIdTtsModelId;
  voiceId: KiosApiIdIndonesianVoiceId;
  language: "id" | "en";
  emotionNotes: string;
  firstEpisodeNumber: number;
  lastEpisodeNumber: number | null;
  isActive: boolean;
}

export interface ExecuteAuditionDependencies {
  /** Explicit flag override ONLY for unit tests mocking live synthesis; defaults to PAID_VOICE_GENERATION_ENABLED (false). */
  allowPaidLiveGeneration?: boolean;
  /** Injected Kiosapi.id adapter (mocked in tests, real only after explicit owner approval). */
  kiosApiIdAdapter?: Pick<KiosApiIdAdapter, "synthesizeSpeech">;
  /** Optional storage uploader into private Supabase Storage bucket `audio`. */
  uploadToPrivateAudioStorage?: (params: {
    bucket: typeof VOICE_AUDIO_STORAGE_BUCKET;
    path: string;
    bytes: Uint8Array;
    contentType: string;
  }) => Promise<void>;
}

/**
 * Builds deterministic private storage path inside the existing `audio` bucket:
 * `{ownerId}/auditions/{characterSlug}/{modelSlug}-{voiceId}-{timestamp}.{ext}`
 */
export function buildAuditionStoragePath(params: {
  ownerId: string;
  characterSlug: string;
  modelId: KiosApiIdTtsModelId;
  voiceId: string;
  ext: "mp3" | "wav";
  timestampMs?: number;
}): string {
  const safeSlug = params.characterSlug.toLowerCase().replace(/[^a-z0-9_-]/g, "");
  const modelSlug =
    params.modelId === "xai/grok-tts"
      ? "grok-tts"
      : params.modelId.includes("hd")
        ? "speech-2.8-hd"
        : "speech-2.8-turbo";
  const ts = params.timestampMs ?? Date.now();
  return `${params.ownerId}/auditions/${safeSlug}/${modelSlug}-${params.voiceId}-${ts}.${params.ext}`;
}

/**
 * Core Voice Audition runner.
 * Enforces:
 * 1. Verified Indonesian preset IDs ONLY (never allows invented Voice IDs).
 * 2. Hard block on paid Kiosapi.id TTS calls unless explicitly enabled after owner authorization.
 * 3. Stores generated audio bytes into private Supabase Storage bucket `audio` (when uploader provided).
 * 4. NEVER auto-approves or auto-locks any Voice ID (`ownerDecision` always starts as `"pending"`).
 */
export async function executeVoiceAudition(
  ownerId: string,
  input: RunAuditionInput,
  deps: ExecuteAuditionDependencies = {}
): Promise<{
  record: AuditionSampleRecord;
  audioBytes: Uint8Array;
  diagnostics?: {
    durationMs: number;
    requestId: string | null;
    cfRay?: string | null;
    costHeaderVerified: boolean;
    remainingBalanceIdr: number | null;
    byteLength: number;
    mp3Probed: boolean;
  };
}> {
  const parsed = runAuditionSchema.safeParse(input);
  if (!parsed.success) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: parsed.error.issues
        .map((i) => `${i.path.join(".") || "audition"}: ${i.message}`)
        .join("; "),
    });
  }

  const v = parsed.data;

  if (!isVerifiedIndonesianVoiceId(v.voiceId) || !isVoiceIdCompatibleWithModel(v.voiceId, v.modelId)) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "INVALID_VOICE_ID",
      upstreamCode: "invalid_voice_id",
      retryable: false,
      endpoint: "https://api.kiosapi.id/v1/audio/speech",
      modelId: v.modelId,
      message:
        v.modelId === "xai/grok-tts"
          ? `Incompatible or unverified voice_id '${v.voiceId}' for model 'xai/grok-tts'. Only verified Grok TTS voices (leo, ara, rex, eve, sal) are permitted.`
          : `Unverified or incompatible voice_id '${v.voiceId}' for legacy model '${v.modelId}'. Only the 9 verified MiniMax Indonesian presets are permitted for MiniMax Speech 2.8.`,
    });
  }

  const costEstimate = calculateKiosApiIdTtsCostIdr({
    inputChars: v.scriptText.length,
    modelId: v.modelId,
  });

  const paidEnabled = deps.allowPaidLiveGeneration ?? PAID_VOICE_GENERATION_ENABLED;

  if (v.executionMode === "live_paid") {
    if (!paidEnabled) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "UNSUPPORTED_CAPABILITY",
        retryable: false,
        message:
          "Live paid voice generation is currently disabled in Phase 2 pending explicit studio owner approval. Use mock_preview mode for safe zero-cost audition testing.",
      });
    }

    if (!deps.kiosApiIdAdapter) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "CONFIG_ERROR",
        retryable: false,
        message: "Kiosapi.id adapter instance is required for live audition synthesis.",
      });
    }

    if (v.maxCapIdr !== undefined) {
      const capCheck = estimateVoiceBatchWithCapIdr({
        items: [
          {
            itemId: "single_audition",
            characterSlug: v.characterSlug,
            voiceId: v.voiceId,
            modelId: v.modelId,
            language: v.language,
            text: v.scriptText,
          },
        ],
        maxCapIdr: v.maxCapIdr,
      });
      assertVoiceBudgetCap(capCheck);
    }

    const synthesized = await deps.kiosApiIdAdapter.synthesizeSpeech({
      input: v.scriptText,
      voice: v.voiceId,
      model: v.modelId,
      language: v.language,
      responseFormat: "mp3",
      speed: v.speed,
    });

    const storagePath = buildAuditionStoragePath({
      ownerId,
      characterSlug: v.characterSlug,
      modelId: v.modelId,
      voiceId: v.voiceId,
      ext: "mp3",
    });

    if (deps.uploadToPrivateAudioStorage) {
      await deps.uploadToPrivateAudioStorage({
        bucket: VOICE_AUDIO_STORAGE_BUCKET,
        path: storagePath,
        bytes: synthesized.bytes,
        contentType: "audio/mpeg",
      });
    }

    // Probe actual binary MP3/WAV duration; fall back to text estimate only if mock stub bytes lack headers
    const probed = probeAudioDurationFromBytes(synthesized.bytes, synthesized.contentType);
    const measuredDuration =
      probed.probed && probed.durationSeconds && probed.durationSeconds > 0
        ? probed.durationSeconds
        : Math.max(1, Math.round((v.scriptText.length / 13) * 10) / 10);

    const record: AuditionSampleRecord = {
      id: crypto.randomUUID(),
      characterSlug: v.characterSlug,
      characterName: v.characterName,
      provider: "kiosapi_id",
      modelId: v.modelId,
      voiceId: v.voiceId,
      language: v.language,
      sampleType: v.sampleType,
      scriptText: v.scriptText,
      inputChars: v.scriptText.length,
      speed: v.speed,
      storageBucket: VOICE_AUDIO_STORAGE_BUCKET,
      storagePath,
      contentType: "audio/mpeg",
      durationSeconds: measuredDuration,
      estimatedCostIdr: costEstimate.netIdr,
      actualCostIdr: synthesized.actualCostIdr ?? costEstimate.netIdr,
      isMockPreview: false,
      evaluationScores: {},
      overallScore: null,
      evaluationNotes: "",
      audioAccessedAt: null,
      playbackCompletedAt: null,
      listenedAt: null,
      ownerDecision: "pending", // NEVER auto-approved!
      createdAt: new Date().toISOString(),
    };

    return {
      record,
      audioBytes: synthesized.bytes,
      diagnostics: {
        durationMs: synthesized.durationMs,
        requestId: synthesized.requestId ?? null,
        cfRay: synthesized.cfRay ?? null,
        costHeaderVerified: synthesized.actualCostIdr !== null,
        remainingBalanceIdr: synthesized.remainingBalanceIdr,
        byteLength: synthesized.byteLength,
        mp3Probed: Boolean(probed.probed),
      },
    };
  }

  // Zero-cost mock preview mode (default during Phase 2!)
  const mockAudio = generateMockPreviewAudioWav({
    characterSlug: v.characterSlug,
    voiceId: v.voiceId,
  });

  const storagePath = buildAuditionStoragePath({
    ownerId,
    characterSlug: v.characterSlug,
    modelId: v.modelId,
    voiceId: v.voiceId,
    ext: "wav",
  });

  if (deps.uploadToPrivateAudioStorage) {
    await deps.uploadToPrivateAudioStorage({
      bucket: VOICE_AUDIO_STORAGE_BUCKET,
      path: storagePath,
      bytes: mockAudio.bytes,
      contentType: mockAudio.contentType,
    });
  }

  const record: AuditionSampleRecord = {
    id: crypto.randomUUID(),
    characterSlug: v.characterSlug,
    characterName: v.characterName,
    provider: "mock_preview",
    modelId: v.modelId,
    voiceId: v.voiceId,
    language: v.language,
    sampleType: v.sampleType,
    scriptText: v.scriptText,
    inputChars: v.scriptText.length,
    speed: v.speed,
    storageBucket: VOICE_AUDIO_STORAGE_BUCKET,
    storagePath,
    contentType: mockAudio.contentType,
    durationSeconds: mockAudio.durationSeconds,
    estimatedCostIdr: costEstimate.netIdr,
    actualCostIdr: 0,
    isMockPreview: true,
    evaluationScores: {},
    overallScore: null,
    evaluationNotes: "",
    audioAccessedAt: null,
    playbackCompletedAt: null,
    listenedAt: null,
    ownerDecision: "pending",
    createdAt: new Date().toISOString(),
  };

  return { record, audioBytes: mockAudio.bytes };
}

/**
 * Rejects any client request payload attempting to inject or override `user_id` / `userId`.
 * Ownership MUST always derive strictly from the verified server-side Supabase Auth session.
 */
export function assertNoClientUserIdOverride(rawBody: unknown): void {
  if (!rawBody || typeof rawBody !== "object") return;
  const obj = rawBody as Record<string, unknown>;
  if ("user_id" in obj || "userId" in obj) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Ownership violation: client payloads cannot specify or modify user_id. Owner identity is derived strictly from the authenticated server session.",
    });
  }
}

export const auditionEvaluationSchema = z
  .object({
    scores: z.record(z.string(), z.number().int().min(1).max(5)),
    notes: z.string().trim().max(1000).default(""),
    decision: z.enum(["pending", "shortlisted", "rejected"]).default("shortlisted"),
  })
  .strict();

/**
 * Validates 7-criteria evaluation ratings & notes.
 * SECURITY: Never accepts or trusts browser-supplied `listened` / `listened_at`,
 * `is_mock_preview`, `user_id`, or `owner_decision: "approved"`.
 * `listened_at` is recorded exclusively by the server-side private audio playback endpoint.
 */
export function validateAndComputeAuditionEvaluation(
  input: unknown
) {
  assertNoClientUserIdOverride(input);

  const parsed = auditionEvaluationSchema.safeParse(input);
  if (!parsed.success) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: parsed.error.issues.map((i) => i.message).join("; "),
    });
  }

  const cleanScores: AuditionEvaluationScores = {};
  for (const criterion of AUDITION_EVALUATION_CRITERIA) {
    const val = parsed.data.scores[criterion.key];
    if (typeof val === "number" && val >= 1 && val <= 5) {
      cleanScores[criterion.key] = val;
    }
  }

  return {
    evaluationScores: cleanScores,
    overallScore: computeAuditionOverallScore(cleanScores),
    evaluationNotes: parsed.data.notes,
    ownerDecision: parsed.data.decision,
  };
}

/**
 * Validates strict Voice Identity Bible approval rules for main mascots (Neoz, Vara, Yuji):
 * 1. Explicit owner confirmation is mandatory (NEVER auto-locked).
 * 2. Sample MUST NOT be a mock preview.
 * 3. Provider MUST be verified (`kiosapi_id`) and model MUST be verified (`minimax/speech-2.8-turbo` or `hd`).
 * 4. Voice ID MUST be one of the 9 verified Indonesian presets.
 * 5. Audio sample MUST live in private Storage bucket `audio` under `{ownerId}/...` AND exist on Storage.
 * 6. Audio MUST have been streamed via a server playback session (`audioAccessedServerVerified`) AND
 *    completed server-validated playback (`playbackCompletedServerVerified` & `completedPlaybackSessionVerified`).
 *    HONEST TECHNICAL LIMITATION: Server-verified playback confirms authenticated private audio delivery,
 *    token-bound playback session completion, and minimum elapsed duration — no web application can prove
 *    with physical certainty that a human listened attentively (e.g., muted speakers), which is why explicit
 *    owner confirmation remains mandatory.
 * 7. Neoz, Vara, and Yuji MUST each have DISTINCT approved Voice IDs.
 * 8. Voice Version Protection: preserves prior locked version by creating a new version (`v + 1`).
 */
export function validateMascotVoiceApproval(params: {
  ownerId: string;
  targetMascot: MascotSlug;
  auditionProvider: string;
  candidateVoiceId: string;
  candidateModelId: KiosApiIdTtsModelId;
  isMockSample: boolean;
  storageBucket: string;
  storagePath: string | null;
  storageFileVerified: boolean;
  audioAccessedServerVerified: boolean;
  playbackCompletedServerVerified: boolean;
  completedPlaybackSessionVerified: boolean;
  ownerExplicitlyApproved: boolean;
  existingBible: VoiceIdentityBibleEntry[];
  /** Active NPC voice assignments checked retroactively so no mascot locks a preset already used by an active NPC. */
  existingNpcAssignments?: readonly NpcVoiceAssignmentRecord[];
  /** Optional owner-approved baseline speaking speed (clamped/validated within 0.75–1.35). */
  approvedSpeed?: number | null;
}): {
  approved: true;
  nextVersion: number;
  requiresNewVersionInsert: boolean;
  voiceId: KiosApiIdIndonesianVoiceId;
  modelId: KiosApiIdTtsModelId;
  approvedSpeed: number;
} {
  if (!params.ownerExplicitlyApproved) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Main character Voice ID cannot be locked automatically. Explicit owner approval is required.",
    });
  }

  if (params.isMockSample) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Cannot lock a permanent Voice ID from a mock preview sample. Play a live Kiosapi.id MP3 audition to completion first.",
    });
  }

  if (params.auditionProvider !== "kiosapi_id") {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Unverified audition provider '${params.auditionProvider}'. Live Kiosapi.id synthesis is required for approval.`,
    });
  }

  if (
    params.candidateModelId !== "xai/grok-tts" &&
    params.candidateModelId !== "minimax/speech-2.8-turbo" &&
    params.candidateModelId !== "minimax/speech-2.8-hd"
  ) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Unverified TTS model '${params.candidateModelId}'. Only Kiosapi.id Grok TTS (xai/grok-tts) or preserved legacy MiniMax Speech 2.8 is permitted.`,
    });
  }

  if (
    !isVerifiedIndonesianVoiceId(params.candidateVoiceId) ||
    !isVoiceIdCompatibleWithModel(params.candidateVoiceId, params.candidateModelId)
  ) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Voice ID '${params.candidateVoiceId}' is not a verified preset compatible with model '${params.candidateModelId}'.`,
    });
  }

  if (
    params.storageBucket !== VOICE_AUDIO_STORAGE_BUCKET ||
    !params.storagePath ||
    params.storagePath.includes("..") ||
    !params.storagePath.startsWith(`${params.ownerId}/`)
  ) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Audition sample must be stored in owner-scoped private Supabase Storage (`audio` bucket) before approval.",
    });
  }

  if (!params.storageFileVerified) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Audition audio file could not be verified in private Supabase Storage. Approval denied.",
    });
  }

  if (!params.audioAccessedServerVerified) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Audition audio has not been accessed via a verified server playback session yet.",
    });
  }

  if (
    !params.playbackCompletedServerVerified ||
    !params.completedPlaybackSessionVerified
  ) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Server-verified playback completion is required before approving and locking the Voice ID. Accessing audio alone is not sufficient; finish playback through the studio player first.",
    });
  }

  // Enforce distinct Voice IDs across Neoz, Vara, and Yuji via authoritative identity check
  const proposedAssignments: Partial<Record<MascotSlug, string | null>> = {};
  for (const entry of params.existingBible) {
    if (entry.isLocked && entry.approvedVoiceId) {
      proposedAssignments[entry.characterSlug] = entry.approvedVoiceId;
    }
  }
  proposedAssignments[params.targetMascot] = params.candidateVoiceId;

  const distinctCheck = checkDistinctMascotVoiceIds(proposedAssignments);
  if (!distinctCheck.valid || distinctCheck.conflicts.length > 0) {
    const conflictEntry = params.existingBible.find(
      (entry) =>
        entry.characterSlug !== params.targetMascot &&
        entry.isLocked &&
        entry.approvedVoiceId === params.candidateVoiceId
    );
    const conflictName =
      conflictEntry?.characterName ??
      distinctCheck.conflicts[0]?.characters.find((c) => c !== params.targetMascot) ??
      "another mascot";
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Voice ID '${params.candidateVoiceId}' is already locked to ${conflictName}. Neoz, Vara, and Yuji must each have distinct Voice IDs.`,
    });
  }

  // Retroactive NPC Conflict Protection: block locking a mascot preset already used by an active NPC
  const collidingNpc = (params.existingNpcAssignments ?? []).find(
    (npc) => npc.isActive && npc.voiceId === params.candidateVoiceId
  );
  if (collidingNpc) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Voice ID '${params.candidateVoiceId}' is already assigned to active NPC '${collidingNpc.npcName}' (${collidingNpc.npcRole}). Reassign or deactivate that NPC voice before locking it to ${params.targetMascot}.`,
    });
  }

  // Validate optional owner-approved baseline speed within bounded 0.75–1.35 expressive range
  let resolvedApprovedSpeed = getCharacterBaselineSpeed(params.targetMascot);
  if (params.approvedSpeed !== undefined && params.approvedSpeed !== null) {
    if (
      typeof params.approvedSpeed !== "number" ||
      !Number.isFinite(params.approvedSpeed) ||
      params.approvedSpeed < EXPRESSIVE_SPEED_MIN ||
      params.approvedSpeed > EXPRESSIVE_SPEED_MAX
    ) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `approvedSpeed must be between ${EXPRESSIVE_SPEED_MIN} and ${EXPRESSIVE_SPEED_MAX} (received ${String(params.approvedSpeed)}).`,
      });
    }
    resolvedApprovedSpeed = clampExpressiveSpeed(params.approvedSpeed);
  }

  const current = params.existingBible.find(
    (entry) => entry.characterSlug === params.targetMascot
  );
  const requiresNewVersionInsert = Boolean(current?.isLocked);
  const nextVersion = requiresNewVersionInsert
    ? (current?.voiceVersion ?? 1) + 1
    : current?.voiceVersion ?? 1;

  return {
    approved: true,
    nextVersion,
    requiresNewVersionInsert,
    voiceId: params.candidateVoiceId,
    modelId: params.candidateModelId,
    approvedSpeed: resolvedApprovedSpeed,
  };
}

/**
 * Returns default unlocked Voice Identity Bible baseline for Neoz, Vara, and Yuji.
 * All 3 start strictly as `approvedStatus: "draft"`, `isLocked: false`, `approvedVoiceId: null`.
 */
export function buildInitialMascotVoiceBible(): VoiceIdentityBibleEntry[] {
  const voiceGuidance: Record<MascotSlug, { desiredVoice: string; avoid: string }> = {
    neoz: {
      desiredVoice:
        "Natural male voice, medium-low/deep tone, calm, controlled, mature, mysterious, clear Indonesian pronunciation.",
      avoid: "Too cheerful, childish, overly high pitch, exaggerated expression.",
    },
    vara: {
      desiredVoice:
        "Natural feminine voice, gentle, elegant, warm, friendly, emotionally expressive, clear Indonesian pronunciation.",
      avoid: "Robotic tone, overly childish, harsh/sharp voice, monotonous intonation.",
    },
    yuji: {
      desiredVoice:
        "Youthful male voice, lively, friendly, energetic, expressive, natural Indonesian pronunciation.",
      avoid: "Overly heavy/deep voice, cold or monotonous delivery, flat emotion.",
    },
  };

  return OFFICIAL_MASCOTS.map((mascot) => {
    const baselineSpeed = getCharacterBaselineSpeed(mascot.slug);
    return {
      characterSlug: mascot.slug,
      characterName: mascot.name,
      provider: "kiosapi_id",
      modelId: PRIMARY_TTS_MODEL_ID,
      approvedVoiceId: null,
      voiceVersion: 1,
      approvedStatus: "draft",
      isLocked: false,
      approvedAt: null,
      approvedSpeed: null,
      baselineSpeed,
      versionHistory: [],
      bilingualStatus: computeMascotBilingualAuditionStatus({
        characterSlug: mascot.slug,
        approvedVoiceId: null,
        isLocked: false,
        auditions: [],
      }),
      personalityProfile: {
        traitsId: mascot.personality.id,
        traitsEn: mascot.personality.en,
        desiredVoice: voiceGuidance[mascot.slug].desiredVoice,
        avoid: voiceGuidance[mascot.slug].avoid,
        approvedSpeed: null,
      },
    };
  });
}

export const npcVoiceAssignmentSchema = z.object({
  seriesId: z.string().uuid().nullable().optional(),
  npcName: z.string().trim().min(2).max(80),
  npcRole: z.string().trim().min(2).max(80).default("supporting"),
  isRecurring: z.boolean().default(true),
  modelId: z
    .enum(["xai/grok-tts", "minimax/speech-2.8-turbo", "minimax/speech-2.8-hd"])
    .default(PRIMARY_TTS_MODEL_ID),
  voiceId: z.string().trim().min(1),
  language: z.enum(["id", "en"]).default("id"),
  emotionNotes: z.string().trim().max(400).default(""),
  firstEpisodeNumber: z.number().int().min(1).default(1),
  lastEpisodeNumber: z.number().int().min(1).nullable().optional(),
});

export type CreateNpcVoiceAssignmentInput = z.input<typeof npcVoiceAssignmentSchema>;

export function validateNpcVoiceAssignment(
  input: CreateNpcVoiceAssignmentInput,
  lockedMainVoiceIds: string[]
) {
  const parsed = npcVoiceAssignmentSchema.safeParse(input);
  if (!parsed.success) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: parsed.error.issues.map((i) => i.message).join("; "),
    });
  }

  const v = parsed.data;
  if (!isVerifiedIndonesianVoiceId(v.voiceId) || !isVoiceIdCompatibleWithModel(v.voiceId, v.modelId)) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `NPC voice_id '${v.voiceId}' is not a verified preset compatible with model '${v.modelId}'.`,
    });
  }

  if (lockedMainVoiceIds.includes(v.voiceId)) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Voice ID '${v.voiceId}' is locked to a main mascot (Neoz/Vara/Yuji). Pick a separate preset for NPC '${v.npcName}'.`,
    });
  }

  if (
    v.lastEpisodeNumber !== null &&
    v.lastEpisodeNumber !== undefined &&
    v.lastEpisodeNumber < v.firstEpisodeNumber
  ) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "lastEpisodeNumber cannot be earlier than firstEpisodeNumber.",
    });
  }

  return {
    ...v,
    voiceId: v.voiceId as KiosApiIdIndonesianVoiceId,
    seriesId: v.seriesId ?? null,
    lastEpisodeNumber: v.lastEpisodeNumber ?? null,
  };
}
