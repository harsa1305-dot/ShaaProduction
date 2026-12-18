import {
  ProviderError,
  type CreateKiosApiIdVideoInput,
  type CreateMiniMaxVideoInput,
} from "@/lib/providers";
import type { UnifiedVideoJobInput, VideoCurrency, VideoProviderId } from "./types";

export interface VideoProviderSpec {
  id: VideoProviderId;
  displayName: string;
  role: "owner_selectable";
  currency: VideoCurrency;
  minSeconds: number;
  maxSeconds: number;
  supportedResolutions: readonly string[];
  endpoints: {
    create: string;
    poll: string;
    download: string;
    verify: string;
  };
  models: readonly string[];
}

export const VIDEO_PROVIDER_SPECS: Record<VideoProviderId, VideoProviderSpec> = {
  kiosapi: {
    id: "kiosapi",
    displayName: "KiosAPI.com · MiniMax H3",
    role: "owner_selectable",
    currency: "USD",
    minSeconds: 4,
    maxSeconds: 15,
    supportedResolutions: ["480P", "768P", "2K"],
    endpoints: {
      create: "POST https://kiosapi.com/v1/videos",
      poll: "GET https://kiosapi.com/v1/videos/{id}",
      download: "GET https://kiosapi.com/v1/videos/{id}/content",
      verify: "GET https://kiosapi.com/v1/models",
    },
    models: ["MiniMax-H3"],
  },
  kiosapi_id: {
    id: "kiosapi_id",
    displayName: "Kiosapi.id · MiniMax H3",
    role: "owner_selectable",
    currency: "IDR",
    minSeconds: 4,
    maxSeconds: 12,
    supportedResolutions: ["768p", "2k"],
    endpoints: {
      create: "POST https://api.kiosapi.id/v1/videos/generations",
      poll: "GET https://api.kiosapi.id/v1/jobs/{id}",
      download: "GET https://api.kiosapi.id/v1/jobs/{id}/video",
      verify: "GET https://api.kiosapi.id/v1/models",
    },
    models: ["minimax/h3", "minimax/h3-i2v"],
  },
};

export function getCurrencyForVideoProvider(provider: VideoProviderId): VideoCurrency {
  return provider === "kiosapi" ? "USD" : "IDR";
}

/**
 * STRICT OWNER-CONTROLLED SELECTION INVARIANT:
 * Automatic provider fallback and automatic provider switching are PERMANENTLY DISABLED.
 * Always returns `false` for EVERY error (including `INSUFFICIENT_BALANCE`, 401, 402, 403,
 * 429, 502, 504, timeout, network, or validation errors).
 *
 * The owner explicitly selects provider & model independently — SHAA Productions NEVER
 * silently routes a job to another provider.
 */
export function shouldTriggerVideoProviderFallback(_error: unknown): boolean {
  void _error;
  return false;
}

/**
 * Maps a unified SHAA video job request strictly into KiosAPI.com `/v1/videos` contract.
 * Preserves `MiniMax-H3` by default unless the owner explicitly selected another verified model.
 */
export function mapUnifiedInputToKiosApiRequest(
  input: UnifiedVideoJobInput
): CreateMiniMaxVideoInput {
  const model = input.selectedModelId?.trim() || "MiniMax-H3";
  if (!VIDEO_PROVIDER_SPECS.kiosapi.models.includes(model)) {
    throw new ProviderError({
      provider: "kiosapi",
      code: "VALIDATION_ERROR",
      retryable: false,
      endpoint: "https://kiosapi.com/v1/videos",
      message: `Model '${model}' tidak kompatibel dengan KiosAPI.com. Model yang didukung: ${VIDEO_PROVIDER_SPECS.kiosapi.models.join(", ")}.`,
    });
  }
  return {
    model,
    prompt: input.prompt,
    seconds: input.seconds,
    resolution: input.resolution,
    aspectRatio: input.aspectRatio,
    generateAudio: input.generateAudio ?? true,
    inputReference: input.inputReference,
    images: input.images,
  };
}

const KIOSAPI_ID_ASPECT_RATIOS = new Set(["16:9", "9:16", "1:1", "4:3", "3:4"]);

/**
 * Maps a unified SHAA video job request strictly into Kiosapi.id `/v1/videos/generations` contract.
 * Enforces verified capability differences honestly:
 * - Duration strictly 4..12s (Kiosapi.id rejects >12s; never silently truncates).
 * - Resolution options strictly `768p` or `2k` (`480P` is unsupported on Kiosapi.id).
 * - Aspect ratios strictly 16:9, 9:16, 1:1, 4:3, 3:4.
 * - Image-to-video (`minimax/h3-i2v`) requires base64 + MIME; multi-image URL arrays
 *   (`images[]` from KiosAPI.com) cannot be sent as URLs to Kiosapi.id.
 */
export function mapUnifiedInputToKiosApiIdRequest(
  input: UnifiedVideoJobInput
): CreateKiosApiIdVideoInput {
  if (!Number.isInteger(input.seconds) || input.seconds < 4 || input.seconds > 12) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      endpoint: "https://api.kiosapi.id/v1/videos/generations",
      message: `Kiosapi.id MiniMax H3 supports duration 4..12 seconds (requested ${input.seconds}s). Adjust scene duration before routing to Kiosapi.id.`,
    });
  }

  if (input.resolution === "480P") {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "UNSUPPORTED_CAPABILITY",
      retryable: false,
      endpoint: "https://api.kiosapi.id/v1/videos/generations",
      message:
        "Kiosapi.id MiniMax H3 only supports '768p' and '2k' options (480P is KiosAPI.com-only).",
    });
  }

  if (!KIOSAPI_ID_ASPECT_RATIOS.has(input.aspectRatio)) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "UNSUPPORTED_CAPABILITY",
      retryable: false,
      endpoint: "https://api.kiosapi.id/v1/videos/generations",
      message: `Kiosapi.id MiniMax H3 does not support aspect ratio '${input.aspectRatio}' (supported: 16:9, 9:16, 1:1, 4:3, 3:4).`,
    });
  }

  const explicitModel = input.selectedModelId?.trim();
  if (explicitModel && !VIDEO_PROVIDER_SPECS.kiosapi_id.models.includes(explicitModel)) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      endpoint: "https://api.kiosapi.id/v1/videos/generations",
      message: `Model '${explicitModel}' tidak kompatibel dengan Kiosapi.id. Model yang didukung: ${VIDEO_PROVIDER_SPECS.kiosapi_id.models.join(", ")}.`,
    });
  }

  const option: "768p" | "2k" = input.resolution === "768P" ? "768p" : "2k";
  const hasBase64I2v = Boolean(input.fallbackImageBase64 && input.fallbackImageMime);

  // Strict owner model fidelity: NEVER silently switch `minimax/h3` <-> `minimax/h3-i2v`.
  if (explicitModel === "minimax/h3") {
    return {
      mode: "t2v",
      model: "minimax/h3",
      prompt: input.prompt,
      option,
      durationSeconds: input.seconds,
      aspectRatio: input.aspectRatio as "16:9" | "9:16" | "1:1" | "4:3" | "3:4",
    };
  }

  if (explicitModel === "minimax/h3-i2v") {
    if (!hasBase64I2v) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "VALIDATION_ERROR",
        retryable: false,
        endpoint: "https://api.kiosapi.id/v1/videos/generations",
        message:
          "Model Kiosapi.id 'minimax/h3-i2v' membutuhkan gambar referensi base64 (karakter terkunci di bucket mascots). Pilih model 'minimax/h3' untuk Text-to-Video atau kunci referensi karakter terlebih dahulu.",
      });
    }
    return {
      mode: "i2v",
      model: "minimax/h3-i2v",
      prompt: input.prompt,
      option,
      durationSeconds: input.seconds,
      aspectRatio: input.aspectRatio as "16:9" | "9:16" | "1:1" | "4:3" | "3:4",
      imageBase64: input.fallbackImageBase64,
      imageMime: input.fallbackImageMime,
    };
  }

  if (hasBase64I2v) {
    return {
      mode: "i2v",
      model: "minimax/h3-i2v",
      prompt: input.prompt,
      option,
      durationSeconds: input.seconds,
      aspectRatio: input.aspectRatio as "16:9" | "9:16" | "1:1" | "4:3" | "3:4",
      imageBase64: input.fallbackImageBase64,
      imageMime: input.fallbackImageMime,
    };
  }

  if (input.inputReference || (input.images && input.images.length > 0)) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "UNSUPPORTED_CAPABILITY",
      retryable: false,
      endpoint: "https://api.kiosapi.id/v1/videos/generations",
      message:
        "Kiosapi.id MiniMax H3 I2V requires base64 image (`fallbackImageBase64` + `fallbackImageMime`) rather than KiosAPI.com URL `input_reference`/`images` arrays.",
    });
  }

  return {
    mode: "t2v",
    model: "minimax/h3",
    prompt: input.prompt,
    option,
    durationSeconds: input.seconds,
    aspectRatio: input.aspectRatio as "16:9" | "9:16" | "1:1" | "4:3" | "3:4",
  };
}
