import {
  buildDeterministicSocialMediaMetadata,
  type SocialMediaMetadataPackage,
} from "@/lib/brain/social-metadata-generator";
import type { InformationalContentSelection } from "@/lib/creative/informational-selection";
import { getOfficialMascot, type MascotSlug } from "@/lib/mascots/official-mascots";
import type {
  PlannedClipSpec,
  ProductionClipRecord,
  ProductionLanguage,
  PublishingPackageRecord,
} from "./types";

function formatChapterTimestamp(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function toSafeHashtag(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9\u00C0-\u024F]+/g, "")
    .slice(0, 32);
  if (cleaned.length < 2) return null;
  return `#${cleaned}`;
}

/**
 * Generates a Publishing Package strictly derived from real Creative Flow project & clip data.
 *
 * Guarantees (Section N):
 *   - NEVER fabricates story details, plot points, or characters not present in the project.
 *   - Thumbnail strictly references an existing video frame + typography overlay spec
 *     (`paidImageGenerationUsed: false` — ZERO paid image generation calls!).
 *   - Computes a concrete 30-second TikTok teaser clip selection from real planned/completed clips.
 */
export function buildPublishingPackage(params: {
  productionRunId: string;
  projectId: string;
  projectTitle: string;
  seriesId?: string | null;
  seriesTitle?: string | null;
  seriesSynopsis?: string | null;
  episodeTitle?: string | null;
  episodeNumber?: number | null;
  contentType?: "entertainment" | "informational";
  platform?: string;
  aspectRatio?: "16:9" | "9:16";
  storySummary: string;
  genres: string[];
  informationalSelection?: InformationalContentSelection | null;
  presenterSlug: MascotSlug | null;
  language: ProductionLanguage;
  clips: Array<
    Pick<
      PlannedClipSpec | ProductionClipRecord,
      "clipOrder" | "sceneTitle" | "durationSeconds" | "characterSlugs"
    > & { storagePath?: string | null }
  >;
  finalExportStoragePath?: string | null;
  teaserExportStoragePath?: string | null;
}): PublishingPackageRecord {
  const isId = params.language === "id";
  const cleanTitle = params.projectTitle.trim() || "SHAA Productions Anime";
  const episodeLabel = params.episodeNumber
    ? `EP ${String(params.episodeNumber).padStart(2, "0")}${
        params.episodeTitle?.trim() ? ` — ${params.episodeTitle.trim()}` : ""
      }`
    : params.episodeTitle?.trim() || null;

  const videoTitle = episodeLabel
    ? `${cleanTitle} | ${episodeLabel} | ShaaProduction`
    : `${cleanTitle} | ShaaProduction`;

  const ordered = [...params.clips].sort((a, b) => a.clipOrder - b.clipOrder);

  // Build real chapter timestamps from actual clip offsets
  const chapters: PublishingPackageRecord["chapters"] = [];
  let cursorSec = 0;
  for (const clip of ordered) {
    const baseSceneTitle = clip.sceneTitle.replace(/\s*\[Beat \d+\/\d+\]$/, "").trim();
    const lastChapter = chapters[chapters.length - 1];
    if (!lastChapter || lastChapter.label !== baseSceneTitle) {
      chapters.push({
        timestamp: formatChapterTimestamp(cursorSec),
        startSeconds: cursorSec,
        label: baseSceneTitle || `Scene ${clip.clipOrder}`,
      });
    }
    cursorSec += clip.durationSeconds;
  }

  // Strictly reuse existing character slugs & genres from project
  const characterTags = new Set<string>();
  for (const clip of ordered) {
    for (const slug of clip.characterSlugs) {
      const tag = toSafeHashtag(slug);
      if (tag) characterTags.add(tag);
    }
  }

  const infoSel = params.informationalSelection ?? null;
  const infoCategoryTags = infoSel
    ? [infoSel.primaryCategory, ...infoSel.supportingCategories]
        .map(toSafeHashtag)
        .filter((t): t is string => t !== null)
    : [];
  const infoStyleTags = infoSel
    ? [
        infoSel.primaryPresentationStyle,
        ...(infoSel.supportingPresentationStyle ? [infoSel.supportingPresentationStyle] : []),
      ]
        .map(toSafeHashtag)
        .filter((t): t is string => t !== null)
    : [];

  const genreTags = [
    ...new Set([
      ...infoCategoryTags,
      ...params.genres.map(toSafeHashtag).filter((t): t is string => t !== null),
      ...infoStyleTags,
    ]),
  ];

  const baseHashtags = isId
    ? ["#ShaaProduction", "#AnimeIndonesia", "#AnimeOriginal", "#AnimasiAI"]
    : ["#ShaaProduction", "#OriginalAnime", "#IndieAnime", "#AnimeShorts"];

  const hashtags = [
    ...new Set([...baseHashtags, ...genreTags, ...characterTags]),
  ].slice(0, 12);

  const summaryText = params.storySummary.trim()
    ? params.storySummary.trim()
    : isId
      ? `${cleanTitle} — diproduksi di SHAA Productions.`
      : `${cleanTitle} — produced by SHAA Productions.`;

  const chapterBlock =
    chapters.length > 0
      ? `\n\n${isId ? "Daftar Adegan:" : "Chapters:"}\n${chapters
          .map((ch) => `${ch.timestamp} ${ch.label}`)
          .join("\n")}`
      : "";

  const description = [
    summaryText,
    chapterBlock.trim(),
    `${isId ? "Studio" : "Studio"}: SHAA Productions (ShaaProduction)`,
    hashtags.join(" "),
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");

  const caption = `${episodeLabel ? `${cleanTitle} (${episodeLabel})` : cleanTitle} — ${summaryText.slice(0, 140)} ${hashtags.slice(0, 6).join(" ")}`.trim();

  // Select contiguous hook clips totaling <= 30 seconds for TikTok teaser
  const teaserClipOrders: number[] = [];
  let teaserSeconds = 0;
  for (const clip of ordered) {
    if (teaserSeconds + clip.durationSeconds <= 30) {
      teaserClipOrders.push(clip.clipOrder);
      teaserSeconds += clip.durationSeconds;
    } else if (teaserClipOrders.length === 0) {
      teaserClipOrders.push(clip.clipOrder);
      teaserSeconds = Math.min(30, clip.durationSeconds);
      break;
    } else {
      break;
    }
  }

  // Pick existing frame source (NO paid image generation!)
  const firstArchivedClip = ordered.find((c) => Boolean(c.storagePath));
  const frameBucket: PublishingPackageRecord["thumbnail"]["frameBucket"] =
    params.finalExportStoragePath
      ? "exports"
      : firstArchivedClip?.storagePath
        ? "clips"
        : null;
  const frameStoragePath =
    params.finalExportStoragePath ?? firstArchivedClip?.storagePath ?? null;

  const presenter = params.presenterSlug
    ? getOfficialMascot(params.presenterSlug)
    : null;
  const accentHex = presenter?.accentHex ?? "#E11D48";
  const teaserTitle = isId
    ? `Teaser 30s · ${cleanTitle}${episodeLabel ? ` (${episodeLabel})` : ""}`
    : `30s Teaser · ${cleanTitle}${episodeLabel ? ` (${episodeLabel})` : ""}`;

  const teaserHashtags = [
    ...new Set(["#ShaaProduction", "#TikTokAnime", "#AnimeTeaser", ...genreTags.slice(0, 3)]),
  ];

  const selectedTeaserClips = ordered.filter((c) => teaserClipOrders.includes(c.clipOrder));
  const selectedMomentSummary =
    selectedTeaserClips.length > 0
      ? selectedTeaserClips
          .map((c) => `#${c.clipOrder} ${c.sceneTitle} (${c.durationSeconds}s)`)
          .join(" → ")
      : cleanTitle;
  const teaserHookLine = isId
    ? `Cuplikan 30 detik "${cleanTitle}" — saksikan versi penuh di YouTube ShaaProduction.`
    : `30s highlight from "${cleanTitle}" — watch the full episode on ShaaProduction YouTube.`;
  const teaserPacingNote = isId
    ? `Teaser vertikal 9:16 berdurasi ${teaserSeconds}s (${teaserClipOrders.length} klip terpilih) dengan pacing cepat, hook 3 detik pertama, dan subtitle aman di zona tengah-bawah.`
    : `Vertical 9:16 promotional teaser (${teaserSeconds}s across ${teaserClipOrders.length} selected clip(s)) with crisp hook pacing and bottom-safe subtitles.`;
  const teaserCallToAction = isId
    ? "Tonton episode lengkapnya di YouTube ShaaProduction."
    : "Watch the full episode on ShaaProduction YouTube.";
  const separateOutputNotice = isId
    ? "Output promosi terpisah (9:16 ~30 detik) — bukan potongan acak dan tidak mengubah render penuh YouTube 16:9."
    : "Separate promotional output (9:16 ~30s) — intentionally selected hook clips, never altering the full-length 16:9 YouTube master.";

  const totalDurationSeconds = ordered.reduce(
    (sum, c) => sum + Math.max(0, Number(c.durationSeconds ?? 0)),
    0
  );
  const uniqueCharacters = new Map<string, { slug: string; name: string }>();
  for (const clip of ordered) {
    for (const slug of clip.characterSlugs) {
      if (!slug) continue;
      const mascot = getOfficialMascot(slug as MascotSlug);
      uniqueCharacters.set(slug, { slug, name: mascot?.name ?? slug });
    }
  }
  if (presenter && !uniqueCharacters.has(presenter.slug)) {
    uniqueCharacters.set(presenter.slug, { slug: presenter.slug, name: presenter.name });
  }

  const deterministicSocial = buildDeterministicSocialMediaMetadata({
    projectId: params.projectId,
    productionRunId: params.productionRunId,
    projectTitle: cleanTitle,
    contentType: params.contentType ?? (infoSel ? "informational" : "entertainment"),
    language: params.language,
    platform: params.platform ?? "youtube",
    aspectRatio: params.aspectRatio ?? "16:9",
    durationSeconds: totalDurationSeconds,
    genres: params.genres,
    informationalSelection: infoSel,
    storySummary: summaryText,
    characters: [...uniqueCharacters.values()],
    scenes: ordered.map((c, idx) => ({
      sceneNumber: idx + 1,
      title: c.sceneTitle,
      durationSeconds: c.durationSeconds,
      characterSlugs: c.characterSlugs,
    })),
    chapters,
    series: params.seriesTitle
      ? {
          seriesId: params.seriesId ?? "",
          seriesTitle: params.seriesTitle,
          seriesSynopsis: params.seriesSynopsis ?? undefined,
          episodeNumber: params.episodeNumber ?? null,
          episodeTitle: params.episodeTitle ?? null,
        }
      : null,
  });

  return {
    productionRunId: params.productionRunId,
    projectId: params.projectId,
    language: params.language,
    videoTitle,
    description,
    caption,
    hashtags,
    chapters,
    thumbnail: {
      sourceMode: "video_frame_with_typography",
      frameBucket,
      frameStoragePath,
      frameTimestampSeconds: ordered[0] ? Math.min(2, ordered[0].durationSeconds / 2) : 0,
      headlineText: cleanTitle.slice(0, 48),
      subtitleBadge: episodeLabel ? episodeLabel.slice(0, 32) : "SHAA PRODUCTIONS",
      accentHex,
      paidImageGenerationUsed: false,
    },
    tiktokTeaser30s: {
      targetSeconds: 30,
      selectedSeconds: teaserSeconds,
      aspectRatio: "9:16",
      clipOrders: teaserClipOrders,
      hookTitle: teaserTitle,
      hookLine: teaserHookLine,
      selectedMomentSummary,
      pacingNote: teaserPacingNote,
      callToAction: teaserCallToAction,
      separateOutputNotice,
      caption: `${teaserTitle} — ${summaryText.slice(0, 100)} ${teaserCallToAction} ${teaserHashtags.join(" ")}`.trim(),
      hashtags: teaserHashtags,
    },
    shortFormBundle: {
      youtubeShortsTitle: `${cleanTitle}${episodeLabel ? ` · ${episodeLabel}` : ""} #Shorts`,
      youtubeShortsCaption: deterministicSocial.youtubeShortsDescription,
      tiktokTitle: teaserTitle,
      tiktokCaption: deterministicSocial.tiktokCaption,
      hashtags: [...new Set([...teaserHashtags, "#YouTubeShorts"])],
    },
    generatedFromCreativeFlowOnly: true,
    informationalContext: infoSel
      ? {
          selectionMode: infoSel.selectionMode,
          primaryCategory: infoSel.primaryCategory,
          supportingCategories: [...infoSel.supportingCategories],
          primaryPresentationStyle: infoSel.primaryPresentationStyle,
          supportingPresentationStyle: infoSel.supportingPresentationStyle,
          ownerOverridden: infoSel.ownerOverridden,
        }
      : null,
    groundingStatus: params.finalExportStoragePath
      ? "grounded_to_final_video"
      : "draft_from_plan",
    finalVideoStoragePath: params.finalExportStoragePath ?? null,
    teaserVideoStoragePath: params.teaserExportStoragePath ?? null,
    autoPublishEnabled: false,
    socialMetadata: deterministicSocial,
  };
}

/**
 * Applies a validated `SocialMediaMetadataPackage` onto a `PublishingPackageRecord`
 * while keeping top-level publishing fields and `shortFormBundle` synchronized.
 */
export function applySocialMetadataToPublishingPackage(
  pkg: PublishingPackageRecord,
  metadata: SocialMediaMetadataPackage
): PublishingPackageRecord {
  return {
    ...pkg,
    language: metadata.language,
    videoTitle: metadata.videoTitle,
    description: metadata.youtubeDescription,
    caption: metadata.tiktokCaption,
    hashtags: metadata.hashtags,
    shortFormBundle: {
      ...pkg.shortFormBundle,
      youtubeShortsTitle: `${metadata.videoTitle.slice(0, 88)} #Shorts`,
      youtubeShortsCaption: metadata.youtubeShortsDescription,
      tiktokTitle: metadata.videoTitle.slice(0, 96),
      tiktokCaption: metadata.tiktokCaption,
      hashtags: [...new Set([...metadata.hashtags, "#YouTubeShorts"])].slice(0, 12),
    },
    autoPublishEnabled: false,
    socialMetadata: {
      ...metadata,
      autoPublishEnabled: false,
    },
  };
}

/**
 * Extracts a persisted `SocialMediaMetadataPackage` from a raw `public.production_publishing_packages`
 * DB row (`short_form_bundle.aiSocialMetadata`), returning `null` if none has been saved yet.
 */
export function extractSocialMetadataFromPublishingRow(
  row: Record<string, unknown> | null | undefined
): SocialMediaMetadataPackage | null {
  if (!row) return null;
  const sfb =
    row.short_form_bundle && typeof row.short_form_bundle === "object" && !Array.isArray(row.short_form_bundle)
      ? (row.short_form_bundle as Record<string, unknown>)
      : null;
  const raw =
    sfb?.aiSocialMetadata && typeof sfb.aiSocialMetadata === "object" && !Array.isArray(sfb.aiSocialMetadata)
      ? (sfb.aiSocialMetadata as Record<string, unknown>)
      : null;

  if (raw && typeof raw.videoTitle === "string" && raw.videoTitle.trim().length > 0) {
    const source =
      raw.generationSource === "ai_brain_deepseek" ||
      raw.generationSource === "owner_edited" ||
      raw.generationSource === "deterministic_fallback"
        ? raw.generationSource
        : "deterministic_fallback";
    return {
      videoTitle: String(raw.videoTitle),
      videoDescription: String(raw.videoDescription ?? row.description ?? ""),
      tiktokCaption: String(raw.tiktokCaption ?? row.caption ?? ""),
      youtubeDescription: String(raw.youtubeDescription ?? row.description ?? ""),
      youtubeShortsDescription: String(
        raw.youtubeShortsDescription ?? sfb?.youtubeShortsCaption ?? row.caption ?? ""
      ),
      hashtags: Array.isArray(raw.hashtags)
        ? raw.hashtags.map(String)
        : Array.isArray(row.hashtags)
          ? row.hashtags.map(String)
          : [],
      youtubeTags: Array.isArray(raw.youtubeTags) ? raw.youtubeTags.map(String) : [],
      callToAction: String(raw.callToAction ?? ""),
      seriesTitle:
        typeof raw.seriesTitle === "string" && raw.seriesTitle.trim().length > 0
          ? raw.seriesTitle.trim()
          : null,
      episodeDescription:
        typeof raw.episodeDescription === "string" && raw.episodeDescription.trim().length > 0
          ? raw.episodeDescription.trim()
          : null,
      language: raw.language === "en" || row.language === "en" ? "en" : "id",
      generationSource: source,
      modelId: typeof raw.modelId === "string" ? raw.modelId : null,
      generatedAt: String(raw.generatedAt ?? row.created_at ?? new Date().toISOString()),
      editedAt: typeof raw.editedAt === "string" ? raw.editedAt : null,
      autoPublishEnabled: false,
    };
  }

  // Legacy row saved before aiSocialMetadata existed: synthesize clean view from persisted columns
  const legacyTitle = typeof row.video_title === "string" ? row.video_title.trim() : "";
  if (!legacyTitle) return null;
  const legacyDesc = typeof row.description === "string" ? row.description : "";
  const legacyCap = typeof row.caption === "string" ? row.caption : "";
  const legacyTags = Array.isArray(row.hashtags) ? row.hashtags.map(String) : [];

  return {
    videoTitle: legacyTitle,
    videoDescription: legacyDesc.slice(0, 600),
    tiktokCaption: legacyCap || legacyTitle,
    youtubeDescription: legacyDesc || legacyTitle,
    youtubeShortsDescription:
      typeof sfb?.youtubeShortsCaption === "string" && sfb.youtubeShortsCaption.trim()
        ? sfb.youtubeShortsCaption
        : `${legacyCap || legacyTitle} #Shorts`,
    hashtags: legacyTags,
    youtubeTags: legacyTags.map((t) => t.replace(/^#+/, "")).filter(Boolean),
    callToAction:
      row.language === "en"
        ? "Watch and follow ShaaProduction for more original anime."
        : "Ikuti ShaaProduction untuk karya anime original berikutnya.",
    seriesTitle: null,
    episodeDescription: null,
    language: row.language === "en" ? "en" : "id",
    generationSource: "deterministic_fallback",
    modelId: null,
    generatedAt: String(row.created_at ?? new Date().toISOString()),
    editedAt: null,
    autoPublishEnabled: false,
  };
}
