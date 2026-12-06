import crypto from "node:crypto";
import { sanitizeSecrets } from "@/lib/env";
import { ProviderError } from "@/lib/providers/errors";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import type { ProductionStorageBucket } from "./types";

export const ALLOWED_PRODUCTION_BUCKETS = new Set<ProductionStorageBucket>([
  "clips",
  "audio",
  "subtitles",
  "exports",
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
}

export interface StorageSignedUrlResult {
  bucket: ProductionStorageBucket;
  path: string;
  signedUrl: string;
  expiresInSeconds: number;
  expiresAt: string;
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
