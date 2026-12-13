/**
 * Verified Pricing & Cost Estimation Engine (Bagian 21 & 25).
 *
 * Every rate below is directly verified from official provider catalogs:
 * - KiosAPI live pricing (`https://kiosapi.com/api/pricing`) for `MiniMax-H3`
 *   (Video group multiplier 1.0 already included):
 *     - 480P: $0.0456 / output second
 *     - 768P: $0.0960 / output second
 *     - 2K  : $0.1560 / output second
 * - KiosAPI live pricing for Image group models (accessible via Token Group `auto`):
 *     - gpt-image-2 / 2.5 / 2.6: $0.008 / image
 *     - doubao-seedream-5-0-flash: $0.05 / image
 *     - gemini-3.1-flash-image: $0.06 / image
 *     - doubao-seedream-5-5: $0.09 / image
 * - DeepSeek V4.1 Flash upstream reference rates (USD per 1M tokens):
 *     - Input cache miss: $0.15 (off-peak) – $0.30 (peak)
 *     - Input cache hit : $0.003 (off-peak) – $0.006 (peak)
 *     - Output          : $0.60 (off-peak) – $1.20 (peak)
 *   Note: Sumopod gateway billing follows your live Sumopod dashboard rate;
 *   we use conservative peak reference rates for pre-production estimates.
 */

export type MiniMaxNativeResolution = "480P" | "768P" | "2K";
export type VideoGenerationResolution = "768P" | "2K";
export type TargetExportResolution = "720p" | "1080p";
export type VideoConversionType = "downscale" | "upscale";
export type VideoConversionMethod =
  | "downscale_2k_to_1080p"
  | "downscale_768p_to_720p"
  | "upscale_768p_to_1080p"
  | "downscale_2k_to_720p";

export const MINIMAX_H3_USD_PER_SECOND: Record<MiniMaxNativeResolution, number> = {
  "480P": 0.0456,
  "768P": 0.096,
  "2K": 0.156,
};

/**
 * Single centralized verified video & voice pricing source of truth.
 * UI calculators, Clip Planner, backend estimates, Production Plans, Provider Router,
 * Budget Forecasts, and Cost Tracking MUST all consume this config.
 * USD (KiosAPI.com) and IDR (Kiosapi.id) represent two alternative routing scenarios
 * and are NEVER summed together.
 */
export const CENTRALIZED_VIDEO_PRICING = {
  kiosapi: {
    provider: "kiosapi" as const,
    displayName: "KiosAPI.com",
    roleLabel: "Provider Utama",
    currency: "USD" as const,
    perSecond: {
      "768P": 0.096,
      "2K": 0.156,
    } as Record<VideoGenerationResolution, number>,
  },
  kiosapi_id: {
    provider: "kiosapi_id" as const,
    displayName: "Kiosapi.id",
    roleLabel: "Provider Cadangan",
    currency: "IDR" as const,
    perSecond: {
      "768P": 2500,
      "2K": 4000,
    } as Record<VideoGenerationResolution, number>,
    optionKey: {
      "768P": "768p" as const,
      "2K": "2k" as const,
    },
  },
  kiosapi_id_tts: {
    provider: "kiosapi_id" as const,
    currency: "IDR" as const,
    primaryModelId: "xai/grok-tts" as const,
    per1kChars: {
      "xai/grok-tts": 500,
      "minimax/speech-2.8-turbo": 2500,
      "minimax/speech-2.8-hd": 4000,
    } as const,
  },
} as const;

export const COST_SCENARIOS_SEPARATION_NOTE_ID =
  "Biaya aktual hanya mengikuti provider yang memproses job. Kedua estimasi tidak dijumlahkan.";

export const COST_SCENARIOS_SEPARATION_NOTE_EN =
  "Actual cost follows only the provider that processes each job. Both estimates are alternatives and are never summed.";

export function defaultGenerationResolutionForExport(
  exportResolution: TargetExportResolution
): VideoGenerationResolution {
  return exportResolution === "720p" ? "768P" : "2K";
}

export function normalizeGenerationResolution(
  raw: unknown,
  fallbackExportResolution: TargetExportResolution = "1080p"
): VideoGenerationResolution {
  if (raw === "768P" || raw === "768p") return "768P";
  if (raw === "2K" || raw === "2k") return "2K";
  return defaultGenerationResolutionForExport(fallbackExportResolution);
}

export function toKiosApiIdVideoOption(
  generationResolution: VideoGenerationResolution
): "768p" | "2k" {
  return generationResolution === "768P" ? "768p" : "2k";
}

export interface ResolvedVideoResolutionPlan {
  generationResolution: VideoGenerationResolution;
  exportResolution: TargetExportResolution;
  exportResolutionLabel: "720P" | "1080P";
  kiosApiIdOption: "768p" | "2k";
  isNativeExactMatch: false;
  isUpscaled: boolean;
  conversionType: VideoConversionType;
  conversionMethod: VideoConversionMethod;
  scalingMethod: "lanczos";
  conversionLabel: string;
  honestDisclosure: string;
  primaryRatePerSecUsd: number;
  fallbackRatePerSecIdr: number;
}

/**
 * Decouples AI Generation Resolution (`768P` | `2K`) from Final Export Resolution (`720p` | `1080p`).
 * Final Export Resolution NEVER silently changes generation rate or provider billing.
 *
 * Supported mappings:
 * - `768P -> 720p`: Downscaled 720P — Native Source 768P (downscale)
 * - `2K   -> 1080p`: Downscaled 1080P — Native Source 2K (downscale)
 * - `768P -> 1080p`: Upscaled 1080P — Native Source 768P (upscale — NEVER claimed as native 1080P!)
 * - `2K   -> 720p`: Downscaled 720P — Native Source 2K (downscale)
 */
export function resolveVideoResolutionPlan(
  generationResolution: VideoGenerationResolution,
  exportResolution: TargetExportResolution
): ResolvedVideoResolutionPlan {
  const kiosApiIdOption = toKiosApiIdVideoOption(generationResolution);
  const primaryRatePerSecUsd = CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond[generationResolution];
  const fallbackRatePerSecIdr =
    CENTRALIZED_VIDEO_PRICING.kiosapi_id.perSecond[generationResolution];
  const exportResolutionLabel: "720P" | "1080P" =
    exportResolution === "720p" ? "720P" : "1080P";

  if (generationResolution === "768P" && exportResolution === "720p") {
    const conversionLabel = "Downscaled 720P — Native Source 768P";
    return {
      generationResolution,
      exportResolution,
      exportResolutionLabel,
      kiosApiIdOption,
      isNativeExactMatch: false,
      isUpscaled: false,
      conversionType: "downscale",
      conversionMethod: "downscale_768p_to_720p",
      scalingMethod: "lanczos",
      conversionLabel,
      honestDisclosure: `${conversionLabel}. AI video renders natively at 768P (24 FPS) and is downscaled cleanly to 720P via FFmpeg Lanczos.`,
      primaryRatePerSecUsd,
      fallbackRatePerSecIdr,
    };
  }

  if (generationResolution === "768P" && exportResolution === "1080p") {
    const conversionLabel = "Upscaled 1080P — Native Source 768P";
    return {
      generationResolution,
      exportResolution,
      exportResolutionLabel,
      kiosApiIdOption,
      isNativeExactMatch: false,
      isUpscaled: true,
      conversionType: "upscale",
      conversionMethod: "upscale_768p_to_1080p",
      scalingMethod: "lanczos",
      conversionLabel,
      honestDisclosure: `${conversionLabel}. AI video renders natively at 768P (24 FPS) and is upscaled to 1080P via FFmpeg Lanczos (NOT native 1080P source; billed strictly at 768P generation rate).`,
      primaryRatePerSecUsd,
      fallbackRatePerSecIdr,
    };
  }

  if (generationResolution === "2K" && exportResolution === "720p") {
    const conversionLabel = "Downscaled 720P — Native Source 2K";
    return {
      generationResolution,
      exportResolution,
      exportResolutionLabel,
      kiosApiIdOption,
      isNativeExactMatch: false,
      isUpscaled: false,
      conversionType: "downscale",
      conversionMethod: "downscale_2k_to_720p",
      scalingMethod: "lanczos",
      conversionLabel,
      honestDisclosure: `${conversionLabel}. AI video renders natively at 2K (24 FPS) and is downscaled to 720P via FFmpeg Lanczos (billed strictly at 2K generation rate).`,
      primaryRatePerSecUsd,
      fallbackRatePerSecIdr,
    };
  }

  const conversionLabel = "Downscaled 1080P — Native Source 2K";
  return {
    generationResolution: "2K",
    exportResolution: "1080p",
    exportResolutionLabel: "1080P",
    kiosApiIdOption: "2k",
    isNativeExactMatch: false,
    isUpscaled: false,
    conversionType: "downscale",
    conversionMethod: "downscale_2k_to_1080p",
    scalingMethod: "lanczos",
    conversionLabel,
    honestDisclosure: `${conversionLabel}. AI video renders natively at 2K (24 FPS) and is downscaled cleanly to 1080P via FFmpeg Lanczos (NOT native 1080P source).`,
    primaryRatePerSecUsd,
    fallbackRatePerSecIdr,
  };
}

export const KIOSAPI_IMAGE_USD_PER_IMAGE: Record<string, number> = {
  "gpt-image-2": 0.008,
  "gpt-image-2.5": 0.008,
  "gpt-image-2.6": 0.008,
  "doubao-seedream-5-0-flash": 0.05,
  "gemini-3.1-flash-image": 0.06,
  "gemini-3-pro-image": 0.06,
  "grok-imagine-image": 0.06,
  "doubao-seedream-5-5": 0.09,
};

export const DEEPSEEK_FLASH_REF_USD_PER_1M_TOKENS = {
  inputCacheMissPeak: 0.3,
  inputCacheHitPeak: 0.006,
  outputPeak: 1.2,
} as const;

export interface ResolutionMappingResult {
  exportResolution: TargetExportResolution;
  nativeResolution: MiniMaxNativeResolution;
  isNativeExactMatch: boolean;
  conversionMethod: "downscale_2k_to_1080p" | "downscale_768p_to_720p" | "upscale_768p_to_1080p";
  honestDisclosure: string;
}

/**
 * Transparently maps desired export resolution (720p / 1080p) to verified
 * MiniMax-H3 native resolutions (768P / 2K) per Bagian 21 honesty rules.
 */
export function mapExportToMiniMaxNativeResolution(
  exportResolution: TargetExportResolution,
  preferEconomy768p = false
): ResolutionMappingResult {
  if (exportResolution === "720p") {
    return {
      exportResolution: "720p",
      nativeResolution: "768P",
      isNativeExactMatch: false,
      conversionMethod: "downscale_768p_to_720p",
      honestDisclosure:
        "MiniMax-H3 renders natively at 768P (24 FPS) and is cleanly downscaled to 720p via FFmpeg.",
    };
  }

  if (preferEconomy768p) {
    return {
      exportResolution: "1080p",
      nativeResolution: "768P",
      isNativeExactMatch: false,
      conversionMethod: "upscale_768p_to_1080p",
      honestDisclosure:
        "Upscaled 1080P — Native Source 768P. Economy mode: MiniMax-H3 renders natively at 768P (24 FPS) and is upscaled to 1080p via FFmpeg (not native 1080p source).",
    };
  }

  return {
    exportResolution: "1080p",
    nativeResolution: "2K",
    isNativeExactMatch: false,
    conversionMethod: "downscale_2k_to_1080p",
    honestDisclosure:
      "Primary 1080p standard: MiniMax-H3 renders natively at 2K (24 FPS) and is downscaled to crisp 1080p via FFmpeg.",
  };
}

export function roundUsd(amount: number): number {
  return Math.round(amount * 1_000_000) / 1_000_000;
}

/**
 * Calculates exact KiosAPI MiniMax-H3 video generation cost for a single clip.
 */
export function calculateMiniMaxClipCostUsd(
  seconds: number,
  resolution: MiniMaxNativeResolution
): number {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`Invalid clip duration seconds: ${seconds}`);
  }
  const unitRate = MINIMAX_H3_USD_PER_SECOND[resolution];
  return roundUsd(seconds * unitRate);
}

/**
 * Calculates KiosAPI image generation cost for Character Sheets / Thumbnails.
 */
export function calculateKiosApiImageCostUsd(
  imageCount: number,
  modelId = "gpt-image-2"
): number {
  if (!Number.isFinite(imageCount) || imageCount < 0) {
    throw new Error(`Invalid imageCount: ${imageCount}`);
  }
  const unitPrice = KIOSAPI_IMAGE_USD_PER_IMAGE[modelId] ?? 0.05;
  return roundUsd(imageCount * unitPrice);
}

/**
 * Estimates DeepSeek V4.1 Flash LLM cost based on token counts.
 */
export function calculateDeepSeekTokenCostUsd(params: {
  promptTokens: number;
  cachedPromptTokens?: number;
  completionTokens: number;
}): number {
  const cached = Math.max(0, Math.min(params.cachedPromptTokens ?? 0, params.promptTokens));
  const uncached = Math.max(0, params.promptTokens - cached);
  const completion = Math.max(0, params.completionTokens);

  const cost =
    (uncached / 1_000_000) * DEEPSEEK_FLASH_REF_USD_PER_1M_TOKENS.inputCacheMissPeak +
    (cached / 1_000_000) * DEEPSEEK_FLASH_REF_USD_PER_1M_TOKENS.inputCacheHitPeak +
    (completion / 1_000_000) * DEEPSEEK_FLASH_REF_USD_PER_1M_TOKENS.outputPeak;

  return roundUsd(cost);
}

export interface ProductionEstimateInput {
  /** Total target duration in seconds (e.g. 30 for teaser, 300 for 5m YT, 600 for 10m YT). */
  totalDurationSeconds: number;
  /** Target clip duration in seconds (MiniMax-H3 supports 4..15s; default 6s for dynamic anime pacing). */
  averageClipSeconds?: number;
  exportResolution: TargetExportResolution;
  /** Optional explicit AI generation resolution (`768P` | `2K`). Decoupled from `exportResolution`. */
  generationResolution?: VideoGenerationResolution;
  preferEconomy768p?: boolean;
  /** Number of new character sheet / reference / thumbnail images to generate via KiosAPI `auto` group. */
  imageGenerationsCount?: number;
  imageModelId?: string;
  /** Estimated LLM tokens for creative dev + scene planning + subtitle planning. */
  estimatedPromptTokens?: number;
  estimatedCompletionTokens?: number;
}

export interface ItemizedProductionEstimate {
  clipCount: number;
  totalDurationSeconds: number;
  resolutionMapping: ResolutionMappingResult;
  videoRatePerSecondUsd: number;
  /** Exact 6 categories required by Bagian 25 */
  breakdown: {
    videoGenerationCostUsd: number;
    voiceGenerationCostUsd: number;
    musicCostUsd: number;
    sfxCostUsd: number;
    processingCostUsd: number;
    totalCostUsd: number;
  };
  /** Granular sub-components inside processingCostUsd for full auditability */
  details: {
    llmBrainCostUsd: number;
    imageReferenceCostUsd: number;
    localFfmpegAssemblyCostUsd: number;
    audioModeNote: string;
  };
  currency: "USD";
}

/**
 * Produces a transparent, itemized pre-production cost estimate for Stage 5 Approval 2.
 */
export function estimateEpisodeProductionCost(
  input: ProductionEstimateInput
): ItemizedProductionEstimate {
  const totalSeconds = Math.max(4, Math.round(input.totalDurationSeconds));
  const clipLen = Math.min(15, Math.max(4, Math.round(input.averageClipSeconds ?? 6)));
  const clipCount = Math.ceil(totalSeconds / clipLen);

  const resolvedGen: VideoGenerationResolution =
    input.generationResolution ??
    (input.exportResolution === "720p"
      ? "768P"
      : input.preferEconomy768p
        ? "768P"
        : "2K");
  const resolvedPlan = resolveVideoResolutionPlan(resolvedGen, input.exportResolution);
  const resolutionMapping: ResolutionMappingResult =
    resolvedPlan.conversionMethod === "downscale_2k_to_720p"
      ? {
          exportResolution: input.exportResolution,
          nativeResolution: resolvedPlan.generationResolution,
          isNativeExactMatch: false,
          conversionMethod: "downscale_768p_to_720p",
          honestDisclosure: resolvedPlan.honestDisclosure,
        }
      : {
          exportResolution: input.exportResolution,
          nativeResolution: resolvedPlan.generationResolution,
          isNativeExactMatch: false,
          conversionMethod: resolvedPlan.conversionMethod,
          honestDisclosure: resolvedPlan.honestDisclosure,
        };
  const videoRatePerSecondUsd =
    MINIMAX_H3_USD_PER_SECOND[resolvedPlan.generationResolution];

  const videoGenerationCostUsd = calculateMiniMaxClipCostUsd(
    totalSeconds,
    resolvedPlan.generationResolution
  );

  // Confirmed Audio Strategy: MiniMax-H3 native stereo audio is bundled into video cost ($0 separate voice/music/sfx charge)
  const voiceGenerationCostUsd = 0;
  const musicCostUsd = 0;
  const sfxCostUsd = 0;

  const llmBrainCostUsd = calculateDeepSeekTokenCostUsd({
    promptTokens: input.estimatedPromptTokens ?? 25_000,
    completionTokens: input.estimatedCompletionTokens ?? 10_000,
  });

  const imageReferenceCostUsd = calculateKiosApiImageCostUsd(
    input.imageGenerationsCount ?? 0,
    input.imageModelId ?? "gpt-image-2"
  );

  // Local modular FFmpeg worker runs on owner's computer ($0 cloud render fee)
  const localFfmpegAssemblyCostUsd = 0;

  const processingCostUsd = roundUsd(
    llmBrainCostUsd + imageReferenceCostUsd + localFfmpegAssemblyCostUsd
  );

  const totalCostUsd = roundUsd(
    videoGenerationCostUsd +
      voiceGenerationCostUsd +
      musicCostUsd +
      sfxCostUsd +
      processingCostUsd
  );

  return {
    clipCount,
    totalDurationSeconds: totalSeconds,
    resolutionMapping,
    videoRatePerSecondUsd,
    breakdown: {
      videoGenerationCostUsd,
      voiceGenerationCostUsd,
      musicCostUsd,
      sfxCostUsd,
      processingCostUsd,
      totalCostUsd,
    },
    details: {
      llmBrainCostUsd,
      imageReferenceCostUsd,
      localFfmpegAssemblyCostUsd,
      audioModeNote:
        "Voice, BGM, and SFX are generated natively inside MiniMax-H3 (generate_audio: true) with local FFmpeg audio smoothing/crossfade ($0 separate audio API billing).",
    },
    currency: "USD",
  };
}

// ============================================================================
// KIOSAPI.ID VERIFIED OFFICIAL IDR PRICING (https://kiosapi.id/pricing)
// ============================================================================
// Directly verified from Kiosapi.id official pricing catalog & OpenAPI spec:
// - Voice TTS (per 1,000 input characters, charged on success):
//     - xai/grok-tts             : Rp 500 / 1,000 chars (ACTIVE PRIMARY)
//     - minimax/speech-2.8-turbo : Rp 2.500 / 1,000 chars (LEGACY — restorable, not active)
//     - minimax/speech-2.8-hd    : Rp 4.000 / 1,000 chars (LEGACY — restorable, not active)
// - Secondary Video MiniMax H3 (per output second, 4..12s, charged on success):
//     - minimax/h3     (768p)    : Rp 2.500 / second
//     - minimax/h3     (2k)      : Rp 4.000 / second
//     - minimax/h3-i2v (768p)    : Rp 2.500 / second
//     - minimax/h3-i2v (2k)      : Rp 4.000 / second

export type KiosApiIdActiveTtsModelId = "xai/grok-tts";
export type KiosApiIdLegacyTtsModelId =
  | "minimax/speech-2.8-turbo"
  | "minimax/speech-2.8-hd";
export type KiosApiIdTtsModelId =
  | KiosApiIdActiveTtsModelId
  | KiosApiIdLegacyTtsModelId;
export const PRIMARY_TTS_MODEL_ID: KiosApiIdActiveTtsModelId = "xai/grok-tts";

export function normalizeKiosApiIdTtsModelId(
  raw: unknown,
  fallback: KiosApiIdTtsModelId = PRIMARY_TTS_MODEL_ID
): KiosApiIdTtsModelId {
  if (
    raw === "xai/grok-tts" ||
    raw === "minimax/speech-2.8-turbo" ||
    raw === "minimax/speech-2.8-hd"
  ) {
    return raw;
  }
  return fallback;
}

export type KiosApiIdVideoModelId = "minimax/h3" | "minimax/h3-i2v";
export type KiosApiIdVideoOption = "768p" | "2k";

export const KIOSAPI_ID_TTS_IDR_PER_1K_CHARS: Record<KiosApiIdTtsModelId, number> = {
  "xai/grok-tts": 500,
  "minimax/speech-2.8-turbo": 2500,
  "minimax/speech-2.8-hd": 4000,
};

export const KIOSAPI_ID_VIDEO_IDR_PER_SECOND: Record<KiosApiIdVideoOption, number> = {
  "768p": 2500,
  "2k": 4000,
};

export function roundIdr(amount: number): number {
  return Math.round(amount * 100) / 100;
}

function clampDiscountPct(discountPct: number | undefined): number {
  if (discountPct === undefined || !Number.isFinite(discountPct)) return 0;
  return Math.max(0, Math.min(20, discountPct));
}

/**
 * Estimates Kiosapi.id TTS cost in IDR (billed per 1,000 input chars).
 * Defaults to active primary model `xai/grok-tts` (Rp 500 / 1,000 chars);
 * preserves legacy MiniMax Speech 2.8 Turbo (Rp 2.500) and HD (Rp 4.000) rates when explicitly passed.
 */
export function calculateKiosApiIdTtsCostIdr(params: {
  inputChars: number;
  modelId?: KiosApiIdTtsModelId | string;
  discountPct?: number;
}): {
  inputChars: number;
  kiloChars: number;
  unitPriceIdr: number;
  grossIdr: number;
  discountPct: number;
  netIdr: number;
  currency: "IDR";
} {
  if (!Number.isFinite(params.inputChars) || params.inputChars < 0) {
    throw new Error(`Invalid TTS inputChars: ${params.inputChars}`);
  }
  const modelKey: KiosApiIdTtsModelId = normalizeKiosApiIdTtsModelId(
    params.modelId,
    PRIMARY_TTS_MODEL_ID
  );
  const unitPriceIdr = KIOSAPI_ID_TTS_IDR_PER_1K_CHARS[modelKey];
  const kiloChars = params.inputChars / 1000;
  const grossIdr = roundIdr(kiloChars * unitPriceIdr);
  const discountPct = clampDiscountPct(params.discountPct);
  const netIdr = roundIdr(grossIdr * (1 - discountPct / 100));

  return {
    inputChars: params.inputChars,
    kiloChars: Math.round(kiloChars * 10000) / 10000,
    unitPriceIdr,
    grossIdr,
    discountPct,
    netIdr,
    currency: "IDR",
  };
}

/**
 * Estimates Kiosapi.id Secondary MiniMax H3 video generation cost in IDR (4..12s).
 */
export function calculateKiosApiIdVideoCostIdr(params: {
  durationSeconds: number;
  option: KiosApiIdVideoOption;
  discountPct?: number;
}): {
  durationSeconds: number;
  option: KiosApiIdVideoOption;
  unitPriceIdr: number;
  grossIdr: number;
  discountPct: number;
  netIdr: number;
  currency: "IDR";
} {
  if (
    !Number.isInteger(params.durationSeconds) ||
    params.durationSeconds < 4 ||
    params.durationSeconds > 12
  ) {
    throw new Error(
      `Kiosapi.id MiniMax H3 durationSeconds must be an integer between 4 and 12 (received ${params.durationSeconds}).`
    );
  }
  const unitPriceIdr = KIOSAPI_ID_VIDEO_IDR_PER_SECOND[params.option];
  const grossIdr = roundIdr(params.durationSeconds * unitPriceIdr);
  const discountPct = clampDiscountPct(params.discountPct);
  const netIdr = roundIdr(grossIdr * (1 - discountPct / 100));

  return {
    durationSeconds: params.durationSeconds,
    option: params.option,
    unitPriceIdr,
    grossIdr,
    discountPct,
    netIdr,
    currency: "IDR",
  };
}

export interface KiosApiIdVideoResolutionMapping {
  exportResolution: TargetExportResolution;
  option: KiosApiIdVideoOption;
  conversionMethod: "downscale_2k_to_1080p" | "downscale_768p_to_720p" | "upscale_768p_to_1080p";
  honestDisclosure: string;
}

/**
 * Maps SHAA target export resolution (720p / 1080p) to Kiosapi.id MiniMax H3 lowercase option keys (`768p` / `2k`).
 */
export function mapExportToKiosApiIdVideoOption(
  exportResolution: TargetExportResolution,
  preferEconomy768p = false
): KiosApiIdVideoResolutionMapping {
  if (exportResolution === "720p") {
    return {
      exportResolution: "720p",
      option: "768p",
      conversionMethod: "downscale_768p_to_720p",
      honestDisclosure:
        "Kiosapi.id MiniMax H3 renders natively at 768p and is downscaled cleanly to 720p @ 24 FPS via local FFmpeg Worker.",
    };
  }
  if (preferEconomy768p) {
    return {
      exportResolution: "1080p",
      option: "768p",
      conversionMethod: "upscale_768p_to_1080p",
      honestDisclosure:
        "Economy mode: Kiosapi.id MiniMax H3 renders natively at 768p and is upscaled to 1080p @ 24 FPS via local FFmpeg Worker.",
    };
  }
  return {
    exportResolution: "1080p",
    option: "2k",
    conversionMethod: "downscale_2k_to_1080p",
    honestDisclosure:
      "Primary 1080p standard: Kiosapi.id MiniMax H3 renders natively at 2k and is downscaled to crisp 1080p @ 24 FPS via local FFmpeg Worker.",
  };
}

/**
 * Pre-audition IDR cost estimator for Voice Identity Bible auditions.
 * Supports active Grok TTS (`grokSamplesChars`, Rp 500/1k chars) as well as legacy
 * MiniMax Speech 2.8 Turbo/HD batch inputs for backward compatibility.
 */
export function estimateVoiceAuditionBatchIdr(params: {
  grokSamplesChars?: number[];
  turboSamplesChars?: number[];
  hdSamplesChars?: number[];
  discountPct?: number;
}): {
  grokSampleCount: number;
  grokTotalChars: number;
  grokCostIdr: number;
  turboSampleCount: number;
  hdSampleCount: number;
  turboTotalChars: number;
  hdTotalChars: number;
  turboCostIdr: number;
  hdCostIdr: number;
  totalEstimatedIdr: number;
  currency: "IDR";
} {
  const grokCharsList = params.grokSamplesChars ?? [];
  const turboCharsList = params.turboSamplesChars ?? [];
  const hdCharsList = params.hdSamplesChars ?? [];

  const grokTotalChars = grokCharsList.reduce((a, b) => a + Math.max(0, b), 0);
  const turboTotalChars = turboCharsList.reduce((a, b) => a + Math.max(0, b), 0);
  const hdTotalChars = hdCharsList.reduce((a, b) => a + Math.max(0, b), 0);

  const grokCalc = calculateKiosApiIdTtsCostIdr({
    inputChars: grokTotalChars,
    modelId: "xai/grok-tts",
    discountPct: params.discountPct,
  });
  const turboCalc = calculateKiosApiIdTtsCostIdr({
    inputChars: turboTotalChars,
    modelId: "minimax/speech-2.8-turbo",
    discountPct: params.discountPct,
  });
  const hdCalc = calculateKiosApiIdTtsCostIdr({
    inputChars: hdTotalChars,
    modelId: "minimax/speech-2.8-hd",
    discountPct: params.discountPct,
  });

  return {
    grokSampleCount: grokCharsList.length,
    grokTotalChars,
    grokCostIdr: grokCalc.netIdr,
    turboSampleCount: turboCharsList.length,
    hdSampleCount: hdCharsList.length,
    turboTotalChars,
    hdTotalChars,
    turboCostIdr: turboCalc.netIdr,
    hdCostIdr: hdCalc.netIdr,
    totalEstimatedIdr: roundIdr(grokCalc.netIdr + turboCalc.netIdr + hdCalc.netIdr),
    currency: "IDR",
  };
}

export interface AlternativeVideoScenarioCost {
  durationSeconds: number;
  generationResolution: VideoGenerationResolution;
  exportResolution: TargetExportResolution;
  resolutionPlan: ResolvedVideoResolutionPlan;
  estimatedClipCount: number;
  minClipCount: number;
  maxClipCount: number;
  primaryScenarioUsd: {
    provider: "kiosapi";
    label: string;
    currency: "USD";
    ratePerSecUsd: number;
    totalUsd: number;
  };
  fallbackScenarioIdr: {
    provider: "kiosapi_id";
    label: string;
    currency: "IDR";
    option: KiosApiIdVideoOption;
    ratePerSecIdr: number;
    grossIdr: number;
    discountPct: number;
    totalIdr: number;
  };
  /** Always false: primary USD and fallback IDR are alternative routing scenarios, NEVER summed. */
  summed: false;
  costScenariosNote: string;
}

/**
 * Single centralized video scenario estimator consumed by `/create`, `/review`,
 * `/production`, and Budget Forecasts. Pricing depends strictly on `generationResolution`
 * (`768P` | `2K`) — changing `exportResolution` NEVER alters video generation cost.
 */
export function calculateAlternativeVideoScenarioCosts(params: {
  durationSeconds: number;
  generationResolution: VideoGenerationResolution;
  exportResolution: TargetExportResolution;
  preferredClipSeconds?: number;
  kiosApiIdDiscountPct?: number;
}): AlternativeVideoScenarioCost {
  if (!Number.isFinite(params.durationSeconds) || params.durationSeconds < 0) {
    throw new Error(`Invalid durationSeconds: ${params.durationSeconds}`);
  }
  const durationSeconds = Math.round(params.durationSeconds);
  const plan = resolveVideoResolutionPlan(
    params.generationResolution,
    params.exportResolution
  );
  const clipTarget = Math.max(4, Math.min(12, Math.round(params.preferredClipSeconds ?? 6)));
  const estimatedClipCount = durationSeconds > 0 ? Math.max(1, Math.ceil(durationSeconds / clipTarget)) : 0;
  const minClipCount = durationSeconds > 0 ? Math.ceil(durationSeconds / 12) : 0;
  const maxClipCount = durationSeconds >= 4 ? Math.floor(durationSeconds / 4) : durationSeconds > 0 ? 1 : 0;

  const totalUsd = roundUsd(durationSeconds * plan.primaryRatePerSecUsd);
  const grossIdr = roundIdr(durationSeconds * plan.fallbackRatePerSecIdr);
  const discountPct = clampDiscountPct(params.kiosApiIdDiscountPct);
  const totalIdr = roundIdr(grossIdr * (1 - discountPct / 100));

  return {
    durationSeconds,
    generationResolution: params.generationResolution,
    exportResolution: params.exportResolution,
    resolutionPlan: plan,
    estimatedClipCount,
    minClipCount,
    maxClipCount,
    primaryScenarioUsd: {
      provider: "kiosapi",
      label: "Provider Utama — KiosAPI.com",
      currency: "USD",
      ratePerSecUsd: plan.primaryRatePerSecUsd,
      totalUsd,
    },
    fallbackScenarioIdr: {
      provider: "kiosapi_id",
      label: "Provider Cadangan — Kiosapi.id",
      currency: "IDR",
      option: plan.kiosApiIdOption,
      ratePerSecIdr: plan.fallbackRatePerSecIdr,
      grossIdr,
      discountPct,
      totalIdr,
    },
    summed: false,
    costScenariosNote: COST_SCENARIOS_SEPARATION_NOTE_ID,
  };
}

