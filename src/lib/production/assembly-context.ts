import { resolvePermanentAnimeStyleLock } from "@/lib/brain/permanent-style-lock";
import {
  resolveInformationalSelectionFromRecord,
  type InformationalContentSelection,
} from "@/lib/creative/types";
import { isAnimeMotionMode, type AnimeMotionConfig } from "@/lib/production/anime-motion";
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
} from "@/lib/production/visual-profiles";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type {
  AssemblyAudioPathPayload,
  AssemblyAudioTrackKind,
} from "@/lib/worker/types";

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

export interface AssemblyContextOverrides {
  visualIntensity?: VisualIntensityId;
  entertainmentPalette?: EntertainmentPaletteId | null;
  visualEffectFlags?: Partial<CompositingEffectFlags>;
  motionMode?: AnimeMotionConfig["mode"];
}

export interface LoadedAssemblyContext {
  audioPaths: AssemblyAudioPathPayload[];
  visualProfile: ResolvedVisualProfileConfig | null;
  motionConfig: Partial<AnimeMotionConfig> | null;
  informationalSelection: InformationalContentSelection | null;
}

/**
 * Shared owner-scoped loader used by BOTH `POST /api/production/assemble` and
 * `POST /api/production/poll` (auto-enqueue when all clips finish) so audio tracks,
 * visual profiles, motion cadence, and informational metadata stay 100% consistent
 * with ZERO duplicated logic.
 */
export async function loadAssemblyContextForRun(
  ownerId: string,
  runId: string,
  overrides: AssemblyContextOverrides = {}
): Promise<LoadedAssemblyContext> {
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
    .select("project_id, aspect_ratio, audio_mode")
    .eq("id", runId)
    .eq("user_id", ownerId)
    .maybeSingle();

  const projectId = typeof runRow?.project_id === "string" ? runRow.project_id : null;
  const isNativeAudioRun = runRow?.audio_mode === "minimax_h3_native";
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
    // Permanent Anime Style Lock: contentType ALWAYS locks the visual profile
    // (entertainment -> Violet Evergarden/Kyoto Animation; informational -> Attack on Titan/Wit Studio)
    const styleLock = resolvePermanentAnimeStyleLock({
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
      aspectRatio,
      visualIntensity:
        overrides.visualIntensity ?? normalizeVisualIntensityId(pPkg.visualIntensity),
      entertainmentPalette:
        overrides.entertainmentPalette !== undefined
          ? overrides.entertainmentPalette
          : normalizeEntertainmentPaletteId(pPkg.entertainmentPalette),
    });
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
      overrideProfile: styleLock.lockedProfile,
      overrideIntensity:
        overrides.visualIntensity ?? normalizeVisualIntensityId(pPkg.visualIntensity),
      overridePalette:
        styleLock.lockedProfile === "entertainment_anime"
          ? overrides.entertainmentPalette !== undefined
            ? overrides.entertainmentPalette
            : normalizeEntertainmentPaletteId(pPkg.entertainmentPalette)
          : null,
      overrideFlags: Object.keys(mergedFlags).length > 0 ? mergedFlags : null,
      aspectRatio,
    });
    const resolvedMotionMode =
      overrides.motionMode ??
      (isAnimeMotionMode(pPkg.motionMode) ? pPkg.motionMode : "smooth_24fps");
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
    // Never inject external Voice Studio dialogue tracks over MiniMax-H3 native clip audio
    if (isNativeAudioRun && kind === "voice") continue;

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
 * Loads the verified owner's actual current-month USD & IDR spend (strictly separated,
 * never mixing currencies) from `public.cost_records` so monthly spending caps are
 * enforced against real spend rather than `0`.
 */
export async function loadOwnerCurrentMonthSpend(
  ownerId: string,
  now: Date = new Date()
): Promise<{ monthUsd: number; monthIdr: number }> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return { monthUsd: 0, monthIdr: 0 };

  const monthStartIso = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0)
  ).toISOString();

  try {
    const { data, error } = await supabase
      .from("cost_records")
      .select("total_cost_usd, total_cost_idr, record_type, currency")
      .eq("user_id", ownerId)
      .eq("record_type", "actual")
      .gte("created_at", monthStartIso)
      .limit(2000);

    if (error || !Array.isArray(data)) {
      return { monthUsd: 0, monthIdr: 0 };
    }

    let usdMicro = 0;
    let idrCents = 0;
    for (const row of data as Array<Record<string, unknown>>) {
      const usd = Number(row.total_cost_usd ?? 0);
      const idr = Number(row.total_cost_idr ?? 0);
      if (Number.isFinite(usd) && usd > 0) usdMicro += Math.round(usd * 1_000_000);
      if (Number.isFinite(idr) && idr > 0) idrCents += Math.round(idr * 100);
    }

    return {
      monthUsd: Math.round(usdMicro) / 1_000_000,
      monthIdr: Math.round(idrCents) / 100,
    };
  } catch {
    return { monthUsd: 0, monthIdr: 0 };
  }
}
