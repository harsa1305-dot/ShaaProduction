import type { KiosApiIdTtsModelId } from "./cost-calculator";

/**
 * 5 Official Built-In xAI Grok TTS Voices directly verified from
 * `https://kiosapi.id/llms.txt` (`xai/grok-tts`: eve | ara | rex | sal | leo;
 * supports 20 languages incl. native Indonesian via body field `"language": "id"`).
 *
 * Pure isomorphic module (safe for both Client and Server Components).
 * Never invent Voice IDs outside verified documentation or live API catalogs.
 */
export const KIOSAPI_ID_GROK_VOICE_PRESETS = [
  {
    id: "leo",
    displayName: "Leo",
    gender: "male",
    language: "id",
    modelFamily: "xai/grok-tts",
    isDefault: false,
    documentedNote:
      "Grok TTS deep, authoritative, strong male voice (lowest pitch among Grok presets). Native Indonesian supported via language='id'.",
  },
  {
    id: "ara",
    displayName: "Ara",
    gender: "female",
    language: "id",
    modelFamily: "xai/grok-tts",
    isDefault: false,
    documentedNote:
      "Grok TTS warm, calm, soft, gentle conversational female voice. Native Indonesian supported via language='id'.",
  },
  {
    id: "rex",
    displayName: "Rex",
    gender: "male",
    language: "id",
    modelFamily: "xai/grok-tts",
    isDefault: false,
    documentedNote:
      "Grok TTS bold, confident, clear, expressive male voice. Native Indonesian supported via language='id'.",
  },
  {
    id: "eve",
    displayName: "Eve",
    gender: "female",
    language: "id",
    modelFamily: "xai/grok-tts",
    isDefault: true,
    documentedNote:
      "Grok TTS energetic, upbeat female voice (Kiosapi.id default for xai/grok-tts). Native Indonesian supported via language='id'.",
  },
  {
    id: "sal",
    displayName: "Sal",
    gender: "neutral",
    language: "id",
    modelFamily: "xai/grok-tts",
    isDefault: false,
    documentedNote:
      "Grok TTS smooth, crisp, balanced neutral voice. Native Indonesian supported via language='id'.",
  },
] as const;

export type KiosApiIdGrokVoiceId =
  (typeof KIOSAPI_ID_GROK_VOICE_PRESETS)[number]["id"];

/**
 * LEGACY (Restorable, Not Active Primary):
 * 9 Official Native Indonesian MiniMax Speech 2.8 Presets directly verified
 * from `https://kiosapi.id/llms.txt` and `https://api.kiosapi.id/openapi.json`.
 * Preserved strictly for legacy compatibility and historical record hydration —
 * NEVER sent to `xai/grok-tts`.
 */
export const KIOSAPI_ID_INDONESIAN_VOICE_PRESETS = [
  {
    id: "Indonesian_CalmWoman",
    gender: "female",
    language: "id",
    isDefault: true,
    documentedNote: "Legacy MiniMax native Indonesian calm female voice.",
  },
  {
    id: "Indonesian_ConfidentWoman",
    gender: "female",
    language: "id",
    isDefault: false,
    documentedNote: "Legacy MiniMax native Indonesian confident female voice.",
  },
  {
    id: "Indonesian_SweetGirl",
    gender: "female",
    language: "id",
    isDefault: false,
    documentedNote: "Legacy MiniMax native Indonesian sweet young female voice.",
  },
  {
    id: "Indonesian_GentleGirl",
    gender: "female",
    language: "id",
    isDefault: false,
    documentedNote: "Legacy MiniMax native Indonesian gentle young female voice.",
  },
  {
    id: "Indonesian_CharmingGirl",
    gender: "female",
    language: "id",
    isDefault: false,
    documentedNote: "Legacy MiniMax native Indonesian charming young female voice.",
  },
  {
    id: "Indonesian_CaringMan",
    gender: "male",
    language: "id",
    isDefault: false,
    documentedNote: "Legacy MiniMax native Indonesian warm/caring male voice.",
  },
  {
    id: "Indonesian_BossyLeader",
    gender: "male",
    language: "id",
    isDefault: false,
    documentedNote: "Legacy MiniMax native Indonesian authoritative/bossy leader male voice.",
  },
  {
    id: "Indonesian_ReservedYoungMan",
    gender: "male",
    language: "id",
    isDefault: false,
    documentedNote: "Legacy MiniMax native Indonesian reserved young male voice.",
  },
  {
    id: "Indonesian_DeterminedBoy",
    gender: "male",
    language: "id",
    isDefault: false,
    documentedNote: "Legacy MiniMax native Indonesian determined youthful male voice.",
  },
] as const;

export type KiosApiIdLegacyMiniMaxVoiceId =
  (typeof KIOSAPI_ID_INDONESIAN_VOICE_PRESETS)[number]["id"];

export type KiosApiIdVoiceId = KiosApiIdGrokVoiceId | KiosApiIdLegacyMiniMaxVoiceId;

/** Backward-compatible union alias across active Grok TTS and preserved legacy MiniMax IDs. */
export type KiosApiIdIndonesianVoiceId = KiosApiIdVoiceId;

const GROK_VOICE_ID_SET = new Set<string>(
  KIOSAPI_ID_GROK_VOICE_PRESETS.map((p) => p.id)
);
const LEGACY_MINIMAX_VOICE_ID_SET = new Set<string>(
  KIOSAPI_ID_INDONESIAN_VOICE_PRESETS.map((p) => p.id)
);

export function isGrokVoiceId(voiceId: string): voiceId is KiosApiIdGrokVoiceId {
  return GROK_VOICE_ID_SET.has(voiceId);
}

export function isLegacyMiniMaxVoiceId(
  voiceId: string
): voiceId is KiosApiIdLegacyMiniMaxVoiceId {
  return LEGACY_MINIMAX_VOICE_ID_SET.has(voiceId);
}

export function isVerifiedKiosApiIdVoiceId(
  voiceId: string
): voiceId is KiosApiIdVoiceId {
  return isGrokVoiceId(voiceId) || isLegacyMiniMaxVoiceId(voiceId);
}

/**
 * Strictly validates that a voice preset belongs to the target Kiosapi.id TTS model family.
 * Guarantees MiniMax presets (e.g. `Indonesian_BossyLeader`) are NEVER sent to `xai/grok-tts`,
 * and Grok presets (e.g. `leo`) are NEVER sent to legacy `minimax/speech-2.8-*`.
 */
export function isVoiceIdCompatibleWithModel(
  voiceId: string,
  modelId: KiosApiIdTtsModelId | string
): boolean {
  if (modelId === "xai/grok-tts") {
    return isGrokVoiceId(voiceId);
  }
  if (modelId === "minimax/speech-2.8-turbo" || modelId === "minimax/speech-2.8-hd") {
    return isLegacyMiniMaxVoiceId(voiceId);
  }
  return false;
}
