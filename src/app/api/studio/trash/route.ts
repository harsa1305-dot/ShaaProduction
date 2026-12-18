import { NextResponse, type NextRequest } from "next/server";
import { sanitizeSecrets } from "@/lib/env";
import { ProviderError } from "@/lib/providers/errors";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import {
  emptyOwnerTrash,
  permanentlyDeleteTrashedSeries,
  permanentlyDeleteTrashedVideo,
  previewOwnerTrashDeletion,
  trashDeleteActionSchema,
} from "@/lib/studio/trash-permanent-delete";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

function mapErrorStatus(err: ProviderError): number {
  if (err.code === "TASK_NOT_READY") return 409;
  if (err.code === "VALIDATION_ERROR") return 400;
  if (err.code === "AUTH_ERROR") return 403;
  if (err.code === "CONFIG_ERROR") return 503;
  return 500;
}

/**
 * GET /api/studio/trash
 * Owner-only read-only preview of all items in Trash, related asset counts,
 * exclusive vs shared Storage impact, and any active items that will be skipped.
 * Zero mutations, $0.00 cost.
 */
export async function GET() {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  try {
    const preview = await previewOwnerTrashDeletion(auth.ownerId);
    return NextResponse.json(
      { ok: true, preview },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      return NextResponse.json(
        { error: sanitizeSecrets(err.message), code: err.code },
        { status: mapErrorStatus(err), headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Gagal memuat pratinjau Trash.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}

/**
 * DELETE /api/studio/trash
 * Owner-only safe Permanent Delete & Empty Trash endpoint for items ALREADY in Trash.
 *
 * Supported actions:
 *   - `delete_video_permanently` (requires `confirmPermanentDelete: true`)
 *   - `delete_series_permanently` (requires `confirmPermanentDelete: true` + exact `confirmSeriesTitle`)
 *   - `empty_trash` (requires `confirmEmptyTrash: true` + exact `confirmPhrase: "EMPTY TRASH"`)
 *
 * Strictly enforces:
 *   - Owner-only verification & zero client `user_id` override
 *   - Only Trash items can be permanently deleted (active items rejected 400)
 *   - Active processing jobs/runs block deletion (409) or are skipped cleanly in Empty Trash
 *   - Protected shared buckets (`mascots`, `references`) and cross-referenced files are NEVER deleted
 *   - Storage deletion executes BEFORE DB cleanup; failures keep items safely in Trash for retry
 */
export async function DELETE(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const rate = checkApiRouteRateLimit(
    `studio-trash-delete:${auth.ownerId}`,
    STUDIO_RATE_LIMITS.productionStart
  );
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Terlalu banyak permintaan penghapusan permanen. Coba lagi dalam ${rate.retryAfterSec} detik.`,
        code: "RATE_LIMITED",
      },
      {
        status: 429,
        headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) },
      }
    );
  }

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

  const parsed = trashDeleteActionSchema.safeParse(json);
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
    const data = parsed.data;
    if (data.action === "delete_video_permanently") {
      const result = await permanentlyDeleteTrashedVideo(auth.ownerId, data);
      return NextResponse.json(
        { ok: true, action: data.action, ...result },
        { status: 200, headers: SECURITY_HEADERS }
      );
    }

    if (data.action === "delete_series_permanently") {
      const result = await permanentlyDeleteTrashedSeries(auth.ownerId, data);
      return NextResponse.json(
        { ok: true, action: data.action, ...result },
        { status: 200, headers: SECURITY_HEADERS }
      );
    }

    const result = await emptyOwnerTrash(auth.ownerId, data);
    return NextResponse.json(
      {
        action: data.action,
        ...result,
      },
      { status: result.partialFailure ? 207 : 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      return NextResponse.json(
        { error: sanitizeSecrets(err.message), code: err.code },
        { status: mapErrorStatus(err), headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      {
        error: "Gagal menyelesaikan penghapusan permanen. Item tetap aman di Trash untuk dicoba ulang.",
        code: "UNKNOWN_ERROR",
      },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
