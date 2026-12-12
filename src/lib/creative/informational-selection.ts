import {
  INFORMATIONAL_CATEGORIES,
  INFORMATIONAL_PRESENTATION_STYLES,
  type InformationalPresentationStyle,
} from "./constants";

/**
 * SHAA Productions — Final Informational Content Selection Model,
 * Shared UI/Server Validation, Legacy Bridge & Deterministic AI Auto Recommender.
 *
 * Pure zero-Zod module safe for Client Components, Server Actions, API Routes,
 * Creative AI prompts, Cinematography, Visual Profiles, and Production Packaging.
 *
 * Design rules (Owner Final Decision):
 *   - Categories (8): History, Science, Technology, Biography,
 *     Geography & Nature, Economics & Society, Psychology, Education.
 *   - Manual Category Selection:
 *       * Exactly 1 primary category (defines core research focus).
 *       * Optional up to 2 supporting categories (enriches context without changing focus).
 *       * Supporting categories must be unique and MUST NOT duplicate primary category.
 *   - Presentation Styles (6):
 *       * Documentary, Explainer, Storytelling, Investigative, Timeline, Case Study.
 *   - Manual Presentation Style Selection:
 *       * Exactly 1 primary style (defines narrative structure).
 *       * Optional up to 1 supporting style (enriches delivery approach).
 *       * Supporting style MUST NOT duplicate primary style.
 *   - AI Auto Recommendation (`Auto — Direkomendasikan AI`):
 *       * Analyzes topic to recommend 1 primary + up to 2 supporting categories,
 *         1 primary + up to 1 supporting style, and explains its rationale.
 *       * Owner may override ANY recommendation before production; AI NEVER locks choices.
 *   - Entertainment Content remains untouched (returns `null`).
 */

export type InformationalCategory = (typeof INFORMATIONAL_CATEGORIES)[number];
export type InformationalSelectionMode = "auto" | "manual";

export const MAX_SUPPORTING_INFORMATIONAL_CATEGORIES = 2 as const;
export const MAX_SUPPORTING_PRESENTATION_STYLES = 1 as const;

export interface InformationalCategoryMeta {
  id: InformationalCategory;
  label: { id: string; en: string };
  researchFocus: { id: string; en: string };
}

export const INFORMATIONAL_CATEGORY_METADATA: Readonly<
  Record<InformationalCategory, InformationalCategoryMeta>
> = {
  History: {
    id: "History",
    label: { id: "Sejarah (History)", en: "History" },
    researchFocus: {
      id: "Kronologi peristiwa, konteks era, aktor historis, dan dampak jangka panjang.",
      en: "Historical chronology, era context, key figures, and long-term impact.",
    },
  },
  Science: {
    id: "Science",
    label: { id: "Sains (Science)", en: "Science" },
    researchFocus: {
      id: "Prinsip ilmiah, bukti empiris, mekanisme alam/fisika/biologi, dan konsensus riset.",
      en: "Scientific principles, empirical evidence, natural mechanisms, and research consensus.",
    },
  },
  Technology: {
    id: "Technology",
    label: { id: "Teknologi (Technology)", en: "Technology" },
    researchFocus: {
      id: "Arsitektur rekayasa, cara kerja sistem, inovasi teknis, serta batasan implementasi.",
      en: "Engineering architecture, system mechanics, technical innovation, and practical limits.",
    },
  },
  Biography: {
    id: "Biography",
    label: { id: "Biografi (Biography)", en: "Biography" },
    researchFocus: {
      id: "Perjalanan hidup tokoh nyata, latar belakang, keputusan kunci, dan warisan karya.",
      en: "Real-life journey, background, pivotal decisions, and historical legacy of key figures.",
    },
  },
  "Geography & Nature": {
    id: "Geography & Nature",
    label: { id: "Geografi & Alam (Geography & Nature)", en: "Geography & Nature" },
    researchFocus: {
      id: "Kondisi geografis, ekosistem, fenomena alam, iklim, dan keterkaitan wilayah.",
      en: "Geography, ecosystems, natural phenomena, climate dynamics, and regional context.",
    },
  },
  "Economics & Society": {
    id: "Economics & Society",
    label: { id: "Ekonomi & Sosial (Economics & Society)", en: "Economics & Society" },
    researchFocus: {
      id: "Dinamika pasar, kebijakan publik, struktur sosial, dan dampak ekonomi masyarakat.",
      en: "Market dynamics, public policy, social structures, and real-world societal impact.",
    },
  },
  Psychology: {
    id: "Psychology",
    label: { id: "Psikologi (Psychology)", en: "Psychology" },
    researchFocus: {
      id: "Perilaku manusia, proses kognitif, bias mental, emosi, dan pola pengambilan keputusan.",
      en: "Human behavior, cognitive processes, mental biases, emotion, and decision patterns.",
    },
  },
  Education: {
    id: "Education",
    label: { id: "Edukasi (Education)", en: "Education" },
    researchFocus: {
      id: "Pemahaman konsep inti secara terstruktur, mudah dicerna, dan aplikatif bagi penonton.",
      en: "Clear structured learning, accessible conceptual scaffolding, and practical takeaways.",
    },
  },
};

export interface PresentationStyleDirectionMeta {
  id: InformationalPresentationStyle;
  label: { id: string; en: string };
  narrativeStructure: { id: string; en: string };
  cinematographyCues: {
    openingShot: "wide" | "push_in" | "medium" | "close_up";
    pacingRhythm: string;
    cameraDirective: string;
  };
}

export const PRESENTATION_STYLE_METADATA: Readonly<
  Record<InformationalPresentationStyle, PresentationStyleDirectionMeta>
> = {
  documentary: {
    id: "documentary",
    label: { id: "Dokumenter (Documentary)", en: "Documentary" },
    narrativeStructure: {
      id: "Pembukaan atmosferis → konteks besar → rangkaian temuan faktual → refleksi dampak.",
      en: "Atmospheric opening → broad context → grounded factual chapters → reflective synthesis.",
    },
    cinematographyCues: {
      openingShot: "wide",
      pacingRhythm: "Measured documentary cadence with deliberate establishing beats and calm breathing room.",
      cameraDirective: "Composed establishing wides, slow observational pans, steady medium framing with crisp depth.",
    },
  },
  explainer: {
    id: "explainer",
    label: { id: "Penjelasan (Explainer)", en: "Explainer" },
    narrativeStructure: {
      id: "Pertanyaan inti → definisi jernih → langkah mekanisme/contoh konkret → ringkasan inti.",
      en: "Core question → clear definition → step-by-step mechanism/examples → crisp takeaway.",
    },
    cinematographyCues: {
      openingShot: "medium",
      pacingRhythm: "Crisp modular step-by-step pacing with clean visual signposting between concepts.",
      cameraDirective: "Clean eye-level medium shots, structured visual framing, controlled push-ins on key explanations.",
    },
  },
  storytelling: {
    id: "storytelling",
    label: { id: "Storytelling Edukatif", en: "Storytelling" },
    narrativeStructure: {
      id: "Momen pemantik nyata → perjalanan & tantangan → titik balik informatif → makna akhir.",
      en: "Real-world hook moment → unfolding journey & obstacle → informative turning point → resonant takeaway.",
    },
    cinematographyCues: {
      openingShot: "push_in",
      pacingRhythm: "Narrative-driven flow balancing character/subject perspective with factual clarity.",
      cameraDirective: "Expressive character-grounded framing, gentle tracking moves, warm visual continuity across beats.",
    },
  },
  investigative: {
    id: "investigative",
    label: { id: "Investigatif (Investigative)", en: "Investigative" },
    narrativeStructure: {
      id: "Kejanggalan/pertanyaan kunci → penelusuran bukti → uji silang klaim → kesimpulan berbasis fakta.",
      en: "Central anomaly/question → evidence trail → cross-checking claims → strictly source-backed findings.",
    },
    cinematographyCues: {
      openingShot: "close_up",
      pacingRhythm: "Focused tension-building investigative pacing separating verified evidence from uncertainty.",
      cameraDirective: "Deliberate slow push-ins, focused close-ups on reactions/clues, sharp shadow-lit staging.",
    },
  },
  timeline: {
    id: "timeline",
    label: { id: "Kronologi (Timeline)", en: "Timeline" },
    narrativeStructure: {
      id: "Akar awal → tonggak era berurutan → lompatan transformasi → kondisi masa kini & masa depan.",
      en: "Early origins → chronological era milestones → key inflection shifts → modern state & outlook.",
    },
    cinematographyCues: {
      openingShot: "wide",
      pacingRhythm: "Progressive chronological pacing advancing smoothly from earliest milestone to modern era.",
      cameraDirective: "Clean directional pan transitions marking era progression, clear environmental shifts per period.",
    },
  },
  case_study: {
    id: "case_study",
    label: { id: "Studi Kasus (Case Study)", en: "Case Study" },
    narrativeStructure: {
      id: "Profil kasus nyata → pemicu & keputusan kritis → analisis sebab-akibat → pelajaran utama.",
      en: "Concrete case profile → trigger & pivotal decisions → cause-and-effect breakdown → actionable lessons.",
    },
    cinematographyCues: {
      openingShot: "medium",
      pacingRhythm: "Analytical cause-and-effect pacing spotlighting pivotal turning points and measurable outcomes.",
      cameraDirective: "Balanced medium-wide context paired with focused reaction/detail shots at decisive moments.",
    },
  },
};

export interface InformationalRecommendation {
  primaryCategory: InformationalCategory;
  supportingCategories: InformationalCategory[];
  primaryPresentationStyle: InformationalPresentationStyle;
  supportingPresentationStyle: InformationalPresentationStyle | null;
  rationale: {
    id: string;
    en: string;
  };
  confidence: "high" | "medium";
  matchedSignals: string[];
  engine: "deterministic_topic_analyzer";
}

export interface InformationalContentSelection {
  selectionMode: InformationalSelectionMode;
  primaryCategory: InformationalCategory;
  supportingCategories: InformationalCategory[];
  primaryPresentationStyle: InformationalPresentationStyle;
  supportingPresentationStyle: InformationalPresentationStyle | null;
  aiRecommendation: InformationalRecommendation | null;
  ownerOverridden: boolean;
}

export interface InformationalSelectionValidationIssue {
  field:
    | "selectionMode"
    | "primaryCategory"
    | "supportingCategories"
    | "primaryPresentationStyle"
    | "supportingPresentationStyle"
    | "aiRecommendation";
  message: string;
}

export interface InformationalSelectionValidationResult {
  valid: boolean;
  issues: InformationalSelectionValidationIssue[];
}

const VALID_CATEGORY_SET = new Set<string>(INFORMATIONAL_CATEGORIES);
const VALID_STYLE_SET = new Set<string>(INFORMATIONAL_PRESENTATION_STYLES.map((s) => s.id));

const CATEGORY_CASE_MAP = new Map<string, InformationalCategory>(
  INFORMATIONAL_CATEGORIES.map((c) => [c.toLowerCase(), c])
);

const LEGACY_CATEGORY_ALIAS_MAP: Record<string, InformationalCategory> = {
  sejarah: "History",
  sains: "Science",
  teknologi: "Technology",
  biografi: "Biography",
  geografi: "Geography & Nature",
  "geografi & alam": "Geography & Nature",
  alam: "Geography & Nature",
  ekonomi: "Economics & Society",
  "ekonomi & sosial": "Economics & Society",
  sosial: "Economics & Society",
  psikologi: "Psychology",
  edukasi: "Education",
  pendidikan: "Education",
  "sci-fi": "Science",
  mythology: "History",
};

export function isInformationalCategory(value: unknown): value is InformationalCategory {
  return typeof value === "string" && VALID_CATEGORY_SET.has(value);
}

export function normalizeInformationalCategory(
  value: unknown
): InformationalCategory | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const exact = CATEGORY_CASE_MAP.get(trimmed.toLowerCase());
  if (exact) return exact;
  return LEGACY_CATEGORY_ALIAS_MAP[trimmed.toLowerCase()] ?? null;
}

export function isInformationalPresentationStyle(
  value: unknown
): value is InformationalPresentationStyle {
  return typeof value === "string" && VALID_STYLE_SET.has(value);
}

export function getPresentationStyleLabel(
  style: InformationalPresentationStyle,
  lang: "id" | "en" = "id"
): string {
  return PRESENTATION_STYLE_METADATA[style]?.label[lang] ?? style;
}

export function getInformationalCategoryLabel(
  category: InformationalCategory,
  lang: "id" | "en" = "id"
): string {
  return INFORMATIONAL_CATEGORY_METADATA[category]?.label[lang] ?? category;
}

/**
 * Shared strict validation for Informational Content Selection used identically
 * by both Client UI (Create Wizard / Creative Review) and Server API Zod schemas.
 */
export function validateInformationalSelection(input: {
  selectionMode?: unknown;
  primaryCategory?: unknown;
  supportingCategories?: unknown;
  primaryPresentationStyle?: unknown;
  supportingPresentationStyle?: unknown;
  aiRecommendation?: unknown;
}): InformationalSelectionValidationResult {
  const issues: InformationalSelectionValidationIssue[] = [];

  const mode = input.selectionMode === "auto" || input.selectionMode === "manual"
    ? input.selectionMode
    : null;

  if (!mode) {
    issues.push({
      field: "selectionMode",
      message: "Mode pemilihan konten informasional harus 'auto' atau 'manual'.",
    });
  }

  // Primary Category: required and valid
  const primaryCatValid = isInformationalCategory(input.primaryCategory);
  if (!primaryCatValid) {
    issues.push({
      field: "primaryCategory",
      message:
        "Pilih tepat satu kategori utama yang valid (History, Science, Technology, Biography, Geography & Nature, Economics & Society, Psychology, atau Education).",
    });
  }

  // Supporting Categories: optional array, max 2, valid, unique, never equal to primary
  if (input.supportingCategories !== undefined && input.supportingCategories !== null) {
    if (!Array.isArray(input.supportingCategories)) {
      issues.push({
        field: "supportingCategories",
        message: "Kategori pendukung harus berupa daftar kategori yang valid.",
      });
    } else {
      if (input.supportingCategories.length > MAX_SUPPORTING_INFORMATIONAL_CATEGORIES) {
        issues.push({
          field: "supportingCategories",
          message: `Maksimal ${MAX_SUPPORTING_INFORMATIONAL_CATEGORIES} kategori pendukung yang diperbolehkan.`,
        });
      }
      const seen = new Set<string>();
      for (const raw of input.supportingCategories) {
        if (!isInformationalCategory(raw)) {
          issues.push({
            field: "supportingCategories",
            message: `Kategori pendukung '${String(raw)}' tidak termasuk daftar 8 kategori resmi.`,
          });
          continue;
        }
        if (primaryCatValid && raw === input.primaryCategory) {
          issues.push({
            field: "supportingCategories",
            message: `Kategori pendukung tidak boleh sama dengan kategori utama ('${raw}').`,
          });
        }
        if (seen.has(raw)) {
          issues.push({
            field: "supportingCategories",
            message: `Kategori pendukung '${raw}' tidak boleh dipilih lebih dari satu kali.`,
          });
        }
        seen.add(raw);
      }
    }
  }

  // Primary Presentation Style: required and valid
  const primaryStyleValid = isInformationalPresentationStyle(input.primaryPresentationStyle);
  if (!primaryStyleValid) {
    issues.push({
      field: "primaryPresentationStyle",
      message:
        "Pilih tepat satu gaya penyajian utama yang valid (Documentary, Explainer, Storytelling, Investigative, Timeline, atau Case Study).",
    });
  }

  // Supporting Presentation Style: optional/nullable, valid, never equal to primary
  if (
    input.supportingPresentationStyle !== undefined &&
    input.supportingPresentationStyle !== null &&
    input.supportingPresentationStyle !== ""
  ) {
    if (!isInformationalPresentationStyle(input.supportingPresentationStyle)) {
      issues.push({
        field: "supportingPresentationStyle",
        message: `Gaya penyajian pendukung '${String(input.supportingPresentationStyle)}' tidak valid.`,
      });
    } else if (
      primaryStyleValid &&
      input.supportingPresentationStyle === input.primaryPresentationStyle
    ) {
      issues.push({
        field: "supportingPresentationStyle",
        message: "Gaya penyajian pendukung tidak boleh sama dengan gaya penyajian utama.",
      });
    }
  }

  // In Auto mode, verify aiRecommendation is present & internally valid
  if (mode === "auto") {
    const rec = input.aiRecommendation as Partial<InformationalRecommendation> | null | undefined;
    if (!rec || typeof rec !== "object") {
      issues.push({
        field: "aiRecommendation",
        message: "Mode Auto — Direkomendasikan AI harus memiliki hasil rekomendasi yang valid.",
      });
    } else {
      if (!isInformationalCategory(rec.primaryCategory)) {
        issues.push({
          field: "aiRecommendation",
          message: "Rekomendasi AI harus memiliki kategori utama yang valid.",
        });
      }
      if (!isInformationalPresentationStyle(rec.primaryPresentationStyle)) {
        issues.push({
          field: "aiRecommendation",
          message: "Rekomendasi AI harus memiliki gaya penyajian utama yang valid.",
        });
      }
      if (
        Array.isArray(rec.supportingCategories) &&
        (rec.supportingCategories.length > MAX_SUPPORTING_INFORMATIONAL_CATEGORIES ||
          rec.supportingCategories.some(
            (c) => !isInformationalCategory(c) || c === rec.primaryCategory
          ))
      ) {
        issues.push({
          field: "aiRecommendation",
          message: "Kategori pendukung dalam rekomendasi AI tidak valid.",
        });
      }
      if (
        rec.supportingPresentationStyle &&
        (!isInformationalPresentationStyle(rec.supportingPresentationStyle) ||
          rec.supportingPresentationStyle === rec.primaryPresentationStyle)
      ) {
        issues.push({
          field: "aiRecommendation",
          message: "Gaya penyajian pendukung dalam rekomendasi AI tidak valid.",
        });
      }
      const hasRationale =
        Boolean(rec.rationale?.id?.trim()) || Boolean(rec.rationale?.en?.trim());
      if (!hasRationale) {
        issues.push({
          field: "aiRecommendation",
          message: "Rekomendasi AI harus menyertakan penjelasan alasan rekomendasi.",
        });
      }
    }
  }

  return {
    valid: issues.length === 0,
    issues,
  };
}

interface KeywordRule {
  pattern: RegExp;
  weight: number;
  signal: string;
}

const CATEGORY_SIGNAL_RULES: Readonly<Record<InformationalCategory, readonly KeywordRule[]>> = {
  History: [
    { pattern: /\b(sejarah|history|historical|historis)\b/i, weight: 6, signal: "sejarah/history" },
    { pattern: /\b(perkembangan|evolusi|evolution|dari masa ke masa|asal[\s-]usul|origins?)\b/i, weight: 5, signal: "perkembangan/evolusi" },
    { pattern: /\b(perang|war|perang dunia|world war|perang dingin|cold war|manhattan project)\b/i, weight: 5, signal: "perang/era historis" },
    { pattern: /\b(peradaban|civilization|kerajaan|kingdom|empire|kekaisaran|kolonial|revolusi|revolution|kuno|ancient|abad|century|renaissance)\b/i, weight: 4, signal: "peradaban/abad" },
    { pattern: /\b(chernobyl|hiroshima|nagasaki|titanic|berlin wall|industrial revolution|penemuan awal)\b/i, weight: 4, signal: "peristiwa bersejarah" },
  ],
  Science: [
    { pattern: /\b(sains|science|scientific|ilmiah|eksperimen|experiment)\b/i, weight: 5, signal: "sains/ilmiah" },
    { pattern: /\b(nuklir|nuclear|atom|atomic|radiasi|radiation|fusi|fusion|fisi|fission|uranium|plutonium)\b/i, weight: 4, signal: "fisika nuklir/atom" },
    { pattern: /\b(fisika|physics|kimia|chemistry|biologi|biology|kuantum|quantum|gravitasi|gravity|relativitas)\b/i, weight: 5, signal: "ilmu alam (fisika/kimia/biologi)" },
    { pattern: /\b(astronomi|astronomy|alam semesta|universe|galaksi|galaxy|black hole|lubang hitam|planet|luar angkasa|space)\b/i, weight: 5, signal: "astronomi/antariksa" },
    { pattern: /\b(dna|genetika|genetics|virus|vaksin|vaccine|sel|molekul|molecule|energi|energy|evolusi biologis)\b/i, weight: 4, signal: "biomedis/energi" },
  ],
  Technology: [
    { pattern: /\b(teknologi|technology|tech|rekayasa|engineering)\b/i, weight: 4.5, signal: "teknologi/rekayasa" },
    { pattern: /\b(reaktor|reactor|pltn|power plant|senjata nuklir|nuclear weapon|hulu ledak)\b/i, weight: 3.5, signal: "sistem/reaktor teknis" },
    { pattern: /\b(komputer|computer|ai|kecerdasan buatan|artificial intelligence|robot|robotik|semikonduktor|chip|mikroprosesor)\b/i, weight: 5.5, signal: "komputasi/AI/robotik" },
    { pattern: /\b(internet|jaringan|network|software|perangkat lunak|algoritma|algorithm|satelit|roket|rocket|digital|blockchain|cloud)\b/i, weight: 4.5, signal: "sistem digital/antariksa" },
    { pattern: /\b(inovasi|innovation|mesin|machine|baterai|battery|listrik|electric|otomasi|automation|pesawat|aircraft)\b/i, weight: 3.5, signal: "inovasi mesin" },
  ],
  Biography: [
    { pattern: /\b(biografi|biography|kisah hidup|life story|perjalanan hidup|profil tokoh)\b/i, weight: 7, signal: "biografi/kisah hidup" },
    { pattern: /\b(tokoh|ilmuwan|scientist|penemu|inventor|pemimpin|leader|pendiri|founder|pahlawan|hero|seniman|artist)\b/i, weight: 4.5, signal: "tokoh/penemu" },
    { pattern: /\b(siapa itu|who is|who was|mengenal sosok|kehidupan)\b/i, weight: 4, signal: "profil personal" },
    { pattern: /\b(einstein|marie curie|curie|oppenheimer|nikola tesla|tesla|habibie|soekarno|kartini|alan turing|turing|da vinci|newton|galileo|steve jobs)\b/i, weight: 6, signal: "figur historis nyata" },
  ],
  "Geography & Nature": [
    { pattern: /\b(geografi|geography|alam|nature|bumi|earth|ekosistem|ecosystem)\b/i, weight: 5.5, signal: "geografi/alam" },
    { pattern: /\b(gunung|mountain|berapi|volcano|samudra|ocean|laut|sea|palung|mariana|hutan|forest|amazon|antarti[ck]a|gurun|desert)\b/i, weight: 5, signal: "bentang alam" },
    { pattern: /\b(iklim|climate|cuaca|weather|gempa|earthquake|tsunami|lempeng tektonik|tectonic|bencana alam)\b/i, weight: 4.5, signal: "iklim/geologi" },
    { pattern: /\b(satwa|wildlife|hewan|fauna|flora|tumbuhan|pulau|island|benua|continent|sungai|river|nusantara|ring of fire)\b/i, weight: 4, signal: "flora/fauna/wilayah" },
  ],
  "Economics & Society": [
    { pattern: /\b(ekonomi|economics?|economy|masyarakat|society|sosial|social)\b/i, weight: 5.5, signal: "ekonomi/sosial" },
    { pattern: /\b(inflasi|inflation|resesi|recession|krisis ekonomi|financial crisis|pasar|market|perdagangan|trade|moneter|bank sentral|gdp)\b/i, weight: 5, signal: "makroekonomi/pasar" },
    { pattern: /\b(bisnis|business|perusahaan|company|industri|industry|startup|korporasi|corporate|monopoli|bankrupt|bangkrut)\b/i, weight: 4.5, signal: "bisnis/industri" },
    { pattern: /\b(kebijakan|policy|ketimpangan|inequality|kemiskinan|poverty|demografi|urbanisasi|globalisasi|budaya|culture|geopolitik)\b/i, weight: 4, signal: "kebijakan/demografi" },
  ],
  Psychology: [
    { pattern: /\b(psikologi|psychology|psychological|kesehatan mental|mental health)\b/i, weight: 6.5, signal: "psikologi/mental" },
    { pattern: /\b(kognitif|cognitive|bias|perilaku|behavior|behaviour|otak|brain|pikiran|mind|bawah sadar|subconscious)\b/i, weight: 5, signal: "kognisi/perilaku" },
    { pattern: /\b(emosi|emotion|motivasi|motivation|kebiasaan|habit|stres|stress|kecemasan|anxiety|burnout|dopamin|dopamine)\b/i, weight: 4.5, signal: "emosi/kebiasaan" },
    { pattern: /\b(memori|memory|pengambilan keputusan|decision making|manipulasi|empati|empathy|kepribadian|personality|efek psikologis|placebo)\b/i, weight: 4.5, signal: "pola pikir/memori" },
  ],
  Education: [
    { pattern: /\b(edukasi|education|pendidikan|belajar|learning|cara belajar|study)\b/i, weight: 5.5, signal: "edukasi/belajar" },
    { pattern: /\b(tips?|panduan|guide|tutorial|langkah mudah|pemula|beginner|dasar|basic|pengantar|introduction)\b/i, weight: 4.5, signal: "panduan/pemula" },
    { pattern: /\b(kurikulum|curriculum|sekolah|school|literasi|literacy|metode belajar|keterampilan|skill|produktivitas|productivity)\b/i, weight: 4.5, signal: "metode/keterampilan" },
  ],
};

const STYLE_SIGNAL_RULES: Readonly<
  Record<InformationalPresentationStyle, readonly KeywordRule[]>
> = {
  documentary: [
    { pattern: /\b(dokumenter|documentary|arsip|archive|potret|liputan|dampak global|fenomena)\b/i, weight: 6, signal: "dokumenter" },
    { pattern: /\b(perang|war|peradaban|civilization|alam liar|wildlife|samudra|ocean|gunung|volcano|geopolitik)\b/i, weight: 3.5, signal: "skala dokumenter" },
  ],
  explainer: [
    { pattern: /\b(bagaimana|how does|how to|cara kerja|mengapa|why does|apa itu|what is|penjelasan|explainer|mekanisme|konsep|dasar|tips?|panduan|tutorial)\b/i, weight: 5.5, signal: "penjelasan/cara kerja" },
  ],
  storytelling: [
    { pattern: /\b(kisah|cerita|story|storytelling|perjalanan|journey|biografi|biography|perjuangan|kehidupan|tokoh|di balik layar)\b/i, weight: 5.5, signal: "narasi/kisah nyata" },
  ],
  investigative: [
    { pattern: /\b(investigasi|investigative|misteri|mystery|rahasia|secret|skandal|scandal|konspirasi|fakta tersembunyi|membongkar|kejanggalan|penipuan|fraud|manipulasi|kebenaran di balik)\b/i, weight: 6.5, signal: "investigasi/fakta tersembunyi" },
  ],
  timeline: [
    { pattern: /\b(perkembangan|evolusi|evolution|kronologi|timeline|dari masa ke masa|era ke era|tahun ke tahun|sejarah panjang|asal[\s-]usul|tahap demi tahap)\b/i, weight: 6, signal: "kronologi/perkembangan" },
  ],
  case_study: [
    { pattern: /\b(studi kasus|case study|analisis kasus|pelajaran dari|lesson from|kegagalan|failure|keruntuhan|collapse|bangkrut|bankrupt|tragedi|bencana|krisis|chernobyl|fukushima|titanic|enron|nokia|kodak|boeing)\b/i, weight: 6, signal: "studi kasus/analisis sebab-akibat" },
  ],
};

/**
 * Deterministic $0.00 AI Topic Analyzer for Informational Content (`Auto — Direkomendasikan AI`).
 *
 * Analyzes title + idea prompt to recommend:
 *   - 1 primary category (core research focus)
 *   - 0..2 supporting categories (context enrichment without shifting primary focus)
 *   - 1 primary presentation style (narrative structure)
 *   - 0..1 supporting presentation style (delivery enrichment)
 *   - Clear bilingual rationale explaining WHY these selections fit the topic.
 *
 * Owner ALWAYS retains full control to override any field before production.
 */
export function recommendInformationalSelection(input: {
  title?: string | null;
  ideaPrompt?: string | null;
  language?: "id" | "en";
}): InformationalRecommendation {
  const combined = `${input.title ?? ""} ${input.ideaPrompt ?? ""}`.trim();
  const matchedSignals: string[] = [];

  // Score all 8 categories
  const categoryScores = new Map<InformationalCategory, number>();
  for (const cat of INFORMATIONAL_CATEGORIES) {
    let score = 0;
    for (const rule of CATEGORY_SIGNAL_RULES[cat]) {
      if (rule.pattern.test(combined)) {
        score += rule.weight;
        if (!matchedSignals.includes(rule.signal)) {
          matchedSignals.push(rule.signal);
        }
      }
    }
    categoryScores.set(cat, score);
  }

  // Contextual tie-breaking boost:
  // When topic explicitly focuses on historical evolution/development ("perkembangan", "sejarah", "evolusi", "origins")
  // of a scientific/technological subject (e.g., "perkembangan teknologi nuklir"),
  // History leads the primary research focus while Science & Technology enrich as supporting categories.
  const hasChronologicalDevelopmentLead =
    /\b(perkembangan|sejarah|history|evolusi|evolution|asal[\s-]usul|origins?|dari masa ke masa)\b/i.test(
      combined
    );
  if (hasChronologicalDevelopmentLead) {
    const historyScore = categoryScores.get("History") ?? 0;
    const maxNonHistory = Math.max(
      ...INFORMATIONAL_CATEGORIES.filter((c) => c !== "History").map(
        (c) => categoryScores.get(c) ?? 0
      )
    );
    if (historyScore > 0 && historyScore <= maxNonHistory) {
      categoryScores.set("History", maxNonHistory + 1.5);
    }
  }

  // Rank categories deterministically (tie-break by canonical order)
  const rankedCategories = [...INFORMATIONAL_CATEGORIES].sort((a, b) => {
    const diff = (categoryScores.get(b) ?? 0) - (categoryScores.get(a) ?? 0);
    if (diff !== 0) return diff;
    return INFORMATIONAL_CATEGORIES.indexOf(a) - INFORMATIONAL_CATEGORIES.indexOf(b);
  });

  const topCatScore = categoryScores.get(rankedCategories[0]!) ?? 0;
  const primaryCategory: InformationalCategory =
    topCatScore > 0 ? rankedCategories[0]! : "Education";

  const supportingCategories: InformationalCategory[] =
    topCatScore > 0
      ? rankedCategories
          .slice(1)
          .filter((cat) => (categoryScores.get(cat) ?? 0) >= 3)
          .slice(0, MAX_SUPPORTING_INFORMATIONAL_CATEGORIES)
          .sort(
            (a, b) =>
              INFORMATIONAL_CATEGORIES.indexOf(a) - INFORMATIONAL_CATEGORIES.indexOf(b)
          )
      : [];

  // Score all 6 presentation styles
  const styleScores = new Map<InformationalPresentationStyle, number>();
  for (const st of INFORMATIONAL_PRESENTATION_STYLES) {
    let score = 0;
    for (const rule of STYLE_SIGNAL_RULES[st.id]) {
      if (rule.pattern.test(combined)) {
        score += rule.weight;
        if (!matchedSignals.includes(rule.signal)) {
          matchedSignals.push(rule.signal);
        }
      }
    }
    styleScores.set(st.id, score);
  }

  // Category-informed subtle baseline prior so even concise topics get a natural narrative structure
  const categoryStylePrior: Record<
    InformationalCategory,
    { primary: InformationalPresentationStyle; supporting: InformationalPresentationStyle | null }
  > = {
    History: { primary: "timeline", supporting: "documentary" },
    Science: { primary: "explainer", supporting: "documentary" },
    Technology: { primary: "explainer", supporting: "case_study" },
    Biography: { primary: "storytelling", supporting: "timeline" },
    "Geography & Nature": { primary: "documentary", supporting: "explainer" },
    "Economics & Society": { primary: "case_study", supporting: "explainer" },
    Psychology: { primary: "explainer", supporting: "storytelling" },
    Education: { primary: "explainer", supporting: null },
  };

  const prior = categoryStylePrior[primaryCategory];
  styleScores.set(prior.primary, (styleScores.get(prior.primary) ?? 0) + 1.5);
  if (prior.supporting) {
    styleScores.set(prior.supporting, (styleScores.get(prior.supporting) ?? 0) + 0.75);
  }

  const allStyleIds = INFORMATIONAL_PRESENTATION_STYLES.map((s) => s.id);
  const rankedStyles = [...allStyleIds].sort((a, b) => {
    const diff = (styleScores.get(b) ?? 0) - (styleScores.get(a) ?? 0);
    if (diff !== 0) return diff;
    return allStyleIds.indexOf(a) - allStyleIds.indexOf(b);
  });

  const primaryPresentationStyle = rankedStyles[0]!;
  const secondStyle = rankedStyles[1]!;
  const secondStyleScore = styleScores.get(secondStyle) ?? 0;
  const qualifiesForSupportingStyle =
    secondStyle !== primaryPresentationStyle &&
    (secondStyleScore >= 1.5 ||
      (supportingCategories.length > 0 &&
        prior.supporting !== null &&
        secondStyle === prior.supporting &&
        secondStyleScore >= 0.75));
  const supportingPresentationStyle: InformationalPresentationStyle | null =
    topCatScore > 0 && qualifiesForSupportingStyle ? secondStyle : null;

  const confidence: "high" | "medium" = topCatScore >= 5 ? "high" : "medium";

  const supportingCatTextId =
    supportingCategories.length > 0
      ? ` didukung konteks ${supportingCategories.join(" & ")} tanpa menggeser fokus utama`
      : " tanpa kategori pendukung tambahan agar fokus tetap tunggal";
  const supportingCatTextEn =
    supportingCategories.length > 0
      ? ` enriched by ${supportingCategories.join(" & ")} context without shifting the primary focus`
      : " with no extra supporting category to keep research tightly focused";

  const supportingStyleTextId = supportingPresentationStyle
    ? ` dan diperkaya pendekatan ${getPresentationStyleLabel(supportingPresentationStyle, "id")}`
    : "";
  const supportingStyleTextEn = supportingPresentationStyle
    ? ` enriched by a ${getPresentationStyleLabel(supportingPresentationStyle, "en")} touch`
    : "";

  const signalSummary =
    matchedSignals.length > 0
      ? matchedSignals.slice(0, 4).join(", ")
      : "topik umum / belum detail";

  const rationale = {
    id:
      topCatScore > 0
        ? `Berdasarkan analisis topik (${signalSummary}), fokus riset paling tepat ditempatkan pada ${primaryCategory}${supportingCatTextId}. Struktur narasi utama menggunakan ${getPresentationStyleLabel(primaryPresentationStyle, "id")}${supportingStyleTextId}. Anda bebas mengubah seluruh rekomendasi ini sebelum produksi.`
        : `Topik masih singkat sehingga AI menyarankan baseline aman: kategori utama ${primaryCategory} dengan gaya ${getPresentationStyleLabel(primaryPresentationStyle, "id")}. Tambahkan detail judul/ide untuk rekomendasi yang lebih spesifik, atau sesuaikan manual kapan saja.`,
    en:
      topCatScore > 0
        ? `Based on topic signals (${signalSummary}), primary research focus is anchored in ${primaryCategory}${supportingCatTextEn}. Primary narrative structure uses ${getPresentationStyleLabel(primaryPresentationStyle, "en")}${supportingStyleTextEn}. You may override any part of this recommendation before production.`
        : `The topic brief is still concise, so AI suggests a safe baseline: primary category ${primaryCategory} with ${getPresentationStyleLabel(primaryPresentationStyle, "en")} style. Add more topic detail for sharper analysis or override manually at any time.`,
  };

  return {
    primaryCategory,
    supportingCategories,
    primaryPresentationStyle,
    supportingPresentationStyle,
    rationale,
    confidence,
    matchedSignals: matchedSignals.slice(0, 6),
    engine: "deterministic_topic_analyzer",
  };
}

/**
 * Checks whether the active category/style selection differs from the AI recommendation.
 */
export function hasOwnerOverriddenRecommendation(
  selection: Pick<
    InformationalContentSelection,
    | "primaryCategory"
    | "supportingCategories"
    | "primaryPresentationStyle"
    | "supportingPresentationStyle"
  >,
  rec: InformationalRecommendation | null | undefined
): boolean {
  if (!rec) return false;
  if (selection.primaryCategory !== rec.primaryCategory) return true;
  if (selection.primaryPresentationStyle !== rec.primaryPresentationStyle) return true;
  if (
    (selection.supportingPresentationStyle ?? null) !==
    (rec.supportingPresentationStyle ?? null)
  ) {
    return true;
  }
  const a = [...selection.supportingCategories].sort().join("|");
  const b = [...rec.supportingCategories].sort().join("|");
  return a !== b;
}

/**
 * Builds a complete, validated `InformationalContentSelection` from Auto mode recommendation.
 */
export function buildAutoInformationalSelection(input: {
  title?: string | null;
  ideaPrompt?: string | null;
  language?: "id" | "en";
}): InformationalContentSelection {
  const rec = recommendInformationalSelection(input);
  return {
    selectionMode: "auto",
    primaryCategory: rec.primaryCategory,
    supportingCategories: [...rec.supportingCategories],
    primaryPresentationStyle: rec.primaryPresentationStyle,
    supportingPresentationStyle: rec.supportingPresentationStyle,
    aiRecommendation: rec,
    ownerOverridden: false,
  };
}

/**
 * Normalizes and hydrates `InformationalContentSelection` from new OR legacy project rows
 * (`projects.packaging` JSONB + legacy `informationalCategory`, `presentationStyle`, and `genres`).
 *
 * Guarantees:
 *   - Returns `null` for Entertainment projects (Entertainment genres remain untouched).
 *   - Legacy Informational projects without `packaging.informationalSelection` seamlessly read
 *     with valid `primaryCategory`, `supportingCategories`, and `primaryPresentationStyle`.
 */
export function resolveInformationalSelectionFromRecord(input: {
  contentType: "entertainment" | "informational";
  packaging?: Record<string, unknown> | null;
  informationalCategory?: string | null;
  presentationStyle?: string | null;
  genres?: readonly string[] | null;
}): InformationalContentSelection | null {
  if (input.contentType !== "informational") {
    return null;
  }

  const pkg = input.packaging ?? {};
  const rawObj =
    pkg.informationalSelection &&
    typeof pkg.informationalSelection === "object" &&
    !Array.isArray(pkg.informationalSelection)
      ? (pkg.informationalSelection as Record<string, unknown>)
      : null;

  if (rawObj) {
    const primaryCat =
      normalizeInformationalCategory(rawObj.primaryCategory) ??
      normalizeInformationalCategory(input.informationalCategory ?? pkg.informationalCategory) ??
      "Education";

    const rawSupportingCats = Array.isArray(rawObj.supportingCategories)
      ? rawObj.supportingCategories
      : [];
    const supportingCategories: InformationalCategory[] = [];
    for (const item of rawSupportingCats) {
      const norm = normalizeInformationalCategory(item);
      if (
        norm &&
        norm !== primaryCat &&
        !supportingCategories.includes(norm) &&
        supportingCategories.length < MAX_SUPPORTING_INFORMATIONAL_CATEGORIES
      ) {
        supportingCategories.push(norm);
      }
    }

    const primaryPresentationStyle: InformationalPresentationStyle =
      isInformationalPresentationStyle(rawObj.primaryPresentationStyle)
        ? rawObj.primaryPresentationStyle
        : isInformationalPresentationStyle(input.presentationStyle ?? pkg.presentationStyle)
          ? ((input.presentationStyle ?? pkg.presentationStyle) as InformationalPresentationStyle)
          : "explainer";

    const supportingPresentationStyle: InformationalPresentationStyle | null =
      isInformationalPresentationStyle(rawObj.supportingPresentationStyle) &&
      rawObj.supportingPresentationStyle !== primaryPresentationStyle
        ? rawObj.supportingPresentationStyle
        : null;

    const rawRec =
      rawObj.aiRecommendation &&
      typeof rawObj.aiRecommendation === "object" &&
      !Array.isArray(rawObj.aiRecommendation)
        ? (rawObj.aiRecommendation as Record<string, unknown>)
        : null;

    let aiRecommendation: InformationalRecommendation | null = null;
    if (
      rawRec &&
      isInformationalCategory(rawRec.primaryCategory) &&
      isInformationalPresentationStyle(rawRec.primaryPresentationStyle)
    ) {
      const recPrimaryCat = rawRec.primaryCategory;
      const recSupportingCats = Array.isArray(rawRec.supportingCategories)
        ? rawRec.supportingCategories
            .filter(
              (c): c is InformationalCategory =>
                isInformationalCategory(c) && c !== recPrimaryCat
            )
            .slice(0, MAX_SUPPORTING_INFORMATIONAL_CATEGORIES)
        : [];
      const recSupportingStyle =
        isInformationalPresentationStyle(rawRec.supportingPresentationStyle) &&
        rawRec.supportingPresentationStyle !== rawRec.primaryPresentationStyle
          ? rawRec.supportingPresentationStyle
          : null;
      const recRat =
        rawRec.rationale && typeof rawRec.rationale === "object"
          ? (rawRec.rationale as Record<string, unknown>)
          : {};
      aiRecommendation = {
        primaryCategory: recPrimaryCat,
        supportingCategories: [...new Set(recSupportingCats)],
        primaryPresentationStyle: rawRec.primaryPresentationStyle,
        supportingPresentationStyle: recSupportingStyle,
        rationale: {
          id: typeof recRat.id === "string" && recRat.id.trim() ? recRat.id.trim() : "Rekomendasi AI tersimpan.",
          en: typeof recRat.en === "string" && recRat.en.trim() ? recRat.en.trim() : "Saved AI recommendation.",
        },
        confidence: rawRec.confidence === "high" ? "high" : "medium",
        matchedSignals: Array.isArray(rawRec.matchedSignals)
          ? rawRec.matchedSignals.map(String).slice(0, 6)
          : [],
        engine: "deterministic_topic_analyzer",
      };
    }

    const selectionMode: InformationalSelectionMode =
      rawObj.selectionMode === "auto" && aiRecommendation ? "auto" : "manual";
    const ownerOverridden = Boolean(rawObj.ownerOverridden) ||
      hasOwnerOverriddenRecommendation(
        {
          primaryCategory: primaryCat,
          supportingCategories,
          primaryPresentationStyle,
          supportingPresentationStyle,
        },
        aiRecommendation
      );

    return {
      selectionMode,
      primaryCategory: primaryCat,
      supportingCategories,
      primaryPresentationStyle,
      supportingPresentationStyle,
      aiRecommendation,
      ownerOverridden,
    };
  }

  // Legacy project fallback: derive from legacy scalar `informationalCategory`, `presentationStyle`, & `genres`
  const genreMappedCats: InformationalCategory[] = [];
  for (const g of input.genres ?? []) {
    const norm = normalizeInformationalCategory(g);
    if (norm && !genreMappedCats.includes(norm)) {
      genreMappedCats.push(norm);
    }
  }

  const primaryCategory: InformationalCategory =
    normalizeInformationalCategory(input.informationalCategory ?? pkg.informationalCategory) ??
    genreMappedCats[0] ??
    "Education";

  const supportingCategories = genreMappedCats
    .filter((c) => c !== primaryCategory)
    .slice(0, MAX_SUPPORTING_INFORMATIONAL_CATEGORIES);

  const primaryPresentationStyle: InformationalPresentationStyle =
    isInformationalPresentationStyle(input.presentationStyle ?? pkg.presentationStyle)
      ? ((input.presentationStyle ?? pkg.presentationStyle) as InformationalPresentationStyle)
      : "explainer";

  return {
    selectionMode: "manual",
    primaryCategory,
    supportingCategories,
    primaryPresentationStyle,
    supportingPresentationStyle: null,
    aiRecommendation: null,
    ownerOverridden: false,
  };
}

/**
 * Formats an explicit AI prompt & production direction block carrying the owner's
 * finalized Informational Category & Presentation Style hierarchy into Research,
 * Story/Script, Cinematography, and Visual direction.
 */
export function buildInformationalDirectionPromptBlock(
  selection: InformationalContentSelection
): string {
  const catMeta = INFORMATIONAL_CATEGORY_METADATA[selection.primaryCategory];
  const primaryStyleMeta = PRESENTATION_STYLE_METADATA[selection.primaryPresentationStyle];
  const supportingStyleMeta = selection.supportingPresentationStyle
    ? PRESENTATION_STYLE_METADATA[selection.supportingPresentationStyle]
    : null;

  const lines: string[] = [
    `INFORMATIONAL CONTENT HIERARCHY (${selection.selectionMode === "auto" ? (selection.ownerOverridden ? "Auto AI + Owner Override" : "Auto — AI Recommended") : "Manual Owner Selection"}):`,
    `- PRIMARY RESEARCH CATEGORY (CORE FOCUS): ${selection.primaryCategory} — ${catMeta.researchFocus.en}`,
    selection.supportingCategories.length > 0
      ? `- SUPPORTING CONTEXT CATEGORIES (MAX 2 — ENRICH ONLY, DO NOT SHIFT PRIMARY FOCUS): ${selection.supportingCategories.join(", ")}. Use these strictly as contextual enrichment supporting the ${selection.primaryCategory} primary angle.`
      : `- SUPPORTING CONTEXT CATEGORIES: None (keep research strictly anchored on ${selection.primaryCategory}).`,
    `- PRIMARY PRESENTATION STYLE (NARRATIVE STRUCTURE): ${primaryStyleMeta.label.en} (${selection.primaryPresentationStyle}) — ${primaryStyleMeta.narrativeStructure.en}`,
    supportingStyleMeta
      ? `- SUPPORTING PRESENTATION STYLE (DELIVERY ENRICHMENT ONLY): ${supportingStyleMeta.label.en} (${supportingStyleMeta.id}) — blend its delivery texture subtly without replacing the primary ${primaryStyleMeta.label.en} structure.`
      : `- SUPPORTING PRESENTATION STYLE: None (maintain pure ${primaryStyleMeta.label.en} structure).`,
    `- CINEMATOGRAPHY & PACING CUE: ${primaryStyleMeta.cinematographyCues.pacingRhythm} Camera guidance: ${primaryStyleMeta.cinematographyCues.cameraDirective}`,
  ];

  return lines.join("\n");
}
