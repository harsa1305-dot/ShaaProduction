import { OFFICIAL_MASCOTS, type MascotSlug } from "@/lib/mascots/official-mascots";
import {
  KIOSAPI_ID_TTS_IDR_PER_1K_CHARS,
  ProviderError,
  recordCostEntry,
  recordProviderLog,
  type KiosApiIdIndonesianVoiceId,
  type KiosApiIdTtsModelId,
} from "@/lib/providers";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { checkSupabaseInfrastructure } from "@/lib/supabase/studio-service";
import {
  isVerifiedIndonesianVoiceId,
  PAID_VOICE_GENERATION_ENABLED,
  type AuditionEvaluationScores,
} from "./presets";
import {
  auditionEvaluationSchema,
  buildInitialMascotVoiceBible,
  executeVoiceAudition,
  validateAndComputeAuditionEvaluation,
  validateMascotVoiceApproval,
  validateNpcVoiceAssignment,
  VOICE_AUDIO_STORAGE_BUCKET,
  type AuditionSampleRecord,
  type CreateNpcVoiceAssignmentInput,
  type NpcVoiceAssignmentRecord,
  type RunAuditionInput,
  type VoiceIdentityBibleEntry,
} from "./voice-service";

export interface AuditionSampleWithUrl extends AuditionSampleRecord {
  /** Short-lived 1-hour signed URL from private Supabase Storage bucket `audio` (when uploaded). */
  signedAudioUrl: string | null;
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
  totalAuditionEstimatedCostIdr: number;
  totalAuditionActualCostIdr: number;
}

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

/**
 * Loads the complete owner-scoped Voice Audition Studio state from Supabase (RLS enforced).
 * Gracefully degrades to clean unlocked defaults when Phase 2 SQL migration has not yet been applied.
 */
export async function loadVoiceStudioState(ownerId: string): Promise<VoiceStudioSnapshot> {
  const initialBible = buildInitialMascotVoiceBible();
  const [supabase, infra] = await Promise.all([
    createSupabaseServerClient(),
    checkSupabaseInfrastructure(),
  ]);

  const audioBucketReady = infra.existingBuckets.includes(VOICE_AUDIO_STORAGE_BUCKET);

  if (!supabase) {
    return {
      paidVoiceGenerationEnabled: PAID_VOICE_GENERATION_ENABLED,
      voiceTablesReady: false,
      audioBucketReady,
      mascotBible: initialBible,
      auditions: [],
      npcAssignments: [],
      totalAuditionEstimatedCostIdr: 0,
      totalAuditionActualCostIdr: 0,
    };
  }

  const [auditionsRes, npcsRes, mascotsRes] = await Promise.all([
    supabase
      .from("voice_auditions")
      .select("*")
      .eq("user_id", ownerId)
      .order("created_at", { ascending: false })
      .limit(60),
    supabase
      .from("npc_voice_assignments")
      .select("*")
      .eq("user_id", ownerId)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("characters")
      .select("id, slug, name")
      .eq("user_id", ownerId)
      .eq("is_official_mascot", true),
  ]);

  const voiceTablesReady = !auditionsRes.error && !npcsRes.error;

  // Build Mascot Voice Identity Bible safely — NEVER auto-locked unless verified & approved in DB
  const mascotBible: VoiceIdentityBibleEntry[] = initialBible.map((entry) => ({
    ...entry,
  }));

  if (!mascotsRes.error && mascotsRes.data && mascotsRes.data.length > 0) {
    const charIds = mascotsRes.data.map((c) => c.id);
    const { data: profiles } = await supabase
      .from("voice_profiles")
      .select("*")
      .eq("user_id", ownerId)
      .in("character_id", charIds)
      .eq("language", "id")
      .order("version", { ascending: false });

    if (profiles && profiles.length > 0) {
      for (const entry of mascotBible) {
        const dbChar = mascotsRes.data.find((c) => c.slug === entry.characterSlug);
        if (!dbChar) continue;
        const latestProfile = profiles.find((p) => p.character_id === dbChar.id);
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
          (approvedStatusRaw === "approved" ||
            (approvedStatusRaw === undefined && Boolean(latestProfile.approved_at)));

        entry.voiceVersion = Math.max(1, toNumber(latestProfile.version, 1));
        entry.modelId = asModelId(latestProfile.model_id);

        if (explicitlyLockedAndApproved && rawVoiceId && isVerifiedIndonesianVoiceId(rawVoiceId)) {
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
    }
  }

  // Hydrate audition samples with short-lived 1-hour signed URLs from private `audio` bucket
  const auditions: AuditionSampleWithUrl[] = [];
  if (!auditionsRes.error && Array.isArray(auditionsRes.data)) {
    for (const row of auditionsRes.data) {
      const voiceIdStr = String(row.voice_id ?? "");
      if (!isVerifiedIndonesianVoiceId(voiceIdStr)) continue;

      let signedAudioUrl: string | null = null;
      const bucket = String(row.storage_bucket || VOICE_AUDIO_STORAGE_BUCKET);
      const storagePath = typeof row.storage_path === "string" ? row.storage_path : "";

      if (storagePath && audioBucketReady) {
        const { data: signed } = await supabase.storage
          .from(bucket)
          .createSignedUrl(storagePath, 3600);
        signedAudioUrl = signed?.signedUrl ?? null;
      }

      const rawScores =
        row.evaluation_scores && typeof row.evaluation_scores === "object"
          ? (row.evaluation_scores as AuditionEvaluationScores)
          : {};

      auditions.push({
        id: String(row.id),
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
        listenedAt: typeof row.listened_at === "string" ? row.listened_at : null,
        ownerDecision: asDecision(row.owner_decision),
        createdAt:
          typeof row.created_at === "string"
            ? row.created_at
            : new Date().toISOString(),
        signedAudioUrl,
      });
    }
  }

  // Hydrate NPC voice assignments
  const npcAssignments: NpcVoiceAssignmentRecord[] = [];
  if (!npcsRes.error && Array.isArray(npcsRes.data)) {
    for (const row of npcsRes.data) {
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
  }

  const totalAuditionEstimatedCostIdr =
    Math.round(auditions.reduce((sum, a) => sum + a.estimatedCostIdr, 0) * 100) / 100;
  const totalAuditionActualCostIdr =
    Math.round(auditions.reduce((sum, a) => sum + a.actualCostIdr, 0) * 100) / 100;

  return {
    paidVoiceGenerationEnabled: PAID_VOICE_GENERATION_ENABLED,
    voiceTablesReady,
    audioBucketReady,
    mascotBible,
    auditions,
    npcAssignments,
    totalAuditionEstimatedCostIdr,
    totalAuditionActualCostIdr,
  };
}

/**
 * Executes a voice audition sample, uploads bytes into private Supabase Storage bucket `audio`,
 * persists audition metadata & IDR cost tracking, and returns a signed or inline preview URL.
 *
 * Strictly enforces PAID_VOICE_GENERATION_ENABLED === false during Phase 2.
 */
export async function runAndPersistVoiceAudition(
  ownerId: string,
  input: RunAuditionInput
): Promise<{
  audition: AuditionSampleWithUrl;
  persistedToDb: boolean;
  uploadedToPrivateStorage: boolean;
}> {
  const supabase = await createSupabaseServerClient();
  let uploadedToPrivateStorage = false;

  const { record, audioBytes } = await executeVoiceAudition(ownerId, input, {
    allowPaidLiveGeneration: PAID_VOICE_GENERATION_ENABLED,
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
  let signedAudioUrl: string | null = null;
  let persistedId = record.id;

  if (supabase) {
    if (uploadedToPrivateStorage) {
      const { data: signed } = await supabase.storage
        .from(record.storageBucket)
        .createSignedUrl(record.storagePath, 3600);
      signedAudioUrl = signed?.signedUrl ?? null;
    }

    // Resolve official mascot character_id if present
    let characterId: string | null = null;
    const { data: mascotRow } = await supabase
      .from("characters")
      .select("id")
      .eq("user_id", ownerId)
      .eq("slug", record.characterSlug)
      .eq("is_official_mascot", true)
      .maybeSingle();
    if (mascotRow?.id) {
      characterId = mascotRow.id;
    }

    const { data: inserted, error: insertErr } = await supabase
      .from("voice_auditions")
      .insert({
        id: record.id,
        user_id: ownerId,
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
        listened_at: record.listenedAt,
        owner_decision: record.ownerDecision,
      })
      .select("id")
      .single();

    if (!insertErr && inserted?.id) {
      persistedToDb = true;
      persistedId = inserted.id;
    }

    // Record transparent cost tracking entry in IDR (actual = 0 for mock preview)
    await recordCostEntry({
      userId: ownerId,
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
        userId: ownerId,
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

  // Provide inline data URL fallback strictly for zero-cost mock previews when Storage isn't migrated yet
  const audioDataUrl =
    !signedAudioUrl && record.isMockPreview
      ? `data:${record.contentType};base64,${Buffer.from(audioBytes).toString("base64")}`
      : null;

  return {
    audition: {
      ...record,
      id: persistedId,
      signedAudioUrl,
      audioDataUrl,
    },
    persistedToDb,
    uploadedToPrivateStorage,
  };
}

/**
 * Persists 7-criteria evaluation ratings, notes, listened status, and shortlist/reject decision.
 */
export async function saveAuditionEvaluation(
  ownerId: string,
  auditionId: string,
  input: {
    scores: Record<string, number>;
    notes?: string;
    decision?: "pending" | "shortlisted" | "rejected";
    listened?: boolean;
  }
) {
  const parsed = auditionEvaluationSchema.parse(input);
  const evaluated = validateAndComputeAuditionEvaluation(parsed);
  const supabase = await createSupabaseServerClient();

  let persistedToDb = false;
  if (supabase) {
    const { error } = await supabase
      .from("voice_auditions")
      .update({
        evaluation_scores: evaluated.evaluationScores,
        overall_score: evaluated.overallScore,
        evaluation_notes: evaluated.evaluationNotes,
        listened_at: evaluated.listenedAt,
        owner_decision: evaluated.ownerDecision,
        decided_at:
          evaluated.ownerDecision !== "pending" ? new Date().toISOString() : null,
      })
      .eq("id", auditionId)
      .eq("user_id", ownerId);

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
 * Server-verifies directly from the persisted `voice_auditions` table that the sample
 * is NOT a mock preview and HAS been listened to by the owner.
 */
export async function approveMascotVoiceInBible(
  ownerId: string,
  params: {
    targetMascot: MascotSlug;
    auditionId: string;
    candidateVoiceId: string;
    candidateModelId: KiosApiIdTtsModelId;
    ownerExplicitlyApproved: boolean;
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

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server client is not configured.",
    });
  }

  // Server-side verification against persisted audition sample (cannot be spoofed by client)
  const { data: auditionRow, error: auditionErr } = await supabase
    .from("voice_auditions")
    .select("*")
    .eq("id", params.auditionId)
    .eq("user_id", ownerId)
    .maybeSingle();

  if (auditionErr || !auditionRow) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Persisted live audition sample not found. Run and listen to a live Kiosapi.id MP3 audition before locking Voice ID.",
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

  const snapshot = await loadVoiceStudioState(ownerId);
  const validation = validateMascotVoiceApproval({
    targetMascot: params.targetMascot,
    candidateVoiceId: params.candidateVoiceId,
    candidateModelId: params.candidateModelId,
    isMockSample: Boolean(auditionRow.is_mock_preview),
    ownerListened: Boolean(auditionRow.listened_at),
    ownerExplicitlyApproved: params.ownerExplicitlyApproved,
    existingBible: snapshot.mascotBible,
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

  const { data: dbChar, error: charErr } = await supabase
    .from("characters")
    .select("id")
    .eq("user_id", ownerId)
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

  // Voice Version Protection: insert new version rather than mutating/erasing older locked versions
  const { error: upsertErr } = await supabase.from("voice_profiles").upsert(
    {
      user_id: ownerId,
      character_id: dbChar.id,
      character_name: mascotSpec.name,
      version: validation.nextVersion,
      is_locked: true,
      provider: "kiosapi_id",
      model_id: validation.modelId,
      provider_voice_id: validation.voiceId,
      approved_status: "approved",
      personality_profile: baseEntry.personalityProfile,
      is_recurring_npc: false,
      language: "id",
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
    },
    { onConflict: "character_id,version,language" }
  );

  if (upsertErr) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to lock Voice Identity Bible entry: ${upsertErr.message}`,
    });
  }

  await supabase
    .from("voice_auditions")
    .update({
      owner_decision: "approved",
      decided_at: nowIso,
    })
    .eq("id", params.auditionId)
    .eq("user_id", ownerId);

  return {
    entry: {
      ...baseEntry,
      modelId: validation.modelId,
      approvedVoiceId: validation.voiceId,
      voiceVersion: validation.nextVersion,
      approvedStatus: "approved",
      isLocked: true,
      approvedAt: nowIso,
    },
    persistedToDb: true,
  };
}

/**
 * Validates and saves a cross-episode NPC voice assignment, ensuring NPCs never collide
 * with locked official mascot Voice IDs.
 */
export async function createAndPersistNpcVoiceAssignment(
  ownerId: string,
  input: CreateNpcVoiceAssignmentInput
): Promise<{
  assignment: NpcVoiceAssignmentRecord;
  persistedToDb: boolean;
}> {
  const snapshot = await loadVoiceStudioState(ownerId);
  const lockedMainVoiceIds = snapshot.mascotBible
    .filter((entry) => entry.isLocked && entry.approvedVoiceId)
    .map((entry) => entry.approvedVoiceId as KiosApiIdIndonesianVoiceId);

  const validated = validateNpcVoiceAssignment(input, lockedMainVoiceIds);
  const supabase = await createSupabaseServerClient();

  let persistedId = crypto.randomUUID();
  let persistedToDb = false;

  if (supabase) {
    const { data, error } = await supabase
      .from("npc_voice_assignments")
      .insert({
        user_id: ownerId,
        series_id: validated.seriesId,
        npc_name: validated.npcName,
        npc_role: validated.npcRole,
        is_recurring: validated.isRecurring,
        provider: "kiosapi_id",
        model_id: validated.modelId,
        voice_id: validated.voiceId,
        language: "id",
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
      language: "id",
      emotionNotes: validated.emotionNotes,
      firstEpisodeNumber: validated.firstEpisodeNumber,
      lastEpisodeNumber: validated.lastEpisodeNumber,
      isActive: true,
    },
    persistedToDb,
  };
}

export async function removeNpcVoiceAssignment(
  ownerId: string,
  assignmentId: string
): Promise<{ deleted: boolean }> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return { deleted: false };

  const { error } = await supabase
    .from("npc_voice_assignments")
    .delete()
    .eq("id", assignmentId)
    .eq("user_id", ownerId);

  return { deleted: !error };
}
