import {
  OFFICIAL_MASCOTS,
  type MascotSlug,
  type OfficialMascotSpec,
} from "@/lib/mascots/official-mascots";
import { ProviderError } from "@/lib/providers/errors";
import type { UnifiedVideoJobInput, VideoProviderId } from "@/lib/video/types";
import type { AnimeMotionMode } from "./anime-motion";
import { compileAnimeStyleLockedVideoPrompt } from "./anime-style-bible";
import type { ResolvedVisualProfileConfig } from "./visual-profiles";
import type {
  CharacterReferenceSummary,
  PlannedClipSpec,
  ProductionAspectRatio,
} from "./types";

const OFFICIAL_MASCOT_MAP = new Map<string, OfficialMascotSpec>(
  OFFICIAL_MASCOTS.map((m) => [m.slug, m])
);

const MAX_I2V_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB

export type SupportedI2vMime = "image/png" | "image/jpeg" | "image/webp";

export function isOfficialMascotSlug(slug: string): slug is MascotSlug {
  return OFFICIAL_MASCOT_MAP.has(slug.trim().toLowerCase());
}

/**
 * Returns canonical immutable visual lock prompt tokens for official mascots
 * (Neoz, Vara, Yuji) WITHOUT ever altering or replacing their official designs.
 */
export function buildOfficialMascotLockSummary(slug: MascotSlug): string {
  const m = OFFICIAL_MASCOT_MAP.get(slug)!;
  return `${m.name} (${m.gender}): hair=${m.visual.hair}; outfit=${m.visual.outfit}; eyes=${m.visual.eyes}; aura=${m.tagline.en}`;
}

export interface CharacterReferenceValidationResult {
  valid: boolean;
  lockedSlugs: string[];
  unlockedSlugs: string[];
  missingReferenceFileSlugs: string[];
  warnings: string[];
}

/**
 * Validates Character Identity Lock & visual reference paths for all characters appearing in clips.
 */
export function validateCharacterReferences(
  requiredSlugs: string[],
  registry: CharacterReferenceSummary[]
): CharacterReferenceValidationResult {
  const uniqueSlugs = [...new Set(requiredSlugs.map((s) => s.trim().toLowerCase()).filter(Boolean))];
  const bySlug = new Map(registry.map((c) => [c.slug.toLowerCase(), c]));

  const lockedSlugs: string[] = [];
  const unlockedSlugs: string[] = [];
  const missingReferenceFileSlugs: string[] = [];
  const warnings: string[] = [];

  for (const slug of uniqueSlugs) {
    const entry = bySlug.get(slug);
    if (!entry) {
      unlockedSlugs.push(slug);
      missingReferenceFileSlugs.push(slug);
      warnings.push(`Character '${slug}' is referenced in scene plan but has no Character Bible entry.`);
      continue;
    }

    if (entry.identityLocked) {
      lockedSlugs.push(slug);
    } else {
      unlockedSlugs.push(slug);
      warnings.push(`Character '${entry.name}' does not have Character Identity Lock enabled yet.`);
    }

    if (!entry.referenceStoragePath) {
      missingReferenceFileSlugs.push(slug);
      warnings.push(
        `Character '${entry.name}' has no uploaded visual reference image in private Storage (continuing with canonical text lock only).`
      );
    }
  }

  return {
    valid: unlockedSlugs.length === 0,
    lockedSlugs,
    unlockedSlugs,
    missingReferenceFileSlugs,
    warnings,
  };
}

/**
 * Formats concrete dialogue & lip-sync direction for MiniMax-H3 video generation.
 * - When `generateAudio` is `true` (native audio mode): explicitly embeds the exact speaker,
 *   language (`Indonesian` / `English`), emotion, and line so the video model does NOT
 *   hallucinate gibberish speech or mismatched speakers!
 * - When `generateAudio` is `false` (external Grok TTS voice-over mix): directs clean
 *   silent mouth-articulation and listener reaction timing matched to the external audio track.
 */
export function buildSpokenDialogueCueSummary(params: {
  dialogueCues?: PlannedClipSpec["dialogueCues"];
  audioDirection?: PlannedClipSpec["audioDirection"];
  generateAudio: boolean;
}): string | null {
  const cues = (params.dialogueCues ?? []).filter(
    (c) => typeof c.text === "string" && c.text.trim().length > 0
  );

  const soundscapeParts: string[] = [];
  if (params.generateAudio && params.audioDirection) {
    const mood = params.audioDirection.mood?.trim();
    const bgm = params.audioDirection.bgmCue?.trim();
    const sfx = (params.audioDirection.sfxCues ?? [])
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 3)
      .join(", ");
    const ambient = params.audioDirection.ambientCue?.trim();
    if (mood) soundscapeParts.push(`mood=${mood}`);
    if (bgm) soundscapeParts.push(`BGM=${bgm}`);
    if (sfx) soundscapeParts.push(`SFX=${sfx}`);
    if (ambient) soundscapeParts.push(`Ambient=${ambient}`);
  }
  const soundscapeSuffix =
    soundscapeParts.length > 0
      ? ` | Native Cinematic Soundscape (${soundscapeParts.join("; ")})`
      : "";

  if (cues.length === 0) {
    return soundscapeParts.length > 0
      ? `Native Cinematic Soundscape (${soundscapeParts.join("; ")})`
      : null;
  }

  const langLabel = cues[0]?.language === "en" ? "English" : "Indonesian (Bahasa Indonesia)";
  const linesSummary = cues
    .slice(0, 3)
    .map((c) => {
      const emotionTag = c.emotion ? ` [${c.emotion}]` : "";
      const cleanLine = c.text.replace(/\s+/g, " ").trim().slice(0, 140);
      return `${c.speakerName}${emotionTag} (${c.startSec.toFixed(1)}s–${c.endSec.toFixed(1)}s): "${cleanLine}"`;
    })
    .join(" -> ");

  if (params.generateAudio) {
    return `Spoken dialogue strictly in clear ${langLabel} (NO gibberish, mispronunciation, or unintended languages) with synchronized 2D anime lip-sync, natural blinking, and reactive listener eye-line: ${linesSummary}${soundscapeSuffix}`;
  }

  return `External voice-over lip-sync timing (prompt-guided mouth acting on silent video track; external Grok TTS voice-over mixed in FFmpeg — animate clear speaking mouth shapes, jaw/cheek movement, natural blinking, expressive hand gestures, and active listener reactions at these cues): ${linesSummary}`;
}

/**
 * Composes a continuity-locked prompt directive preserving:
 *   - Official Neoz / Vara / Yuji visual traits (never overwritten)
 *   - Environment continuity lock across scenes
 *   - Scene-to-scene & last-frame action continuity
 *   - Content-type artistic direction (Violet Evergarden/Kyoto Animation vs Attack on Titan/Wit Studio)
 *   - Dialogue & lip-sync timing alignment
 */
export function buildContinuityPromptDirective(params: {
  clip: Pick<
    PlannedClipSpec,
    | "promptVisual"
    | "cameraDirection"
    | "environmentLock"
    | "characterSlugs"
    | "continuityMode"
    | "continuityFromClipOrder"
  > & {
    dialogueCues?: PlannedClipSpec["dialogueCues"];
    audioDirection?: PlannedClipSpec["audioDirection"];
  };
  registry: CharacterReferenceSummary[];
  aspectRatio?: ProductionAspectRatio;
  hasVisualReferenceAnchor?: boolean;
  generateAudio?: boolean;
  visualProfile?: ResolvedVisualProfileConfig | null;
  motionMode?: AnimeMotionMode | null;
}): string {
  const bySlug = new Map(params.registry.map((c) => [c.slug.toLowerCase(), c]));
  const characterLocks: string[] = [];

  for (const rawSlug of params.clip.characterSlugs) {
    const slug = rawSlug.trim().toLowerCase();
    if (isOfficialMascotSlug(slug)) {
      characterLocks.push(buildOfficialMascotLockSummary(slug));
    } else {
      const custom = bySlug.get(slug);
      if (custom) {
        characterLocks.push(`${custom.name}: ${custom.visualSummary}`);
      }
    }
  }

  const spokenDialogueCueSummary = buildSpokenDialogueCueSummary({
    dialogueCues: params.clip.dialogueCues,
    audioDirection: params.clip.audioDirection,
    generateAudio: params.generateAudio !== false,
  });

  return compileAnimeStyleLockedVideoPrompt({
    sceneActionPrompt: params.clip.promptVisual,
    characterLockLines: characterLocks,
    environmentLock: params.clip.environmentLock,
    cameraDirection: params.clip.cameraDirection,
    aspectRatio: params.aspectRatio ?? "16:9",
    hasVisualReferenceAnchor: Boolean(params.hasVisualReferenceAnchor),
    continuityFromClipOrder:
      params.clip.continuityMode === "last_frame_i2v"
        ? params.clip.continuityFromClipOrder
        : null,
    spokenDialogueCueSummary,
    visualProfile: params.visualProfile ?? null,
    motionMode: params.motionMode ?? null,
    maxLength: 6900,
  });
}

/**
 * Detects image MIME type from raw magic bytes (server-side validation; never trusts filename alone).
 */
export function detectSafeImageMime(bytes: Uint8Array): SupportedI2vMime | null {
  if (bytes.byteLength < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // WEBP: "RIFF" .... "WEBP"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

/**
 * Safely converts a verified server-side image buffer into a single base64 string + MIME
 * for Kiosapi.id `minimax/h3-i2v`. Enforces magic-byte verification and max 10 MB size limit.
 */
export function convertImageBytesToSafeBase64(bytes: Uint8Array): {
  base64DataUrl: string;
  mime: SupportedI2vMime;
  byteLength: number;
} {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Reference image buffer is empty.",
    });
  }

  if (bytes.byteLength > MAX_I2V_IMAGE_BYTES) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Reference image exceeds maximum 10 MB limit (${bytes.byteLength} bytes).`,
    });
  }

  const mime = detectSafeImageMime(bytes);
  if (!mime) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Unsupported or invalid image magic bytes. Only PNG, JPEG, and WebP images are permitted for I2V.",
    });
  }

  const rawBase64 = Buffer.from(bytes).toString("base64");
  return {
    base64DataUrl: `data:${mime};base64,${rawBase64}`,
    mime,
    byteLength: bytes.byteLength,
  };
}

export interface BuildProviderAwareVideoInputParams {
  targetProvider: VideoProviderId;
  clip: PlannedClipSpec;
  registry: CharacterReferenceSummary[];
  nativeResolution: "768P" | "2K";
  aspectRatio: ProductionAspectRatio;
  generateAudio: boolean;
  projectId: string;
  productionJobId?: string | null;
  /** Signed HTTPS URL to previous clip's last frame (for KiosAPI.com `input_reference`). */
  lastFrameSignedUrl?: string | null;
  /** Signed HTTPS URLs (max 9) for KiosAPI.com `images` reference lock. */
  characterReferenceSignedUrls?: string[];
  /** Raw bytes of a single reference/last-frame image (converted server-side for Kiosapi.id I2V). */
  singleFallbackImageBytes?: Uint8Array | null;
  /** Optional category-aware SHAA visual profile (Profile A Informational / Profile B Entertainment). */
  visualProfile?: ResolvedVisualProfileConfig | null;
  /** Optional Anime Motion Engine cadence directive (12-in-24 vs smooth 24 FPS). */
  motionMode?: AnimeMotionMode | null;
}

/**
 * Builds the per-clip reference resolver used by `ProductionOrchestrator.dispatchClips()`.
 *
 * Maps each clip's cast (`characterSlugs`) to the owner-approved, identity-locked reference
 * images (private-Storage signed HTTPS URLs, 1h TTL, issued by the same request that loads the
 * Production Room snapshot) so KiosAPI.com MiniMax-H3 receives `images` (max 9) and keeps
 * Neoz / Vara / Yuji visually consistent. Without this resolver every submission is text-only.
 *
 * When optional `{ storage, ownerId }` is supplied, it also lazily downloads and caches the
 * primary cast member's approved reference bytes (non-fatal) so Kiosapi.id fallback
 * (`minimax/h3-i2v`) keeps visual consistency too.
 *
 * - Only `https://` signed URLs are forwarded (never raw storage paths or local files).
 * - Characters that are not identity-locked are skipped (owner approval is required for visuals).
 * - Order follows the clip's cast order; duplicates are removed; capped at 9.
 */
export function buildClipReferenceResolver(
  registry: ReadonlyArray<CharacterReferenceSummary>,
  options?: {
    ownerId?: string;
    storage?: {
      download: (params: {
        ownerId: string;
        bucket: "mascots" | "references";
        path: string;
      }) => Promise<Uint8Array | { bytes: Uint8Array }>;
    };
  }
): (clip: { characterSlugs: readonly string[] }) => Promise<{
  characterReferenceSignedUrls: string[];
  singleFallbackImageBytes?: Uint8Array | null;
}> {
  const bySlug = new Map(registry.map((c) => [c.slug.toLowerCase(), c] as const));
  const fallbackBytesCache = new Map<string, Uint8Array | null>();

  return async (clip) => {
    const urls: string[] = [];
    let primaryRefEntry: CharacterReferenceSummary | null = null;

    for (const rawSlug of clip.characterSlugs) {
      const entry = bySlug.get(rawSlug.trim().toLowerCase());
      if (!entry || !entry.identityLocked) continue;
      if (!primaryRefEntry && entry.referenceStoragePath) {
        primaryRefEntry = entry;
      }
      const url = entry.referenceSignedUrl?.trim() ?? "";
      if (url.startsWith("https://") && !urls.includes(url)) urls.push(url);
      if (urls.length >= 9) break;
    }

    let singleFallbackImageBytes: Uint8Array | null | undefined;
    if (
      options?.storage &&
      options.ownerId &&
      primaryRefEntry?.referenceStoragePath
    ) {
      const refPath = primaryRefEntry.referenceStoragePath.trim();
      const bucket: "mascots" | "references" = primaryRefEntry.isOfficialMascot
        ? "mascots"
        : "references";
      const cacheKey = `${bucket}:${refPath}`;
      if (fallbackBytesCache.has(cacheKey)) {
        singleFallbackImageBytes = fallbackBytesCache.get(cacheKey) ?? null;
      } else {
        try {
          const downloaded = await options.storage.download({
            ownerId: options.ownerId,
            bucket,
            path: refPath,
          });
          const bytes =
            downloaded instanceof Uint8Array ? downloaded : downloaded.bytes;
          singleFallbackImageBytes =
            bytes.byteLength > 0 && bytes.byteLength <= MAX_I2V_IMAGE_BYTES && detectSafeImageMime(bytes)
              ? bytes
              : null;
        } catch {
          singleFallbackImageBytes = null;
        }
        fallbackBytesCache.set(cacheKey, singleFallbackImageBytes);
      }
    }

    return singleFallbackImageBytes
      ? { characterReferenceSignedUrls: urls, singleFallbackImageBytes }
      : { characterReferenceSignedUrls: urls };
  };
}

/**
 * Builds a provider-aware `UnifiedVideoJobInput` honoring the REAL API contracts:
 *   - KiosAPI.com (`kiosapi`): supports `inputReference` OR `images` (max 9), STRICTLY mutually exclusive!
 *   - Kiosapi.id (`kiosapi_id`): supports a SINGLE base64 image (`minimax/h3-i2v`) OR text-to-video (`minimax/h3`).
 * Never assumes both providers accept identical payloads.
 */
export function buildProviderAwareVideoInput(
  params: BuildProviderAwareVideoInputParams
): UnifiedVideoJobInput {
  const hasLastFrameCandidate =
    params.clip.continuityMode === "last_frame_i2v" && Boolean(params.lastFrameSignedUrl);
  const validRefUrlsPreview = (params.characterReferenceSignedUrls ?? [])
    .map((u) => u.trim())
    .filter((u) => u.startsWith("https://"))
    .slice(0, 9);
  const hasVisualAnchor =
    hasLastFrameCandidate ||
    validRefUrlsPreview.length > 0 ||
    Boolean(params.singleFallbackImageBytes);

  const prompt = buildContinuityPromptDirective({
    clip: params.clip,
    registry: params.registry,
    aspectRatio: params.aspectRatio,
    hasVisualReferenceAnchor: hasVisualAnchor,
    generateAudio: params.generateAudio,
    visualProfile: params.visualProfile ?? null,
    motionMode: params.motionMode ?? null,
  });

  const base: UnifiedVideoJobInput = {
    idempotencyKey: params.clip.idempotencyKey,
    prompt,
    seconds: params.clip.durationSeconds,
    resolution: params.nativeResolution,
    aspectRatio: params.aspectRatio,
    generateAudio: params.generateAudio,
    projectId: params.projectId,
    productionJobId: params.productionJobId ?? null,
    sceneId: params.clip.sceneId,
  };

  // Optional Kiosapi.id fallback single base64 image (also attached if primary could fall back)
  if (params.singleFallbackImageBytes) {
    const converted = convertImageBytesToSafeBase64(params.singleFallbackImageBytes);
    base.fallbackImageBase64 = converted.base64DataUrl;
    base.fallbackImageMime = converted.mime;
  }

  if (params.targetProvider === "kiosapi_id") {
    // Kiosapi.id NEVER receives KiosAPI.com URL arrays (`images` / `inputReference`)
    return base;
  }

  // KiosAPI.com contract: NEVER send both `inputReference` and `images` simultaneously!
  const hasLastFrame =
    params.clip.continuityMode === "last_frame_i2v" && Boolean(params.lastFrameSignedUrl);
  const validRefUrls = (params.characterReferenceSignedUrls ?? [])
    .map((u) => u.trim())
    .filter((u) => u.startsWith("https://"))
    .slice(0, 9);

  if (hasLastFrame && params.lastFrameSignedUrl) {
    if (!params.lastFrameSignedUrl.startsWith("https://")) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "KiosAPI.com input_reference must be a valid HTTPS signed URL.",
      });
    }
    base.inputReference = params.lastFrameSignedUrl;
    // Explicitly omit `images` to preserve mutual exclusion
  } else if (validRefUrls.length > 0) {
    base.images = validRefUrls;
    // Explicitly omit `inputReference` to preserve mutual exclusion
  }

  return base;
}
