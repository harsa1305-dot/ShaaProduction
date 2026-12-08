import {
  getCharacterIdentityBible,
  getCharacterPersonalityBible,
  type SpokenLanguageCode,
} from "@/lib/mascots/character-identity-bible";
import type { MascotSlug } from "@/lib/mascots/official-mascots";
import type { KiosApiIdTtsModelId } from "@/lib/providers/cost-calculator";
import {
  KIOSAPI_ID_INDONESIAN_VOICE_PRESETS,
  type KiosApiIdIndonesianVoiceId,
} from "@/lib/providers/voice-presets";

/**
 * Pure isomorphic 7-stage Indonesian Dialogue Localization pipeline,
 * live-verified Kiosapi.id TTS capability audit, and research-only ElevenLabs assessment.
 *
 * STRICT RULES:
 *   - Primary spoken language: `id-ID` (Indonesian); secondary: `en-US` (English).
 *   - ZERO `zod` imports (safe for Client Components).
 *   - Switching spoken language NEVER mutates `characterIdentity` or `voiceSelection`.
 *   - Lip-sync & viseme timings MUST be derived ONLY from the final generated localized TTS audio
 *     — NEVER from the original English source script or an uploaded reference voice sample MP3!
 *   - Zero paid TTS calls. MiniMax Speech 2.8 via Kiosapi.id remains the primary TTS provider.
 */

export type ShortLanguageCode = "id" | "en";

export function toBcp47SpokenLanguage(
  lang: ShortLanguageCode | SpokenLanguageCode
): SpokenLanguageCode {
  if (lang === "id" || lang === "id-ID") return "id-ID";
  return "en-US";
}

export function toShortLanguageCode(
  lang: ShortLanguageCode | SpokenLanguageCode
): ShortLanguageCode {
  return lang === "id" || lang === "id-ID" ? "id" : "en";
}

export interface OriginalScriptStage {
  sourceLanguage: SpokenLanguageCode;
  text: string;
}

export interface LocalizedDialogueStage {
  targetLanguage: SpokenLanguageCode;
  text: string;
  adaptationNotes: string;
  preservedTerms: readonly string[];
  timingBudgetSec: number;
  estimatedSubtitleCharsPerSec: number;
  timingStatus: "ok" | "slightly_fast" | "over_budget";
}

export interface CharacterIdentityStage {
  characterSlug: string;
  canonicalName: string;
  personalityArchetype: string;
  speakingStyleSummary: string;
  isOfficialMascot: boolean;
}

export interface VoiceSelectionStage {
  provider: "kiosapi_id";
  modelId: KiosApiIdTtsModelId;
  voiceId: KiosApiIdIndonesianVoiceId | null;
  isLocked: boolean;
  status: "locked_approved" | "voice_approval_required";
}

export interface EmotionDirectionStage {
  emotion: string;
  deliveryNote: string;
  actingCue: string;
}

export interface FinalTtsAudioStage {
  audioAssetId: string | null;
  storageBucket: "audio";
  storagePath: string | null;
  language: SpokenLanguageCode;
  actualDurationSec: number | null;
  isMockPreview: boolean;
}

export interface VisemeTimestamp {
  startSec: number;
  endSec: number;
  viseme: string;
}

export interface AudioDerivedLipSyncStage {
  source: "final_localized_audio" | "unavailable";
  sourceAudioAssetId: string | null;
  audioLanguage: SpokenLanguageCode | null;
  visemeTimestamps: readonly VisemeTimestamp[];
  /** Hard structural invariants guaranteeing no wrong lip-sync source. */
  derivedFromOriginalScript: false;
  derivedFromReferenceSample: false;
  status: "audio_derived_ready" | "data_unavailable";
  note: string;
}

/**
 * Complete 7-stage dialogue localization & synthesis unit (Section E).
 */
export interface LocalizedDialogueUnit {
  cueId: string;
  originalScript: OriginalScriptStage;
  localizedDialogue: LocalizedDialogueStage;
  characterIdentity: CharacterIdentityStage;
  voiceSelection: VoiceSelectionStage;
  emotionDirection: EmotionDirectionStage;
  finalTtsAudio: FinalTtsAudioStage;
  audioDerivedLipSync: AudioDerivedLipSyncStage;
}

export interface SubtitleTimingCompatibility {
  charCount: number;
  durationSeconds: number;
  charsPerSecond: number;
  recommendedMaxCps: number;
  status: "ok" | "slightly_fast" | "over_budget";
  guidance: string;
}

/**
 * Evaluates subtitle & Indonesian/English speaking pacing compatibility without
 * silently truncating dramatic meaning.
 * Natural anime subtitle readability: <= 17 CPS ideal, <= 21 CPS slightly fast, > 21 CPS over budget.
 */
export function checkSubtitleTimingCompatibility(
  text: string,
  durationSeconds: number,
  language: SpokenLanguageCode = "id-ID"
): SubtitleTimingCompatibility {
  const clean = text.trim();
  const charCount = clean.length;
  const safeDuration = Math.max(0.25, durationSeconds);
  const charsPerSecond = Math.round((charCount / safeDuration) * 100) / 100;
  const recommendedMaxCps = language === "id-ID" ? 17 : 18;
  const upperTolerance = recommendedMaxCps + 4;

  if (charsPerSecond <= recommendedMaxCps) {
    return {
      charCount,
      durationSeconds: safeDuration,
      charsPerSecond,
      recommendedMaxCps,
      status: "ok",
      guidance:
        language === "id-ID"
          ? "Durasi dan kepadatan dialog Bahasa Indonesia nyaman diucapkan & dibaca."
          : "Dialogue length fits the scene timing and subtitle readability comfortably.",
    };
  }

  if (charsPerSecond <= upperTolerance) {
    return {
      charCount,
      durationSeconds: safeDuration,
      charsPerSecond,
      recommendedMaxCps,
      status: "slightly_fast",
      guidance:
        language === "id-ID"
          ? "Sedikit cepat — pertimbangkan tempo pengucapan tegas atau sedikit perpanjang durasi cue."
          : "Slightly brisk — verify natural breathing room or expand cue duration slightly.",
    };
  }

  return {
    charCount,
    durationSeconds: safeDuration,
    charsPerSecond,
    recommendedMaxCps,
    status: "over_budget",
    guidance:
      language === "id-ID"
        ? "Terlalu padat untuk durasi cue — adaptasikan kalimat secara alami atau bagi ke dua cue tanpa memotong makna."
        : "Too dense for cue duration — adapt phrasing naturally or split across two cues without losing meaning.",
  };
}

export type LipSyncSourceCandidate =
  | "final_localized_audio"
  | "original_script"
  | "voice_reference_sample";

/**
 * Enforces Section E lip-sync invariant:
 * Lip-sync / viseme timestamps MUST be derived ONLY from `final_localized_audio` matching
 * the dialogue unit's `targetLanguage`. Attempts to derive from source English text or
 * uploaded reference MP3 clips are strictly rejected.
 */
export function buildAudioDerivedLipSyncDirective(params: {
  sourceKind: LipSyncSourceCandidate;
  targetLanguage: SpokenLanguageCode;
  finalTtsAudio: FinalTtsAudioStage | null;
  visemeTimestamps?: readonly VisemeTimestamp[];
}): AudioDerivedLipSyncStage {
  if (params.sourceKind === "original_script") {
    throw new Error(
      "Lip-sync source violation: visemes/lip-sync MUST NOT be derived from the original unlocalized source script. Wait for final localized TTS audio."
    );
  }
  if (params.sourceKind === "voice_reference_sample") {
    throw new Error(
      "Lip-sync source violation: visemes/lip-sync MUST NOT be derived from an uploaded voice reference sample MP3. Use only the final synthesized episode audio."
    );
  }

  const audio = params.finalTtsAudio;
  if (!audio || !audio.audioAssetId || audio.isMockPreview) {
    return {
      source: "unavailable",
      sourceAudioAssetId: null,
      audioLanguage: null,
      visemeTimestamps: [],
      derivedFromOriginalScript: false,
      derivedFromReferenceSample: false,
      status: "data_unavailable",
      note: "Final localized TTS audio not yet generated (paid voice synthesis disabled or pending). Lip-sync visemes remain unavailable until real audio exists.",
    };
  }

  if (audio.language !== params.targetLanguage) {
    throw new Error(
      `Lip-sync language mismatch: target dialogue language is '${params.targetLanguage}', but supplied final audio language is '${audio.language}'.`
    );
  }

  const timestamps = params.visemeTimestamps ? [...params.visemeTimestamps] : [];
  return {
    source: "final_localized_audio",
    sourceAudioAssetId: audio.audioAssetId,
    audioLanguage: audio.language,
    visemeTimestamps: timestamps,
    derivedFromOriginalScript: false,
    derivedFromReferenceSample: false,
    status: timestamps.length > 0 ? "audio_derived_ready" : "data_unavailable",
    note:
      timestamps.length > 0
        ? `Audio-derived visemes bound to final ${audio.language} TTS asset '${audio.audioAssetId}'.`
        : `Final ${audio.language} TTS audio '${audio.audioAssetId}' present; awaiting acoustic phoneme/viseme extraction.`,
  };
}

function isMascot(slug: string): slug is MascotSlug {
  return slug === "neoz" || slug === "vara" || slug === "yuji";
}

/**
 * Constructs a clean 7-stage `LocalizedDialogueUnit` keeping character identity and
 * voice selection cleanly decoupled from spoken language localization.
 */
export function buildLocalizedDialogueUnit(params: {
  cueId: string;
  characterSlug: string;
  characterName?: string;
  sourceLanguage: SpokenLanguageCode;
  originalText: string;
  targetLanguage: SpokenLanguageCode;
  localizedText: string;
  adaptationNotes?: string;
  preservedTerms?: readonly string[];
  timingBudgetSec: number;
  voiceId?: KiosApiIdIndonesianVoiceId | null;
  modelId?: KiosApiIdTtsModelId;
  isVoiceLocked?: boolean;
  emotion?: string;
  deliveryNote?: string;
  actingCue?: string;
  finalTtsAudio?: FinalTtsAudioStage | null;
  visemeTimestamps?: readonly VisemeTimestamp[];
}): LocalizedDialogueUnit {
  const normSlug = params.characterSlug.trim().toLowerCase();
  const official = isMascot(normSlug);
  const identityRecord = official ? getCharacterIdentityBible(normSlug) : null;
  const personalityRecord = official ? getCharacterPersonalityBible(normSlug) : null;

  const timing = checkSubtitleTimingCompatibility(
    params.localizedText,
    params.timingBudgetSec,
    params.targetLanguage
  );

  const lockedVoiceId = params.isVoiceLocked && params.voiceId ? params.voiceId : null;
  const audioStage: FinalTtsAudioStage = params.finalTtsAudio ?? {
    audioAssetId: null,
    storageBucket: "audio",
    storagePath: null,
    language: params.targetLanguage,
    actualDurationSec: null,
    isMockPreview: false,
  };

  const lipSync = buildAudioDerivedLipSyncDirective({
    sourceKind: "final_localized_audio",
    targetLanguage: params.targetLanguage,
    finalTtsAudio: audioStage.audioAssetId ? audioStage : null,
    visemeTimestamps: params.visemeTimestamps,
  });

  return {
    cueId: params.cueId,
    originalScript: {
      sourceLanguage: params.sourceLanguage,
      text: params.originalText.trim(),
    },
    localizedDialogue: {
      targetLanguage: params.targetLanguage,
      text: params.localizedText.trim(),
      adaptationNotes:
        params.adaptationNotes?.trim() ||
        (params.targetLanguage === "id-ID"
          ? "Natural conversational Indonesian preserving meaning, emotion, humor, and character voice."
          : "Natural English preserving meaning, emotion, humor, and character voice."),
      preservedTerms: params.preservedTerms ? [...params.preservedTerms] : [],
      timingBudgetSec: timing.durationSeconds,
      estimatedSubtitleCharsPerSec: timing.charsPerSecond,
      timingStatus: timing.status,
    },
    characterIdentity: {
      characterSlug: normSlug,
      canonicalName: identityRecord?.canonical_name ?? params.characterName ?? normSlug,
      personalityArchetype: personalityRecord?.archetypeTitle ?? "Original Cast",
      speakingStyleSummary:
        identityRecord?.speaking_personality ??
        "Distinct custom character speaking rhythm consistent across episodes.",
      isOfficialMascot: official,
    },
    voiceSelection: {
      provider: "kiosapi_id",
      modelId: params.modelId ?? identityRecord?.voice_model ?? "minimax/speech-2.8-turbo",
      voiceId: lockedVoiceId,
      isLocked: Boolean(lockedVoiceId),
      status: lockedVoiceId ? "locked_approved" : "voice_approval_required",
    },
    emotionDirection: {
      emotion: (params.emotion ?? "focused").trim(),
      deliveryNote:
        params.deliveryNote?.trim() ||
        (personalityRecord
          ? params.targetLanguage === "id-ID"
            ? personalityRecord.speakingStyle.id
            : personalityRecord.speakingStyle.en
          : "Match scene emotion naturally."),
      actingCue:
        params.actingCue?.trim() ||
        personalityRecord?.actingProfile.baselineExpression ||
        "Natural expressive anime acting.",
    },
    finalTtsAudio: audioStage,
    audioDerivedLipSync: lipSync,
  };
}

/**
 * Re-targets a dialogue unit to a new spoken language (`id-ID` <-> `en-US`) while
 * strictly preserving `characterIdentity` and `voiceSelection` (same Voice ID, same persona),
 * and invalidating stale prior-language audio/lip-sync so wrong-language visemes can never leak!
 */
export function switchDialogueUnitLanguage(
  unit: LocalizedDialogueUnit,
  nextLanguage: SpokenLanguageCode,
  nextLocalizedText: string,
  adaptationNotes?: string
): LocalizedDialogueUnit {
  const timing = checkSubtitleTimingCompatibility(
    nextLocalizedText,
    unit.localizedDialogue.timingBudgetSec,
    nextLanguage
  );
  const languageChanged = unit.finalTtsAudio.language !== nextLanguage;

  const nextAudio: FinalTtsAudioStage = languageChanged
    ? {
        audioAssetId: null,
        storageBucket: "audio",
        storagePath: null,
        language: nextLanguage,
        actualDurationSec: null,
        isMockPreview: false,
      }
    : unit.finalTtsAudio;

  return {
    ...unit,
    // Strictly invariant across spoken languages:
    characterIdentity: { ...unit.characterIdentity },
    voiceSelection: { ...unit.voiceSelection },
    localizedDialogue: {
      ...unit.localizedDialogue,
      targetLanguage: nextLanguage,
      text: nextLocalizedText.trim(),
      adaptationNotes: adaptationNotes ?? unit.localizedDialogue.adaptationNotes,
      estimatedSubtitleCharsPerSec: timing.charsPerSecond,
      timingStatus: timing.status,
    },
    finalTtsAudio: nextAudio,
    audioDerivedLipSync: buildAudioDerivedLipSyncDirective({
      sourceKind: "final_localized_audio",
      targetLanguage: nextLanguage,
      finalTtsAudio: nextAudio.audioAssetId ? nextAudio : null,
      visemeTimestamps: languageChanged ? [] : unit.audioDerivedLipSync.visemeTimestamps,
    }),
  };
}

/**
 * Verified natural localization reference example (Section E).
 */
export const NATURAL_INDONESIAN_LOCALIZATION_EXAMPLES = [
  {
    sourceLanguage: "en-US" as const,
    original: "You should never underestimate your opponent.",
    naturalIndonesian: "Kamu tidak boleh meremehkan lawanmu.",
    stiffLiteralAvoid: "Anda seharusnya tidak pernah menilai terlalu rendah lawan Anda.",
    note: "Natural conversational Indonesian preserving firm meaning and anime timing.",
  },
] as const;

/**
 * Compact prompt directive for Sumopod DeepSeek enforcing natural localization
 * without stiff literal translation or character voice flattening.
 */
export function buildIndonesianLocalizationPromptRules(
  language: ShortLanguageCode,
  activeCastNames?: readonly string[]
): string {
  const castLabel =
    activeCastNames && activeCastNames.length > 0
      ? activeCastNames.join(", ")
      : "selected characters";

  if (language === "id") {
    return [
      "INDONESIAN LOCALIZATION RULES (id-ID primary):",
      "- Write natural, spoken Bahasa Indonesia matching TV anime dubbing cadence — NEVER stiff word-for-word translation (e.g. render 'You should never underestimate your opponent.' as 'Kamu tidak boleh meremehkan lawanmu.').",
      `- Preserve active character names (${castLabel}) and established domain terminology consistently.`,
      "- Adapt tone, humor, emotional nuance, and sentence rhythm to each active character's Personality Bible so their dialogue stays unmistakably distinct.",
      "- Respect each cue's duration window (~<= 17 chars/sec target for clear dubbing & subtitles) without cutting emotional meaning.",
      "- Lip-sync/visemes will ALWAYS be derived strictly from the final generated Indonesian audio, never from source English text or reference clips.",
    ].join("\n");
  }
  return [
    "ENGLISH DIALOGUE RULES (en-US secondary):",
    "- Write natural, spoken TV anime English tailored to each active character's Personality Bible without changing character identity or Voice ID binding.",
    `- Preserve active character names (${castLabel}) and established domain terminology consistently.`,
    "- Respect each cue's duration window (~<= 18 chars/sec target for clear dubbing & subtitles).",
    "- Lip-sync/visemes will ALWAYS be derived strictly from the final generated English audio, never from reference clips.",
  ].join("\n");
}

/**
 * Live-verified Kiosapi.id TTS capability audit (checked directly against
 * `https://api.kiosapi.id/openapi.json` and `https://kiosapi.id/llms.txt` at Rp 0).
 */
export const KIOSAPI_ID_TTS_CAPABILITY_AUDIT = {
  verifiedAgainst: [
    "https://api.kiosapi.id/openapi.json",
    "https://kiosapi.id/llms.txt",
  ] as const,
  verifiedDate: "2026-12-07",
  endpoint: "POST /v1/audio/speech",
  primaryModels: ["minimax/speech-2.8-turbo", "minimax/speech-2.8-hd"] as const,
  supportedRequestFields: [
    "model",
    "input",
    "voice",
    "option",
    "response_format",
    "speed",
  ] as const,
  maxInputChars: 8000,
  verifiedNativeIndonesianPresetCount: KIOSAPI_ID_INDONESIAN_VOICE_PRESETS.length,
  customVoiceCloningSupported: false as const,
  customVoiceUploadEndpointPresent: false as const,
  audioPathsInOpenApi: [
    "POST /v1/audio/speech",
    "POST /v1/audio/transcriptions",
    "GET /v1/jobs/{id}/audio",
  ] as const,
  otherTtsModelsInOpenApiNote:
    "OpenAPI also lists openai/tts-1, openai/tts-1-hd, mistral/voxtral-tts (English only), and xai/grok-tts (supports Indonesian via built-in preset names eve/ara/rex/sal/leo) — NONE exposes custom voice cloning on Kiosapi.id. SHAA Productions retains MiniMax Speech 2.8 Turbo/HD as primary TTS.",
} as const;

export type OptionalFutureTtsProviderId = "kiosapi_id_minimax" | "elevenlabs_optional_future";

/**
 * RESEARCH ONLY — Section F ElevenLabs Compatibility Assessment.
 * ElevenLabs is NOT activated, NOT wired into production, and NO API key is requested.
 */
export const ELEVENLABS_COMPATIBILITY_ASSESSMENT = {
  activeProvider: false as const,
  autoSwitchAllowed: false as const,
  requiresApiKeyRequest: false as const,
  primaryTtsProviderRetained: "kiosapi_id (MiniMax Speech 2.8 Turbo / HD)" as const,
  resourceDistinctions: {
    uploaded_mp3_sample:
      "A local private audio recording (e.g., 8–17s MP3). Useful only as a reference for audition comparison or (if authorized & licensed on a provider that supports it) voice cloning — it is NOT an executable Voice ID.",
    elevenlabs_voice_id:
      "An opaque ElevenLabs platform identifier (only resolvable against ElevenLabs APIs with valid account access and licensing for that voice).",
    elevenlabs_account_access:
      "Paid/authenticated ElevenLabs API subscription and voice-usage permission; required to synthesize using ElevenLabs voices.",
    minimax_builtin_voice_id:
      "A verified Kiosapi.id MiniMax system preset string (e.g., Indonesian_CalmWoman, Indonesian_BossyLeader, Indonesian_DeterminedBoy) executable via POST /v1/audio/speech with KIOS_ID_API_KEY.",
  },
  canReproduceExactUploadedSamplesOnKiosapiId: false as const,
  whyNotOnKiosapiId:
    "Kiosapi.id's verified OpenAPI spec exposes only POST /v1/audio/speech with system preset IDs and does NOT support custom voice cloning, voice upload, or passing ElevenLabs Voice IDs.",
  canUseElevenLabsDirectlyInFuture:
    "Potentially yes, ONLY if owner explicitly approves adding an optional future ElevenLabs adapter, supplies authorized ElevenLabs credentials/voice IDs (or licensed cloning consent), and verifies pricing & Indonesian output quality (e.g. multilingual model) via audition.",
  recommendedArchitectureIfApprovedLater: {
    pattern: "Optional pluggable TTS adapter behind an internal VoiceSynthesisRouter (keeping Kiosapi.id MiniMax Speech 2.8 as default/primary).",
    databaseImpact:
      "Store `voice_provider` alongside `voice_id` and `voice_model` per character profile so episodes never mix incompatible provider Voice IDs.",
    safetyBoundary:
      "Never pass an ElevenLabs Voice ID to Kiosapi.id or a MiniMax preset ID to ElevenLabs; keep PAID_VOICE_GENERATION_ENABLED strictly gated.",
  },
} as const;
