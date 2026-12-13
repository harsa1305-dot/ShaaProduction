import { NextResponse, type NextRequest } from "next/server";
import {
  createProjectInputSchema,
  SupabaseCreativeStore,
} from "@/lib/creative";
import { ProviderError } from "@/lib/providers/errors";
import {
  listOwnerProjectDrafts,
  updateOwnerProjectDraft,
  updateProjectDraftSchema,
} from "@/lib/studio/draft-series-repository";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only Persistent Drafts list endpoint ($0.00 / Rp 0).
 */
export async function GET(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const includeArchived = request.nextUrl.searchParams.get("includeArchived") === "true";
  const drafts = await listOwnerProjectDrafts(auth.ownerId, { includeArchived });
  return NextResponse.json(
    {
      drafts,
      total: drafts.length,
      billedCostUsd: 0,
      billedCostIdr: 0,
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
}

/**
 * Owner-only Persistent Draft update / soft-archive endpoint ($0.00 / Rp 0).
 * Never deletes database records.
 */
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

  const parsed = updateProjectDraftSchema.safeParse(json);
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
    const draft = await updateOwnerProjectDraft(auth.ownerId, parsed.data);
    return NextResponse.json(
      {
        updated: true,
        draft,
        billedCostUsd: 0,
        billedCostIdr: 0,
      },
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
      { error: "Failed to update project draft.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}

/**
 * Owner-only Stage 1 endpoint: Creates anime project, linked series (honoring single active
 * series constraint & TikTok <= 5 episodes cap), episode #N, and optional informational sources.
 * Zero paid API calls ($0.00 / Rp 0).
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
        error: err instanceof Error ? err.message : "user_id cannot be supplied by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const parsed = createProjectInputSchema.safeParse(json);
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
    const store = new SupabaseCreativeStore();
    const created = await store.createProjectWithSeriesAndEpisode(
      auth.ownerId,
      parsed.data
    );
    return NextResponse.json(
      {
        created: true,
        ...created,
        nextUrl: `/review?project=${encodeURIComponent(created.project.id)}`,
        billedCostUsd: 0,
        billedCostIdr: 0,
      },
      { status: 201, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "VALIDATION_ERROR"
          ? 400
          : err.code === "CONFIG_ERROR"
            ? 503
            : 500;
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to create anime project.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
