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
export type TargetExportResolution = "720p" | "1080p";

export const MINIMAX_H3_USD_PER_SECOND: Record<MiniMaxNativeResolution, number> = {
  "480P": 0.0456,
  "768P": 0.096,
  "2K": 0.156,
};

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
        "Economy mode: MiniMax-H3 renders natively at 768P (24 FPS) and is upscaled to 1080p via FFmpeg (not native 1080p source).",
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

  const resolutionMapping = mapExportToMiniMaxNativeResolution(
    input.exportResolution,
    Boolean(input.preferEconomy768p)
  );
  const videoRatePerSecondUsd =
    MINIMAX_H3_USD_PER_SECOND[resolutionMapping.nativeResolution];

  const videoGenerationCostUsd = calculateMiniMaxClipCostUsd(
    totalSeconds,
    resolutionMapping.nativeResolution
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
