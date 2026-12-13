import { NextResponse, type NextRequest } from "next/server";
import { ProviderError } from "@/lib/providers/errors";
import {
  createEpisodeSchema,
  createOwnerEpisode,
  listOwnerSeriesWithEpisodes,
  updateEpisodeSchema,
  updateOwnerEpisode,
} from "@/lib/studio/draft-series-repository";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

export async function GET(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const seriesId = request.nextUrl.searchParams.get("seriesId");
  const allSeries = await listOwnerSeriesWithEpisodes(auth.ownerId);
  const episodes = seriesId
    ? allSeries.find((s) => s.id === seriesId)?.episodes ?? []
    : allSeries.flatMap((s) => s.episodes);

  return NextResponse.json(
    { episodes, total: episodes.length, billedCostUsd: 0, billedCostIdr: 0 },
    { status: 200, headers: SECURITY_HEADERS }
  );
}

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
        error: err instanceof Error ? err.message : "user_id cannot be supplied by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const parsed = createEpisodeSchema.safeParse(json);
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
    const created = await createOwnerEpisode(auth.ownerId, parsed.data);
    return NextResponse.json(
      {
        created: true,
        ...created,
        nextUrl: created.projectId
          ? `/review?project=${encodeURIComponent(created.projectId)}`
          : null,
        billedCostUsd: 0,
        billedCostIdr: 0,
      },
      { status: 201, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "VALIDATION_ERROR" ? 400 : err.code === "CONFIG_ERROR" ? 503 : 500;
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to create episode.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}

export async function PATCH(request: NextRequest) {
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
        error: err instanceof Error ? err.message : "user_id cannot be supplied by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const parsed = updateEpisodeSchema.safeParse(json);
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
    const episode = await updateOwnerEpisode(auth.ownerId, parsed.data);
    return NextResponse.json(
      { updated: true, episode, billedCostUsd: 0, billedCostIdr: 0 },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "VALIDATION_ERROR" ? 400 : err.code === "CONFIG_ERROR" ? 503 : 500;
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to update episode.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
