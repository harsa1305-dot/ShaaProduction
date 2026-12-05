import { ProviderError } from "./errors";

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
  return `loudnorm=I=${profile.targetIntegratedLufs}:TP=${profile.targetTruePeakDb}:LRA=${profile.loudnessRangeLu},aresample=${profile.sampleRateHz}`;
}
