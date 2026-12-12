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
  episodeTitle?: string | null;
  episodeNumber?: number | null;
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
      youtubeShortsCaption: caption,
      tiktokTitle: teaserTitle,
      tiktokCaption: `${teaserTitle} ${teaserHashtags.join(" ")}`.trim(),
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
  };
}
