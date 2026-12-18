import type { SupabaseClient } from "@supabase/supabase-js";
import { sanitizeSecrets } from "@/lib/env";
import { isOfficialMascotSlug } from "@/lib/mascots/character-identity-bible";
import {
  assertSafeStoragePath,
  SupabaseProductionStorage,
  type ProductionStoragePort,
} from "@/lib/production/storage-service";
import {
  normalizeKiosApiIdTtsModelId,
  PRIMARY_TTS_MODEL_ID,
  ProviderError,
  type KiosApiIdIndonesianVoiceId,
  type KiosApiIdTtsModelId,
} from "@/lib/providers";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import type { AssemblyAudioPathPayload } from "@/lib/worker/types";
import type { AudioTakeRecord, AudioTakeStore } from "./audio-take-service";
import {
  clampExpressiveSpeed,
  getCharacterBaselineSpeed,
  mapExpressiveCueToProviderAndMix,
} from "./expressive-cues";
import { toBcp47SpokenLanguage, toShortLanguageCode } from "./localization";
import { resolvePersonaVoiceForModel } from "./manual-selection";
import { isVerifiedIndonesianVoiceId } from "./presets";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(value: string | null | undefined): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

function asFiniteNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asTtsModelId(value: unknown): KiosApiIdTtsModelId {
  return normalizeKiosApiIdTtsModelId(value, PRIMARY_TTS_MODEL_ID);
}

function hydrateAudioTakeRow(row: Record<string, unknown>): AudioTakeRecord | null {
  const meta =
    row.metadata && typeof row.metadata === "object"
      ? (row.metadata as Record<string, unknown>)
      : {};

  // Hard security boundary: never hydrate a mock preview row as a production audio take
  if (meta.isMockPreview === true || meta.provider === "mock_preview") {
    return null;
  }

  const rawVoiceId = typeof meta.voiceId === "string" ? meta.voiceId.trim() : "";
  if (!isVerifiedIndonesianVoiceId(rawVoiceId)) {
    return null;
  }

  const language = toShortLanguageCode(row.language === "en" ? "en" : "id");
  const spokenLanguageCode = toBcp47SpokenLanguage(language);
  const durationSeconds = Math.max(0, asFiniteNumber(row.duration_seconds, 0));
  const durationMs = Math.max(
    0,
    Math.round(asFiniteNumber(meta.durationMs, durationSeconds * 1000))
  );
  const sampleRateHz =
    row.sample_rate_hz !== null && row.sample_rate_hz !== undefined
      ? Math.max(8000, Math.round(asFiniteNumber(row.sample_rate_hz, 44100)))
      : null;

  const expressive =
    meta.expressive && typeof meta.expressive === "object"
      ? (meta.expressive as AudioTakeRecord["expressive"])
      : mapExpressiveCueToProviderAndMix({});

  const lipSync =
    meta.lipSync && typeof meta.lipSync === "object"
      ? (meta.lipSync as AudioTakeRecord["lipSync"])
      : {
          source: "unavailable" as const,
          sourceAudioAssetId: String(row.storage_path ?? ""),
          audioLanguage: spokenLanguageCode,
          visemeTimestamps: [],
          derivedFromOriginalScript: false as const,
          derivedFromReferenceSample: false as const,
          status: "data_unavailable" as const,
          note: "Compressed MP3 voice track — acoustic viseme extraction requires PCM WAV decoding.",
          extractionMethod: "unavailable_compressed_format" as const,
          measuredDurationMs: durationMs,
          frameCount: 0,
        };

  return {
    id: String(row.id),
    userId: String(row.user_id),
    projectId: String(row.project_id),
    episodeId: typeof row.episode_id === "string" ? row.episode_id : null,
    sceneId: typeof row.scene_id === "string" ? row.scene_id : null,
    productionRunId:
      typeof meta.productionRunId === "string" && meta.productionRunId.trim()
        ? meta.productionRunId.trim()
        : null,
    provider: meta.provider === "kiosapi" ? "kiosapi" : "kiosapi_id",
    dialogueLineId: String(row.dialogue_line_id ?? meta.dialogueLineId ?? ""),
    characterSlug: String(row.speaker_slug ?? meta.characterSlug ?? ""),
    voiceProfileId: typeof row.voice_profile_id === "string" ? row.voice_profile_id : null,
    voiceProfileVersion:
      meta.voiceProfileVersion !== null && meta.voiceProfileVersion !== undefined
        ? Math.max(1, Math.round(asFiniteNumber(meta.voiceProfileVersion, 1)))
        : null,
    voiceId: rawVoiceId,
    lockedBibleVoiceId:
      typeof meta.lockedBibleVoiceId === "string" && meta.lockedBibleVoiceId.trim()
        ? meta.lockedBibleVoiceId.trim()
        : rawVoiceId,
    voiceMappingMode:
      meta.voiceMappingMode === "provider_mapped_grok"
        ? "provider_mapped_grok"
        : "direct_locked",
    modelId: asTtsModelId(meta.modelId),
    language,
    spokenLanguageCode,
    takeVersion: Math.max(1, Math.round(asFiniteNumber(meta.takeVersion, 1))),
    isActiveTake: meta.isActiveTake !== false,
    supersedesAssetId:
      typeof meta.supersedesAssetId === "string" ? meta.supersedesAssetId : null,
    idempotencyHash: typeof meta.idempotencyHash === "string" ? meta.idempotencyHash : "",
    contentSha256: typeof meta.contentSha256 === "string" ? meta.contentSha256 : "",
    storageBucket: "audio",
    storagePath: String(row.storage_path ?? ""),
    contentType:
      typeof meta.contentType === "string" ? meta.contentType : "audio/mpeg",
    durationSeconds,
    durationMs,
    sampleRateHz,
    startOffsetSeconds: Math.max(0, asFiniteNumber(meta.startOffsetSeconds, 0)),
    offsetMs: Math.round(asFiniteNumber(row.offset_ms, 0)),
    volumeGain: Math.max(0, Math.min(2, asFiniteNumber(row.volume_gain, 1))),
    isMockPreview: false,
    estimatedCostIdr: Math.max(0, asFiniteNumber(meta.estimatedCostIdr, 0)),
    actualCostIdr: Math.max(0, asFiniteNumber(meta.actualCostIdr, 0)),
    remainingBalanceIdr:
      meta.remainingBalanceIdr !== null && meta.remainingBalanceIdr !== undefined
        ? asFiniteNumber(meta.remainingBalanceIdr, 0)
        : null,
    costHeaderVerified: meta.costHeaderVerified === true,
    expressive,
    lipSync,
    createdAt:
      typeof row.created_at === "string" ? row.created_at : new Date().toISOString(),
  };
}

export interface SupabaseAudioTakeStoreDeps {
  adminClient?: SupabaseClient | null;
  storage?: ProductionStoragePort;
}

/**
 * Production server-only `AudioTakeStore` backed by private Supabase Storage (`audio` bucket),
 * `public.audio_assets`, and idempotent `public.cost_records` (strictly `service_role` after
 * route-level `requireVerifiedOwnerApi()` verification).
 *
 * Hard Security Guarantees:
 *   - Strictly rejects `isMockPreview === true` so mock/test audio can NEVER impersonate
 *     approved real voice tracks in `public.audio_assets` or private Storage.
 *   - Strictly validates owner-scoped private Storage paths (`{ownerId}/...`) via `assertSafeStoragePath`.
 *   - Append-only take history: deactivates previous takes via `metadata.isActiveTake = false`
 *     without ever deleting prior takes or overwriting Storage objects.
 *   - Compatible out-of-the-box with `POST /api/production/assemble` and `scripts/ffmpeg-worker.mjs`.
 */
export class SupabaseAudioTakeStore implements AudioTakeStore {
  private readonly injectedAdmin?: SupabaseClient | null;
  private readonly storage: ProductionStoragePort;

  constructor(deps: SupabaseAudioTakeStoreDeps = {}) {
    this.injectedAdmin = deps.adminClient;
    this.storage = deps.storage ?? new SupabaseProductionStorage();
  }

  private requireAdmin(): SupabaseClient {
    const admin =
      this.injectedAdmin !== undefined ? this.injectedAdmin : createSupabaseAdminClient();
    if (!admin) {
      throw new ProviderError({
        provider: "supabase",
        code: "CONFIG_ERROR",
        retryable: false,
        message: "Supabase server admin client is not configured for production TTS storage.",
      });
    }
    return admin;
  }

  async findByIdempotencyHash(
    userId: string,
    idempotencyHash: string
  ): Promise<AudioTakeRecord | null> {
    if (!isValidUuid(userId) || !idempotencyHash.trim()) return null;
    const admin = this.requireAdmin();

    const { data, error } = await admin
      .from("audio_assets")
      .select(
        "id, user_id, project_id, episode_id, scene_id, asset_type, storage_bucket, storage_path, language, duration_seconds, sample_rate_hz, voice_profile_id, speaker_slug, dialogue_line_id, offset_ms, volume_gain, target_lufs, metadata, created_at"
      )
      .eq("user_id", userId)
      .eq("asset_type", "voice_track")
      .eq("metadata->>idempotencyHash", idempotencyHash.trim())
      .order("created_at", { ascending: false })
      .limit(5);

    if (error || !Array.isArray(data) || data.length === 0) {
      return null;
    }

    for (const raw of data as Array<Record<string, unknown>>) {
      const hydrated = hydrateAudioTakeRow(raw);
      if (!hydrated) continue;

      // Verify private Storage object is owner-scoped and actually present before cache hit
      try {
        assertSafeStoragePath(userId, hydrated.storagePath);
        const exists = await this.storage.exists({
          ownerId: userId,
          bucket: "audio",
          path: hydrated.storagePath,
        });
        if (!exists) continue;
        return hydrated;
      } catch {
        continue;
      }
    }

    return null;
  }

  async listTakesForCue(
    userId: string,
    projectId: string,
    dialogueLineId: string
  ): Promise<AudioTakeRecord[]> {
    if (!isValidUuid(userId) || !isValidUuid(projectId) || !dialogueLineId.trim()) {
      return [];
    }
    const admin = this.requireAdmin();

    const { data, error } = await admin
      .from("audio_assets")
      .select(
        "id, user_id, project_id, episode_id, scene_id, asset_type, storage_bucket, storage_path, language, duration_seconds, sample_rate_hz, voice_profile_id, speaker_slug, dialogue_line_id, offset_ms, volume_gain, target_lufs, metadata, created_at"
      )
      .eq("user_id", userId)
      .eq("project_id", projectId)
      .eq("asset_type", "voice_track")
      .eq("dialogue_line_id", dialogueLineId)
      .order("created_at", { ascending: true })
      .limit(50);

    if (error || !Array.isArray(data)) return [];

    return (data as Array<Record<string, unknown>>)
      .map(hydrateAudioTakeRow)
      .filter((t): t is AudioTakeRecord => t !== null)
      .sort((a, b) => a.takeVersion - b.takeVersion);
  }

  async appendTake(
    take: Omit<AudioTakeRecord, "id" | "createdAt">,
    audioBytes: Uint8Array
  ): Promise<AudioTakeRecord> {
    if (take.isMockPreview) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "VALIDATION_ERROR",
        retryable: false,
        message:
          "Security boundary violation: mock or unit-test preview audio cannot be stored as approved production audio in public.audio_assets.",
      });
    }

    if (!isValidUuid(take.userId) || !isValidUuid(take.projectId)) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "Valid owner userId and projectId UUIDs are required.",
      });
    }

    if (!isVerifiedIndonesianVoiceId(take.voiceId)) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Unverified Kiosapi.id preset voice_id '${take.voiceId}'.`,
      });
    }

    if (!audioBytes || audioBytes.byteLength === 0) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "Cannot persist empty audio bytes to private Storage.",
      });
    }

    const safePath = assertSafeStoragePath(take.userId, take.storagePath);
    const admin = this.requireAdmin();

    // 1. Upload immutable audio bytes to private `audio` bucket (`upsert: false` prevents overwriting prior takes)
    await this.storage.upload({
      ownerId: take.userId,
      bucket: "audio",
      path: safePath,
      bytes: audioBytes,
      contentType: take.contentType,
      upsert: false,
    });

    // 2. Mark previous takes for this cue inactive without deleting or mutating prior audio files
    const { data: priorRows } = await admin
      .from("audio_assets")
      .select("id, metadata")
      .eq("user_id", take.userId)
      .eq("project_id", take.projectId)
      .eq("asset_type", "voice_track")
      .eq("dialogue_line_id", take.dialogueLineId)
      .limit(50);

    if (Array.isArray(priorRows)) {
      for (const prior of priorRows as Array<{ id: unknown; metadata: unknown }>) {
        const prevMeta =
          prior.metadata && typeof prior.metadata === "object"
            ? (prior.metadata as Record<string, unknown>)
            : {};
        if (prevMeta.isActiveTake === false) continue;
        await admin
          .from("audio_assets")
          .update({
            metadata: { ...prevMeta, isActiveTake: false },
          })
          .eq("id", String(prior.id))
          .eq("user_id", take.userId);
      }
    }

    // 3. Insert new FFmpeg-Worker-compatible `voice_track` row in `public.audio_assets`
    const volumeGain = Math.max(0, Math.min(2, Number((take.volumeGain ?? 1).toFixed(3))));
    const offsetMs = Math.round(take.offsetMs ?? 0);
    const startOffsetSeconds = Math.max(0, take.startOffsetSeconds ?? 0);
    const metadataPayload: Record<string, unknown> = {
      trackKind: "voice",
      isActiveTake: true,
      muted: false,
      isMockPreview: false,
      provider: take.provider ?? "kiosapi_id",
      modelId: take.modelId,
      voiceId: take.voiceId,
      lockedBibleVoiceId: take.lockedBibleVoiceId ?? take.voiceId,
      voiceMappingMode: take.voiceMappingMode ?? "direct_locked",
      voiceProfileId: take.voiceProfileId ?? null,
      voiceProfileVersion: take.voiceProfileVersion ?? null,
      characterSlug: take.characterSlug,
      dialogueLineId: take.dialogueLineId,
      productionRunId: take.productionRunId ?? null,
      generationStatus: "completed",
      spokenLanguageCode: take.spokenLanguageCode,
      takeVersion: take.takeVersion,
      supersedesAssetId: take.supersedesAssetId,
      idempotencyHash: take.idempotencyHash,
      contentSha256: take.contentSha256,
      contentType: take.contentType,
      durationMs: take.durationMs,
      startOffsetSeconds,
      fadeInSeconds: 0.03,
      fadeOutSeconds: 0.05,
      loop: false,
      estimatedCostIdr: take.estimatedCostIdr,
      actualCostIdr: take.actualCostIdr,
      remainingBalanceIdr: take.remainingBalanceIdr ?? null,
      costHeaderVerified: Boolean(take.costHeaderVerified),
      expressive: take.expressive,
      lipSync: take.lipSync,
    };

    const { data: inserted, error: insertErr } = await admin
      .from("audio_assets")
      .insert({
        user_id: take.userId,
        project_id: take.projectId,
        episode_id: isValidUuid(take.episodeId) ? take.episodeId : null,
        scene_id: isValidUuid(take.sceneId) ? take.sceneId : null,
        asset_type: "voice_track",
        storage_bucket: "audio",
        storage_path: safePath,
        language: take.language,
        duration_seconds: Math.round(take.durationSeconds * 100) / 100,
        sample_rate_hz: take.sampleRateHz ?? 44100,
        voice_profile_id: isValidUuid(take.voiceProfileId) ? take.voiceProfileId : null,
        speaker_slug: take.characterSlug,
        dialogue_line_id: take.dialogueLineId,
        offset_ms: offsetMs,
        volume_gain: volumeGain,
        target_lufs: -14.0,
        metadata: metadataPayload,
      })
      .select("id, created_at")
      .single();

    if (insertErr || !inserted?.id) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to persist production voice audio_assets row: ${sanitizeSecrets(insertErr?.message ?? "No row returned")}`,
      });
    }

    return {
      ...take,
      id: String(inserted.id),
      storagePath: safePath,
      offsetMs,
      volumeGain,
      startOffsetSeconds,
      createdAt:
        typeof inserted.created_at === "string"
          ? inserted.created_at
          : new Date().toISOString(),
    };
  }

  async recordBillingOnce(params: {
    userId: string;
    projectId: string;
    episodeId: string | null;
    billingIdempotencyKey: string;
    modelId: KiosApiIdTtsModelId;
    inputChars: number;
    recordType: "estimate" | "actual";
    unitPriceIdr: number;
    totalCostIdr: number;
    metadata: Record<string, unknown>;
  }): Promise<{ inserted: boolean }> {
    if (!isValidUuid(params.userId) || !params.billingIdempotencyKey.trim()) {
      return { inserted: false };
    }
    const admin = this.requireAdmin();

    // Idempotency lookup before INSERT prevents duplicate IDR ledger rows even across concurrent retries
    const { data: existing } = await admin
      .from("cost_records")
      .select("id")
      .eq("user_id", params.userId)
      .eq("billing_idempotency_key", params.billingIdempotencyKey)
      .limit(1)
      .maybeSingle();

    if (existing?.id) {
      return { inserted: false };
    }

    const { error } = await admin.from("cost_records").insert({
      user_id: params.userId,
      project_id: isValidUuid(params.projectId) ? params.projectId : null,
      episode_id: isValidUuid(params.episodeId) ? params.episodeId : null,
      category: "voice_generation",
      record_type: params.recordType,
      provider: "kiosapi_id",
      model_id: params.modelId,
      units: Math.round((Math.max(0, params.inputChars) / 1000) * 10000) / 10000,
      unit_type: "1k_chars",
      unit_price_usd: 0,
      total_cost_usd: 0,
      currency: "IDR",
      input_chars: Math.max(0, Math.round(params.inputChars)),
      unit_price_idr: Math.max(0, params.unitPriceIdr),
      total_cost_idr: Math.max(0, params.totalCostIdr),
      billing_idempotency_key: params.billingIdempotencyKey,
      metadata: params.metadata,
    });

    if (error) {
      const pgCode = (error as { code?: string }).code;
      if (pgCode === "23505") {
        return { inserted: false };
      }
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to record voice billing cost_records row: ${sanitizeSecrets(error.message)}`,
      });
    }

    return { inserted: true };
  }
}

export interface ResolvedApprovedProductionVoice {
  speakerSlug: string;
  speakerName: string;
  isNpc: boolean;
  voiceProfileId: string | null;
  voiceProfileVersion: number;
  /** Outbound provider-supported Voice ID for the target model (`leo`/`ara`/`rex` for Grok; `Indonesian_*` for MiniMax). */
  voiceId: KiosApiIdIndonesianVoiceId;
  /** Preserved locked Voice ID stored in `public.voice_profiles` / `npc_voice_assignments` (never altered!). */
  lockedBibleVoiceId?: KiosApiIdIndonesianVoiceId;
  voiceMappingMode?: "direct_locked" | "provider_mapped_grok";
  modelId: KiosApiIdTtsModelId;
  approvedAt: string | null;
  /** Owner-approved speed stored in `voice_profiles.personality_profile.approvedSpeed` (null if not set). */
  approvedSpeed: number | null;
  /** Effective baseline speed (`approvedSpeed` if present, otherwise canonical mascot baseline). */
  baselineSpeed: number;
}

/**
 * Verifies owner-scoped project/episode/scene ownership and resolves the speaker's
 * owner-approved, locked Voice Identity Bible entry (`voice_profiles` for official mascots
 * Neoz/Vara/Yuji; `npc_voice_assignments` for recurring NPCs).
 *
 * Security Invariants:
 *   - NEVER auto-selects a fallback voice if the mascot has no approved & locked Voice Bible row.
 *   - NEVER permits silently overriding a locked Voice ID with a different `requestedVoiceId`.
 *   - Rejects NPC presets that collide with a locked mascot Voice ID.
 */
export async function resolveApprovedVoiceForProductionSynthesis(
  params: {
    ownerId: string;
    projectId: string;
    episodeId?: string | null;
    sceneId?: string | null;
    characterSlug: string;
    npcAssignmentId?: string | null;
    requestedVoiceId?: string | null;
    requestedModelId?: KiosApiIdTtsModelId | null;
  },
  deps: { adminClient?: SupabaseClient | null } = {}
): Promise<ResolvedApprovedProductionVoice> {
  const admin =
    deps.adminClient !== undefined ? deps.adminClient : createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  // 1. Verify owner owns projectId (and optional episodeId / sceneId)
  const { data: projectRow, error: projErr } = await admin
    .from("projects")
    .select("id")
    .eq("id", params.projectId)
    .eq("user_id", params.ownerId)
    .maybeSingle();

  if (projErr || !projectRow?.id) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      httpStatus: 404,
      retryable: false,
      message: `Project '${params.projectId}' was not found for the verified studio owner.`,
    });
  }

  if (params.episodeId) {
    const { data: epRow } = await admin
      .from("episodes")
      .select("id")
      .eq("id", params.episodeId)
      .eq("project_id", params.projectId)
      .eq("user_id", params.ownerId)
      .maybeSingle();
    if (!epRow?.id) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        httpStatus: 404,
        retryable: false,
        message: `Episode '${params.episodeId}' does not belong to project '${params.projectId}'.`,
      });
    }
  }

  if (params.sceneId) {
    const { data: sceneRow } = await admin
      .from("scenes")
      .select("id")
      .eq("id", params.sceneId)
      .eq("project_id", params.projectId)
      .eq("user_id", params.ownerId)
      .maybeSingle();
    if (!sceneRow?.id) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        httpStatus: 404,
        retryable: false,
        message: `Scene '${params.sceneId}' does not belong to project '${params.projectId}'.`,
      });
    }
  }

  const normalizedSlug = params.characterSlug.trim().toLowerCase();

  // 2. Official Mascot Path (Neoz / Vara / Yuji) — strictly requires locked & approved Voice Identity Bible row
  if (isOfficialMascotSlug(normalizedSlug)) {
    const { data: mascotRow } = await admin
      .from("characters")
      .select("id, name, slug")
      .eq("user_id", params.ownerId)
      .eq("slug", normalizedSlug)
      .eq("is_official_mascot", true)
      .maybeSingle();

    if (!mascotRow?.id) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "TASK_NOT_READY",
        retryable: false,
        message: `Official mascot '${normalizedSlug}' character profile is not bootstrapped in Supabase yet.`,
      });
    }

    const { data: profileRow } = await admin
      .from("voice_profiles")
      .select(
        "id, version, provider, model_id, provider_voice_id, is_locked, approved_status, approved_at, personality_profile"
      )
      .eq("user_id", params.ownerId)
      .eq("character_id", String(mascotRow.id))
      .eq("is_locked", true)
      .eq("approved_status", "approved")
      .eq("provider", "kiosapi_id")
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle();

    const lockedVoiceId =
      typeof profileRow?.provider_voice_id === "string"
        ? profileRow.provider_voice_id.trim()
        : "";

    if (
      !profileRow?.id ||
      !profileRow.approved_at ||
      !isVerifiedIndonesianVoiceId(lockedVoiceId)
    ) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "TASK_NOT_READY",
        retryable: false,
        message: `Voice Identity Bible untuk maskot '${String(mascotRow.name ?? normalizedSlug)}' belum disetujui dan dikunci oleh owner di Voice Audition Studio (/review). Tidak ada suara fallback otomatis.`,
      });
    }

    const targetModelId: KiosApiIdTtsModelId =
      params.requestedModelId ?? asTtsModelId(profileRow.model_id);
    const resolvedMapping = resolvePersonaVoiceForModel({
      characterSlug: normalizedSlug,
      characterName: String(mascotRow.name ?? normalizedSlug),
      lockedVoiceId,
      selectedProvider: "kiosapi_id",
      selectedModelId: targetModelId,
    });
    const effectiveVoiceId: KiosApiIdIndonesianVoiceId =
      resolvedMapping.compatible && resolvedMapping.effectiveVoiceId
        ? resolvedMapping.effectiveVoiceId
        : lockedVoiceId;
    const mappingMode: "direct_locked" | "provider_mapped_grok" =
      resolvedMapping.mappingMode === "provider_mapped_grok"
        ? "provider_mapped_grok"
        : "direct_locked";

    if (
      params.requestedVoiceId &&
      params.requestedVoiceId.trim() !== lockedVoiceId &&
      params.requestedVoiceId.trim() !== effectiveVoiceId
    ) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Voice ID Lock Violation for '${String(mascotRow.name ?? normalizedSlug)}': locked approved voice is '${lockedVoiceId}'${effectiveVoiceId !== lockedVoiceId ? ` (mapped to '${effectiveVoiceId}' for ${targetModelId})` : ""}, cannot override with '${params.requestedVoiceId}'.`,
      });
    }

    const rawPersonality =
      profileRow.personality_profile &&
      typeof profileRow.personality_profile === "object"
        ? (profileRow.personality_profile as Record<string, unknown>)
        : null;
    const rawApprovedSpeed =
      rawPersonality && typeof rawPersonality.approvedSpeed === "number"
        ? rawPersonality.approvedSpeed
        : null;
    const approvedSpeed =
      rawApprovedSpeed !== null && Number.isFinite(rawApprovedSpeed) && rawApprovedSpeed > 0
        ? clampExpressiveSpeed(rawApprovedSpeed)
        : null;
    const baselineSpeed = getCharacterBaselineSpeed(normalizedSlug, approvedSpeed);

    return {
      speakerSlug: normalizedSlug,
      speakerName: String(mascotRow.name ?? normalizedSlug),
      isNpc: false,
      voiceProfileId: String(profileRow.id),
      voiceProfileVersion: Math.max(1, Math.round(asFiniteNumber(profileRow.version, 1))),
      voiceId: effectiveVoiceId,
      lockedBibleVoiceId: lockedVoiceId,
      voiceMappingMode: mappingMode,
      modelId: targetModelId,
      approvedAt: typeof profileRow.approved_at === "string" ? profileRow.approved_at : null,
      approvedSpeed,
      baselineSpeed,
    };
  }

  // 3. Recurring NPC Path — requires active owner-scoped npc_voice_assignments row not colliding with locked mascots
  const { data: npcRows } = await admin
    .from("npc_voice_assignments")
    .select("id, npc_name, provider, model_id, voice_id, is_active")
    .eq("user_id", params.ownerId)
    .eq("is_active", true)
    .limit(100);

  const matchedNpc = (
    Array.isArray(npcRows) ? (npcRows as Array<Record<string, unknown>>) : []
  ).find((row) => {
    if (params.npcAssignmentId && String(row.id) === params.npcAssignmentId) {
      return true;
    }
    const nameSlug = String(row.npc_name ?? "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "_");
    return (
      nameSlug === normalizedSlug ||
      String(row.npc_name ?? "").trim().toLowerCase() === normalizedSlug
    );
  });

  const npcVoiceId =
    typeof matchedNpc?.voice_id === "string" ? matchedNpc.voice_id.trim() : "";

  if (
    !matchedNpc?.id ||
    matchedNpc.provider !== "kiosapi_id" ||
    !isVerifiedIndonesianVoiceId(npcVoiceId)
  ) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "TASK_NOT_READY",
      retryable: false,
      message: `NPC voice assignment untuk '${params.characterSlug}' belum terdaftar/aktif di Voice Audition Studio (/review).`,
    });
  }

  const npcTargetModelId: KiosApiIdTtsModelId =
    params.requestedModelId ?? asTtsModelId(matchedNpc.model_id);
  const npcResolved = resolvePersonaVoiceForModel({
    characterSlug: normalizedSlug,
    characterName: String(matchedNpc.npc_name ?? params.characterSlug),
    lockedVoiceId: npcVoiceId,
    selectedProvider: "kiosapi_id",
    selectedModelId: npcTargetModelId,
  });
  const effectiveNpcVoiceId: KiosApiIdIndonesianVoiceId =
    npcResolved.compatible && npcResolved.effectiveVoiceId
      ? npcResolved.effectiveVoiceId
      : npcVoiceId;
  const npcMappingMode: "direct_locked" | "provider_mapped_grok" =
    npcResolved.mappingMode === "provider_mapped_grok"
      ? "provider_mapped_grok"
      : "direct_locked";

  if (
    params.requestedVoiceId &&
    params.requestedVoiceId.trim() !== npcVoiceId &&
    params.requestedVoiceId.trim() !== effectiveNpcVoiceId
  ) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `NPC Voice Lock Violation for '${String(matchedNpc.npc_name)}': assigned voice is '${npcVoiceId}', cannot override with '${params.requestedVoiceId}'.`,
    });
  }

  // Guard against NPC preset colliding with a locked official mascot Voice ID
  const { data: lockedMascotProfiles } = await admin
    .from("voice_profiles")
    .select("character_name, provider_voice_id")
    .eq("user_id", params.ownerId)
    .eq("is_locked", true)
    .eq("approved_status", "approved")
    .eq("provider", "kiosapi_id");

  const collidingMascot = (
    Array.isArray(lockedMascotProfiles)
      ? (lockedMascotProfiles as Array<Record<string, unknown>>)
      : []
  ).find((p) => {
    const mVoice = String(p.provider_voice_id ?? "").trim();
    return mVoice === npcVoiceId || mVoice === effectiveNpcVoiceId;
  });

  if (collidingMascot) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `NPC '${String(matchedNpc.npc_name)}' uses voice_id '${npcVoiceId}', which conflicts with locked mascot '${String(collidingMascot.character_name ?? "official mascot")}'. Reassign NPC voice first.`,
    });
  }

  return {
    speakerSlug: normalizedSlug,
    speakerName: String(matchedNpc.npc_name ?? params.characterSlug),
    isNpc: true,
    voiceProfileId: null,
    voiceProfileVersion: 1,
    voiceId: effectiveNpcVoiceId,
    lockedBibleVoiceId: npcVoiceId,
    voiceMappingMode: npcMappingMode,
    modelId: npcTargetModelId,
    approvedAt: null,
    approvedSpeed: null,
    baselineSpeed: 1.0,
  };
}

/**
 * Converts a persisted production `AudioTakeRecord` into the exact `AssemblyAudioPathPayload`
 * contract consumed by `POST /api/production/assemble` and `scripts/ffmpeg-worker.mjs`.
 */
export function buildFfmpegVoiceTrackPayload(
  take: AudioTakeRecord
): AssemblyAudioPathPayload {
  return {
    id: take.id,
    kind: "voice",
    bucket: "audio",
    path: take.storagePath,
    startOffsetSeconds: Math.max(0, take.startOffsetSeconds ?? 0),
    offsetMs: Math.round(take.offsetMs ?? 0),
    durationSeconds: take.durationSeconds > 0 ? take.durationSeconds : null,
    volume: Math.max(0, Math.min(2, take.volumeGain ?? 1)),
    fadeInSeconds: 0.03,
    fadeOutSeconds: 0.05,
    loop: false,
    muted: false,
  };
}
