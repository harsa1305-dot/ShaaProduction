import type { InformationalContentSelection } from "@/lib/creative/informational-selection";
import type { ProductionAspectRatio } from "./types";

/**
 * SHAA Productions — Category-Aware Anime Visual Profile Architecture.
 *
 * Pure zero-Zod module safe for both Client Components and Server/Worker modules.
 * Defines two distinct original SHAA Productions 2D TV anime visual treatments:
 *
 *   - Profile A (`informational_anime`): Sharp, high-contrast, dramatic cinematic 2D anime
 *     (Attack on Titan / Wit Studio-inspired) with 3 intensity levels:
 *     `soft_informative`, `cinematic_informative`, `dramatic_informative`.
 *   - Profile B (`entertainment_anime`): Refined Cinematic Painterly 2D anime
 *     (Violet Evergarden-inspired: detailed clean 2D anime characters, painterly watercolor-like
 *     environments, natural cinematic lighting, atmospheric depth, refined color grading)
 *     with 3 canonical intensity levels (`soft_painterly`, `cinematic_painterly`, `expressive_painterly`),
 *     8 refined palettes, and 100% backward-compatible legacy normalization
 *     (`soft_storybook` -> `soft_painterly`, `classic_storybook` -> `cinematic_painterly`,
 *     `expressive_storybook` -> `expressive_painterly`, `gentle_emotional` -> `emotional_evening`).
 *
 * Never copies copyrighted characters, frames, or artwork. Every compositing stage is
 * independently controllable via `CompositingEffectFlags` with safe anti-artifact bounds.
 */

export type VisualProfileId = "informational_anime" | "entertainment_anime";

export type InformationalIntensityId =
  | "soft_informative"
  | "cinematic_informative"
  | "dramatic_informative";

export type EntertainmentIntensityId =
  | "soft_painterly"
  | "cinematic_painterly"
  | "expressive_painterly";

export type LegacyEntertainmentIntensityId =
  | "soft_storybook"
  | "classic_storybook"
  | "expressive_storybook";

export type VisualIntensityId = InformationalIntensityId | EntertainmentIntensityId;
export type VisualIntensityOrLegacyId = VisualIntensityId | LegacyEntertainmentIntensityId;

export type EntertainmentPaletteId =
  | "warm_daylight"
  | "soft_sunset"
  | "indoor_warm"
  | "cool_daylight"
  | "rainy_atmosphere"
  | "emotional_evening"
  | "night_fantasy"
  | "comedic_bright";

export type LegacyEntertainmentPaletteId = "gentle_emotional";
export type EntertainmentPaletteOrLegacyId =
  | EntertainmentPaletteId
  | LegacyEntertainmentPaletteId;

export const LEGACY_ENTERTAINMENT_INTENSITY_MAP: Readonly<
  Record<LegacyEntertainmentIntensityId, EntertainmentIntensityId>
> = {
  soft_storybook: "soft_painterly",
  classic_storybook: "cinematic_painterly",
  expressive_storybook: "expressive_painterly",
};

export const LEGACY_ENTERTAINMENT_PALETTE_MAP: Readonly<
  Record<LegacyEntertainmentPaletteId, EntertainmentPaletteId>
> = {
  gentle_emotional: "emotional_evening",
};

export type PaperTextureBlendMode = "softlight" | "multiply" | "overlay";
export type PaperTextureCadence = "static" | "held_6fps";

export interface CompositingEffectFlags {
  /** Master compositing toggle (when false, FFmpeg runs clean pass-through scale/subtitles/branding only). */
  enabled: boolean;
  /** Profile A/B color grading (`eq`, `colorbalance`, `curves`). */
  colorGrading: boolean;
  /** Profile A dark ink controlled Sobel edge enhancement (20–40% multiply, pre-smoothed to avoid halos). */
  edgeEnhancement: boolean;
  /** Profile A/B luminance-thresholded Gaussian blur highlight bloom / rim light (Screen blend, anti-clipping). */
  bloomRimLight: boolean;
  /** Profile A/B subtle aspect-ratio-aware peripheral vignette. */
  vignette: boolean;
  /** Profile A/B subtle temporally consistent fine animated film grain. */
  filmGrain: boolean;
  /** Optional reusable subtle paper texture overlay (OFF by default in Cinematic Painterly Profile B). */
  paperTexture: boolean;
  /** Profile B subtle Orton atmospheric soft diffusion (`gblur` + Soft Light 8–18%, preserves crisp character faces). */
  softDiffusion: boolean;
  /** Optional lifted black-point floor with warm shadow tint (OFF by default in Cinematic Painterly Profile B). */
  liftedBlacks: boolean;
  /** Optional warm dark-brown/maroon colored lineart tint (OFF by default in Cinematic Painterly Profile B). */
  coloredLineart: boolean;
}

export interface VisualPresetParameters {
  /** Color grading (`eq` + `colorbalance`). */
  contrast: number;
  saturation: number;
  gamma: number;
  brightness: number;
  shadowTintRgb: readonly [number, number, number];
  midtoneTintRgb: readonly [number, number, number];
  highlightTintRgb: readonly [number, number, number];
  /** Profile A edge enhancement (`sobel` + `multiply`). */
  edgeOpacity: number;
  edgeThreshold: number;
  edgePreBlurSigma: number;
  /** Profile A bloom / rim light (`lutrgb` threshold + `gblur` + `screen`). */
  bloomThreshold: number;
  bloomSigma: number;
  bloomOpacity: number;
  /** Profile A vignette (`PI / divisor`; larger divisor = subtler darkening). */
  vignetteAngleDivisor16x9: number;
  vignetteAngleDivisor9x16: number;
  /** Profile A animated fine grain (`noise=alls=...`). */
  grainStrength: number;
  /** Profile B paper/watercolor texture overlay. */
  paperTextureOpacity: number;
  paperTextureBlendMode: PaperTextureBlendMode;
  paperTextureCadence: PaperTextureCadence;
  paperTextureVariantIndex: 0 | 1 | 2 | 3;
  /** Profile B Orton soft diffusion (`gblur` + `softlight`). */
  diffusionSigma: number;
  diffusionOpacity: number;
  /** Profile B black-point lift floor in normalized [0..0.08] range. */
  blackLiftFloor: number;
  /** Profile B warm dark-brown/maroon lineart RGB floor & opacity. */
  coloredLineartRgb: readonly [number, number, number];
  coloredLineartOpacity: number;
}

export interface VisualProfilePresetSpec {
  id: VisualIntensityId;
  profile: VisualProfileId;
  label: { id: string; en: string };
  summary: { id: string; en: string };
  recommendedTopics: { id: string; en: string };
  defaultFlags: CompositingEffectFlags;
  params: VisualPresetParameters;
  promptStyleDirective: string;
}

export interface EntertainmentPaletteSpec {
  id: EntertainmentPaletteId;
  label: { id: string; en: string };
  shadowTintRgb: readonly [number, number, number];
  midtoneTintRgb: readonly [number, number, number];
  highlightTintRgb: readonly [number, number, number];
  saturationDelta: number;
  brightnessDelta: number;
  promptLightingNote: string;
}

export const ENTERTAINMENT_PALETTES: Readonly<
  Record<EntertainmentPaletteId, EntertainmentPaletteSpec>
> = {
  warm_daylight: {
    id: "warm_daylight",
    label: { id: "Siang Hangat (Warm Daylight)", en: "Warm Daylight" },
    shadowTintRgb: [-0.008, 0.004, 0.012],
    midtoneTintRgb: [0.01, 0.006, -0.006],
    highlightTintRgb: [0.022, 0.014, -0.012],
    saturationDelta: 0.01,
    brightnessDelta: 0.008,
    promptLightingNote:
      "Natural golden daylight, warm sunlit highlights, balanced natural skin tones, lush painterly greenery and luminous atmospheric sky.",
  },
  soft_sunset: {
    id: "soft_sunset",
    label: { id: "Senja Keemasan (Soft Sunset)", en: "Soft Sunset" },
    shadowTintRgb: [0.012, -0.006, 0.022],
    midtoneTintRgb: [0.028, 0.008, -0.018],
    highlightTintRgb: [0.042, 0.018, -0.024],
    saturationDelta: 0.02,
    brightnessDelta: 0.0,
    promptLightingNote:
      "Golden-hour cinematic sunset illumination, warm amber-gold highlights reflecting off hair and fabric, gentle cool-violet shadow transitions.",
  },
  indoor_warm: {
    id: "indoor_warm",
    label: { id: "Interior Hangat (Indoor Warm)", en: "Indoor Warm Lighting" },
    shadowTintRgb: [0.014, 0.004, -0.008],
    midtoneTintRgb: [0.02, 0.01, -0.014],
    highlightTintRgb: [0.032, 0.018, -0.018],
    saturationDelta: 0.0,
    brightnessDelta: 0.004,
    promptLightingNote:
      "Warm natural window illumination and soft interior practical lighting, delicate sunlit dust motes, natural soft shadow falloff preserving clean facial clarity.",
  },
  cool_daylight: {
    id: "cool_daylight",
    label: { id: "Siang Sejuk (Cool Daylight)", en: "Cool Daylight" },
    shadowTintRgb: [-0.018, 0.004, 0.026],
    midtoneTintRgb: [-0.008, 0.004, 0.014],
    highlightTintRgb: [0.004, 0.008, 0.016],
    saturationDelta: -0.01,
    brightnessDelta: 0.005,
    promptLightingNote:
      "Crisp soft blue morning/coastal daylight, balanced neutral natural skin tones, clean airy painterly skies and refined environmental clarity.",
  },
  rainy_atmosphere: {
    id: "rainy_atmosphere",
    label: { id: "Atmosfer Hujan (Rainy Atmosphere)", en: "Rainy Atmosphere" },
    shadowTintRgb: [-0.024, 0.004, 0.034],
    midtoneTintRgb: [-0.014, 0.002, 0.022],
    highlightTintRgb: [0.004, 0.01, 0.024],
    saturationDelta: -0.03,
    brightnessDelta: -0.008,
    promptLightingNote:
      "Cool gray-blue overcast rainy atmosphere, glistening reflective wet streets/windows, delicate painterly raindrop sheen and soft bounced highlights.",
  },
  emotional_evening: {
    id: "emotional_evening",
    label: { id: "Sore Emosional (Emotional Evening)", en: "Emotional Evening" },
    shadowTintRgb: [0.006, -0.008, 0.032],
    midtoneTintRgb: [0.016, 0.002, 0.008],
    highlightTintRgb: [0.034, 0.016, -0.01],
    saturationDelta: -0.015,
    brightnessDelta: -0.004,
    promptLightingNote:
      "Warm fading evening sunlight meeting gentle violet-gold twilight, expressive emotional atmosphere, delicate rim highlights on hair and eyes.",
  },
  night_fantasy: {
    id: "night_fantasy",
    label: { id: "Malam Sinematik (Night Fantasy)", en: "Night Fantasy" },
    shadowTintRgb: [-0.02, -0.006, 0.042],
    midtoneTintRgb: [-0.012, -0.002, 0.026],
    highlightTintRgb: [0.026, 0.016, 0.004],
    saturationDelta: 0.01,
    brightnessDelta: -0.014,
    promptLightingNote:
      "Controlled deep indigo-blue night atmosphere illuminated by warm lantern/moonlight practical lights, elegant specular highlights, clean shadow detail.",
  },
  comedic_bright: {
    id: "comedic_bright",
    label: { id: "Cerah Ceria (Comedic Bright)", en: "Comedic Bright" },
    shadowTintRgb: [-0.002, 0.006, 0.01],
    midtoneTintRgb: [0.01, 0.012, -0.004],
    highlightTintRgb: [0.02, 0.02, -0.004],
    saturationDelta: 0.04,
    brightnessDelta: 0.012,
    promptLightingNote:
      "Clear bright luminous daylight with vibrant lively colors, crisp character expression readability, and clean painterly environmental depth.",
  },
} as const;

export const VISUAL_PROFILE_PRESETS: Readonly<
  Record<VisualIntensityId, VisualProfilePresetSpec>
> = {
  // =========================================================================
  // PROFILE A — INFORMATIONAL ANIME (3 INTENSITY LEVELS)
  // =========================================================================
  soft_informative: {
    id: "soft_informative",
    profile: "informational_anime",
    label: {
      id: "Soft Informative (Ringan & Jernih)",
      en: "Soft Informative (Clean & Light)",
    },
    summary: {
      id: "Kontras ringan, grain minimal, vignette sangat halus, bloom terkendali — cocok untuk tips harian & edukasi dasar.",
      en: "Light contrast, minimal grain, subtle vignette, restrained bloom — ideal for daily tips and foundational education.",
    },
    recommendedTopics: {
      id: "Tips harian, edukasi ringan, pengantar konsep dasar",
      en: "Daily tips, basic education, lightweight explainers",
    },
    defaultFlags: {
      enabled: true,
      colorGrading: true,
      edgeEnhancement: false,
      bloomRimLight: true,
      vignette: true,
      filmGrain: true,
      paperTexture: false,
      softDiffusion: false,
      liftedBlacks: false,
      coloredLineart: false,
    },
    params: {
      contrast: 1.04,
      saturation: 0.96,
      gamma: 1.0,
      brightness: 0.0,
      shadowTintRgb: [-0.02, 0.0, 0.03],
      midtoneTintRgb: [0.0, 0.0, 0.01],
      highlightTintRgb: [0.01, 0.01, -0.01],
      edgeOpacity: 0.2,
      edgeThreshold: 56,
      edgePreBlurSigma: 0.7,
      bloomThreshold: 210,
      bloomSigma: 10,
      bloomOpacity: 0.1,
      vignetteAngleDivisor16x9: 7.5,
      vignetteAngleDivisor9x16: 9.5,
      grainStrength: 4,
      paperTextureOpacity: 0,
      paperTextureBlendMode: "softlight",
      paperTextureCadence: "static",
      paperTextureVariantIndex: 0,
      diffusionSigma: 0,
      diffusionOpacity: 0,
      blackLiftFloor: 0,
      coloredLineartRgb: [40, 32, 32],
      coloredLineartOpacity: 0,
    },
    promptStyleDirective:
      "Original SHAA Productions Soft Informative 2D TV anime aesthetic (Attack on Titan / Wit Studio-inspired artistic craft — inspiration only, NEVER copy original characters, scenes, or assets): razor-crisp dark ink lineart with clean weight variation, structured anime cel shading, balanced dramatic atmospheric clarity, cool slate shadow separation, intentional cinematic framing, and lively character acting — keeping lighting restrained for light educational topics without exaggerated combat drama.",
  },
  cinematic_informative: {
    id: "cinematic_informative",
    profile: "informational_anime",
    label: {
      id: "Cinematic Informative (Tajam & Atmosferis)",
      en: "Cinematic Informative (Sharp & Atmospheric)",
    },
    summary: {
      id: "Kontras tajam sinematik, penguatan lineart Sobel moderat, rim-light terkendali, bayangan slate-teal — cocok untuk sains, teknologi, biografi.",
      en: "Cinematic contrast, moderate controlled Sobel lineart enhancement, directional rim light, slate-teal shadows — ideal for science, tech, and biographies.",
    },
    recommendedTopics: {
      id: "Sains, teknologi, biografi, ekonomi & sosial, psikologi, storytelling edukatif",
      en: "Science, technology, biographies, economics/society, psychology, educational storytelling",
    },
    defaultFlags: {
      enabled: true,
      colorGrading: true,
      edgeEnhancement: true,
      bloomRimLight: true,
      vignette: true,
      filmGrain: true,
      paperTexture: false,
      softDiffusion: false,
      liftedBlacks: false,
      coloredLineart: false,
    },
    params: {
      contrast: 1.09,
      saturation: 0.91,
      gamma: 0.98,
      brightness: -0.005,
      shadowTintRgb: [-0.04, 0.01, 0.06],
      midtoneTintRgb: [-0.01, 0.0, 0.02],
      highlightTintRgb: [0.02, 0.01, -0.02],
      edgeOpacity: 0.24,
      edgeThreshold: 46,
      edgePreBlurSigma: 0.65,
      bloomThreshold: 195,
      bloomSigma: 12,
      bloomOpacity: 0.18,
      vignetteAngleDivisor16x9: 5.8,
      vignetteAngleDivisor9x16: 7.5,
      grainStrength: 7,
      paperTextureOpacity: 0,
      paperTextureBlendMode: "softlight",
      paperTextureCadence: "static",
      paperTextureVariantIndex: 0,
      diffusionSigma: 0,
      diffusionOpacity: 0,
      blackLiftFloor: 0,
      coloredLineartRgb: [36, 30, 32],
      coloredLineartOpacity: 0,
    },
    promptStyleDirective:
      "Original SHAA Productions Cinematic Informative 2D TV anime aesthetic (Attack on Titan / Wit Studio-inspired artistic direction — inspiration only, NEVER copy original characters, scenes, or assets): sharp bold varied dark ink linework, intense high-focus cel shading, dramatic directional key light and rim highlights, deep slate-blue atmospheric shadow contrast, sweeping cinematic angles, expressive determined acting, and vivid topic-grounded visual storytelling.",
  },
  dramatic_informative: {
    id: "dramatic_informative",
    profile: "informational_anime",
    label: {
      id: "Dramatic Informative (Kontras Tinggi & Intens)",
      en: "Dramatic Informative (High-Impact & Dramatic)",
    },
    summary: {
      id: "Pencahayaan sinematik dramatis, kontras kuat, penguatan lineart tegas, atmosfer mendalam — cocok untuk sejarah serius & investigasi.",
      en: "Dramatic cinematic lighting, strong contrast, firm lineart definition, deep atmosphere — ideal for serious history, investigations, and complex dossiers.",
    },
    recommendedTopics: {
      id: "Sejarah mendalam, investigasi, krisis ekonomi/sosial, dokumenter intens",
      en: "Historical deep dives, investigative dossiers, intense documentaries",
    },
    defaultFlags: {
      enabled: true,
      colorGrading: true,
      edgeEnhancement: true,
      bloomRimLight: true,
      vignette: true,
      filmGrain: true,
      paperTexture: false,
      softDiffusion: false,
      liftedBlacks: false,
      coloredLineart: false,
    },
    params: {
      contrast: 1.14,
      saturation: 0.86,
      gamma: 0.96,
      brightness: -0.01,
      shadowTintRgb: [-0.055, 0.015, 0.08],
      midtoneTintRgb: [-0.015, 0.005, 0.025],
      highlightTintRgb: [0.03, 0.015, -0.025],
      edgeOpacity: 0.32,
      edgeThreshold: 40,
      edgePreBlurSigma: 0.6,
      bloomThreshold: 185,
      bloomSigma: 14,
      bloomOpacity: 0.25,
      vignetteAngleDivisor16x9: 5.0,
      vignetteAngleDivisor9x16: 6.8,
      grainStrength: 10,
      paperTextureOpacity: 0,
      paperTextureBlendMode: "softlight",
      paperTextureCadence: "static",
      paperTextureVariantIndex: 0,
      diffusionSigma: 0,
      diffusionOpacity: 0,
      blackLiftFloor: 0,
      coloredLineartRgb: [30, 26, 28],
      coloredLineartOpacity: 0,
    },
    promptStyleDirective:
      "Original SHAA Productions Dramatic Informative 2D TV anime aesthetic (Attack on Titan / Wit Studio-inspired high-impact dramatic direction — inspiration only, NEVER copy original characters, scenes, or assets): bold heavy-and-fine dark ink linework, intense dramatic directional key and rim lighting, deep atmospheric shadows, monumental cinematic camera framing, palpable tension, and immersive historical/documentary anime visual storytelling while preserving crisp character faces.",
  },

  // =========================================================================
  // PROFILE B — ENTERTAINMENT ANIME (3 CINEMATIC PAINTERLY INTENSITY LEVELS)
  // Violet Evergarden-inspired refined 2D TV anime + painterly environments
  // =========================================================================
  soft_painterly: {
    id: "soft_painterly",
    profile: "entertainment_anime",
    label: {
      id: "Soft Painterly (Natural & Lembut)",
      en: "Soft Painterly (Natural & Gentle)",
    },
    summary: {
      id: "Cahaya alami lembut, latar painterly cat air halus, karakter 2D tajam bersih, bloom & difusi minimal, kontras nyaman — cocok untuk Slice of Life & Komedi ringan.",
      en: "Soft natural daylight, subtle painterly watercolor environments, crisp clean 2D characters, minimal bloom & diffusion, natural colors — ideal for Slice of Life & light comedy.",
    },
    recommendedTopics: {
      id: "Slice of Life, Komedi ringan, Fantasi tenang, cerita keseharian",
      en: "Slice of Life, light comedy, calm fantasy, everyday storytelling",
    },
    defaultFlags: {
      enabled: true,
      colorGrading: true,
      edgeEnhancement: false,
      bloomRimLight: true,
      vignette: false,
      filmGrain: true,
      paperTexture: false,
      softDiffusion: true,
      liftedBlacks: false,
      coloredLineart: false,
    },
    params: {
      contrast: 1.02,
      saturation: 1.0,
      gamma: 1.0,
      brightness: 0.005,
      shadowTintRgb: [-0.006, 0.004, 0.014],
      midtoneTintRgb: [0.006, 0.004, -0.004],
      highlightTintRgb: [0.014, 0.01, -0.008],
      edgeOpacity: 0,
      edgeThreshold: 54,
      edgePreBlurSigma: 0.7,
      bloomThreshold: 218,
      bloomSigma: 9,
      bloomOpacity: 0.07,
      vignetteAngleDivisor16x9: 8.5,
      vignetteAngleDivisor9x16: 10,
      grainStrength: 2,
      paperTextureOpacity: 0,
      paperTextureBlendMode: "softlight",
      paperTextureCadence: "static",
      paperTextureVariantIndex: 0,
      diffusionSigma: 3.5,
      diffusionOpacity: 0.09,
      blackLiftFloor: 0,
      coloredLineartRgb: [72, 46, 44],
      coloredLineartOpacity: 0,
    },
    promptStyleDirective:
      "Original SHAA Productions Soft Painterly 2D TV anime aesthetic (Violet Evergarden / Kyoto Animation-inspired artistic direction — inspiration only, NEVER copy original characters, scenes, or assets): refined detailed 2D anime characters with crisp delicate ink lineart, luminous expressive eyes, fluid hair-strand and cloth animation, and subtle emotional micro-expressions, set inside hand-painted painterly watercolor environments with soft natural daylight, harmonious colors, and graceful foreground-to-background depth (ZERO heavy global paper overlay).",
  },
  cinematic_painterly: {
    id: "cinematic_painterly",
    profile: "entertainment_anime",
    label: {
      id: "Cinematic Painterly (Standar Utama)",
      en: "Cinematic Painterly (Primary Default)",
    },
    summary: {
      id: "Identitas utama Entertainment: karakter 2D detail & ekspresif, latar cat air painterly kaya atmosfer, pencahayaan sinematik alami, bloom & difusi terkendali.",
      en: "Primary Entertainment identity: detailed expressive 2D anime characters, rich painterly watercolor environments, natural cinematic lighting, atmospheric depth, and controlled bloom.",
    },
    recommendedTopics: {
      id: "Fantasi, Petualangan, Drama, Misteri, cerita emosional",
      en: "Fantasy, Adventure, Drama, Mystery, emotional storytelling",
    },
    defaultFlags: {
      enabled: true,
      colorGrading: true,
      edgeEnhancement: false,
      bloomRimLight: true,
      vignette: true,
      filmGrain: true,
      paperTexture: false,
      softDiffusion: true,
      liftedBlacks: false,
      coloredLineart: false,
    },
    params: {
      contrast: 1.05,
      saturation: 0.99,
      gamma: 0.99,
      brightness: 0.0,
      shadowTintRgb: [-0.012, 0.004, 0.024],
      midtoneTintRgb: [0.008, 0.004, -0.004],
      highlightTintRgb: [0.022, 0.014, -0.012],
      edgeOpacity: 0,
      edgeThreshold: 50,
      edgePreBlurSigma: 0.65,
      bloomThreshold: 208,
      bloomSigma: 11,
      bloomOpacity: 0.12,
      vignetteAngleDivisor16x9: 7.4,
      vignetteAngleDivisor9x16: 9.0,
      grainStrength: 3,
      paperTextureOpacity: 0,
      paperTextureBlendMode: "softlight",
      paperTextureCadence: "static",
      paperTextureVariantIndex: 1,
      diffusionSigma: 4.2,
      diffusionOpacity: 0.13,
      blackLiftFloor: 0,
      coloredLineartRgb: [64, 40, 42],
      coloredLineartOpacity: 0,
    },
    promptStyleDirective:
      "Original SHAA Productions Cinematic Painterly 2D TV anime aesthetic (Violet Evergarden / Kyoto Animation-inspired cinematic craft — inspiration only, NEVER copy original characters, scenes, or assets): finely illustrated 2D anime characters with elegant clean ink contours, luminous emotional eyes, fluid natural blinking, delicate hand gestures, and flowing hair/clothing motion, seamlessly integrated into rich hand-painted painterly watercolor environments with intricate architectural/natural detail, atmospheric perspective, natural cinematic lighting, and harmonious color grading.",
  },
  expressive_painterly: {
    id: "expressive_painterly",
    profile: "entertainment_anime",
    label: {
      id: "Expressive Painterly (Emosional & Mendalam)",
      en: "Expressive Painterly (Emotional & Atmospheric)",
    },
    summary: {
      id: "Pencahayaan atmosferis lebih kuat, grading emosional kaya, kedalaman lingkungan menonjol, highlight terkendali — khusus drama emosional, pengungkapan & klimaks.",
      en: "Stronger atmospheric lighting, richer emotional color grading, pronounced environmental depth, controlled luminous highlights — tailored for emotional drama, revelations, and climactic moments.",
    },
    recommendedTopics: {
      id: "Drama emosional, pengungkapan penting, adegan fantasi dramatis, momen klimaks",
      en: "Emotional drama, key revelations, dramatic fantasy scenes, climactic story moments",
    },
    defaultFlags: {
      enabled: true,
      colorGrading: true,
      edgeEnhancement: false,
      bloomRimLight: true,
      vignette: true,
      filmGrain: true,
      paperTexture: false,
      softDiffusion: true,
      liftedBlacks: false,
      coloredLineart: false,
    },
    params: {
      contrast: 1.09,
      saturation: 1.03,
      gamma: 0.98,
      brightness: -0.005,
      shadowTintRgb: [-0.018, 0.0, 0.036],
      midtoneTintRgb: [0.012, 0.004, 0.004],
      highlightTintRgb: [0.03, 0.018, -0.014],
      edgeOpacity: 0,
      edgeThreshold: 46,
      edgePreBlurSigma: 0.6,
      bloomThreshold: 198,
      bloomSigma: 13,
      bloomOpacity: 0.16,
      vignetteAngleDivisor16x9: 6.4,
      vignetteAngleDivisor9x16: 8.2,
      grainStrength: 4,
      paperTextureOpacity: 0,
      paperTextureBlendMode: "softlight",
      paperTextureCadence: "static",
      paperTextureVariantIndex: 2,
      diffusionSigma: 4.8,
      diffusionOpacity: 0.16,
      blackLiftFloor: 0,
      coloredLineartRgb: [58, 34, 40],
      coloredLineartOpacity: 0,
    },
    promptStyleDirective:
      "Original SHAA Productions Expressive Painterly 2D TV anime aesthetic (Violet Evergarden / Kyoto Animation-inspired high-impact emotional cinematography — inspiration only, NEVER copy original characters, scenes, or assets): exquisitely detailed expressive 2D anime characters with nuanced emotional acting, luminous eyes, smooth hair/cloth dynamics, and clean contours, set against lush painterly watercolor environments with deep atmospheric perspective, natural golden/twilight cinematic lighting, luminous highlights, and harmonious shadow depth.",
  },
} as const;

export const INFORMATIONAL_INTENSITY_IDS: readonly InformationalIntensityId[] = [
  "soft_informative",
  "cinematic_informative",
  "dramatic_informative",
] as const;

export const ENTERTAINMENT_INTENSITY_IDS: readonly EntertainmentIntensityId[] = [
  "soft_painterly",
  "cinematic_painterly",
  "expressive_painterly",
] as const;

export const ALL_VISUAL_INTENSITY_IDS: readonly VisualIntensityId[] = [
  ...INFORMATIONAL_INTENSITY_IDS,
  ...ENTERTAINMENT_INTENSITY_IDS,
] as const;

export interface ResolvedVisualProfileConfig {
  profile: VisualProfileId;
  intensity: VisualIntensityId;
  entertainmentPalette: EntertainmentPaletteId | null;
  flags: CompositingEffectFlags;
  params: VisualPresetParameters;
  ownerOverridden: boolean;
  recommendationReason: string;
}

export function isInformationalIntensity(
  val: string | null | undefined
): val is InformationalIntensityId {
  return (
    val === "soft_informative" ||
    val === "cinematic_informative" ||
    val === "dramatic_informative"
  );
}

export function isEntertainmentIntensity(
  val: string | null | undefined
): val is EntertainmentIntensityId {
  return (
    val === "soft_painterly" ||
    val === "cinematic_painterly" ||
    val === "expressive_painterly"
  );
}

export function isLegacyEntertainmentIntensity(
  val: string | null | undefined
): val is LegacyEntertainmentIntensityId {
  return (
    val === "soft_storybook" ||
    val === "classic_storybook" ||
    val === "expressive_storybook"
  );
}

/**
 * Backward-compatible normalizer mapping both canonical intensity IDs and legacy
 * storybook IDs (`soft_storybook` -> `soft_painterly`, `classic_storybook` -> `cinematic_painterly`,
 * `expressive_storybook` -> `expressive_painterly`) to canonical `VisualIntensityId`.
 */
export function normalizeVisualIntensityId(val: unknown): VisualIntensityId | null {
  if (typeof val !== "string" || !val) return null;
  if (isInformationalIntensity(val) || isEntertainmentIntensity(val)) {
    return val;
  }
  if (isLegacyEntertainmentIntensity(val)) {
    return LEGACY_ENTERTAINMENT_INTENSITY_MAP[val];
  }
  return null;
}

export function isVisualIntensityId(
  val: string | null | undefined
): val is VisualIntensityId {
  return isInformationalIntensity(val) || isEntertainmentIntensity(val);
}

export function isVisualIntensityOrLegacyId(
  val: string | null | undefined
): val is VisualIntensityOrLegacyId {
  return normalizeVisualIntensityId(val) !== null;
}

export function isEntertainmentPaletteId(
  val: string | null | undefined
): val is EntertainmentPaletteId {
  return (
    val === "warm_daylight" ||
    val === "soft_sunset" ||
    val === "indoor_warm" ||
    val === "cool_daylight" ||
    val === "rainy_atmosphere" ||
    val === "emotional_evening" ||
    val === "night_fantasy" ||
    val === "comedic_bright"
  );
}

export function normalizeEntertainmentPaletteId(val: unknown): EntertainmentPaletteId | null {
  if (typeof val !== "string" || !val) return null;
  if (isEntertainmentPaletteId(val)) return val;
  if (val === "gentle_emotional") {
    return LEGACY_ENTERTAINMENT_PALETTE_MAP.gentle_emotional;
  }
  return null;
}

/**
 * Recommends the safest, most thematically accurate anime visual profile, intensity,
 * and warm palette from content type, category/genre, presentation style, and topic text.
 *
 * Anti-overprocessing guarantee:
 *   - Lightweight daily-life tips & basic education ALWAYS receive `soft_informative`,
 *     NEVER `dramatic_informative`.
 *   - Entertainment NEVER receives Profile A battle grading by default.
 */
export function recommendVisualProfileForProject(input: {
  contentType: "entertainment" | "informational";
  genres?: readonly string[];
  informationalCategory?: string | null;
  presentationStyle?: string | null;
  informationalSelection?: InformationalContentSelection | null;
  ideaPrompt?: string | null;
}): {
  profile: VisualProfileId;
  intensity: VisualIntensityId;
  entertainmentPalette: EntertainmentPaletteId | null;
  reason: string;
} {
  const effectivePrimaryCategory =
    input.informationalSelection?.primaryCategory ?? input.informationalCategory ?? null;
  const effectiveSupportingCategories =
    input.informationalSelection?.supportingCategories ?? [];
  const effectivePrimaryStyle =
    input.informationalSelection?.primaryPresentationStyle ?? input.presentationStyle ?? null;
  const effectiveSupportingStyle =
    input.informationalSelection?.supportingPresentationStyle ?? null;

  const joinedTopics = [
    effectivePrimaryCategory ?? "",
    ...effectiveSupportingCategories,
    effectivePrimaryStyle ?? "",
    effectiveSupportingStyle ?? "",
    ...(input.genres ?? []),
    input.ideaPrompt ?? "",
  ]
    .join(" ")
    .toLowerCase();

  if (input.contentType === "informational") {
    const isLightDailyTopic =
      /\b(tips?|harian|daily|basic|dasar|pemula|beginner|ringan|simple|habit|kebiasaan|produktivitas|productivity|how to|cara mudah|tutorial ringan)\b/i.test(
        joinedTopics
      ) ||
      (effectivePrimaryCategory === "Education" &&
        effectivePrimaryStyle === "explainer" &&
        effectiveSupportingStyle !== "investigative");
    const isDramaticTopic =
      !isLightDailyTopic &&
      (/\b(investigative|investigasi|war|perang|crisis|krisis|tragedy|tragedi|conspiracy|konspirasi|collapse|runtuh|dark history|sejarah kelam|disaster|bencana|crime|kejahatan|fall of|keruntuhan)\b/i.test(
        joinedTopics
      ) ||
        effectivePrimaryStyle === "investigative" ||
        effectiveSupportingStyle === "investigative" ||
        (effectivePrimaryCategory?.toLowerCase() === "history" &&
          (effectivePrimaryStyle === "documentary" ||
            effectivePrimaryStyle === "case_study" ||
            effectiveSupportingStyle === "documentary")));

    const contextSuffix =
      effectivePrimaryCategory
        ? ` (Utama: ${effectivePrimaryCategory}${
            effectiveSupportingCategories.length > 0
              ? ` + ${effectiveSupportingCategories.join(", ")}`
              : ""
          }; Gaya: ${effectivePrimaryStyle ?? "explainer"}${
            effectiveSupportingStyle ? ` + ${effectiveSupportingStyle}` : ""
          })`
        : "";

    if (isLightDailyTopic) {
      return {
        profile: "informational_anime",
        intensity: "soft_informative",
        entertainmentPalette: null,
        reason: `Topik edukasi ringan / tips harian otomatis diarahkan ke Soft Informative (kontras halus, tanpa efek dramatis berlebihan)${contextSuffix}.`,
      };
    }

    if (isDramaticTopic) {
      return {
        profile: "informational_anime",
        intensity: "dramatic_informative",
        entertainmentPalette: null,
        reason: `Topik sejarah mendalam / investigasi serius diarahkan ke Dramatic Informative dengan kontras dan atmosfer sinematik terkendali${contextSuffix}.`,
      };
    }

    return {
      profile: "informational_anime",
      intensity: "cinematic_informative",
      entertainmentPalette: null,
      reason: `Topik informasional diarahkan ke Cinematic Informative yang tajam, fokus, dan mudah dibaca${contextSuffix}.`,
    };
  }

  // Profile B — Entertainment Anime (Cinematic Painterly Anime)
  const lowerGenres = (input.genres ?? []).map((g) => g.trim().toLowerCase());
  const hasRainyCue = /\b(hujan|rain|rainy|gerimis|badai|storm|payung|umbrella|mendung)\b/i.test(
    joinedTopics
  );
  const hasNightCue = /\b(malam|night|bulan|moon|bintang|starlight|bayangan|shadow|tengah malam|midnight)\b/i.test(
    joinedTopics
  );
  const hasIndoorCue = /\b(kafe|cafe|kamar|rumah|indoor|ruang|toko|perpustakaan|library|kantor)\b/i.test(
    joinedTopics
  );
  const hasCoolDaylightCue = /\b(pagi dingin|salju|winter|sejuk|berkabut|morning mist|coastal|pantai|laut|pelabuhan|samudra|gunung|langit biru)\b/i.test(
    joinedTopics
  );
  const hasSunsetCue = /\b(sunset|senja|golden hour|sore|matahari terbenam)\b/i.test(
    joinedTopics
  );
  const hasEmotionalClimaxCue =
    /\b(klimaks|climax|pengungkapan|revelation|tragedi|perpisahan|farewell|kehilangan|haru|air mata|emotional climax|dramatis|dramatic)\b/i.test(
      joinedTopics
    );
  const hasDramaticArc =
    hasEmotionalClimaxCue ||
    lowerGenres.some((g) => ["supernatural", "thriller"].includes(g)) ||
    (lowerGenres.includes("mystery") && (hasNightCue || hasRainyCue)) ||
    (lowerGenres.includes("drama") && (hasRainyCue || hasNightCue || hasSunsetCue));
  const isLightEveryday =
    lowerGenres.some((g) => ["comedy", "slice of life"].includes(g)) &&
    !hasDramaticArc &&
    !lowerGenres.some((g) => ["mystery", "action", "drama"].includes(g));

  const resolveScenePalette = (): EntertainmentPaletteId => {
    if (hasRainyCue) return "rainy_atmosphere";
    if (
      hasEmotionalClimaxCue &&
      !lowerGenres.some((g) => ["mystery", "supernatural", "fantasy"].includes(g))
    ) {
      return "emotional_evening";
    }
    if (hasNightCue) return "night_fantasy";
    if (hasEmotionalClimaxCue || (lowerGenres.includes("drama") && hasSunsetCue)) {
      return "emotional_evening";
    }
    if (hasSunsetCue) return "soft_sunset";
    if (hasCoolDaylightCue) return "cool_daylight";
    if (lowerGenres.includes("comedy") && !hasDramaticArc) return "comedic_bright";
    if (hasIndoorCue) return "indoor_warm";
    if (lowerGenres.includes("drama")) return "emotional_evening";
    return "warm_daylight";
  };

  const scenePalette = resolveScenePalette();

  if (hasDramaticArc) {
    return {
      profile: "entertainment_anime",
      intensity: "expressive_painterly",
      entertainmentPalette: scenePalette,
      reason:
        "Adegan drama emosional / pengungkapan / fantasi intens diarahkan ke Expressive Painterly dengan pencahayaan atmosferis kaya dan ketajaman karakter 2D terjaga.",
    };
  }

  if (isLightEveryday) {
    return {
      profile: "entertainment_anime",
      intensity: "soft_painterly",
      entertainmentPalette: scenePalette,
      reason:
        "Genre slice of life / komedi ringan diarahkan ke Soft Painterly dengan cahaya alami lembut, latar cat air halus, dan karakter 2D bersih tanpa tekstur berlebih.",
    };
  }

  return {
    profile: "entertainment_anime",
    intensity: "cinematic_painterly",
    entertainmentPalette: scenePalette,
    reason:
      "Standar utama Entertainment: Cinematic Painterly dengan karakter 2D detail, latar lingkungan painterly kaya, pencahayaan alami sinematik, dan kedalaman atmosferis.",
  };
}

function clampNum(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.round(Math.max(min, Math.min(max, val)) * 1000) / 1000;
}

/**
 * Resolves the final validated visual profile configuration by combining
 * category-aware recommendations with any explicit owner override (including
 * backward-compatible normalization of legacy `*_storybook` & `gentle_emotional` values)
 * and clamping every compositing parameter inside safe anti-artifact ranges.
 */
export function resolveProjectVisualProfileConfig(input: {
  contentType: "entertainment" | "informational";
  genres?: readonly string[];
  informationalCategory?: string | null;
  presentationStyle?: string | null;
  informationalSelection?: InformationalContentSelection | null;
  ideaPrompt?: string | null;
  overrideProfile?: VisualProfileId | null;
  overrideIntensity?: VisualIntensityOrLegacyId | string | null;
  overridePalette?: EntertainmentPaletteOrLegacyId | string | null;
  overrideFlags?: Partial<CompositingEffectFlags> | null;
  overrideParams?: Partial<VisualPresetParameters> | null;
  aspectRatio?: ProductionAspectRatio;
}): ResolvedVisualProfileConfig {
  const recommended = recommendVisualProfileForProject(input);

  let intensity: VisualIntensityId = recommended.intensity;
  let profile: VisualProfileId = recommended.profile;
  let ownerOverridden = false;

  const normalizedOverrideIntensity = normalizeVisualIntensityId(input.overrideIntensity);
  if (normalizedOverrideIntensity) {
    intensity = normalizedOverrideIntensity;
    profile = VISUAL_PROFILE_PRESETS[intensity].profile;
    ownerOverridden =
      intensity !== recommended.intensity || profile !== recommended.profile;
  } else if (
    input.overrideProfile &&
    input.overrideProfile !== recommended.profile
  ) {
    profile = input.overrideProfile;
    intensity =
      profile === "informational_anime" ? "cinematic_informative" : "cinematic_painterly";
    ownerOverridden = true;
  }

  const preset = VISUAL_PROFILE_PRESETS[intensity];
  const normalizedOverridePalette = normalizeEntertainmentPaletteId(input.overridePalette);
  const paletteId: EntertainmentPaletteId | null =
    profile === "entertainment_anime"
      ? normalizedOverridePalette ?? recommended.entertainmentPalette ?? "warm_daylight"
      : null;

  if (
    paletteId &&
    normalizedOverridePalette &&
    normalizedOverridePalette !== recommended.entertainmentPalette
  ) {
    ownerOverridden = true;
  }

  const flags: CompositingEffectFlags = {
    ...preset.defaultFlags,
    ...(input.overrideFlags ?? {}),
  };
  if (input.overrideFlags && Object.keys(input.overrideFlags).length > 0) {
    ownerOverridden = true;
  }

  const baseParams = { ...preset.params };
  if (paletteId) {
    const pal = ENTERTAINMENT_PALETTES[paletteId];
    baseParams.shadowTintRgb = pal.shadowTintRgb;
    baseParams.midtoneTintRgb = pal.midtoneTintRgb;
    baseParams.highlightTintRgb = pal.highlightTintRgb;
    baseParams.saturation = clampNum(baseParams.saturation + pal.saturationDelta, 0.75, 1.2);
    baseParams.brightness = clampNum(baseParams.brightness + pal.brightnessDelta, -0.06, 0.06);
  }

  // If owner explicitly opts in to optional paper texture / lifted blacks / colored lineart
  // on a Cinematic Painterly preset whose defaults keep them 0, provide safe restrained defaults.
  if (flags.paperTexture && baseParams.paperTextureOpacity <= 0 && !input.overrideParams?.paperTextureOpacity) {
    baseParams.paperTextureOpacity = 0.08;
  }
  if (flags.liftedBlacks && baseParams.blackLiftFloor <= 0 && !input.overrideParams?.blackLiftFloor) {
    baseParams.blackLiftFloor = 0.025;
  }
  if (flags.coloredLineart && baseParams.coloredLineartOpacity <= 0 && !input.overrideParams?.coloredLineartOpacity) {
    baseParams.coloredLineartOpacity = 0.16;
  }

  const merged = { ...baseParams, ...(input.overrideParams ?? {}) };
  const safeParams: VisualPresetParameters = {
    ...merged,
    contrast: clampNum(merged.contrast, 0.9, 1.22),
    saturation: clampNum(merged.saturation, 0.72, 1.2),
    gamma: clampNum(merged.gamma, 0.9, 1.12),
    brightness: clampNum(merged.brightness, -0.06, 0.06),
    edgeOpacity: clampNum(merged.edgeOpacity, 0, 0.4),
    edgeThreshold: Math.round(clampNum(merged.edgeThreshold, 24, 90)),
    edgePreBlurSigma: clampNum(merged.edgePreBlurSigma, 0.3, 1.5),
    bloomThreshold: Math.round(clampNum(merged.bloomThreshold, 170, 235)),
    bloomSigma: clampNum(merged.bloomSigma, 4, 24),
    bloomOpacity: clampNum(merged.bloomOpacity, 0, 0.32),
    vignetteAngleDivisor16x9: clampNum(merged.vignetteAngleDivisor16x9, 4.5, 12),
    vignetteAngleDivisor9x16: clampNum(merged.vignetteAngleDivisor9x16, 6.2, 14),
    grainStrength: Math.round(clampNum(merged.grainStrength, 0, 14)),
    paperTextureOpacity: clampNum(merged.paperTextureOpacity, 0, 0.25),
    diffusionSigma: clampNum(merged.diffusionSigma, 0, 12),
    diffusionOpacity: clampNum(merged.diffusionOpacity, 0, 0.3),
    blackLiftFloor: clampNum(merged.blackLiftFloor, 0, 0.075),
    coloredLineartOpacity: clampNum(merged.coloredLineartOpacity, 0, 0.35),
  };

  return {
    profile,
    intensity,
    entertainmentPalette: paletteId,
    flags,
    params: safeParams,
    ownerOverridden,
    recommendationReason: recommended.reason,
  };
}

export interface PipelineArtDirectionSpec {
  profile: VisualProfileId;
  artisticReferenceLabel: string;
  storyboardRule: string;
  animationRule: string;
  cameraRule: string;
  lightingAndBackgroundRule: string;
  antiGenericStyleRule: string;
}

/**
 * Produces full-pipeline art direction rules tailored strictly to content type so
 * Entertainment (Violet Evergarden / Kyoto Animation-inspired) and Informational
 * (Attack on Titan / Wit Studio-inspired) diverge genuinely across storyboard,
 * character acting/animation, camera choreography, lighting, and background design —
 * NEVER applying one generic style or relying solely on post-process color filters.
 */
export function buildPipelineArtDirectionSpec(
  config: ResolvedVisualProfileConfig
): PipelineArtDirectionSpec {
  if (config.profile === "entertainment_anime") {
    return {
      profile: "entertainment_anime",
      artisticReferenceLabel:
        "Violet Evergarden / Kyoto Animation-inspired Cinematic Painterly 2D TV Anime (artistic direction only — never copy copyrighted characters, scenes, or frames)",
      storyboardRule:
        "Compose poetic, emotionally driven anime storyboards alternating sweeping painterly establishing landscapes/interiors, intimate over-the-shoulder interactions, delicate hand/eye close-ups, and gentle side-profile reveals — NEVER static standing front-facing lineups.",
      animationRule:
        "Fluid Kyoto Animation-caliber 2D character acting: subtle breathing, natural eye blinks and gaze shifts, nuanced facial transitions, graceful hand/finger acting, and smooth secondary motion in hair strands, ribbons, sleeves, and foliage.",
      cameraRule:
        "Elegant cinematic camera movement: gentle dolly-ins on emotional beats, smooth lateral drift revealing painterly depth parallax, delicate rack-focus feeling, and expressive framing variety across consecutive scenes.",
      lightingAndBackgroundRule:
        "Lush hand-painted watercolor-like environmental backgrounds with sunlit dust motes, natural window/golden-hour lighting, harmonious color scripts, and sharp luminous foreground characters preserving Neoz, Vara, and Yuji canonical identities.",
      antiGenericStyleRule:
        "Strictly distinct from Informational dramatic dark style and strictly NOT a post-process filter over generic dark studio rooms.",
    };
  }

  return {
    profile: "informational_anime",
    artisticReferenceLabel:
      "Attack on Titan / Wit Studio-inspired Dramatic Cinematic 2D TV Anime (artistic direction only — never copy copyrighted characters, scenes, or frames)",
    storyboardRule:
      "Compose dramatic, high-impact visual storytelling storyboards depicting the REAL topic environments (historical monuments, ancient cities, scientific phenomena, dynamic spatial scales) with varied wide monumental shots, low-angle hero framing, over-the-shoulder exchanges, and intense close-up reactions — NEVER trap presenters standing stiffly in a generic dark sci-fi studio.",
    animationRule:
      "Dynamic Wit Studio-caliber 2D character animation: purposeful body weight-shifts, decisive gesturing, sharp eye-focus shifts, natural blinking, clear speaking mouth articulation, wind-swept hair/fabric physics, and active atmospheric background motion (drifting storm clouds, embers, sunlight beams, moving crowds/banners).",
    cameraRule:
      "Cinematic dramatic camera choreography: bold low/high angles, sweeping establishing pans, purposeful tracking moves, dramatic push-ins on crucial revelations, and strict shot-type variation so consecutive scenes never repeat the same static framing.",
    lightingAndBackgroundRule:
      "High-contrast directional cinematic key light and crisp rim lighting, deep atmospheric slate/shadow depth, textured hand-drawn 2D ink lineweight, and authentic topic-grounded anime background art preserving Neoz, Vara, and Yuji canonical identities.",
    antiGenericStyleRule:
      "Strictly distinct from Entertainment soft painterly style and strictly NOT a generic talking-head presentation or color filter.",
  };
}

/**
 * Formats a concise visual direction block for DeepSeek story/storyboard prompts
 * and video generation prompts so AI cinematography matches the exact selected profile.
 */
export function buildVisualProfilePromptDirective(
  config: ResolvedVisualProfileConfig
): string {
  const normalizedIntensity =
    normalizeVisualIntensityId(config.intensity) ?? config.intensity;
  const preset =
    VISUAL_PROFILE_PRESETS[normalizedIntensity] ??
    VISUAL_PROFILE_PRESETS.cinematic_painterly;
  const normalizedPalette = normalizeEntertainmentPaletteId(config.entertainmentPalette);
  const paletteNote =
    normalizedPalette && ENTERTAINMENT_PALETTES[normalizedPalette]
      ? ` Palette (${normalizedPalette}): ${ENTERTAINMENT_PALETTES[normalizedPalette].promptLightingNote}`
      : "";
  const artSpec = buildPipelineArtDirectionSpec(config);
  const extraProfileGuidance =
    config.profile === "entertainment_anime"
      ? ` Character vs Background Separation: Keep characters clean, sharp, detailed 2D anime illustration with expressive eyes, natural hair strands, and fabric folds; place painterly watercolor-like brushwork primarily in the hand-painted environmental background art with atmospheric depth and cinematic composition (wide establishing, environmental details, medium, close-up expressions, over-the-shoulder, side profiles). ${artSpec.animationRule}`
      : ` Dramatic Visual Storytelling (Wit Studio-inspired): ${artSpec.lightingAndBackgroundRule} ${artSpec.animationRule} ${artSpec.cameraRule}`;
  return `[Visual Profile: ${config.profile} / ${normalizedIntensity}] ${preset.promptStyleDirective}${paletteNote}${extraProfileGuidance}`;
}

/**
 * Returns profile-specific negative visual constraints for video prompt compilers.
 * Preserves Profile A constraints (anti-generic flat talking-head) and explicitly protects
 * Entertainment's Cinematic Painterly 2D Anime craft against heavy global watercolor filters,
 * strong paper overlays, washed-out colors, blurry/plastic characters, and low-detail generic backgrounds.
 */
export function buildVisualProfileNegativeConstraints(
  config: ResolvedVisualProfileConfig | null | undefined
): string[] {
  if (!config || config.profile !== "entertainment_anime") {
    return [];
  }
  return [
    "NO heavy global watercolor filter smeared over character faces or lineart.",
    "NO strong artificial full-frame paper texture overlay or flickering boiling-paper effect.",
    "NO plastic-looking characters, excessively blurred eyes/faces, or low-detail generic backgrounds.",
    "NO excessive bloom clipping, muddy flat lifted shadows, or washed-out colors.",
    "NO stiff front-facing standing lineup, children's picture-book simplification, 3D CGI, photorealism, hybrid 2D/3D, or Ken Burns slideshow.",
  ];
}
