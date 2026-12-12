/**
 * SHAA Productions — Standalone Local FFmpeg Worker Compositing, Motion & Output Verifier.
 *
 * Zero external dependencies (Node built-ins only). Mirrors `src/lib/worker/compositing-engine.ts`,
 * `src/lib/worker/paper-textures.ts`, and `src/lib/production/anime-motion.ts` 1:1 so the
 * standalone local manual FFmpeg worker (`scripts/ffmpeg-worker.mjs`) executes the exact same
 * Profile A (Informational), Profile B (Entertainment Cinematic Painterly Anime), Animate-on-Twos 12-in-24
 * motion cadence, legacy preset normalization, filter capability probing/fallback, and mandatory `ffprobe` verification.
 */

import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";

export const LEGACY_ENTERTAINMENT_INTENSITY_MAP = Object.freeze({
  soft_storybook: "soft_painterly",
  classic_storybook: "cinematic_painterly",
  expressive_storybook: "expressive_painterly",
});

export const LEGACY_ENTERTAINMENT_PALETTE_MAP = Object.freeze({
  gentle_emotional: "emotional_evening",
});

export const ENTERTAINMENT_INTENSITY_IDS = Object.freeze([
  "soft_painterly",
  "cinematic_painterly",
  "expressive_painterly",
]);

export const INFORMATIONAL_INTENSITY_IDS = Object.freeze([
  "soft_informative",
  "cinematic_informative",
  "dramatic_informative",
]);

export const ENTERTAINMENT_PALETTE_IDS = Object.freeze([
  "warm_daylight",
  "soft_sunset",
  "indoor_warm",
  "cool_daylight",
  "rainy_atmosphere",
  "emotional_evening",
  "night_fantasy",
  "comedic_bright",
]);

export function normalizeVisualIntensityId(val) {
  if (typeof val !== "string" || !val) return null;
  if (INFORMATIONAL_INTENSITY_IDS.includes(val) || ENTERTAINMENT_INTENSITY_IDS.includes(val)) {
    return val;
  }
  return LEGACY_ENTERTAINMENT_INTENSITY_MAP[val] ?? null;
}

export function normalizeEntertainmentPaletteId(val) {
  if (typeof val !== "string" || !val) return null;
  if (ENTERTAINMENT_PALETTE_IDS.includes(val)) return val;
  return LEGACY_ENTERTAINMENT_PALETTE_MAP[val] ?? null;
}

/**
 * Normalizes any persisted or queued `visualProfile` payload (including legacy `*_storybook`
 * intensities & `gentle_emotional` palette) identically to TypeScript `visual-profiles.ts`.
 */
export function normalizeVisualProfileConfig(visualProfile) {
  if (!visualProfile || typeof visualProfile !== "object") return null;
  const normalizedIntensity =
    normalizeVisualIntensityId(visualProfile.intensity) ?? visualProfile.intensity;
  const normalizedPalette =
    visualProfile.entertainmentPalette !== undefined && visualProfile.entertainmentPalette !== null
      ? (normalizeEntertainmentPaletteId(visualProfile.entertainmentPalette) ??
          visualProfile.entertainmentPalette)
      : (visualProfile.entertainmentPalette ?? null);
  return {
    ...visualProfile,
    intensity: normalizedIntensity,
    entertainmentPalette: normalizedPalette,
  };
}

const execFileAsync = promisify(execFile);

const FILTER_CACHE_TTL_MS = 10 * 60 * 1000;
const filterCapabilityCache = new Map();

export const DEFAULT_ASSUMED_FFMPEG_FILTERS = new Set([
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

const PAPER_TEXTURE_SPECS = [
  {
    index: 0,
    fileName: "paper-warm-grain-01.png",
    seed: 104729,
    warmBias: [242, 237, 228],
    fiberAmplitude: 11,
    washAmplitude: 7,
  },
  {
    index: 1,
    fileName: "paper-coldpress-02.png",
    seed: 224737,
    warmBias: [240, 234, 224],
    fiberAmplitude: 14,
    washAmplitude: 9,
  },
  {
    index: 2,
    fileName: "paper-cotton-wash-03.png",
    seed: 350377,
    warmBias: [238, 231, 221],
    fiberAmplitude: 16,
    washAmplitude: 11,
  },
  {
    index: 3,
    fileName: "paper-parchment-04.png",
    seed: 479909,
    warmBias: [241, 235, 225],
    fiberAmplitude: 13,
    washAmplitude: 8,
  },
];

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, Buffer.from(data)]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBytes, Buffer.from(data), crcBuf]);
}

function hash2d(x, y, seed) {
  let h =
    Math.imul(x | 0, 374761393) +
    Math.imul(y | 0, 668265263) +
    Math.imul(seed | 0, 1442695041);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h & 0xffff) / 0xffff;
}

function smoothNoise(x, y, cell, seed) {
  const gx = Math.floor(x / cell);
  const gy = Math.floor(y / cell);
  const fx = x / cell - gx;
  const fy = y / cell - gy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = hash2d(gx, gy, seed);
  const b = hash2d(gx + 1, gy, seed);
  const c = hash2d(gx, gy + 1, seed);
  const d = hash2d(gx + 1, gy + 1, seed);
  return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
}

export function generateOriginalPaperTexturePng(variantIndex = 0, dimensions = {}) {
  const spec = PAPER_TEXTURE_SPECS[variantIndex] ?? PAPER_TEXTURE_SPECS[0];
  const width = Math.max(64, Math.min(1280, Math.round(dimensions.width ?? 480)));
  const height = Math.max(64, Math.min(720, Math.round(dimensions.height ?? 270)));
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const coarseWash = smoothNoise(x, y, 42, spec.seed) - 0.5;
      const medTooth = smoothNoise(x, y, 12, spec.seed + 17) - 0.5;
      const fineGrain = hash2d(x, y, spec.seed + 53) - 0.5;
      const horizFiber = (smoothNoise(x * 0.25, y * 1.8, 7, spec.seed + 97) - 0.5) * 0.65;
      const vertFiber = (smoothNoise(x * 1.8, y * 0.25, 7, spec.seed + 131) - 0.5) * 0.45;
      const delta =
        coarseWash * spec.washAmplitude * 1.6 +
        medTooth * spec.fiberAmplitude * 1.15 +
        fineGrain * spec.fiberAmplitude * 0.75 +
        (horizFiber + vertFiber) * spec.fiberAmplitude * 0.8;

      const r = Math.max(198, Math.min(252, Math.round(spec.warmBias[0] + delta)));
      const g = Math.max(194, Math.min(250, Math.round(spec.warmBias[1] + delta * 0.96)));
      const b = Math.max(186, Math.min(246, Math.round(spec.warmBias[2] + delta * 0.92)));
      const px = rowStart + 1 + x * 3;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const idatPayload = zlib.deflateSync(raw, { level: 6 });
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return new Uint8Array(
    Buffer.concat([
      pngSig,
      makePngChunk("IHDR", ihdr),
      makePngChunk("IDAT", idatPayload),
      makePngChunk("IEND", Buffer.alloc(0)),
    ])
  );
}

export async function ensurePaperTextureAssetsInDir(targetDir, dimensions = {}) {
  await fsp.mkdir(targetDir, { recursive: true });
  const paths = [];
  for (const spec of PAPER_TEXTURE_SPECS) {
    const filePath = path.join(targetDir, spec.fileName);
    let exists = false;
    try {
      const stat = await fsp.stat(filePath);
      exists = stat.isFile() && stat.size > 100;
    } catch {
      exists = false;
    }
    if (!exists) {
      await fsp.writeFile(filePath, generateOriginalPaperTexturePng(spec.index, dimensions));
    }
    paths.push(filePath);
  }
  return paths;
}

export async function probeFfmpegAvailableFilters(ffmpegBinary = "ffmpeg") {
  const now = Date.now();
  const cached = filterCapabilityCache.get(ffmpegBinary);
  if (cached && cached.expiresAt > now) {
    return new Set(cached.filters);
  }
  try {
    const { stdout } = await execFileAsync(ffmpegBinary, ["-hide_banner", "-filters"], {
      shell: false,
      timeout: 10_000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
    const parsed = new Set();
    for (const line of String(stdout || "").split(/\r?\n/)) {
      const m = line.match(/^\s*[T.][S.][C.]?\s+([a-z0-9_]+)\s+/i);
      if (m && m[1]) parsed.add(m[1].toLowerCase());
    }
    if (parsed.size > 0) {
      filterCapabilityCache.set(ffmpegBinary, {
        expiresAt: now + FILTER_CACHE_TTL_MS,
        filters: parsed,
      });
      return new Set(parsed);
    }
  } catch {
    // Graceful empty fallback
  }
  return new Set();
}

export function classifyClipMotionCadence(clip, rawConfig = null) {
  const mode =
    rawConfig?.mode === "auto_smart" ||
    rawConfig?.mode === "animate_on_twos_12_in_24" ||
    rawConfig?.mode === "smooth_24fps"
      ? rawConfig.mode
      : "smooth_24fps";
  const outFps = Math.max(12, Math.min(60, Math.round(Number(rawConfig?.targetOutputFps) || 24)));
  const protectCameraPans = rawConfig?.protectCameraPans !== false;
  const protectLipSyncCloseups = rawConfig?.protectLipSyncCloseups !== false;
  const protectFastAction = rawConfig?.protectFastAction !== false;

  if (mode === "smooth_24fps" || outFps < 20) {
    return {
      clipOrder: clip.clipOrder,
      treatment: "camera_smooth_24fps",
      effectiveCharacterFps: 24,
      outputFps: outFps,
    };
  }

  const cameraText = `${clip.cameraDirection ?? ""} ${clip.shotType ?? ""}`.toLowerCase();
  const actionText = `${clip.promptVisual ?? ""}`.toLowerCase();
  const isRapidCameraPan =
    /\b(pan|panning|tracking|whip|sweep|dolly|orbit|fast zoom|tilt|follow shot|camera drift)\b/i.test(
      cameraText
    );
  const isCloseUp =
    /\b(close[\s_-]?up|extreme[\s_-]?close|ecu|facial|face focus|mouth)\b/i.test(
      `${cameraText} ${actionText}`
    );
  const isFastAction =
    /\b(sprint|running|dash|combat|clash|explosion|dodge|leap|fast action|rapid|chase)\b/i.test(
      `${cameraText} ${actionText}`
    );
  const hasDenseSpeech =
    Boolean(clip.hasSpokenDialogue) && ((Number(clip.dialogueWordCount) || 0) >= 8 || isCloseUp);

  if (protectLipSyncCloseups && hasDenseSpeech && isCloseUp) {
    return {
      clipOrder: clip.clipOrder,
      treatment: "lip_sync_protected_24fps",
      effectiveCharacterFps: 24,
      outputFps: outFps,
    };
  }
  if (protectCameraPans && isRapidCameraPan) {
    return {
      clipOrder: clip.clipOrder,
      treatment: "camera_smooth_24fps",
      effectiveCharacterFps: 24,
      outputFps: outFps,
    };
  }
  if (protectFastAction && isFastAction) {
    return {
      clipOrder: clip.clipOrder,
      treatment: "camera_smooth_24fps",
      effectiveCharacterFps: 24,
      outputFps: outFps,
    };
  }
  return {
    clipOrder: clip.clipOrder,
    treatment: "character_acting_twos_12_in_24",
    effectiveCharacterFps: 12,
    outputFps: outFps,
  };
}

function fmt(n, digits = 3) {
  const v = Number(n);
  return Number.isFinite(v) ? v.toFixed(digits) : "0";
}

function hasAll(set, list) {
  return list.every((k) => set.has(k));
}

export function buildModularCompositingFilterGraph({
  inputLabel,
  width,
  height,
  fps,
  aspectRatio,
  visualProfile,
  availableFilters = DEFAULT_ASSUMED_FFMPEG_FILTERS,
  paperTextureInputIndex = null,
}) {
  const filterParts = [];
  const appliedEffects = [];
  const skippedEffects = [];
  const fallbackDisclosures = [];

  if (!visualProfile || !visualProfile.flags || !visualProfile.flags.enabled) {
    return {
      filterParts: [],
      outputLabel: inputLabel,
      appliedEffects: [],
      skippedEffects: ["compositing_disabled"],
      fallbackDisclosures: [],
    };
  }

  const flags = visualProfile.flags;
  const p = visualProfile.params ?? {};

  const resolveBlur = (sigma, stageName) => {
    if (availableFilters.has("gblur")) return `gblur=sigma=${fmt(sigma, 2)}`;
    if (availableFilters.has("boxblur")) {
      const r = Math.max(1, Math.min(20, Math.round(sigma)));
      fallbackDisclosures.push(
        `Stage '${stageName}': 'gblur' tidak tersedia; fallback ke 'boxblur=${r}:1'.`
      );
      return `boxblur=${r}:1`;
    }
    skippedEffects.push(stageName);
    fallbackDisclosures.push(
      `Stage '${stageName}' dinonaktifkan: 'gblur'/'boxblur' tidak tersedia.`
    );
    return null;
  };

  let cur = inputLabel;
  let seq = 0;
  const lbl = (tag) => {
    seq += 1;
    return `[cmp_${tag}_${seq}]`;
  };

  const needsRgb =
    flags.colorGrading ||
    flags.liftedBlacks ||
    flags.edgeEnhancement ||
    flags.coloredLineart ||
    flags.bloomRimLight ||
    flags.softDiffusion ||
    (flags.paperTexture && typeof paperTextureInputIndex === "number" && paperTextureInputIndex >= 0);

  let usedRgb = false;
  if (needsRgb && availableFilters.has("format")) {
    const out = lbl("rgb");
    filterParts.push(`${cur}format=rgb24${out}`);
    cur = out;
    usedRgb = true;
  }

  if (flags.colorGrading || flags.liftedBlacks) {
    const chain = [];
    if (flags.colorGrading && availableFilters.has("eq")) {
      chain.push(
        `eq=contrast=${fmt(p.contrast ?? 1, 3)}:saturation=${fmt(p.saturation ?? 1, 3)}:gamma=${fmt(p.gamma ?? 1, 3)}:brightness=${fmt(p.brightness ?? 0, 3)}`
      );
    }
    if (flags.colorGrading && availableFilters.has("colorbalance")) {
      const [rs, gs, bs] = p.shadowTintRgb ?? [0, 0, 0];
      const [rm, gm, bm] = p.midtoneTintRgb ?? [0, 0, 0];
      const [rh, gh, bh] = p.highlightTintRgb ?? [0, 0, 0];
      chain.push(
        `colorbalance=rs=${fmt(rs, 3)}:gs=${fmt(gs, 3)}:bs=${fmt(bs, 3)}:rm=${fmt(rm, 3)}:gm=${fmt(gm, 3)}:bm=${fmt(bm, 3)}:rh=${fmt(rh, 3)}:gh=${fmt(gh, 3)}:bh=${fmt(bh, 3)}`
      );
    }
    if (flags.liftedBlacks && Number(p.blackLiftFloor) > 0 && availableFilters.has("curves")) {
      const lift = Number(p.blackLiftFloor);
      const rLift = Math.min(0.085, lift + 0.01);
      const gLift = Math.max(0.01, lift - 0.006);
      const bLift = Math.min(0.085, lift + 0.008);
      chain.push(
        `curves=r='0/${fmt(rLift, 3)} 0.25/0.27 0.78/0.80 1/0.99':g='0/${fmt(gLift, 3)} 0.25/0.255 0.78/0.79 1/0.985':b='0/${fmt(bLift, 3)} 0.25/0.25 0.78/0.78 1/0.965'`
      );
      appliedEffects.push("lifted_blacks");
    } else if (
      flags.colorGrading &&
      visualProfile.profile === "informational_anime" &&
      availableFilters.has("curves")
    ) {
      chain.push("curves=master='0/0 0.22/0.20 0.78/0.80 1/0.97'");
    } else if (
      flags.colorGrading &&
      visualProfile.profile === "entertainment_anime" &&
      availableFilters.has("curves")
    ) {
      chain.push("curves=master='0/0.012 0.22/0.215 0.78/0.805 1/0.985'");
    }
    if (chain.length > 0) {
      const out = lbl("grade");
      filterParts.push(`${cur}${chain.join(",")}${out}`);
      cur = out;
      if (flags.colorGrading) appliedEffects.push("color_grading");
    }
  }

  if (flags.edgeEnhancement && Number(p.edgeOpacity) > 0) {
    const det = availableFilters.has("sobel")
      ? "sobel"
      : availableFilters.has("edgedetect")
        ? "edgedetect=low=0.12:high=0.35"
        : null;
    if (det && hasAll(availableFilters, ["split", "format", "lutrgb", "negate", "blend"])) {
      const preBlur = resolveBlur(p.edgePreBlurSigma ?? 0.65, "edge_preblur");
      const th = Math.round(Number(p.edgeThreshold ?? 46));
      const bLbl = lbl("ebase");
      const sLbl = lbl("esrc");
      const mLbl = lbl("emask");
      const oLbl = lbl("eout");
      filterParts.push(`${cur}split=2${bLbl}${sLbl}`);
      filterParts.push(
        `${sLbl}${["format=gray", ...(preBlur ? [preBlur] : []), det, "format=rgb24", `lutrgb=r='if(gt(val,${th}),min(255,(val-${th})*1.55),0)':g='if(gt(val,${th}),min(255,(val-${th})*1.55),0)':b='if(gt(val,${th}),min(255,(val-${th})*1.55),0)'`, "negate"].join(",")}${mLbl}`
      );
      filterParts.push(
        `${bLbl}${mLbl}blend=all_mode=multiply:all_opacity=${fmt(p.edgeOpacity, 3)}${oLbl}`
      );
      cur = oLbl;
      appliedEffects.push("edge_enhancement");
    } else {
      skippedEffects.push("edge_enhancement");
    }
  }

  if (flags.coloredLineart && Number(p.coloredLineartOpacity) > 0) {
    const det = availableFilters.has("sobel")
      ? "sobel"
      : availableFilters.has("edgedetect")
        ? "edgedetect=low=0.14:high=0.38"
        : null;
    if (det && hasAll(availableFilters, ["split", "format", "lutrgb", "negate", "blend"])) {
      const preBlur = resolveBlur(p.edgePreBlurSigma ?? 0.65, "colored_lineart_preblur");
      const th = Math.round(Number(p.edgeThreshold ?? 50));
      const [lr, lg, lb] = p.coloredLineartRgb ?? [78, 44, 42];
      const bLbl = lbl("clbase");
      const sLbl = lbl("clsrc");
      const mLbl = lbl("clmask");
      const oLbl = lbl("clout");
      filterParts.push(`${cur}split=2${bLbl}${sLbl}`);
      filterParts.push(
        `${sLbl}${["format=gray", ...(preBlur ? [preBlur] : []), det, "format=rgb24", `lutrgb=r='if(gt(val,${th}),min(255,(val-${th})*1.45),0)':g='if(gt(val,${th}),min(255,(val-${th})*1.45),0)':b='if(gt(val,${th}),min(255,(val-${th})*1.45),0)'`, "negate", `lutrgb=r='max(${lr},val)':g='max(${lg},val)':b='max(${lb},val)'`].join(",")}${mLbl}`
      );
      filterParts.push(
        `${bLbl}${mLbl}blend=all_mode=multiply:all_opacity=${fmt(p.coloredLineartOpacity, 3)}${oLbl}`
      );
      cur = oLbl;
      appliedEffects.push("colored_lineart");
    } else {
      skippedEffects.push("colored_lineart");
    }
  }

  if (flags.bloomRimLight && Number(p.bloomOpacity) > 0) {
    const blur = resolveBlur(p.bloomSigma ?? 12, "bloom_rim_light");
    if (blur && hasAll(availableFilters, ["split", "lutrgb", "blend"])) {
      const th = Math.round(Number(p.bloomThreshold ?? 195));
      const bLbl = lbl("bbase");
      const sLbl = lbl("bsrc");
      const gLbl = lbl("bglow");
      const oLbl = lbl("bout");
      filterParts.push(`${cur}split=2${bLbl}${sLbl}`);
      filterParts.push(
        `${sLbl}lutrgb=r='if(gt(val,${th}),min(255,(val-${th})*2.2),0)':g='if(gt(val,${th}),min(255,(val-${th})*2.2),0)':b='if(gt(val,${th}),min(255,(val-${th})*2.2),0)',${blur}${gLbl}`
      );
      filterParts.push(
        `${bLbl}${gLbl}blend=all_mode=screen:all_opacity=${fmt(p.bloomOpacity, 3)}${oLbl}`
      );
      cur = oLbl;
      appliedEffects.push("bloom_rim_light");
    } else if (blur) {
      skippedEffects.push("bloom_rim_light");
    }
  }

  if (flags.softDiffusion && Number(p.diffusionOpacity) > 0) {
    const blur = resolveBlur(p.diffusionSigma ?? 6, "soft_diffusion");
    if (blur && hasAll(availableFilters, ["split", "blend"])) {
      const bLbl = lbl("obase");
      const sLbl = lbl("osrc");
      const dLbl = lbl("osoft");
      const oLbl = lbl("oout");
      const eqSuf = availableFilters.has("eq") ? ",eq=brightness=0.01:saturation=1.03" : "";
      filterParts.push(`${cur}split=2${bLbl}${sLbl}`);
      filterParts.push(`${sLbl}${blur}${eqSuf}${dLbl}`);
      filterParts.push(
        `${bLbl}${dLbl}blend=all_mode=softlight:all_opacity=${fmt(p.diffusionOpacity, 3)}${oLbl}`
      );
      cur = oLbl;
      appliedEffects.push("soft_diffusion_orton");
    } else if (blur) {
      skippedEffects.push("soft_diffusion_orton");
    }
  }

  if (flags.paperTexture && Number(p.paperTextureOpacity) > 0) {
    if (
      typeof paperTextureInputIndex === "number" &&
      paperTextureInputIndex >= 0 &&
      hasAll(availableFilters, ["scale", "setsar", "fps", "format", "blend"])
    ) {
      const tLbl = lbl("tex");
      const oLbl = lbl("texout");
      const blendMode =
        p.paperTextureBlendMode === "multiply" || p.paperTextureBlendMode === "overlay"
          ? p.paperTextureBlendMode
          : "softlight";
      const cad = p.paperTextureCadence === "held_6fps" ? `fps=6,fps=${fps}` : `fps=${fps}`;
      filterParts.push(
        `[${paperTextureInputIndex}:v]scale=${width}:${height}:flags=lanczos,setsar=1,${cad},format=rgb24${tLbl}`
      );
      filterParts.push(
        `${cur}${tLbl}blend=all_mode=${blendMode}:all_opacity=${fmt(p.paperTextureOpacity, 3)}:shortest=1${oLbl}`
      );
      cur = oLbl;
      appliedEffects.push(`paper_texture_${blendMode}_${p.paperTextureCadence || "static"}`);
    } else {
      skippedEffects.push("paper_texture");
    }
  }

  if (usedRgb && availableFilters.has("format")) {
    const out = lbl("yuv");
    filterParts.push(`${cur}format=yuv420p${out}`);
    cur = out;
  }

  if (flags.filmGrain && Number(p.grainStrength) > 0) {
    if (availableFilters.has("noise")) {
      const out = lbl("grain");
      filterParts.push(`${cur}noise=alls=${Math.round(Number(p.grainStrength))}:allf=t+u${out}`);
      cur = out;
      appliedEffects.push("film_grain");
    } else {
      skippedEffects.push("film_grain");
    }
  }

  if (flags.vignette) {
    if (availableFilters.has("vignette")) {
      const div =
        aspectRatio === "9:16"
          ? Number(p.vignetteAngleDivisor9x16 ?? 7.5)
          : Number(p.vignetteAngleDivisor16x9 ?? 5.8);
      const out = lbl("vig");
      filterParts.push(`${cur}vignette=angle=PI/${fmt(div, 2)}:mode=forward${out}`);
      cur = out;
      appliedEffects.push("vignette");
    } else {
      skippedEffects.push("vignette");
    }
  }

  return {
    filterParts,
    outputLabel: cur,
    appliedEffects,
    skippedEffects,
    fallbackDisclosures,
  };
}

function parseFrameRateFraction(raw) {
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

export async function verifyAssembledVideoOutputWithFfprobe({
  outputPath,
  expectedWidth,
  expectedHeight,
  expectedFps,
  expectedMinDurationSeconds = 0.5,
  expectAudioStream = false,
  ffprobeBinary = "ffprobe",
}) {
  const issues = [];
  let fileSizeBytes = 0;
  try {
    const stat = await fsp.stat(outputPath);
    if (!stat.isFile() || stat.size <= 0) issues.push("Output video missing or empty.");
    else fileSizeBytes = stat.size;
  } catch {
    issues.push("Output video file does not exist.");
  }

  if (issues.length > 0) {
    return {
      verified: false,
      fileExists: false,
      fileSizeBytes: 0,
      issues,
    };
  }

  const { stdout } = await execFileAsync(
    ffprobeBinary,
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", outputPath],
    { shell: false, timeout: 20_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }
  );
  const parsed = JSON.parse(stdout || "{}");
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const vStream = streams.find((s) => s.codec_type === "video") ?? null;
  const aStream = streams.find((s) => s.codec_type === "audio") ?? null;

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

  if (!vStream) {
    issues.push("Output contains no video stream.");
  } else {
    if (videoCodec !== "h264") issues.push(`Expected h264 video codec, got '${videoCodec}'.`);
    if (width !== expectedWidth || height !== expectedHeight) {
      issues.push(`Expected ${expectedWidth}x${expectedHeight}, got ${width}x${height}.`);
    }
    if (Math.abs(fps - expectedFps) > 1.0) {
      issues.push(`Expected ~${expectedFps} FPS, got ${fps} FPS.`);
    }
  }
  if (durationSeconds < Math.max(0.5, expectedMinDurationSeconds)) {
    issues.push(`Output duration ${durationSeconds}s below minimum ${expectedMinDurationSeconds}s.`);
  }

  let audioDurationSeconds = null;
  let audioSyncDriftSeconds = null;
  if (expectAudioStream) {
    if (!aStream) {
      issues.push("Expected audio stream missing.");
    } else {
      if (audioCodec !== "aac") issues.push(`Expected aac audio codec, got '${audioCodec}'.`);
      const rawAudioDur = Number(aStream.duration ?? formatDuration);
      if (Number.isFinite(rawAudioDur) && rawAudioDur > 0) {
        audioDurationSeconds = Math.round(rawAudioDur * 1000) / 1000;
        audioSyncDriftSeconds =
          Math.round(Math.abs(audioDurationSeconds - durationSeconds) * 1000) / 1000;
        if (audioSyncDriftSeconds > 1.5) {
          issues.push(`A/V sync drift ${audioSyncDriftSeconds}s exceeds 1.5s.`);
        }
      }
    }
  }

  return {
    verified: issues.length === 0,
    fileExists: true,
    fileSizeBytes,
    formatName: typeof parsed.format?.format_name === "string" ? parsed.format.format_name : null,
    videoCodec,
    audioCodec,
    width,
    height,
    fps,
    durationSeconds,
    audioDurationSeconds,
    audioSyncDriftSeconds,
    hasVideoStream: Boolean(vStream),
    hasAudioStream: Boolean(aStream),
    issues,
  };
}
