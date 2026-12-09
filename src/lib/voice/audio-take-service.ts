import type { SpokenLanguageCode } from "@/lib/mascots/character-identity-bible";
import {
  calculateKiosApiIdTtsCostIdr,
  type KiosApiIdTtsModelId,
} from "@/lib/providers/cost-calculator";
import { ProviderError } from "@/lib/providers/errors";
import type { KiosApiIdAdapter } from "@/lib/providers/kiosapi-id";
import type { KiosApiIdIndonesianVoiceId } from "@/lib/providers/voice-presets";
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
  dialogueLineId: string;
  characterSlug: string;
  voiceProfileId: string | null;
  voiceId: KiosApiIdIndonesianVoiceId;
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
  isMockPreview: boolean;
  estimatedCostIdr: number;
  actualCostIdr: number;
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
  dialogueLineId: string;
  characterSlug: string;
  voiceProfileId?: string | null;
  voiceId: string;
  modelId?: KiosApiIdTtsModelId;
  language?: "id" | "en" | SpokenLanguageCode;
  text: string;
  expressive?: ExpressiveDialogueCueConfig;
  responseFormat?: "wav" | "mp3";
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
  billingRecorded: boolean;
}

/**
 * Append-only, idempotent dialogue audio synthesis service (Phase 5 WS 5.4–5.8).
 * - Enforces `PAID_VOICE_GENERATION_ENABLED` hard gate before any live TTS call.
 * - Enforces `maxCapIdr` budget cap before any paid synthesis.
 * - Reuses existing completed takes on identical idempotency hash at Rp 0.
 * - Appends immutable `takeVersion = N + 1` on explicit re-take without deleting prior takes.
 * - Probes actual binary audio duration and extracts audio-derived visemes from final WAV bytes.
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

  if (!isVerifiedIndonesianVoiceId(input.voiceId)) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Voice ID '${input.voiceId}' is not in the 9 verified Kiosapi.id Indonesian presets.`,
    });
  }

  const modelId: KiosApiIdTtsModelId = input.modelId ?? "minimax/speech-2.8-turbo";
  const shortLang = toShortLanguageCode(input.language ?? "id");
  const spokenLang = toBcp47SpokenLanguage(shortLang);
  const responseFormat = input.responseFormat ?? "wav";
  const executionMode = input.executionMode ?? "mock_preview";
  const expressive = mapExpressiveCueToProviderAndMix(input.expressive ?? {});
  const speed = expressive.providerPayload.speed;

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
      return {
        deduplicated: true,
        take: existing,
        billedCostIdr: 0,
        billingRecorded: false,
      };
    }
  }

  // Step 2: Enforce hard paid safety gate & budget cap BEFORE calling any external provider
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
  let isMockPreview = true;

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
        responseFormat,
        speed,
      },
      { retry: { maxAttempts: 1 } }
    );
    audioBytes = ttsRes.bytes;
    contentType = ttsRes.contentType;
    actualCostIdr = ttsRes.actualCostIdr ?? ttsRes.estimatedCostIdr;
    isMockPreview = false;
  } else {
    const mock = generateMockPreviewAudioWav({
      characterSlug: input.characterSlug,
      voiceId: input.voiceId,
    });
    audioBytes = mock.bytes;
    contentType = mock.contentType;
    actualCostIdr = 0;
    isMockPreview = true;
  }

  // Step 3: Probe actual binary duration (never guess from text length)
  const probe = probeAudioDurationFromBytes(audioBytes, contentType);
  const durationMs = probe.durationMs ?? 1000;
  const durationSeconds = probe.durationSeconds ?? 1.0;

  const ext = contentType.includes("wav") ? "wav" : "mp3";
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
    contentType,
  });

  // Step 5: Append immutable take record
  const persisted = await deps.store.appendTake(
    {
      userId: input.userId,
      projectId: input.projectId,
      episodeId: input.episodeId ?? null,
      sceneId: input.sceneId ?? null,
      dialogueLineId: input.dialogueLineId,
      characterSlug: slugSafe,
      voiceProfileId: input.voiceProfileId ?? null,
      voiceId: input.voiceId,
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
      contentType,
      durationSeconds,
      durationMs,
      sampleRateHz: probe.sampleRateHz,
      isMockPreview,
      estimatedCostIdr: batchEstimate.netIdr,
      actualCostIdr,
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
      },
    });
    billingRecorded = billed.inserted;
  }

  return {
    deduplicated: false,
    take: persisted,
    billedCostIdr: actualCostIdr,
    billingRecorded,
  };
}
