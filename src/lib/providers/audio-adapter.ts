import { ProviderError } from "./errors";
import type { KiosApiIdAdapter } from "./kiosapi-id";
import {
  isVoiceIdCompatibleWithModel,
  KIOSAPI_ID_GROK_VOICE_PRESETS,
  type KiosApiIdIndonesianVoiceId,
} from "./voice-presets";
import {
  PRIMARY_TTS_MODEL_ID,
  type KiosApiIdTtsModelId,
} from "./cost-calculator";

/**
 * Modular Audio Strategy & Capability Registry (Bagian 17 & 18 + Confirmed Decision #3).
 *
 * Confirmed Architecture:
 * - Active mode: MiniMax-H3 Native Audio (`generate_audio: true`) bundled inside each video clip,
 *   post-processed by our modular local FFmpeg worker (loudness normalization, de-click smoothing,
 *   and clip-boundary audio crossfades).
 * - Honest limitation: KiosAPI does NOT expose separate MiniMax Speech (`t2a_v2`), Voice Cloning,
 *   Music Generation, or dedicated SFX endpoints (and MiniMax official Music API closed for new
 *   accounts on 2026-08-20).
 * - Zero fake integrations and zero unauthorized audio providers are added.
 * - Clean modular interfaces remain ready for future opt-in dedicated audio providers.
 */

export type AudioStrategyMode = "minimax_h3_native";

export interface FfmpegAudioPostProcessProfile {
  /** Target integrated loudness (YouTube/TikTok broadcast standard: -14 LUFS). */
  targetIntegratedLufs: number;
  /** Maximum true peak ceiling in dBTP. */
  targetTruePeakDb: number;
  /** Loudness range target in LU. */
  loudnessRangeLu: number;
  /** Audio crossfade duration in seconds between consecutive assembled clips. */
  clipCrossfadeSeconds: number;
  /** Output stereo sample rate in Hz. */
  sampleRateHz: number;
  /** Output AAC bitrate in kbps. */
  audioBitrateKbps: number;
}

export const DEFAULT_ANIME_AUDIO_POSTPROCESS: FfmpegAudioPostProcessProfile = {
  targetIntegratedLufs: -14,
  targetTruePeakDb: -1.5,
  loudnessRangeLu: 7,
  clipCrossfadeSeconds: 0.18,
  sampleRateHz: 48_000,
  audioBitrateKbps: 192,
};

export interface AudioCapabilityStatus {
  mode: AudioStrategyMode;
  nativeVideoAudio: {
    supported: true;
    provider: "kiosapi:MiniMax-H3";
    parameter: "generate_audio: true";
    details: string;
  };
  ffmpegPostProcessing: {
    supported: true;
    profile: FfmpegAudioPostProcessProfile;
    details: string;
  };
  dedicatedVoiceTts: {
    supported: false;
    reason: string;
  };
  dedicatedMusicApi: {
    supported: false;
    reason: string;
  };
  dedicatedSfxApi: {
    supported: false;
    reason: string;
  };
}

export interface VoiceSynthesisRequest {
  characterName: string;
  text: string;
  language: "id" | "en";
  voiceProfileVersion: number;
  voiceId?: KiosApiIdIndonesianVoiceId;
  modelId?: KiosApiIdTtsModelId;
  speed?: number;
  emotion?: string;
}

export interface DedicatedAudioProvider {
  readonly id: string;
  readonly supportsVoiceTts: boolean;
  readonly supportsMusic: boolean;
  readonly supportsSfx: boolean;
  synthesizeVoice(req: VoiceSynthesisRequest): Promise<Uint8Array>;
}

export function getAudioCapabilityStatus(): AudioCapabilityStatus {
  return {
    mode: "minimax_h3_native",
    nativeVideoAudio: {
      supported: true,
      provider: "kiosapi:MiniMax-H3",
      parameter: "generate_audio: true",
      details:
        "Synchronized stereo dialogue, ambient sound, SFX, and background music generated natively inside MiniMax-H3 video clips.",
    },
    ffmpegPostProcessing: {
      supported: true,
      profile: DEFAULT_ANIME_AUDIO_POSTPROCESS,
      details:
        "Modular local FFmpeg pipeline applies EBU R128 loudness normalization (-14 LUFS), smoothing, and clip-boundary crossfade.",
    },
    dedicatedVoiceTts: {
      supported: false,
      reason:
        "KiosAPI does not expose MiniMax Speech (t2a_v2) or Voice Cloning endpoints. Voice guidance is applied via the locked Voice Identity Bible in MiniMax-H3 audiovisual prompts.",
    },
    dedicatedMusicApi: {
      supported: false,
      reason:
        "KiosAPI has no MiniMax Music endpoint, and MiniMax closed paid Music API access to new accounts on 2026-08-20.",
    },
    dedicatedSfxApi: {
      supported: false,
      reason:
        "No standalone MiniMax SFX endpoint exists on KiosAPI; SFX cues are directed natively within MiniMax-H3 audiovisual prompts.",
    },
  };
}

/**
 * Default modular stub that honestly refuses separate voice TTS calls
 * rather than faking an unsupported endpoint or invoking an unapproved provider.
 */
export class NativeOnlyAudioAdapter implements DedicatedAudioProvider {
  public readonly id = "minimax_h3_native_only";
  public readonly supportsVoiceTts = false;
  public readonly supportsMusic = false;
  public readonly supportsSfx = false;

  async synthesizeVoice(): Promise<Uint8Array> {
    throw new ProviderError({
      provider: "kiosapi",
      code: "UNSUPPORTED_CAPABILITY",
      retryable: false,
      message:
        "Standalone MiniMax Speech (t2a_v2) endpoint is not available via KiosAPI. Use MiniMax-H3 native audio (`generate_audio: true`) or approve an additional voice provider.",
    });
  }
}

/**
 * Builds the FFmpeg audio filtergraph fragment for smoothing & loudness normalization
 * used by the modular local/cloud FFmpeg assembler in Phase 4.
 */
export function buildFfmpegAudioNormalizeFilter(
  profile: FfmpegAudioPostProcessProfile = DEFAULT_ANIME_AUDIO_POSTPROCESS
): string {
  return `loudnorm=I=${profile.targetIntegratedLufs}:TP=${profile.targetTruePeakDb}:LRA=${profile.loudnessRangeLu},aresample=${profile.sampleRateHz},asetpts=N/SR/TB`;
}

export interface UnifiedVoiceEngineCapabilityStatus {
  primaryVoiceProvider: "kiosapi_id";
  primaryModel: "xai/grok-tts";
  legacyModels: readonly ["minimax/speech-2.8-turbo", "minimax/speech-2.8-hd"];
  verifiedGrokVoiceCount: number;
  verifiedIndonesianPresetCount: number;
  pricingIdrPer1kChars: {
    grokTts: number;
    turbo: number;
    hd: number;
  };
  paidGenerationEnabled: boolean;
  mockPreviewReady: boolean;
  nativeVideoAudioFallback: AudioCapabilityStatus["nativeVideoAudio"];
  ffmpegPostProcessing: AudioCapabilityStatus["ffmpegPostProcessing"];
  dedicatedMusicApi: AudioCapabilityStatus["dedicatedMusicApi"];
  dedicatedSfxApi: AudioCapabilityStatus["dedicatedSfxApi"];
}

/**
 * Unified Media Engine capability report combining Kiosapi.id Grok TTS (`xai/grok-tts`)
 * as Primary Voice Engine with KiosAPI.com MiniMax-H3 native audio and local FFmpeg normalization.
 */
export function getUnifiedVoiceEngineCapabilityStatus(
  paidGenerationEnabled = false
): UnifiedVoiceEngineCapabilityStatus {
  const base = getAudioCapabilityStatus();
  return {
    primaryVoiceProvider: "kiosapi_id",
    primaryModel: "xai/grok-tts",
    legacyModels: ["minimax/speech-2.8-turbo", "minimax/speech-2.8-hd"],
    verifiedGrokVoiceCount: KIOSAPI_ID_GROK_VOICE_PRESETS.length,
    verifiedIndonesianPresetCount: KIOSAPI_ID_GROK_VOICE_PRESETS.length,
    pricingIdrPer1kChars: {
      grokTts: 500,
      turbo: 2500,
      hd: 4000,
    },
    paidGenerationEnabled,
    mockPreviewReady: true,
    nativeVideoAudioFallback: base.nativeVideoAudio,
    ffmpegPostProcessing: base.ffmpegPostProcessing,
    dedicatedMusicApi: base.dedicatedMusicApi,
    dedicatedSfxApi: base.dedicatedSfxApi,
  };
}

/**
 * Modular Dedicated Voice TTS Adapter powered by Kiosapi.id Grok TTS (`xai/grok-tts`).
 * Preserves legacy MiniMax Speech 2.8 support when explicitly requested without automatic fallback.
 * Strictly enforces the paid generation safety gate so zero balance is spent unless explicitly authorized.
 */
export class KiosApiIdVoiceAdapter implements DedicatedAudioProvider {
  public readonly id = "kiosapi_id_grok_tts";
  public readonly supportsVoiceTts = true;
  public readonly supportsMusic = false;
  public readonly supportsSfx = false;

  private readonly adapter: Pick<KiosApiIdAdapter, "synthesizeSpeech">;
  private readonly allowPaidLiveGeneration: boolean;

  constructor(options: {
    adapter: Pick<KiosApiIdAdapter, "synthesizeSpeech">;
    allowPaidLiveGeneration?: boolean;
  }) {
    this.adapter = options.adapter;
    this.allowPaidLiveGeneration = Boolean(options.allowPaidLiveGeneration);
  }

  async synthesizeVoice(req: VoiceSynthesisRequest): Promise<Uint8Array> {
    if (!this.allowPaidLiveGeneration) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "UNSUPPORTED_CAPABILITY",
        retryable: false,
        message:
          "Live paid voice synthesis via Kiosapi.id is locked until explicit studio owner approval. Use mock preview mode for zero-cost audition testing.",
      });
    }

    const modelId = req.modelId ?? PRIMARY_TTS_MODEL_ID;
    const voiceId = req.voiceId;
    if (!voiceId || !isVoiceIdCompatibleWithModel(voiceId, modelId)) {
      throw new ProviderError({
        provider: "kiosapi_id",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Missing or incompatible voice_id '${voiceId ?? ""}' for model '${modelId}' (character '${req.characterName}').`,
      });
    }

    const result = await this.adapter.synthesizeSpeech({
      input: req.text,
      voice: voiceId,
      model: modelId,
      language: req.language,
      responseFormat: "mp3",
      speed: req.speed ?? 1.0,
    });

    return result.bytes;
  }
}
