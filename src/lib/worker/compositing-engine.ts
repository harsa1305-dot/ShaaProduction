import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import { promisify } from "node:util";
import type {
  ResolvedVisualProfileConfig,
} from "@/lib/production/visual-profiles";
import type { ProductionAspectRatio } from "@/lib/production/types";
import { ProviderError } from "@/lib/providers/errors";

const execFileAsync = promisify(execFile);

const FILTER_CACHE_TTL_MS = 10 * 60 * 1000;
const filterCapabilityCache = new Map<
  string,
  { expiresAt: number; filters: Set<string> }
>();

/**
 * Default verified filter set matching standard FFmpeg 9.1 full builds.
 * Used when pure `buildFfmpegAssemblyArgs()` is invoked synchronously without
 * spawning an async probe; live `LocalFfmpegAssembler.assemble()` always probes
 * the actual installed binary via `probeFfmpegAvailableFilters()`.
 */
export const DEFAULT_ASSUMED_FFMPEG_FILTERS: ReadonlySet<string> = new Set([
  "scale",
  "pad",
  "crop",
  "fps",
  "setsar",
  "format",
  "split",
  "eq",
  "colorbalance",
  "curves",
  "sobel",
  "edgedetect",
  "gblur",
  "boxblur",
  "lutrgb",
  "negate",
  "blend",
  "vignette",
  "noise",
  "ass",
  "drawtext",
  "overlay",
]);

/**
 * Probes the actual installed FFmpeg binary (`ffmpeg -hide_banner -filters`)
 * using `execFile` with `shell: false` and caches available filter names.
 */
export async function probeFfmpegAvailableFilters(
  ffmpegBinary = "ffmpeg",
  options?: { bypassCache?: boolean }
): Promise<Set<string>> {
  const now = Date.now();
  if (!options?.bypassCache) {
    const cached = filterCapabilityCache.get(ffmpegBinary);
    if (cached && cached.expiresAt > now) {
      return new Set(cached.filters);
    }
  }

  try {
    const { stdout } = await execFileAsync(ffmpegBinary, ["-hide_banner", "-filters"], {
      shell: false,
      timeout: 10_000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
    const parsed = new Set<string>();
    for (const line of (stdout ?? "").split(/\r?\n/)) {
      const m = line.match(/^\s*[T.][S.][C.]?\s+([a-z0-9_]+)\s+/i);
      if (m?.[1]) {
        parsed.add(m[1].toLowerCase());
      }
    }
    if (parsed.size > 0) {
      filterCapabilityCache.set(ffmpegBinary, {
        expiresAt: now + FILTER_CACHE_TTL_MS,
        filters: parsed,
      });
      return new Set(parsed);
    }
  } catch {
    // Fall through cleanly to conservative empty set when binary cannot be probed
  }

  return new Set<string>();
}

export interface CompositingBuildInput {
  inputLabel: string;
  width: number;
  height: number;
  fps: number;
  aspectRatio: ProductionAspectRatio;
  totalDurationSeconds: number;
  visualProfile: ResolvedVisualProfileConfig;
  /** Available FFmpeg filter names verified from the installed binary. */
  availableFilters?: ReadonlySet<string>;
  /**
   * Optional FFmpeg input index for the original reusable paper/watercolor texture stream
   * (static PNG loop or 6 FPS held-frame concat list for Profile B).
   */
  paperTextureInputIndex?: number | null;
}

export interface CompositingBuildResult {
  filterParts: string[];
  outputLabel: string;
  appliedEffects: string[];
  skippedEffects: string[];
  fallbackDisclosures: string[];
  usedRgbDomain: boolean;
}

function hasAllFilters(
  available: ReadonlySet<string>,
  required: readonly string[]
): boolean {
  return required.every((name) => available.has(name));
}

function fmt(n: number, digits = 3): string {
  return Number.isFinite(n) ? n.toFixed(digits) : "0";
}

/**
 * Builds the modular, filter-compatibility-verified FFmpeg compositing graph for
 * Profile A (Informational Anime) or Profile B (Entertainment Anime).
 *
 * Guarantees:
 *   - Every effect can be toggled independently via `visualProfile.flags`.
 *   - Unavailable filters automatically trigger validated fallbacks (e.g. `gblur` -> `boxblur`,
 *     `sobel` -> `edgedetect`) or disable ONLY that optional effect with an honest disclosure —
 *     NEVER crashing the entire production pipeline unnecessarily.
 *   - Works in clean `rgb24` for RGB-domain `curves`/`colorbalance`/`sobel`/`blend` stages
 *     and returns to `yuv420p` cleanly before `.ass` subtitles, `ShaaProduction` branding,
 *     and `libx264` encoding so subtitles & branding remain razor-sharp.
 */
export function buildModularCompositingFilterGraph(
  input: CompositingBuildInput
): CompositingBuildResult {
  const { visualProfile, width, height, fps, aspectRatio } = input;
  const available = input.availableFilters ?? DEFAULT_ASSUMED_FFMPEG_FILTERS;
  const flags = visualProfile.flags;
  const p = visualProfile.params;

  const filterParts: string[] = [];
  const appliedEffects: string[] = [];
  const skippedEffects: string[] = [];
  const fallbackDisclosures: string[] = [];

  if (!flags.enabled) {
    return {
      filterParts: [],
      outputLabel: input.inputLabel,
      appliedEffects: [],
      skippedEffects: ["compositing_disabled"],
      fallbackDisclosures: [],
      usedRgbDomain: false,
    };
  }

  // Helper to resolve blur filter (`gblur` preferred, `boxblur` validated fallback)
  const resolveBlurFilter = (sigma: number, stageName: string): string | null => {
    if (available.has("gblur")) {
      return `gblur=sigma=${fmt(sigma, 2)}`;
    }
    if (available.has("boxblur")) {
      const radius = Math.max(1, Math.min(20, Math.round(sigma)));
      fallbackDisclosures.push(
        `Stage '${stageName}': filter 'gblur' tidak tersedia; menggunakan fallback tervalidasi 'boxblur=${radius}:1'.`
      );
      return `boxblur=${radius}:1`;
    }
    skippedEffects.push(stageName);
    fallbackDisclosures.push(
      `Stage '${stageName}' dinonaktifkan: filter 'gblur' dan 'boxblur' tidak tersedia pada binary FFmpeg.`
    );
    return null;
  };

  let currentLabel = input.inputLabel;
  let stageSeq = 0;
  const nextLabel = (tag: string) => {
    stageSeq += 1;
    return `[cmp_${tag}_${stageSeq}]`;
  };

  // Determine whether any RGB-domain stage will execute
  const needsRgb =
    flags.colorGrading ||
    flags.liftedBlacks ||
    flags.edgeEnhancement ||
    flags.coloredLineart ||
    flags.bloomRimLight ||
    flags.softDiffusion ||
    (flags.paperTexture &&
      typeof input.paperTextureInputIndex === "number" &&
      input.paperTextureInputIndex >= 0);

  let usedRgbDomain = false;
  if (needsRgb && available.has("format")) {
    const rgbLabel = nextLabel("rgb");
    filterParts.push(`${currentLabel}format=rgb24${rgbLabel}`);
    currentLabel = rgbLabel;
    usedRgbDomain = true;
  }

  // =========================================================================
  // STAGE 6: COLOR GRADING & LIFTED BLACKS
  // =========================================================================
  if (flags.colorGrading || flags.liftedBlacks) {
    const colorChain: string[] = [];

    if (flags.colorGrading && available.has("eq")) {
      colorChain.push(
        `eq=contrast=${fmt(p.contrast, 3)}:saturation=${fmt(p.saturation, 3)}:gamma=${fmt(p.gamma, 3)}:brightness=${fmt(p.brightness, 3)}`
      );
    } else if (flags.colorGrading) {
      fallbackDisclosures.push("Stage 'colorGrading': filter 'eq' tidak tersedia dan dilewati.");
    }

    if (flags.colorGrading && available.has("colorbalance")) {
      const [rs, gs, bs] = p.shadowTintRgb;
      const [rm, gm, bm] = p.midtoneTintRgb;
      const [rh, gh, bh] = p.highlightTintRgb;
      colorChain.push(
        `colorbalance=rs=${fmt(rs, 3)}:gs=${fmt(gs, 3)}:bs=${fmt(bs, 3)}:rm=${fmt(rm, 3)}:gm=${fmt(gm, 3)}:bm=${fmt(bm, 3)}:rh=${fmt(rh, 3)}:gh=${fmt(gh, 3)}:bh=${fmt(bh, 3)}`
      );
    }

    if (flags.liftedBlacks && p.blackLiftFloor > 0 && available.has("curves")) {
      const lift = p.blackLiftFloor;
      const rLift = Math.min(0.085, lift + 0.01);
      const gLift = Math.max(0.01, lift - 0.006);
      const bLift = Math.min(0.085, lift + 0.008);
      colorChain.push(
        `curves=r='0/${fmt(rLift, 3)} 0.25/0.27 0.78/0.80 1/0.99':g='0/${fmt(gLift, 3)} 0.25/0.255 0.78/0.79 1/0.985':b='0/${fmt(bLift, 3)} 0.25/0.25 0.78/0.78 1/0.965'`
      );
      appliedEffects.push("lifted_blacks");
    } else if (flags.liftedBlacks && p.blackLiftFloor > 0) {
      skippedEffects.push("lifted_blacks");
      fallbackDisclosures.push(
        "Stage 'lifted_blacks' dilewati: filter 'curves' tidak tersedia pada binary FFmpeg."
      );
    } else if (
      flags.colorGrading &&
      visualProfile.profile === "informational_anime" &&
      available.has("curves")
    ) {
      // Highlight-rolloff curve preventing highlight clipping on Informational anime
      colorChain.push("curves=master='0/0 0.22/0.20 0.78/0.80 1/0.97'");
    } else if (
      flags.colorGrading &&
      visualProfile.profile === "entertainment_anime" &&
      available.has("curves")
    ) {
      // Refined natural shadow-preserving & highlight-rolloff curve for Cinematic Painterly Anime
      // (avoids pure-black crush & bloom clipping WITHOUT flat muddy lifted blacks)
      colorChain.push("curves=master='0/0.012 0.22/0.215 0.78/0.805 1/0.985'");
    }

    if (colorChain.length > 0) {
      const out = nextLabel("grade");
      filterParts.push(`${currentLabel}${colorChain.join(",")}${out}`);
      currentLabel = out;
      if (flags.colorGrading) appliedEffects.push("color_grading");
    } else if (flags.colorGrading) {
      skippedEffects.push("color_grading");
    }
  }

  // =========================================================================
  // STAGE 7A: PROFILE A CONTROLLED EDGE ENHANCEMENT (Sobel + Multiply 20–40%)
  // =========================================================================
  if (flags.edgeEnhancement && p.edgeOpacity > 0) {
    const edgeDetector = available.has("sobel")
      ? "sobel"
      : available.has("edgedetect")
        ? "edgedetect=low=0.12:high=0.35"
        : null;

    if (
      edgeDetector &&
      hasAllFilters(available, ["split", "format", "lutrgb", "negate", "blend"])
    ) {
      if (edgeDetector !== "sobel") {
        fallbackDisclosures.push(
          "Stage 'edge_enhancement': filter 'sobel' tidak tersedia; menggunakan fallback 'edgedetect'."
        );
      }
      const preBlur = resolveBlurFilter(p.edgePreBlurSigma, "edge_preblur");
      const baseLbl = nextLabel("ebase");
      const srcLbl = nextLabel("esrc");
      const maskLbl = nextLabel("emask");
      const outLbl = nextLabel("eout");

      const edgeSteps = [
        "format=gray",
        ...(preBlur ? [preBlur] : []),
        edgeDetector,
        `format=rgb24`,
        `lutrgb=r='if(gt(val,${p.edgeThreshold}),min(255,(val-${p.edgeThreshold})*1.55),0)':g='if(gt(val,${p.edgeThreshold}),min(255,(val-${p.edgeThreshold})*1.55),0)':b='if(gt(val,${p.edgeThreshold}),min(255,(val-${p.edgeThreshold})*1.55),0)'`,
        "negate",
      ];

      filterParts.push(`${currentLabel}split=2${baseLbl}${srcLbl}`);
      filterParts.push(`${srcLbl}${edgeSteps.join(",")}${maskLbl}`);
      filterParts.push(
        `${baseLbl}${maskLbl}blend=all_mode=multiply:all_opacity=${fmt(p.edgeOpacity, 3)}${outLbl}`
      );
      currentLabel = outLbl;
      appliedEffects.push("edge_enhancement");
    } else {
      skippedEffects.push("edge_enhancement");
      fallbackDisclosures.push(
        "Stage 'edge_enhancement' dinonaktifkan: filter edge/blend tidak lengkap pada binary FFmpeg."
      );
    }
  }

  // =========================================================================
  // STAGE 7B: PROFILE B COLORED LINEART (Dark-Brown / Maroon Tone via Sobel + Multiply)
  // =========================================================================
  if (flags.coloredLineart && p.coloredLineartOpacity > 0) {
    const edgeDetector = available.has("sobel")
      ? "sobel"
      : available.has("edgedetect")
        ? "edgedetect=low=0.14:high=0.38"
        : null;

    if (
      edgeDetector &&
      hasAllFilters(available, ["split", "format", "lutrgb", "negate", "blend"])
    ) {
      const preBlur = resolveBlurFilter(p.edgePreBlurSigma, "colored_lineart_preblur");
      const [lr, lg, lb] = p.coloredLineartRgb;
      const baseLbl = nextLabel("clbase");
      const srcLbl = nextLabel("clsrc");
      const maskLbl = nextLabel("clmask");
      const outLbl = nextLabel("clout");

      const steps = [
        "format=gray",
        ...(preBlur ? [preBlur] : []),
        edgeDetector,
        "format=rgb24",
        `lutrgb=r='if(gt(val,${p.edgeThreshold}),min(255,(val-${p.edgeThreshold})*1.45),0)':g='if(gt(val,${p.edgeThreshold}),min(255,(val-${p.edgeThreshold})*1.45),0)':b='if(gt(val,${p.edgeThreshold}),min(255,(val-${p.edgeThreshold})*1.45),0)'`,
        "negate",
        // Remap black edges (0) to warm dark-brown/maroon ink [lr, lg, lb] while keeping background pure white (255)
        `lutrgb=r='max(${lr},val)':g='max(${lg},val)':b='max(${lb},val)'`,
      ];

      filterParts.push(`${currentLabel}split=2${baseLbl}${srcLbl}`);
      filterParts.push(`${srcLbl}${steps.join(",")}${maskLbl}`);
      filterParts.push(
        `${baseLbl}${maskLbl}blend=all_mode=multiply:all_opacity=${fmt(p.coloredLineartOpacity, 3)}${outLbl}`
      );
      currentLabel = outLbl;
      appliedEffects.push("colored_lineart");
    } else {
      skippedEffects.push("colored_lineart");
      fallbackDisclosures.push(
        "Stage 'colored_lineart' dinonaktifkan: filter edge/blend tidak lengkap pada binary FFmpeg."
      );
    }
  }

  // =========================================================================
  // STAGE 8A: PROFILE A BLOOM & RIM LIGHT (Luminance Threshold + Blur + Screen)
  // =========================================================================
  if (flags.bloomRimLight && p.bloomOpacity > 0) {
    const blurFilter = resolveBlurFilter(p.bloomSigma, "bloom_rim_light");
    if (blurFilter && hasAllFilters(available, ["split", "lutrgb", "blend"])) {
      const baseLbl = nextLabel("bbase");
      const srcLbl = nextLabel("bsrc");
      const glowLbl = nextLabel("bglow");
      const outLbl = nextLabel("bout");

      filterParts.push(`${currentLabel}split=2${baseLbl}${srcLbl}`);
      filterParts.push(
        `${srcLbl}lutrgb=r='if(gt(val,${p.bloomThreshold}),min(255,(val-${p.bloomThreshold})*2.2),0)':g='if(gt(val,${p.bloomThreshold}),min(255,(val-${p.bloomThreshold})*2.2),0)':b='if(gt(val,${p.bloomThreshold}),min(255,(val-${p.bloomThreshold})*2.2),0)',${blurFilter}${glowLbl}`
      );
      filterParts.push(
        `${baseLbl}${glowLbl}blend=all_mode=screen:all_opacity=${fmt(p.bloomOpacity, 3)}${outLbl}`
      );
      currentLabel = outLbl;
      appliedEffects.push("bloom_rim_light");
    } else if (blurFilter) {
      skippedEffects.push("bloom_rim_light");
      fallbackDisclosures.push(
        "Stage 'bloom_rim_light' dinonaktifkan: filter 'lutrgb' atau 'blend' tidak tersedia."
      );
    }
  }

  // =========================================================================
  // STAGE 8B: PROFILE B SUBTLE DIFFUSION / ORTON EFFECT (8–18% controlled glow)
  // =========================================================================
  if (flags.softDiffusion && p.diffusionOpacity > 0) {
    const blurFilter = resolveBlurFilter(p.diffusionSigma, "soft_diffusion");
    if (blurFilter && hasAllFilters(available, ["split", "blend"])) {
      const baseLbl = nextLabel("obase");
      const srcLbl = nextLabel("osrc");
      const softLbl = nextLabel("osoft");
      const outLbl = nextLabel("oout");

      const eqSuffix = available.has("eq") ? ",eq=brightness=0.01:saturation=1.03" : "";
      filterParts.push(`${currentLabel}split=2${baseLbl}${srcLbl}`);
      filterParts.push(`${srcLbl}${blurFilter}${eqSuffix}${softLbl}`);
      filterParts.push(
        `${baseLbl}${softLbl}blend=all_mode=softlight:all_opacity=${fmt(p.diffusionOpacity, 3)}${outLbl}`
      );
      currentLabel = outLbl;
      appliedEffects.push("soft_diffusion_orton");
    } else if (blurFilter) {
      skippedEffects.push("soft_diffusion_orton");
      fallbackDisclosures.push(
        "Stage 'soft_diffusion_orton' dinonaktifkan: filter 'blend' tidak tersedia."
      );
    }
  }

  // =========================================================================
  // STAGE 9: OPTIONAL PAPER / WATERCOLOR TEXTURE OVERLAY (Disabled by default)
  // =========================================================================
  if (flags.paperTexture && p.paperTextureOpacity > 0) {
    if (
      typeof input.paperTextureInputIndex === "number" &&
      input.paperTextureInputIndex >= 0 &&
      hasAllFilters(available, ["scale", "setsar", "fps", "format", "blend"])
    ) {
      const texLbl = nextLabel("tex");
      const outLbl = nextLabel("texout");
      const blendMode =
        p.paperTextureBlendMode === "multiply" || p.paperTextureBlendMode === "overlay"
          ? p.paperTextureBlendMode
          : "softlight";
      const cadencePrefix =
        p.paperTextureCadence === "held_6fps" ? `fps=6,fps=${fps}` : `fps=${fps}`;

      filterParts.push(
        `[${input.paperTextureInputIndex}:v]scale=${width}:${height}:flags=lanczos,setsar=1,${cadencePrefix},format=rgb24${texLbl}`
      );
      filterParts.push(
        `${currentLabel}${texLbl}blend=all_mode=${blendMode}:all_opacity=${fmt(p.paperTextureOpacity, 3)}:shortest=1${outLbl}`
      );
      currentLabel = outLbl;
      appliedEffects.push(`paper_texture_${blendMode}_${p.paperTextureCadence}`);
    } else {
      skippedEffects.push("paper_texture");
      fallbackDisclosures.push(
        "Stage 'paper_texture' dilewati: input tekstur kertas atau filter 'blend' tidak tersedia."
      );
    }
  }

  // Convert cleanly back to yuv420p BEFORE film grain, vignette, subtitles, branding & libx264
  if (usedRgbDomain && available.has("format")) {
    const yuvLabel = nextLabel("yuv");
    filterParts.push(`${currentLabel}format=yuv420p${yuvLabel}`);
    currentLabel = yuvLabel;
  }

  // =========================================================================
  // STAGE 10: SUBTLE ANIMATED FILM GRAIN (Profile A)
  // =========================================================================
  if (flags.filmGrain && p.grainStrength > 0) {
    if (available.has("noise")) {
      const grainLbl = nextLabel("grain");
      filterParts.push(`${currentLabel}noise=alls=${p.grainStrength}:allf=t+u${grainLbl}`);
      currentLabel = grainLbl;
      appliedEffects.push("film_grain");
    } else {
      skippedEffects.push("film_grain");
      fallbackDisclosures.push(
        "Stage 'film_grain' dinonaktifkan: filter 'noise' tidak tersedia pada binary FFmpeg."
      );
    }
  }

  // =========================================================================
  // STAGE 11: ASPECT-RATIO-AWARE SUBTLE VIGNETTE (Profile A)
  // =========================================================================
  if (flags.vignette) {
    if (available.has("vignette")) {
      const divisor =
        aspectRatio === "9:16"
          ? p.vignetteAngleDivisor9x16
          : p.vignetteAngleDivisor16x9;
      const vigLbl = nextLabel("vig");
      filterParts.push(`${currentLabel}vignette=angle=PI/${fmt(divisor, 2)}:mode=forward${vigLbl}`);
      currentLabel = vigLbl;
      appliedEffects.push("vignette");
    } else {
      skippedEffects.push("vignette");
      fallbackDisclosures.push(
        "Stage 'vignette' dinonaktifkan: filter 'vignette' tidak tersedia pada binary FFmpeg."
      );
    }
  }

  return {
    filterParts,
    outputLabel: currentLabel,
    appliedEffects,
    skippedEffects,
    fallbackDisclosures,
    usedRgbDomain,
  };
}

export interface AssembledOutputVerification {
  verified: boolean;
  fileExists: boolean;
  fileSizeBytes: number;
  formatName: string | null;
  videoCodec: string | null;
  audioCodec: string | null;
  width: number;
  height: number;
  aspectRatioValid: boolean;
  fps: number;
  durationSeconds: number;
  audioDurationSeconds: number | null;
  audioSyncDriftSeconds: number | null;
  hasVideoStream: boolean;
  hasAudioStream: boolean;
  issues: string[];
}

function parseFrameRateFraction(raw: unknown): number {
  if (typeof raw !== "string" || !raw.trim()) return 0;
  const parts = raw.trim().split("/");
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Math.round((num / den) * 1000) / 1000;
    }
  }
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
}

/**
 * Mandatory post-render output verifier using `ffprobe` (`shell: false`, Section 11.2).
 * NEVER marks an assembly successful merely because FFmpeg returned exit code 0:
 * inspects actual file existence, size, MP4 readability, video codec (`h264`),
 * exact width/height, FPS, duration, audio codec (`aac`), and A/V sync drift.
 */
export interface DurationValidationInput {
  requestedDurationSeconds: number;
  plannedDurationSeconds: number;
  actualDurationSeconds: number;
  expectedClipCount: number;
  assembledClipCount: number;
  requestedVideoCount?: number;
}

export interface DurationValidationOutcome {
  requestedDurationSeconds: number;
  plannedDurationSeconds: number;
  actualDurationSeconds: number;
  deltaSeconds: number;
  withinOneSecond: boolean;
  expectedClipCount: number;
  assembledClipCount: number;
  requestedVideoCount: number;
  actualFinalVideoCount: 1;
  passed: boolean;
  issues: string[];
}

/**
 * Deterministic end-to-end output duration validator.
 *
 * Enforces:
 *   - NEVER marks an incomplete render (missing/failed clip) as completed.
 *   - NEVER fakes duration metadata or pads with black screens/silence.
 *   - Rejects truncated or wildly drifted renders (`actual < planned * 0.85` or
 *     `|actual - planned| > max(1.5s, planned * 0.12)`).
 *   - Records exact `deltaSeconds` and whether actual duration hit `<= 1.0s` tolerance.
 */
export function validateAssembledOutputDuration(
  params: DurationValidationInput
): DurationValidationOutcome {
  const issues: string[] = [];
  const requested = Math.max(1, Math.round(params.requestedDurationSeconds * 100) / 100);
  const planned = Math.max(1, Math.round(params.plannedDurationSeconds * 100) / 100);
  const actual = Math.max(0, Math.round(params.actualDurationSeconds * 100) / 100);
  const expectedClips = Math.max(1, Math.round(params.expectedClipCount));
  const assembledClips = Math.max(0, Math.round(params.assembledClipCount));
  const requestedVideoCount = Math.max(1, Math.round(params.requestedVideoCount ?? 1));

  if (assembledClips < expectedClips) {
    issues.push(
      `Incomplete clip assembly: only ${assembledClips}/${expectedClips} clip(s) were assembled. Missing/failed clips cannot be marked completed.`
    );
  }
  if (actual <= 0) {
    issues.push("Assembled output reports 0s duration from ffprobe.");
  }

  const deltaSeconds = Math.round((actual - planned) * 100) / 100;
  const maxAllowedDeviation = Math.max(1.5, Math.round(planned * 0.12 * 100) / 100);
  if (actual > 0 && actual < planned * 0.85) {
    issues.push(
      `Assembled duration ${actual}s is severely truncated vs planned ${planned}s (requested=${requested}s, min acceptable=${Math.round(planned * 0.85 * 100) / 100}s).`
    );
  } else if (actual > 0 && Math.abs(deltaSeconds) > maxAllowedDeviation) {
    issues.push(
      `Assembled duration ${actual}s deviates by ${deltaSeconds}s from planned ${planned}s (max tolerance ±${maxAllowedDeviation}s).`
    );
  }

  return {
    requestedDurationSeconds: requested,
    plannedDurationSeconds: planned,
    actualDurationSeconds: actual,
    deltaSeconds,
    withinOneSecond: Math.abs(actual - requested) <= 1.0,
    expectedClipCount: expectedClips,
    assembledClipCount: assembledClips,
    requestedVideoCount,
    actualFinalVideoCount: 1,
    passed: issues.length === 0,
    issues,
  };
}

export async function verifyAssembledVideoOutputWithFfprobe(params: {
  outputPath: string;
  expectedWidth: number;
  expectedHeight: number;
  expectedFps: number;
  expectedMinDurationSeconds?: number;
  expectedMaxDurationSeconds?: number;
  expectAudioStream: boolean;
  ffprobeBinary?: string;
}): Promise<AssembledOutputVerification> {
  const ffprobeBinary = params.ffprobeBinary ?? "ffprobe";
  const issues: string[] = [];

  let fileSizeBytes = 0;
  try {
    const stat = await fsp.stat(params.outputPath);
    if (!stat.isFile() || stat.size <= 0) {
      issues.push("Output video file is missing or 0 bytes.");
    } else {
      fileSizeBytes = stat.size;
    }
  } catch {
    issues.push("Output video file does not exist on disk.");
  }

  if (issues.length > 0) {
    return {
      verified: false,
      fileExists: false,
      fileSizeBytes: 0,
      formatName: null,
      videoCodec: null,
      audioCodec: null,
      width: 0,
      height: 0,
      aspectRatioValid: false,
      fps: 0,
      durationSeconds: 0,
      audioDurationSeconds: null,
      audioSyncDriftSeconds: null,
      hasVideoStream: false,
      hasAudioStream: false,
      issues,
    };
  }

  let parsed: {
    format?: { format_name?: string; duration?: string };
    streams?: Array<Record<string, unknown>>;
  };
  try {
    const { stdout } = await execFileAsync(
      ffprobeBinary,
      [
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        params.outputPath,
      ],
      {
        shell: false,
        timeout: 20_000,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      }
    );
    parsed = JSON.parse(stdout || "{}") as typeof parsed;
  } catch (err) {
    throw new ProviderError({
      provider: "ffmpeg",
      code: "TASK_FAILED",
      retryable: true,
      message: `ffprobe output verification failed: ${err instanceof Error ? err.message : "unreadable output"}`,
      cause: err,
    });
  }

  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const vStream = streams.find((s) => s.codec_type === "video") ?? null;
  const aStream = streams.find((s) => s.codec_type === "audio") ?? null;

  const formatName =
    typeof parsed.format?.format_name === "string" ? parsed.format.format_name : null;
  const formatDuration = Number(parsed.format?.duration ?? 0);
  const videoDuration = vStream ? Number(vStream.duration ?? formatDuration) : 0;
  const durationSeconds =
    Number.isFinite(formatDuration) && formatDuration > 0
      ? Math.round(formatDuration * 1000) / 1000
      : Number.isFinite(videoDuration) && videoDuration > 0
        ? Math.round(videoDuration * 1000) / 1000
        : 0;

  const videoCodec = typeof vStream?.codec_name === "string" ? vStream.codec_name : null;
  const audioCodec = typeof aStream?.codec_name === "string" ? aStream.codec_name : null;
  const width = vStream ? Math.round(Number(vStream.width ?? 0)) : 0;
  const height = vStream ? Math.round(Number(vStream.height ?? 0)) : 0;
  const fps = vStream
    ? parseFrameRateFraction(vStream.r_frame_rate ?? vStream.avg_frame_rate)
    : 0;

  const expectedRatio = params.expectedWidth / Math.max(1, params.expectedHeight);
  const actualRatio = width / Math.max(1, height);
  const aspectRatioValid =
    width > 0 && height > 0 && Math.abs(actualRatio - expectedRatio) <= 0.02;

  if (!vStream) {
    issues.push("Output file contains no video stream.");
  } else {
    if (videoCodec !== "h264") {
      issues.push(`Expected h264 video codec, got '${videoCodec ?? "unknown"}'.`);
    }
    if (width !== params.expectedWidth || height !== params.expectedHeight) {
      issues.push(
        `Expected ${params.expectedWidth}x${params.expectedHeight}, got ${width}x${height}.`
      );
    }
    if (!aspectRatioValid) {
      issues.push(`Invalid aspect ratio (${width}x${height}).`);
    }
    if (Math.abs(fps - params.expectedFps) > 1.0) {
      issues.push(`Expected ~${params.expectedFps} FPS, got ${fps} FPS.`);
    }
  }

  const minDur = Math.max(0.5, params.expectedMinDurationSeconds ?? 0.5);
  if (durationSeconds < minDur) {
    issues.push(
      `Output duration ${durationSeconds}s is shorter than minimum expected ${minDur}s.`
    );
  }
  if (
    typeof params.expectedMaxDurationSeconds === "number" &&
    Number.isFinite(params.expectedMaxDurationSeconds) &&
    params.expectedMaxDurationSeconds > minDur &&
    durationSeconds > params.expectedMaxDurationSeconds
  ) {
    issues.push(
      `Output duration ${durationSeconds}s exceeds maximum expected ${params.expectedMaxDurationSeconds}s.`
    );
  }

  let audioDurationSeconds: number | null = null;
  let audioSyncDriftSeconds: number | null = null;

  if (params.expectAudioStream) {
    if (!aStream) {
      issues.push("Expected audio stream is missing from assembled output.");
    } else {
      if (audioCodec !== "aac") {
        issues.push(`Expected aac audio codec, got '${audioCodec ?? "unknown"}'.`);
      }
      const rawAudioDur = Number(aStream.duration ?? formatDuration);
      if (Number.isFinite(rawAudioDur) && rawAudioDur > 0) {
        audioDurationSeconds = Math.round(rawAudioDur * 1000) / 1000;
        audioSyncDriftSeconds =
          Math.round(Math.abs(audioDurationSeconds - durationSeconds) * 1000) / 1000;
        if (audioSyncDriftSeconds > 1.5) {
          issues.push(
            `Audio/video sync drift ${audioSyncDriftSeconds}s exceeds 1.5s tolerance (video=${durationSeconds}s, audio=${audioDurationSeconds}s).`
          );
        }
      }
    }
  }

  return {
    verified: issues.length === 0,
    fileExists: true,
    fileSizeBytes,
    formatName,
    videoCodec,
    audioCodec,
    width,
    height,
    aspectRatioValid,
    fps,
    durationSeconds,
    audioDurationSeconds,
    audioSyncDriftSeconds,
    hasVideoStream: Boolean(vStream),
    hasAudioStream: Boolean(aStream),
    issues,
  };
}
