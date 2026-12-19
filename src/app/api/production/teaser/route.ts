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
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { assertNoClientUserIdOverride } from "@/lib/voice";

export const maxDuration = 300;

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const teaserRequestSchema = z
  .object({
    runId: z.string().uuid(),
    clipOrders: z.array(z.number().int().min(1)).max(10).optional(),
    maxTeaserSeconds: z.number().int().min(6).max(35).optional(),
    /** Explicit owner opt-in for burned-in subtitles on teaser (strictly `false` by default). */
    includeSubtitles: z.boolean().optional().default(false),
    visualIntensity: visualIntensityInputSchema.optional(),
    entertainmentPalette: entertainmentPaletteInputSchema.nullable().optional(),
    visualEffectFlags: visualEffectFlagsPatchSchema.optional(),
    motionMode: z
      .enum(["auto_smart", "animate_on_twos_12_in_24", "smooth_24fps"])
      .optional(),
  })
  .strict();

async function loadTeaserVisualContext(
  ownerId: string,
  runId: string,
  overrides: {
    visualIntensity?: VisualIntensityId;
    entertainmentPalette?: EntertainmentPaletteId | null;
    visualEffectFlags?: Partial<CompositingEffectFlags>;
    motionMode?: AnimeMotionConfig["mode"];
  }
): Promise<{
  visualProfile: ResolvedVisualProfileConfig | null;
  motionConfig: Partial<AnimeMotionConfig> | null;
  informationalSelection: InformationalContentSelection | null;
}> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return {
      visualProfile: null,
      motionConfig: overrides.motionMode ? { mode: overrides.motionMode } : null,
      informationalSelection: null,
    };
  }
  const { data: runRow } = await supabase
    .from("production_runs")
    .select("project_id")
    .eq("id", runId)
    .eq("user_id", ownerId)
    .maybeSingle();
  const projectId = typeof runRow?.project_id === "string" ? runRow.project_id : null;
  if (!projectId) {
    return {
      visualProfile: null,
      motionConfig: overrides.motionMode ? { mode: overrides.motionMode } : null,
      informationalSelection: null,
    };
  }
  const { data: projRow } = await supabase
    .from("projects")
    .select("content_type, genres, idea_prompt, packaging")
    .eq("user_id", ownerId)
    .eq("id", projectId)
    .maybeSingle();
  if (!projRow) {
    return {
      visualProfile: null,
      motionConfig: overrides.motionMode ? { mode: overrides.motionMode } : null,
      informationalSelection: null,
    };
  }
  const pPkg =
    projRow.packaging && typeof projRow.packaging === "object"
      ? (projRow.packaging as Record<string, unknown>)
      : {};
  const projContentType =
    projRow.content_type === "informational" ? "informational" : "entertainment";
  const projGenres = Array.isArray(projRow.genres) ? projRow.genres.map(String) : [];
  const informationalSelection = resolveInformationalSelectionFromRecord({
    contentType: projContentType,
    packaging: pPkg,
    informationalCategory:
      typeof pPkg.informationalCategory === "string" ? pPkg.informationalCategory : null,
    presentationStyle:
      typeof pPkg.presentationStyle === "string" ? pPkg.presentationStyle : null,
    genres: projGenres,
  });
  const mergedFlags: Partial<CompositingEffectFlags> = {
    ...(pPkg.visualEffectFlags && typeof pPkg.visualEffectFlags === "object"
      ? (pPkg.visualEffectFlags as Partial<CompositingEffectFlags>)
      : {}),
    ...(overrides.visualEffectFlags ?? {}),
  };
  const visualProfile = resolveProjectVisualProfileConfig({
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
    aspectRatio: "9:16",
  });
  const motionMode =
    overrides.motionMode ??
    (isAnimeMotionMode(pPkg.motionMode) ? pPkg.motionMode : "smooth_24fps");
  return { visualProfile, motionConfig: { mode: motionMode }, informationalSelection };
}

/**
 * Owner-only endpoint enqueuing a ~30-second vertical 9:16 TikTok promotional teaser
 * assembly job for the local modular FFmpeg worker.
 *
 * Strictly reuses already-completed & archived episode clips ($0.00 / Rp 0 extra provider cost).
 */
export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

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

  const parsed = teaserRequestSchema.safeParse(json);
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
    const { visualProfile, motionConfig, informationalSelection } = await loadTeaserVisualContext(
      auth.ownerId,
      parsed.data.runId,
      {
        visualIntensity: parsed.data.visualIntensity,
        entertainmentPalette: parsed.data.entertainmentPalette,
        visualEffectFlags: parsed.data.visualEffectFlags,
        motionMode: parsed.data.motionMode,
      }
    );
    const orchestrator = createServerProductionOrchestrator();
    const result = await orchestrator.enqueueTikTokTeaserAssembly(
      auth.ownerId,
      parsed.data.runId,
      {
        clipOrders: parsed.data.clipOrders,
        maxTeaserSeconds: parsed.data.maxTeaserSeconds,
        includeSubtitles: parsed.data.includeSubtitles === true,
        visualProfile,
        motionConfig,
        informationalSelection,
      }
    );
    return NextResponse.json(
      {
        ok: true,
        ...result,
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
      { error: "Failed to enqueue 30-second TikTok teaser assembly.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
