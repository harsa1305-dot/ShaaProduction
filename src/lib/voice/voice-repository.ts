import crypto from "node:crypto";
import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { OFFICIAL_MASCOTS, type MascotSlug } from "@/lib/mascots/official-mascots";
import {
  createKiosApiIdAdapter,
  KIOSAPI_ID_TTS_IDR_PER_1K_CHARS,
  ProviderError,
  recordCostEntry,
  recordProviderLog,
  type KiosApiIdIndonesianVoiceId,
  type KiosApiIdTtsModelId,
} from "@/lib/providers";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import { checkSupabaseInfrastructure } from "@/lib/supabase/studio-service";
import {
  clampExpressiveSpeed,
  computeMascotBilingualAuditionStatus,
  getCharacterBaselineSpeed,
  type AuditionLanguageEvidenceInput,
} from "./expressive-cues";
import {
  detectVoicePresetConflicts,
  isPaidVoiceGenerationEnabled,
  isVerifiedIndonesianVoiceId,
  type AuditionEvaluationScores,
  type VoicePresetConflictItem,
} from "./presets";
import {
  assertNoClientUserIdOverride,
  buildInitialMascotVoiceBible,
  computeMinimumPlaybackMs,
  executeVoiceAudition,
  playbackCompletionSchema,
  validateAndComputeAuditionEvaluation,
  validateMascotVoiceApproval,
  validateNpcVoiceAssignment,
  VOICE_AUDIO_STORAGE_BUCKET,
  type AuditionSampleRecord,
  type CreateNpcVoiceAssignmentInput,
  type NpcVoiceAssignmentRecord,
  type RunAuditionInput,
  type VoiceIdentityBibleEntry,
  type VoiceIdentityVersionHistoryItem,
} from "./voice-service";

export interface AuditionSampleWithUrl extends AuditionSampleRecord {
  /**
   * Indicates a persisted private audio file is stored in Supabase Storage and
   * requires a server-issued playback session (`POST /api/voice/auditions/{id}/playback`)
   * to stream (`GET /audio`) and complete (`POST /playback/complete`).
   */
  hasPrivateAudio: boolean;
  /** Inline data URL fallback ONLY for zero-cost mock previews before Storage/SQL migration is applied. */
  audioDataUrl?: string | null;
}

export interface VoiceStudioSnapshot {
  paidVoiceGenerationEnabled: boolean;
  voiceTablesReady: boolean;
  audioBucketReady: boolean;
  mascotBible: VoiceIdentityBibleEntry[];
  auditions: AuditionSampleWithUrl[];
  npcAssignments: NpcVoiceAssignmentRecord[];
  presetConflicts?: VoicePresetConflictItem[];
  totalAuditionEstimatedCostIdr: number;
  totalAuditionActualCostIdr: number;
}

export interface IssuedPlaybackSession {
  playbackSessionId: string;
  playbackToken: string;
  /** Header-authenticated audio endpoint URL (NEVER contains session/token query params). */
  audioEndpointUrl: string;
  minPlaybackMs: number;
  expiresAt: string;
}

const PLAYBACK_SESSION_TTL_MS = 15 * 60 * 1000; // 15 minutes

function toNumber(val: unknown, fallback = 0): number {
  const n = typeof val === "number" ? val : Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function asModelId(val: unknown): KiosApiIdTtsModelId {
  return val === "minimax/speech-2.8-hd"
    ? "minimax/speech-2.8-hd"
    : "minimax/speech-2.8-turbo";
}

function asDecision(
  val: unknown
): "pending" | "shortlisted" | "approved" | "rejected" {
  if (val === "shortlisted" || val === "approved" || val === "rejected") return val;
  return "pending";
}

function asSampleType(
  val: unknown
): "shared_script" | "character_script" | "custom" {
  if (val === "character_script" || val === "custom") return val;
  return "shared_script";
}

function hashPlaybackToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function verifyPlaybackTokenHash(rawToken: string, expectedHash: string): boolean {
  if (!rawToken || !expectedHash || expectedHash.length !== 64) return false;
  const computed = hashPlaybackToken(rawToken);
  const a = Buffer.from(computed, "hex");
  const b = Buffer.from(expectedHash, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Verifies that an owner-scoped audio object actually exists in private Supabase Storage
 * (`audio` bucket) with non-zero file size.
 */
export async function verifyPrivateAudioObjectExists(
  admin: SupabaseClient,
  verifiedOwnerId: string,
  storagePath: string | null
): Promise<boolean> {
  if (
    !storagePath ||
    storagePath.includes("..") ||
    !storagePath.startsWith(`${verifiedOwnerId}/`)
  ) {
    return false;
  }

  const lastSlash = storagePath.lastIndexOf("/");
  if (lastSlash <= 0 || lastSlash >= storagePath.length - 1) return false;

  const folder = storagePath.slice(0, lastSlash);
  const fileName = storagePath.slice(lastSlash + 1);

  const { data, error } = await admin.storage
    .from(VOICE_AUDIO_STORAGE_BUCKET)
    .list(folder, { search: fileName, limit: 25 });

  if (error || !Array.isArray(data)) return false;

  const matched = data.find((entry) => entry.name === fileName);
  if (!matched) return false;

  const rawSize =
    matched.metadata && typeof matched.metadata === "object"
      ? (matched.metadata as Record<string, unknown>).size
      : undefined;

  if (rawSize !== undefined && toNumber(rawSize, 0) <= 0) {
    return false;
  }

  return true;
}

const VOICE_PROFILE_SELECT =
  "character_id, version, model_id, provider_voice_id, is_locked, approved_status, approved_at, personality_profile, language";
const NPC_VOICE_ASSIGNMENT_SELECT =
  "id, series_id, npc_name, npc_role, is_recurring, model_id, voice_id, language, emotion_notes, first_episode_number, last_episode_number, is_active";
const VOICE_AUDITION_SELECT =
  "id, character_slug, character_name, provider, model_id, voice_id, language, sample_type, script_text, input_chars, speed, storage_path, duration_seconds, estimated_cost_idr, actual_cost_idr, is_mock_preview, evaluation_scores, overall_score, evaluation_notes, audio_accessed_at, playback_completed_at, listened_at, owner_decision, created_at";
const VOICE_AUDITION_BILINGUAL_EVIDENCE_SELECT =
  "character_slug, voice_id, language, provider, is_mock_preview, playback_completed_at, listened_at";

function extractApprovedSpeedFromPersonalityProfile(raw: unknown): number | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = (raw as Record<string, unknown>).approvedSpeed;
  if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) {
    return clampExpressiveSpeed(candidate);
  }
  return null;
}

function asApprovedStatus(
  val: unknown
): VoiceIdentityBibleEntry["approvedStatus"] {
  if (val === "auditioning" || val === "approved" || val === "rejected") {
    return val;
  }
  return "draft";
}

function hydrateMascotVoiceBible(
  mascots: Array<{ id: unknown; slug: unknown }> | null | undefined,
  profiles: Array<Record<string, unknown>> | null | undefined,
  auditions: readonly AuditionLanguageEvidenceInput[] = []
): VoiceIdentityBibleEntry[] {
  const mascotBible: VoiceIdentityBibleEntry[] = buildInitialMascotVoiceBible().map(
    (entry) => ({
      ...entry,
      personalityProfile: { ...entry.personalityProfile },
      versionHistory: [],
    })
  );

  if (!mascots || mascots.length === 0 || !profiles || profiles.length === 0) {
    return mascotBible.map((entry) => ({
      ...entry,
      bilingualStatus: computeMascotBilingualAuditionStatus({
        characterSlug: entry.characterSlug,
        approvedVoiceId: entry.approvedVoiceId,
        isLocked: entry.isLocked,
        auditions,
      }),
    }));
  }

  for (const entry of mascotBible) {
    const dbChar = mascots.find((c) => c.slug === entry.characterSlug);
    if (!dbChar) continue;

    const charProfiles = profiles
      .filter((p) => p.character_id === dbChar.id)
      .sort((a, b) => toNumber(b.version, 0) - toNumber(a.version, 0));

    const versionHistory: VoiceIdentityVersionHistoryItem[] = charProfiles.map((p) => {
      const vid =
        typeof p.provider_voice_id === "string" &&
        isVerifiedIndonesianVoiceId(p.provider_voice_id)
          ? p.provider_voice_id
          : null;
      return {
        version: Math.max(1, toNumber(p.version, 1)),
        voiceId: vid,
        modelId: asModelId(p.model_id),
        language: p.language === "en" ? "en" : "id",
        approvedSpeed: extractApprovedSpeedFromPersonalityProfile(p.personality_profile),
        approvedStatus: asApprovedStatus(p.approved_status),
        isLocked: Boolean(p.is_locked),
        approvedAt: typeof p.approved_at === "string" ? p.approved_at : null,
      };
    });
    entry.versionHistory = versionHistory;

    // Prefer latest explicitly locked & approved row across all languages (same Voice ID invariant)
    const latestApproved = charProfiles.find((p) => {
      const rawVid = typeof p.provider_voice_id === "string" ? p.provider_voice_id : null;
      return (
        Boolean(p.is_locked) &&
        p.approved_status === "approved" &&
        Boolean(p.approved_at) &&
        Boolean(rawVid && isVerifiedIndonesianVoiceId(rawVid))
      );
    });
    const latestProfile = latestApproved ?? charProfiles[0];
    if (!latestProfile) continue;

    const rawVoiceId =
      typeof latestProfile.provider_voice_id === "string"
        ? latestProfile.provider_voice_id
        : null;
    const hasVerifiedVoice = Boolean(
      rawVoiceId && isVerifiedIndonesianVoiceId(rawVoiceId)
    );
    const approvedStatusRaw = latestProfile.approved_status;
    const explicitlyLockedAndApproved =
      Boolean(latestProfile.is_locked) &&
      hasVerifiedVoice &&
      approvedStatusRaw === "approved" &&
      Boolean(latestProfile.approved_at);

    const savedApprovedSpeed = extractApprovedSpeedFromPersonalityProfile(
      latestProfile.personality_profile
    );

    entry.voiceVersion = Math.max(
      1,
      toNumber(charProfiles[0]?.version, toNumber(latestProfile.version, 1))
    );
    entry.modelId = asModelId(latestProfile.model_id);
    entry.approvedSpeed = savedApprovedSpeed;
    entry.baselineSpeed = getCharacterBaselineSpeed(
      entry.characterSlug,
      savedApprovedSpeed
    );
    entry.personalityProfile = {
      ...entry.personalityProfile,
      approvedSpeed: savedApprovedSpeed,
    };

    if (
      explicitlyLockedAndApproved &&
      rawVoiceId &&
      isVerifiedIndonesianVoiceId(rawVoiceId)
    ) {
      entry.approvedVoiceId = rawVoiceId;
      entry.approvedStatus = "approved";
      entry.isLocked = true;
      entry.approvedAt =
        typeof latestProfile.approved_at === "string"
          ? latestProfile.approved_at
          : null;
    } else {
      entry.approvedVoiceId = null;
      entry.approvedStatus =
        approvedStatusRaw === "auditioning" ? "auditioning" : "draft";
      entry.isLocked = false;
      entry.approvedAt = null;
    }
  }

  return mascotBible.map((entry) => ({
    ...entry,
    bilingualStatus: computeMascotBilingualAuditionStatus({
      characterSlug: entry.characterSlug,
      approvedVoiceId: entry.approvedVoiceId,
      isLocked: entry.isLocked,
      auditions,
    }),
  }));
}

function attachBilingualAuditionStatus(
  mascotBible: VoiceIdentityBibleEntry[],
  auditions: readonly AuditionLanguageEvidenceInput[]
): VoiceIdentityBibleEntry[] {
  return mascotBible.map((entry) => ({
    ...entry,
    bilingualStatus: computeMascotBilingualAuditionStatus({
      characterSlug: entry.characterSlug,
      approvedVoiceId: entry.approvedVoiceId,
      isLocked: entry.isLocked,
      auditions,
    }),
  }));
}

function mapNpcVoiceAssignments(
  rows: Array<Record<string, unknown>> | null | undefined
): NpcVoiceAssignmentRecord[] {
  const npcAssignments: NpcVoiceAssignmentRecord[] = [];
  if (!Array.isArray(rows)) return npcAssignments;

  for (const row of rows) {
    const voiceIdStr = String(row.voice_id ?? "");
    if (!isVerifiedIndonesianVoiceId(voiceIdStr)) continue;
    npcAssignments.push({
      id: String(row.id),
      seriesId: typeof row.series_id === "string" ? row.series_id : null,
      npcName: String(row.npc_name),
      npcRole: String(row.npc_role ?? "supporting"),
      isRecurring: Boolean(row.is_recurring),
      provider: "kiosapi_id",
      modelId: asModelId(row.model_id),
      voiceId: voiceIdStr,
      language: row.language === "en" ? "en" : "id",
      emotionNotes: String(row.emotion_notes ?? ""),
      firstEpisodeNumber: Math.max(1, toNumber(row.first_episode_number, 1)),
      lastEpisodeNumber:
        row.last_episode_number !== null && row.last_episode_number !== undefined
          ? Math.max(1, toNumber(row.last_episode_number, 1))
          : null,
      isActive: row.is_active !== false,
    });
  }

  return npcAssignments;
}

/**
 * Lightweight per-request cached loader for ONLY the 3 official mascot Voice Identity Bible
 * entries (`characters` + `voice_profiles`). Skips `listBuckets()`, `voice_auditions`, and
 * `npc_voice_assignments` — shared across `/create`, `/review`, and `/production` via `React.cache()`.
 */
export const loadMascotVoiceBibleSummary = cache(
  async (verifiedOwnerId: string): Promise<VoiceIdentityBibleEntry[]> => {
    const supabase = await createSupabaseServerClient();
    if (!supabase) return buildInitialMascotVoiceBible();

    const [mascotsRes, profilesRes] = await Promise.all([
      supabase
        .from("characters")
        .select("id, slug")
        .eq("user_id", verifiedOwnerId)
        .eq("is_official_mascot", true),
      supabase
        .from("voice_profiles")
        .select(VOICE_PROFILE_SELECT)
        .eq("user_id", verifiedOwnerId)
        .order("version", { ascending: false }),
    ]);

    return hydrateMascotVoiceBible(
      !mascotsRes.error ? mascotsRes.data : null,
      !profilesRes.error
        ? (profilesRes.data as Array<Record<string, unknown>> | null)
        : null
    );
  }
);

/**
 * Lightweight per-request cached loader for `/production` voice bindings:
 * loads ONLY `mascotBible` (via `loadMascotVoiceBibleSummary`) and `npc_voice_assignments`,
 * skipping `listBuckets()` and the 60-row `voice_auditions` table.
 */
export const loadVoiceBindingsForProduction = cache(
  async (
    verifiedOwnerId: string
  ): Promise<{
    mascotBible: VoiceIdentityBibleEntry[];
    npcAssignments: NpcVoiceAssignmentRecord[];
    presetConflicts: VoicePresetConflictItem[];
  }> => {
    const supabase = await createSupabaseServerClient();
    if (!supabase) {
      return {
        mascotBible: buildInitialMascotVoiceBible(),
        npcAssignments: [],
        presetConflicts: [],
      };
    }

    const [rawMascotBible, npcsRes, realAuditionsRes] = await Promise.all([
      loadMascotVoiceBibleSummary(verifiedOwnerId),
      supabase
        .from("npc_voice_assignments")
        .select(NPC_VOICE_ASSIGNMENT_SELECT)
        .eq("user_id", verifiedOwnerId)
        .order("created_at", { ascending: false })
        .limit(100),
      supabase
        .from("voice_auditions")
        .select(VOICE_AUDITION_BILINGUAL_EVIDENCE_SELECT)
        .eq("user_id", verifiedOwnerId)
        .eq("is_mock_preview", false)
        .order("created_at", { ascending: false })
        .limit(60),
    ]);

    const realAuditionEvidence: AuditionLanguageEvidenceInput[] =
      !realAuditionsRes.error && Array.isArray(realAuditionsRes.data)
        ? (realAuditionsRes.data as Array<Record<string, unknown>>).map((row) => ({
            characterSlug: String(row.character_slug ?? ""),
            voiceId: String(row.voice_id ?? ""),
            language: row.language === "en" ? "en" : "id",
            provider: String(row.provider ?? ""),
            isMockPreview: Boolean(row.is_mock_preview),
            playbackCompletedAt:
              typeof row.playback_completed_at === "string"
                ? row.playback_completed_at
                : null,
            listenedAt: typeof row.listened_at === "string" ? row.listened_at : null,
          }))
        : [];

    const mascotBible = attachBilingualAuditionStatus(
      rawMascotBible,
      realAuditionEvidence
    );
    const npcAssignments = !npcsRes.error
      ? mapNpcVoiceAssignments(npcsRes.data as Array<Record<string, unknown>> | null)
      : [];
    const presetConflicts = detectVoicePresetConflicts({
      mascotBible,
      npcAssignments,
    });

    return {
      mascotBible,
      npcAssignments,
      presetConflicts,
    };
  }
);

/**
 * Loads the complete owner-scoped Voice Audition Studio state using the authenticated RLS client
 * (SELECT ONLY on voice_auditions, voice_profiles, npc_voice_assignments).
 * Deduplicated per SSR request via `React.cache()` (zero cross-request owner data sharing).
 * Gracefully degrades to clean unlocked defaults when Phase 2 SQL migration has not yet been applied.
 */
export const loadVoiceStudioState = cache(
  async (verifiedOwnerId: string): Promise<VoiceStudioSnapshot> => {
    const [supabase, infra] = await Promise.all([
      createSupabaseServerClient(),
      checkSupabaseInfrastructure(),
    ]);

    const audioBucketReady = infra.existingBuckets.includes(VOICE_AUDIO_STORAGE_BUCKET);

    if (!supabase) {
      return {
        paidVoiceGenerationEnabled: isPaidVoiceGenerationEnabled(),
        voiceTablesReady: false,
        audioBucketReady,
        mascotBible: buildInitialMascotVoiceBible(),
        auditions: [],
        npcAssignments: [],
        totalAuditionEstimatedCostIdr: 0,
        totalAuditionActualCostIdr: 0,
      };
    }

    const [auditionsRes, npcsRes, mascotBible] = await Promise.all([
      supabase
        .from("voice_auditions")
        .select(VOICE_AUDITION_SELECT)
        .eq("user_id", verifiedOwnerId)
        .order("created_at", { ascending: false })
        .limit(60),
      supabase
        .from("npc_voice_assignments")
        .select(NPC_VOICE_ASSIGNMENT_SELECT)
        .eq("user_id", verifiedOwnerId)
        .order("created_at", { ascending: false })
        .limit(100),
      loadMascotVoiceBibleSummary(verifiedOwnerId),
    ]);

    const voiceTablesReady = !auditionsRes.error && !npcsRes.error;

    const auditions: AuditionSampleWithUrl[] = [];
    if (!auditionsRes.error && Array.isArray(auditionsRes.data)) {
      for (const row of auditionsRes.data) {
        const voiceIdStr = String(row.voice_id ?? "");
        if (!isVerifiedIndonesianVoiceId(voiceIdStr)) continue;

        const idStr = String(row.id);
        const storagePath = typeof row.storage_path === "string" ? row.storage_path : "";
        const hasPrivateAudio = Boolean(storagePath && audioBucketReady);

        const rawScores =
          row.evaluation_scores && typeof row.evaluation_scores === "object"
            ? (row.evaluation_scores as AuditionEvaluationScores)
            : {};

        auditions.push({
          id: idStr,
          characterSlug: String(row.character_slug),
          characterName: String(row.character_name),
          provider: row.provider === "kiosapi_id" ? "kiosapi_id" : "mock_preview",
          modelId: asModelId(row.model_id),
          voiceId: voiceIdStr,
          language: row.language === "en" ? "en" : "id",
          sampleType: asSampleType(row.sample_type),
          scriptText: String(row.script_text ?? ""),
          inputChars: toNumber(row.input_chars, 0),
          speed: toNumber(row.speed, 1.0),
          storageBucket: VOICE_AUDIO_STORAGE_BUCKET,
          storagePath,
          contentType: storagePath.endsWith(".mp3") ? "audio/mpeg" : "audio/wav",
          durationSeconds: toNumber(row.duration_seconds, 1.2),
          estimatedCostIdr: toNumber(row.estimated_cost_idr, 0),
          actualCostIdr: toNumber(row.actual_cost_idr, 0),
          isMockPreview: Boolean(row.is_mock_preview),
          evaluationScores: rawScores,
          overallScore:
            row.overall_score !== null && row.overall_score !== undefined
              ? toNumber(row.overall_score, 0)
              : null,
          evaluationNotes: String(row.evaluation_notes ?? ""),
          audioAccessedAt:
            typeof row.audio_accessed_at === "string" ? row.audio_accessed_at : null,
          playbackCompletedAt:
            typeof row.playback_completed_at === "string"
              ? row.playback_completed_at
              : null,
          listenedAt: typeof row.listened_at === "string" ? row.listened_at : null,
          ownerDecision: asDecision(row.owner_decision),
          createdAt:
            typeof row.created_at === "string"
              ? row.created_at
              : new Date().toISOString(),
          hasPrivateAudio,
        });
      }
    }

    const npcAssignments = !npcsRes.error
      ? mapNpcVoiceAssignments(npcsRes.data as Array<Record<string, unknown>> | null)
      : [];

    const hydratedMascotBible = attachBilingualAuditionStatus(mascotBible, auditions);
    const presetConflicts = detectVoicePresetConflicts({
      mascotBible: hydratedMascotBible,
      npcAssignments,
    });

    const totalAuditionEstimatedCostIdr =
      Math.round(auditions.reduce((sum, a) => sum + a.estimatedCostIdr, 0) * 100) / 100;
    const totalAuditionActualCostIdr =
      Math.round(auditions.reduce((sum, a) => sum + a.actualCostIdr, 0) * 100) / 100;

    return {
      paidVoiceGenerationEnabled: isPaidVoiceGenerationEnabled(),
      voiceTablesReady,
      audioBucketReady,
      mascotBible: hydratedMascotBible,
      auditions,
      npcAssignments,
      presetConflicts,
      totalAuditionEstimatedCostIdr,
      totalAuditionActualCostIdr,
    };
  }
);

/**
 * Executes a voice audition sample, uploads bytes into private Supabase Storage bucket `audio`,
 * persists audition metadata via server-only `service_role` (using verified session `ownerId`),
 * and records transparent IDR cost tracking.
 */
export async function runAndPersistVoiceAudition(
  verifiedOwnerId: string,
  input: RunAuditionInput
): Promise<{
  audition: AuditionSampleWithUrl;
  persistedToDb: boolean;
  uploadedToPrivateStorage: boolean;
}> {
  assertNoClientUserIdOverride(input);

  const supabase = await createSupabaseServerClient();
  const admin = createSupabaseAdminClient();
  let uploadedToPrivateStorage = false;

  const paidVoiceAllowed = isPaidVoiceGenerationEnabled();
  const { record, audioBytes } = await executeVoiceAudition(verifiedOwnerId, input, {
    allowPaidLiveGeneration: paidVoiceAllowed,
    kiosApiIdAdapter:
      input.executionMode === "live_paid" && paidVoiceAllowed
        ? createKiosApiIdAdapter()
        : undefined,
    uploadToPrivateAudioStorage: supabase
      ? async ({ bucket, path, bytes, contentType }) => {
          const { error } = await supabase.storage
            .from(bucket)
            .upload(path, bytes, { contentType, upsert: false });
          if (!error) {
            uploadedToPrivateStorage = true;
          }
        }
      : undefined,
  });

  let persistedToDb = false;
  let persistedId = record.id;

  if (admin) {
    let characterId: string | null = null;
    const { data: mascotRow } = await admin
      .from("characters")
      .select("id")
      .eq("user_id", verifiedOwnerId)
      .eq("slug", record.characterSlug)
      .eq("is_official_mascot", true)
      .maybeSingle();
    if (mascotRow?.id) {
      characterId = mascotRow.id;
    }

    const { data: inserted, error: insertErr } = await admin
      .from("voice_auditions")
      .insert({
        id: record.id,
        user_id: verifiedOwnerId,
        character_id: characterId,
        character_slug: record.characterSlug,
        character_name: record.characterName,
        provider: record.provider,
        model_id: record.modelId,
        voice_id: record.voiceId,
        language: record.language,
        sample_type: record.sampleType,
        script_text: record.scriptText,
        input_chars: record.inputChars,
        speed: record.speed,
        storage_bucket: record.storageBucket,
        storage_path: uploadedToPrivateStorage ? record.storagePath : null,
        duration_seconds: record.durationSeconds,
        estimated_cost_idr: record.estimatedCostIdr,
        actual_cost_idr: record.actualCostIdr,
        is_mock_preview: record.isMockPreview,
        evaluation_scores: record.evaluationScores,
        overall_score: record.overallScore,
        evaluation_notes: record.evaluationNotes,
        audio_accessed_at: null,
        playback_completed_at: null,
        listened_at: null,
        owner_decision: "pending",
      })
      .select("id")
      .single();

    if (!insertErr && inserted?.id) {
      persistedToDb = true;
      persistedId = inserted.id;
    }

    await recordCostEntry({
      userId: verifiedOwnerId,
      category: "voice_generation",
      recordType: record.isMockPreview ? "estimate" : "actual",
      provider: record.provider,
      modelId: record.modelId,
      units: record.inputChars,
      unitType: "chars",
      currency: "IDR",
      unitPrice: KIOSAPI_ID_TTS_IDR_PER_1K_CHARS[record.modelId],
      totalCost: record.isMockPreview ? 0 : record.actualCostIdr,
      inputChars: record.inputChars,
      billingIdempotencyKey: `voice_audition:${persistedId}:${record.isMockPreview ? "estimate" : "actual"}`,
      metadata: {
        auditionId: persistedId,
        characterSlug: record.characterSlug,
        voiceId: record.voiceId,
        estimatedCostIdr: record.estimatedCostIdr,
        actualCostIdr: record.actualCostIdr,
        isMockPreview: record.isMockPreview,
      },
    });

    if (record.provider === "kiosapi_id") {
      await recordProviderLog({
        userId: verifiedOwnerId,
        provider: "kiosapi_id",
        endpoint: "https://api.kiosapi.id/v1/audio/speech",
        httpMethod: "POST",
        httpStatus: 200,
        modelId: record.modelId,
        durationMs: 0,
        success: true,
        metadata: {
          auditionId: persistedId,
          characterSlug: record.characterSlug,
          voiceId: record.voiceId,
          inputChars: record.inputChars,
          actualCostIdr: record.actualCostIdr,
        },
      });
    }
  }

  const hasPrivateAudio = persistedToDb && uploadedToPrivateStorage;
  const audioDataUrl =
    !hasPrivateAudio && record.isMockPreview
      ? `data:${record.contentType};base64,${Buffer.from(audioBytes).toString("base64")}`
      : null;

  return {
    audition: {
      ...record,
      id: persistedId,
      hasPrivateAudio,
      audioDataUrl,
    },
    persistedToDb,
    uploadedToPrivateStorage,
  };
}

/**
 * Step 1 of Server-Verified Playback Lifecycle:
 * Issues an opaque, expiring server playback session bound strictly to `(verifiedOwnerId, auditionId)`
 * after verifying the private audio file physically exists in Supabase Storage.
 */
export async function createAuditionPlaybackSession(
  verifiedOwnerId: string,
  auditionId: string
): Promise<IssuedPlaybackSession> {
  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const { data: row, error: fetchErr } = await admin
    .from("voice_auditions")
    .select("id, user_id, storage_bucket, storage_path, duration_seconds")
    .eq("id", auditionId)
    .eq("user_id", verifiedOwnerId)
    .maybeSingle();

  if (fetchErr || !row) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Audition sample not found for this studio owner.",
    });
  }

  const storagePath = typeof row.storage_path === "string" ? row.storage_path : null;
  const exists = await verifyPrivateAudioObjectExists(admin, verifiedOwnerId, storagePath);
  if (row.storage_bucket !== VOICE_AUDIO_STORAGE_BUCKET || !exists) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Private audio file could not be verified in Supabase Storage.",
    });
  }

  const playbackSessionId = crypto.randomUUID();
  const playbackToken = crypto.randomBytes(32).toString("hex");
  const sessionTokenHash = hashPlaybackToken(playbackToken);
  const nowMs = Date.now();
  const issuedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + PLAYBACK_SESSION_TTL_MS).toISOString();
  const minPlaybackMs = computeMinimumPlaybackMs(
    row.duration_seconds !== null && row.duration_seconds !== undefined
      ? toNumber(row.duration_seconds, 1.2)
      : 1.2
  );

  const { error: insertErr } = await admin
    .from("voice_audition_playback_sessions")
    .insert({
      id: playbackSessionId,
      user_id: verifiedOwnerId,
      audition_id: auditionId,
      session_token_hash: sessionTokenHash,
      status: "issued",
      min_playback_ms: minPlaybackMs,
      issued_at: issuedAt,
      expires_at: expiresAt,
      audio_accessed_at: null,
      completed_at: null,
    });

  if (insertErr) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to issue playback session: ${insertErr.message}`,
    });
  }

  return {
    playbackSessionId,
    playbackToken,
    audioEndpointUrl: `/api/voice/auditions/${encodeURIComponent(auditionId)}/audio`,
    minPlaybackMs,
    expiresAt,
  };
}

/**
 * Step 2 of Server-Verified Playback Lifecycle (Audio Access ONLY — NOT Completion):
 * Validates the server-issued playback session + token + owner identity, streams real bytes
 * from private Supabase Storage bucket `audio`, and records ONLY `audio_accessed_at`.
 * NEVER stamps `playback_completed_at` or `listened_at` on audio access alone.
 */
export async function streamAndVerifyAuditionAudio(
  verifiedOwnerId: string,
  auditionId: string,
  playbackSessionId: string,
  playbackToken: string
): Promise<{
  bytes: Uint8Array;
  contentType: string;
  audioAccessedAt: string;
  playbackSessionId: string;
}> {
  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  if (!playbackSessionId || !playbackToken) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Valid server-issued playback session and token are required to stream audio.",
    });
  }

  const { data: sessionRow, error: sessionErr } = await admin
    .from("voice_audition_playback_sessions")
    .select("*")
    .eq("id", playbackSessionId)
    .maybeSingle();

  if (sessionErr || !sessionRow) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Invalid or unknown playback session.",
    });
  }

  if (sessionRow.user_id !== verifiedOwnerId) {
    throw new ProviderError({
      provider: "supabase",
      code: "AUTH_ERROR",
      retryable: false,
      message: "Playback session does not belong to the authenticated owner.",
    });
  }

  if (sessionRow.audition_id !== auditionId) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Playback session does not match the requested audition.",
    });
  }

  if (
    !verifyPlaybackTokenHash(playbackToken, String(sessionRow.session_token_hash ?? ""))
  ) {
    throw new ProviderError({
      provider: "supabase",
      code: "AUTH_ERROR",
      retryable: false,
      message: "Invalid playback session token.",
    });
  }

  const expiresMs = Date.parse(String(sessionRow.expires_at ?? ""));
  if (!Number.isFinite(expiresMs) || Date.now() > expiresMs) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Playback session has expired. Request a new playback session.",
    });
  }

  const { data: row, error: fetchErr } = await admin
    .from("voice_auditions")
    .select("id, user_id, storage_bucket, storage_path, audio_accessed_at")
    .eq("id", auditionId)
    .eq("user_id", verifiedOwnerId)
    .maybeSingle();

  if (fetchErr || !row) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Audition sample not found for this owner.",
    });
  }

  const storagePath = typeof row.storage_path === "string" ? row.storage_path : "";
  if (
    row.storage_bucket !== VOICE_AUDIO_STORAGE_BUCKET ||
    !storagePath ||
    storagePath.includes("..") ||
    !storagePath.startsWith(`${verifiedOwnerId}/`)
  ) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Audition audio file is not stored in a valid owner-scoped private audio path.",
    });
  }

  const { data: blob, error: downloadErr } = await admin.storage
    .from(VOICE_AUDIO_STORAGE_BUCKET)
    .download(storagePath);

  if (downloadErr || !blob) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Audition audio file was not found in private Supabase Storage.",
    });
  }

  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.byteLength === 0) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Audition audio file in private Storage is empty.",
    });
  }

  const nowIso = new Date().toISOString();
  const sessionAccessedAt =
    typeof sessionRow.audio_accessed_at === "string"
      ? sessionRow.audio_accessed_at
      : nowIso;

  if (!sessionRow.audio_accessed_at) {
    await admin
      .from("voice_audition_playback_sessions")
      .update({
        status: sessionRow.status === "completed" ? "completed" : "audio_accessed",
        audio_accessed_at: sessionAccessedAt,
      })
      .eq("id", playbackSessionId)
      .eq("user_id", verifiedOwnerId)
      .is("audio_accessed_at", null);
  }

  const auditionAccessedAt =
    typeof row.audio_accessed_at === "string" ? row.audio_accessed_at : nowIso;

  if (!row.audio_accessed_at) {
    await admin
      .from("voice_auditions")
      .update({ audio_accessed_at: auditionAccessedAt })
      .eq("id", auditionId)
      .eq("user_id", verifiedOwnerId)
      .is("audio_accessed_at", null);
  }

  return {
    bytes,
    contentType: storagePath.endsWith(".mp3") ? "audio/mpeg" : "audio/wav",
    audioAccessedAt: auditionAccessedAt,
    playbackSessionId,
  };
}

/**
 * Step 3 of Server-Verified Playback Lifecycle (Playback Completion):
 * Called by frontend after `<audio>` fires `ended`.
 * Server strictly validates:
 *   1. Session ownership (`session.user_id === verifiedOwnerId`) & audition binding (`session.audition_id === auditionId`)
 *   2. Constant-time SHA-256 token verification (`session_token_hash`)
 *   3. Session not expired (`expires_at >= now`)
 *   4. Audio bytes were ACTUALLY streamed (`audio_accessed_at IS NOT NULL`)
 *   5. Elapsed server wall-clock time `(now - audio_accessed_at) >= min_playback_ms`
 * NEVER accepts client-supplied `listened_at` or `completed_at`.
 */
export async function completeAuditionPlaybackSession(
  verifiedOwnerId: string,
  auditionId: string,
  rawInput: unknown
): Promise<{
  auditionId: string;
  playbackSessionId: string;
  status: "completed";
  audioAccessedAt: string;
  playbackCompletedAt: string;
  listenedAt: string;
}> {
  assertNoClientUserIdOverride(rawInput);

  const parsed = playbackCompletionSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: parsed.error.issues.map((i) => i.message).join("; "),
    });
  }

  const { playbackSessionId, playbackToken } = parsed.data;
  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const { data: sessionRow, error: sessionErr } = await admin
    .from("voice_audition_playback_sessions")
    .select("*")
    .eq("id", playbackSessionId)
    .maybeSingle();

  if (sessionErr || !sessionRow) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Invalid or unknown playback session.",
    });
  }

  if (sessionRow.user_id !== verifiedOwnerId) {
    throw new ProviderError({
      provider: "supabase",
      code: "AUTH_ERROR",
      retryable: false,
      message: "Playback session belongs to a different user. Completion denied.",
    });
  }

  if (sessionRow.audition_id !== auditionId) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Playback session does not belong to this audition sample.",
    });
  }

  if (
    !verifyPlaybackTokenHash(playbackToken, String(sessionRow.session_token_hash ?? ""))
  ) {
    throw new ProviderError({
      provider: "supabase",
      code: "AUTH_ERROR",
      retryable: false,
      message: "Invalid playback session token. Completion denied.",
    });
  }

  const nowMs = Date.now();
  const expiresMs = Date.parse(String(sessionRow.expires_at ?? ""));
  if (!Number.isFinite(expiresMs) || nowMs > expiresMs) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Playback session has expired before completion.",
    });
  }

  const audioAccessedAt =
    typeof sessionRow.audio_accessed_at === "string"
      ? sessionRow.audio_accessed_at
      : null;
  if (!audioAccessedAt) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Cannot complete playback session before private audio has been accessed/streamed.",
    });
  }

  const accessedMs = Date.parse(audioAccessedAt);
  const minPlaybackMs = toNumber(sessionRow.min_playback_ms, 500);
  if (!Number.isFinite(accessedMs) || nowMs - accessedMs < minPlaybackMs) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Playback completion reported too early. Minimum elapsed playback time (${minPlaybackMs}ms) has not been reached.`,
    });
  }

  const nowIso = new Date(nowMs).toISOString();
  const completedAt =
    typeof sessionRow.completed_at === "string" ? sessionRow.completed_at : nowIso;

  if (sessionRow.status !== "completed") {
    const { error: updateSessionErr } = await admin
      .from("voice_audition_playback_sessions")
      .update({
        status: "completed",
        completed_at: completedAt,
      })
      .eq("id", playbackSessionId)
      .eq("user_id", verifiedOwnerId);

    if (updateSessionErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to record playback session completion: ${updateSessionErr.message}`,
      });
    }
  }

  const { data: auditionRow } = await admin
    .from("voice_auditions")
    .select("id, audio_accessed_at, playback_completed_at, listened_at")
    .eq("id", auditionId)
    .eq("user_id", verifiedOwnerId)
    .maybeSingle();

  const finalCompletedAt =
    typeof auditionRow?.playback_completed_at === "string"
      ? auditionRow.playback_completed_at
      : completedAt;

  if (auditionRow && !auditionRow.playback_completed_at) {
    await admin
      .from("voice_auditions")
      .update({
        playback_completed_at: finalCompletedAt,
        listened_at: finalCompletedAt,
      })
      .eq("id", auditionId)
      .eq("user_id", verifiedOwnerId)
      .is("playback_completed_at", null);
  }

  return {
    auditionId,
    playbackSessionId,
    status: "completed",
    audioAccessedAt,
    playbackCompletedAt: finalCompletedAt,
    listenedAt: finalCompletedAt,
  };
}

/**
 * Persists 7-criteria evaluation ratings, notes, and shortlist/reject decision via server-only `service_role`.
 * SECURITY: NEVER accepts or updates `audio_accessed_at`, `playback_completed_at`, `listened_at`,
 * `is_mock_preview`, `user_id`, or `owner_decision: 'approved'`.
 */
export async function saveAuditionEvaluation(
  verifiedOwnerId: string,
  auditionId: string,
  input: unknown
) {
  const evaluated = validateAndComputeAuditionEvaluation(input);
  const admin = createSupabaseAdminClient();

  let persistedToDb = false;
  if (admin) {
    const { error } = await admin
      .from("voice_auditions")
      .update({
        evaluation_scores: evaluated.evaluationScores,
        overall_score: evaluated.overallScore,
        evaluation_notes: evaluated.evaluationNotes,
        owner_decision: evaluated.ownerDecision,
        decided_at:
          evaluated.ownerDecision !== "pending" ? new Date().toISOString() : null,
      })
      .eq("id", auditionId)
      .eq("user_id", verifiedOwnerId);

    if (!error) {
      persistedToDb = true;
    }
  }

  return {
    auditionId,
    ...evaluated,
    persistedToDb,
  };
}

/**
 * Approves and locks an official mascot Voice ID in the Voice Identity Bible.
 * Uses server-only `service_role` AFTER route-level session verification (`verifiedOwnerId`)
 * and enforces all approval checks including server-verified completed playback session
 * and full-row immutable Voice Version Protection.
 */
export async function approveMascotVoiceInBible(
  verifiedOwnerId: string,
  params: {
    targetMascot: MascotSlug;
    auditionId: string;
    candidateVoiceId: string;
    candidateModelId: KiosApiIdTtsModelId;
    ownerExplicitlyApproved: boolean;
    approvedSpeed?: number | null;
  }
): Promise<{
  entry: VoiceIdentityBibleEntry;
  persistedToDb: boolean;
}> {
  if (!params.ownerExplicitlyApproved) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Main character Voice ID cannot be locked automatically. Explicit owner confirmation is required.",
    });
  }

  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const { data: auditionRow, error: auditionErr } = await admin
    .from("voice_auditions")
    .select("*")
    .eq("id", params.auditionId)
    .eq("user_id", verifiedOwnerId)
    .maybeSingle();

  if (auditionErr || !auditionRow) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Persisted live audition sample not found. Run and play a live Kiosapi.id MP3 audition to completion before locking Voice ID.",
    });
  }

  if (auditionRow.character_slug !== params.targetMascot) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Audition sample belongs to '${auditionRow.character_slug}', not '${params.targetMascot}'.`,
    });
  }

  if (auditionRow.voice_id !== params.candidateVoiceId) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Audition sample voice_id '${auditionRow.voice_id}' does not match requested '${params.candidateVoiceId}'.`,
    });
  }

  if (auditionRow.model_id !== params.candidateModelId) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Audition sample model_id '${auditionRow.model_id}' does not match requested '${params.candidateModelId}'.`,
    });
  }

  const storagePath =
    typeof auditionRow.storage_path === "string" ? auditionRow.storage_path : null;
  const storageFileVerified = await verifyPrivateAudioObjectExists(
    admin,
    verifiedOwnerId,
    storagePath
  );

  // Verify a genuine server-completed playback session exists for (verifiedOwnerId, auditionId)
  const { data: completedSession } = await admin
    .from("voice_audition_playback_sessions")
    .select("id, status, audio_accessed_at, completed_at")
    .eq("user_id", verifiedOwnerId)
    .eq("audition_id", params.auditionId)
    .eq("status", "completed")
    .order("completed_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const completedPlaybackSessionVerified = Boolean(
    completedSession &&
      completedSession.status === "completed" &&
      completedSession.audio_accessed_at &&
      completedSession.completed_at
  );

  const snapshot = await loadVoiceStudioState(verifiedOwnerId);

  // Bypass React.cache() by querying fresh locked mascot voice_profiles AND active NPC assignments
  // directly via service_role so concurrent approvals can NEVER create mascot↔mascot or retroactive mascot↔NPC collisions.
  const [{ data: freshLockedProfiles }, { data: freshActiveNpcRows }] = await Promise.all([
    admin
      .from("voice_profiles")
      .select("character_name, provider_voice_id, is_locked, version")
      .eq("user_id", verifiedOwnerId)
      .eq("is_locked", true)
      .order("version", { ascending: false }),
    admin
      .from("npc_voice_assignments")
      .select(NPC_VOICE_ASSIGNMENT_SELECT)
      .eq("user_id", verifiedOwnerId)
      .eq("is_active", true)
      .limit(100),
  ]);

  const freshActiveNpcs = mapNpcVoiceAssignments(
    freshActiveNpcRows as Array<Record<string, unknown>> | null
  );

  const freshExistingBible = snapshot.mascotBible.map((entry) => {
    const match = (freshLockedProfiles ?? []).find(
      (row) =>
        typeof row.character_name === "string" &&
        row.character_name.trim().toLowerCase() === entry.characterSlug &&
        typeof row.provider_voice_id === "string" &&
        row.provider_voice_id.length > 0
    );
    if (!match) return entry;
    return {
      ...entry,
      isLocked: true,
      approvedVoiceId: match.provider_voice_id as VoiceIdentityBibleEntry["approvedVoiceId"],
      voiceVersion:
        typeof match.version === "number" && match.version > entry.voiceVersion
          ? match.version
          : entry.voiceVersion,
    };
  });

  const auditionDerivedSpeed =
    typeof auditionRow.speed === "number" && Number.isFinite(auditionRow.speed)
      ? clampExpressiveSpeed(auditionRow.speed)
      : getCharacterBaselineSpeed(params.targetMascot);
  const requestedOrDerivedSpeed =
    params.approvedSpeed !== undefined ? params.approvedSpeed : auditionDerivedSpeed;

  const validation = validateMascotVoiceApproval({
    ownerId: verifiedOwnerId,
    targetMascot: params.targetMascot,
    auditionProvider: String(auditionRow.provider ?? ""),
    candidateVoiceId: params.candidateVoiceId,
    candidateModelId: params.candidateModelId,
    isMockSample: Boolean(auditionRow.is_mock_preview),
    storageBucket: String(auditionRow.storage_bucket ?? ""),
    storagePath,
    storageFileVerified,
    audioAccessedServerVerified: Boolean(auditionRow.audio_accessed_at),
    playbackCompletedServerVerified: Boolean(
      auditionRow.playback_completed_at && auditionRow.listened_at
    ),
    completedPlaybackSessionVerified,
    ownerExplicitlyApproved: params.ownerExplicitlyApproved,
    existingBible: freshExistingBible,
    existingNpcAssignments: freshActiveNpcs,
    approvedSpeed: requestedOrDerivedSpeed,
  });

  const mascotSpec = OFFICIAL_MASCOTS.find((m) => m.slug === params.targetMascot);
  if (!mascotSpec) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Unknown official mascot '${params.targetMascot}'.`,
    });
  }

  const { data: dbChar, error: charErr } = await admin
    .from("characters")
    .select("id")
    .eq("user_id", verifiedOwnerId)
    .eq("slug", params.targetMascot)
    .eq("is_official_mascot", true)
    .maybeSingle();

  if (charErr || !dbChar?.id) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message:
        "Official mascot character record is missing in Supabase. Ensure Phase 1 & Phase 2 SQL migrations are applied.",
    });
  }

  const nowIso = new Date().toISOString();
  const baseEntry = snapshot.mascotBible.find(
    (e) => e.characterSlug === params.targetMascot
  )!;

  // Full-Row Voice Version Protection across all languages (never hardcode language='id'):
  // Never overwrite or delete an existing locked/approved row; always insert a brand-new monotonic version.
  const { data: latestExisting } = await admin
    .from("voice_profiles")
    .select("id, version, is_locked, approved_status, language")
    .eq("user_id", verifiedOwnerId)
    .eq("character_id", dbChar.id)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();

  const existingIsImmutable = Boolean(
    latestExisting &&
      (latestExisting.is_locked || latestExisting.approved_status === "approved")
  );
  const targetVersion = existingIsImmutable
    ? Math.max(validation.nextVersion, toNumber(latestExisting?.version, 1) + 1)
    : Math.max(1, toNumber(latestExisting?.version, 1));

  const auditionLanguage: "id" | "en" = auditionRow.language === "en" ? "en" : "id";
  const persistedPersonalityProfile = {
    ...baseEntry.personalityProfile,
    approvedSpeed: validation.approvedSpeed,
  };

  const profilePayload = {
    user_id: verifiedOwnerId,
    character_id: dbChar.id,
    character_name: mascotSpec.name,
    version: targetVersion,
    is_locked: true,
    provider: "kiosapi_id",
    model_id: validation.modelId,
    provider_voice_id: validation.voiceId,
    approved_status: "approved",
    personality_profile: persistedPersonalityProfile,
    is_recurring_npc: false,
    language: auditionLanguage,
    pitch: mascotSpec.voiceBaseline.pitch,
    timbre: mascotSpec.voiceBaseline.timbre,
    resonance: mascotSpec.voiceBaseline.resonance,
    articulation: mascotSpec.voiceBaseline.articulation,
    tempo: mascotSpec.voiceBaseline.tempo,
    intonation: mascotSpec.voiceBaseline.intonation,
    characteristics: mascotSpec.voiceBaseline.characteristics,
    laugh_style: mascotSpec.voiceBaseline.laughStyle,
    cry_style: mascotSpec.voiceBaseline.cryStyle,
    shout_style: mascotSpec.voiceBaseline.shoutStyle,
    whisper_style: mascotSpec.voiceBaseline.whisperStyle,
    approved_at: nowIso,
  };

  const writeRes =
    latestExisting && !existingIsImmutable
      ? await admin
          .from("voice_profiles")
          .update(profilePayload)
          .eq("id", latestExisting.id)
          .eq("user_id", verifiedOwnerId)
          .eq("is_locked", false)
      : await admin.from("voice_profiles").insert(profilePayload);

  if (writeRes.error) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to lock Voice Identity Bible entry: ${writeRes.error.message}`,
    });
  }

  await admin
    .from("voice_auditions")
    .update({
      owner_decision: "approved",
      decided_at: nowIso,
    })
    .eq("id", params.auditionId)
    .eq("user_id", verifiedOwnerId);

  const newHistoryItem: VoiceIdentityVersionHistoryItem = {
    version: targetVersion,
    voiceId: validation.voiceId,
    modelId: validation.modelId,
    language: auditionLanguage,
    approvedSpeed: validation.approvedSpeed,
    approvedStatus: "approved",
    isLocked: true,
    approvedAt: nowIso,
  };
  const updatedHistory = [
    newHistoryItem,
    ...(baseEntry.versionHistory ?? []).filter((h) => h.version !== targetVersion),
  ];

  return {
    entry: {
      ...baseEntry,
      modelId: validation.modelId,
      approvedVoiceId: validation.voiceId,
      voiceVersion: targetVersion,
      approvedStatus: "approved",
      isLocked: true,
      approvedAt: nowIso,
      approvedSpeed: validation.approvedSpeed,
      baselineSpeed: validation.approvedSpeed,
      versionHistory: updatedHistory,
      bilingualStatus: computeMascotBilingualAuditionStatus({
        characterSlug: params.targetMascot,
        approvedVoiceId: validation.voiceId,
        isLocked: true,
        auditions: snapshot.auditions,
      }),
      personalityProfile: persistedPersonalityProfile,
    },
    persistedToDb: true,
  };
}

export async function createAndPersistNpcVoiceAssignment(
  verifiedOwnerId: string,
  input: CreateNpcVoiceAssignmentInput
): Promise<{
  assignment: NpcVoiceAssignmentRecord;
  persistedToDb: boolean;
}> {
  assertNoClientUserIdOverride(input);

  const snapshot = await loadVoiceStudioState(verifiedOwnerId);
  const lockedMainVoiceIds = snapshot.mascotBible
    .filter((entry) => entry.isLocked && entry.approvedVoiceId)
    .map((entry) => entry.approvedVoiceId as KiosApiIdIndonesianVoiceId);

  const validated = validateNpcVoiceAssignment(input, lockedMainVoiceIds);
  const admin = createSupabaseAdminClient();

  let persistedId = crypto.randomUUID();
  let persistedToDb = false;

  if (admin) {
    const { data, error } = await admin
      .from("npc_voice_assignments")
      .insert({
        user_id: verifiedOwnerId,
        series_id: validated.seriesId,
        npc_name: validated.npcName,
        npc_role: validated.npcRole,
        is_recurring: validated.isRecurring,
        provider: "kiosapi_id",
        model_id: validated.modelId,
        voice_id: validated.voiceId,
        language: validated.language,
        emotion_notes: validated.emotionNotes,
        first_episode_number: validated.firstEpisodeNumber,
        last_episode_number: validated.lastEpisodeNumber,
        is_active: true,
      })
      .select("id")
      .single();

    if (!error && data?.id) {
      persistedId = data.id;
      persistedToDb = true;
    }
  }

  return {
    assignment: {
      id: persistedId,
      seriesId: validated.seriesId,
      npcName: validated.npcName,
      npcRole: validated.npcRole,
      isRecurring: validated.isRecurring,
      provider: "kiosapi_id",
      modelId: validated.modelId,
      voiceId: validated.voiceId,
      language: validated.language,
      emotionNotes: validated.emotionNotes,
      firstEpisodeNumber: validated.firstEpisodeNumber,
      lastEpisodeNumber: validated.lastEpisodeNumber,
      isActive: true,
    },
    persistedToDb,
  };
}

export async function removeNpcVoiceAssignment(
  verifiedOwnerId: string,
  assignmentId: string
): Promise<{ deleted: boolean }> {
  const admin = createSupabaseAdminClient();
  if (!admin) return { deleted: false };

  const { error } = await admin
    .from("npc_voice_assignments")
    .delete()
    .eq("id", assignmentId)
    .eq("user_id", verifiedOwnerId);

  return { deleted: !error };
}
