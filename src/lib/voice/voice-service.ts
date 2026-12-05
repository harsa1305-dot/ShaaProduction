import { z } from "zod";
import { OFFICIAL_MASCOTS, type MascotSlug } from "@/lib/mascots/official-mascots";
import {
  calculateKiosApiIdTtsCostIdr,
  type KiosApiIdTtsModelId,
} from "@/lib/providers/cost-calculator";
import { ProviderError } from "@/lib/providers/errors";
import type { KiosApiIdAdapter } from "@/lib/providers/kiosapi-id";
import type { KiosApiIdIndonesianVoiceId } from "@/lib/providers/voice-presets";
import { generateMockPreviewAudioWav } from "./mock-audio";
import {
  AUDITION_EVALUATION_CRITERIA,
  AUDITION_SCRIPTS,
  computeAuditionOverallScore,
  isVerifiedIndonesianVoiceId,
  PAID_VOICE_GENERATION_ENABLED,
  VERIFIED_INDONESIAN_VOICE_PRESETS,
  type AuditionEvaluationScores,
} from "./presets";

export const VOICE_AUDIO_STORAGE_BUCKET = "audio" as const;

export const runAuditionSchema = z.object({
  characterSlug: z.string().trim().min(1).max(60),
  characterName: z.string().trim().min(1).max(80),
  voiceId: z.string().trim().min(1),
  modelId: z
    .enum(["minimax/speech-2.8-turbo", "minimax/speech-2.8-hd"])
    .default("minimax/speech-2.8-turbo"),
  sampleType: z
    .enum(["shared_script", "character_script", "custom"])
    .default("shared_script"),
  scriptText: z.string().trim().min(5).max(8000),
  speed: z.number().min(0.25).max(4.0).default(1.0),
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
  listenedAt: string | null;
  ownerDecision: "pending" | "shortlisted" | "approved" | "rejected";
  createdAt: string;
}

export interface VoiceIdentityBibleEntry {
  characterSlug: MascotSlug;
  characterName: string;
  provider: "kiosapi_id";
  modelId: KiosApiIdTtsModelId;
  approvedVoiceId: KiosApiIdIndonesianVoiceId | null;
  voiceVersion: number;
  approvedStatus: "draft" | "auditioning" | "approved" | "rejected";
  isLocked: boolean;
  approvedAt: string | null;
  personalityProfile: {
    traitsId: string[];
    traitsEn: string[];
    desiredVoice: string;
    avoid: string;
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
  const modelSlug = params.modelId.includes("hd") ? "speech-2.8-hd" : "speech-2.8-turbo";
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

  if (!isVerifiedIndonesianVoiceId(v.voiceId)) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Unverified voice_id '${v.voiceId}'. Only the 9 verified Kiosapi.id Indonesian presets are permitted.`,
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

    const synthesized = await deps.kiosApiIdAdapter.synthesizeSpeech({
      input: v.scriptText,
      voice: v.voiceId,
      model: v.modelId,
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

    // Approximate spoken duration (~13 chars/sec for Indonesian dialogue)
    const approxDuration = Math.max(1, Math.round((v.scriptText.length / 13) * 10) / 10);

    const record: AuditionSampleRecord = {
      id: crypto.randomUUID(),
      characterSlug: v.characterSlug,
      characterName: v.characterName,
      provider: "kiosapi_id",
      modelId: v.modelId,
      voiceId: v.voiceId,
      language: "id",
      sampleType: v.sampleType,
      scriptText: v.scriptText,
      inputChars: v.scriptText.length,
      speed: v.speed,
      storageBucket: VOICE_AUDIO_STORAGE_BUCKET,
      storagePath,
      contentType: "audio/mpeg",
      durationSeconds: approxDuration,
      estimatedCostIdr: costEstimate.netIdr,
      actualCostIdr: synthesized.actualCostIdr ?? costEstimate.netIdr,
      isMockPreview: false,
      evaluationScores: {},
      overallScore: null,
      evaluationNotes: "",
      listenedAt: null,
      ownerDecision: "pending", // NEVER auto-approved!
      createdAt: new Date().toISOString(),
    };

    return { record, audioBytes: synthesized.bytes };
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
    language: "id",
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
    listenedAt: null,
    ownerDecision: "pending",
    createdAt: new Date().toISOString(),
  };

  return { record, audioBytes: mockAudio.bytes };
}

export const auditionEvaluationSchema = z.object({
  scores: z.record(z.string(), z.number().int().min(1).max(5)),
  notes: z.string().trim().max(1000).default(""),
  decision: z.enum(["pending", "shortlisted", "rejected"]).default("shortlisted"),
  listened: z.boolean().default(true),
});

export function validateAndComputeAuditionEvaluation(
  input: z.input<typeof auditionEvaluationSchema>
) {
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
    listenedAt: parsed.data.listened ? new Date().toISOString() : null,
  };
}

/**
 * Validates strict Voice Identity Bible approval rules for main mascots (Neoz, Vara, Yuji):
 * 1. Explicit owner confirmation is mandatory (NEVER auto-locked).
 * 2. Owner must have listened to a real (non-mock) audition sample before permanent lock.
 * 3. Neoz, Vara, and Yuji MUST each have DISTINCT approved Voice IDs.
 * 4. Voice Version Protection: preserves prior locked version by incrementing version number.
 */
export function validateMascotVoiceApproval(params: {
  targetMascot: MascotSlug;
  candidateVoiceId: string;
  candidateModelId: KiosApiIdTtsModelId;
  isMockSample: boolean;
  ownerListened: boolean;
  ownerExplicitlyApproved: boolean;
  existingBible: VoiceIdentityBibleEntry[];
}): {
  approved: true;
  nextVersion: number;
  voiceId: KiosApiIdIndonesianVoiceId;
  modelId: KiosApiIdTtsModelId;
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
        "Cannot lock a permanent Voice ID from a mock preview sample. Listen to a live Kiosapi.id MP3 audition first.",
    });
  }

  if (!params.ownerListened) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Owner must listen to the audition audio sample before approving and locking the Voice ID.",
    });
  }

  if (!isVerifiedIndonesianVoiceId(params.candidateVoiceId)) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Voice ID '${params.candidateVoiceId}' is not in the verified Kiosapi.id Indonesian preset list.`,
    });
  }

  // Enforce distinct Voice IDs across Neoz, Vara, and Yuji
  const conflict = params.existingBible.find(
    (entry) =>
      entry.characterSlug !== params.targetMascot &&
      entry.isLocked &&
      entry.approvedVoiceId === params.candidateVoiceId
  );

  if (conflict) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Voice ID '${params.candidateVoiceId}' is already locked to ${conflict.characterName}. Neoz, Vara, and Yuji must each have distinct Voice IDs.`,
    });
  }

  const current = params.existingBible.find(
    (entry) => entry.characterSlug === params.targetMascot
  );
  const nextVersion = current?.isLocked ? current.voiceVersion + 1 : current?.voiceVersion ?? 1;

  return {
    approved: true,
    nextVersion,
    voiceId: params.candidateVoiceId,
    modelId: params.candidateModelId,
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

  return OFFICIAL_MASCOTS.map((mascot) => ({
    characterSlug: mascot.slug,
    characterName: mascot.name,
    provider: "kiosapi_id",
    modelId: "minimax/speech-2.8-turbo",
    approvedVoiceId: null,
    voiceVersion: 1,
    approvedStatus: "draft",
    isLocked: false,
    approvedAt: null,
    personalityProfile: {
      traitsId: mascot.personality.id,
      traitsEn: mascot.personality.en,
      desiredVoice: voiceGuidance[mascot.slug].desiredVoice,
      avoid: voiceGuidance[mascot.slug].avoid,
    },
  }));
}

/**
 * Recommends verified Indonesian voice presets for NPCs, prioritizing voices NOT already
 * locked to Neoz, Vara, or Yuji so main characters and NPCs never sound identical.
 */
export function getAvailableNpcVoicePresets(
  lockedMainVoiceIds: string[],
  preferredGender?: "male" | "female"
) {
  const reserved = new Set(lockedMainVoiceIds);
  return VERIFIED_INDONESIAN_VOICE_PRESETS.filter((preset) => {
    if (reserved.has(preset.id)) return false;
    if (preferredGender && preset.gender !== preferredGender) return false;
    return true;
  });
}

export const npcVoiceAssignmentSchema = z.object({
  seriesId: z.string().uuid().nullable().optional(),
  npcName: z.string().trim().min(2).max(80),
  npcRole: z.string().trim().min(2).max(80).default("supporting"),
  isRecurring: z.boolean().default(true),
  modelId: z
    .enum(["minimax/speech-2.8-turbo", "minimax/speech-2.8-hd"])
    .default("minimax/speech-2.8-turbo"),
  voiceId: z.string().trim().min(1),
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
  if (!isVerifiedIndonesianVoiceId(v.voiceId)) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `NPC voice_id '${v.voiceId}' is not a verified Kiosapi.id Indonesian preset.`,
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

/**
 * Resolves the consistent Voice ID for a character or recurring NPC across episodes.
 * Guarantees audio never swaps between Neoz, Vara, Yuji, and recurring NPCs.
 */
export function resolveVoiceForEpisode(params: {
  speakerName: string;
  episodeNumber: number;
  mascotBible: VoiceIdentityBibleEntry[];
  npcAssignments: NpcVoiceAssignmentRecord[];
}): {
  speakerName: string;
  source: "mascot_bible" | "recurring_npc" | "unassigned";
  voiceId: KiosApiIdIndonesianVoiceId | null;
  modelId: KiosApiIdTtsModelId;
  locked: boolean;
} {
  const normalized = params.speakerName.trim().toLowerCase();

  const mascot = params.mascotBible.find(
    (m) =>
      m.characterSlug === normalized ||
      m.characterName.toLowerCase() === normalized
  );
  if (mascot) {
    return {
      speakerName: mascot.characterName,
      source: "mascot_bible",
      voiceId: mascot.approvedVoiceId,
      modelId: mascot.modelId,
      locked: mascot.isLocked,
    };
  }

  const npc = params.npcAssignments.find(
    (n) =>
      n.isActive &&
      n.npcName.trim().toLowerCase() === normalized &&
      params.episodeNumber >= n.firstEpisodeNumber &&
      (n.lastEpisodeNumber === null || params.episodeNumber <= n.lastEpisodeNumber)
  );
  if (npc) {
    return {
      speakerName: npc.npcName,
      source: "recurring_npc",
      voiceId: npc.voiceId,
      modelId: npc.modelId,
      locked: true,
    };
  }

  return {
    speakerName: params.speakerName,
    source: "unassigned",
    voiceId: null,
    modelId: "minimax/speech-2.8-turbo",
    locked: false,
  };
}

export function getAuditionScriptForCharacter(
  characterSlug: string,
  sampleType: "shared_script" | "character_script"
): string {
  if (sampleType === "shared_script") {
    return AUDITION_SCRIPTS.shared.text;
  }
  if (characterSlug === "neoz" || characterSlug === "vara" || characterSlug === "yuji") {
    return AUDITION_SCRIPTS[characterSlug].text;
  }
  return AUDITION_SCRIPTS.shared.text;
}
