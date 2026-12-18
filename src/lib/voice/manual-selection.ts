import type { MascotSlug } from "@/lib/mascots/official-mascots";
import {
  KIOSAPI_ID_TTS_IDR_PER_1K_CHARS,
  PRIMARY_TTS_MODEL_ID,
  roundIdr,
  roundUsd,
} from "@/lib/providers/cost-calculator";
import type { TtsProviderId } from "@/lib/providers/owner-selection-types";
import {
  KIOSAPI_ID_GROK_VOICE_PRESETS,
  KIOSAPI_ID_INDONESIAN_VOICE_PRESETS,
} from "@/lib/providers/voice-presets";

/**
 * Pure, client-safe extensible catalog, persona compatibility checker, and cost estimator
 * for Manual AI Voice Provider & Model Selection.
 *
 * Architectural guarantees (mirroring `src/lib/video/manual-selection.ts`):
 *   1. ZERO server secrets, ZERO `next/headers`, ZERO fake providers or invented models.
 *   2. Extensible descriptor design: future verified voice providers plug into
 *      `MANUAL_VOICE_PROVIDER_CATALOG` + `src/lib/voice/provider-registry.ts` without rewriting UI.
 *   3. Honest pricing & currency isolation: NEVER fabricates prices or mixes USD with IDR.
 *   4. Strict Voice Persona Compatibility: NEVER silently replaces locked Neoz/Vara/Yuji Voice IDs
 *      with default voices or mutates Voice Bible approval/lock state.
 */

export type VoiceProviderId = TtsProviderId;
export type VoiceCurrency = "IDR" | "USD";

export type VoiceConnectionStatus =
  | "connected"
  | "unavailable"
  | "auth_error"
  | "model_unavailable"
  | "unknown";

export type VoiceModelAvailabilityStatus =
  | "verified"
  | "temporarily_unavailable"
  | "documentation_pending"
  | "credentials_required";

export type VoiceMappingFamily = "grok_builtin_5" | "minimax_indonesian_9";

export interface VoiceModelPricingSpec {
  available: boolean;
  verified: boolean;
  currency: VoiceCurrency;
  billingUnit: "per_1k_chars" | "per_request" | "per_second" | "unknown";
  unitRate: number | null;
  source: string;
  verifiedAt: string;
  uncertaintyNotesId: readonly string[];
  uncertaintyNotesEn: readonly string[];
}

export interface VoiceModelDescriptor {
  provider: VoiceProviderId;
  modelId: string;
  compositeId: string;
  displayName: string;
  availabilityStatus: VoiceModelAvailabilityStatus;
  /** True ONLY when model is verified and safe for live paid execution right now. */
  executable: boolean;
  legacy: boolean;
  descriptionId: string;
  descriptionEn: string;
  currency: VoiceCurrency;
  supportsSpeechGeneration: true;
  supportedLanguages: readonly ("id" | "en")[];
  supportedVoiceIds: readonly string[];
  voiceMappingFamily: VoiceMappingFamily;
  supportedFormats: readonly ("mp3" | "wav" | "opus" | "aac" | "flac")[];
  defaultFormat: "mp3";
  maxInputChars: number;
  speedRange: readonly [number, number];
  supportedParameters: readonly string[];
  pricing: VoiceModelPricingSpec;
}

export interface VoiceProviderDescriptor {
  id: VoiceProviderId;
  displayName: string;
  shortLabel: string;
  currency: VoiceCurrency;
  baseUrl: string;
  requiredEnvVar: string;
  supportsLiveBalanceApi: boolean;
  supportsConnectionCheck: boolean;
  models: readonly VoiceModelDescriptor[];
}

export interface VoiceProviderBalanceSummary {
  available: number | null;
  currency: VoiceCurrency;
  status: "live" | "manual_snapshot" | "stale" | "unavailable";
  capturedAt: string | null;
  noteId: string;
  noteEn: string;
}

export interface ConfiguredVoiceProviderOption {
  id: VoiceProviderId;
  displayName: string;
  shortLabel: string;
  currency: VoiceCurrency;
  configured: true;
  connectionStatus: VoiceConnectionStatus;
  connectionMessage: string | null;
  supportsLiveBalanceApi: boolean;
  balance: VoiceProviderBalanceSummary;
  models: readonly VoiceModelDescriptor[];
}

const GROK_VOICE_IDS = KIOSAPI_ID_GROK_VOICE_PRESETS.map((v) => v.id);
const LEGACY_MINIMAX_VOICE_IDS = KIOSAPI_ID_INDONESIAN_VOICE_PRESETS.map((v) => v.id);

/**
 * Authoritative catalog of voice providers backed by ACTUAL working adapters in this repository.
 *
 * Honest disclosure:
 *   - Only `kiosapi_id` currently has an active verified TTS adapter (`KiosApiIdAdapter`,
 *     `POST https://api.kiosapi.id/v1/audio/speech`) and server credentials (`KIOS_ID_API_KEY`).
 *   - `kiosapi` (KiosAPI.com) audio models remain `documentation_pending` with no verified endpoint
 *     or Audio-group key, so KiosAPI.com is NOT listed as a selectable voice provider.
 *   - Legacy `minimax/speech-2.8-turbo` & `minimax/speech-2.8-hd` are adapter-backed on Kiosapi.id
 *     but honestly flagged `temporarily_unavailable` (`executable: false`) due to upstream HTTP 502.
 */
export const MANUAL_VOICE_PROVIDER_CATALOG: readonly VoiceProviderDescriptor[] = [
  {
    id: "kiosapi_id",
    displayName: "Kiosapi.id",
    shortLabel: "Kiosapi.id (IDR)",
    currency: "IDR",
    baseUrl: "https://api.kiosapi.id/v1",
    requiredEnvVar: "KIOS_ID_API_KEY",
    supportsLiveBalanceApi: true,
    supportsConnectionCheck: true,
    models: [
      {
        provider: "kiosapi_id",
        modelId: "xai/grok-tts",
        compositeId: "kiosapi_id:xai/grok-tts",
        displayName: "Grok TTS (xai/grok-tts)",
        availabilityStatus: "verified",
        executable: true,
        legacy: false,
        descriptionId:
          "Model TTS utama aktif via Kiosapi.id — 5 preset bawaan (leo, ara, rex, eve, sal), dukungan Bahasa Indonesia (id) & Inggris (en), output MP3 terverifikasi.",
        descriptionEn:
          "Active primary TTS model via Kiosapi.id — 5 built-in presets (leo, ara, rex, eve, sal), native Indonesian (id) & English (en), verified MP3 output.",
        currency: "IDR",
        supportsSpeechGeneration: true,
        supportedLanguages: ["id", "en"],
        supportedVoiceIds: GROK_VOICE_IDS,
        voiceMappingFamily: "grok_builtin_5",
        supportedFormats: ["mp3", "wav", "opus", "aac", "flac"],
        defaultFormat: "mp3",
        maxInputChars: 8000,
        speedRange: [0.25, 4.0],
        supportedParameters: [
          "model",
          "input (1..8000 chars)",
          "voice (leo|ara|rex|eve|sal)",
          "language (id|en)",
          "option (standard)",
          "response_format (mp3|wav|opus|aac|flac)",
          "speed (0.25..4.0)",
        ],
        pricing: {
          available: true,
          verified: true,
          currency: "IDR",
          billingUnit: "per_1k_chars",
          unitRate: KIOSAPI_ID_TTS_IDR_PER_1K_CHARS["xai/grok-tts"],
          source: "https://api.kiosapi.id/openapi.json + live X-Kiosapi-Cost-IDR header",
          verifiedAt: "2026-12-14",
          uncertaintyNotesId: [
            "Tarif terverifikasi Rp 500 per 1.000 karakter input sebelum diskon tier akun Kiosapi.id. Tagihan aktual dikonfirmasi dari header X-Kiosapi-Cost-IDR.",
            "Grok TTS menggunakan 5 preset bawaan (leo, ara, rex, eve, sal) tanpa voice cloning kustom; emosi/tempo diarahkan melalui parameter speed & tanda baca natural.",
          ],
          uncertaintyNotesEn: [
            "Verified rate Rp 500 per 1,000 input characters before Kiosapi.id tier discounts. Actual charge is confirmed via X-Kiosapi-Cost-IDR header.",
            "Grok TTS provides 5 built-in presets (leo, ara, rex, eve, sal) without custom cloning; pacing and delivery use speed and natural punctuation.",
          ],
        },
      },
      {
        provider: "kiosapi_id",
        modelId: "minimax/speech-2.8-turbo",
        compositeId: "kiosapi_id:minimax/speech-2.8-turbo",
        displayName: "MiniMax Speech 2.8 Turbo — Legacy (Unavailable)",
        availabilityStatus: "temporarily_unavailable",
        executable: false,
        legacy: true,
        descriptionId:
          "Model legacy Kiosapi.id dengan 9 preset Indonesia (Indonesian_*). Saat ini tidak tersedia (12/12 panggilan live gagal HTTP 502 upstream_unavailable) dan terkunci dari eksekusi otomatis.",
        descriptionEn:
          "Legacy Kiosapi.id model with 9 Indonesian presets (Indonesian_*). Currently unavailable (12/12 live calls failed HTTP 502 upstream_unavailable) and blocked from execution until verified recovery.",
        currency: "IDR",
        supportsSpeechGeneration: true,
        supportedLanguages: ["id", "en"],
        supportedVoiceIds: LEGACY_MINIMAX_VOICE_IDS,
        voiceMappingFamily: "minimax_indonesian_9",
        supportedFormats: ["mp3"],
        defaultFormat: "mp3",
        maxInputChars: 8000,
        speedRange: [0.25, 4.0],
        supportedParameters: [
          "model",
          "input (1..8000 chars)",
          "voice (9 Indonesian_* presets)",
          "option (standard)",
          "response_format (mp3)",
          "speed (0.25..4.0)",
        ],
        pricing: {
          available: true,
          verified: true,
          currency: "IDR",
          billingUnit: "per_1k_chars",
          unitRate: KIOSAPI_ID_TTS_IDR_PER_1K_CHARS["minimax/speech-2.8-turbo"],
          source: "Kiosapi.id pricing catalog (Legacy)",
          verifiedAt: "2026-12-14",
          uncertaintyNotesId: [
            "Model berstatus temporarily_unavailable (HTTP 502 upstream_unavailable). Tidak boleh dieksekusi sebelum pemulihan upstream terverifikasi.",
            "Preset Indonesian_* tidak kompatibel dengan Voice ID Grok (leo/ara/rex) yang terkunci.",
          ],
          uncertaintyNotesEn: [
            "Model is marked temporarily_unavailable (HTTP 502 upstream_unavailable). Execution is blocked until upstream recovery is verified.",
            "Indonesian_* presets are incompatible with Grok locked Voice IDs (leo/ara/rex).",
          ],
        },
      },
      {
        provider: "kiosapi_id",
        modelId: "minimax/speech-2.8-hd",
        compositeId: "kiosapi_id:minimax/speech-2.8-hd",
        displayName: "MiniMax Speech 2.8 HD — Legacy (Unavailable)",
        availabilityStatus: "temporarily_unavailable",
        executable: false,
        legacy: true,
        descriptionId:
          "Model legacy HD Kiosapi.id dengan 9 preset Indonesia (Indonesian_*). Saat ini tidak tersedia (2/2 panggilan live gagal HTTP 502 upstream_unavailable).",
        descriptionEn:
          "Legacy HD Kiosapi.id model with 9 Indonesian presets (Indonesian_*). Currently unavailable (2/2 live calls failed HTTP 502 upstream_unavailable).",
        currency: "IDR",
        supportsSpeechGeneration: true,
        supportedLanguages: ["id", "en"],
        supportedVoiceIds: LEGACY_MINIMAX_VOICE_IDS,
        voiceMappingFamily: "minimax_indonesian_9",
        supportedFormats: ["mp3"],
        defaultFormat: "mp3",
        maxInputChars: 8000,
        speedRange: [0.25, 4.0],
        supportedParameters: [
          "model",
          "input (1..8000 chars)",
          "voice (9 Indonesian_* presets)",
          "option (standard)",
          "response_format (mp3)",
          "speed (0.25..4.0)",
        ],
        pricing: {
          available: true,
          verified: true,
          currency: "IDR",
          billingUnit: "per_1k_chars",
          unitRate: KIOSAPI_ID_TTS_IDR_PER_1K_CHARS["minimax/speech-2.8-hd"],
          source: "Kiosapi.id pricing catalog (Legacy HD)",
          verifiedAt: "2026-12-14",
          uncertaintyNotesId: [
            "Model berstatus temporarily_unavailable (HTTP 502 upstream_unavailable). Tidak boleh dieksekusi sebelum pemulihan upstream terverifikasi.",
            "Preset Indonesian_* tidak kompatibel dengan Voice ID Grok (leo/ara/rex) yang terkunci.",
          ],
          uncertaintyNotesEn: [
            "Model is marked temporarily_unavailable (HTTP 502 upstream_unavailable). Execution is blocked until upstream recovery is verified.",
            "Indonesian_* presets are incompatible with Grok locked Voice IDs (leo/ara/rex).",
          ],
        },
      },
    ],
  },
] as const;

export function getVoiceProviderDescriptor(
  providerId: string
): VoiceProviderDescriptor | null {
  return MANUAL_VOICE_PROVIDER_CATALOG.find((p) => p.id === providerId) ?? null;
}

export function getVoiceModelDescriptor(
  providerId: string,
  modelId: string
): VoiceModelDescriptor | null {
  const provider = getVoiceProviderDescriptor(providerId);
  if (!provider) return null;
  const clean = modelId.trim();
  return provider.models.find((m) => m.modelId === clean) ?? null;
}

export function getDefaultVoiceModelDescriptor(
  providerId: VoiceProviderId = "kiosapi_id"
): VoiceModelDescriptor {
  const provider = getVoiceProviderDescriptor(providerId) ?? MANUAL_VOICE_PROVIDER_CATALOG[0]!;
  return provider.models.find((m) => m.executable) ?? provider.models[0]!;
}

export function formatVoiceCurrencyAmount(amount: number, currency: VoiceCurrency): string {
  if (currency === "USD") return `$${amount.toFixed(4)}`;
  return `Rp ${Math.round(amount).toLocaleString("id-ID")}`;
}

export interface ManualVoiceSelectionValidationResult {
  valid: boolean;
  provider: VoiceProviderDescriptor | null;
  model: VoiceModelDescriptor | null;
  errors: string[];
}

/**
 * Pure shape & capability validation checking provider existence, model membership,
 * executable availability, language, audio format, speed, and input char limits.
 */
export function validateManualVoiceSelectionShape(params: {
  provider: string;
  modelId: string;
  language?: "id" | "en";
  responseFormat?: string;
  inputChars?: number;
  speed?: number;
  requireExecutable?: boolean;
}): ManualVoiceSelectionValidationResult {
  const errors: string[] = [];
  const provider = getVoiceProviderDescriptor(params.provider);
  if (!provider) {
    return {
      valid: false,
      provider: null,
      model: null,
      errors: [
        `Provider suara '${params.provider}' tidak memiliki adapter aktif yang terverifikasi di SHAA Productions. Tidak ada fallback otomatis ke provider lain.`,
      ],
    };
  }

  const model = getVoiceModelDescriptor(provider.id, params.modelId);
  if (!model) {
    const validIds = provider.models
      .filter((m) => m.executable)
      .map((m) => m.modelId)
      .join(", ");
    return {
      valid: false,
      provider,
      model: null,
      errors: [
        `Model suara '${params.modelId}' tidak kompatibel dengan provider ${provider.displayName}. Model aktif yang didukung: ${validIds || PRIMARY_TTS_MODEL_ID}.`,
      ],
    };
  }

  if (params.requireExecutable !== false && !model.executable) {
    errors.push(
      `Model suara '${provider.id}:${model.modelId}' berstatus '${model.availabilityStatus}' dan tidak dapat dieksekusi untuk produksi berbayar saat ini. Tidak ada pergantian model otomatis.`
    );
  }

  if (params.language && !model.supportedLanguages.includes(params.language)) {
    errors.push(
      `Bahasa '${params.language}' tidak didukung oleh ${provider.displayName} (${model.modelId}). Didukung: ${model.supportedLanguages.join(", ")}.`
    );
  }

  if (
    params.responseFormat &&
    !model.supportedFormats.includes(
      params.responseFormat as VoiceModelDescriptor["supportedFormats"][number]
    )
  ) {
    errors.push(
      `Format audio '${params.responseFormat}' tidak didukung oleh ${model.modelId}. Didukung: ${model.supportedFormats.join(", ")}.`
    );
  }

  if (
    typeof params.inputChars === "number" &&
    Number.isFinite(params.inputChars) &&
    (params.inputChars < 1 || params.inputChars > model.maxInputChars)
  ) {
    errors.push(
      `Panjang teks (${params.inputChars} karakter) di luar batas ${model.modelId} (1–${model.maxInputChars} karakter).`
    );
  }

  if (
    typeof params.speed === "number" &&
    Number.isFinite(params.speed) &&
    (params.speed < model.speedRange[0] || params.speed > model.speedRange[1])
  ) {
    errors.push(
      `Kecepatan bicara (${params.speed}x) di luar rentang ${model.modelId} (${model.speedRange[0]}–${model.speedRange[1]}x).`
    );
  }

  return {
    valid: errors.length === 0,
    provider,
    model,
    errors,
  };
}

// ============================================================================
// VOICE PERSONA COMPATIBILITY ENGINE (NEOZ, VARA, YUJI — STRICT LOCK PRESERVATION)
// ============================================================================

export interface CanonicalMascotPersonaSpec {
  slug: MascotSlug;
  name: string;
  gender: "male" | "female";
  traitsId: string;
  traitsEn: string;
}

export const CANONICAL_VOICE_PERSONAS: Readonly<
  Record<MascotSlug, CanonicalMascotPersonaSpec>
> = {
  neoz: {
    slug: "neoz",
    name: "Neoz",
    gender: "male",
    traitsId: "Laki-laki · Dingin, misterius, rendah, tegas, sedikit serak",
    traitsEn: "Male · Cold, mysterious, low, firm, slightly raspy",
  },
  vara: {
    slug: "vara",
    name: "Vara",
    gender: "female",
    traitsId: "Perempuan · Hangat, lembut, dewasa, ekspresif",
    traitsEn: "Female · Warm, gentle, mature, expressive",
  },
  yuji: {
    slug: "yuji",
    name: "Yuji",
    gender: "male",
    traitsId: "Laki-laki · Energik, ceria, jenaka, usil",
    traitsEn: "Male · Energetic, cheerful, playful, mischievous",
  },
} as const;

export type PersonaCompatibilityStatus =
  | "compatible_locked"
  | "incompatible_with_locked_voice"
  | "model_unavailable"
  | "unapproved_draft";

export interface VoicePersonaCompatibilityInput {
  characterSlug: string;
  characterName?: string;
  approvedStatus?: string | null;
  isLocked?: boolean;
  lockedVoiceId?: string | null;
  lockedProvider?: string | null;
  selectedProvider: string;
  selectedModelId: string;
}

export interface VoicePersonaCompatibilityResult {
  characterSlug: string;
  characterName: string;
  gender: "male" | "female" | "custom";
  compatible: boolean;
  status: PersonaCompatibilityStatus;
  lockedVoiceId: string | null;
  requiresAuditionWorkflow: boolean;
  messageId: string;
  messageEn: string;
}

/**
 * Strictly evaluates whether the owner-selected `(provider, modelId)` is compatible with
 * a character's existing locked Voice Identity Bible entry WITHOUT EVER altering lock state,
 * changing approval status, or silently falling back to a default voice!
 */
export function checkVoicePersonaCompatibility(
  input: VoicePersonaCompatibilityInput
): VoicePersonaCompatibilityResult {
  const slug = input.characterSlug.trim().toLowerCase();
  const canonical =
    slug === "neoz" || slug === "vara" || slug === "yuji"
      ? CANONICAL_VOICE_PERSONAS[slug]
      : null;
  const characterName = canonical?.name ?? (input.characterName?.trim() || input.characterSlug);
  const gender: "male" | "female" | "custom" = canonical?.gender ?? "custom";
  const lockedVoiceId =
    typeof input.lockedVoiceId === "string" && input.lockedVoiceId.trim().length > 0
      ? input.lockedVoiceId.trim()
      : null;
  const isApprovedLocked = Boolean(
    input.isLocked && input.approvedStatus === "approved" && lockedVoiceId
  );

  const model = getVoiceModelDescriptor(input.selectedProvider, input.selectedModelId);
  if (!model || !model.executable) {
    return {
      characterSlug: slug,
      characterName,
      gender,
      compatible: false,
      status: "model_unavailable",
      lockedVoiceId,
      requiresAuditionWorkflow: false,
      messageId: `${characterName}: provider/model '${input.selectedProvider}:${input.selectedModelId}' tidak aktif atau tidak tersedia saat ini. Locked voice tidak diubah.`,
      messageEn: `${characterName}: provider/model '${input.selectedProvider}:${input.selectedModelId}' is unavailable right now. Locked voice remains untouched.`,
    };
  }

  if (!isApprovedLocked || !lockedVoiceId) {
    return {
      characterSlug: slug,
      characterName,
      gender,
      compatible: false,
      status: "unapproved_draft",
      lockedVoiceId: null,
      requiresAuditionWorkflow: true,
      messageId: `${characterName} belum memiliki Voice ID yang disetujui & dikunci. Gunakan Voice Audition Studio (/review) untuk audisi dan persetujuan owner — tidak ada suara default otomatis.`,
      messageEn: `${characterName} does not have an approved & locked Voice ID yet. Complete owner audition & lock in Voice Audition Studio (/review) — no automatic default voice.`,
    };
  }

  const lockedProv = (input.lockedProvider ?? "kiosapi_id").trim();
  const providerMatches = lockedProv === input.selectedProvider;
  const voiceSupportedByModel = model.supportedVoiceIds.includes(lockedVoiceId);

  if (!providerMatches || !voiceSupportedByModel) {
    return {
      characterSlug: slug,
      characterName,
      gender,
      compatible: false,
      status: "incompatible_with_locked_voice",
      lockedVoiceId,
      requiresAuditionWorkflow: true,
      messageId: `${characterName} terkunci pada Voice ID '${lockedVoiceId}' (${lockedProv}), yang TIDAK kompatibel dengan '${input.selectedProvider}:${model.modelId}'. Voice ID terkunci tetap dipertahankan — lakukan audisi & persetujuan manual di Voice Audition Studio jika ingin mengganti.`,
      messageEn: `${characterName} is locked to Voice ID '${lockedVoiceId}' (${lockedProv}), which is INCOMPATIBLE with '${input.selectedProvider}:${model.modelId}'. Locked voice is preserved — use Voice Audition Studio for explicit owner approval before switching.`,
    };
  }

  return {
    characterSlug: slug,
    characterName,
    gender,
    compatible: true,
    status: "compatible_locked",
    lockedVoiceId,
    requiresAuditionWorkflow: false,
    messageId: `${characterName} kompatibel penuh · Voice ID terkunci '${lockedVoiceId}' tervalidasi pada ${model.modelId} (ID & EN).`,
    messageEn: `${characterName} fully compatible · Locked Voice ID '${lockedVoiceId}' validated on ${model.modelId} (ID & EN).`,
  };
}

// ============================================================================
// VOICE COST ESTIMATOR (HONEST, CURRENCY-ISOLATED, ZERO INVENTED PRICES)
// ============================================================================

export interface VoiceCostSegmentInput {
  id: string;
  speakerName: string;
  charCount: number;
}

export interface ManualVoiceCostSegmentItem {
  id: string;
  speakerName: string;
  charCount: number;
  currency: VoiceCurrency;
  amount: number | null;
  detailId: string;
  detailEn: string;
  uncertain?: boolean;
}

export interface ManualVoiceCostEstimate {
  provider: VoiceProviderId;
  providerDisplayName: string;
  modelId: string;
  modelDisplayName: string;
  currency: VoiceCurrency;
  language: "id" | "en";
  segmentCount: number;
  totalChars: number;
  pricingAvailable: boolean;
  pricingVerified: boolean;
  billingUnit: VoiceModelPricingSpec["billingUnit"];
  unitRate: number | null;
  pricingSource: string;
  pricingVerifiedAt: string;
  totalEstimatedCost: number | null;
  formattedTotal: string;
  segments: ManualVoiceCostSegmentItem[];
  balance: VoiceProviderBalanceSummary | null;
  balanceSufficient: boolean | null;
  compatibilityErrors: string[];
  uncertaintyNotesId: string[];
  uncertaintyNotesEn: string[];
}

/**
 * Estimates voice synthesis cost strictly according to the selected provider & model's
 * verified billing unit. Never fabricates unknown prices and never mixes USD & IDR.
 */
export function estimateManualVoiceCost(params: {
  provider: VoiceProviderId;
  modelId: string;
  language?: "id" | "en";
  totalChars?: number;
  segments?: ReadonlyArray<VoiceCostSegmentInput>;
  discountPct?: number;
  balance?: VoiceProviderBalanceSummary | null;
  customModelOverride?: VoiceModelDescriptor | null;
}): ManualVoiceCostEstimate {
  const providerSpec = getVoiceProviderDescriptor(params.provider);
  const modelSpec =
    params.customModelOverride ?? getVoiceModelDescriptor(params.provider, params.modelId);
  const language: "id" | "en" = params.language === "en" ? "en" : "id";
  const discountFactor =
    1 - Math.max(0, Math.min(100, Number(params.discountPct ?? 0))) / 100;

  const validation = validateManualVoiceSelectionShape({
    provider: params.provider,
    modelId: params.modelId,
    language,
    requireExecutable: false,
  });

  const normalizedSegments: VoiceCostSegmentInput[] =
    params.segments && params.segments.length > 0
      ? params.segments.map((s) => ({
          id: s.id,
          speakerName: s.speakerName,
          charCount: Math.max(0, Math.round(s.charCount)),
        }))
      : [
          {
            id: "estimated_batch",
            speakerName: "Total Dialog",
            charCount: Math.max(0, Math.round(params.totalChars ?? 0)),
          },
        ];

  const totalChars = normalizedSegments.reduce((acc, s) => acc + s.charCount, 0);
  const segmentCount = normalizedSegments.length;
  const currency: VoiceCurrency = modelSpec?.currency ?? providerSpec?.currency ?? "IDR";

  const pricingAvailable = Boolean(
    modelSpec?.pricing.available &&
      modelSpec.pricing.unitRate !== null &&
      Number.isFinite(modelSpec.pricing.unitRate) &&
      modelSpec.pricing.billingUnit !== "unknown"
  );
  const pricingVerified = Boolean(modelSpec?.pricing.verified && pricingAvailable);
  const unitRate = pricingAvailable ? modelSpec!.pricing.unitRate! : null;
  const billingUnit = modelSpec?.pricing.billingUnit ?? "unknown";

  const computeUnitsCost = (chars: number): number | null => {
    if (!pricingAvailable || unitRate === null) return null;
    if (chars <= 0) return 0;
    let raw = 0;
    if (billingUnit === "per_1k_chars") {
      raw = (chars / 1000) * unitRate * discountFactor;
    } else if (billingUnit === "per_request") {
      raw = unitRate * discountFactor;
    } else if (billingUnit === "per_second") {
      const approxSec = chars / 14;
      raw = approxSec * unitRate * discountFactor;
    } else {
      return null;
    }
    return currency === "USD" ? roundUsd(raw) : roundIdr(raw);
  };

  const segments: ManualVoiceCostSegmentItem[] = normalizedSegments.map((seg) => {
    const segCost = computeUnitsCost(seg.charCount);
    return {
      id: seg.id,
      speakerName: seg.speakerName,
      charCount: seg.charCount,
      currency,
      amount: segCost,
      detailId:
        pricingAvailable && unitRate !== null && segCost !== null
          ? `${seg.charCount.toLocaleString("id-ID")} karakter · ${formatVoiceCurrencyAmount(segCost, currency)}`
          : "Estimasi biaya belum pasti (tarif belum terverifikasi).",
      detailEn:
        pricingAvailable && unitRate !== null && segCost !== null
          ? `${seg.charCount.toLocaleString("en-US")} chars · ${formatVoiceCurrencyAmount(segCost, currency)}`
          : "Cost estimate uncertain (pricing unverified).",
      uncertain: !pricingAvailable,
    };
  });

  const totalEstimatedCost = pricingAvailable
    ? computeUnitsCost(totalChars)
    : null;

  const formattedTotal =
    totalEstimatedCost !== null
      ? formatVoiceCurrencyAmount(totalEstimatedCost, currency)
      : "Estimasi biaya belum pasti";

  const balance = params.balance ?? null;
  const balanceSufficient =
    totalEstimatedCost !== null &&
    balance &&
    balance.available !== null &&
    balance.currency === currency
      ? balance.available >= totalEstimatedCost
      : null;

  const uncertaintyNotesId: string[] = [
    ...(modelSpec?.pricing.uncertaintyNotesId ?? [
      "Estimasi biaya belum pasti karena tarif resmi model ini belum terverifikasi.",
    ]),
  ];
  const uncertaintyNotesEn: string[] = [
    ...(modelSpec?.pricing.uncertaintyNotesEn ?? [
      "Cost estimate is uncertain because official pricing for this model is not verified.",
    ]),
  ];

  return {
    provider: params.provider,
    providerDisplayName: providerSpec?.displayName ?? params.provider,
    modelId: params.modelId,
    modelDisplayName: modelSpec?.displayName ?? params.modelId,
    currency,
    language,
    segmentCount,
    totalChars,
    pricingAvailable,
    pricingVerified,
    billingUnit,
    unitRate,
    pricingSource: modelSpec?.pricing.source ?? "Belum tersedia / unverified",
    pricingVerifiedAt: modelSpec?.pricing.verifiedAt ?? "N/A",
    totalEstimatedCost,
    formattedTotal,
    segments,
    balance,
    balanceSufficient,
    compatibilityErrors: validation.errors,
    uncertaintyNotesId,
    uncertaintyNotesEn,
  };
}
