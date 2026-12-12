import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { buildPublishingPackage } from "@/lib/production/publishing-package";
import {
  loadProductionRoomSnapshot,
  SupabaseProductionStore,
} from "@/lib/production/production-repository";
import { ProviderError } from "@/lib/providers/errors";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const savePublishingSchema = z
  .object({
    projectId: z.string().uuid(),
    productionRunId: z.string().uuid(),
  })
  .strict();

/**
 * Owner-only endpoint generating and persisting the grounded Publishing Package
 * (`public.production_publishing_packages`) derived strictly from real project,
 * clip, and final/teaser video metadata ($0.00 / Rp 0, zero paid image generation,
 * zero automated social posting).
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

  const parsed = savePublishingSchema.safeParse(json);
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
    const snapshot = await loadProductionRoomSnapshot(auth.ownerId, parsed.data.projectId);
    if (!snapshot.project) {
      return NextResponse.json(
        { error: "Project not found for verified studio owner.", code: "NOT_FOUND" },
        { status: 404, headers: SECURITY_HEADERS }
      );
    }

    const pkg = buildPublishingPackage({
      productionRunId: parsed.data.productionRunId,
      projectId: snapshot.project.id,
      projectTitle: snapshot.project.title,
      episodeTitle: snapshot.project.episodeTitle,
      episodeNumber: snapshot.project.episodeNumber,
      storySummary: snapshot.project.storySummary,
      genres: snapshot.project.genres,
      informationalSelection: snapshot.project.informationalSelection ?? null,
      presenterSlug: snapshot.project.presenterSlug,
      language: snapshot.project.dialogueLanguage,
      clips: snapshot.clips,
      finalExportStoragePath: snapshot.finalVideoAsset?.storagePath ?? null,
      teaserExportStoragePath: snapshot.teaserVideoAsset?.storagePath ?? null,
    });

    const store = new SupabaseProductionStore();
    const persisted = await store.savePublishingPackage(auth.ownerId, pkg);

    return NextResponse.json(
      {
        ok: true,
        publishingPackage: persisted,
      },
      { status: 200, headers: SECURITY_HEADERS }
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
      { error: "Failed to persist grounded publishing package.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
