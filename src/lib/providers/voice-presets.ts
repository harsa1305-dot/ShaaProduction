/**
 * 9 Official Native Indonesian MiniMax Speech Presets directly verified
 * from `https://kiosapi.id/llms.txt` and `https://api.kiosapi.id/openapi.json`.
 * Never invent Voice IDs outside verified documentation or live API catalogs.
 *
 * Pure isomorphic module (safe for both Client and Server Components).
 */
export const KIOSAPI_ID_INDONESIAN_VOICE_PRESETS = [
  {
    id: "Indonesian_CalmWoman",
    gender: "female",
    language: "id",
    isDefault: true,
    documentedNote: "Default MiniMax native Indonesian calm female voice.",
  },
  {
    id: "Indonesian_ConfidentWoman",
    gender: "female",
    language: "id",
    isDefault: false,
    documentedNote: "Native Indonesian confident female voice.",
  },
  {
    id: "Indonesian_SweetGirl",
    gender: "female",
    language: "id",
    isDefault: false,
    documentedNote: "Native Indonesian sweet young female voice.",
  },
  {
    id: "Indonesian_GentleGirl",
    gender: "female",
    language: "id",
    isDefault: false,
    documentedNote: "Native Indonesian gentle young female voice.",
  },
  {
    id: "Indonesian_CharmingGirl",
    gender: "female",
    language: "id",
    isDefault: false,
    documentedNote: "Native Indonesian charming young female voice.",
  },
  {
    id: "Indonesian_CaringMan",
    gender: "male",
    language: "id",
    isDefault: false,
    documentedNote: "Native Indonesian warm/caring male voice.",
  },
  {
    id: "Indonesian_BossyLeader",
    gender: "male",
    language: "id",
    isDefault: false,
    documentedNote: "Native Indonesian authoritative/bossy leader male voice.",
  },
  {
    id: "Indonesian_ReservedYoungMan",
    gender: "male",
    language: "id",
    isDefault: false,
    documentedNote: "Native Indonesian reserved young male voice.",
  },
  {
    id: "Indonesian_DeterminedBoy",
    gender: "male",
    language: "id",
    isDefault: false,
    documentedNote: "Native Indonesian determined youthful male voice.",
  },
] as const;

export type KiosApiIdIndonesianVoiceId =
  (typeof KIOSAPI_ID_INDONESIAN_VOICE_PRESETS)[number]["id"];
