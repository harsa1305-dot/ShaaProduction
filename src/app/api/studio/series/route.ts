import { NextResponse, type NextRequest } from "next/server";
import { ProviderError } from "@/lib/providers/errors";
import {
  createOwnerSeries,
  createSeriesSchema,
  getSeriesDeletionImpact,
  listOwnerSeriesWithEpisodes,
  softDeleteSeriesSchema,
  trashOwnerSeries,
  updateOwnerSeries,
  updateSeriesSchema,
} from "@/lib/studio/draft-series-repository";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mapErrorStatus(err: ProviderError): number {
  if (err.code === "TASK_NOT_READY") return 409;
  if (err.code === "VALIDATION_ERROR") return 400;
  if (err.code === "CONFIG_ERROR") return 503;
  return 500;
}

export async function GET(request?: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const impactSeriesId = request?.nextUrl?.searchParams.get("impactSeriesId") ?? null;
  if (impactSeriesId) {
    if (!UUID_RE.test(impactSeriesId)) {
      return NextResponse.json(
        { error: "Invalid impactSeriesId UUID.", code: "VALIDATION_ERROR" },
        { status: 400, headers: SECURITY_HEADERS }
      );
    }
    try {
      const impact = await getSeriesDeletionImpact(auth.ownerId, impactSeriesId);
      return NextResponse.json(
        { ok: true, impact, billedCostUsd: 0, billedCostIdr: 0 },
        { status: 200, headers: SECURITY_HEADERS }
      );
    } catch (err) {
      if (err instanceof ProviderError) {
        return NextResponse.json(
          { error: err.message, code: err.code },
          { status: mapErrorStatus(err), headers: SECURITY_HEADERS }
        );
      }
      return NextResponse.json(
        { error: "Failed to compute series deletion impact.", code: "UNKNOWN_ERROR" },
        { status: 500, headers: SECURITY_HEADERS }
      );
    }
  }

  const includeTrashed = request?.nextUrl?.searchParams.get("includeTrashed") === "1";
  const series = await listOwnerSeriesWithEpisodes(auth.ownerId, { includeTrashed });
  return NextResponse.json(
    { series, total: series.length, billedCostUsd: 0, billedCostIdr: 0 },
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

  const parsed = createSeriesSchema.safeParse(json);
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
    const series = await createOwnerSeries(auth.ownerId, parsed.data);
    return NextResponse.json(
      { created: true, series, billedCostUsd: 0, billedCostIdr: 0 },
      { status: 201, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: mapErrorStatus(err), headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to create series.", code: "UNKNOWN_ERROR" },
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

  const parsed = updateSeriesSchema.safeParse(json);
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
    const series = await updateOwnerSeries(auth.ownerId, parsed.data);
    return NextResponse.json(
      { updated: true, series, billedCostUsd: 0, billedCostIdr: 0 },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: mapErrorStatus(err), headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to update series.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}

/**
 * DELETE /api/studio/series
 * Owner-only safe soft-delete (Move Series to Trash) with mandatory exact title confirmation.
 * - Rejects with HTTP 409 if any episode/project in the series is currently processing.
 * - Never performs automatic hard-delete; preserves final videos, audio, subtitles & shared references.
 * - Restorable via `PATCH /api/studio/series` (`restoreFromTrash: true`).
 */
export async function DELETE(request: NextRequest) {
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

  const parsed = softDeleteSeriesSchema.safeParse(json);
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
    const result = await trashOwnerSeries(auth.ownerId, parsed.data);
    return NextResponse.json(
      { ok: true, trashed: true, ...result, billedCostUsd: 0, billedCostIdr: 0 },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: mapErrorStatus(err), headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to move series to Trash.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
