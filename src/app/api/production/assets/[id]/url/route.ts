import { NextResponse, type NextRequest } from "next/server";
import { SupabaseProductionStore } from "@/lib/production/production-repository";
import {
  clampSignedUrlTtl,
  SupabaseProductionStorage,
} from "@/lib/production/storage-service";
import { ProviderError } from "@/lib/providers/errors";
import { isLocalExportStoragePath } from "@/lib/studio/video-library-types";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Owner-only endpoint issuing short-lived private Supabase Storage signed URLs
 * for final assembled video playback or download (Stage 7).
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json(
      { error: "Invalid video asset UUID.", code: "VALIDATION_ERROR" },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const downloadMode = request.nextUrl.searchParams.get("download") === "1";
  const requestedTtl = Number(request.nextUrl.searchParams.get("ttl") ?? "300");
  const ttl = clampSignedUrlTtl(Number.isFinite(requestedTtl) ? requestedTtl : 300);

  try {
    const store = new SupabaseProductionStore();
    const asset = await store.getVideoAssetById(auth.ownerId, id);
    if (!asset) {
      return NextResponse.json(
        { error: "Video asset not found for verified studio owner.", code: "NOT_FOUND" },
        { status: 404, headers: SECURITY_HEADERS }
      );
    }

    if (isLocalExportStoragePath(asset.storagePath)) {
      return NextResponse.json(
        {
          assetId: asset.id,
          assetType: asset.assetType,
          bucket: asset.storageBucket,
          deliveryMode: "local_direct",
          localExport: true,
          signedUrl: null,
          expiresInSeconds: 0,
          expiresAt: null,
          download: downloadMode,
          message:
            "Video final ini disimpan langsung di folder Downloads laptop owner (bebas batas 50 MB Supabase Storage). Buka langsung dari PC Anda.",
          metadata: {
            nativeResolution: asset.nativeResolution,
            exportResolution: asset.exportResolution,
            resolutionDisclosure: asset.resolutionDisclosure,
            aspectRatio: asset.aspectRatio,
            fps: asset.fps,
            durationSeconds: asset.durationSeconds,
            fileSizeBytes: asset.fileSizeBytes,
            brandingApplied: asset.brandingApplied,
          },
        },
        { status: 200, headers: SECURITY_HEADERS }
      );
    }

    const storage = new SupabaseProductionStorage();
    const filename = downloadMode
      ? `ShaaProduction-${asset.assetType}-${asset.exportResolution}.mp4`
      : undefined;

    const signed = await storage.createSignedUrl({
      ownerId: auth.ownerId,
      bucket: asset.storageBucket,
      path: asset.storagePath,
      expiresInSeconds: ttl,
      downloadFilename: filename,
    });

    return NextResponse.json(
      {
        assetId: asset.id,
        assetType: asset.assetType,
        bucket: signed.bucket,
        signedUrl: signed.signedUrl,
        expiresInSeconds: signed.expiresInSeconds,
        expiresAt: signed.expiresAt,
        download: downloadMode,
        metadata: {
          nativeResolution: asset.nativeResolution,
          exportResolution: asset.exportResolution,
          resolutionDisclosure: asset.resolutionDisclosure,
          aspectRatio: asset.aspectRatio,
          fps: asset.fps,
          durationSeconds: asset.durationSeconds,
          fileSizeBytes: asset.fileSizeBytes,
          brandingApplied: asset.brandingApplied,
        },
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "AUTH_ERROR"
          ? 403
          : err.code === "VALIDATION_ERROR"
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
      { error: "Failed to issue private signed URL.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
