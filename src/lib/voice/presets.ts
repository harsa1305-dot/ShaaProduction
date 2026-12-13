import type { MascotSlug } from "@/lib/mascots/official-mascots";
import {
  estimateVoiceAuditionBatchIdr,
  type KiosApiIdTtsModelId,
} from "@/lib/providers/cost-calculator";
import {
  KIOSAPI_ID_INDONESIAN_VOICE_PRESETS,
  type KiosApiIdIndonesianVoiceId,
} from "@/lib/providers/voice-presets";
import type {
  NpcVoiceAssignmentRecord,
  VoiceIdentityBibleEntry,
} from "./voice-service";
import { MASCOT_BASELINE_SPEEDS } from "./expressive-cues";

/**
 * HARD SAFETY GATE (Phase 2 Rule #9):
 * Paid live audio generation via Kiosapi.id defaults strictly OFF (`false`)
 * until explicit owner opt-in AND approved locked Voice Identity Bible.
 */
export const PAID_VOICE_GENERATION_ENABLED = false as const;

/**
 * Runtime fail-closed server gate for paid voice TTS (`Kiosapi.id` MiniMax Speech 2.8).
 * Returns `true` ONLY when `SHAA_ENABLE_PAID_VOICE_GENERATION` is explicitly set to `"true"`.
 */
export function isPaidVoiceGenerationEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env.SHAA_ENABLE_PAID_VOICE_GENERATION?.trim() === "true";
}

export const VOICE_TTS_MODELS: readonly {
  id: KiosApiIdTtsModelId;
  label: string;
  role: "primary" | "hd_comparison";
  priceIdrPer1kChars: number;
  description: { id: string; en: string };
}[] = [
  {
    id: "minimax/speech-2.8-turbo",
    label: "MiniMax Speech 2.8 Turbo",
    role: "primary",
    priceIdrPer1kChars: 2500,
    description: {
      id: "Model suara utama — respons cepat, natural, dan paling ekonomis untuk produksi serial.",
      en: "Primary voice model — fast, natural Indonesian diction, most economical for series production.",
    },
  },
  {
    id: "minimax/speech-2.8-hd",
    label: "MiniMax Speech 2.8 HD",
    role: "hd_comparison",
    priceIdrPer1kChars: 4000,
    description: {
      id: "Model pembanding kualitas tinggi — detail artikulasi dan emosi lebih kaya untuk perbandingan audisi.",
      en: "High-definition comparison model — richer articulation and emotional nuance for audition benchmarking.",
    },
  },
] as const;

export interface VerifiedVoicePresetInfo {
  id: KiosApiIdIndonesianVoiceId;
  displayName: string;
  gender: "male" | "female";
  language: "id";
  isDefault: boolean;
  documentedNote: string;
  recommendedFor: Array<MascotSlug | "npc">;
}

/**
 * All 9 verified native Indonesian MiniMax presets from Kiosapi.id official docs.
 * Zero invented Voice IDs.
 */
export const VERIFIED_INDONESIAN_VOICE_PRESETS: readonly VerifiedVoicePresetInfo[] =
  KIOSAPI_ID_INDONESIAN_VOICE_PRESETS.map((preset) => {
    const mapRecommended: Record<KiosApiIdIndonesianVoiceId, Array<MascotSlug | "npc">> = {
      Indonesian_CalmWoman: ["vara", "npc"],
      Indonesian_ConfidentWoman: ["vara", "npc"],
      Indonesian_SweetGirl: ["npc"],
      Indonesian_GentleGirl: ["vara", "npc"],
      Indonesian_CharmingGirl: ["npc"],
      Indonesian_CaringMan: ["neoz", "yuji", "npc"],
      Indonesian_BossyLeader: ["neoz", "npc"],
      Indonesian_ReservedYoungMan: ["neoz", "yuji", "npc"],
      Indonesian_DeterminedBoy: ["yuji", "npc"],
    };

    return {
      ...preset,
      displayName: preset.id.replace(/^Indonesian_/, "").replace(/([a-z])([A-Z])/g, "$1 $2"),
      recommendedFor: mapRecommended[preset.id],
    };
  });

export const VERIFIED_VOICE_ID_SET = new Set<string>(
  VERIFIED_INDONESIAN_VOICE_PRESETS.map((p) => p.id)
);

export function isVerifiedIndonesianVoiceId(
  voiceId: string
): voiceId is KiosApiIdIndonesianVoiceId {
  return VERIFIED_VOICE_ID_SET.has(voiceId);
}

/**
 * Owner-approved audition shortlists per main mascot (aligned 1:1 with `character-identity-bible.ts`).
 * Order reflects audition priority ONLY — NEVER auto-selected or auto-locked by preset name.
 */
export const MASCOT_AUDITION_SHORTLISTS: Record<
  MascotSlug,
  readonly KiosApiIdIndonesianVoiceId[]
> = {
  neoz: [
    "Indonesian_BossyLeader",
    "Indonesian_ReservedYoungMan",
    "Indonesian_CaringMan",
  ],
  vara: [
    "Indonesian_CalmWoman",
    "Indonesian_GentleGirl",
    "Indonesian_ConfidentWoman",
  ],
  yuji: [
    "Indonesian_DeterminedBoy",
    "Indonesian_CaringMan",
    "Indonesian_ReservedYoungMan",
  ],
} as const;

export interface MascotVoiceCandidatePlan {
  characterSlug: MascotSlug;
  personalityCanon: "KEEP" | "SOFTEN" | "CHAOS";
  primaryAuditionCandidates: readonly KiosApiIdIndonesianVoiceId[];
  backupAuditionCandidates: readonly KiosApiIdIndonesianVoiceId[];
  baselineSpeed: number;
  neverLockByPresetNameOnly: true;
  rationale: { id: string; en: string };
}

/**
 * Structured shortlist & candidate comparison guide for Neoz, Vara, and Yuji.
 * Preserves owner-approved initial candidates without locking any Voice ID prior to real audition.
 */
export const MASCOT_VOICE_CANDIDATE_PLANS: Readonly<
  Record<MascotSlug, MascotVoiceCandidatePlan>
> = {
  neoz: {
    characterSlug: "neoz",
    personalityCanon: "KEEP",
    primaryAuditionCandidates: ["Indonesian_BossyLeader", "Indonesian_ReservedYoungMan"],
    backupAuditionCandidates: ["Indonesian_CaringMan"],
    baselineSpeed: MASCOT_BASELINE_SPEEDS.neoz,
    neverLockByPresetNameOnly: true,
    rationale: {
      id: "Bandingkan langsung Indonesian_BossyLeader (wibawa dingin/tegas) vs Indonesian_ReservedYoungMan (lebih tenang/tertahan) lewat audisi nyata sebelum mengunci Voice ID Neoz.",
      en: "Compare Indonesian_BossyLeader (cold authority) vs Indonesian_ReservedYoungMan (quiet restraint) side-by-side in real auditions before locking Neoz's Voice ID.",
    },
  },
  vara: {
    characterSlug: "vara",
    personalityCanon: "SOFTEN",
    primaryAuditionCandidates: ["Indonesian_CalmWoman"],
    backupAuditionCandidates: ["Indonesian_GentleGirl", "Indonesian_ConfidentWoman"],
    baselineSpeed: MASCOT_BASELINE_SPEEDS.vara,
    neverLockByPresetNameOnly: true,
    rationale: {
      id: "Indonesian_CalmWoman menjadi kandidat utama untuk karakter hangat, lembut, dewasa, dan bijaksana; Indonesian_GentleGirl & Indonesian_ConfidentWoman disiapkan sebagai pembanding cadangan.",
      en: "Indonesian_CalmWoman is the primary audition candidate for warm, gentle, mature poise; Indonesian_GentleGirl & Indonesian_ConfidentWoman serve as comparison backups.",
    },
  },
  yuji: {
    characterSlug: "yuji",
    personalityCanon: "CHAOS",
    primaryAuditionCandidates: ["Indonesian_DeterminedBoy"],
    backupAuditionCandidates: ["Indonesian_CaringMan", "Indonesian_ReservedYoungMan"],
    baselineSpeed: MASCOT_BASELINE_SPEEDS.yuji,
    neverLockByPresetNameOnly: true,
    rationale: {
      id: "Indonesian_DeterminedBoy menjadi kandidat utama untuk pria muda energik, ceria, jahil, dan spontan; cadangan hanya dipakai jika tidak bentrok dengan Neoz.",
      en: "Indonesian_DeterminedBoy is the primary audition candidate for youthful, energetic, playful chaos; backups are only eligible if distinct from Neoz.",
    },
  },
} as const;

export interface AuditionScriptTemplate {
  key: "shared" | MascotSlug;
  sampleType: "shared_script" | "character_script";
  title: { id: string; en: string };
  toneNote: { id: string; en: string };
  text: string;
}

/**
 * Comparable-length Indonesian audition scripts (~155-170 chars each)
 * so every candidate preset is evaluated fairly under identical cost & duration.
 */
export const AUDITION_SCRIPTS: Record<"shared" | MascotSlug, AuditionScriptTemplate> = {
  shared: {
    key: "shared",
    sampleType: "shared_script",
    title: {
      id: "Naskah Umum SHAA Productions",
      en: "Shared SHAA Productions Script",
    },
    toneNote: {
      id: "Digunakan untuk membandingkan seluruh kandidat secara objektif.",
      en: "Used to compare every preset candidate objectively on identical text.",
    },
    text: "Selamat datang di dunia SHAA Productions. Hari ini, kita akan memulai sebuah petualangan baru. Bersiaplah, karena sesuatu yang luar biasa sedang menanti.",
  },
  neoz: {
    key: "neoz",
    sampleType: "character_script",
    title: {
      id: "Naskah Khusus NEOZ (Tenang, Misterius, Berwibawa)",
      en: "NEOZ Character Script (Calm, Mysterious, Authoritative)",
    },
    toneNote: {
      id: "Nada rendah-menengah terkendali, dingin, jelas, tanpa ceria berlebihan.",
      en: "Controlled medium-low tone, composed, mysterious, authoritative.",
    },
    text: "Jangan bergerak gegabah. Bayangan di balik gerbang itu bukan sekadar ilusi. Tetap di belakangku, dan dengarkan instruksiku baik-baik sebelum semuanya terlambat.",
  },
  vara: {
    key: "vara",
    sampleType: "character_script",
    title: {
      id: "Naskah Khusus VARA (Hangat, Elegan, Bersahabat)",
      en: "VARA Character Script (Warm, Elegant, Friendly)",
    },
    toneNote: {
      id: "Feminin lembut, dewasa, elegan, ramah, ekspresif dan natural.",
      en: "Gentle feminine tone, mature, graceful, warm, naturally expressive.",
    },
    text: "Tenang saja, kita masih punya cukup waktu untuk memikirkannya bersama. Neoz memang terlihat dingin, tapi percayalah, dia selalu memperhatikan kita dari dekat.",
  },
  yuji: {
    key: "yuji",
    sampleType: "character_script",
    title: {
      id: "Naskah Khusus YUJI (Ceria, Energik, Antusias)",
      en: "YUJI Character Script (Cheerful, Energetic, Enthusiastic)",
    },
    toneNote: {
      id: "Pria muda lincah, spontan, ekspresif, penuh semangat dan ramah.",
      en: "Youthful lively male voice, spontaneous, playful, full of energy.",
    },
    text: "Wah, lihat itu! Akhirnya kita sampai juga! Ayo cepat masuk sebelum Neoz marah lagi. Aku yakin petualangan hari ini bakal jadi yang paling seru sepanjang masa!",
  },
} as const;

/**
 * Paired bilingual (`id-ID` primary + `en-US` secondary) audition scripts reflecting
 * the owner-approved Personality Bible (Neoz KEEP, Vara SOFTEN, Yuji CHAOS, Neoz+Vara NO ROMANCE).
 */
export const BILINGUAL_AUDITION_SCRIPTS: Record<
  "id" | "en",
  Record<"shared" | MascotSlug, AuditionScriptTemplate>
> = {
  id: AUDITION_SCRIPTS,
  en: {
    shared: {
      key: "shared",
      sampleType: "shared_script",
      title: {
        id: "Naskah Umum SHAA Productions (en-US)",
        en: "Shared SHAA Productions Script (en-US)",
      },
      toneNote: {
        id: "Digunakan untuk menguji konsistensi pelafalan en-US pada Voice ID yang sama.",
        en: "Used to evaluate en-US pronunciation consistency on the exact same Voice ID.",
      },
      text: "Welcome to the world of SHAA Productions. Today, our team begins a brand-new journey. Stay sharp, because something extraordinary is waiting right ahead.",
    },
    neoz: {
      key: "neoz",
      sampleType: "character_script",
      title: {
        id: "Naskah Khusus NEOZ (en-US — Dingin, Ketus, Diam-Diam Peduli)",
        en: "NEOZ Character Script (en-US — Cold, Sharp-Tongued, Secretly Caring)",
      },
      toneNote: {
        id: "Nada pria rendah, dingin, tajam, mudah kesal, perhatian lewat tindakan.",
        en: "Low male tone, cold, sharp-tongued, composed irritation, caring through action.",
      },
      text: "Stop charging ahead like an idiot. Whatever is behind that gate is not a joke. Stay behind me and follow my lead—I am not dragging you out twice.",
    },
    vara: {
      key: "vara",
      sampleType: "character_script",
      title: {
        id: "Naskah Khusus VARA (en-US — Hangat, Dewasa, Suportif)",
        en: "VARA Character Script (en-US — Warm, Mature, Supportive)",
      },
      toneNote: {
        id: "Feminin hangat, lembut, dewasa, elegan, suportif dan platonik.",
        en: "Warm gentle female tone, mature, elegant, supportive teammate (strictly platonic).",
      },
      text: "Take a breath—we still have time to figure this out together. Neoz sounds harsh, sure, but he always watches our backs when the team really needs him.",
    },
    yuji: {
      key: "yuji",
      sampleType: "character_script",
      title: {
        id: "Naskah Khusus YUJI (en-US — Enerjik, Usil, Spontan)",
        en: "YUJI Character Script (en-US — Energetic, Playful, Mischievous)",
      },
      toneNote: {
        id: "Pria muda cerah, usil, spontan, lucu dengan niat bersahabat.",
        en: "Bright youthful male voice, energetic, mischievous chaos with friendly intent.",
      },
      text: "Whoa, look at that! I only touched one glowing lever—okay, maybe two—so let's move before Neoz notices! Trust me, today is going to be legendary!",
    },
  },
} as const;

export const AUDITION_EVALUATION_CRITERIA = [
  {
    key: "indonesian_pronunciation",
    label: { id: "Pelafalan Bahasa Indonesia", en: "Indonesian Pronunciation" },
  },
  {
    key: "naturalness",
    label: { id: "Kewajaran / Naturalness", en: "Naturalness" },
  },
  {
    key: "clarity",
    label: { id: "Kejelasan Artikulasi", en: "Clarity" },
  },
  {
    key: "character_suitability",
    label: { id: "Kesesuaian Karakter", en: "Character Suitability" },
  },
  {
    key: "emotional_expressiveness",
    label: { id: "Ekspresi Emosi", en: "Emotional Expressiveness" },
  },
  {
    key: "audio_quality",
    label: { id: "Kualitas Audio", en: "Audio Quality" },
  },
  {
    key: "consistency",
    label: { id: "Konsistensi Identitas Suara", en: "Voice Consistency" },
  },
] as const;

export type AuditionCriterionKey = (typeof AUDITION_EVALUATION_CRITERIA)[number]["key"];
export type AuditionEvaluationScores = Partial<Record<AuditionCriterionKey, number>>;

export function computeAuditionOverallScore(scores: AuditionEvaluationScores): number | null {
  const vals = AUDITION_EVALUATION_CRITERIA.map((c) => scores[c.key]).filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v) && v >= 1 && v <= 5
  );
  if (vals.length === 0) return null;
  const avg = vals.reduce((sum, n) => sum + n, 0) / vals.length;
  return Math.round(avg * 100) / 100;
}

/**
 * Returns transparent pre-audition IDR cost estimates for the 3-character shortlist plan
 * using verified Kiosapi.id tariffs (Rp 2.500/1k Turbo, Rp 4.000/1k HD).
 */
export function getStandardAuditionPlanEstimateIdr(discountPct = 0) {
  const sharedLen = AUDITION_SCRIPTS.shared.text.length;
  const charLens: Record<MascotSlug, number> = {
    neoz: AUDITION_SCRIPTS.neoz.text.length,
    vara: AUDITION_SCRIPTS.vara.text.length,
    yuji: AUDITION_SCRIPTS.yuji.text.length,
  };

  // Round 1: 9 shortlisted samples on shared script + 9 shortlisted samples on character scripts (Turbo)
  const turboSharedOnly = estimateVoiceAuditionBatchIdr({
    turboSamplesChars: Array(9).fill(sharedLen),
    discountPct,
  });

  const turboFullShortlist = estimateVoiceAuditionBatchIdr({
    turboSamplesChars: [
      ...Array(9).fill(sharedLen),
      ...Array(3).fill(charLens.neoz),
      ...Array(3).fill(charLens.vara),
      ...Array(3).fill(charLens.yuji),
    ],
    discountPct,
  });

  // Round 2: Top 3 finalists (1 per mascot) compared on MiniMax Speech 2.8 HD
  const turboPlusHdFinalists = estimateVoiceAuditionBatchIdr({
    turboSamplesChars: [
      ...Array(9).fill(sharedLen),
      ...Array(3).fill(charLens.neoz),
      ...Array(3).fill(charLens.vara),
      ...Array(3).fill(charLens.yuji),
    ],
    hdSamplesChars: [charLens.neoz, charLens.vara, charLens.yuji],
    discountPct,
  });

  return {
    sharedScriptChars: sharedLen,
    characterScriptChars: charLens,
    round1TurboSharedOnly: turboSharedOnly,
    round1TurboFullShortlist: turboFullShortlist,
    completeShortlistPlusHdFinalists: turboPlusHdFinalists,
  };
}

/**
 * Focused owner audition plan cost estimate:
 * - Neoz: 2 primary candidates (`Indonesian_BossyLeader` + `Indonesian_ReservedYoungMan`)
 * - Vara: 1 primary candidate (`Indonesian_CalmWoman`)
 * - Yuji: 1 primary candidate (`Indonesian_DeterminedBoy`)
 * Computed strictly from verified Kiosapi.id tariffs (Rp 2.500/1k Turbo, Rp 4.000/1k HD).
 */
export function getFocusedAuditionPlanEstimateIdr(discountPct = 0) {
  const idSharedLen = BILINGUAL_AUDITION_SCRIPTS.id.shared.text.length;
  const idLens: Record<MascotSlug, number> = {
    neoz: BILINGUAL_AUDITION_SCRIPTS.id.neoz.text.length,
    vara: BILINGUAL_AUDITION_SCRIPTS.id.vara.text.length,
    yuji: BILINGUAL_AUDITION_SCRIPTS.id.yuji.text.length,
  };
  const enLens: Record<MascotSlug, number> = {
    neoz: BILINGUAL_AUDITION_SCRIPTS.en.neoz.text.length,
    vara: BILINGUAL_AUDITION_SCRIPTS.en.vara.text.length,
    yuji: BILINGUAL_AUDITION_SCRIPTS.en.yuji.text.length,
  };

  // Minimal Phase 1: 4 Indonesian character scripts on Turbo (2 Neoz + 1 Vara + 1 Yuji)
  const focusedIdCharacterOnlyTurbo = estimateVoiceAuditionBatchIdr({
    turboSamplesChars: [idLens.neoz, idLens.neoz, idLens.vara, idLens.yuji],
    discountPct,
  });

  // Recommended Phase 1: Shared + Character scripts for all 4 candidates on Turbo (8 samples)
  const focusedIdSharedAndCharacterTurbo = estimateVoiceAuditionBatchIdr({
    turboSamplesChars: [
      idSharedLen,
      idSharedLen,
      idSharedLen,
      idSharedLen,
      idLens.neoz,
      idLens.neoz,
      idLens.vara,
      idLens.yuji,
    ],
    discountPct,
  });

  // Phase 2 Optional HD Comparison: 3 finalists (1 Neoz + 1 Vara + 1 Yuji) on Speech 2.8 HD
  const finalistsHdComparison = estimateVoiceAuditionBatchIdr({
    turboSamplesChars: [],
    hdSamplesChars: [idLens.neoz, idLens.vara, idLens.yuji],
    discountPct,
  });

  // Phase 3 Optional Bilingual EN verification: 3 finalists on Turbo in en-US
  const finalistsEnVerificationTurbo = estimateVoiceAuditionBatchIdr({
    turboSamplesChars: [enLens.neoz, enLens.vara, enLens.yuji],
    discountPct,
  });

  // Complete End-to-End Focused Package: 8 ID Turbo + 3 ID HD + 3 EN Turbo
  const completeFocusedIdEnAndHd = estimateVoiceAuditionBatchIdr({
    turboSamplesChars: [
      idSharedLen,
      idSharedLen,
      idSharedLen,
      idSharedLen,
      idLens.neoz,
      idLens.neoz,
      idLens.vara,
      idLens.yuji,
      enLens.neoz,
      enLens.vara,
      enLens.yuji,
    ],
    hdSamplesChars: [idLens.neoz, idLens.vara, idLens.yuji],
    discountPct,
  });

  return {
    candidateCounts: { neoz: 2, vara: 1, yuji: 1, totalPrimaryCandidates: 4 },
    scriptChars: { idShared: idSharedLen, id: idLens, en: enLens },
    focusedIdCharacterOnlyTurbo,
    focusedIdSharedAndCharacterTurbo,
    finalistsHdComparison,
    finalistsEnVerificationTurbo,
    completeFocusedIdEnAndHd,
  };
}

export interface VoicePresetConflictItem {
  kind: "mascot_vs_mascot" | "mascot_vs_npc";
  voiceId: KiosApiIdIndonesianVoiceId;
  participants: string[];
  severity: "blocking";
  message: string;
}

/**
 * Pure conflict auditor detecting:
 * 1. Locked mascots sharing the same Voice ID (`mascot_vs_mascot`).
 * 2. Active NPC assignments colliding with a locked mascot Voice ID or a proposed mascot lock
 *    (`mascot_vs_npc`, including retroactive conflict checks).
 */
export function detectVoicePresetConflicts(params: {
  mascotBible: readonly VoiceIdentityBibleEntry[];
  npcAssignments: readonly NpcVoiceAssignmentRecord[];
  proposedMascotLock?: {
    characterSlug: MascotSlug;
    characterName?: string;
    voiceId: KiosApiIdIndonesianVoiceId;
  } | null;
}): VoicePresetConflictItem[] {
  const conflicts: VoicePresetConflictItem[] = [];
  const effectiveMascots: Array<{
    slug: MascotSlug;
    name: string;
    voiceId: KiosApiIdIndonesianVoiceId;
  }> = [];

  for (const entry of params.mascotBible) {
    if (
      params.proposedMascotLock &&
      entry.characterSlug === params.proposedMascotLock.characterSlug
    ) {
      continue;
    }
    if (entry.isLocked && entry.approvedVoiceId) {
      effectiveMascots.push({
        slug: entry.characterSlug,
        name: entry.characterName,
        voiceId: entry.approvedVoiceId,
      });
    }
  }

  if (params.proposedMascotLock) {
    effectiveMascots.push({
      slug: params.proposedMascotLock.characterSlug,
      name:
        params.proposedMascotLock.characterName ??
        params.proposedMascotLock.characterSlug.toUpperCase(),
      voiceId: params.proposedMascotLock.voiceId,
    });
  }

  // 1. Check Mascot vs Mascot collisions
  const mascotsByVoice = new Map<KiosApiIdIndonesianVoiceId, string[]>();
  for (const m of effectiveMascots) {
    const list = mascotsByVoice.get(m.voiceId) ?? [];
    list.push(m.name);
    mascotsByVoice.set(m.voiceId, list);
  }
  for (const [voiceId, names] of mascotsByVoice.entries()) {
    if (names.length > 1) {
      conflicts.push({
        kind: "mascot_vs_mascot",
        voiceId,
        participants: names,
        severity: "blocking",
        message: `Konflik preset antar-maskot: ${names.join(" & ")} sama-sama menggunakan ${voiceId}.`,
      });
    }
  }

  // 2. Check Mascot vs Active NPC collisions (including retroactive conflicts)
  const activeNpcs = params.npcAssignments.filter((n) => n.isActive);
  for (const m of effectiveMascots) {
    const collidingNpcs = activeNpcs.filter((n) => n.voiceId === m.voiceId);
    for (const npc of collidingNpcs) {
      conflicts.push({
        kind: "mascot_vs_npc",
        voiceId: m.voiceId,
        participants: [m.name, `NPC: ${npc.npcName}`],
        severity: "blocking",
        message: `Konflik preset retroaktif: ${m.name} bentrok dengan NPC aktif "${npc.npcName}" (${npc.npcRole}) pada preset ${m.voiceId}.`,
      });
    }
  }

  return conflicts;
}

/**
 * Recommends verified Indonesian voice presets for NPCs, prioritizing voices NOT already
 * locked to Neoz, Vara, or Yuji so main characters and NPCs never sound identical.
 * Kept in `presets.ts` so Client Components do not pull Zod schemas from `voice-service.ts`.
 */
export function getAvailableNpcVoicePresets(
  lockedMainVoiceIds: string[],
  preferredGender?: "male" | "female"
) {
  const reserved = new Set(lockedMainVoiceIds);
  return VERIFIED_INDONESIAN_VOICE_PRESETS.filter((preset) => {
    if (reserved.has(preset.id)) return false;
    if (preferredGender && preset.gender !== preferredGender) return false;
    return true;
  });
}

/**
 * Resolves the consistent Voice ID for a character or recurring NPC across episodes.
 * Guarantees audio never swaps between Neoz, Vara, Yuji, and recurring NPCs.
 */
export function resolveVoiceForEpisode(params: {
  speakerName: string;
  episodeNumber: number;
  mascotBible: VoiceIdentityBibleEntry[];
  npcAssignments: NpcVoiceAssignmentRecord[];
}): {
  speakerName: string;
  source: "mascot_bible" | "recurring_npc" | "unassigned";
  voiceId: KiosApiIdIndonesianVoiceId | null;
  modelId: KiosApiIdTtsModelId;
  locked: boolean;
} {
  const normalized = params.speakerName.trim().toLowerCase();

  const mascot = params.mascotBible.find(
    (m) =>
      m.characterSlug === normalized ||
      m.characterName.toLowerCase() === normalized
  );
  if (mascot) {
    return {
      speakerName: mascot.characterName,
      source: "mascot_bible",
      voiceId: mascot.approvedVoiceId,
      modelId: mascot.modelId,
      locked: mascot.isLocked,
    };
  }

  const npc = params.npcAssignments.find(
    (n) =>
      n.isActive &&
      n.npcName.trim().toLowerCase() === normalized &&
      params.episodeNumber >= n.firstEpisodeNumber &&
      (n.lastEpisodeNumber === null || params.episodeNumber <= n.lastEpisodeNumber)
  );
  if (npc) {
    return {
      speakerName: npc.npcName,
      source: "recurring_npc",
      voiceId: npc.voiceId,
      modelId: npc.modelId,
      locked: true,
    };
  }

  return {
    speakerName: params.speakerName,
    source: "unassigned",
    voiceId: null,
    modelId: "minimax/speech-2.8-turbo",
    locked: false,
  };
}

export function getAuditionScriptForCharacter(
  characterSlug: string,
  sampleType: "shared_script" | "character_script",
  language: "id" | "en" = "id"
): string {
  const bank = BILINGUAL_AUDITION_SCRIPTS[language === "en" ? "en" : "id"];
  if (sampleType === "shared_script") {
    return bank.shared.text;
  }
  if (characterSlug === "neoz" || characterSlug === "vara" || characterSlug === "yuji") {
    return bank[characterSlug].text;
  }
  return bank.shared.text;
}
