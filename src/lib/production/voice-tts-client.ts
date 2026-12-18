import type { UiLanguage } from "@/lib/i18n/types";
import {
  calculateKiosApiIdTtsCostIdr,
  normalizeKiosApiIdTtsModelId,
  PRIMARY_TTS_MODEL_ID,
  roundIdr,
  type KiosApiIdTtsModelId,
} from "@/lib/providers/cost-calculator";
import {
  getCharacterBaselineSpeed,
  mapExpressiveCueToProviderAndMix,
} from "@/lib/voice/expressive-cues";
import {
  formatVoiceAuditionErrorMessage,
  type VoiceAuditionErrorPayload,
} from "@/lib/voice/approval-workflow";
import { resolvePersonaVoiceForModel } from "@/lib/voice/manual-selection";
import type {
  CharacterReferenceSummary,
  ProductionAudioAssetTakeSummary,
  ProductionLanguage,
  ProductionRoomSnapshot,
} from "./types";

const OFFICIAL_MASCOT_SET = new Set(["neoz", "vara", "yuji"]);
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ProductionVoiceLineStatus =
  | "not_created"
  | "processing"
  | "completed"
  | "failed";

export type ProductionVoiceBlockCode =
  | "paid_gate_off"
  | "voice_not_approved"
  | "empty_text"
  | "exceeds_budget_cap";

export interface ProductionVoiceCueState {
  sceneId: string;
  sceneNumber: number;
  sceneTitle: string;
  dialogueLineId: string;
  speakerSlug: string;
  speakerName: string;
  isOfficialMascot: boolean;
  text: string;
  charCount: number;
  language: ProductionLanguage;
  startOffsetSeconds: number;
  offsetMs: number;
  emotion?: string;
  canonicalEmotion?: string;
  emotionNormalizationWarning?: string | null;
  baselineSpeed?: number;
  resolvedSpeed?: number;
  speed?: number;
  pauseBeforeMs?: number;
  pauseAfterMs?: number;
  interruptionMode?: "none" | "tight_turn" | "overlap_interrupt";
  /** Voice Identity Bible binding (ONLY owner-approved & locked profiles are valid). */
  voiceApproved: boolean;
  voiceProfileId: string | null;
  voiceVersion: number | null;
  npcAssignmentId: string | null;
  lockedVoiceId: string | null;
  /** Outbound provider-supported Voice ID for the active model (e.g. `leo`/`ara`/`rex` on Grok TTS). */
  effectiveVoiceId?: string | null;
  voiceMappingMode?: "direct_locked" | "provider_mapped_grok" | null;
  lockedModelId: KiosApiIdTtsModelId;
  /** Runtime & persisted audio_assets status. */
  status: ProductionVoiceLineStatus;
  audioAssetId: string | null;
  storageBucket: "audio" | null;
  storagePath: string | null;
  takeVersion: number;
  totalTakeVersions: number;
  durationSeconds: number | null;
  idempotencyHash: string | null;
  estimatedCostIdr: number;
  billedCostIdr: number | null;
  lastDeduplicated: boolean;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface ProductionVoiceSynthesizeApiPayload {
  projectId: string;
  episodeId?: string | null;
  sceneId?: string | null;
  productionRunId?: string | null;
  dialogueLineId: string;
  characterSlug: string;
  npcAssignmentId?: string | null;
  text: string;
  language: ProductionLanguage;
  provider?: "kiosapi_id" | "kiosapi";
  modelId: KiosApiIdTtsModelId;
  voiceId?: string;
  responseFormat: "mp3";
  startOffsetSeconds: number;
  offsetMs?: number;
  expressive?: {
    emotion?: string;
    speed?: number;
    pauseBeforeMs?: number;
    pauseAfterMs?: number;
    interruptionMode?: "none" | "tight_turn" | "overlap_interrupt";
  };
  maxCapIdr?: number;
  regenerate: boolean;
}

export interface ProductionVoiceSynthesizeApiSuccess {
  ok: true;
  provider: "kiosapi_id";
  deduplicated: boolean;
  audioAssetId: string;
  storageBucket: "audio";
  storagePath: string;
  contentType: string;
  characterSlug: string;
  speakerName: string;
  voiceId: string;
  lockedBibleVoiceId?: string | null;
  voiceMappingMode?: "direct_locked" | "provider_mapped_grok";
  modelId: KiosApiIdTtsModelId;
  voiceProfileId: string | null;
  voiceProfileVersion: number | null;
  language: ProductionLanguage;
  spokenLanguageCode: string;
  takeVersion: number;
  isActiveTake: boolean;
  isMockPreview: false;
  idempotencyHash: string;
  contentSha256: string;
  durationSeconds: number;
  durationMs: number;
  sampleRateHz: number | null;
  startOffsetSeconds: number;
  offsetMs: number;
  volumeGain: number;
  estimatedCostIdr: number;
  billedCostIdr: number;
  remainingBalanceIdr: number | null;
  costHeaderVerified: boolean;
  billingRecorded: boolean;
  ffmpegAudioTrackPayload?: {
    id?: string;
    kind: "voice" | "bgm" | "sfx";
    bucket: "audio";
    path: string;
    startOffsetSeconds?: number;
    offsetMs?: number;
    durationSeconds?: number | null;
    volume?: number;
  };
}

export interface ProductionVoiceBatchEstimate {
  totalLines: number;
  pendingLines: number;
  completedLines: number;
  processingLines: number;
  failedLines: number;
  totalChars: number;
  pendingChars: number;
  estimatedAllIdr: number;
  estimatedPendingIdr: number;
  effectiveCapIdr: number | null;
  exceedsCap: boolean;
  unapprovedSpeakers: string[];
}

export interface ProductionVoiceBlockInfo {
  code: ProductionVoiceBlockCode;
  message: string;
}

function isValidUuid(value: string | null | undefined): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

export function normalizeTtsModelId(
  value: string | null | undefined
): KiosApiIdTtsModelId {
  return normalizeKiosApiIdTtsModelId(value, PRIMARY_TTS_MODEL_ID);
}

export function resolveEffectiveVoiceCapIdr(params: {
  requestedCapIdr: number | null | undefined;
  spendingControlCapIdr: number | null | undefined;
  hardStopEnabled?: boolean;
}): number | null {
  const candidates: number[] = [];
  if (
    typeof params.requestedCapIdr === "number" &&
    Number.isFinite(params.requestedCapIdr) &&
    params.requestedCapIdr >= 0
  ) {
    candidates.push(roundIdr(params.requestedCapIdr));
  }
  if (
    params.hardStopEnabled !== false &&
    typeof params.spendingControlCapIdr === "number" &&
    Number.isFinite(params.spendingControlCapIdr) &&
    params.spendingControlCapIdr >= 0
  ) {
    candidates.push(roundIdr(params.spendingControlCapIdr));
  }
  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

export function estimateDialogueLineCostIdr(
  text: string,
  modelId: KiosApiIdTtsModelId
): number {
  const chars = text.trim().length;
  if (chars === 0) return 0;
  return calculateKiosApiIdTtsCostIdr({ inputChars: chars, modelId }).netIdr;
}

/**
 * Derives deterministic per-dialogue TTS states from `ProductionRoomSnapshot`.
 * Binds ONLY owner-approved & locked Voice Identity Bible entries and non-mock `audio_assets`.
 */
export function buildInitialProductionVoiceCueStates(
  snapshot: ProductionRoomSnapshot,
  selectedModelId?: KiosApiIdTtsModelId | null
): ProductionVoiceCueState[] {
  const charBySlug = new Map<string, CharacterReferenceSummary>();
  for (const ch of snapshot.characters) {
    charBySlug.set(ch.slug.trim().toLowerCase(), ch);
  }

  const takeByLineId = new Map<string, ProductionAudioAssetTakeSummary>();
  for (const take of snapshot.voiceAudioTakes ?? []) {
    if (take.isActiveTake && take.storagePath) {
      takeByLineId.set(take.dialogueLineId, take);
    }
  }

  const sortedScenes = [...snapshot.scenes].sort((a, b) => a.sceneNumber - b.sceneNumber);
  const items: ProductionVoiceCueState[] = [];
  let cumulativeSceneStartSec = 0;

  for (const scene of sortedScenes) {
    for (const cue of scene.dialogueCues) {
      const normalizedSlug = cue.speakerSlug.trim().toLowerCase();
      const char = charBySlug.get(normalizedSlug);
      const isOfficialMascot =
        Boolean(char?.isOfficialMascot) || OFFICIAL_MASCOT_SET.has(normalizedSlug);
      const voiceApproved = Boolean(char?.voiceApproved && char?.providerVoiceId);
      const lockedModelId = normalizeTtsModelId(char?.voiceModelId);
      const activeTargetModelId = selectedModelId ?? lockedModelId;
      const persistedTake = takeByLineId.get(cue.id) ?? null;
      const lockedVoiceId = voiceApproved ? (char?.providerVoiceId ?? null) : null;
      const mappedVoice = lockedVoiceId
        ? resolvePersonaVoiceForModel({
            characterSlug: normalizedSlug,
            characterName: char?.name ?? cue.speakerName ?? normalizedSlug,
            lockedVoiceId,
            selectedProvider: "kiosapi_id",
            selectedModelId: activeTargetModelId,
          })
        : null;

      const text = cue.text.trim();
      const charCount = text.length;
      const estimatedCostIdr = estimateDialogueLineCostIdr(text, activeTargetModelId);
      const startOffsetSeconds =
        Math.round(Math.max(0, cumulativeSceneStartSec + Math.max(0, cue.startSec)) * 1000) /
        1000;
      const baselineSpeed = getCharacterBaselineSpeed(
        normalizedSlug,
        char?.approvedSpeed ?? char?.baselineSpeed ?? null
      );
      const expressivePreview = mapExpressiveCueToProviderAndMix({
        emotion: cue.emotion,
        speed: cue.speed,
        characterSlug: normalizedSlug,
        baselineSpeed,
        pauseBeforeMs: cue.pauseBeforeMs,
        pauseAfterMs: cue.pauseAfterMs,
        interruptionMode: cue.interruptionMode,
      });

      items.push({
        sceneId: scene.sceneId,
        sceneNumber: scene.sceneNumber,
        sceneTitle: scene.title,
        dialogueLineId: cue.id,
        speakerSlug: normalizedSlug,
        speakerName: char?.name ?? cue.speakerName ?? normalizedSlug,
        isOfficialMascot,
        text,
        charCount,
        language: cue.language,
        startOffsetSeconds: persistedTake?.startOffsetSeconds ?? startOffsetSeconds,
        offsetMs: persistedTake?.offsetMs ?? 0,
        emotion: cue.emotion,
        canonicalEmotion: expressivePreview.postProcessMix.emotion,
        emotionNormalizationWarning: expressivePreview.warning,
        baselineSpeed,
        resolvedSpeed: expressivePreview.providerPayload.speed,
        speed: cue.speed,
        pauseBeforeMs: cue.pauseBeforeMs,
        pauseAfterMs: cue.pauseAfterMs,
        interruptionMode: cue.interruptionMode,
        voiceApproved,
        voiceProfileId: persistedTake?.voiceProfileId ?? char?.voiceProfileId ?? null,
        voiceVersion: persistedTake?.voiceProfileVersion ?? char?.voiceVersion ?? null,
        npcAssignmentId: !isOfficialMascot ? (char?.npcAssignmentId ?? null) : null,
        lockedVoiceId,
        effectiveVoiceId:
          mappedVoice?.compatible && mappedVoice.effectiveVoiceId
            ? mappedVoice.effectiveVoiceId
            : lockedVoiceId,
        voiceMappingMode:
          mappedVoice?.mappingMode === "provider_mapped_grok"
            ? "provider_mapped_grok"
            : lockedVoiceId
              ? "direct_locked"
              : null,
        lockedModelId: persistedTake?.modelId ?? lockedModelId,
        status: persistedTake ? "completed" : "not_created",
        audioAssetId: persistedTake?.id ?? null,
        storageBucket: persistedTake ? "audio" : null,
        storagePath: persistedTake?.storagePath ?? null,
        takeVersion: persistedTake?.takeVersion ?? 0,
        totalTakeVersions: persistedTake?.totalTakeVersions ?? 0,
        durationSeconds:
          persistedTake && persistedTake.durationSeconds > 0
            ? persistedTake.durationSeconds
            : null,
        idempotencyHash: persistedTake?.idempotencyHash ?? null,
        estimatedCostIdr,
        billedCostIdr: persistedTake ? persistedTake.billedCostIdr : null,
        lastDeduplicated: false,
        errorCode: null,
        errorMessage: null,
      });
    }

    cumulativeSceneStartSec += Math.max(0, scene.durationSeconds);
  }

  return items;
}

export function estimateProductionVoiceBatch(params: {
  cues: readonly ProductionVoiceCueState[];
  requestedCapIdr?: number | null;
  spendingControlCapIdr?: number | null;
  hardStopEnabled?: boolean;
  includeCompleted?: boolean;
}): ProductionVoiceBatchEstimate {
  const effectiveCapIdr = resolveEffectiveVoiceCapIdr({
    requestedCapIdr: params.requestedCapIdr,
    spendingControlCapIdr: params.spendingControlCapIdr,
    hardStopEnabled: params.hardStopEnabled,
  });

  let pendingLines = 0;
  let completedLines = 0;
  let processingLines = 0;
  let failedLines = 0;
  let totalChars = 0;
  let pendingChars = 0;
  let estimatedAllIdr = 0;
  let estimatedPendingIdr = 0;
  const unapprovedSet = new Set<string>();

  for (const cue of params.cues) {
    totalChars += cue.charCount;
    estimatedAllIdr += cue.estimatedCostIdr;

    if (!cue.voiceApproved) {
      unapprovedSet.add(cue.speakerName);
    }

    if (cue.status === "completed") {
      completedLines += 1;
      if (params.includeCompleted) {
        pendingLines += 1;
        pendingChars += cue.charCount;
        estimatedPendingIdr += cue.estimatedCostIdr;
      }
    } else if (cue.status === "processing") {
      processingLines += 1;
      pendingLines += 1;
      pendingChars += cue.charCount;
      estimatedPendingIdr += cue.estimatedCostIdr;
    } else if (cue.status === "failed") {
      failedLines += 1;
      pendingLines += 1;
      pendingChars += cue.charCount;
      estimatedPendingIdr += cue.estimatedCostIdr;
    } else {
      pendingLines += 1;
      pendingChars += cue.charCount;
      estimatedPendingIdr += cue.estimatedCostIdr;
    }
  }

  const roundedAll = roundIdr(estimatedAllIdr);
  const roundedPending = roundIdr(estimatedPendingIdr);

  return {
    totalLines: params.cues.length,
    pendingLines,
    completedLines,
    processingLines,
    failedLines,
    totalChars,
    pendingChars,
    estimatedAllIdr: roundedAll,
    estimatedPendingIdr: roundedPending,
    effectiveCapIdr,
    exceedsCap: effectiveCapIdr !== null && roundedPending > effectiveCapIdr,
    unapprovedSpeakers: [...unapprovedSet],
  };
}

/**
 * Returns the highest-priority clear block reason for a dialogue cue before sending a paid request.
 * Returns `null` only when the paid gate is ON, the Voice Identity Bible is owner-approved & locked,
 * dialogue text is non-empty, and estimated cost fits within the effective IDR budget cap.
 */
export function getVoiceLineBlockInfo(params: {
  cue: ProductionVoiceCueState;
  paidVoiceGenerationEnabled: boolean;
  effectiveCapIdr: number | null;
  lang: UiLanguage;
}): ProductionVoiceBlockInfo | null {
  const isId = params.lang === "id";
  const { cue } = params;

  if (cue.charCount === 0) {
    return {
      code: "empty_text",
      message: isId
        ? "Teks dialog kosong — tidak ada audio yang dapat disintesis."
        : "Dialogue text is empty — nothing to synthesize.",
    };
  }

  if (!cue.voiceApproved || !cue.lockedVoiceId) {
    return {
      code: "voice_not_approved",
      message: isId
        ? `Voice profile "${cue.speakerName}" belum disetujui & dikunci di Voice Identity Bible. Selesaikan persetujuan di Voice Audition Studio (/review) terlebih dahulu (tidak ada preset otomatis).`
        : `Voice profile for "${cue.speakerName}" is not approved & locked in the Voice Identity Bible yet. Approve it in Voice Audition Studio (/review) first (no auto-fallback preset).`,
    };
  }

  if (!params.paidVoiceGenerationEnabled) {
    return {
      code: "paid_gate_off",
      message: isId
        ? "Paid Voice Generation masih OFF (PAID_VOICE_GENERATION_ENABLED=false). Sintesis TTS berbayar KiosAPI.id terkunci di server (biaya Rp 0)."
        : "Paid Voice Generation is OFF (PAID_VOICE_GENERATION_ENABLED=false). Paid KiosAPI.id TTS synthesis is locked at the server (Rp 0 cost).",
    };
  }

  if (
    params.effectiveCapIdr !== null &&
    cue.estimatedCostIdr > params.effectiveCapIdr
  ) {
    return {
      code: "exceeds_budget_cap",
      message: isId
        ? `Estimasi biaya baris ini (Rp ${Math.round(cue.estimatedCostIdr).toLocaleString("id-ID")}) melebihi batas anggaran efektif (Rp ${Math.round(params.effectiveCapIdr).toLocaleString("id-ID")}).`
        : `Line estimate (Rp ${Math.round(cue.estimatedCostIdr).toLocaleString("id-ID")}) exceeds effective budget cap (Rp ${Math.round(params.effectiveCapIdr).toLocaleString("id-ID")}).`,
    };
  }

  return null;
}

/**
 * Builds the strict JSON payload accepted by `POST /api/production/voice/synthesize`.
 * NEVER emits `user_id`, `executionMode`, or `isMockPreview`.
 * Always locks `responseFormat: "mp3"` and binds `voiceId` strictly to the owner-approved Voice Identity Bible.
 */
export function buildProductionVoiceSynthesizePayload(params: {
  projectId: string;
  episodeId?: string | null;
  productionRunId?: string | null;
  provider?: "kiosapi_id" | "kiosapi";
  modelId?: KiosApiIdTtsModelId | null;
  cue: ProductionVoiceCueState;
  maxCapIdr?: number | null;
  regenerate?: boolean;
}): ProductionVoiceSynthesizeApiPayload {
  const { cue } = params;
  const expressive: NonNullable<ProductionVoiceSynthesizeApiPayload["expressive"]> = {};
  if (cue.emotion && cue.emotion.trim().length > 0) {
    expressive.emotion = cue.emotion.trim();
  }
  if (typeof cue.speed === "number" && Number.isFinite(cue.speed)) {
    expressive.speed = cue.speed;
  }
  if (typeof cue.pauseBeforeMs === "number" && Number.isFinite(cue.pauseBeforeMs)) {
    expressive.pauseBeforeMs = Math.max(0, Math.round(cue.pauseBeforeMs));
  }
  if (typeof cue.pauseAfterMs === "number" && Number.isFinite(cue.pauseAfterMs)) {
    expressive.pauseAfterMs = Math.max(0, Math.round(cue.pauseAfterMs));
  }
  if (cue.interruptionMode) {
    expressive.interruptionMode = cue.interruptionMode;
  }

  const targetProvider = params.provider ?? "kiosapi_id";
  const targetModelId = params.modelId ?? cue.lockedModelId;
  const resolvedOutbound = cue.lockedVoiceId
    ? resolvePersonaVoiceForModel({
        characterSlug: cue.speakerSlug,
        characterName: cue.speakerName,
        lockedVoiceId: cue.lockedVoiceId,
        selectedProvider: targetProvider,
        selectedModelId: targetModelId,
      })
    : null;
  const outboundVoiceId =
    resolvedOutbound?.compatible && resolvedOutbound.effectiveVoiceId
      ? resolvedOutbound.effectiveVoiceId
      : cue.lockedVoiceId;

  const payload: ProductionVoiceSynthesizeApiPayload = {
    projectId: params.projectId,
    dialogueLineId: cue.dialogueLineId,
    characterSlug: cue.speakerSlug,
    text: cue.text,
    language: cue.language,
    provider: targetProvider,
    modelId: targetModelId,
    responseFormat: "mp3",
    startOffsetSeconds: cue.startOffsetSeconds,
    offsetMs: cue.offsetMs,
    regenerate: Boolean(params.regenerate),
  };

  if (isValidUuid(params.episodeId)) {
    payload.episodeId = params.episodeId;
  }
  if (isValidUuid(params.productionRunId)) {
    payload.productionRunId = params.productionRunId;
  }
  if (isValidUuid(cue.sceneId)) {
    payload.sceneId = cue.sceneId;
  }
  if (!cue.isOfficialMascot && isValidUuid(cue.npcAssignmentId)) {
    payload.npcAssignmentId = cue.npcAssignmentId;
  }
  if (outboundVoiceId) {
    payload.voiceId = outboundVoiceId;
  }
  if (Object.keys(expressive).length > 0) {
    payload.expressive = expressive;
  }
  if (
    typeof params.maxCapIdr === "number" &&
    Number.isFinite(params.maxCapIdr) &&
    params.maxCapIdr >= 0
  ) {
    payload.maxCapIdr = roundIdr(params.maxCapIdr);
  }

  return payload;
}

/**
 * Merges a verified `POST /api/production/voice/synthesize` response into cue state,
 * preserving idempotent reuse (Rp 0) and append-only versioning (`totalTakeVersions`).
 */
export function applySynthesisSuccessToCueState(
  cue: ProductionVoiceCueState,
  res: ProductionVoiceSynthesizeApiSuccess
): ProductionVoiceCueState {
  const nextTotalVersions = res.deduplicated
    ? Math.max(cue.totalTakeVersions, res.takeVersion)
    : Math.max(cue.totalTakeVersions + 1, res.takeVersion);

  return {
    ...cue,
    status: "completed",
    audioAssetId: res.audioAssetId,
    storageBucket: res.storageBucket,
    storagePath: res.storagePath,
    voiceProfileId: res.voiceProfileId ?? cue.voiceProfileId,
    voiceVersion: res.voiceProfileVersion ?? cue.voiceVersion,
    lockedVoiceId: res.lockedBibleVoiceId ?? cue.lockedVoiceId ?? res.voiceId,
    effectiveVoiceId: res.voiceId || cue.effectiveVoiceId || cue.lockedVoiceId,
    voiceMappingMode: res.voiceMappingMode ?? cue.voiceMappingMode ?? "direct_locked",
    lockedModelId: res.modelId || cue.lockedModelId,
    takeVersion: res.takeVersion,
    totalTakeVersions: nextTotalVersions,
    durationSeconds: res.durationSeconds > 0 ? res.durationSeconds : cue.durationSeconds,
    startOffsetSeconds: res.startOffsetSeconds,
    offsetMs: res.offsetMs,
    idempotencyHash: res.idempotencyHash || cue.idempotencyHash,
    estimatedCostIdr: res.estimatedCostIdr,
    billedCostIdr: res.billedCostIdr,
    lastDeduplicated: res.deduplicated,
    errorCode: null,
    errorMessage: null,
  };
}

export function applySynthesisFailureToCueState(
  cue: ProductionVoiceCueState,
  errorCode: string,
  errorMessage: string
): ProductionVoiceCueState {
  return {
    ...cue,
    status: "failed",
    lastDeduplicated: false,
    errorCode,
    errorMessage,
  };
}

export interface SynthesizeLineExecutionResult {
  ok: boolean;
  cue: ProductionVoiceCueState;
  httpStatus?: number;
  response?: ProductionVoiceSynthesizeApiSuccess;
  blocked?: ProductionVoiceBlockInfo;
  shouldHaltBatch?: boolean;
}

/**
 * Executes a single dialogue line synthesis against `POST /api/production/voice/synthesize`.
 * Fails closed client-side when voice profile is unapproved, paid gate is OFF, or budget cap is exceeded,
 * AND handles server HTTP 403/409/402/400/429/502 honestly without retries (prevents double billing).
 */
export async function synthesizeDialogueLineRequest(params: {
  projectId: string;
  episodeId?: string | null;
  productionRunId?: string | null;
  provider?: "kiosapi_id" | "kiosapi";
  modelId?: KiosApiIdTtsModelId | null;
  cue: ProductionVoiceCueState;
  paidVoiceGenerationEnabled: boolean;
  effectiveCapIdr: number | null;
  regenerate?: boolean;
  lang: UiLanguage;
  fetchImpl?: typeof fetch;
}): Promise<SynthesizeLineExecutionResult> {
  const blocked = getVoiceLineBlockInfo({
    cue: params.cue,
    paidVoiceGenerationEnabled: params.paidVoiceGenerationEnabled,
    effectiveCapIdr: params.effectiveCapIdr,
    lang: params.lang,
  });

  if (blocked) {
    return {
      ok: false,
      cue: applySynthesisFailureToCueState(params.cue, blocked.code.toUpperCase(), blocked.message),
      blocked,
      shouldHaltBatch:
        blocked.code === "paid_gate_off" || blocked.code === "exceeds_budget_cap",
    };
  }

  const payload = buildProductionVoiceSynthesizePayload({
    projectId: params.projectId,
    episodeId: params.episodeId,
    productionRunId: params.productionRunId,
    provider: params.provider,
    modelId: params.modelId,
    cue: params.cue,
    maxCapIdr: params.effectiveCapIdr,
    regenerate: params.regenerate,
  });

  const doFetch = params.fetchImpl ?? fetch;
  try {
    const res = await doFetch("/api/production/voice/synthesize", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });

    const body = (await res.json().catch(() => ({}))) as Partial<
      ProductionVoiceSynthesizeApiSuccess & VoiceAuditionErrorPayload
    >;

    if (!res.ok || !body.ok || !body.audioAssetId || !body.storagePath) {
      const code =
        typeof body.code === "string" && body.code.length > 0
          ? body.code
          : `HTTP_${res.status}`;
      const message = body.diagnostics
        ? formatVoiceAuditionErrorMessage(body, res.status, params.lang)
        : typeof body.error === "string" && body.error.length > 0
          ? body.error
          : params.lang === "id"
            ? `Sintesis suara gagal (HTTP ${res.status}).`
            : `Voice synthesis failed (HTTP ${res.status}).`;

      return {
        ok: false,
        httpStatus: res.status,
        cue: applySynthesisFailureToCueState(params.cue, code, message),
        shouldHaltBatch: res.status === 402 || res.status === 403 || res.status === 429,
      };
    }

    const successBody = body as ProductionVoiceSynthesizeApiSuccess;
    return {
      ok: true,
      httpStatus: res.status,
      cue: applySynthesisSuccessToCueState(params.cue, successBody),
      response: successBody,
      shouldHaltBatch: false,
    };
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : params.lang === "id"
          ? "Kesalahan jaringan saat memanggil POST /api/production/voice/synthesize."
          : "Network error calling POST /api/production/voice/synthesize.";
    return {
      ok: false,
      cue: applySynthesisFailureToCueState(params.cue, "NETWORK_ERROR", message),
      shouldHaltBatch: true,
    };
  }
}

export interface SynthesizeSceneBatchResult {
  attemptedCount: number;
  succeededCount: number;
  deduplicatedCount: number;
  failedCount: number;
  skippedCount: number;
  totalBilledIdr: number;
  haltedEarly: boolean;
  haltReason: string | null;
  updatedCues: ProductionVoiceCueState[];
}

/**
 * Sequentially synthesizes all eligible dialogue lines in a scene using `POST /api/production/voice/synthesize`.
 * - Enforces cumulative remaining IDR budget cap across the scene batch.
 * - Skips already-completed lines unless `includeCompleted` (`regenerate: true`) is explicitly requested.
 * - Stops immediately on paid gate OFF (403), insufficient balance (402), rate limit (429), or budget cap exhaustion.
 */
export async function synthesizeSceneDialoguesSequentially(params: {
  projectId: string;
  episodeId?: string | null;
  productionRunId?: string | null;
  provider?: "kiosapi_id" | "kiosapi";
  modelId?: KiosApiIdTtsModelId | null;
  sceneCues: readonly ProductionVoiceCueState[];
  paidVoiceGenerationEnabled: boolean;
  batchCapIdr: number | null;
  includeCompleted?: boolean;
  lang: UiLanguage;
  fetchImpl?: typeof fetch;
  onCueStateChange?: (updatedCue: ProductionVoiceCueState) => void;
}): Promise<SynthesizeSceneBatchResult> {
  const updatedCues: ProductionVoiceCueState[] = [...params.sceneCues];
  let attemptedCount = 0;
  let succeededCount = 0;
  let deduplicatedCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  let totalBilledIdr = 0;
  let haltedEarly = false;
  let haltReason: string | null = null;

  for (let i = 0; i < updatedCues.length; i += 1) {
    const cue = updatedCues[i];

    // Idempotent default: skip already-completed takes during scene batch unless explicitly regenerating
    if (cue.status === "completed" && !params.includeCompleted) {
      skippedCount += 1;
      continue;
    }

    const remainingCapIdr =
      params.batchCapIdr !== null
        ? Math.max(0, roundIdr(params.batchCapIdr - totalBilledIdr))
        : null;

    const processingCue: ProductionVoiceCueState = {
      ...cue,
      status: "processing",
      errorCode: null,
      errorMessage: null,
    };
    updatedCues[i] = processingCue;
    params.onCueStateChange?.(processingCue);

    attemptedCount += 1;
    const outcome = await synthesizeDialogueLineRequest({
      projectId: params.projectId,
      episodeId: params.episodeId,
      productionRunId: params.productionRunId,
      provider: params.provider,
      modelId: params.modelId,
      cue: processingCue,
      paidVoiceGenerationEnabled: params.paidVoiceGenerationEnabled,
      effectiveCapIdr: remainingCapIdr,
      regenerate: Boolean(params.includeCompleted && cue.status === "completed"),
      lang: params.lang,
      fetchImpl: params.fetchImpl,
    });

    updatedCues[i] = outcome.cue;
    params.onCueStateChange?.(outcome.cue);

    if (outcome.ok && outcome.response) {
      succeededCount += 1;
      if (outcome.response.deduplicated) {
        deduplicatedCount += 1;
      }
      totalBilledIdr = roundIdr(totalBilledIdr + outcome.response.billedCostIdr);
    } else {
      failedCount += 1;
      if (outcome.shouldHaltBatch) {
        haltedEarly = true;
        haltReason = outcome.cue.errorMessage;
        break;
      }
    }
  }

  return {
    attemptedCount,
    succeededCount,
    deduplicatedCount,
    failedCount,
    skippedCount,
    totalBilledIdr,
    haltedEarly,
    haltReason,
    updatedCues,
  };
}
