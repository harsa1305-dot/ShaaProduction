import type { MascotSlug } from "@/lib/mascots/official-mascots";

/**
 * Pure, zero-Zod creative domain constants & cast-resolution helpers safe for
 * Client Components without pulling Zod validation schemas into browser bundles.
 */
export const ENTERTAINMENT_GENRES = [
  "Fantasy",
  "Comedy",
  "Mystery",
  "Adventure",
  "Slice of Life",
  "Drama",
  "Action",
  "Supernatural",
] as const;

export const INFORMATIONAL_CATEGORIES = [
  "History",
  "Science",
  "Technology",
  "Biography",
  "Geography & Nature",
  "Economics & Society",
  "Psychology",
  "Education",
] as const;

export type InformationalPresentationStyle =
  | "documentary"
  | "explainer"
  | "storytelling"
  | "investigative"
  | "timeline"
  | "case_study";

export const INFORMATIONAL_PRESENTATION_STYLES: readonly {
  id: InformationalPresentationStyle;
  label: { id: string; en: string };
}[] = [
  { id: "documentary", label: { id: "Dokumenter (Documentary)", en: "Documentary" } },
  { id: "explainer", label: { id: "Penjelasan (Explainer)", en: "Explainer" } },
  { id: "storytelling", label: { id: "Storytelling Edukatif", en: "Storytelling" } },
  { id: "investigative", label: { id: "Investigatif (Investigative)", en: "Investigative" } },
  { id: "timeline", label: { id: "Kronologi (Timeline)", en: "Timeline" } },
  { id: "case_study", label: { id: "Studi Kasus (Case Study)", en: "Case Study" } },
] as const;

/**
 * Two owner-approved primary production workflow modes (Addendum #2):
 *   - `post_youtube`: 16:9 full-length YouTube + automatic ~30s 9:16 TikTok promotional teaser.
 *   - `post_short`: 9:16 short-form targeting TikTok and/or YouTube Shorts (standalone or <= 5 episode series).
 */
export type ProductionWorkflowMode = "post_youtube" | "post_short";
export type ShortFormTargetPlatform = "tiktok" | "youtube_shorts";

export const RECOMMENDED_DEFAULT_DURATIONS = {
  entertainmentYoutubeSeconds: 300, // ~5 minutes
  informationalYoutubeSeconds: 600, // ~10 minutes
  shortFormStandaloneSeconds: 30,
  tiktokTeaserSeconds: 30,
  maxTikTokSeriesEpisodes: 5,
} as const;

/** Backward-compatible union of Entertainment genres + Informational categories. */
export const AVAILABLE_GENRES = [
  "Action",
  "Fantasy",
  "Comedy",
  "Mystery",
  "Sci-Fi",
  "Slice of Life",
  "Drama",
  "Adventure",
  "Thriller",
  "History",
  "Science",
  "Technology",
  "Psychology",
  "Mythology",
  "Biography",
  "Geography & Nature",
  "Economics & Society",
  "Education",
] as const;

/**
 * Normalizes optional multi-presenter selection (`presenterSlugs`: 0..3 unique official mascots)
 * and keeps scalar `presenterSlug` synced to `presenterSlugs[0] ?? null` for backward compatibility
 * with legacy single-presenter payloads and relational DB constraints.
 *
 * Supports: none (`[]`), Neoz only, Vara only, Yuji only, any 2-mascot combination, or all 3 simultaneously.
 */
export function normalizePresenterSlugs(input: {
  presenterSlug?: MascotSlug | null;
  presenterSlugs?: readonly string[] | null;
}): MascotSlug[] {
  if (Array.isArray(input.presenterSlugs)) {
    const dedup: MascotSlug[] = [];
    for (const raw of input.presenterSlugs) {
      const norm = String(raw).trim().toLowerCase();
      if (
        (norm === "neoz" || norm === "vara" || norm === "yuji") &&
        !dedup.includes(norm)
      ) {
        dedup.push(norm);
      }
    }
    return dedup;
  }
  if (
    input.presenterSlug === "neoz" ||
    input.presenterSlug === "vara" ||
    input.presenterSlug === "yuji"
  ) {
    return [input.presenterSlug];
  }
  return [];
}

/**
 * Resolves normalized `presenterSlugs` (0..3 mascots), primary `presenterSlug` (`presenterSlugs[0] ?? null`),
 * and deduplicated `mainCastSlugs` while preserving 100% backward compatibility with legacy payloads.
 */
export function resolveEffectiveCastSelection(input: {
  presenterSlug?: MascotSlug | null;
  presenterSlugs?: readonly string[] | null;
  mainCastSlugs?: string[] | null;
}): {
  presenterSlug: MascotSlug | null;
  presenterSlugs: MascotSlug[];
  mainCastSlugs: string[];
} {
  const hasExplicitPresenterSlugs = Array.isArray(input.presenterSlugs);
  const presenterSlugs = normalizePresenterSlugs({
    presenterSlug: input.presenterSlug,
    presenterSlugs: input.presenterSlugs,
  });
  const presenterSlug: MascotSlug | null = presenterSlugs[0] ?? null;

  const cleanedCast = Array.isArray(input.mainCastSlugs)
    ? [
        ...new Set(
          input.mainCastSlugs
            .map((s) => String(s).trim().toLowerCase())
            .filter((s) => s.length >= 2)
        ),
      ]
    : [];

  if (cleanedCast.length > 0) {
    return { presenterSlug, presenterSlugs, mainCastSlugs: cleanedCast };
  }

  if (presenterSlugs.length > 0) {
    return {
      presenterSlug,
      presenterSlugs,
      mainCastSlugs: [...presenterSlugs],
    };
  }

  const explicitNoPresenter =
    input.presenterSlug === null ||
    (hasExplicitPresenterSlugs && presenterSlugs.length === 0);

  return {
    presenterSlug: explicitNoPresenter ? null : "neoz",
    presenterSlugs: explicitNoPresenter ? [] : ["neoz"],
    mainCastSlugs: ["neoz"],
  };
}
