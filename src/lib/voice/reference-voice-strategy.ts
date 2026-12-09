import type { MascotSlug } from "@/lib/mascots/official-mascots";
import { AUDITED_VOICE_REFERENCE_ASSETS } from "@/lib/production/reference-assets";

/**
 * Verified Voice Reference & Cloning Capability Matrix (Real Production Readiness — Section 4).
 *
 * STRICT HONESTY RULES:
 *   - NEVER claims Kiosapi.id supports voice cloning or reference-audio conditioning when
 *     only the 9 fixed Indonesian presets are exposed by `POST /v1/audio/speech`.
 *   - NEVER labels a fixed stock preset as a "clone" or "exact match".
 *   - Keeps ElevenLabs strictly disabled unless explicitly approved by the owner.
 *   - Keeps ALL optional new voice-cloning providers strictly disabled (`active: false`)
 *     until the owner explicitly approves external MP3 upload, provider activation, and cap.
 */

export type VoiceMatchingMethod =
  | "fixed_preset_approximation"
  | "instant_reference_cloning"
  | "rapid_voice_clone_upload";

export type VoiceProviderCandidateId =
  | "kiosapi_id"
  | "fish_audio"
  | "minimax_direct"
  | "cartesia_sonic"
  | "elevenlabs";

export interface VoiceProviderCapabilityEntry {
  providerId: VoiceProviderCandidateId;
  displayName: string;
  activeInCurrentStack: boolean;
  requiresNewApiKeyAndOwnerApproval: boolean;
  supportsCustomReferenceVoice: boolean;
  method: VoiceMatchingMethod;
  supportsIndonesian: boolean;
  supportsEnglish: boolean;
  minSampleSeconds: number | null;
  maxSampleSeconds: number | null;
  voiceCreationFeeUsd: number;
  synthesisRateDisplay: string;
  requiresExternalMp3Transfer: boolean;
  retentionAndPrivacyNotes: string;
  honestLimitationSummary: string;
}

export const VERIFIED_VOICE_PROVIDER_MATRIX: readonly VoiceProviderCapabilityEntry[] =
  Object.freeze([
    {
      providerId: "kiosapi_id",
      displayName: "Kiosapi.id (MiniMax Speech 2.8 Turbo / HD)",
      activeInCurrentStack: true,
      requiresNewApiKeyAndOwnerApproval: false,
      supportsCustomReferenceVoice: false,
      method: "fixed_preset_approximation",
      supportsIndonesian: true,
      supportsEnglish: true,
      minSampleSeconds: null,
      maxSampleSeconds: null,
      voiceCreationFeeUsd: 0,
      synthesisRateDisplay: "Rp 2.500 / 1.000 chars (Turbo) · Rp 4.000 / 1.000 chars (HD)",
      requiresExternalMp3Transfer: false,
      retentionAndPrivacyNotes:
        "Zero MP3 upload required because Kiosapi.id only exposes built-in fixed presets via POST /v1/audio/speech.",
      honestLimitationSummary:
        "PRESET APPROXIMATION ONLY — NOT voice cloning. Cannot replicate exact timbre/rasp of the owner's uploaded MP3 samples.",
    },
    {
      providerId: "fish_audio",
      displayName: "Fish Audio API (s3-pro / s2.1-pro — Optional)",
      activeInCurrentStack: false,
      requiresNewApiKeyAndOwnerApproval: true,
      supportsCustomReferenceVoice: true,
      method: "instant_reference_cloning",
      supportsIndonesian: true,
      supportsEnglish: true,
      minSampleSeconds: 5,
      maxSampleSeconds: 60,
      voiceCreationFeeUsd: 0,
      synthesisRateDisplay: "$15.00 / 1M UTF-8 bytes (~$0.000015 / char; $0 clone fee)",
      requiresExternalMp3Transfer: true,
      retentionAndPrivacyNotes:
        "Requires explicit owner approval to upload private MP3 samples as private voice reference models (never public).",
      honestLimitationSummary:
        "Compatible with all 3 existing owner MP3 durations (Neoz 7.84s, Vara 17.40s, Yuji 8.75s) and Indonesian cross-lingual synthesis; requires owner to provision FISH_AUDIO_API_KEY and approve external MP3 upload.",
    },
    {
      providerId: "minimax_direct",
      displayName: "Official MiniMax API (api.minimax.io — Speech 2.8 Turbo Voice Clone — Optional)",
      activeInCurrentStack: false,
      requiresNewApiKeyAndOwnerApproval: true,
      supportsCustomReferenceVoice: true,
      method: "rapid_voice_clone_upload",
      supportsIndonesian: true,
      supportsEnglish: true,
      minSampleSeconds: 10,
      maxSampleSeconds: 300,
      voiceCreationFeeUsd: 1.5,
      synthesisRateDisplay: "$1.50 / cloned voice + $60 / 1M chars ($0.06 / 1k chars)",
      requiresExternalMp3Transfer: true,
      retentionAndPrivacyNotes:
        "POST /v1/files/upload (purpose=voice_clone) + /v1/voice_clone + /v1/t2a_v2. Idle cloned voices may expire after 7 days if unused.",
      honestLimitationSummary:
        "Requires minimum 10s clean audio per voice: Vara (17.40s) qualifies, but Neoz (7.84s) and Yuji (8.75s) are below the documented 10s minimum and need slightly longer samples.",
    },
    {
      providerId: "cartesia_sonic",
      displayName: "Cartesia Sonic (Multilingual Instant Clone — Optional)",
      activeInCurrentStack: false,
      requiresNewApiKeyAndOwnerApproval: true,
      supportsCustomReferenceVoice: true,
      method: "instant_reference_cloning",
      supportsIndonesian: true,
      supportsEnglish: true,
      minSampleSeconds: 5,
      maxSampleSeconds: 60,
      voiceCreationFeeUsd: 0,
      synthesisRateDisplay: "$37.38–$50.00 / 1M chars (requires Pro plan from $5/mo)",
      requiresExternalMp3Transfer: true,
      retentionAndPrivacyNotes:
        "Requires paid subscription tier + explicit owner approval to upload private MP3 samples.",
      honestLimitationSummary:
        "Low-latency multilingual instant cloning, but introduces a recurring monthly subscription unlike pay-as-you-go Fish Audio.",
    },
    {
      providerId: "elevenlabs",
      displayName: "ElevenLabs (DISABLED BY OWNER POLICY)",
      activeInCurrentStack: false,
      requiresNewApiKeyAndOwnerApproval: true,
      supportsCustomReferenceVoice: true,
      method: "instant_reference_cloning",
      supportsIndonesian: true,
      supportsEnglish: true,
      minSampleSeconds: 10,
      maxSampleSeconds: 180,
      voiceCreationFeeUsd: 0,
      synthesisRateDisplay: "Disabled unless separately requested by owner",
      requiresExternalMp3Transfer: true,
      retentionAndPrivacyNotes: "Disabled by studio policy.",
      honestLimitationSummary:
        "Explicitly disabled by owner directive; do not enable unless owner separately instructs.",
    },
  ]);

export interface SampleProviderCompatibilityResult {
  mascotSlug: MascotSlug;
  providerId: VoiceProviderCandidateId;
  durationSeconds: number;
  compatible: boolean;
  isTrueReferenceClone: boolean;
  reason: string;
}

/**
 * Checks whether an owner-supplied voice MP3 satisfies a provider's documented duration
 * and reference-cloning requirements without calling any external API.
 */
export function checkReferenceAudioProviderCompatibility(
  mascotSlug: MascotSlug,
  providerId: VoiceProviderCandidateId
): SampleProviderCompatibilityResult {
  const sample = AUDITED_VOICE_REFERENCE_ASSETS[mascotSlug];
  const provider = VERIFIED_VOICE_PROVIDER_MATRIX.find((p) => p.providerId === providerId);
  if (!provider) {
    return {
      mascotSlug,
      providerId,
      durationSeconds: sample.durationSeconds,
      compatible: false,
      isTrueReferenceClone: false,
      reason: `Unknown voice provider '${providerId}'.`,
    };
  }

  if (providerId === "elevenlabs") {
    return {
      mascotSlug,
      providerId,
      durationSeconds: sample.durationSeconds,
      compatible: false,
      isTrueReferenceClone: false,
      reason: "ElevenLabs is disabled by owner policy.",
    };
  }

  if (!provider.supportsCustomReferenceVoice) {
    return {
      mascotSlug,
      providerId,
      durationSeconds: sample.durationSeconds,
      compatible: true,
      isTrueReferenceClone: false,
      reason:
        "Preset approximation only: Kiosapi.id does not ingest reference MP3 files; built-in Indonesian presets are approximations, not clones.",
    };
  }

  if (provider.minSampleSeconds !== null && sample.durationSeconds < provider.minSampleSeconds) {
    return {
      mascotSlug,
      providerId,
      durationSeconds: sample.durationSeconds,
      compatible: false,
      isTrueReferenceClone: true,
      reason: `Sample duration (${sample.durationSeconds}s) is below ${provider.displayName} documented minimum (${provider.minSampleSeconds}s).`,
    };
  }

  if (provider.maxSampleSeconds !== null && sample.durationSeconds > provider.maxSampleSeconds) {
    return {
      mascotSlug,
      providerId,
      durationSeconds: sample.durationSeconds,
      compatible: false,
      isTrueReferenceClone: true,
      reason: `Sample duration (${sample.durationSeconds}s) exceeds ${provider.displayName} maximum (${provider.maxSampleSeconds}s).`,
    };
  }

  return {
    mascotSlug,
    providerId,
    durationSeconds: sample.durationSeconds,
    compatible: true,
    isTrueReferenceClone: true,
    reason: `Compatible with ${provider.displayName} (${sample.durationSeconds}s mono 44.1kHz MP3, ${(sample.byteSize / 1024).toFixed(1)} KB). Requires explicit owner approval & API key before external transfer.`,
  };
}

export interface VoiceOwnerReviewRubric {
  mascotSlug: MascotSlug;
  referenceSampleFilename: string;
  methodUsed: VoiceMatchingMethod;
  isTrueReferenceClone: boolean;
  ownerListeningRequired: true;
  automatedScoreDisclaimer: string;
  dimensions: readonly [
    "perceived_pitch_range",
    "timbre_and_texture",
    "resonance",
    "pace_and_articulation",
    "emotional_delivery",
    "character_recognizability",
    "indonesian_pronunciation_quality",
  ];
}

export function buildVoiceOwnerReviewRubric(
  mascotSlug: MascotSlug,
  providerId: VoiceProviderCandidateId
): VoiceOwnerReviewRubric {
  const sample = AUDITED_VOICE_REFERENCE_ASSETS[mascotSlug];
  const provider = VERIFIED_VOICE_PROVIDER_MATRIX.find((p) => p.providerId === providerId);
  return {
    mascotSlug,
    referenceSampleFilename: sample.intakeFilename,
    methodUsed: provider?.method ?? "fixed_preset_approximation",
    isTrueReferenceClone: Boolean(provider?.supportsCustomReferenceVoice),
    ownerListeningRequired: true,
    automatedScoreDisclaimer:
      "Objective acoustic telemetry is supporting evidence only and NEVER substitutes for live owner listening. Never claim human-equivalent identity match from an unvalidated score.",
    dimensions: [
      "perceived_pitch_range",
      "timbre_and_texture",
      "resonance",
      "pace_and_articulation",
      "emotional_delivery",
      "character_recognizability",
      "indonesian_pronunciation_quality",
    ],
  };
}
