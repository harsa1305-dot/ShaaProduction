import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  entertainmentPaletteInputSchema,
  resolveInformationalSelectionFromRecord,
  visualEffectFlagsPatchSchema,
  visualIntensityInputSchema,
  type InformationalContentSelection,
} from "@/lib/creative/types";
import { isAnimeMotionMode, type AnimeMotionConfig } from "@/lib/production/anime-motion";
import { createServerProductionOrchestrator } from "@/lib/production/production-repository";
import { assertSafeStoragePath } from "@/lib/production/storage-service";
import type { ProductionAspectRatio, ProductionStorageBucket } from "@/lib/production/types";
import {
  normalizeEntertainmentPaletteId,
  normalizeVisualIntensityId,
  resolveProjectVisualProfileConfig,
  type CompositingEffectFlags,
  type EntertainmentPaletteId,
  type ResolvedVisualProfileConfig,
  type VisualIntensityId,
  type VisualProfileId,
} from "@/lib/production/visual-profiles";
import { ProviderError } from "@/lib/providers/errors";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { assertNoClientUserIdOverride } from "@/lib/voice";
import type {
  AssemblyAudioPathPayload,
  AssemblyAudioTrackKind,
} from "@/lib/worker/types";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const assembleRequestSchema = z
  .object({
    runId: z.string().uuid(),
    framingMode: z.enum(["pad", "crop_fill"]).optional(),
    includeNativeClipAudio: z.boolean().optional(),
    nativeAudioVolume: z.number().min(0).max(2).optional(),
    visualIntensity: visualIntensityInputSchema.optional(),
    entertainmentPalette: entertainmentPaletteInputSchema.nullable().optional(),
    visualEffectFlags: visualEffectFlagsPatchSchema.optional(),
    motionMode: z
      .enum(["auto_smart", "animate_on_twos_12_in_24", "smooth_24fps"])
      .optional(),
  })
  .strict();

function mapAssetTypeToAudioKind(
  assetType: unknown,
  meta: Record<string, unknown>
): AssemblyAudioTrackKind | null {
  const explicitKind = typeof meta.trackKind === "string" ? meta.trackKind.toLowerCase() : "";
  if (
    explicitKind === "voice" ||
    explicitKind === "bgm" ||
    explicitKind === "music" ||
    explicitKind === "sfx" ||
    explicitKind === "ambient"
  ) {
    return explicitKind;
  }
  if (assetType === "voice_track") return "voice";
  if (assetType === "bgm_track") return "bgm";
  if (assetType === "sfx_track") return "sfx";
  return null;
}

function asFiniteNumber(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Loads owner-scoped active external audio assets (`voice_track`, `bgm_track`, `sfx_track`)
 * from `public.audio_assets` using RLS-protected authenticated queries and validates every
 * path strictly inside the owner's private `audio` bucket.
 */
async function loadAssemblyContextForRun(
  ownerId: string,
  runId: string,
  overrides: {
    visualIntensity?: VisualIntensityId;
    entertainmentPalette?: EntertainmentPaletteId | null;
    visualEffectFlags?: Partial<CompositingEffectFlags>;
    motionMode?: AnimeMotionConfig["mode"];
  }
): Promise<{
  audioPaths: AssemblyAudioPathPayload[];
  visualProfile: ResolvedVisualProfileConfig | null;
  motionConfig: Partial<AnimeMotionConfig> | null;
  informationalSelection: InformationalContentSelection | null;
}> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return {
      audioPaths: [],
      visualProfile: null,
      motionConfig: overrides.motionMode ? { mode: overrides.motionMode } : null,
      informationalSelection: null,
    };
  }

  const { data: runRow } = await supabase
    .from("production_runs")
    .select("project_id, aspect_ratio")
    .eq("id", runId)
    .eq("user_id", ownerId)
    .maybeSingle();

  const projectId = typeof runRow?.project_id === "string" ? runRow.project_id : null;
  if (!projectId) {
    return {
      audioPaths: [],
      visualProfile: null,
      motionConfig: overrides.motionMode ? { mode: overrides.motionMode } : null,
      informationalSelection: null,
    };
  }

  let projRow: Record<string, unknown> | null = null;
  try {
    const projChain = supabase
      .from("projects")
      .select("content_type, genres, idea_prompt, aspect_ratio, packaging")
      .eq("user_id", ownerId)
      .eq("id", projectId) as unknown as {
      maybeSingle?: () => PromiseLike<{ data: Record<string, unknown> | null }>;
    };
    if (typeof projChain?.maybeSingle === "function") {
      const projRes = await projChain.maybeSingle();
      projRow = projRes?.data ?? null;
    }
  } catch {
    projRow = null;
  }

  const { data: rows, error } = await supabase
    .from("audio_assets")
    .select(
      "id, asset_type, storage_bucket, storage_path, duration_seconds, offset_ms, volume_gain, metadata"
    )
    .eq("user_id", ownerId)
    .eq("project_id", projectId)
    .in("asset_type", ["voice_track", "bgm_track", "sfx_track"])
    .order("created_at", { ascending: true })
    .limit(200);

  let visualProfile: ResolvedVisualProfileConfig | null = null;
  let motionConfig: Partial<AnimeMotionConfig> | null = overrides.motionMode
    ? { mode: overrides.motionMode }
    : null;
  let informationalSelection: InformationalContentSelection | null = null;

  if (projRow) {
    const pPkg =
      projRow.packaging && typeof projRow.packaging === "object"
        ? (projRow.packaging as Record<string, unknown>)
        : {};
    const projContentType =
      projRow.content_type === "informational" ? "informational" : "entertainment";
    const projGenres = Array.isArray(projRow.genres) ? projRow.genres.map(String) : [];
    informationalSelection = resolveInformationalSelectionFromRecord({
      contentType: projContentType,
      packaging: pPkg,
      informationalCategory:
        typeof pPkg.informationalCategory === "string" ? pPkg.informationalCategory : null,
      presentationStyle:
        typeof pPkg.presentationStyle === "string" ? pPkg.presentationStyle : null,
      genres: projGenres,
    });
    const aspectRatio: ProductionAspectRatio =
      runRow?.aspect_ratio === "9:16" || projRow.aspect_ratio === "9:16"
        ? "9:16"
        : "16:9";
    const mergedFlags: Partial<CompositingEffectFlags> = {
      ...(pPkg.visualEffectFlags && typeof pPkg.visualEffectFlags === "object"
        ? (pPkg.visualEffectFlags as Partial<CompositingEffectFlags>)
        : {}),
      ...(overrides.visualEffectFlags ?? {}),
    };
    visualProfile = resolveProjectVisualProfileConfig({
      contentType: projContentType,
      genres: projGenres,
      informationalCategory:
        informationalSelection?.primaryCategory ??
        (typeof pPkg.informationalCategory === "string"
          ? pPkg.informationalCategory
          : null),
      presentationStyle:
        informationalSelection?.primaryPresentationStyle ??
        (typeof pPkg.presentationStyle === "string" ? pPkg.presentationStyle : null),
      informationalSelection,
      ideaPrompt: typeof projRow.idea_prompt === "string" ? projRow.idea_prompt : "",
      overrideProfile:
        pPkg.visualProfile === "informational_anime" ||
        pPkg.visualProfile === "entertainment_anime"
          ? (pPkg.visualProfile as VisualProfileId)
          : null,
      overrideIntensity:
        overrides.visualIntensity ?? normalizeVisualIntensityId(pPkg.visualIntensity),
      overridePalette:
        overrides.entertainmentPalette !== undefined
          ? overrides.entertainmentPalette
          : normalizeEntertainmentPaletteId(pPkg.entertainmentPalette),
      overrideFlags: Object.keys(mergedFlags).length > 0 ? mergedFlags : null,
      aspectRatio,
    });
    const resolvedMotionMode =
      overrides.motionMode ??
      (isAnimeMotionMode(pPkg.motionMode) ? pPkg.motionMode : "auto_smart");
    motionConfig = { mode: resolvedMotionMode };
  }

  if (error || !Array.isArray(rows)) {
    return { audioPaths: [], visualProfile, motionConfig, informationalSelection };
  }

  const tracks: AssemblyAudioPathPayload[] = [];
  for (const raw of rows as Array<Record<string, unknown>>) {
    const meta =
      raw.metadata && typeof raw.metadata === "object"
        ? (raw.metadata as Record<string, unknown>)
        : {};
    if (
      meta.isActiveTake === false ||
      meta.muted === true ||
      meta.isMockPreview === true ||
      meta.provider === "mock_preview"
    ) {
      continue;
    }

    const storagePath = typeof raw.storage_path === "string" ? raw.storage_path.trim() : "";
    if (!storagePath) continue;

    const kind = mapAssetTypeToAudioKind(raw.asset_type, meta);
    if (!kind) continue;

    // Enforce strict owner-scoped path safety before enqueuing to worker payload
    try {
      assertSafeStoragePath(ownerId, storagePath);
    } catch {
      continue;
    }

    const bucket: ProductionStorageBucket =
      raw.storage_bucket === "audio" ? "audio" : "audio";
    const dur = asFiniteNumber(raw.duration_seconds, 0);
    const startOffsetSeconds = Math.max(0, asFiniteNumber(meta.startOffsetSeconds, 0));
    const offsetMs = Math.round(asFiniteNumber(raw.offset_ms, 0));
    const volume =
      raw.volume_gain !== null && raw.volume_gain !== undefined
        ? Math.max(0, Math.min(2, asFiniteNumber(raw.volume_gain, 1)))
        : undefined;
    const fadeInSeconds = Math.max(0, Math.min(10, asFiniteNumber(meta.fadeInSeconds, 0)));
    const fadeOutSeconds = Math.max(0, Math.min(10, asFiniteNumber(meta.fadeOutSeconds, 0)));

    tracks.push({
      id: typeof raw.id === "string" ? raw.id : undefined,
      kind,
      bucket,
      path: storagePath,
      startOffsetSeconds,
      offsetMs,
      durationSeconds: dur > 0 ? dur : null,
      volume,
      fadeInSeconds: fadeInSeconds > 0 ? fadeInSeconds : undefined,
      fadeOutSeconds: fadeOutSeconds > 0 ? fadeOutSeconds : undefined,
      loop: Boolean(meta.loop),
      muted: false,
    });
  }

  return { audioPaths: tracks, visualProfile, motionConfig, informationalSelection };
}

/**
 * Owner-only zero-cost endpoint ($0.00 / Rp 0) that generates the synchronized anime `.ass`
 * subtitle file, collects active owner-scoped private `audio` bucket tracks (`voice`, `bgm`, `sfx`),
 * and idempotently enqueues a `video_assembly` job for the decoupled Local Modular FFmpeg Worker.
 *
 * Strictly NEVER runs paid AI/voice/video generation and NEVER executes FFmpeg inside Vercel Serverless.
 */
export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const rate = checkApiRouteRateLimit(
    `assemble:${auth.ownerId}`,
    STUDIO_RATE_LIMITS.productionStart
  );
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Terlalu banyak permintaan antrean render. Coba lagi dalam ${rate.retryAfterSec} detik.`,
        code: "RATE_LIMITED",
        retryAfterSec: rate.retryAfterSec,
      },
      {
        status: 429,
        headers: {
          ...SECURITY_HEADERS,
          "Retry-After": String(rate.retryAfterSec),
        },
      }
    );
  }

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload.", code: "VALIDATION_ERROR" },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    assertNoClientUserIdOverride(json);
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "user_id cannot be supplied by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const parsed = assembleRequestSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues.map((i) => i.message).join("; "),
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    const { audioPaths, visualProfile, motionConfig, informationalSelection } =
      await loadAssemblyContextForRun(auth.ownerId, parsed.data.runId, {
        visualIntensity: parsed.data.visualIntensity,
        entertainmentPalette: parsed.data.entertainmentPalette,
        visualEffectFlags: parsed.data.visualEffectFlags,
        motionMode: parsed.data.motionMode,
      });
    const orchestrator = createServerProductionOrchestrator();
    const result = await orchestrator.prepareSubtitlesAndEnqueueAssembly(
      auth.ownerId,
      parsed.data.runId,
      {
        audioPaths,
        framingMode: parsed.data.framingMode,
        includeNativeClipAudio: parsed.data.includeNativeClipAudio,
        nativeAudioVolume: parsed.data.nativeAudioVolume,
        visualProfile,
        motionConfig,
        informationalSelection,
      }
    );

    return NextResponse.json(
      {
        ok: true,
        ...result,
        audioTrackCount: audioPaths.length,
        billedCostUsd: 0,
        billedCostIdr: 0,
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "VALIDATION_ERROR"
          ? 400
          : err.code === "TASK_NOT_READY"
            ? 409
            : err.code === "CONFIG_ERROR"
              ? 503
              : 500;
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to enqueue full episode FFmpeg assembly.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
