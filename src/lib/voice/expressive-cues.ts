import type { MascotSlug } from "@/lib/mascots/official-mascots";
import type { SpokenLanguageCode } from "@/lib/mascots/character-identity-bible";
import {
  calculateKiosApiIdTtsCostIdr,
  type KiosApiIdTtsModelId,
} from "@/lib/providers/cost-calculator";
import { ProviderError } from "@/lib/providers/errors";
import type { KiosApiIdIndonesianVoiceId } from "@/lib/providers/voice-presets";

/** Verified Kiosapi.id `POST /v1/audio/speech` OpenAPI speed range. */
export const KIOSAPI_ID_SPEED_MIN = 0.25 as const;
export const KIOSAPI_ID_SPEED_MAX = 4.0 as const;

/** Bounded natural expressive speech speed range for baseline + scene emotion delta. */
export const EXPRESSIVE_SPEED_MIN = 0.75 as const;
export const EXPRESSIVE_SPEED_MAX = 1.35 as const;

/**
 * Standardized 17 canonical dialogue emotions shared across DeepSeek story direction,
 * Voice Identity Bible, Production TTS, and FFmpeg mixing.
 */
export const CANONICAL_DIALOGUE_EMOTIONS = [
  "neutral",
  "calm",
  "warm",
  "cold",
  "irritated",
  "sharp",
  "focused",
  "serious",
  "energetic",
  "playful",
  "mischievous",
  "excited",
  "whisper",
  "urgent",
  "tense",
  "angry",
  "sad",
] as const;

export type CanonicalDialogueEmotion = (typeof CANONICAL_DIALOGUE_EMOTIONS)[number];

const CANONICAL_EMOTION_SET = new Set<string>(CANONICAL_DIALOGUE_EMOTIONS);

/**
 * Indonesian (and common bilingual) emotion aliases mapped deterministically
 * to the 17 canonical emotions. Unknown emotions NEVER silently become neutral
 * without a recorded normalization warning.
 */
export const INDONESIAN_EMOTION_ALIASES: Readonly<Record<string, CanonicalDialogueEmotion>> = {
  netral: "neutral",
  datar: "cold",
  tenang: "calm",
  santai: "calm",
  hangat: "warm",
  lembut: "warm",
  ramah: "warm",
  dingin: "cold",
  kesal: "irritated",
  judes: "irritated",
  ketus: "sharp",
  tajam: "sharp",
  fokus: "focused",
  serius: "serious",
  wibawa: "serious",
  energik: "energetic",
  semangat: "energetic",
  ceria: "playful",
  usil: "mischievous",
  jahil: "mischievous",
  antusias: "excited",
  bersemangat: "excited",
  berbisik: "whisper",
  bisik: "whisper",
  pelan: "whisper",
  mendesak: "urgent",
  darurat: "urgent",
  tegang: "tense",
  cemas: "tense",
  marah: "angry",
  murka: "angry",
  sedih: "sad",
  murung: "sad",
};

/**
 * Canonical default baseline speaking speeds per official mascot (before owner
 * approves a custom `approvedSpeed` into `voice_profiles.personality_profile`).
 */
export const MASCOT_BASELINE_SPEEDS: Readonly<Record<MascotSlug, number>> = {
  neoz: 0.94,
  vara: 0.98,
  yuji: 1.07,
};

export type InterruptionMode = "none" | "tight_turn" | "overlap_interrupt";

export interface NormalizedDialogueEmotionResult {
  rawEmotion: string | null;
  canonicalEmotion: CanonicalDialogueEmotion;
  wasAliased: boolean;
  wasUnknownFallback: boolean;
  matchedAlias: string | null;
  warning: string | null;
}

export interface ExpressiveDialogueCueConfig {
  emotion?: string | null;
  /** Optional explicit OpenAPI speed override (clamped to verified Kiosapi.id 0.25–4.0 range). */
  speed?: number | null;
  /** Optional mascot slug used to apply canonical mascot baseline speed when `baselineSpeed` is omitted. */
  characterSlug?: MascotSlug | string | null;
  /** Optional owner-approved baseline speed from `voice_profiles.personality_profile.approvedSpeed`. */
  baselineSpeed?: number | null;
  pauseBeforeMs?: number | null;
  pauseAfterMs?: number | null;
  interruptionMode?: InterruptionMode | null;
}

export interface MappedExpressiveCueResult {
  /** Strictly validated fields actually supported by Kiosapi.id `POST /v1/audio/speech`. */
  providerPayload: {
    speed: number;
  };
  /** Local FFmpeg / Timeline mixing controls (never sent as invented API params). */
  postProcessMix: {
    emotion: CanonicalDialogueEmotion;
    rawEmotion: string | null;
    baselineSpeed: number;
    emotionSpeedDelta: number;
    speedSource: "explicit_override" | "baseline_plus_emotion";
    pauseBeforeMs: number;
    pauseAfterMs: number;
    interruptionMode: InterruptionMode;
    gainDb: number;
    overlapLeadMs: number;
    volumeControlEngine: "ffmpeg";
    pitchControlSupported: false;
    intonationControlSupported: false;
  };
  emotionNormalization: NormalizedDialogueEmotionResult;
  warning: string | null;
  apiLimitationNote: string;
}

export const EMOTION_EXPRESSIVE_PROFILES: Readonly<
  Record<CanonicalDialogueEmotion, { speedDelta: number; gainDb: number }>
> = {
  neutral: { speedDelta: 0.0, gainDb: 0 },
  calm: { speedDelta: -0.06, gainDb: -0.5 },
  warm: { speedDelta: -0.04, gainDb: 0 },
  cold: { speedDelta: -0.08, gainDb: -0.5 },
  irritated: { speedDelta: 0.04, gainDb: 0.5 },
  sharp: { speedDelta: 0.05, gainDb: 0.5 },
  focused: { speedDelta: -0.02, gainDb: 0 },
  serious: { speedDelta: -0.05, gainDb: 0 },
  energetic: { speedDelta: 0.12, gainDb: 1.0 },
  playful: { speedDelta: 0.08, gainDb: 0.5 },
  mischievous: { speedDelta: 0.1, gainDb: 0.5 },
  excited: { speedDelta: 0.15, gainDb: 1.0 },
  whisper: { speedDelta: -0.12, gainDb: -3.5 },
  urgent: { speedDelta: 0.18, gainDb: 1.5 },
  tense: { speedDelta: 0.06, gainDb: 0.5 },
  angry: { speedDelta: 0.1, gainDb: 1.5 },
  sad: { speedDelta: -0.1, gainDb: -1.5 },
};

export function clampKiosApiIdSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return 1.0;
  const clamped = Math.max(KIOSAPI_ID_SPEED_MIN, Math.min(KIOSAPI_ID_SPEED_MAX, speed));
  return Math.round(clamped * 100) / 100;
}

export function clampExpressiveSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return 1.0;
  const clamped = Math.max(EXPRESSIVE_SPEED_MIN, Math.min(EXPRESSIVE_SPEED_MAX, speed));
  return Math.round(clamped * 100) / 100;
}

export function getCharacterBaselineSpeed(
  characterSlug?: string | null,
  approvedSpeed?: number | null
): number {
  if (typeof approvedSpeed === "number" && Number.isFinite(approvedSpeed) && approvedSpeed > 0) {
    return clampExpressiveSpeed(approvedSpeed);
  }
  const normalized = (characterSlug ?? "").trim().toLowerCase();
  if (normalized === "neoz" || normalized === "vara" || normalized === "yuji") {
    return MASCOT_BASELINE_SPEEDS[normalized];
  }
  return 1.0;
}

/**
 * Normalizes Indonesian or English dialogue emotions to the 17 canonical values.
 * NEVER silently converts unknown emotions to `neutral`: unknown values ALWAYS emit
 * `wasUnknownFallback: true` and an explicit `warning` string.
 */
export function normalizeDialogueEmotion(
  rawEmotion: string | null | undefined
): NormalizedDialogueEmotionResult {
  const trimmed = typeof rawEmotion === "string" ? rawEmotion.trim() : "";
  if (!trimmed) {
    return {
      rawEmotion: null,
      canonicalEmotion: "neutral",
      wasAliased: false,
      wasUnknownFallback: false,
      matchedAlias: null,
      warning: null,
    };
  }

  const normalizedKey = trimmed.toLowerCase().replace(/[\s-]+/g, "_");
  if (CANONICAL_EMOTION_SET.has(normalizedKey)) {
    return {
      rawEmotion: trimmed,
      canonicalEmotion: normalizedKey as CanonicalDialogueEmotion,
      wasAliased: false,
      wasUnknownFallback: false,
      matchedAlias: null,
      warning: null,
    };
  }

  const aliased = INDONESIAN_EMOTION_ALIASES[normalizedKey];
  if (aliased) {
    return {
      rawEmotion: trimmed,
      canonicalEmotion: aliased,
      wasAliased: true,
      wasUnknownFallback: false,
      matchedAlias: normalizedKey,
      warning: null,
    };
  }

  return {
    rawEmotion: trimmed,
    canonicalEmotion: "neutral",
    wasAliased: false,
    wasUnknownFallback: true,
    matchedAlias: null,
    warning: `Emosi tidak dikenal "${trimmed}" tidak termasuk dalam 17 emosi kanonik atau alias Bahasa Indonesia; dinormalisasi secara eksplisit ke "neutral" (delta kecepatan 0.00).`,
  };
}

export function normalizeInterruptionMode(
  mode: string | null | undefined
): InterruptionMode {
  if (mode === "tight_turn" || mode === "overlap_interrupt") return mode;
  return "none";
}

/**
 * Safely maps internal expressive dialogue cue controls to ONLY OpenAPI-verified
 * Kiosapi.id fields (`speed`) plus local timeline/FFmpeg mixing metadata.
 * - Combines mascot baseline speed (`approvedSpeed` or canonical mascot baseline) with
 *   bounded scene emotion delta clamped strictly to `0.75–1.35`.
 * - Preserves explicit OpenAPI speed override clamping (`0.25–4.0`) when `cue.speed` is supplied.
 * - NEVER invents unsupported Kiosapi.id fields (`emotion`, `pitch`, `intonation`, `language_boost`, or SSML).
 * - Volume is handled solely by FFmpeg; pitch and intonation are explicitly marked unsupported by API.
 */
export function mapExpressiveCueToProviderAndMix(
  cue: ExpressiveDialogueCueConfig
): MappedExpressiveCueResult {
  const emotionNormalization = normalizeDialogueEmotion(cue.emotion);
  const profile = EMOTION_EXPRESSIVE_PROFILES[emotionNormalization.canonicalEmotion];

  const hasBaselineContext =
    (typeof cue.baselineSpeed === "number" &&
      Number.isFinite(cue.baselineSpeed) &&
      cue.baselineSpeed > 0) ||
    Boolean(cue.characterSlug && cue.characterSlug.trim().length > 0);
  const baselineSpeed = hasBaselineContext
    ? getCharacterBaselineSpeed(cue.characterSlug, cue.baselineSpeed)
    : 1.0;

  const hasExplicitSpeed = typeof cue.speed === "number" && Number.isFinite(cue.speed);
  const speed = hasExplicitSpeed
    ? clampKiosApiIdSpeed(cue.speed as number)
    : clampExpressiveSpeed(baselineSpeed + profile.speedDelta);

  const interruptionMode = normalizeInterruptionMode(cue.interruptionMode);
  const pauseBeforeMs =
    typeof cue.pauseBeforeMs === "number" && Number.isFinite(cue.pauseBeforeMs)
      ? Math.max(0, Math.min(5000, Math.round(cue.pauseBeforeMs)))
      : interruptionMode === "tight_turn"
        ? 80
        : interruptionMode === "overlap_interrupt"
          ? 0
          : 150;
  const pauseAfterMs =
    typeof cue.pauseAfterMs === "number" && Number.isFinite(cue.pauseAfterMs)
      ? Math.max(0, Math.min(5000, Math.round(cue.pauseAfterMs)))
      : 180;
  const overlapLeadMs = interruptionMode === "overlap_interrupt" ? 250 : 0;

  return {
    providerPayload: { speed },
    postProcessMix: {
      emotion: emotionNormalization.canonicalEmotion,
      rawEmotion: emotionNormalization.rawEmotion,
      baselineSpeed,
      emotionSpeedDelta: profile.speedDelta,
      speedSource: hasExplicitSpeed ? "explicit_override" : "baseline_plus_emotion",
      pauseBeforeMs,
      pauseAfterMs,
      interruptionMode,
      gainDb: profile.gainDb,
      overlapLeadMs,
      volumeControlEngine: "ffmpeg",
      pitchControlSupported: false,
      intonationControlSupported: false,
    },
    emotionNormalization,
    warning: emotionNormalization.warning,
    apiLimitationNote:
      "Kiosapi.id POST /v1/audio/speech hanya mendukung parameter speed (tidak mendukung emotion, pitch, intonation, language_boost, atau SSML). Delta emosi + baseline maskot di-clamp ke 0.75–1.35; volume, jeda, dan overlap ditangani deterministik oleh timeline & FFmpeg.",
  };
}

/**
 * Pure TypeScript NIST FIPS 180-4 SHA-256 hex digest (works identically across
 * Node.js, Edge, and Client Components without importing `node:crypto`).
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256HexIsomorphic(input: string | Uint8Array): string {
  const bytes =
    typeof input === "string" ? new TextEncoder().encode(input) : input;
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let i = 0; i < paddedLen; i += 64) {
    for (let t = 0; t < 16; t += 1) {
      w[t] = view.getUint32(i + t * 4, false);
    }
    for (let t = 16; t < 64; t += 1) {
      const s0 =
        ((w[t - 15]! >>> 7) | (w[t - 15]! << 25)) ^
        ((w[t - 15]! >>> 18) | (w[t - 15]! << 14)) ^
        (w[t - 15]! >>> 3);
      const s1 =
        ((w[t - 2]! >>> 17) | (w[t - 2]! << 15)) ^
        ((w[t - 2]! >>> 19) | (w[t - 2]! << 13)) ^
        (w[t - 2]! >>> 10);
      w[t] = (w[t - 16]! + s0 + w[t - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let t = 0; t < 64; t += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[t]! + w[t]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
}

export interface VoiceIdempotencyParams {
  userId: string;
  scopeId: string;
  cueId: string;
  voiceId: string;
  modelId: KiosApiIdTtsModelId;
  language: "id" | "en" | SpokenLanguageCode;
  text: string;
  speed: number;
  responseFormat?: "mp3" | "wav" | "opus" | "aac" | "flac";
}

/**
 * Deterministic SHA-256 idempotency hash preventing duplicate TTS synthesis & billing
 * across retries or double-clicks (Phase 5 WS 5.7).
 */
export function computeVoiceSynthesisIdempotencyKey(
  params: VoiceIdempotencyParams
): string {
  const normalizedLang =
    params.language === "en" || params.language === "en-US" ? "en-US" : "id-ID";
  const normalizedText = params.text.trim().replace(/\s+/g, " ");
  const clampedSpeed = clampKiosApiIdSpeed(params.speed).toFixed(2);
  const canonical = JSON.stringify({
    v: 1,
    userId: params.userId.trim().toLowerCase(),
    scopeId: params.scopeId.trim(),
    cueId: params.cueId.trim(),
    voiceId: params.voiceId.trim(),
    modelId: params.modelId,
    language: normalizedLang,
    normalizedText,
    speed: clampedSpeed,
    responseFormat: params.responseFormat ?? "mp3",
  });
  return sha256HexIsomorphic(canonical);
}

export interface VoiceBatchEstimateItemInput {
  itemId: string;
  characterSlug: string;
  voiceId: string;
  modelId: KiosApiIdTtsModelId;
  language: "id" | "en" | SpokenLanguageCode;
  text: string;
  /** True when an identical persisted take already exists and will be reused at Rp 0. */
  willDeduplicateCacheHit?: boolean;
}

export interface VoiceBatchCapEstimateResult {
  currency: "IDR";
  totalItems: number;
  billableItems: number;
  deduplicatedCacheHitItems: number;
  totalChars: number;
  billableChars: number;
  grossIdr: number;
  netIdr: number;
  discountPct: number;
  maxCapIdr: number | null;
  capStatus: "no_cap" | "within_cap" | "near_cap" | "exceeds_cap";
  capUtilizationPct: number | null;
  exceededByIdr: number;
  byCharacter: Record<string, { items: number; billableChars: number; netIdr: number }>;
  byLanguage: Record<"id-ID" | "en-US", { items: number; billableChars: number; netIdr: number }>;
  byModel: Record<KiosApiIdTtsModelId, { items: number; billableChars: number; netIdr: number }>;
  pricingDisclaimer: string;
}

/**
 * Transparent IDR voice batch cost estimator with explicit cap check and
 * Rp 0 deduplication credit (Phase 5 WS 5.8).
 */
export function estimateVoiceBatchWithCapIdr(params: {
  items: VoiceBatchEstimateItemInput[];
  discountPct?: number;
  maxCapIdr?: number | null;
  warningThresholdPct?: number;
}): VoiceBatchCapEstimateResult {
  const discountPct = Math.max(0, Math.min(100, params.discountPct ?? 0));
  const warningThresholdPct = Math.max(50, Math.min(99, params.warningThresholdPct ?? 80));
  const byCharacter: Record<string, { items: number; billableChars: number; netIdr: number }> = {};
  const byLanguage: Record<"id-ID" | "en-US", { items: number; billableChars: number; netIdr: number }> = {
    "id-ID": { items: 0, billableChars: 0, netIdr: 0 },
    "en-US": { items: 0, billableChars: 0, netIdr: 0 },
  };
  const byModel: Record<KiosApiIdTtsModelId, { items: number; billableChars: number; netIdr: number }> = {
    "xai/grok-tts": { items: 0, billableChars: 0, netIdr: 0 },
    "minimax/speech-2.8-turbo": { items: 0, billableChars: 0, netIdr: 0 },
    "minimax/speech-2.8-hd": { items: 0, billableChars: 0, netIdr: 0 },
  };

  let totalChars = 0;
  let billableChars = 0;
  let billableItems = 0;
  let deduplicatedCacheHitItems = 0;
  let grossIdr = 0;
  let netIdr = 0;

  for (const item of params.items) {
    const chars = item.text.trim().length;
    totalChars += chars;
    const langKey: "id-ID" | "en-US" =
      item.language === "en" || item.language === "en-US" ? "en-US" : "id-ID";
    const slug = item.characterSlug.trim().toLowerCase() || "unknown";

    if (!byCharacter[slug]) {
      byCharacter[slug] = { items: 0, billableChars: 0, netIdr: 0 };
    }
    byCharacter[slug]!.items += 1;
    byLanguage[langKey].items += 1;
    byModel[item.modelId].items += 1;

    if (item.willDeduplicateCacheHit) {
      deduplicatedCacheHitItems += 1;
      continue;
    }

    billableItems += 1;
    billableChars += chars;
    const cost = calculateKiosApiIdTtsCostIdr({
      modelId: item.modelId,
      inputChars: chars,
      discountPct,
    });
    grossIdr += cost.grossIdr;
    netIdr += cost.netIdr;

    byCharacter[slug]!.billableChars += chars;
    byCharacter[slug]!.netIdr = Math.round((byCharacter[slug]!.netIdr + cost.netIdr) * 100) / 100;
    byLanguage[langKey].billableChars += chars;
    byLanguage[langKey].netIdr = Math.round((byLanguage[langKey].netIdr + cost.netIdr) * 100) / 100;
    byModel[item.modelId].billableChars += chars;
    byModel[item.modelId].netIdr = Math.round((byModel[item.modelId].netIdr + cost.netIdr) * 100) / 100;
  }

  grossIdr = Math.round(grossIdr * 100) / 100;
  netIdr = Math.round(netIdr * 100) / 100;

  const maxCapIdr =
    typeof params.maxCapIdr === "number" && Number.isFinite(params.maxCapIdr) && params.maxCapIdr >= 0
      ? params.maxCapIdr
      : null;

  let capStatus: VoiceBatchCapEstimateResult["capStatus"] = "no_cap";
  let capUtilizationPct: number | null = null;
  let exceededByIdr = 0;

  if (maxCapIdr !== null) {
    capUtilizationPct =
      maxCapIdr === 0
        ? netIdr > 0
          ? 100
          : 0
        : Math.round((netIdr / maxCapIdr) * 1000) / 10;
    if (netIdr > maxCapIdr) {
      capStatus = "exceeds_cap";
      exceededByIdr = Math.round((netIdr - maxCapIdr) * 100) / 100;
    } else if (capUtilizationPct >= warningThresholdPct) {
      capStatus = "near_cap";
    } else {
      capStatus = "within_cap";
    }
  }

  return {
    currency: "IDR",
    totalItems: params.items.length,
    billableItems,
    deduplicatedCacheHitItems,
    totalChars,
    billableChars,
    grossIdr,
    netIdr,
    discountPct,
    maxCapIdr,
    capStatus,
    capUtilizationPct,
    exceededByIdr,
    byCharacter,
    byLanguage,
    byModel,
    pricingDisclaimer:
      "Tarif referensi Kiosapi.id: Turbo Rp 2.500/1.000 karakter & HD Rp 4.000/1.000 karakter (estimasi historis; selalu verifikasi saldo & tarif aktual sebelum menyetujui generasi berbayar).",
  };
}

export function assertVoiceBudgetCap(estimate: VoiceBatchCapEstimateResult): void {
  if (estimate.capStatus === "exceeds_cap" && estimate.maxCapIdr !== null) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Voice budget cap exceeded: estimated Rp ${Math.ceil(estimate.netIdr).toLocaleString("id-ID")} exceeds approved cap Rp ${Math.floor(estimate.maxCapIdr).toLocaleString("id-ID")} (over by Rp ${Math.ceil(estimate.exceededByIdr).toLocaleString("id-ID")}).`,
    });
  }
}

export type LanguageAuditionState =
  | "approved_real_audition"
  | "real_audition_completed_pending_lock"
  | "audition_required"
  | "unverified";

export interface AuditionLanguageEvidenceInput {
  characterSlug: string;
  voiceId: string;
  language: "id" | "en";
  provider: string;
  isMockPreview: boolean;
  playbackCompletedAt: string | null;
  listenedAt: string | null;
}

export interface MascotBilingualAuditionStatus {
  characterSlug: MascotSlug | string;
  voiceId: KiosApiIdIndonesianVoiceId | null;
  sameVoiceAcrossLanguages: boolean;
  idStatus: LanguageAuditionState;
  enStatus: LanguageAuditionState;
  idRealCompletedAuditionCount: number;
  enRealCompletedAuditionCount: number;
  mockPreviewAuditionCount: number;
  testedLanguages: Array<"id-ID" | "en-US">;
  pendingLanguages: Array<"id-ID" | "en-US">;
  languageBoostSupported: false;
  disclosure: string;
}

/**
 * Computes honest per-language (`id-ID` & `en-US`) audition readiness strictly from
 * completed, non-mock `kiosapi_id` auditions in `voice_auditions`.
 * - Mock previews NEVER count as real language verification.
 * - English is NEVER claimed as approved/supported prior to a real completed non-mock `en` audition
 *   using the exact same Voice ID.
 * - Never invents `language_boost`.
 */
export function computeMascotBilingualAuditionStatus(params: {
  characterSlug: MascotSlug | string;
  approvedVoiceId: KiosApiIdIndonesianVoiceId | null;
  isLocked: boolean;
  auditions: readonly AuditionLanguageEvidenceInput[];
}): MascotBilingualAuditionStatus {
  const normalizedSlug = params.characterSlug.trim().toLowerCase();
  const charAuditions = params.auditions.filter(
    (a) => a.characterSlug.trim().toLowerCase() === normalizedSlug
  );

  const mockPreviewAuditionCount = charAuditions.filter(
    (a) => a.isMockPreview || a.provider !== "kiosapi_id"
  ).length;

  const realCompleted = charAuditions.filter((a) => {
    if (a.isMockPreview || a.provider !== "kiosapi_id") return false;
    if (!a.playbackCompletedAt || !a.listenedAt) return false;
    if (params.isLocked && params.approvedVoiceId) {
      return a.voiceId === params.approvedVoiceId;
    }
    return true;
  });

  const idRealCompletedAuditionCount = realCompleted.filter((a) => a.language === "id").length;
  const enRealCompletedAuditionCount = realCompleted.filter((a) => a.language === "en").length;

  const hasLockedVoice = Boolean(params.isLocked && params.approvedVoiceId);
  const idStatus: LanguageAuditionState = hasLockedVoice
    ? idRealCompletedAuditionCount > 0
      ? "approved_real_audition"
      : "audition_required"
    : idRealCompletedAuditionCount > 0
      ? "real_audition_completed_pending_lock"
      : "unverified";

  const enStatus: LanguageAuditionState = hasLockedVoice
    ? enRealCompletedAuditionCount > 0
      ? "approved_real_audition"
      : "audition_required"
    : enRealCompletedAuditionCount > 0
      ? "real_audition_completed_pending_lock"
      : "unverified";

  const testedLanguages: Array<"id-ID" | "en-US"> = [];
  const pendingLanguages: Array<"id-ID" | "en-US"> = [];

  if (idRealCompletedAuditionCount > 0) {
    testedLanguages.push("id-ID");
  } else {
    pendingLanguages.push("id-ID");
  }
  if (enRealCompletedAuditionCount > 0) {
    testedLanguages.push("en-US");
  } else {
    pendingLanguages.push("en-US");
  }

  let disclosure: string;
  if (!hasLockedVoice) {
    disclosure =
      "Belum ada Voice ID terkunci untuk karakter ini. Audisi nyata (bukan mock) pada id-ID dan en-US diperlukan sebelum persetujuan owner. Parameter language_boost tidak tersedia di KiosAPI.id.";
  } else if (enRealCompletedAuditionCount > 0 && idRealCompletedAuditionCount > 0) {
    disclosure = `Voice ID ${params.approvedVoiceId} dipertahankan konsisten untuk id-ID dan en-US dan keduanya telah melalui audisi KiosAPI.id non-mock yang selesai diputar. Parameter language_boost tidak digunakan.`;
  } else if (idRealCompletedAuditionCount > 0) {
    disclosure = `Voice ID ${params.approvedVoiceId} telah diaudisi & dikunci untuk id-ID. Pergantian ke en-US mempertahankan Voice ID yang sama tanpa substitusi, namun pelafalan en-US masih memerlukan audisi nyata non-mock (parameter language_boost tidak tersedia).`;
  } else {
    disclosure = `Voice ID ${params.approvedVoiceId} dikunci, namun bukti audisi nyata per bahasa belum lengkap; selesaikan audisi nyata pada bahasa yang tertunda.`;
  }

  return {
    characterSlug: normalizedSlug,
    voiceId: hasLockedVoice ? params.approvedVoiceId : null,
    sameVoiceAcrossLanguages: hasLockedVoice,
    idStatus,
    enStatus,
    idRealCompletedAuditionCount,
    enRealCompletedAuditionCount,
    mockPreviewAuditionCount,
    testedLanguages,
    pendingLanguages,
    languageBoostSupported: false,
    disclosure,
  };
}

export interface BilingualVoiceConsistencyCheck {
  characterSlug: MascotSlug | string;
  voiceId: KiosApiIdIndonesianVoiceId | null;
  idSupported: boolean;
  enSupported: "approved" | "audition_required" | "unverified";
  sameVoiceAcrossLanguages: boolean;
  silentlySubstituted: false;
  languageBoostSupported: false;
  disclosure: string;
}

/**
 * Validates bilingual voice consistency for `id-ID` and `en-US` without
 * silently substituting another character's voice, claiming unverified EN quality,
 * or inventing `language_boost`.
 */
export function checkBilingualVoiceConsistency(params: {
  characterSlug: MascotSlug | string;
  voiceId: KiosApiIdIndonesianVoiceId | null;
  hasEnglishAuditionApproved?: boolean;
}): BilingualVoiceConsistencyCheck {
  const hasVoice = Boolean(params.voiceId);
  const enSupported: BilingualVoiceConsistencyCheck["enSupported"] = !hasVoice
    ? "unverified"
    : params.hasEnglishAuditionApproved === true
      ? "approved"
      : "audition_required";

  return {
    characterSlug: params.characterSlug,
    voiceId: params.voiceId,
    idSupported: hasVoice,
    enSupported,
    sameVoiceAcrossLanguages: hasVoice,
    silentlySubstituted: false,
    languageBoostSupported: false,
    disclosure: !hasVoice
      ? "Belum ada Voice ID yang disetujui owner. Tidak ada auto-select atau substitusi suara."
      : enSupported === "approved"
        ? `Voice ID ${params.voiceId} tetap dipertahankan konsisten untuk id-ID dan en-US berdasarkan audisi nyata non-mock yang disetujui owner (tanpa language_boost).`
        : `Voice ID ${params.voiceId} adalah preset native Bahasa Indonesia Kiosapi.id; pergantian ke en-US mempertahankan Voice ID yang sama tanpa substitusi, namun pelafalan en-US tetap perlu diaudisi nyata oleh owner sebelum produksi final (language_boost tidak tersedia).`,
  };
}
