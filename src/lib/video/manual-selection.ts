import {
  CENTRALIZED_VIDEO_PRICING,
  KIOSAPI_ID_VIDEO_IDR_PER_SECOND,
  MINIMAX_H3_USD_PER_SECOND,
  resolveVideoResolutionPlan,
  roundIdr,
  roundUsd,
  type TargetExportResolution,
  type VideoGenerationResolution,
} from "@/lib/providers/cost-calculator";
import type { VideoCurrency, VideoProviderId } from "./types";

/**
 * Pure, client-safe extensible catalog & estimator for Manual AI Video Provider & Model Selection.
 *
 * Architectural guarantees:
 *   1. ZERO server secrets, ZERO `next/headers`, ZERO fake providers or unverified models.
 *   2. Extensible descriptor design: adding future verified video providers requires only
 *      adding a descriptor + server adapter entry without rewriting UI or orchestration.
 *   3. Honest pricing & uncertainty disclosure: NEVER fabricates prices or mixes USD with IDR.
 *   4. Strict capability validation per provider/model (duration, resolution, aspect ratio, I2V mode).
 */

export type VideoModelExecutionMode = "t2v_and_i2v" | "t2v" | "i2v";

export interface VideoModelPricingSpec {
  available: boolean;
  verified: boolean;
  currency: VideoCurrency;
  source: string;
  verifiedAt: string;
  perSecondByResolution: Partial<Record<VideoGenerationResolution, number>>;
  uncertaintyNotesId: readonly string[];
  uncertaintyNotesEn: readonly string[];
}

export interface VideoModelDescriptor {
  provider: VideoProviderId;
  modelId: string;
  compositeId: string;
  displayName: string;
  mode: VideoModelExecutionMode;
  descriptionId: string;
  descriptionEn: string;
  currency: VideoCurrency;
  minSeconds: number;
  maxSeconds: number;
  supportedResolutions: readonly VideoGenerationResolution[];
  supportedAspectRatios: readonly string[];
  supportsNativeAudio: boolean;
  requiresReferenceImage: boolean;
  pricing: VideoModelPricingSpec;
}

export interface VideoProviderDescriptor {
  id: VideoProviderId;
  displayName: string;
  shortLabel: string;
  currency: VideoCurrency;
  baseUrl: string;
  supportsLiveBalanceApi: boolean;
  supportsConnectionCheck: boolean;
  models: readonly VideoModelDescriptor[];
}

export interface ProviderBalanceOptionSummary {
  available: number | null;
  currency: VideoCurrency;
  status: "live" | "manual_snapshot" | "stale" | "unavailable";
  capturedAt: string | null;
  noteId: string;
  noteEn: string;
}

export interface ConfiguredVideoProviderOption {
  id: VideoProviderId;
  displayName: string;
  shortLabel: string;
  currency: VideoCurrency;
  configured: true;
  connectionStatus: "verified" | "configured_unchecked" | "degraded" | "error";
  connectionMessage: string | null;
  supportsLiveBalanceApi: boolean;
  balance: ProviderBalanceOptionSummary;
  models: readonly VideoModelDescriptor[];
}

/**
 * Verified catalog of video providers and models backed by actual adapters in this repository.
 * To add a new video provider in the future, register its descriptor here and bind its adapter
 * in `src/lib/video/provider-registry.ts`.
 */
export const MANUAL_VIDEO_PROVIDER_CATALOG: readonly VideoProviderDescriptor[] = [
  {
    id: "kiosapi",
    displayName: "KiosAPI.com",
    shortLabel: "KiosAPI.com (USD)",
    currency: "USD",
    baseUrl: "https://kiosapi.com/v1",
    supportsLiveBalanceApi: false,
    supportsConnectionCheck: true,
    models: [
      {
        provider: "kiosapi",
        modelId: "MiniMax-H3",
        compositeId: "kiosapi:MiniMax-H3",
        displayName: "MiniMax-H3 (Text / Reference / Image-to-Video)",
        mode: "t2v_and_i2v",
        descriptionId:
          "Model video utama KiosAPI.com: mendukung text-to-video, first-frame continuity (input_reference), hingga 9 referensi gambar karakter, dan audio stereo native.",
        descriptionEn:
          "KiosAPI.com video model: supports text-to-video, first-frame continuity (input_reference), up to 9 character reference images, and native stereo audio.",
        currency: "USD",
        minSeconds: 4,
        maxSeconds: 15,
        supportedResolutions: ["768P", "2K"],
        supportedAspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "21:9"],
        supportsNativeAudio: true,
        requiresReferenceImage: false,
        pricing: {
          available: true,
          verified: true,
          currency: "USD",
          source: "https://kiosapi.com/api/pricing (Video group multiplier 1.0)",
          verifiedAt: "2026-12-14",
          perSecondByResolution: {
            "768P": MINIMAX_H3_USD_PER_SECOND["768P"],
            "2K": MINIMAX_H3_USD_PER_SECOND["2K"],
          },
          uncertaintyNotesId: [
            "Tarif terverifikasi per detik output (768P: $0.096/dtk, 2K: $0.156/dtk). Biaya aktual dapat berbeda jika ada retry klip gagal atau perubahan durasi klip aktual.",
            "KiosAPI.com tidak menyediakan API publik saldo; saldo ditampilkan dari snapshot manual owner jika tersedia.",
          ],
          uncertaintyNotesEn: [
            "Verified rate per output second (768P: $0.096/s, 2K: $0.156/s). Actual spend may differ if failed clips are retried or clip lengths change.",
            "KiosAPI.com does not expose a public balance API; balance reflects manual owner snapshot when provided.",
          ],
        },
      },
    ],
  },
  {
    id: "kiosapi_id",
    displayName: "Kiosapi.id",
    shortLabel: "Kiosapi.id (IDR)",
    currency: "IDR",
    baseUrl: "https://api.kiosapi.id/v1",
    supportsLiveBalanceApi: true,
    supportsConnectionCheck: true,
    models: [
      {
        provider: "kiosapi_id",
        modelId: "minimax/h3",
        compositeId: "kiosapi_id:minimax/h3",
        displayName: "MiniMax H3 — Text-to-Video (minimax/h3)",
        mode: "t2v",
        descriptionId:
          "Model Text-to-Video Kiosapi.id (billing IDR, durasi klip 4–12 detik, opsi 768p / 2k). Tidak mengirim gambar referensi.",
        descriptionEn:
          "Kiosapi.id Text-to-Video model (IDR billing, 4–12s per clip, 768p / 2k options). Does not send reference images.",
        currency: "IDR",
        minSeconds: 4,
        maxSeconds: 12,
        supportedResolutions: ["768P", "2K"],
        supportedAspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"],
        supportsNativeAudio: true,
        requiresReferenceImage: false,
        pricing: {
          available: true,
          verified: true,
          currency: "IDR",
          source: "https://kiosapi.id/pricing & OpenAPI VideoGenerationRequest",
          verifiedAt: "2026-12-14",
          perSecondByResolution: {
            "768P": KIOSAPI_ID_VIDEO_IDR_PER_SECOND["768p"],
            "2K": KIOSAPI_ID_VIDEO_IDR_PER_SECOND["2k"],
          },
          uncertaintyNotesId: [
            "Tarif terverifikasi per detik output (768p: Rp 2.500/dtk, 2k: Rp 4.000/dtk) sebelum diskon tier akun Kiosapi.id. Tagihan aktual dikonfirmasi dari header/job Kiosapi.id.",
            "Durasi klip Kiosapi.id wajib 4–12 detik per klip. Output video diarsipkan otomatis ke private Supabase Storage sebelum expired.",
          ],
          uncertaintyNotesEn: [
            "Verified rate per output second (768p: Rp 2,500/s, 2k: Rp 4,000/s) before Kiosapi.id tier discounts. Actual charge is confirmed by Kiosapi.id job response.",
            "Kiosapi.id strictly requires 4–12 seconds per clip. Output MP4s are archived to private Supabase Storage before expiry.",
          ],
        },
      },
      {
        provider: "kiosapi_id",
        modelId: "minimax/h3-i2v",
        compositeId: "kiosapi_id:minimax/h3-i2v",
        displayName: "MiniMax H3 — Image-to-Video (minimax/h3-i2v)",
        mode: "i2v",
        descriptionId:
          "Model Image-to-Video Kiosapi.id (billing IDR, durasi klip 4–12 detik, opsi 768p / 2k) menggunakan 1 gambar referensi karakter base64 yang sudah disetujui owner.",
        descriptionEn:
          "Kiosapi.id Image-to-Video model (IDR billing, 4–12s per clip, 768p / 2k options) using 1 owner-approved base64 character reference image.",
        currency: "IDR",
        minSeconds: 4,
        maxSeconds: 12,
        supportedResolutions: ["768P", "2K"],
        supportedAspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"],
        supportsNativeAudio: true,
        requiresReferenceImage: true,
        pricing: {
          available: true,
          verified: true,
          currency: "IDR",
          source: "https://kiosapi.id/pricing & OpenAPI VideoGenerationRequest",
          verifiedAt: "2026-12-14",
          perSecondByResolution: {
            "768P": KIOSAPI_ID_VIDEO_IDR_PER_SECOND["768p"],
            "2K": KIOSAPI_ID_VIDEO_IDR_PER_SECOND["2k"],
          },
          uncertaintyNotesId: [
            "Tarif terverifikasi per detik output (768p: Rp 2.500/dtk, 2k: Rp 4.000/dtk) sebelum diskon tier akun Kiosapi.id.",
            "Membutuhkan minimal 1 gambar referensi karakter terkunci (Neoz/Vara/Yuji) yang sudah disimpan di private Storage bucket `mascots`.",
          ],
          uncertaintyNotesEn: [
            "Verified rate per output second (768p: Rp 2,500/s, 2k: Rp 4,000/s) before Kiosapi.id tier discounts.",
            "Requires at least 1 locked character reference image (Neoz/Vara/Yuji) stored in private Storage bucket `mascots`.",
          ],
        },
      },
    ],
  },
] as const;

export function getVideoProviderDescriptor(
  providerId: string
): VideoProviderDescriptor | null {
  return MANUAL_VIDEO_PROVIDER_CATALOG.find((p) => p.id === providerId) ?? null;
}

export function getVideoModelDescriptor(
  providerId: string,
  modelId: string
): VideoModelDescriptor | null {
  const provider = getVideoProviderDescriptor(providerId);
  if (!provider) return null;
  const clean = modelId.trim();
  return provider.models.find((m) => m.modelId === clean) ?? null;
}

export function getDefaultVideoModelDescriptor(
  providerId: VideoProviderId
): VideoModelDescriptor {
  const provider = getVideoProviderDescriptor(providerId);
  return provider!.models[0]!;
}

export interface ManualVideoSelectionValidationResult {
  valid: boolean;
  provider: VideoProviderDescriptor | null;
  model: VideoModelDescriptor | null;
  errors: string[];
}

/**
 * Pure validation checking provider existence, provider↔model compatibility,
 * resolution, aspect ratio, and per-clip duration limits.
 */
export function validateManualVideoSelectionShape(params: {
  provider: string;
  modelId: string;
  generationResolution?: VideoGenerationResolution;
  aspectRatio?: string;
  clipDurationSeconds?: number;
}): ManualVideoSelectionValidationResult {
  const errors: string[] = [];
  const provider = getVideoProviderDescriptor(params.provider);
  if (!provider) {
    return {
      valid: false,
      provider: null,
      model: null,
      errors: [`Provider video '${params.provider}' tidak terdaftar atau tidak didukung.`],
    };
  }

  const model = getVideoModelDescriptor(provider.id, params.modelId);
  if (!model) {
    const validIds = provider.models.map((m) => m.modelId).join(", ");
    return {
      valid: false,
      provider,
      model: null,
      errors: [
        `Model '${params.modelId}' tidak kompatibel dengan provider ${provider.displayName}. Model yang didukung: ${validIds}.`,
      ],
    };
  }

  if (
    params.generationResolution &&
    !model.supportedResolutions.includes(params.generationResolution)
  ) {
    errors.push(
      `Resolusi '${params.generationResolution}' tidak didukung oleh ${provider.displayName} (${model.modelId}). Didukung: ${model.supportedResolutions.join(", ")}.`
    );
  }

  if (params.aspectRatio && !model.supportedAspectRatios.includes(params.aspectRatio)) {
    errors.push(
      `Aspect ratio '${params.aspectRatio}' tidak didukung oleh ${provider.displayName} (${model.modelId}). Didukung: ${model.supportedAspectRatios.join(", ")}.`
    );
  }

  if (
    params.clipDurationSeconds !== undefined &&
    (!Number.isFinite(params.clipDurationSeconds) ||
      params.clipDurationSeconds < model.minSeconds ||
      params.clipDurationSeconds > model.maxSeconds)
  ) {
    errors.push(
      `Durasi klip ${params.clipDurationSeconds}s di luar batas ${provider.displayName} (${model.minSeconds}–${model.maxSeconds}s).`
    );
  }

  return {
    valid: errors.length === 0,
    provider,
    model,
    errors,
  };
}

export interface ManualVideoCostLineItem {
  id: string;
  labelId: string;
  labelEn: string;
  currency: VideoCurrency;
  amount: number | null;
  detailId: string;
  detailEn: string;
  uncertain?: boolean;
}

export interface ManualVideoProductionCostEstimate {
  provider: VideoProviderId;
  providerDisplayName: string;
  modelId: string;
  modelDisplayName: string;
  currency: VideoCurrency;
  sceneCount: number;
  estimatedClipCount: number;
  totalDurationSeconds: number;
  generationResolution: VideoGenerationResolution;
  exportResolution: TargetExportResolution;
  aspectRatio: string;
  resolutionConversionLabel: string;
  pricingAvailable: boolean;
  pricingVerified: boolean;
  pricingSource: string;
  pricingVerifiedAt: string;
  ratePerSecond: number | null;
  videoCost: number | null;
  totalEstimatedCost: number | null;
  formattedTotal: string;
  items: ManualVideoCostLineItem[];
  balance: ProviderBalanceOptionSummary | null;
  balanceSufficient: boolean | null;
  compatibilityErrors: string[];
  uncertaintyNotesId: string[];
  uncertaintyNotesEn: string[];
}

export function formatCurrencyAmount(amount: number, currency: VideoCurrency): string {
  if (currency === "USD") return `$${amount.toFixed(4)}`;
  return `Rp ${Math.round(amount).toLocaleString("id-ID")}`;
}

/**
 * Computes a transparent, provider-specific cost estimate for the exact owner-selected
 * `(provider, modelId)` and video parameters.
 *
 * - Never fabricates a rate if pricing is unavailable for a model/resolution.
 * - Never sums USD and IDR together.
 * - Flags balance sufficiency honestly when live/snapshot balance is available.
 */
export function estimateManualVideoProductionCost(params: {
  provider: VideoProviderId;
  modelId: string;
  totalDurationSeconds: number;
  sceneCount?: number;
  clipCount?: number;
  generationResolution: VideoGenerationResolution;
  exportResolution: TargetExportResolution;
  aspectRatio: string;
  audioMode?: "minimax_h3_native" | "voice_bible_tts_mix";
  dialogueCharCount?: number;
  balance?: ProviderBalanceOptionSummary | null;
  customModelOverride?: VideoModelDescriptor | null;
}): ManualVideoProductionCostEstimate {
  const providerSpec = getVideoProviderDescriptor(params.provider);
  const modelSpec =
    params.customModelOverride ?? getVideoModelDescriptor(params.provider, params.modelId);
  const durationSeconds = Math.max(4, Math.round(params.totalDurationSeconds || 30));
  const resPlan = resolveVideoResolutionPlan(
    params.generationResolution,
    params.exportResolution
  );
  const validation = validateManualVideoSelectionShape({
    provider: params.provider,
    modelId: params.modelId,
    generationResolution: params.generationResolution,
    aspectRatio: params.aspectRatio,
  });

  const clipLen = modelSpec ? Math.min(modelSpec.maxSeconds, 6) : 6;
  const estimatedClipCount =
    params.clipCount && params.clipCount > 0
      ? Math.round(params.clipCount)
      : Math.max(1, Math.ceil(durationSeconds / clipLen));
  const sceneCount =
    params.sceneCount && params.sceneCount > 0 ? Math.round(params.sceneCount) : estimatedClipCount;

  const currency: VideoCurrency = modelSpec?.currency ?? providerSpec?.currency ?? "USD";
  const ratePerSecond =
    modelSpec?.pricing.available && modelSpec.pricing.perSecondByResolution[params.generationResolution] !== undefined
      ? modelSpec.pricing.perSecondByResolution[params.generationResolution]!
      : null;

  const pricingAvailable = Boolean(modelSpec?.pricing.available && ratePerSecond !== null);
  const pricingVerified = Boolean(modelSpec?.pricing.verified && pricingAvailable);

  const videoCost =
    pricingAvailable && ratePerSecond !== null
      ? currency === "USD"
        ? roundUsd(durationSeconds * ratePerSecond)
        : roundIdr(durationSeconds * ratePerSecond)
      : null;

  const items: ManualVideoCostLineItem[] = [
    {
      id: "video_generation",
      labelId: `Generasi Video (${providerSpec?.displayName ?? params.provider} · ${params.modelId})`,
      labelEn: `Video Generation (${providerSpec?.displayName ?? params.provider} · ${params.modelId})`,
      currency,
      amount: videoCost,
      detailId:
        pricingAvailable && ratePerSecond !== null
          ? `${durationSeconds} dtk (${estimatedClipCount} klip) × ${formatCurrencyAmount(ratePerSecond, currency)}/dtk · Native ${params.generationResolution}`
          : "Tarif resmi untuk model/resolusi ini belum tersedia atau belum dapat dipastikan.",
      detailEn:
        pricingAvailable && ratePerSecond !== null
          ? `${durationSeconds}s (${estimatedClipCount} clips) × ${formatCurrencyAmount(ratePerSecond, currency)}/s · Native ${params.generationResolution}`
          : "Official pricing for this model/resolution is unavailable or uncertain.",
      uncertain: !pricingAvailable,
    },
  ];

  // Separate audio note: native audio is bundled; separate Voice Bible TTS is billed in IDR on Kiosapi.id
  let addedVoiceIdr = 0;
  if (params.audioMode === "voice_bible_tts_mix") {
    const chars = Math.max(0, Math.round(params.dialogueCharCount ?? 0));
    const ttsRate = CENTRALIZED_VIDEO_PRICING.kiosapi_id_tts.per1kChars["xai/grok-tts"];
    const ttsCostIdr = roundIdr((chars / 1000) * ttsRate);
    if (currency === "IDR") {
      addedVoiceIdr = ttsCostIdr;
      items.push({
        id: "voice_tts",
        labelId: "Voice Bible TTS (Kiosapi.id · xai/grok-tts)",
        labelEn: "Voice Bible TTS (Kiosapi.id · xai/grok-tts)",
        currency: "IDR",
        amount: ttsCostIdr,
        detailId: `${chars} karakter × Rp ${ttsRate.toLocaleString("id-ID")}/1.000 karakter`,
        detailEn: `${chars} chars × Rp ${ttsRate.toLocaleString("id-ID")}/1,000 chars`,
      });
    } else {
      items.push({
        id: "voice_tts_separate_idr",
        labelId: "Voice Bible TTS (Terpisah di Kiosapi.id · IDR)",
        labelEn: "Voice Bible TTS (Separate on Kiosapi.id · IDR)",
        currency: "IDR",
        amount: ttsCostIdr,
        detailId: `Ditagihkan terpisah dalam IDR (${formatCurrencyAmount(ttsCostIdr, "IDR")}), tidak dijumlahkan ke total USD.`,
        detailEn: `Billed separately in IDR (${formatCurrencyAmount(ttsCostIdr, "IDR")}), never summed into USD total.`,
      });
    }
  } else {
    items.push({
      id: "audio_native",
      labelId: "Audio Native + Mixing FFmpeg Lokal",
      labelEn: "Native Audio + Local FFmpeg Mixing",
      currency,
      amount: 0,
      detailId: "Sudah termasuk pada generasi video + assembly lokal gratis.",
      detailEn: "Bundled with video generation + $0 local FFmpeg assembly.",
    });
  }

  items.push({
    id: "ffmpeg_local",
    labelId: "FFmpeg Worker Assembly & Export Lokal",
    labelEn: "Local FFmpeg Worker Assembly & Export",
    currency,
    amount: 0,
    detailId: `Export ${resPlan.conversionLabel} (0 biaya cloud render).`,
    detailEn: `Export ${resPlan.conversionLabel} ($0 cloud render fee).`,
  });

  const totalEstimatedCost =
    videoCost !== null
      ? currency === "USD"
        ? videoCost
        : roundIdr(videoCost + addedVoiceIdr)
      : null;

  const formattedTotal =
    totalEstimatedCost !== null
      ? formatCurrencyAmount(totalEstimatedCost, currency)
      : "Estimasi belum pasti";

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
      "Tarif resmi belum terverifikasi. Estimasi biaya tidak dapat dipastikan sebelum tarif model dikonfirmasi.",
    ]),
  ];
  const uncertaintyNotesEn: string[] = [
    ...(modelSpec?.pricing.uncertaintyNotesEn ?? [
      "Official pricing is unverified. Cost estimate cannot be confirmed until model pricing is verified.",
    ]),
  ];
  if (params.audioMode === "voice_bible_tts_mix" && currency === "USD") {
    uncertaintyNotesId.push(
      "Biaya TTS suara (IDR di Kiosapi.id) terpisah dari biaya video (USD di KiosAPI.com) dan tidak digabung dengan kurs fiktif."
    );
    uncertaintyNotesEn.push(
      "Voice TTS (IDR on Kiosapi.id) is billed separately from video (USD on KiosAPI.com) and is never merged via invented FX."
    );
  }

  return {
    provider: params.provider,
    providerDisplayName: providerSpec?.displayName ?? params.provider,
    modelId: params.modelId,
    modelDisplayName: modelSpec?.displayName ?? params.modelId,
    currency,
    sceneCount,
    estimatedClipCount,
    totalDurationSeconds: durationSeconds,
    generationResolution: params.generationResolution,
    exportResolution: params.exportResolution,
    aspectRatio: params.aspectRatio,
    resolutionConversionLabel: resPlan.conversionLabel,
    pricingAvailable,
    pricingVerified,
    pricingSource: modelSpec?.pricing.source ?? "Belum tersedia / unverified",
    pricingVerifiedAt: modelSpec?.pricing.verifiedAt ?? "N/A",
    ratePerSecond,
    videoCost,
    totalEstimatedCost,
    formattedTotal,
    items,
    balance,
    balanceSufficient,
    compatibilityErrors: validation.errors,
    uncertaintyNotesId,
    uncertaintyNotesEn,
  };
}
