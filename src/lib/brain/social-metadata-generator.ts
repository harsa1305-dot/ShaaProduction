import { z } from "zod";
import { getDeepSeekConfig } from "@/lib/env";
import type { InformationalContentSelection } from "@/lib/creative/informational-selection";
import { ProviderError } from "@/lib/providers/errors";
import { AI_SOCKET_TIMEOUT_MS } from "@/lib/providers/timeout-policy";
import {
  computeBrainStageMaxTokens,
  createSumopodAdapter,
  DEEPSEEK_OUTPUT_BUDGETS,
  type DeepSeekCompletionResult,
  type DeepSeekStructuredJsonRequest,
} from "@/lib/providers/sumopod-deepseek";
import {
  createFixedModelGuardedAdapter,
  resolveFixedBrainModelIdentity,
} from "./fixed-model-policy";

/**
 * AI Social Media Metadata Generator integrated with SHAA AI Brain v2
 * (fixed model `deepseek-v4-flash`, zero model fallback, hardened against `finish_reason=length`).
 *
 * Guarantees:
 *   1. Generates platform-distinct social metadata grounded in actual video content
 *      (story synopsis, scenes, dialogue excerpts, genres, characters, series/episode context).
 *   2. Bahasa Indonesia (`id`) default; supports English (`en`) when content language is English.
 *   3. Filters generic/spammy hashtags (#fyp, #viral, #foryou, etc.) and deduplicates tags.
 *   4. Preserves consistent series title & episode framing across episodes of a series.
 *   5. Validates strict JSON schema BEFORE saving — NEVER saves incomplete or `finish_reason=length` output.
 *   6. Strictly `autoPublishEnabled: false` — generating metadata NEVER authorizes or triggers auto-posting.
 */

export type SocialMetadataGenerationSource =
  | "ai_brain_deepseek"
  | "deterministic_fallback"
  | "owner_edited";

export interface SocialMediaMetadataPackage {
  videoTitle: string;
  videoDescription: string;
  tiktokCaption: string;
  youtubeDescription: string;
  youtubeShortsDescription: string;
  hashtags: string[];
  youtubeTags: string[];
  callToAction: string;
  seriesTitle: string | null;
  episodeDescription: string | null;
  language: "id" | "en";
  generationSource: SocialMetadataGenerationSource;
  modelId: string | null;
  generatedAt: string;
  editedAt: string | null;
  /** Always false: metadata generation NEVER auto-publishes to any platform. */
  autoPublishEnabled: false;
}

export interface SocialMediaMetadataSceneSnippet {
  sceneNumber: number;
  title: string;
  durationSeconds?: number;
  visualSummary?: string;
  dialogueExcerpt?: string;
  characterSlugs?: string[];
}

export interface SocialMediaMetadataContext {
  projectId: string;
  productionRunId: string;
  projectTitle: string;
  contentType: "entertainment" | "informational";
  language: "id" | "en";
  platform: string;
  aspectRatio: "16:9" | "9:16";
  durationSeconds: number;
  genres: string[];
  informationalSelection?: InformationalContentSelection | null;
  storySummary: string;
  storyOutline?: string;
  hook?: string;
  conflict?: string;
  climax?: string;
  ending?: string;
  characters: Array<{ slug: string; name: string; role?: string }>;
  scenes: SocialMediaMetadataSceneSnippet[];
  chapters?: Array<{ timestamp: string; startSeconds: number; label: string }>;
  series?: {
    seriesId: string;
    seriesTitle: string;
    seriesSynopsis?: string;
    episodeNumber: number | null;
    episodeTitle?: string | null;
    previousEpisodeTitles?: string[];
    continuitySummary?: string;
  } | null;
}

function boundMetaString(minLen: number, maxLen: number) {
  return z.preprocess((raw) => {
    if (typeof raw !== "string") return raw;
    const t = raw.trim();
    if (t.length <= maxLen) return t;
    const s = t.slice(0, maxLen);
    const sp = s.lastIndexOf(" ");
    return (sp >= Math.floor(maxLen * 0.65) ? s.slice(0, sp) : s).trim();
  }, z.string().min(minLen).max(maxLen));
}

function boundOptionalMetaString(maxLen: number) {
  return z.preprocess((raw) => {
    if (raw === null || raw === undefined) return raw;
    if (typeof raw !== "string") return raw;
    const t = raw.trim();
    if (t.length <= maxLen) return t;
    const s = t.slice(0, maxLen);
    const sp = s.lastIndexOf(" ");
    return (sp >= Math.floor(maxLen * 0.65) ? s.slice(0, sp) : s).trim();
  }, z.string().max(maxLen).nullable().optional());
}

export const socialMediaMetadataOutputSchema = z.object({
  videoTitle: boundMetaString(3, 140),
  videoDescription: boundMetaString(10, 1500),
  tiktokCaption: boundMetaString(10, 2200),
  youtubeDescription: boundMetaString(20, 5000),
  youtubeShortsDescription: boundMetaString(10, 1500),
  hashtags: z.preprocess(
    (raw) => (Array.isArray(raw) ? raw.slice(0, 16) : raw),
    z.array(boundMetaString(2, 60)).min(2).max(16)
  ),
  youtubeTags: z.preprocess(
    (raw) => (Array.isArray(raw) ? raw.slice(0, 24) : raw),
    z.array(boundMetaString(2, 80)).min(3).max(24)
  ),
  callToAction: boundMetaString(5, 400),
  seriesTitle: boundOptionalMetaString(180),
  episodeDescription: boundOptionalMetaString(1500),
});

export type RawSocialMediaMetadataOutput = z.infer<typeof socialMediaMetadataOutputSchema>;

export const socialMediaMetadataEditSchema = z
  .object({
    projectId: z.string().uuid(),
    productionRunId: z.string().uuid(),
    videoTitle: z.string().trim().min(3).max(120),
    videoDescription: z.string().trim().min(5).max(1000),
    tiktokCaption: z.string().trim().min(5).max(2200),
    youtubeDescription: z.string().trim().min(5).max(5000),
    youtubeShortsDescription: z.string().trim().min(5).max(1000),
    hashtags: z.array(z.string().trim().min(1).max(40)).max(15),
    youtubeTags: z.array(z.string().trim().min(1).max(60)).max(25),
    callToAction: z.string().trim().min(3).max(300),
    seriesTitle: z.string().trim().max(160).nullable().optional(),
    episodeDescription: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

export type SocialMediaMetadataEditInput = z.infer<typeof socialMediaMetadataEditSchema>;

const GENERIC_SPAM_HASHTAGS = new Set([
  "#fyp",
  "#fypシ",
  "#fypage",
  "#fyppage",
  "#viral",
  "#viralvideo",
  "#viralvideos",
  "#foryou",
  "#foryoupage",
  "#xyzbca",
  "#trending",
  "#trend",
  "#blowup",
  "#explore",
  "#explorepage",
  "#masukberanda",
  "#beranda",
  "#video",
  "#content",
  "#followme",
  "#likeforlike",
]);

function normalizeHashtagToken(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^#+/, "")
    .replace(/[^A-Za-z0-9\u00C0-\u024F_]+/g, "")
    .slice(0, 32);
  if (cleaned.length < 2) return null;
  const tag = `#${cleaned}`;
  if (GENERIC_SPAM_HASHTAGS.has(tag.toLowerCase())) return null;
  if (/^#fyp[a-z]*$/i.test(tag)) return null;
  return tag;
}

function normalizeYoutubeTag(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^#+/, "")
    .replace(/\s+/g, " ")
    .slice(0, 48);
  if (cleaned.length < 2) return null;
  if (GENERIC_SPAM_HASHTAGS.has(`#${cleaned.toLowerCase().replace(/\s+/g, "")}`)) {
    return null;
  }
  return cleaned;
}

export function sanitizeRelevantHashtags(
  rawHashtags: ReadonlyArray<string>,
  fallbackCandidates: ReadonlyArray<string>,
  maxCount = 10
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  const pushTag = (raw: string) => {
    const norm = normalizeHashtagToken(raw);
    if (!norm) return;
    const key = norm.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(norm);
  };

  for (const raw of rawHashtags) pushTag(raw);
  if (!seen.has("#shaaproduction")) {
    out.unshift("#ShaaProduction");
    seen.add("#shaaproduction");
  }
  if (out.length < 4) {
    for (const fb of fallbackCandidates) {
      pushTag(fb);
      if (out.length >= 6) break;
    }
  }
  return out.slice(0, Math.max(3, Math.min(12, maxCount)));
}

export function sanitizeYoutubeTags(
  rawTags: ReadonlyArray<string>,
  fallbackCandidates: ReadonlyArray<string>,
  maxCount = 15
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  const pushTag = (raw: string) => {
    const norm = normalizeYoutubeTag(raw);
    if (!norm) return;
    const key = norm.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(norm);
  };

  for (const raw of rawTags) pushTag(raw);
  if (!seen.has("shaaproduction")) {
    pushTag("ShaaProduction");
  }
  if (out.length < 5) {
    for (const fb of fallbackCandidates) {
      pushTag(fb);
      if (out.length >= 8) break;
    }
  }
  return out.slice(0, Math.max(4, Math.min(20, maxCount)));
}

function buildFallbackTagCandidates(ctx: SocialMediaMetadataContext): {
  hashtags: string[];
  youtubeTags: string[];
} {
  const isId = ctx.language === "id";
  const info = ctx.informationalSelection ?? null;
  const topicWords = [
    ...(info ? [info.primaryCategory, ...info.supportingCategories, info.primaryPresentationStyle] : []),
    ...ctx.genres,
    ...ctx.characters.map((c) => c.name),
    ctx.series?.seriesTitle ?? "",
  ].filter((v) => v.trim().length >= 2);

  const hashtags = [
    "#ShaaProduction",
    isId
      ? ctx.contentType === "informational"
        ? "#AnimeEdukasi"
        : "#AnimeOriginal"
      : ctx.contentType === "informational"
        ? "#EducationalAnime"
        : "#OriginalAnime",
    isId ? "#AnimeIndonesia" : "#IndieAnime",
    ...topicWords,
  ];

  const youtubeTags = [
    "ShaaProduction",
    "SHAA Productions",
    ctx.projectTitle,
    ...(ctx.series?.seriesTitle ? [ctx.series.seriesTitle] : []),
    ...topicWords,
    isId
      ? ctx.contentType === "informational"
        ? "anime edukasi indonesia"
        : "anime original indonesia"
      : ctx.contentType === "informational"
        ? "educational anime explainer"
        : "original 2d anime",
  ];

  return { hashtags, youtubeTags };
}

/**
 * Deterministic zero-cost metadata package grounded strictly in project, script, scenes, and series context.
 * Used as baseline before AI generation or when offline/testing at $0.00.
 */
export function buildDeterministicSocialMediaMetadata(
  ctx: SocialMediaMetadataContext,
  nowIso = new Date().toISOString()
): SocialMediaMetadataPackage {
  const isId = ctx.language === "id";
  const cleanTitle = ctx.projectTitle.trim() || "SHAA Productions Anime";
  const seriesTitle = ctx.series?.seriesTitle?.trim() || null;
  const epNum = ctx.series?.episodeNumber ?? null;
  const epTitle = ctx.series?.episodeTitle?.trim() || null;

  const epTag = epNum
    ? `EP ${String(epNum).padStart(2, "0")}${epTitle ? ` — ${epTitle}` : ""}`
    : epTitle;

  const videoTitle = seriesTitle && epTag
    ? `${seriesTitle} | ${epTag}`.slice(0, 120)
    : `${cleanTitle} | ShaaProduction`.slice(0, 120);

  const firstDialogue = ctx.scenes
    .map((s) => s.dialogueExcerpt?.trim())
    .find((d): d is string => Boolean(d && d.length >= 12));

  const coreSummary =
    ctx.storySummary.trim() ||
    ctx.storyOutline?.trim() ||
    (isId
      ? `${cleanTitle} menghadirkan cerita anime 2D orisinal dari SHAA Productions.`
      : `${cleanTitle} presents an original 2D anime story by SHAA Productions.`);

  const castNames = ctx.characters.map((c) => c.name).filter(Boolean);
  const castSentence =
    castNames.length > 0
      ? isId
        ? `Menampilkan ${castNames.join(", ")}.`
        : `Featuring ${castNames.join(", ")}.`
      : "";

  const videoDescription = [coreSummary, castSentence].filter(Boolean).join(" ").slice(0, 950);

  const callToAction = isId
    ? seriesTitle
      ? `Tulis pendapatmu di komentar dan ikuti serial ${seriesTitle} di ShaaProduction agar tidak ketinggalan episode berikutnya.`
      : "Tulis pendapatmu di kolom komentar dan ikuti ShaaProduction untuk karya anime 2D berikutnya."
    : seriesTitle
      ? `Share your thoughts in the comments and follow ${seriesTitle} on ShaaProduction so you never miss the next episode.`
      : "Share your thoughts in the comments and subscribe to ShaaProduction for more original 2D anime.";

  const fallbacks = buildFallbackTagCandidates(ctx);
  const hashtags = sanitizeRelevantHashtags(fallbacks.hashtags, fallbacks.hashtags, 9);
  const youtubeTags = sanitizeYoutubeTags(fallbacks.youtubeTags, fallbacks.youtubeTags, 12);

  const chapterLines =
    ctx.chapters && ctx.chapters.length > 0
      ? `\n\n${isId ? "Bab / Adegan:" : "Chapters:"}\n${ctx.chapters
          .map((ch) => `${ch.timestamp} ${ch.label}`)
          .join("\n")}`
      : "";

  const seriesBlock =
    seriesTitle && epTag
      ? isId
        ? `Serial: ${seriesTitle} (${epTag})${ctx.series?.seriesSynopsis ? `\n${ctx.series.seriesSynopsis.trim()}` : ""}`
        : `Series: ${seriesTitle} (${epTag})${ctx.series?.seriesSynopsis ? `\n${ctx.series.seriesSynopsis.trim()}` : ""}`
      : "";

  const youtubeDescription = [
    ctx.hook?.trim() || firstDialogue || coreSummary,
    coreSummary !== (ctx.hook?.trim() || firstDialogue || "") ? coreSummary : "",
    seriesBlock,
    castSentence,
    chapterLines.trim(),
    callToAction,
    `Studio: SHAA Productions (ShaaProduction)`,
    hashtags.slice(0, 8).join(" "),
  ]
    .filter((part) => part.trim().length > 0)
    .join("\n\n")
    .slice(0, 4900);

  const tiktokHook = (ctx.hook?.trim() || firstDialogue || cleanTitle).slice(0, 140);
  const tiktokCaption = [
    `${tiktokHook}`,
    coreSummary.slice(0, 160),
    isId
      ? seriesTitle
        ? `Lanjutan serial ${seriesTitle} — cek episode penuhnya di ShaaProduction!`
        : "Simpan & bagikan kalau menurutmu menarik!"
      : seriesTitle
        ? `Part of ${seriesTitle} — watch the full series on ShaaProduction!`
        : "Save & share if you enjoyed this scene!",
    hashtags.slice(0, 6).join(" "),
  ]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 2100);

  const youtubeShortsDescription = [
    `${tiktokHook}`,
    coreSummary.slice(0, 180),
    callToAction,
    `${hashtags.slice(0, 5).join(" ")} #Shorts`,
  ]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 950);

  const episodeDescription = seriesTitle
    ? [
        epTag ? `${epTag}:` : "",
        coreSummary,
        ctx.series?.continuitySummary?.trim() ? ctx.series.continuitySummary.trim() : "",
      ]
        .filter(Boolean)
        .join(" ")
        .slice(0, 950)
    : null;

  return {
    videoTitle,
    videoDescription,
    tiktokCaption,
    youtubeDescription,
    youtubeShortsDescription,
    hashtags,
    youtubeTags,
    callToAction,
    seriesTitle,
    episodeDescription,
    language: ctx.language,
    generationSource: "deterministic_fallback",
    modelId: null,
    generatedAt: nowIso,
    editedAt: null,
    autoPublishEnabled: false,
  };
}

/**
 * Normalizes validated AI output (or owner edits) to enforce SHAA quality invariants:
 * - Series consistency (canonical series title preserved).
 * - Non-spammy, topic-relevant hashtags & YouTube keywords.
 * - Strictly `autoPublishEnabled: false`.
 */
export function normalizeSocialMediaMetadata(params: {
  raw: RawSocialMediaMetadataOutput;
  context: SocialMediaMetadataContext;
  generationSource: SocialMetadataGenerationSource;
  modelId: string | null;
  generatedAt?: string;
  editedAt?: string | null;
}): SocialMediaMetadataPackage {
  const { raw, context } = params;
  const fallbacks = buildFallbackTagCandidates(context);
  const hashtags = sanitizeRelevantHashtags(raw.hashtags, fallbacks.hashtags, 10);
  const youtubeTags = sanitizeYoutubeTags(raw.youtubeTags, fallbacks.youtubeTags, 15);

  const canonicalSeriesTitle = context.series?.seriesTitle?.trim() || null;
  const resolvedSeriesTitle = canonicalSeriesTitle
    ? canonicalSeriesTitle
    : raw.seriesTitle?.trim() || null;

  const resolvedEpisodeDescription = resolvedSeriesTitle
    ? raw.episodeDescription?.trim() ||
      context.storySummary.trim().slice(0, 500) ||
      raw.videoDescription.slice(0, 500)
    : null;

  const normalizedShortsDesc = raw.youtubeShortsDescription.includes("#Shorts")
    ? raw.youtubeShortsDescription.trim()
    : `${raw.youtubeShortsDescription.trim()}\n#Shorts`.slice(0, 1000);

  return {
    videoTitle: raw.videoTitle.trim().slice(0, 120),
    videoDescription: raw.videoDescription.trim().slice(0, 1000),
    tiktokCaption: raw.tiktokCaption.trim().slice(0, 2200),
    youtubeDescription: raw.youtubeDescription.trim().slice(0, 5000),
    youtubeShortsDescription: normalizedShortsDesc,
    hashtags,
    youtubeTags,
    callToAction: raw.callToAction.trim().slice(0, 300),
    seriesTitle: resolvedSeriesTitle,
    episodeDescription: resolvedEpisodeDescription,
    language: context.language,
    generationSource: params.generationSource,
    modelId: params.modelId,
    generatedAt: params.generatedAt ?? new Date().toISOString(),
    editedAt: params.editedAt ?? null,
    autoPublishEnabled: false,
  };
}

export const SOCIAL_METADATA_JSON_CONTRACT =
  'REQUIRED JSON SCHEMA: {"videoTitle":"str(max 100 chars)","videoDescription":"str(short bio 2-3 sentences)","tiktokCaption":"str(punchy hook-first TikTok caption + 4-6 relevant hashtags)","youtubeDescription":"str(structured YouTube long description with hook, context, chapters if provided, CTA, relevant hashtags)","youtubeShortsDescription":"str(tight Shorts description ending with #Shorts)","hashtags":["#RelevantTag1","#RelevantTag2"],"youtubeTags":["keyword phrase 1","keyword phrase 2"],"callToAction":"str","seriesTitle":"str or null","episodeDescription":"str or null"}';

export function buildSocialMetadataPromptMessages(
  ctx: SocialMediaMetadataContext
): Array<{ role: "system" | "user"; content: string }> {
  const isId = ctx.language === "id";
  const langName = isId ? "Bahasa Indonesia" : "English";

  const compactScenes = ctx.scenes
    .slice(0, 14)
    .map((sc) => {
      const parts = [
        `S${sc.sceneNumber}(${sc.title.slice(0, 48)})`,
        sc.dialogueExcerpt ? `Dialog: "${sc.dialogueExcerpt.trim().slice(0, 140)}"` : "",
        sc.visualSummary ? `Visual: ${sc.visualSummary.trim().slice(0, 110)}` : "",
      ].filter(Boolean);
      return `- ${parts.join(" | ")}`;
    })
    .join("\n");

  const compactChapters =
    ctx.chapters && ctx.chapters.length > 0
      ? ctx.chapters
          .slice(0, 12)
          .map((ch) => `${ch.timestamp} ${ch.label}`)
          .join(" | ")
      : "None";

  const castText =
    ctx.characters.length > 0
      ? ctx.characters
          .slice(0, 8)
          .map((c) => `${c.name}${c.role ? ` (${c.role})` : ""}`)
          .join(", ")
      : "SHAA Cast";

  const seriesSection = ctx.series
    ? [
        `SERIES CONTEXT (KEEP CONSISTENT ACROSS EPISODES):`,
        `- Canonical Series Title (MUST preserve exact title in seriesTitle): ${ctx.series.seriesTitle}`,
        `- Episode: ${ctx.series.episodeNumber ? `Episode ${ctx.series.episodeNumber}` : "Episode"}${ctx.series.episodeTitle ? ` — ${ctx.series.episodeTitle}` : ""}`,
        ctx.series.seriesSynopsis ? `- Series Synopsis: ${ctx.series.seriesSynopsis.slice(0, 260)}` : "",
        ctx.series.previousEpisodeTitles && ctx.series.previousEpisodeTitles.length > 0
          ? `- Previous Episodes: ${ctx.series.previousEpisodeTitles.slice(-4).join(" | ")}`
          : "",
        ctx.series.continuitySummary
          ? `- Continuity: ${ctx.series.continuitySummary.slice(0, 200)}`
          : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "SERIES CONTEXT: Standalone video (set seriesTitle=null and episodeDescription=null).";

  const infoSection = ctx.informationalSelection
    ? `Informational Focus: primary=${ctx.informationalSelection.primaryCategory}, supporting=[${ctx.informationalSelection.supportingCategories.join(", ")}], style=${ctx.informationalSelection.primaryPresentationStyle}`
    : "";

  const systemPrompt = [
    "You are SHAA AI Brain v2 — Publishing & Social Media Metadata Strategist for SHAA Productions (2D anime studio).",
    `Write ALL metadata strictly in natural, authentic ${langName}.`,
    "RULES:",
    "1. Ground EVERY field in the actual video story, scenes, dialogue, characters, and genre — NEVER rely on the title alone and NEVER invent plot twists not present in the content.",
    "2. Differentiate platform styles cleanly: `tiktokCaption` must be punchy, conversational, scroll-stopping, and concise; `youtubeDescription` must be structured, informative, SEO-friendly, and include chapter timestamps when provided; `youtubeShortsDescription` must be sharp vertical-feed copy with #Shorts.",
    "3. Hashtags must be strictly relevant to the video topic, anime genre, characters, and ShaaProduction — NEVER use generic spam tags (#fyp, #viral, #foryou, #xyzbca, #trending).",
    "4. `youtubeTags` must be clean searchable keyword phrases (no '#' prefix).",
    "5. For series videos, keep `seriesTitle` identical to the canonical series title and craft an `episodeDescription` aligned with series continuity. For standalone videos, set both to null.",
    "6. Metadata is for owner review & manual copy only (never claim auto-publishing).",
    "OUTPUT EFFICIENCY RULE: Keep internal chain-of-thought brief and purposeful so output budget is never exhausted, then emit ONLY one complete valid minified JSON object matching the schema.",
  ].join("\n");

  const userPrompt = [
    `VIDEO METADATA CONTEXT:`,
    `- Project Title: ${ctx.projectTitle}`,
    `- Content Type: ${ctx.contentType} | Genres: ${ctx.genres.join(", ") || "Anime"}`,
    infoSection,
    `- Platform: ${ctx.platform} | Aspect: ${ctx.aspectRatio} | Duration: ${Math.round(ctx.durationSeconds)}s | Language: ${langName}`,
    `- Characters: ${castText}`,
    `- Story Summary: ${ctx.storySummary.slice(0, 600)}`,
    ctx.hook ? `- Opening Hook: ${ctx.hook.slice(0, 220)}` : "",
    ctx.storyOutline ? `- Story Outline: ${ctx.storyOutline.slice(0, 450)}` : "",
    ctx.conflict ? `- Conflict: ${ctx.conflict.slice(0, 220)}` : "",
    ctx.climax ? `- Climax: ${ctx.climax.slice(0, 220)}` : "",
    ctx.ending ? `- Ending: ${ctx.ending.slice(0, 220)}` : "",
    `- Chapters: ${compactChapters}`,
    seriesSection,
    compactScenes ? `ACTUAL VIDEO SCENES & DIALOGUE:\n${compactScenes}` : "",
    SOCIAL_METADATA_JSON_CONTRACT,
  ]
    .filter(Boolean)
    .join("\n\n");

  return [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt },
  ];
}

export interface GenerateAiSocialMediaMetadataResult {
  metadata: SocialMediaMetadataPackage;
  meta: DeepSeekCompletionResult;
}

/**
 * Invokes SHAA AI Brain v2 on fixed model `deepseek-v4-flash` to generate
 * validated, content-grounded social media publishing metadata.
 *
 * Uses the hardened `finish_reason=length` budget & bounded 1-retry mechanism:
 * NEVER returns or persists incomplete/truncated AI JSON!
 */
export async function generateAiSocialMediaMetadata(
  context: SocialMediaMetadataContext,
  options?: {
    deepseekAdapter?: {
      createStructuredJsonCompletion: <T>(
        req: DeepSeekStructuredJsonRequest,
        schema: z.ZodType<T>
      ) => Promise<{ data: T; meta: DeepSeekCompletionResult }>;
    };
  }
): Promise<GenerateAiSocialMediaMetadataResult> {
  const fixedModel = resolveFixedBrainModelIdentity();

  const rawAdapter =
    options?.deepseekAdapter ??
    (() => {
      const cfg = getDeepSeekConfig();
      if (!cfg?.apiKey) {
        throw new ProviderError({
          provider: "sumopod",
          code: "CONFIG_ERROR",
          retryable: false,
          message:
            "DEEPSEEK_API_KEY is not configured. Configure Sumopod DeepSeek to generate AI Social Media Metadata.",
        });
      }
      return createSumopodAdapter({ model: fixedModel.modelId });
    })();

  const guardedAdapter = createFixedModelGuardedAdapter(rawAdapter, fixedModel);
  const messages = buildSocialMetadataPromptMessages(context);

  const maxTokens = computeBrainStageMaxTokens({
    baseJsonTokens: 2_560,
    reasoningHeadroom: DEEPSEEK_OUTPUT_BUDGETS.brainStageReasoningHeadroomTokens,
    maxCeiling: 12_288,
  });

  const { data, meta } = await guardedAdapter.createStructuredJsonCompletion(
    {
      model: fixedModel.modelId,
      messages,
      temperature: 0.45,
      maxTokens,
      timeoutMs: AI_SOCKET_TIMEOUT_MS.deepseekSocialMetadata,
      maxTruncationRetries: DEEPSEEK_OUTPUT_BUDGETS.maxTruncationRecoveryRetries,
      truncationRecoveryMaxTokensCeiling: 16_384,
    },
    socialMediaMetadataOutputSchema
  );

  const metadata = normalizeSocialMediaMetadata({
    raw: data,
    context,
    generationSource: "ai_brain_deepseek",
    modelId: meta.model || fixedModel.modelId,
  });

  return { metadata, meta };
}
