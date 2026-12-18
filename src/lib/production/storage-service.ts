import crypto from "node:crypto";
import fsSync from "node:fs";
import fsp from "node:fs/promises";
import { getSupabaseAdminConfig, sanitizeSecrets } from "@/lib/env";
import { ProviderError } from "@/lib/providers/errors";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  TUS_CHUNK_SIZE_BYTES,
  TUS_RESUMABLE_THRESHOLD_BYTES,
  uploadFileViaTusResumable,
} from "./tus-upload";
import type { ProductionStorageBucket } from "./types";

export const ALLOWED_PRODUCTION_BUCKETS = new Set<ProductionStorageBucket>([
  "clips",
  "audio",
  "subtitles",
  "exports",
  "mascots",
  "references",
]);

/** Protected shared buckets that Trash permanent deletion is STRICTLY FORBIDDEN from touching. */
export const PROTECTED_SHARED_STORAGE_BUCKETS = new Set<ProductionStorageBucket>([
  "mascots",
  "references",
]);

export const DEFAULT_SIGNED_URL_TTL_SECONDS = 300; // 5 minutes
export const MIN_SIGNED_URL_TTL_SECONDS = 60;
export const MAX_SIGNED_URL_TTL_SECONDS = 900; // 15 minutes

/**
 * Validates that a Supabase Storage object path is strictly owner-scoped and free of
 * path traversal, backslashes, null bytes, leading slashes, or drive letters.
 */
export function assertSafeStoragePath(ownerId: string, rawPath: string): string {
  const cleanOwner = ownerId.trim();
  const cleanPath = rawPath.trim();

  if (!cleanOwner || !cleanPath) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Storage ownerId and path are required.",
    });
  }

  if (
    cleanPath.includes("..") ||
    cleanPath.includes("\\") ||
    cleanPath.includes("\0") ||
    cleanPath.startsWith("/") ||
    /^[A-Za-z]:/.test(cleanPath) ||
    /[\x00-\x1f\x7f]/.test(cleanPath)
  ) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Unsafe storage path rejected (path traversal or control characters detected).",
    });
  }

  if (!cleanPath.startsWith(`${cleanOwner}/`)) {
    throw new ProviderError({
      provider: "supabase",
      code: "AUTH_ERROR",
      retryable: false,
      message: "Cross-owner storage path rejected: path must be scoped under owner UUID prefix.",
    });
  }

  return cleanPath;
}

export function assertAllowedStorageBucket(bucket: string): ProductionStorageBucket {
  if (!ALLOWED_PRODUCTION_BUCKETS.has(bucket as ProductionStorageBucket)) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Unsupported private storage bucket '${bucket}'.`,
    });
  }
  return bucket as ProductionStorageBucket;
}

export function clampSignedUrlTtl(seconds?: number): number {
  const raw = typeof seconds === "number" && Number.isFinite(seconds)
    ? Math.round(seconds)
    : DEFAULT_SIGNED_URL_TTL_SECONDS;
  return Math.max(MIN_SIGNED_URL_TTL_SECONDS, Math.min(MAX_SIGNED_URL_TTL_SECONDS, raw));
}

export function computeSha256Hex(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

export interface StorageUploadResult {
  bucket: ProductionStorageBucket;
  path: string;
  byteLength: number;
  contentType: string;
  sha256Checksum: string;
  uploadMode?: "buffer" | "stream_direct" | "tus_resumable";
  tusUploadUrl?: string | null;
  resumedFromOffset?: number;
}

export interface StorageSignedUrlResult {
  bucket: ProductionStorageBucket;
  path: string;
  signedUrl: string;
  expiresInSeconds: number;
  expiresAt: string;
}

export interface StorageRemoveResult {
  bucket: ProductionStorageBucket;
  deletedPaths: string[];
  alreadyMissingPaths: string[];
}

/**
 * Decoupled Storage Port so ProductionOrchestrator and WorkerRunner can run identically
 * against Supabase Private Storage in production and deterministic mocks in tests.
 */
export interface ProductionStoragePort {
  upload(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    path: string;
    bytes: Uint8Array;
    contentType: string;
    upsert?: boolean;
  }): Promise<StorageUploadResult>;
  /**
   * Optional zero-RAM-spike streaming file upload from local disk (used by long-form
   * FFmpeg worker renders so 200–450 MB MP4 exports are never buffered completely in RAM).
   */
  uploadFromFile?(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    path: string;
    localFilePath: string;
    fileSizeBytes: number;
    sha256Checksum: string;
    contentType: string;
    upsert?: boolean;
    /** Optional previously created TUS session URL to resume mid-upload after disconnect. */
    resumeUploadUrl?: string | null;
    /** Optional chunk size override (default 6 MiB official Supabase TUS chunk size). */
    chunkSizeBytes?: number;
    onTusSessionCreated?: (uploadUrl: string) => Promise<void> | void;
    onUploadProgress?: (info: {
      uploadedBytes: number;
      totalBytes: number;
      tusUploadUrl?: string;
    }) => Promise<void> | void;
  }): Promise<StorageUploadResult>;
  download(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    path: string;
  }): Promise<{ bytes: Uint8Array; byteLength: number }>;
  createSignedUrl(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    path: string;
    expiresInSeconds?: number;
    downloadFilename?: string;
  }): Promise<StorageSignedUrlResult>;
  exists(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    path: string;
  }): Promise<boolean>;
  /**
   * Safely deletes specific verified owner-scoped object paths from non-protected buckets.
   * STRICTLY rejects protected shared buckets (`mascots`, `references`), folder-wide paths,
   * traversal paths, and cross-owner paths. Treats already-missing objects as idempotent success.
   */
  removeObjects?(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    paths: ReadonlyArray<string>;
  }): Promise<StorageRemoveResult>;
}

/**
 * Server-only Supabase Private Storage adapter (`service_role` after owner auth verification).
 * NEVER uses public buckets; always issues short-lived signed URLs.
 */
export class SupabaseProductionStorage implements ProductionStoragePort {
  private requireAdmin() {
    const admin = createSupabaseAdminClient();
    if (!admin) {
      throw new ProviderError({
        provider: "supabase",
        code: "CONFIG_ERROR",
        retryable: false,
        message: "Supabase server admin client is not configured.",
      });
    }
    return admin;
  }

  async upload(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    path: string;
    bytes: Uint8Array;
    contentType: string;
    upsert?: boolean;
  }): Promise<StorageUploadResult> {
    const bucket = assertAllowedStorageBucket(params.bucket);
    const safePath = assertSafeStoragePath(params.ownerId, params.path);
    const admin = this.requireAdmin();

    const { error } = await admin.storage.from(bucket).upload(safePath, params.bytes, {
      contentType: params.contentType,
      upsert: params.upsert ?? true,
      cacheControl: "3600",
    });

    if (error) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Storage upload failed (${bucket}/${safePath}): ${sanitizeSecrets(error.message)}`,
      });
    }

    return {
      bucket,
      path: safePath,
      byteLength: params.bytes.byteLength,
      contentType: params.contentType,
      sha256Checksum: computeSha256Hex(params.bytes),
    };
  }

  async uploadFromFile(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    path: string;
    localFilePath: string;
    fileSizeBytes: number;
    sha256Checksum: string;
    contentType: string;
    upsert?: boolean;
    resumeUploadUrl?: string | null;
    chunkSizeBytes?: number;
    onTusSessionCreated?: (uploadUrl: string) => Promise<void> | void;
    onUploadProgress?: (info: {
      uploadedBytes: number;
      totalBytes: number;
      tusUploadUrl?: string;
    }) => Promise<void> | void;
  }): Promise<StorageUploadResult> {
    const bucket = assertAllowedStorageBucket(params.bucket);
    const safePath = assertSafeStoragePath(params.ownerId, params.path);
    const admin = this.requireAdmin();

    const stat = await fsp.stat(/*turbopackIgnore: true*/ params.localFilePath);
    const byteLength = stat.size;
    const adminConfig = getSupabaseAdminConfig();

    // Large exports (> 6 MiB, e.g. 358–373 MB 10-minute 1080p episodes) use 6 MiB TUS Resumable Upload!
    if (byteLength > TUS_RESUMABLE_THRESHOLD_BYTES && adminConfig) {
      const tusRes = await uploadFileViaTusResumable({
        supabaseUrl: adminConfig.url,
        apiKey: adminConfig.secretKey,
        bucket,
        objectPath: safePath,
        localFilePath: params.localFilePath,
        contentType: params.contentType,
        upsert: params.upsert ?? true,
        cacheControl: "3600",
        chunkSizeBytes: params.chunkSizeBytes ?? TUS_CHUNK_SIZE_BYTES,
        resumeUploadUrl: params.resumeUploadUrl ?? null,
        onSessionCreated: params.onTusSessionCreated,
        onChunkProgress: params.onUploadProgress
          ? async (info) => {
              await params.onUploadProgress?.({
                uploadedBytes: info.uploadedBytes,
                totalBytes: info.totalBytes,
                tusUploadUrl: info.tusUploadUrl,
              });
            }
          : undefined,
      });

      return {
        bucket,
        path: safePath,
        byteLength: tusRes.fileSizeBytes,
        contentType: params.contentType,
        sha256Checksum: params.sha256Checksum,
        uploadMode: "tus_resumable",
        tusUploadUrl: tusRes.uploadUrl,
        resumedFromOffset: tusRes.resumedFromOffset,
      };
    }

    const stream = fsSync.createReadStream(/*turbopackIgnore: true*/ params.localFilePath, {
      highWaterMark: 1024 * 1024,
    });

    try {
      const { error } = await admin.storage.from(bucket).upload(safePath, stream, {
        contentType: params.contentType,
        upsert: params.upsert ?? true,
        cacheControl: "3600",
        duplex: "half",
      });

      if (error) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: true,
          message: `Streaming storage upload failed (${bucket}/${safePath}): ${sanitizeSecrets(error.message)}`,
        });
      }
    } finally {
      stream.destroy();
    }

    return {
      bucket,
      path: safePath,
      byteLength,
      contentType: params.contentType,
      sha256Checksum: params.sha256Checksum,
      uploadMode: "stream_direct",
      tusUploadUrl: null,
      resumedFromOffset: 0,
    };
  }

  async download(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    path: string;
  }): Promise<{ bytes: Uint8Array; byteLength: number }> {
    const bucket = assertAllowedStorageBucket(params.bucket);
    const safePath = assertSafeStoragePath(params.ownerId, params.path);
    const admin = this.requireAdmin();

    const { data, error } = await admin.storage.from(bucket).download(safePath);
    if (error || !data) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Storage download failed (${bucket}/${safePath}): ${sanitizeSecrets(error?.message ?? "No file returned")}`,
      });
    }

    const buf = new Uint8Array(await data.arrayBuffer());
    return { bytes: buf, byteLength: buf.byteLength };
  }

  async createSignedUrl(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    path: string;
    expiresInSeconds?: number;
    downloadFilename?: string;
  }): Promise<StorageSignedUrlResult> {
    const bucket = assertAllowedStorageBucket(params.bucket);
    const safePath = assertSafeStoragePath(params.ownerId, params.path);
    const ttl = clampSignedUrlTtl(params.expiresInSeconds);
    const admin = this.requireAdmin();

    const { data, error } = await admin.storage.from(bucket).createSignedUrl(
      safePath,
      ttl,
      params.downloadFilename ? { download: params.downloadFilename } : undefined
    );

    if (error || !data?.signedUrl) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to issue signed URL (${bucket}): ${sanitizeSecrets(error?.message ?? "Empty URL")}`,
      });
    }

    return {
      bucket,
      path: safePath,
      signedUrl: data.signedUrl,
      expiresInSeconds: ttl,
      expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
    };
  }

  async exists(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    path: string;
  }): Promise<boolean> {
    const bucket = assertAllowedStorageBucket(params.bucket);
    const safePath = assertSafeStoragePath(params.ownerId, params.path);
    const admin = this.requireAdmin();
    const lastSlash = safePath.lastIndexOf("/");
    const folder = lastSlash >= 0 ? safePath.slice(0, lastSlash) : "";
    const fileName = lastSlash >= 0 ? safePath.slice(lastSlash + 1) : safePath;

    const { data, error } = await admin.storage.from(bucket).list(folder, {
      limit: 5,
      search: fileName,
    });
    if (error || !Array.isArray(data)) return false;
    return data.some((entry) => entry.name === fileName);
  }

  async removeObjects(params: {
    ownerId: string;
    bucket: ProductionStorageBucket;
    paths: ReadonlyArray<string>;
  }): Promise<StorageRemoveResult> {
    const bucket = assertAllowedStorageBucket(params.bucket);
    if (PROTECTED_SHARED_STORAGE_BUCKETS.has(bucket)) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Protected shared storage bucket '${bucket}' cannot be deleted through Trash cleanup.`,
      });
    }

    const dedupedPaths: string[] = [];
    const seen = new Set<string>();
    for (const raw of params.paths) {
      const safePath = assertSafeStoragePath(params.ownerId, raw);
      // Require an explicit file segment below ownerId/ (NEVER allow deleting a folder or bucket root)
      const segments = safePath.split("/").filter(Boolean);
      if (segments.length < 2 || safePath.endsWith("/") || safePath.includes("*")) {
        throw new ProviderError({
          provider: "supabase",
          code: "VALIDATION_ERROR",
          retryable: false,
          message: `Refusing non-file or wildcard storage deletion path: '${safePath}'.`,
        });
      }
      if (!seen.has(safePath)) {
        seen.add(safePath);
        dedupedPaths.push(safePath);
      }
    }

    if (dedupedPaths.length === 0) {
      return { bucket, deletedPaths: [], alreadyMissingPaths: [] };
    }

    const admin = this.requireAdmin();
    const deletedPaths: string[] = [];
    const alreadyMissingPaths: string[] = [];

    // Delete in controlled batches of up to 25 specific object paths (never folder/bucket wipe)
    const BATCH_SIZE = 25;
    for (let i = 0; i < dedupedPaths.length; i += BATCH_SIZE) {
      const batch = dedupedPaths.slice(i, i + BATCH_SIZE);
      const { data, error } = await admin.storage.from(bucket).remove(batch);
      if (error) {
        const msg = sanitizeSecrets(error.message || "");
        if (/not\s+found|404|no\s+such\s+object/i.test(msg)) {
          alreadyMissingPaths.push(...batch);
          continue;
        }
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: true,
          message: `Storage object deletion failed (${bucket}): ${msg}`,
        });
      }
      const removedNames = new Set(
        Array.isArray(data)
          ? data
              .map((entry) =>
                entry && typeof entry === "object" && "name" in entry
                  ? String((entry as { name?: unknown }).name ?? "")
                  : ""
              )
              .filter(Boolean)
          : []
      );
      for (const p of batch) {
        if (removedNames.size === 0 || removedNames.has(p)) {
          deletedPaths.push(p);
        } else {
          alreadyMissingPaths.push(p);
        }
      }
    }

    return { bucket, deletedPaths, alreadyMissingPaths };
  }
}

/**
 * Generates canonical owner-scoped storage paths for Phase 4 media artifacts.
 */
export function buildClipArchivePath(params: {
  ownerId: string;
  runId: string;
  clipOrder: number;
  provider: "kiosapi" | "kiosapi_id";
}): string {
  const safeRun = params.runId.replace(/[^A-Za-z0-9_-]/g, "");
  const order = String(params.clipOrder).padStart(3, "0");
  return assertSafeStoragePath(
    params.ownerId,
    `${params.ownerId}/runs/${safeRun}/clip-${order}-${params.provider}.mp4`
  );
}

export function buildFinalExportPath(params: {
  ownerId: string;
  runId: string;
  kind: "episode" | "teaser_30s";
  exportResolution: "720p" | "1080p";
}): string {
  const safeRun = params.runId.replace(/[^A-Za-z0-9_-]/g, "");
  return assertSafeStoragePath(
    params.ownerId,
    `${params.ownerId}/runs/${safeRun}/${params.kind}-${params.exportResolution}-24fps.mp4`
  );
}
