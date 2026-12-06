import type { MascotSlug } from "@/lib/mascots/official-mascots";

/**
 * Pure, zero-Zod creative domain constants & cast-resolution helpers safe for
 * Client Components without pulling Zod validation schemas into browser bundles.
 */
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
] as const;

/**
 * Resolves normalized `presenterSlug` (`null` allowed) and deduplicated `mainCastSlugs`
 * while preserving 100% backward compatibility with legacy single-character payloads.
 */
export function resolveEffectiveCastSelection(input: {
  presenterSlug?: MascotSlug | null;
  mainCastSlugs?: string[] | null;
}): {
  presenterSlug: MascotSlug | null;
  mainCastSlugs: string[];
} {
  const presenterSlug: MascotSlug | null =
    input.presenterSlug === "neoz" ||
    input.presenterSlug === "vara" ||
    input.presenterSlug === "yuji"
      ? input.presenterSlug
      : null;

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
    return { presenterSlug, mainCastSlugs: cleanedCast };
  }

  return {
    presenterSlug: presenterSlug ?? (input.presenterSlug === null ? null : "neoz"),
    mainCastSlugs: [presenterSlug ?? "neoz"],
  };
}
