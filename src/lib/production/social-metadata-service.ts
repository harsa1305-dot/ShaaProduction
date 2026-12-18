import type { z } from "zod";
import {
  buildDeterministicSocialMediaMetadata,
  generateAiSocialMediaMetadata,
  normalizeSocialMediaMetadata,
  type SocialMediaMetadataContext,
  type SocialMediaMetadataEditInput,
  type SocialMediaMetadataPackage,
} from "@/lib/brain/social-metadata-generator";
import { getDeepSeekConfig } from "@/lib/env";
import { getOfficialMascot, type MascotSlug } from "@/lib/mascots/official-mascots";
import type {
  DeepSeekCompletionResult,
  DeepSeekStructuredJsonRequest,
} from "@/lib/providers/sumopod-deepseek";
import { ProviderError } from "@/lib/providers/errors";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";
import {
  applySocialMetadataToPublishingPackage,
  buildPublishingPackage,
  extractSocialMetadataFromPublishingRow,
} from "./publishing-package";
import type { PublishingPackageRecord } from "./types";

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function asStrArray(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String).filter(Boolean) : [];
}

function extractDialogueExcerpt(dialogueJson: unknown): string {
  if (!Array.isArray(dialogueJson)) return "";
  const lines: string[] = [];
  for (const item of dialogueJson) {
    const obj = asObj(item);
    const text = typeof obj.text === "string" ? obj.text.trim() : "";
    if (!text) continue;
    const speaker = typeof obj.speakerName === "string" ? obj.speakerName.trim() : "";
    lines.push(speaker ? `${speaker}: ${text}` : text);
    if (lines.join(" / ").length >= 160) break;
  }
  return lines.join(" / ").slice(0, 180);
}

/**
 * Persists a `PublishingPackageRecord` (including `short_form_bundle.aiSocialMetadata`)
 * into `public.production_publishing_packages` with ZERO new SQL migrations needed.
 */
export async function upsertPublishingPackageWithSocialMetadata(
  admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>,
  ownerId: string,
  pkg: PublishingPackageRecord
): Promise<PublishingPackageRecord> {
  const shortFormPayload: Record<string, unknown> = {
    ...pkg.shortFormBundle,
    ...(pkg.socialMetadata ? { aiSocialMetadata: pkg.socialMetadata } : {}),
  };

  const { data, error } = await admin
    .from("production_publishing_packages")
    .upsert(
      {
        user_id: ownerId,
        production_run_id: pkg.productionRunId,
        project_id: pkg.projectId,
        language: pkg.language,
        video_title: pkg.videoTitle,
        description: pkg.description,
        caption: pkg.caption,
        hashtags: pkg.hashtags,
        thumbnail_frame_bucket: pkg.thumbnail.frameBucket,
        thumbnail_frame_path: pkg.thumbnail.frameStoragePath,
        thumbnail_typography_json: pkg.thumbnail,
        tiktok_teaser_spec: pkg.tiktokTeaser30s,
        short_form_bundle: shortFormPayload,
      },
      { onConflict: "production_run_id" }
    )
    .select("id")
    .single();

  if (error || !data) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to persist social media publishing metadata: ${error?.message ?? "No row"}`,
    });
  }

  return {
    ...pkg,
    id: String(data.id),
    autoPublishEnabled: false,
  };
}

/**
 * Reads an already-persisted `SocialMediaMetadataPackage` for a production run (or project)
 * without triggering any AI generation call.
 */
export async function loadPersistedSocialMetadata(
  ownerId: string,
  params: { productionRunId?: string | null; projectId?: string | null }
): Promise<{
  id: string;
  productionRunId: string;
  projectId: string;
  metadata: SocialMediaMetadataPackage;
  rawRow: Record<string, unknown>;
} | null> {
  const client = (await createSupabaseServerClient()) ?? createSupabaseAdminClient();
  if (!client) return null;

  let query = client
    .from("production_publishing_packages")
    .select("*")
    .eq("user_id", ownerId);

  if (params.productionRunId) {
    query = query.eq("production_run_id", params.productionRunId);
  } else if (params.projectId) {
    query = query.eq("project_id", params.projectId).order("updated_at", { ascending: false });
  } else {
    return null;
  }

  const { data, error } = await query.limit(1).maybeSingle();
  if (error || !data) return null;

  const row = data as Record<string, unknown>;
  const metadata = extractSocialMetadataFromPublishingRow(row);
  if (!metadata) return null;

  return {
    id: String(row.id ?? ""),
    productionRunId: String(row.production_run_id ?? ""),
    projectId: String(row.project_id ?? ""),
    metadata,
    rawRow: row,
  };
}

/**
 * Loads full project + script + scenes + dialogue + clips + series + character context
 * so DeepSeek AI Brain v2 generates social metadata grounded in actual video content.
 */
export async function loadRichSocialMetadataContext(
  admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>,
  ownerId: string,
  projectId: string,
  productionRunId: string
): Promise<{
  context: SocialMediaMetadataContext;
  basePublishingPackage: PublishingPackageRecord;
}> {
  const [projRes, scriptRes, scenesRes, clipsRes, runRes, assetsRes, epsRes] = await Promise.all([
    admin
      .from("projects")
      .select("*")
      .eq("user_id", ownerId)
      .eq("id", projectId)
      .maybeSingle(),
    admin
      .from("scripts")
      .select("title, hook, story_outline, conflict, climax, ending, is_current, version")
      .eq("user_id", ownerId)
      .eq("project_id", projectId)
      .order("is_current", { ascending: false })
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin
      .from("scenes")
      .select("scene_number, title, duration_seconds, prompt_visual, dialogue_json, character_slugs")
      .eq("user_id", ownerId)
      .eq("project_id", projectId)
      .order("scene_number", { ascending: true })
      .limit(40),
    admin
      .from("production_clip_plans")
      .select("clip_order, scene_title, duration_seconds, character_slugs, storage_path")
      .eq("user_id", ownerId)
      .eq("production_run_id", productionRunId)
      .order("clip_order", { ascending: true })
      .limit(60),
    admin
      .from("production_runs")
      .select("id, episode_id, title, final_video_asset_id, teaser_video_asset_id")
      .eq("user_id", ownerId)
      .eq("id", productionRunId)
      .maybeSingle(),
    admin
      .from("video_assets")
      .select("id, asset_type, storage_bucket, storage_path, duration_seconds")
      .eq("user_id", ownerId)
      .eq("project_id", projectId)
      .eq("storage_bucket", "exports")
      .limit(10),
    admin
      .from("episodes")
      .select("id, series_id, project_id, episode_number, title, synopsis, continuity_summary")
      .eq("user_id", ownerId)
      .eq("project_id", projectId)
      .limit(5),
  ]);

  if (projRes.error || !projRes.data) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Project not found for verified studio owner.",
    });
  }

  const pRow = projRes.data as Record<string, unknown>;
  const pPkg = asObj(pRow.packaging);
  const scriptRow = (scriptRes.data as Record<string, unknown> | null) ?? null;
  const runRow = (runRes.data as Record<string, unknown> | null) ?? null;
  const projectEpisodes = (Array.isArray(epsRes.data) ? epsRes.data : []) as Array<
    Record<string, unknown>
  >;

  const targetEpId =
    typeof runRow?.episode_id === "string"
      ? runRow.episode_id
      : projectEpisodes.length === 1 && typeof projectEpisodes[0]?.id === "string"
        ? String(projectEpisodes[0].id)
        : null;
  const matchedEp =
    projectEpisodes.find((e) => String(e.id) === targetEpId) ?? projectEpisodes[0] ?? null;

  const seriesId =
    typeof pRow.series_id === "string"
      ? pRow.series_id
      : typeof matchedEp?.series_id === "string"
        ? matchedEp.series_id
        : null;

  let seriesContext: SocialMediaMetadataContext["series"] = null;
  if (seriesId) {
    const [seriesRes, siblingEpsRes] = await Promise.all([
      admin
        .from("series")
        .select("id, title, continuity_bible")
        .eq("user_id", ownerId)
        .eq("id", seriesId)
        .maybeSingle(),
      admin
        .from("episodes")
        .select("episode_number, title")
        .eq("user_id", ownerId)
        .eq("series_id", seriesId)
        .order("episode_number", { ascending: true })
        .limit(30),
    ]);

    if (!seriesRes.error && seriesRes.data) {
      const sRow = seriesRes.data as Record<string, unknown>;
      const bible = asObj(sRow.continuity_bible);
      const currentEpNum =
        typeof matchedEp?.episode_number === "number" ? matchedEp.episode_number : null;
      const siblingTitles = (
        Array.isArray(siblingEpsRes.data) ? siblingEpsRes.data : []
      )
        .map((ep) => ep as Record<string, unknown>)
        .filter((ep) =>
          currentEpNum === null ? true : Number(ep.episode_number ?? 0) < currentEpNum
        )
        .map(
          (ep) =>
            `EP ${String(Number(ep.episode_number ?? 1)).padStart(2, "0")}: ${String(ep.title ?? "")}`
        );

      seriesContext = {
        seriesId,
        seriesTitle: String(sRow.title ?? "").trim(),
        seriesSynopsis: typeof bible.synopsis === "string" ? bible.synopsis : undefined,
        episodeNumber: currentEpNum,
        episodeTitle: typeof matchedEp?.title === "string" ? matchedEp.title : null,
        previousEpisodeTitles: siblingTitles,
        continuitySummary:
          typeof matchedEp?.continuity_summary === "string"
            ? matchedEp.continuity_summary
            : undefined,
      };
    }
  }

  const language: "id" | "en" = pRow.dialogue_language === "en" ? "en" : "id";
  const contentType: "entertainment" | "informational" =
    pRow.content_type === "informational" ? "informational" : "entertainment";
  const aspectRatio: "16:9" | "9:16" = pRow.aspect_ratio === "9:16" ? "9:16" : "16:9";
  const presenterSlug: MascotSlug | null =
    pRow.presenter_slug === "neoz" ||
    pRow.presenter_slug === "vara" ||
    pRow.presenter_slug === "yuji"
      ? pRow.presenter_slug
      : null;

  const rawScenes = (Array.isArray(scenesRes.data) ? scenesRes.data : []) as Array<
    Record<string, unknown>
  >;
  const rawClips = (Array.isArray(clipsRes.data) ? clipsRes.data : []) as Array<
    Record<string, unknown>
  >;
  const rawAssets = (Array.isArray(assetsRes.data) ? assetsRes.data : []) as Array<
    Record<string, unknown>
  >;

  const finalAsset =
    rawAssets.find((a) => String(a.id) === String(runRow?.final_video_asset_id ?? "")) ??
    rawAssets.find((a) => a.asset_type === "assembled_episode" || a.asset_type === "short_export") ??
    null;
  const teaserAsset =
    rawAssets.find((a) => String(a.id) === String(runRow?.teaser_video_asset_id ?? "")) ??
    rawAssets.find((a) => a.asset_type === "teaser_clip") ??
    null;

  const clipList = rawClips.map((c, idx) => ({
    clipOrder: Number(c.clip_order ?? idx + 1),
    sceneTitle: String(c.scene_title ?? `Scene ${idx + 1}`),
    durationSeconds: Number(c.duration_seconds ?? 6),
    characterSlugs: asStrArray(c.character_slugs),
    storagePath: typeof c.storage_path === "string" ? c.storage_path : null,
  }));

  const fallbackClips =
    clipList.length > 0
      ? clipList
      : rawScenes.map((s, idx) => ({
          clipOrder: Number(s.scene_number ?? idx + 1),
          sceneTitle: String(s.title ?? `Scene ${idx + 1}`),
          durationSeconds: Number(s.duration_seconds ?? 6),
          characterSlugs: asStrArray(s.character_slugs),
          storagePath: null,
        }));

  const storySummary =
    (typeof pPkg.synopsis === "string" && pPkg.synopsis.trim()) ||
    (typeof matchedEp?.synopsis === "string" && matchedEp.synopsis.trim()) ||
    (typeof scriptRow?.story_outline === "string" && scriptRow.story_outline.trim()) ||
    String(pRow.idea_prompt ?? "");

  const informationalSelection =
    pPkg.informationalSelection &&
    typeof pPkg.informationalSelection === "object" &&
    !Array.isArray(pPkg.informationalSelection)
      ? (pPkg.informationalSelection as SocialMediaMetadataContext["informationalSelection"])
      : null;

  const basePublishingPackage = buildPublishingPackage({
    productionRunId,
    projectId,
    projectTitle: String(pRow.title ?? "SHAA Anime"),
    seriesId,
    seriesTitle: seriesContext?.seriesTitle ?? null,
    seriesSynopsis: seriesContext?.seriesSynopsis ?? null,
    episodeTitle: seriesContext?.episodeTitle ?? null,
    episodeNumber: seriesContext?.episodeNumber ?? null,
    contentType,
    platform: String(pRow.platform ?? "youtube"),
    aspectRatio,
    storySummary,
    genres: asStrArray(pRow.genres),
    informationalSelection,
    presenterSlug,
    language,
    clips: fallbackClips,
    finalExportStoragePath:
      typeof finalAsset?.storage_path === "string" ? finalAsset.storage_path : null,
    teaserExportStoragePath:
      typeof teaserAsset?.storage_path === "string" ? teaserAsset.storage_path : null,
  });

  // Collect active characters from scenes, clips, and presenter
  const charMap = new Map<string, { slug: string; name: string; role?: string }>();
  for (const s of rawScenes) {
    for (const slug of asStrArray(s.character_slugs)) {
      const m = getOfficialMascot(slug as MascotSlug);
      charMap.set(slug, {
        slug,
        name: m?.name ?? slug,
        role: m ? "official mascot" : "character",
      });
    }
  }
  for (const c of fallbackClips) {
    for (const slug of c.characterSlugs) {
      if (charMap.has(slug)) continue;
      const m = getOfficialMascot(slug as MascotSlug);
      charMap.set(slug, { slug, name: m?.name ?? slug });
    }
  }
  if (presenterSlug && !charMap.has(presenterSlug)) {
    const m = getOfficialMascot(presenterSlug);
    if (m) charMap.set(presenterSlug, { slug: m.slug, name: m.name, role: "presenter" });
  }

  const durationSeconds =
    Number(finalAsset?.duration_seconds ?? 0) ||
    fallbackClips.reduce((acc, c) => acc + c.durationSeconds, 0) ||
    Number(pRow.target_duration_seconds ?? 60);

  const context: SocialMediaMetadataContext = {
    projectId,
    productionRunId,
    projectTitle: String(pRow.title ?? "SHAA Anime"),
    contentType,
    language,
    platform: String(pRow.platform ?? "youtube"),
    aspectRatio,
    durationSeconds,
    genres: asStrArray(pRow.genres),
    informationalSelection,
    storySummary,
    storyOutline: typeof scriptRow?.story_outline === "string" ? scriptRow.story_outline : undefined,
    hook: typeof scriptRow?.hook === "string" ? scriptRow.hook : undefined,
    conflict: typeof scriptRow?.conflict === "string" ? scriptRow.conflict : undefined,
    climax: typeof scriptRow?.climax === "string" ? scriptRow.climax : undefined,
    ending: typeof scriptRow?.ending === "string" ? scriptRow.ending : undefined,
    characters: [...charMap.values()],
    scenes: rawScenes.map((s, idx) => ({
      sceneNumber: Number(s.scene_number ?? idx + 1),
      title: String(s.title ?? `Scene ${idx + 1}`),
      durationSeconds: Number(s.duration_seconds ?? 6),
      visualSummary: typeof s.prompt_visual === "string" ? s.prompt_visual.slice(0, 140) : undefined,
      dialogueExcerpt: extractDialogueExcerpt(s.dialogue_json),
      characterSlugs: asStrArray(s.character_slugs),
    })),
    chapters: basePublishingPackage.chapters,
    series: seriesContext,
  };

  return { context, basePublishingPackage };
}

export interface EnsureSocialMetadataResult {
  publishingPackage: PublishingPackageRecord;
  socialMetadata: SocialMediaMetadataPackage;
  cached: boolean;
  aiMeta: DeepSeekCompletionResult | null;
}

/**
 * Generates (via SHAA AI Brain v2 on fixed `deepseek-v4-flash`) or returns cached persisted
 * Social Media Metadata for a video run.
 *
 * - Idempotent: if already generated (`ai_brain_deepseek`) or edited (`owner_edited`) and
 *   `forceRegenerate` is false, returns the persisted package immediately without calling DeepSeek!
 * - Strictly rejects incomplete / `finish_reason=length` AI output (NEVER saves partial JSON!).
 * - When `allowDeterministicFallback` is true (used in automatic background completion hooks when
 *   `DEEPSEEK_API_KEY` is unavailable), persists a clean deterministic package instead of failing
 *   video completion.
 */
export async function ensureSocialMetadataForRun(params: {
  ownerId: string;
  projectId: string;
  productionRunId: string;
  useAiBrain?: boolean;
  forceRegenerate?: boolean;
  allowDeterministicFallback?: boolean;
  adminClient?: NonNullable<ReturnType<typeof createSupabaseAdminClient>>;
  deepseekAdapter?: {
    createStructuredJsonCompletion: <T>(
      req: DeepSeekStructuredJsonRequest,
      schema: z.ZodType<T>
    ) => Promise<{ data: T; meta: DeepSeekCompletionResult }>;
  };
}): Promise<EnsureSocialMetadataResult> {
  const admin = params.adminClient ?? createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const { context, basePublishingPackage } = await loadRichSocialMetadataContext(
    admin,
    params.ownerId,
    params.projectId,
    params.productionRunId
  );

  // 1. Check persisted row first — NEVER regenerate on every open unless owner explicitly requests it
  if (!params.forceRegenerate) {
    const { data: existingRow } = await admin
      .from("production_publishing_packages")
      .select("*")
      .eq("user_id", params.ownerId)
      .eq("production_run_id", params.productionRunId)
      .maybeSingle();

    const existingMeta = extractSocialMetadataFromPublishingRow(
      (existingRow as Record<string, unknown> | null) ?? null
    );
    if (
      existingMeta &&
      (!params.useAiBrain ||
        existingMeta.generationSource === "ai_brain_deepseek" ||
        existingMeta.generationSource === "owner_edited")
    ) {
      const merged = applySocialMetadataToPublishingPackage(basePublishingPackage, existingMeta);
      return {
        publishingPackage: { ...merged, id: String((existingRow as Record<string, unknown>).id ?? "") },
        socialMetadata: existingMeta,
        cached: true,
        aiMeta: null,
      };
    }
  }

  // 2. Generate via DeepSeek AI Brain v2 (fixed `deepseek-v4-flash`) or deterministic baseline
  const wantAi = params.useAiBrain !== false;
  let socialMetadata: SocialMediaMetadataPackage;
  let aiMeta: DeepSeekCompletionResult | null = null;

  if (wantAi) {
    const canCallDeepSeek =
      Boolean(params.deepseekAdapter) || Boolean(getDeepSeekConfig()?.apiKey);
    if (canCallDeepSeek) {
      try {
        const res = await generateAiSocialMediaMetadata(context, {
          deepseekAdapter: params.deepseekAdapter,
        });
        socialMetadata = res.metadata;
        aiMeta = res.meta;
      } catch (err) {
        if (params.allowDeterministicFallback) {
          socialMetadata = buildDeterministicSocialMediaMetadata(context);
        } else {
          // Propagate structured ProviderError (including FINISH_REASON_LENGTH) — NEVER save partial data!
          throw err;
        }
      }
    } else if (params.allowDeterministicFallback) {
      socialMetadata = buildDeterministicSocialMediaMetadata(context);
    } else {
      throw new ProviderError({
        provider: "sumopod",
        code: "CONFIG_ERROR",
        retryable: false,
        message:
          "DEEPSEEK_API_KEY belum dikonfigurasi untuk AI Social Media Metadata Generator.",
      });
    }
  } else {
    socialMetadata = buildDeterministicSocialMediaMetadata(context);
  }

  const finalPkg = applySocialMetadataToPublishingPackage(basePublishingPackage, socialMetadata);
  const persisted = await upsertPublishingPackageWithSocialMetadata(
    admin,
    params.ownerId,
    finalPkg
  );

  return {
    publishingPackage: persisted,
    socialMetadata: persisted.socialMetadata ?? socialMetadata,
    cached: false,
    aiMeta,
  };
}

/**
 * Saves verified owner edits to a video's social media metadata package.
 * Strictly sets `generationSource: "owner_edited"`, `editedAt`, and `autoPublishEnabled: false`.
 */
export async function saveOwnerEditedSocialMetadata(
  ownerId: string,
  input: SocialMediaMetadataEditInput
): Promise<EnsureSocialMetadataResult> {
  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const { context, basePublishingPackage } = await loadRichSocialMetadataContext(
    admin,
    ownerId,
    input.projectId,
    input.productionRunId
  );

  const { data: existingRow } = await admin
    .from("production_publishing_packages")
    .select("*")
    .eq("user_id", ownerId)
    .eq("production_run_id", input.productionRunId)
    .maybeSingle();

  const existingMeta = extractSocialMetadataFromPublishingRow(
    (existingRow as Record<string, unknown> | null) ?? null
  );

  const nowIso = new Date().toISOString();
  const normalized = normalizeSocialMediaMetadata({
    raw: {
      videoTitle: input.videoTitle,
      videoDescription: input.videoDescription,
      tiktokCaption: input.tiktokCaption,
      youtubeDescription: input.youtubeDescription,
      youtubeShortsDescription: input.youtubeShortsDescription,
      hashtags: input.hashtags.length >= 2 ? input.hashtags : ["#ShaaProduction", "#AnimeOriginal"],
      youtubeTags: input.youtubeTags.length >= 3 ? input.youtubeTags : ["ShaaProduction", "SHAA Productions", context.projectTitle],
      callToAction: input.callToAction,
      seriesTitle: input.seriesTitle ?? null,
      episodeDescription: input.episodeDescription ?? null,
    },
    context,
    generationSource: "owner_edited",
    modelId: existingMeta?.modelId ?? null,
    generatedAt: existingMeta?.generatedAt ?? nowIso,
    editedAt: nowIso,
  });

  const finalPkg = applySocialMetadataToPublishingPackage(basePublishingPackage, normalized);
  const persisted = await upsertPublishingPackageWithSocialMetadata(admin, ownerId, finalPkg);

  return {
    publishingPackage: persisted,
    socialMetadata: persisted.socialMetadata ?? normalized,
    cached: false,
    aiMeta: null,
  };
}
