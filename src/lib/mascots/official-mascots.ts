export type MascotSlug = "neoz" | "vara" | "yuji";

export interface OfficialMascotSpec {
  slug: MascotSlug;
  name: string;
  gender: "male" | "female";
  accentHex: string;
  accentLabel: {
    id: string;
    en: string;
  };
  tagline: {
    id: string;
    en: string;
  };
  description: {
    id: string;
    en: string;
  };
  visual: {
    face: string;
    hair: string;
    eyes: string;
    bodyProportions: string;
    outfit: string;
    accessories: string;
  };
  personality: {
    id: string[];
    en: string[];
  };
  voiceBaseline: {
    pitch: string;
    timbre: string;
    resonance: string;
    articulation: string;
    tempo: string;
    intonation: string;
    characteristics: string;
    laughStyle: string;
    cryStyle: string;
    shoutStyle: string;
    whisperStyle: string;
  };
}

/**
 * Canonical definitions of the 3 official SHAA Productions mascots (Bagian 12).
 * Visual identities MUST NEVER be altered without explicit owner approval.
 */
export const OFFICIAL_MASCOTS: readonly OfficialMascotSpec[] = [
  {
    slug: "neoz",
    name: "Neoz",
    gender: "male",
    accentHex: "#7C3AED",
    accentLabel: {
      id: "Hitam / Ungu Gelap",
      en: "Black / Dark Purple",
    },
    tagline: {
      id: "Dingin, misterius, judes, diam-diam sangat peduli",
      en: "Cool, mysterious, blunt, secretly deeply caring",
    },
    description: {
      id: "Maskot laki-laki berambut gelap dengan pakaian gelap beraksen hitam dan ungu gelap. Sikapnya dingin, misterius, judes, dan mudah kesal, tetapi diam-diam selalu menjaga dan peduli pada Vara serta Yuji.",
      en: "Male mascot with dark hair and dark attire accented in black and deep purple. Aloof, mysterious, sharp-tongued, and easily irritated, yet secretly protective and caring toward Vara and Yuji.",
    },
    visual: {
      face: "Sharp jawline, calm stoic expression with subtle furrowed brow when annoyed, TV anime male lead proportions",
      hair: "Dark obsidian layered anime hair with slight bangs framing the eyes",
      eyes: "Sharp narrow dark-violet eyes with restrained, observant gaze",
      bodyProportions: "Tall, lean athletic anime proportions, composed posture",
      outfit: "Dark tailored jacket/coat with matte black layers and deep purple trim accents",
      accessories: "Minimal dark purple accent pin or subtle silver cuff",
    },
    personality: {
      id: [
        "Dingin",
        "Misterius",
        "Judes",
        "Mudah kesal",
        "Diam-diam peduli terhadap Vara dan Yuji",
      ],
      en: [
        "Cool & aloof",
        "Mysterious",
        "Sharp-tongued",
        "Easily annoyed",
        "Secretly cares for Vara and Yuji",
      ],
    },
    voiceBaseline: {
      pitch: "Low-mid baritone",
      timbre: "Dry, velvety, slightly smoky",
      resonance: "Chest-forward, controlled",
      articulation: "Crisp, economical phrasing",
      tempo: "Measured, calm, clipped when irritated",
      intonation: "Flat-to-falling cadence with subtle reluctant warmth",
      characteristics: "Cool anime rival/protector tone, audible exasperated sighs",
      laughStyle: "Brief quiet scoff or understated smirk chuckle",
      cryStyle: "Suppressed, tense breath, refuses to break openly",
      shoutStyle: "Sharp, resonant snap of frustration (especially at Yuji's chaos)",
      whisperStyle: "Low, grave, intensely focused",
    },
  },
  {
    slug: "vara",
    name: "Vara",
    gender: "female",
    accentHex: "#EC4899",
    accentLabel: {
      id: "Pink Elegan",
      en: "Elegant Pink",
    },
    tagline: {
      id: "Hangat, elegan, dewasa, bijaksana, ceria, dan suportif",
      en: "Warm, elegant, mature, wise, cheerful, and supportive",
    },
    description: {
      id: "Maskot perempuan berambut panjang dengan aksen warna pink. Karakternya hangat, elegan, ramah, ceria, dewasa, bijaksana, dan suportif, dengan humor hangat atau godaan ringan sesekali yang tidak dominan.",
      en: "Female mascot with long flowing hair and pink accents. Warm, elegant, friendly, cheerful, mature, wise, and supportive, with occasional light humor or gentle teasing that is never dominant.",
    },
    visual: {
      face: "Graceful oval anime face, warm inviting smile, playful glint when teasing Neoz",
      hair: "Long flowing silk-like anime hair with soft pink highlights or ribbon accent",
      eyes: "Expressive rose-tinted luminous eyes with gentle curved lashes",
      bodyProportions: "Graceful, poised anime heroine proportions",
      outfit: "Refined modern-cinematic outfit in dark/cream tones highlighted with elegant pink accents",
      accessories: "Delicate pink hair ornament or slender pendant",
    },
    personality: {
      id: [
        "Hangat",
        "Elegan",
        "Ramah & ceria",
        "Dewasa",
        "Bijaksana",
        "Suportif (godaan ringan hanya sesekali)",
      ],
      en: [
        "Warm",
        "Elegant",
        "Friendly & cheerful",
        "Mature",
        "Wise",
        "Supportive (occasional light teasing only)",
      ],
    },
    voiceBaseline: {
      pitch: "Warm mezzo-soprano",
      timbre: "Smooth, clear, honeyed",
      resonance: "Balanced warm chest and head resonance",
      articulation: "Fluid, graceful, polished diction",
      tempo: "Unhurried, reassuring, naturally friendly",
      intonation: "Melodic, gentle upward warmth with rare light humor",
      characteristics: "Warm, balanced, encouraging mentor-friend charm",
      laughStyle: "Soft, musical giggle or poised warm chuckle",
      cryStyle: "Quiet, empathetic, dignified tears",
      shoutStyle: "Firm, authoritative call that commands attention without harshness",
      whisperStyle: "Gentle, reassuring or comforting close-mic tone",
    },
  },
  {
    slug: "yuji",
    name: "Yuji",
    gender: "male",
    accentHex: "#F59E0B",
    accentLabel: {
      id: "Kuning Energik",
      en: "Energetic Yellow",
    },
    tagline: {
      id: "Energik, lucu, usil, spontan, biang kekacauan seru",
      en: "Energetic, funny, mischievous, spontaneous chaos-maker",
    },
    description: {
      id: "Maskot laki-laki berambut cokelat dengan aksen warna kuning. Sangat energik, lucu, usil, ekspresif, spontan, dan sering memicu kekacauan kocak yang menghidupkan cerita.",
      en: "Male mascot with brown hair and yellow accents. High-energy, funny, mischievous, highly expressive, spontaneous, and constantly sparking hilarious chaos.",
    },
    visual: {
      face: "Youthful expressive anime face, wide confident grin, animated eyebrow movements",
      hair: "Messy dynamic chestnut-brown anime hair with energetic spikes",
      eyes: "Bright amber-gold eyes sparkling with curiosity and mischief",
      bodyProportions: "Agile, energetic youth anime proportions with lively body language",
      outfit: "Sporty casual streetwear jacket/hoodie with vivid yellow accents",
      accessories: "Yellow wristband or playful emblem badge",
    },
    personality: {
      id: [
        "Energik",
        "Lucu",
        "Usil",
        "Ekspresif",
        "Spontan",
        "Sering membuat kekacauan lucu berniat bersahabat",
      ],
      en: [
        "Energetic",
        "Funny",
        "Mischievous",
        "Expressive",
        "Spontaneous",
        "Sparks funny scene-grounded chaos with friendly intent",
      ],
    },
    voiceBaseline: {
      pitch: "Bright youthful tenor",
      timbre: "Lively, punchy, expressive",
      resonance: "Forward, bright, bouncy",
      articulation: "Animated, rapid bursts with comedic emphasis",
      tempo: "Fast-paced, excitable, dramatic pauses for punchlines",
      intonation: "Wide pitch swings, expressive comedic peaks",
      characteristics: "Classic shonen comedic sparkplug with infectious enthusiasm",
      laughStyle: "Loud, hearty, unrestrained burst of laughter",
      cryStyle: "Over-the-top comical anime wail (or sincere quiver in serious scenes)",
      shoutStyle: "High-energy boisterous yell full of panic or excitement",
      whisperStyle: "Conspiratorial stage-whisper that is still slightly too loud",
    },
  },
] as const;

export function getOfficialMascot(slug: MascotSlug): OfficialMascotSpec {
  const mascot = OFFICIAL_MASCOTS.find((m) => m.slug === slug);
  if (!mascot) {
    throw new Error(`Unknown official mascot slug: ${slug}`);
  }
  return mascot;
}
