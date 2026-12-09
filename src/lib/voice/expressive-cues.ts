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

export type InterruptionMode = "none" | "tight_turn" | "overlap_interrupt";

export interface ExpressiveDialogueCueConfig {
  emotion?: string | null;
  speed?: number | null;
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
    emotion: string;
    pauseBeforeMs: number;
    pauseAfterMs: number;
    interruptionMode: InterruptionMode;
    gainDb: number;
    overlapLeadMs: number;
  };
  apiLimitationNote: string;
}

const EMOTION_TEMPO_NUDGE: Record<string, { speed: number; gainDb: number }> = {
  neutral: { speed: 1.0, gainDb: 0 },
  calm: { speed: 0.94, gainDb: -0.5 },
  warm: { speed: 0.96, gainDb: 0 },
  cold: { speed: 0.92, gainDb: -0.5 },
  irritated: { speed: 1.04, gainDb: 0.5 },
  sharp: { speed: 1.05, gainDb: 0.5 },
  energetic: { speed: 1.12, gainDb: 1.0 },
  playful: { speed: 1.08, gainDb: 0.5 },
  mischievous: { speed: 1.1, gainDb: 0.5 },
  excited: { speed: 1.15, gainDb: 1.0 },
  whisper: { speed: 0.88, gainDb: -3.5 },
  urgent: { speed: 1.18, gainDb: 1.5 },
  serious: { speed: 0.95, gainDb: 0 },
};

export function clampKiosApiIdSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return 1.0;
  const clamped = Math.max(KIOSAPI_ID_SPEED_MIN, Math.min(KIOSAPI_ID_SPEED_MAX, speed));
  return Math.round(clamped * 100) / 100;
}

export function normalizeInterruptionMode(
  mode: string | null | undefined
): InterruptionMode {
  if (mode === "tight_turn" || mode === "overlap_interrupt") return mode;
  return "none";
}

/**
 * Safely maps internal expressive dialogue cue controls to ONLY OpenAPI-verified
 * Kiosapi.id fields (`speed` in [0.25, 4.0]) plus local timeline/FFmpeg mixing metadata.
 * Never invents unsupported Kiosapi.id fields (`emotion`, `pitch`, SSML tags).
 */
export function mapExpressiveCueToProviderAndMix(
  cue: ExpressiveDialogueCueConfig
): MappedExpressiveCueResult {
  const emotionKey = (cue.emotion ?? "neutral").trim().toLowerCase() || "neutral";
  const profile = EMOTION_TEMPO_NUDGE[emotionKey] ?? EMOTION_TEMPO_NUDGE.neutral!;

  const speed =
    typeof cue.speed === "number" && Number.isFinite(cue.speed)
      ? clampKiosApiIdSpeed(cue.speed)
      : clampKiosApiIdSpeed(profile.speed);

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
      emotion: emotionKey,
      pauseBeforeMs,
      pauseAfterMs,
      interruptionMode,
      gainDb: profile.gainDb,
      overlapLeadMs,
    },
    apiLimitationNote:
      "Kiosapi.id POST /v1/audio/speech accepts speed (0.25-4.0) only; pause, interruption overlap, and gain are applied deterministically in the studio timeline and FFmpeg mixer.",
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

export interface BilingualVoiceConsistencyCheck {
  characterSlug: MascotSlug | string;
  voiceId: KiosApiIdIndonesianVoiceId | null;
  idSupported: boolean;
  enSupported: "audition_required" | "unverified";
  sameVoiceAcrossLanguages: boolean;
  silentlySubstituted: false;
  disclosure: string;
}

/**
 * Validates bilingual voice consistency for `id-ID` and `en-US` without
 * silently substituting another character's voice or claiming unverified EN quality.
 */
export function checkBilingualVoiceConsistency(params: {
  characterSlug: MascotSlug | string;
  voiceId: KiosApiIdIndonesianVoiceId | null;
  hasEnglishAuditionApproved?: boolean;
}): BilingualVoiceConsistencyCheck {
  const hasVoice = Boolean(params.voiceId);
  return {
    characterSlug: params.characterSlug,
    voiceId: params.voiceId,
    idSupported: hasVoice,
    enSupported: hasVoice ? "audition_required" : "unverified",
    sameVoiceAcrossLanguages: hasVoice,
    silentlySubstituted: false,
    disclosure: !hasVoice
      ? "Belum ada Voice ID yang disetujui owner. Tidak ada auto-select atau substitusi suara."
      : params.hasEnglishAuditionApproved
        ? `Voice ID ${params.voiceId} tetap dipertahankan konsisten untuk id-ID dan en-US sesuai audisi bilingual yang disetujui owner.`
        : `Voice ID ${params.voiceId} adalah preset native Bahasa Indonesia Kiosapi.id; pergantian ke en-US mempertahankan Voice ID yang sama tanpa substitusi, namun pelafalan en-US tetap perlu diaudisi owner sebelum produksi final.`,
  };
}
