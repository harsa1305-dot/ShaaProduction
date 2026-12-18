import type { SpokenLanguageCode } from "@/lib/mascots/character-identity-bible";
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
import {
  extractVisemesFromLocalizedAudioBytes,
  probeAudioDurationFromBytes,
  type ExtractedAudioVisemeResult,
} from "./audio-analysis";
import {
  assertVoiceBudgetCap,
  computeVoiceSynthesisIdempotencyKey,
  estimateVoiceBatchWithCapIdr,
  mapExpressiveCueToProviderAndMix,
  sha256HexIsomorphic,
  type ExpressiveDialogueCueConfig,
  type MappedExpressiveCueResult,
} from "./expressive-cues";
import { toBcp47SpokenLanguage, toShortLanguageCode } from "./localization";
import { generateMockPreviewAudioWav } from "./mock-audio";
import { isVerifiedIndonesianVoiceId, PAID_VOICE_GENERATION_ENABLED } from "./presets";

export interface AudioTakeRecord {
  id: string;
  userId: string;
  projectId: string;
  episodeId: string | null;
  sceneId: string | null;
  productionRunId?: string | null;
  provider?: "kiosapi_id" | "kiosapi";
  dialogueLineId: string;
  characterSlug: string;
  voiceProfileId: string | null;
  voiceProfileVersion?: number | null;
  voiceId: KiosApiIdIndonesianVoiceId;
  /** Preserved Voice Bible locked ID (e.g. legacy MiniMax ID when mapped cleanly to Grok TTS). */
  lockedBibleVoiceId?: string | null;
  voiceMappingMode?: "direct_locked" | "provider_mapped_grok";
  modelId: KiosApiIdTtsModelId;
  language: "id" | "en";
  spokenLanguageCode: SpokenLanguageCode;
  takeVersion: number;
  isActiveTake: boolean;
  supersedesAssetId: string | null;
  idempotencyHash: string;
  contentSha256: string;
  storageBucket: "audio";
  storagePath: string;
  contentType: string;
  durationSeconds: number;
  durationMs: number;
  sampleRateHz: number | null;
  /** Timeline start offset in seconds & fine offset in ms (consumed directly by FFmpeg Worker). */
  startOffsetSeconds?: number;
  offsetMs?: number;
  /** Linear volume multiplier in [0, 2] mapped from expressive gainDb (consumed by FFmpeg Worker). */
  volumeGain?: number;
  isMockPreview: boolean;
  estimatedCostIdr: number;
  actualCostIdr: number;
  /** Remaining Kiosapi.id Rupiah balance parsed from `X-Kiosapi-Balance-IDR` header (null if omitted). */
  remainingBalanceIdr?: number | null;
  /** True ONLY when exact billed cost came from `X-Kiosapi-Cost-IDR` response header. */
  costHeaderVerified?: boolean;
  expressive: MappedExpressiveCueResult;
  lipSync: ExtractedAudioVisemeResult;
  createdAt: string;
}

export interface AudioTakeStore {
  findByIdempotencyHash(
    userId: string,
    idempotencyHash: string
  ): Promise<AudioTakeRecord | null>;
  listTakesForCue(
    userId: string,
    projectId: string,
    dialogueLineId: string
  ): Promise<AudioTakeRecord[]>;
  appendTake(
    take: Omit<AudioTakeRecord, "id" | "createdAt">,
    audioBytes: Uint8Array
  ): Promise<AudioTakeRecord>;
  recordBillingOnce?(params: {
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
  }): Promise<{ inserted: boolean }>;
}

/**
 * Deterministic in-memory append-only audio take store for unit/integration tests.
 * Never overwrites or deletes prior takes; enforces single billing per key.
 */
export class InMemoryAudioTakeStore implements AudioTakeStore {
  private readonly takes: AudioTakeRecord[] = [];
  private readonly blobs = new Map<string, Uint8Array>();
  private readonly billedKeys = new Set<string>();
  private seq = 0;

  async findByIdempotencyHash(
    userId: string,
    idempotencyHash: string
  ): Promise<AudioTakeRecord | null> {
    return (
      this.takes.find(
        (t) => t.userId === userId && t.idempotencyHash === idempotencyHash
      ) ?? null
    );
  }

  async listTakesForCue(
    userId: string,
    projectId: string,
    dialogueLineId: string
  ): Promise<AudioTakeRecord[]> {
    return this.takes
      .filter(
        (t) =>
          t.userId === userId &&
          t.projectId === projectId &&
          t.dialogueLineId === dialogueLineId
      )
      .sort((a, b) => a.takeVersion - b.takeVersion);
  }

  async appendTake(
    take: Omit<AudioTakeRecord, "id" | "createdAt">,
    audioBytes: Uint8Array
  ): Promise<AudioTakeRecord> {
    this.seq += 1;
    // Mark previous takes inactive without ever deleting or mutating their audio/metadata history
    for (const existing of this.takes) {
      if (
        existing.userId === take.userId &&
        existing.projectId === take.projectId &&
        existing.dialogueLineId === take.dialogueLineId
      ) {
        existing.isActiveTake = false;
      }
    }
    const created: AudioTakeRecord = {
      ...take,
      id: `take-${String(this.seq).padStart(4, "0")}`,
      createdAt: new Date().toISOString(),
    };
    this.takes.push(created);
    this.blobs.set(created.storagePath, audioBytes);
    return created;
  }

  async recordBillingOnce(params: {
    userId: string;
    billingIdempotencyKey: string;
  }): Promise<{ inserted: boolean }> {
    const composite = `${params.userId}:${params.billingIdempotencyKey}`;
    if (this.billedKeys.has(composite)) {
      return { inserted: false };
    }
    this.billedKeys.add(composite);
    return { inserted: true };
  }

  getBillingCount(): number {
    return this.billedKeys.size;
  }

  getBlob(storagePath: string): Uint8Array | undefined {
    return this.blobs.get(storagePath);
  }
}

export interface SynthesizeAudioTakeInput {
  userId: string;
  projectId: string;
  episodeId?: string | null;
  sceneId?: string | null;
  productionRunId?: string | null;
  provider?: "kiosapi_id" | "kiosapi";
  dialogueLineId: string;
  characterSlug: string;
  voiceProfileId?: string | null;
  voiceProfileVersion?: number | null;
  voiceId: string;
  /** Preserved Voice Bible locked ID when routed through a different provider/model family. */
  lockedBibleVoiceId?: string | null;
  voiceMappingMode?: "direct_locked" | "provider_mapped_grok";
  modelId?: KiosApiIdTtsModelId;
  language?: "id" | "en" | SpokenLanguageCode;
  text: string;
  expressive?: ExpressiveDialogueCueConfig;
  /** Optional owner-approved baseline speaking speed from Voice Identity Bible (`0.75–1.35`). */
  baselineSpeed?: number | null;
  /** Timeline anchor in seconds for FFmpeg multi-track assembly (default: 0). */
  startOffsetSeconds?: number;
  /** Optional explicit fine offset in ms; defaults to expressive pause/overlap delta. */
  offsetMs?: number;
  /** Defaults to `"mp3"` matching Kiosapi.id MiniMax Speech 2.8 gateway output. */
  responseFormat?: "mp3" | "wav";
  executionMode?: "mock_preview" | "live_paid";
  /** Explicit regenerate creates append-only takeVersion N+1 without overwriting prior takes. */
  regenerate?: boolean;
  /** Optional hard IDR spending cap enforced before any paid call. */
  maxCapIdr?: number | null;
  discountPct?: number;
}

export interface SynthesizeAudioTakeResult {
  deduplicated: boolean;
  take: AudioTakeRecord;
  billedCostIdr: number;
  remainingBalanceIdr: number | null;
  costHeaderVerified: boolean;
  billingRecorded: boolean;
  requestId?: string | null;
  cfRay?: string | null;
}

export function gainDbToLinearVolume(gainDb: number): number {
  if (!Number.isFinite(gainDb)) return 1;
  const linear = 10 ** (gainDb / 20);
  const clamped = Math.max(0, Math.min(2, linear));
  return Math.round(clamped * 1000) / 1000;
}

/**
 * Append-only, idempotent dialogue audio synthesis service (Phase 5 WS 5.4–5.8 + P0 Production TTS).
 * - Enforces `PAID_VOICE_GENERATION_ENABLED` hard gate fail-closed BEFORE any store lookup or TTS call.
 * - Enforces `maxCapIdr` budget cap BEFORE any paid synthesis.
 * - Defaults `responseFormat` to `"mp3"` (verified Kiosapi.id MiniMax Speech 2.8 output format).
 * - Preserves `maxAttempts: 1` on paid `POST /v1/audio/speech` to prevent retry double-billing.
 * - Reuses existing completed takes on identical idempotency hash at Rp 0.
 * - Appends immutable `takeVersion = N + 1` on explicit re-take without deleting prior takes.
 * - Validates binary MP3/WAV audio & measures exact duration before Storage upload / DB persistence.
 */
export async function synthesizeOrReuseAudioTake(
  input: SynthesizeAudioTakeInput,
  deps: {
    store: AudioTakeStore;
    kiosApiIdAdapter?: KiosApiIdAdapter;
    allowLivePaidOverride?: boolean;
  }
): Promise<SynthesizeAudioTakeResult> {
  const text = input.text.trim();
  if (text.length < 1 || text.length > 8000) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Dialogue text must be between 1 and 8,000 characters.",
    });
  }

  const modelId: KiosApiIdTtsModelId = input.modelId ?? PRIMARY_TTS_MODEL_ID;

  if (!isVerifiedIndonesianVoiceId(input.voiceId) || !isVoiceIdCompatibleWithModel(input.voiceId, modelId)) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Voice ID '${input.voiceId}' is not a verified preset compatible with model '${modelId}'.`,
    });
  }
  const shortLang = toShortLanguageCode(input.language ?? "id");
  const spokenLang = toBcp47SpokenLanguage(shortLang);
  const responseFormat = input.responseFormat ?? "mp3";
  const executionMode = input.executionMode ?? "mock_preview";
  const expressive = mapExpressiveCueToProviderAndMix({
    ...(input.expressive ?? {}),
    characterSlug: input.expressive?.characterSlug ?? input.characterSlug,
    baselineSpeed: input.expressive?.baselineSpeed ?? input.baselineSpeed,
  });
  const speed = expressive.providerPayload.speed;
  const startOffsetSeconds =
    typeof input.startOffsetSeconds === "number" && Number.isFinite(input.startOffsetSeconds)
      ? Math.max(0, Math.round(input.startOffsetSeconds * 1000) / 1000)
      : 0;
  const offsetMs =
    typeof input.offsetMs === "number" && Number.isFinite(input.offsetMs)
      ? Math.round(input.offsetMs)
      : Math.round(
          expressive.postProcessMix.pauseBeforeMs - expressive.postProcessMix.overlapLeadMs
        );
  const volumeGain = gainDbToLinearVolume(expressive.postProcessMix.gainDb);

  // Step 0: Fail-closed paid safety gate BEFORE any store lookup or external provider call
  const liveAllowed = deps.allowLivePaidOverride ?? PAID_VOICE_GENERATION_ENABLED;
  if (executionMode === "live_paid" && !liveAllowed) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "UNSUPPORTED_CAPABILITY",
      retryable: false,
      message:
        "Paid voice generation is disabled (PAID_VOICE_GENERATION_ENABLED=false). Explicit owner budget authorization is required.",
    });
  }

  const baseIdempotencyHash = computeVoiceSynthesisIdempotencyKey({
    userId: input.userId,
    scopeId: input.projectId,
    cueId: input.dialogueLineId,
    voiceId: input.voiceId,
    modelId,
    language: spokenLang,
    text,
    speed,
    responseFormat,
  });

  // Step 1: Deterministic idempotent reuse on retry/double-click (Rp 0)
  if (!input.regenerate) {
    const existing = await deps.store.findByIdempotencyHash(
      input.userId,
      baseIdempotencyHash
    );
    if (existing) {
      // Security boundary: mock preview takes must NEVER satisfy a live_paid production request
      if (executionMode === "live_paid" && existing.isMockPreview) {
        throw new ProviderError({
          provider: "kiosapi_id",
          code: "VALIDATION_ERROR",
          retryable: false,
          message:
            "Security violation: mock preview audio cannot be reused as approved live production audio.",
        });
      }
      return {
        deduplicated: true,
        take: existing,
        billedCostIdr: 0,
        remainingBalanceIdr: existing.remainingBalanceIdr ?? null,
        costHeaderVerified: Boolean(existing.costHeaderVerified),
        billingRecorded: false,
      };
    }
  }

  // Step 2: Enforce hard IDR spending cap BEFORE calling Kiosapi.id
  const batchEstimate = estimateVoiceBatchWithCapIdr({
    items: [
      {
        itemId: input.dialogueLineId,
        characterSlug: input.characterSlug,
        voiceId: input.voiceId,
        modelId,
        language: spokenLang,
        text,
        willDeduplicateCacheHit: false,
      },
    ],
    discountPct: input.discountPct ?? 0,
    maxCapIdr: input.maxCapIdr,
  });

  if (executionMode === "live_paid") {
    assertVoiceBudgetCap(batchEstimate);
  }

  const priorTakes = await deps.store.listTakesForCue(
    input.userId,
    input.projectId,
    input.dialogueLineId
  );
  const previousLatest = priorTakes[priorTakes.length - 1] ?? null;
  const takeVersion = previousLatest ? previousLatest.takeVersion + 1 : 1;
  const effectiveHash = input.regenerate
    ? sha256HexIsomorphic(`${baseIdempotencyHash}:take:${takeVersion}`)
    : baseIdempotencyHash;

  let audioBytes: Uint8Array;
  let contentType: string;
  let actualCostIdr = 0;
  let remainingBalanceIdr: number | null = null;
  let costHeaderVerified = false;
  let isMockPreview = true;
  let providerRequestId: string | null = null;
  let providerCfRay: string | null = null;

  if (executionMode === "live_paid") {
    if (!deps.kiosApiIdAdapter) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "CONFIG_ERROR",
        retryable: false,
        message: "Kiosapi.id adapter is required for live_paid voice synthesis.",
      });
    }
    const ttsRes = await deps.kiosApiIdAdapter.synthesizeSpeech(
      {
        model: modelId,
        input: text,
        voice: input.voiceId,
        language: shortLang,
        responseFormat,
        speed,
      },
      // Strict single-attempt policy: NEVER retry paid POST /v1/audio/speech (prevents double billing)
      { retry: { maxAttempts: 1 } }
    );
    audioBytes = ttsRes.bytes;
    contentType = ttsRes.contentType || (responseFormat === "wav" ? "audio/wav" : "audio/mpeg");
    providerRequestId = ttsRes.requestId ?? null;
    providerCfRay = ttsRes.cfRay ?? null;

    const hasValidActualHeader =
      typeof ttsRes.actualCostIdr === "number" &&
      Number.isFinite(ttsRes.actualCostIdr) &&
      ttsRes.actualCostIdr >= 0;
    costHeaderVerified = hasValidActualHeader;
    actualCostIdr = hasValidActualHeader
      ? Math.round(ttsRes.actualCostIdr! * 100) / 100
      : ttsRes.estimatedCostIdr;
    remainingBalanceIdr =
      typeof ttsRes.remainingBalanceIdr === "number" &&
      Number.isFinite(ttsRes.remainingBalanceIdr)
        ? ttsRes.remainingBalanceIdr
        : null;
    isMockPreview = false;
  } else {
    const mock = generateMockPreviewAudioWav({
      characterSlug: input.characterSlug,
      voiceId: input.voiceId,
    });
    audioBytes = mock.bytes;
    contentType = mock.contentType;
    actualCostIdr = 0;
    remainingBalanceIdr = null;
    costHeaderVerified = false;
    isMockPreview = true;
  }

  // Step 3: Probe & validate exact binary audio duration (fail-closed on corrupt live audio!)
  const probe = probeAudioDurationFromBytes(audioBytes, contentType);
  if (
    executionMode === "live_paid" &&
    (!probe.probed ||
      probe.durationMs === null ||
      probe.durationMs <= 0 ||
      probe.durationSeconds === null ||
      probe.durationSeconds <= 0)
  ) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "INVALID_AUDIO_RESPONSE",
      httpStatus: 502,
      retryable: false,
      endpoint: "https://api.kiosapi.id/v1/audio/speech",
      modelId,
      requestId: providerRequestId ?? undefined,
      cfRay: providerCfRay ?? undefined,
      billedCostIdrHeader: costHeaderVerified ? actualCostIdr : null,
      remainingBalanceIdrHeader: remainingBalanceIdr,
      responseOrigin: "shaa_validation",
      message: `Kiosapi.id returned invalid or unreadable ${responseFormat.toUpperCase()} audio payload (${probe.error ?? "duration probe failed"}). Upload aborted.`,
    });
  }

  const durationMs = probe.durationMs ?? 1000;
  const durationSeconds = probe.durationSeconds ?? 1.0;

  const ext = probe.format === "wav" || contentType.includes("wav") ? "wav" : "mp3";
  const resolvedContentType = ext === "wav" ? "audio/wav" : "audio/mpeg";
  const slugSafe = input.characterSlug.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_");
  const cueSafe = input.dialogueLineId.trim().replace(/[^a-zA-Z0-9_-]/g, "_");
  const storagePath = `${input.userId}/projects/${input.projectId}/cues/${cueSafe}/${slugSafe}-take-v${takeVersion}-${effectiveHash.slice(0, 10)}.${ext}`;
  const contentSha256 = sha256HexIsomorphic(audioBytes);

  // Step 4: Extract lip-sync strictly from final synthesized localized audio bytes
  const lipSync = extractVisemesFromLocalizedAudioBytes({
    sourceType: "final_localized_audio",
    audioAssetId: storagePath,
    audioLanguage: spokenLang,
    targetLanguage: spokenLang,
    isMockPreview,
    bytes: audioBytes,
    contentType: resolvedContentType,
  });

  // Step 5: Append immutable take record
  const persisted = await deps.store.appendTake(
    {
      userId: input.userId,
      projectId: input.projectId,
      episodeId: input.episodeId ?? null,
      sceneId: input.sceneId ?? null,
      productionRunId: input.productionRunId ?? null,
      provider: input.provider ?? "kiosapi_id",
      dialogueLineId: input.dialogueLineId,
      characterSlug: slugSafe,
      voiceProfileId: input.voiceProfileId ?? null,
      voiceProfileVersion: input.voiceProfileVersion ?? null,
      voiceId: input.voiceId,
      lockedBibleVoiceId: input.lockedBibleVoiceId ?? input.voiceId,
      voiceMappingMode: input.voiceMappingMode ?? "direct_locked",
      modelId,
      language: shortLang,
      spokenLanguageCode: spokenLang,
      takeVersion,
      isActiveTake: true,
      supersedesAssetId: previousLatest?.id ?? null,
      idempotencyHash: effectiveHash,
      contentSha256,
      storageBucket: "audio",
      storagePath,
      contentType: resolvedContentType,
      durationSeconds,
      durationMs,
      sampleRateHz: probe.sampleRateHz,
      startOffsetSeconds,
      offsetMs,
      volumeGain,
      isMockPreview,
      estimatedCostIdr: batchEstimate.netIdr,
      actualCostIdr,
      remainingBalanceIdr,
      costHeaderVerified,
      expressive,
      lipSync,
    },
    audioBytes
  );

  // Step 6: Record idempotent cost entry once (zero duplicate billing)
  let billingRecorded = false;
  if (deps.store.recordBillingOnce) {
    const unitPricing = calculateKiosApiIdTtsCostIdr({
      modelId,
      inputChars: text.length,
      discountPct: input.discountPct ?? 0,
    });
    const billed = await deps.store.recordBillingOnce({
      userId: input.userId,
      projectId: input.projectId,
      episodeId: input.episodeId ?? null,
      billingIdempotencyKey: `voice_take:${effectiveHash}:${isMockPreview ? "estimate" : "actual"}`,
      modelId,
      inputChars: text.length,
      recordType: isMockPreview ? "estimate" : "actual",
      unitPriceIdr: unitPricing.unitPriceIdr,
      totalCostIdr: isMockPreview ? 0 : actualCostIdr,
      metadata: {
        audioAssetId: persisted.id,
        dialogueLineId: input.dialogueLineId,
        takeVersion,
        isMockPreview,
        language: spokenLang,
        costHeaderVerified,
        remainingBalanceIdr,
        voiceId: input.voiceId,
        lockedBibleVoiceId: input.lockedBibleVoiceId ?? input.voiceId,
        voiceMappingMode: input.voiceMappingMode ?? "direct_locked",
        voiceProfileId: input.voiceProfileId ?? null,
      },
    });
    billingRecorded = billed.inserted;
  }

  return {
    deduplicated: false,
    take: persisted,
    billedCostIdr: actualCostIdr,
    remainingBalanceIdr,
    costHeaderVerified,
    billingRecorded,
    requestId: providerRequestId,
    cfRay: providerCfRay,
  };
}
