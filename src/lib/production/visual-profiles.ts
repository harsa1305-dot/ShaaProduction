import type { ProductionAspectRatio } from "./types";

/**
 * SHAA Productions — Category-Aware Anime Visual Profile Architecture (Phase 1).
 *
 * Pure zero-Zod module safe for both Client Components and Server/Worker modules.
 * Defines two distinct original SHAA Productions anime visual treatments:
 *
 *   - Profile A (`informational_anime`): Sharp, high-contrast, cinematic anime direction
 *     with 3 intensity levels (`soft_informative`, `cinematic_informative`, `dramatic_informative`).
 *   - Profile B (`entertainment_anime`): Warm, soft, organic watercolor/storybook anime direction
 *     with 3 intensity levels (`soft_storybook`, `classic_storybook`, `expressive_storybook`)
 *     and 6 warm scene palettes.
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
  | "soft_storybook"
  | "classic_storybook"
  | "expressive_storybook";

export type VisualIntensityId = InformationalIntensityId | EntertainmentIntensityId;

export type EntertainmentPaletteId =
  | "warm_daylight"
  | "soft_sunset"
  | "indoor_warm"
  | "night_fantasy"
  | "gentle_emotional"
  | "comedic_bright";

export type PaperTextureBlendMode = "softlight" | "multiply" | "overlay";
export type PaperTextureCadence = "static" | "held_6fps";

export interface CompositingEffectFlags {
  /** Master compositing toggle (when false, FFmpeg runs clean pass-through scale/subtitles/branding only). */
  enabled: boolean;
  /** Profile A/B color grading (`eq`, `colorbalance`, `curves`). */
  colorGrading: boolean;
  /** Profile A dark ink controlled Sobel edge enhancement (20–40% multiply, pre-smoothed to avoid halos). */
  edgeEnhancement: boolean;
  /** Profile A luminance-thresholded Gaussian blur bloom / rim light (Screen blend, anti-clipping). */
  bloomRimLight: boolean;
  /** Profile A subtle aspect-ratio-aware peripheral vignette. */
  vignette: boolean;
  /** Profile A subtle temporally consistent fine animated film grain. */
  filmGrain: boolean;
  /** Profile B original reusable watercolor paper texture overlay (15–25%, deterministic anti-flicker). */
  paperTexture: boolean;
  /** Profile B Orton soft diffusion (`gblur` + Soft Light 20–30%, preserves facial sharpness). */
  softDiffusion: boolean;
  /** Profile B lifted black-point floor with warm brown/purple shadow tint. */
  liftedBlacks: boolean;
  /** Profile B warm dark-brown/maroon colored lineart instead of harsh pure black. */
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
    shadowTintRgb: [0.03, 0.01, -0.02],
    midtoneTintRgb: [0.02, 0.01, -0.01],
    highlightTintRgb: [0.03, 0.02, -0.02],
    saturationDelta: 0.02,
    brightnessDelta: 0.01,
    promptLightingNote:
      "Warm golden daylight storybook illumination, sunlit airy highlights, gentle warm shadow bounce.",
  },
  soft_sunset: {
    id: "soft_sunset",
    label: { id: "Senja Lembut (Soft Sunset)", en: "Soft Sunset" },
    shadowTintRgb: [0.04, -0.01, 0.03],
    midtoneTintRgb: [0.05, 0.01, -0.03],
    highlightTintRgb: [0.06, 0.02, -0.04],
    saturationDelta: 0.04,
    brightnessDelta: 0.0,
    promptLightingNote:
      "Soft amber-apricot sunset glow with lavender-brown lifted shadows and warm rim highlights.",
  },
  indoor_warm: {
    id: "indoor_warm",
    label: { id: "Interior Hangat (Indoor Warm)", en: "Indoor Warm Lighting" },
    shadowTintRgb: [0.03, 0.01, -0.02],
    midtoneTintRgb: [0.03, 0.015, -0.025],
    highlightTintRgb: [0.04, 0.02, -0.03],
    saturationDelta: 0.0,
    brightnessDelta: 0.0,
    promptLightingNote:
      "Cozy warm lantern/window indoor storybook lighting with soft amber falloff and inviting shadows.",
  },
  night_fantasy: {
    id: "night_fantasy",
    label: { id: "Fantasi Malam (Night Fantasy)", en: "Nighttime Fantasy Atmosphere" },
    shadowTintRgb: [0.01, -0.01, 0.05],
    midtoneTintRgb: [-0.01, 0.0, 0.03],
    highlightTintRgb: [0.03, 0.02, 0.02],
    saturationDelta: 0.01,
    brightnessDelta: -0.02,
    promptLightingNote:
      "Atmospheric indigo-violet fantasy twilight with lifted plum shadows and warm lantern/moonlight accents.",
  },
  gentle_emotional: {
    id: "gentle_emotional",
    label: { id: "Emosional Lembut (Gentle Emotional)", en: "Gentle Emotional Scene" },
    shadowTintRgb: [0.02, 0.0, 0.03],
    midtoneTintRgb: [0.01, 0.0, 0.01],
    highlightTintRgb: [0.03, 0.02, 0.0],
    saturationDelta: -0.04,
    brightnessDelta: 0.0,
    promptLightingNote:
      "Delicate muted pastel storybook lighting with warm rose-violet shadows and soft emotional bloom.",
  },
  comedic_bright: {
    id: "comedic_bright",
    label: { id: "Komedi Cerah (Comedic Bright)", en: "Comedic Bright Scene" },
    shadowTintRgb: [0.02, 0.015, -0.01],
    midtoneTintRgb: [0.02, 0.02, -0.01],
    highlightTintRgb: [0.03, 0.03, 0.0],
    saturationDelta: 0.06,
    brightnessDelta: 0.02,
    promptLightingNote:
      "Crisp, cheerful warm storybook palette with clean bright highlights, playful color clarity, and gentle shadows.",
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
      "Original SHAA Productions Soft Informative 2D anime look: crisp clean ink lineart, balanced natural contrast, subtle slate-cool shadow separation, clear readable lighting, zero exaggerated battle drama.",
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
      "Original SHAA Productions Cinematic Informative 2D anime look: razor-crisp dark ink lineart, high-focus cel shading, controlled desaturated midtones, slate-blue shadow depth, directional sunlight rim-light, atmospheric depth preserving skin tones.",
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
      "Original SHAA Productions Dramatic Informative 2D anime look: high-impact bold ink linework, dramatic directional key and rim lighting, deep slate-teal shadows, restrained saturation, atmospheric depth, crisp facial focus without clipping.",
  },

  // =========================================================================
  // PROFILE B — ENTERTAINMENT ANIME (3 STORYBOOK INTENSITY LEVELS)
  // =========================================================================
  soft_storybook: {
    id: "soft_storybook",
    profile: "entertainment_anime",
    label: {
      id: "Soft Storybook (Hangat & Ringan)",
      en: "Soft Storybook (Warm & Gentle)",
    },
    summary: {
      id: "Tekstur kertas cat air halus (15%), difusi Orton lembut (20%), palet hangat & bayangan terangkat lembut — cocok untuk slice of life & komedi cerah.",
      en: "Minimal watercolor paper texture (15%), gentle Orton diffusion (20%), warm palette & soft lifted blacks — ideal for slice of life and bright comedy.",
    },
    recommendedTopics: {
      id: "Slice of Life, Komedi cerah, cerita ringan nyaman ditonton lama",
      en: "Slice of Life, bright comedy, comfortable everyday stories",
    },
    defaultFlags: {
      enabled: true,
      colorGrading: true,
      edgeEnhancement: false,
      bloomRimLight: false,
      vignette: false,
      filmGrain: false,
      paperTexture: true,
      softDiffusion: true,
      liftedBlacks: true,
      coloredLineart: false,
    },
    params: {
      contrast: 0.99,
      saturation: 1.03,
      gamma: 1.02,
      brightness: 0.01,
      shadowTintRgb: [0.03, 0.01, -0.015],
      midtoneTintRgb: [0.02, 0.01, -0.01],
      highlightTintRgb: [0.025, 0.015, -0.015],
      edgeOpacity: 0,
      edgeThreshold: 54,
      edgePreBlurSigma: 0.7,
      bloomThreshold: 215,
      bloomSigma: 10,
      bloomOpacity: 0,
      vignetteAngleDivisor16x9: 9,
      vignetteAngleDivisor9x16: 10,
      grainStrength: 0,
      paperTextureOpacity: 0.15,
      paperTextureBlendMode: "softlight",
      paperTextureCadence: "static",
      paperTextureVariantIndex: 0,
      diffusionSigma: 5.0,
      diffusionOpacity: 0.2,
      blackLiftFloor: 0.035,
      coloredLineartRgb: [86, 52, 46],
      coloredLineartOpacity: 0.18,
    },
    promptStyleDirective:
      "Original SHAA Productions Soft Storybook 2D anime look: warm organic hand-painted watercolor backgrounds, soft inviting daylight, gentle dark-brown linework, warm lifted shadows, expressive friendly character acting comfortable for long viewing.",
  },
  classic_storybook: {
    id: "classic_storybook",
    profile: "entertainment_anime",
    label: {
      id: "Classic Storybook (Cat Air Organik)",
      en: "Classic Storybook (Organic Watercolor)",
    },
    summary: {
      id: "Tekstur kertas cat air terlihat lembut (19%, held-frame 6 FPS anti-flicker), difusi Orton moderat (24%), lifted blacks hangat, lineart cokelat tua/marun.",
      en: "Visible organic watercolor texture (19%, anti-flicker 6 FPS held-frame), moderate Orton diffusion (24%), warm lifted shadows, dark-brown/maroon colored lineart.",
    },
    recommendedTopics: {
      id: "Fantasi, Petualangan, Drama emosional, serial anime episodik",
      en: "Fantasy, Adventure, emotional Drama, episodic anime stories",
    },
    defaultFlags: {
      enabled: true,
      colorGrading: true,
      edgeEnhancement: false,
      bloomRimLight: false,
      vignette: false,
      filmGrain: false,
      paperTexture: true,
      softDiffusion: true,
      liftedBlacks: true,
      coloredLineart: true,
    },
    params: {
      contrast: 1.02,
      saturation: 1.02,
      gamma: 1.01,
      brightness: 0.005,
      shadowTintRgb: [0.04, 0.008, 0.02],
      midtoneTintRgb: [0.025, 0.012, -0.015],
      highlightTintRgb: [0.035, 0.02, -0.02],
      edgeOpacity: 0,
      edgeThreshold: 50,
      edgePreBlurSigma: 0.65,
      bloomThreshold: 210,
      bloomSigma: 10,
      bloomOpacity: 0,
      vignetteAngleDivisor16x9: 8,
      vignetteAngleDivisor9x16: 9,
      grainStrength: 0,
      paperTextureOpacity: 0.19,
      paperTextureBlendMode: "softlight",
      paperTextureCadence: "held_6fps",
      paperTextureVariantIndex: 1,
      diffusionSigma: 6.0,
      diffusionOpacity: 0.24,
      blackLiftFloor: 0.045,
      coloredLineartRgb: [78, 44, 42],
      coloredLineartOpacity: 0.22,
    },
    promptStyleDirective:
      "Original SHAA Productions Classic Storybook 2D anime look: tactile watercolor-inspired hand-painted environments, warm dark-brown/maroon organic ink outlines, gentle soft light diffusion, warm plum-brown lifted shadow tones, rich character emotion.",
  },
  expressive_storybook: {
    id: "expressive_storybook",
    profile: "entertainment_anime",
    label: {
      id: "Expressive Storybook (Atmosfer Kaya)",
      en: "Expressive Storybook (Rich Atmosphere)",
    },
    summary: {
      id: "Tekstur cat air lebih terasa (24%), difusi atmosferis (28%), kontras warna lebih kaya, lineart marun/cokelat ekspresif — cocok untuk misteri, supranatural, klimaks fantasi.",
      en: "More noticeable watercolor texture (24%), atmospheric Orton glow (28%), richer color contrast, expressive maroon-brown lineart — ideal for mystery, supernatural, and high-emotion arcs.",
    },
    recommendedTopics: {
      id: "Misteri, Supranatural, Aksi fantasi, episode klimaks emosional",
      en: "Mystery, Supernatural, Fantasy action, dramatic climax episodes",
    },
    defaultFlags: {
      enabled: true,
      colorGrading: true,
      edgeEnhancement: false,
      bloomRimLight: false,
      vignette: false,
      filmGrain: false,
      paperTexture: true,
      softDiffusion: true,
      liftedBlacks: true,
      coloredLineart: true,
    },
    params: {
      contrast: 1.07,
      saturation: 1.06,
      gamma: 1.0,
      brightness: 0.0,
      shadowTintRgb: [0.045, -0.005, 0.045],
      midtoneTintRgb: [0.03, 0.01, -0.01],
      highlightTintRgb: [0.045, 0.025, -0.02],
      edgeOpacity: 0,
      edgeThreshold: 46,
      edgePreBlurSigma: 0.6,
      bloomThreshold: 200,
      bloomSigma: 11,
      bloomOpacity: 0,
      vignetteAngleDivisor16x9: 7,
      vignetteAngleDivisor9x16: 8.5,
      grainStrength: 0,
      paperTextureOpacity: 0.24,
      paperTextureBlendMode: "multiply",
      paperTextureCadence: "held_6fps",
      paperTextureVariantIndex: 2,
      diffusionSigma: 7.0,
      diffusionOpacity: 0.28,
      blackLiftFloor: 0.052,
      coloredLineartRgb: [72, 34, 40],
      coloredLineartOpacity: 0.28,
    },
    promptStyleDirective:
      "Original SHAA Productions Expressive Storybook 2D anime look: lush hand-painted storybook lighting, rich warm-vs-indigo atmospheric contrast, expressive maroon-brown linework, gentle watercolor texture, lifted warm shadows preserving full character clarity.",
  },
} as const;

export const INFORMATIONAL_INTENSITY_IDS: readonly InformationalIntensityId[] = [
  "soft_informative",
  "cinematic_informative",
  "dramatic_informative",
] as const;

export const ENTERTAINMENT_INTENSITY_IDS: readonly EntertainmentIntensityId[] = [
  "soft_storybook",
  "classic_storybook",
  "expressive_storybook",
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
    val === "soft_storybook" ||
    val === "classic_storybook" ||
    val === "expressive_storybook"
  );
}

export function isVisualIntensityId(
  val: string | null | undefined
): val is VisualIntensityId {
  return isInformationalIntensity(val) || isEntertainmentIntensity(val);
}

export function isEntertainmentPaletteId(
  val: string | null | undefined
): val is EntertainmentPaletteId {
  return (
    val === "warm_daylight" ||
    val === "soft_sunset" ||
    val === "indoor_warm" ||
    val === "night_fantasy" ||
    val === "gentle_emotional" ||
    val === "comedic_bright"
  );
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
  ideaPrompt?: string | null;
}): {
  profile: VisualProfileId;
  intensity: VisualIntensityId;
  entertainmentPalette: EntertainmentPaletteId | null;
  reason: string;
} {
  const joinedTopics = [
    input.informationalCategory ?? "",
    input.presentationStyle ?? "",
    ...(input.genres ?? []),
    input.ideaPrompt ?? "",
  ]
    .join(" ")
    .toLowerCase();

  if (input.contentType === "informational") {
    const isLightDailyTopic =
      /\b(tips?|harian|daily|basic|dasar|pemula|beginner|ringan|simple|habit|kebiasaan|produktivitas|productivity|how to|cara mudah|tutorial ringan)\b/i.test(
        joinedTopics
      );
    const isDramaticTopic =
      !isLightDailyTopic &&
      (/\b(investigative|investigasi|war|perang|crisis|krisis|tragedy|tragedi|conspiracy|konspirasi|collapse|runtuh|dark history|sejarah kelam|disaster|bencana|crime|kejahatan|fall of|keruntuhan)\b/i.test(
        joinedTopics
      ) ||
        (input.presentationStyle === "investigative" ||
          (input.informationalCategory?.toLowerCase() === "history" &&
            input.presentationStyle === "documentary")));

    if (isLightDailyTopic) {
      return {
        profile: "informational_anime",
        intensity: "soft_informative",
        entertainmentPalette: null,
        reason:
          "Topik edukasi ringan / tips harian otomatis diarahkan ke Soft Informative (kontras halus, tanpa efek dramatis berlebihan).",
      };
    }

    if (isDramaticTopic) {
      return {
        profile: "informational_anime",
        intensity: "dramatic_informative",
        entertainmentPalette: null,
        reason:
          "Topik sejarah mendalam / investigasi serius diarahkan ke Dramatic Informative dengan kontras dan atmosfer sinematik terkendali.",
      };
    }

    return {
      profile: "informational_anime",
      intensity: "cinematic_informative",
      entertainmentPalette: null,
      reason:
        "Topik informasional (sains/teknologi/biografi/sosial) diarahkan ke Cinematic Informative yang tajam, fokus, dan mudah dibaca.",
    };
  }

  // Profile B — Entertainment Anime (Storybook Watercolor)
  const lowerGenres = (input.genres ?? []).map((g) => g.trim().toLowerCase());
  const hasMysteryOrAction =
    lowerGenres.some((g) =>
      ["mystery", "supernatural", "action", "thriller"].includes(g)
    ) || /\b(misteri|mystery|malam|night|bayangan|shadow|kutukan|supranatural|dungeon)\b/i.test(joinedTopics);
  const hasComedyOrSlice =
    lowerGenres.some((g) => ["comedy", "slice of life"].includes(g)) &&
    !hasMysteryOrAction;
  const hasEmotionalDrama =
    lowerGenres.includes("drama") ||
    /\b(haru|sedih|kenangan|perpisahan|emotional|melankolis|sunset|senja)\b/i.test(joinedTopics);

  if (hasMysteryOrAction) {
    const palette: EntertainmentPaletteId = /\b(malam|night|bulan|moon|bintang|bayangan|shadow)\b/i.test(
      joinedTopics
    )
      ? "night_fantasy"
      : "soft_sunset";
    return {
      profile: "entertainment_anime",
      intensity: "expressive_storybook",
      entertainmentPalette: palette,
      reason:
        "Genre misteri/aksi/supranatural diarahkan ke Expressive Storybook dengan atmosfer cat air kaya dan kontras warna terjaga.",
    };
  }

  if (hasComedyOrSlice) {
    const palette: EntertainmentPaletteId = lowerGenres.includes("comedy")
      ? "comedic_bright"
      : /\b(kafe|cafe|kamar|rumah|indoor|ruang|toko|dapur)\b/i.test(joinedTopics)
        ? "indoor_warm"
        : "warm_daylight";
    return {
      profile: "entertainment_anime",
      intensity: "soft_storybook",
      entertainmentPalette: palette,
      reason:
        "Genre slice of life / komedi diarahkan ke Soft Storybook dengan tekstur kertas halus dan pencahayaan hangat cerah.",
    };
  }

  return {
    profile: "entertainment_anime",
    intensity: "classic_storybook",
    entertainmentPalette: hasEmotionalDrama ? "gentle_emotional" : "warm_daylight",
    reason:
      "Genre hiburan (fantasi/petualangan/drama) diarahkan ke Classic Storybook dengan tekstur cat air organik, difusi lembut, dan lineart cokelat hangat.",
  };
}

function clampNum(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.round(Math.max(min, Math.min(max, val)) * 1000) / 1000;
}

/**
 * Resolves the final validated visual profile configuration by combining
 * category-aware recommendations with any explicit owner override and clamping
 * every compositing parameter inside safe anti-artifact ranges.
 */
export function resolveProjectVisualProfileConfig(input: {
  contentType: "entertainment" | "informational";
  genres?: readonly string[];
  informationalCategory?: string | null;
  presentationStyle?: string | null;
  ideaPrompt?: string | null;
  overrideProfile?: VisualProfileId | null;
  overrideIntensity?: VisualIntensityId | null;
  overridePalette?: EntertainmentPaletteId | null;
  overrideFlags?: Partial<CompositingEffectFlags> | null;
  overrideParams?: Partial<VisualPresetParameters> | null;
  aspectRatio?: ProductionAspectRatio;
}): ResolvedVisualProfileConfig {
  const recommended = recommendVisualProfileForProject(input);

  let intensity: VisualIntensityId = recommended.intensity;
  let profile: VisualProfileId = recommended.profile;
  let ownerOverridden = false;

  if (input.overrideIntensity && isVisualIntensityId(input.overrideIntensity)) {
    intensity = input.overrideIntensity;
    profile = VISUAL_PROFILE_PRESETS[intensity].profile;
    ownerOverridden =
      intensity !== recommended.intensity || profile !== recommended.profile;
  } else if (
    input.overrideProfile &&
    input.overrideProfile !== recommended.profile
  ) {
    profile = input.overrideProfile;
    intensity =
      profile === "informational_anime" ? "cinematic_informative" : "classic_storybook";
    ownerOverridden = true;
  }

  const preset = VISUAL_PROFILE_PRESETS[intensity];
  const paletteId: EntertainmentPaletteId | null =
    profile === "entertainment_anime"
      ? input.overridePalette && isEntertainmentPaletteId(input.overridePalette)
        ? input.overridePalette
        : recommended.entertainmentPalette ?? "warm_daylight"
      : null;

  if (
    paletteId &&
    input.overridePalette &&
    input.overridePalette !== recommended.entertainmentPalette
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

/**
 * Formats a concise visual direction block for DeepSeek story/storyboard prompts
 * and video generation prompts so AI cinematography matches the exact selected profile.
 */
export function buildVisualProfilePromptDirective(
  config: ResolvedVisualProfileConfig
): string {
  const preset = VISUAL_PROFILE_PRESETS[config.intensity];
  const paletteNote =
    config.entertainmentPalette && ENTERTAINMENT_PALETTES[config.entertainmentPalette]
      ? ` Palette (${config.entertainmentPalette}): ${ENTERTAINMENT_PALETTES[config.entertainmentPalette].promptLightingNote}`
      : "";
  return `[Visual Profile: ${config.profile} / ${config.intensity}] ${preset.promptStyleDirective}${paletteNote}`;
}
