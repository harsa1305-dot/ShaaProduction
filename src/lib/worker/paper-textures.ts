import fsp from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";

/**
 * SHAA Productions — Original Procedural Watercolor / Paper Texture Generator (Phase 2 B1).
 *
 * Zero copyrighted assets, zero external npm dependencies.
 * Generates 4 reusable deterministic cold-press watercolor paper PNG sheets using
 * pure-Node PNG encoding (`node:zlib`) with organic multi-octave fiber & tooth variation:
 *
 *   0: `paper-warm-grain-01.png`   — Fine warm cold-press grain (Soft Storybook default)
 *   1: `paper-coldpress-02.png`    — Medium cotton watercolor tooth (Classic Storybook default)
 *   2: `paper-cotton-wash-03.png`  — Organic soft wash fibers (Expressive Storybook default)
 *   3: `paper-parchment-04.png`    — Subtle warm archival paper fiber (4th held-frame variation)
 *
 * Values stay tightly centered around neutral-warm midtones (212–248) so Soft Light / Multiply
 * compositing at 15–25% opacity NEVER obscures faces, subtitles, or lineart and NEVER flickers.
 */

export const PAPER_TEXTURE_FILENAMES = [
  "paper-warm-grain-01.png",
  "paper-coldpress-02.png",
  "paper-cotton-wash-03.png",
  "paper-parchment-04.png",
] as const;

export interface PaperTextureSpec {
  index: 0 | 1 | 2 | 3;
  fileName: (typeof PAPER_TEXTURE_FILENAMES)[number];
  seed: number;
  warmBias: readonly [number, number, number];
  fiberAmplitude: number;
  washAmplitude: number;
}

export const ORIGINAL_PAPER_TEXTURE_SPECS: readonly PaperTextureSpec[] = [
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
] as const;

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

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, Buffer.from(data)]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBytes, Buffer.from(data), crcBuf]);
}

function hash2d(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h & 0xffff) / 0xffff;
}

function smoothNoise(x: number, y: number, cell: number, seed: number): number {
  const gx = Math.floor(x / cell);
  const gy = Math.floor(y / cell);
  const fx = (x / cell) - gx;
  const fy = (y / cell) - gy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);

  const a = hash2d(gx, gy, seed);
  const b = hash2d(gx + 1, gy, seed);
  const c = hash2d(gx, gy + 1, seed);
  const d = hash2d(gx + 1, gy + 1, seed);

  return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
}

/**
 * Deterministically encodes an original RGB PNG paper/watercolor texture sheet.
 */
export function generateOriginalPaperTexturePng(
  variantIndex: 0 | 1 | 2 | 3 = 0,
  dimensions: { width?: number; height?: number } = {}
): Uint8Array {
  const spec = ORIGINAL_PAPER_TEXTURE_SPECS[variantIndex] ?? ORIGINAL_PAPER_TEXTURE_SPECS[0]!;
  const width = Math.max(64, Math.min(1280, Math.round(dimensions.width ?? 480)));
  const height = Math.max(64, Math.min(720, Math.round(dimensions.height ?? 270)));

  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // PNG filter type 0 (None)
    for (let x = 0; x < width; x += 1) {
      // Multi-octave organic cold-press watercolor tooth + subtle horizontal/vertical cotton fibers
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
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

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

/**
 * Ensures all 4 original reusable paper/watercolor textures exist on disk inside `targetDir`
 * and returns their ordered local file paths.
 */
export async function ensurePaperTextureAssetsInDir(
  targetDir: string,
  dimensions?: { width?: number; height?: number }
): Promise<string[]> {
  await fsp.mkdir(/*turbopackIgnore: true*/ targetDir, { recursive: true });
  const paths: string[] = [];

  for (const spec of ORIGINAL_PAPER_TEXTURE_SPECS) {
    const filePath = path.join(/*turbopackIgnore: true*/ targetDir, spec.fileName);
    let exists = false;
    try {
      const stat = await fsp.stat(/*turbopackIgnore: true*/ filePath);
      exists = stat.isFile() && stat.size > 100;
    } catch {
      exists = false;
    }

    if (!exists) {
      const pngBytes = generateOriginalPaperTexturePng(spec.index, dimensions);
      await fsp.writeFile(/*turbopackIgnore: true*/ filePath, pngBytes);
    }
    paths.push(filePath);
  }

  return paths;
}
