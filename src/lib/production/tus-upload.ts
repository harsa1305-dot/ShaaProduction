import fsp from "node:fs/promises";
import { sanitizeSecrets } from "@/lib/env";
import { ProviderError } from "@/lib/providers/errors";

/** Official TUS protocol version required by Supabase Storage resumable uploads. */
export const TUS_PROTOCOL_VERSION = "1.0.0" as const;
/** Official Supabase Storage TUS fixed chunk size: 6 MiB (6,291,456 bytes). */
export const TUS_CHUNK_SIZE_BYTES = 6 * 1024 * 1024;
/** Files larger than 6 MiB automatically switch from single streaming POST to TUS chunked upload. */
export const TUS_RESUMABLE_THRESHOLD_BYTES = 6 * 1024 * 1024;

export interface TusResumableUploadParams {
  supabaseUrl: string;
  apiKey: string;
  bucket: string;
  objectPath: string;
  localFilePath: string;
  contentType: string;
  upsert?: boolean;
  cacheControl?: string;
  /** Default 6 MiB per Supabase TUS requirement; overridable only in deterministic unit tests. */
  chunkSizeBytes?: number;
  /** Previously created TUS session URL to resume from server-confirmed Upload-Offset via HEAD. */
  resumeUploadUrl?: string | null;
  maxChunkRetries?: number;
  retryBaseDelayMs?: number;
  abortSignal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onSessionCreated?: (uploadUrl: string) => Promise<void> | void;
  onChunkProgress?: (info: {
    uploadedBytes: number;
    totalBytes: number;
    chunkIndex: number;
    tusUploadUrl: string;
  }) => Promise<void> | void;
}

export interface TusResumableUploadResult {
  uploadUrl: string;
  fileSizeBytes: number;
  resumedFromOffset: number;
  chunksUploaded: number;
  completed: true;
  uploadMode: "tus_resumable";
}

export class TusUploadError extends ProviderError {
  public readonly tusUploadUrl: string | null;
  public readonly lastConfirmedOffset: number;

  constructor(options: {
    code: "PAYLOAD_TOO_LARGE" | "NETWORK_ERROR" | "UPSTREAM_UNAVAILABLE" | "AUTH_ERROR" | "VALIDATION_ERROR" | "UNKNOWN_ERROR";
    message: string;
    httpStatus?: number;
    retryable: boolean;
    tusUploadUrl?: string | null;
    lastConfirmedOffset?: number;
    cause?: unknown;
  }) {
    const mappedCode =
      options.code === "PAYLOAD_TOO_LARGE" ? "VALIDATION_ERROR" : options.code;
    super({
      provider: "supabase",
      code: mappedCode,
      message: options.message,
      httpStatus: options.httpStatus,
      retryable: options.retryable,
      upstreamCode: options.code,
      cause: options.cause,
    });
    this.tusUploadUrl = options.tusUploadUrl ?? null;
    this.lastConfirmedOffset = options.lastConfirmedOffset ?? 0;
  }
}

/**
 * Encodes TUS `Upload-Metadata` header (`key base64val,key2 base64val2`).
 */
export function encodeTusMetadata(entries: Record<string, string>): string {
  return Object.entries(entries)
    .filter(([, val]) => val !== undefined && val !== null)
    .map(([key, val]) => `${key} ${Buffer.from(String(val), "utf8").toString("base64")}`)
    .join(",");
}

/**
 * Resolves a TUS `Location` response header against the base endpoint and blocks
 * cross-origin / untrusted redirect targets so `Authorization` headers never leak.
 */
export function resolveSafeTusUploadUrl(endpointUrl: string, locationHeader: string): string {
  const base = new URL(endpointUrl);
  const resolved = new URL(locationHeader, base);

  if (resolved.protocol !== "https:" && resolved.protocol !== "http:") {
    throw new TusUploadError({
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Unsafe TUS upload URL protocol rejected: ${resolved.protocol}`,
    });
  }

  const sameOrigin = resolved.origin === base.origin;
  const trustedSupabaseStorageHost =
    base.hostname.endsWith(".supabase.co") &&
    resolved.protocol === "https:" &&
    resolved.hostname === `${base.hostname.split(".")[0]}.storage.supabase.co`;

  if (!sameOrigin && !trustedSupabaseStorageHost) {
    throw new TusUploadError({
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Cross-origin TUS Location header rejected to prevent credential leakage (${resolved.origin}).`,
    });
  }

  return resolved.toString();
}

function buildTusEndpoint(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/+$/, "")}/storage/v1/upload/resumable`;
}

function parseNumericHeader(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (raw === null || raw.trim() === "") return null;
  const n = Number(raw.trim());
  return Number.isInteger(n) && n >= 0 ? n : null;
}

async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function assertNoUnexpectedTusRedirect(
  res: Response,
  method: "HEAD" | "POST" | "PATCH",
  tusUploadUrl: string | null,
  lastConfirmedOffset: number
): void {
  if ((res.status >= 300 && res.status < 400) || res.type === "opaqueredirect" || res.redirected) {
    throw new TusUploadError({
      code: "VALIDATION_ERROR",
      httpStatus: res.status,
      retryable: false,
      tusUploadUrl,
      lastConfirmedOffset,
      message: `Unexpected HTTP ${res.status} redirect rejected on TUS ${method} request to prevent credential leakage.`,
    });
  }
}

/**
 * Zero-dependency TUS v1.0.0 resumable file upload client calibrated for Supabase Storage
 * (`6 MiB` fixed chunks, constant `<= 6 MiB` RAM buffer, `HEAD` offset reconciliation on
 * disconnect, fail-fast on HTTP 413, guaranteed file-handle cleanup in `finally`).
 */
export async function uploadFileViaTusResumable(
  params: TusResumableUploadParams
): Promise<TusResumableUploadResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  const endpointUrl = buildTusEndpoint(params.supabaseUrl);
  const chunkSizeBytes = Math.max(
    64 * 1024,
    Math.round(params.chunkSizeBytes ?? TUS_CHUNK_SIZE_BYTES)
  );
  const maxChunkRetries = Math.max(0, Math.min(8, params.maxChunkRetries ?? 3));
  const retryBaseDelayMs = Math.max(0, params.retryBaseDelayMs ?? 750);

  const stat = await fsp.stat(/*turbopackIgnore: true*/ params.localFilePath);
  if (!stat.isFile() || stat.size <= 0) {
    throw new TusUploadError({
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "TUS upload requires an existing non-empty local file.",
    });
  }
  const fileSizeBytes = stat.size;

  const baseAuthHeaders: Record<string, string> = {
    Authorization: `Bearer ${params.apiKey}`,
    apikey: params.apiKey,
    "Tus-Resumable": TUS_PROTOCOL_VERSION,
  };

  let uploadUrl: string | null = null;
  let offset = 0;
  let resumedFromOffset = 0;

  const queryServerOffset = async (targetUrl: string): Promise<number | null> => {
    const headRes = await fetchFn(targetUrl, {
      method: "HEAD",
      headers: { ...baseAuthHeaders },
      redirect: "manual",
      signal: params.abortSignal,
    });
    assertNoUnexpectedTusRedirect(headRes, "HEAD", targetUrl, offset);
    if (headRes.status === 404 || headRes.status === 410 || headRes.status === 412) {
      return null;
    }
    if (!headRes.ok) {
      throw new TusUploadError({
        code: headRes.status === 401 || headRes.status === 403 ? "AUTH_ERROR" : "UPSTREAM_UNAVAILABLE",
        httpStatus: headRes.status,
        retryable: headRes.status >= 500 || headRes.status === 429,
        tusUploadUrl: targetUrl,
        lastConfirmedOffset: offset,
        message: `TUS HEAD offset query failed (HTTP ${headRes.status}).`,
      });
    }
    const serverOffset = parseNumericHeader(headRes.headers, "upload-offset");
    if (serverOffset === null || serverOffset > fileSizeBytes) {
      return null;
    }
    return serverOffset;
  };

  // Step 1: Attempt resume via HEAD if caller passed an existing TUS upload session URL
  if (params.resumeUploadUrl) {
    const safeResumeUrl = resolveSafeTusUploadUrl(endpointUrl, params.resumeUploadUrl);
    try {
      const existingOffset = await queryServerOffset(safeResumeUrl);
      if (existingOffset !== null) {
        uploadUrl = safeResumeUrl;
        offset = existingOffset;
        resumedFromOffset = existingOffset;
      }
    } catch (err) {
      if (err instanceof TusUploadError && !err.retryable) throw err;
      // Transient HEAD error -> propagate so worker preserves local file & retries cleanly
      throw new TusUploadError({
        code: "NETWORK_ERROR",
        retryable: true,
        tusUploadUrl: safeResumeUrl,
        lastConfirmedOffset: offset,
        message: `TUS resume HEAD request failed: ${sanitizeSecrets(err instanceof Error ? err.message : String(err))}`,
        cause: err,
      });
    }
  }

  // Step 2: Create a new TUS upload session via POST if not resumed
  if (!uploadUrl) {
    const metadataHeader = encodeTusMetadata({
      bucketName: params.bucket,
      objectName: params.objectPath,
      contentType: params.contentType,
      cacheControl: params.cacheControl ?? "3600",
    });
    const createRes = await fetchFn(endpointUrl, {
      method: "POST",
      headers: {
        ...baseAuthHeaders,
        "Upload-Length": String(fileSizeBytes),
        "Upload-Metadata": metadataHeader,
        "x-upsert": String(params.upsert ?? true),
      },
      redirect: "manual",
      signal: params.abortSignal,
    });
    assertNoUnexpectedTusRedirect(createRes, "POST", null, 0);

    if (createRes.status === 413) {
      throw new TusUploadError({
        code: "PAYLOAD_TOO_LARGE",
        httpStatus: 413,
        retryable: false,
        tusUploadUrl: null,
        lastConfirmedOffset: 0,
        message:
          `TUS upload rejected (HTTP 413 Payload Too Large, ${Math.round((fileSizeBytes / (1024 * 1024)) * 10) / 10} MB). ` +
          `Periksa batas objek bucket Supabase Storage (Free Tier 50 MB vs Pro >= 512 MB). Hasil render lokal tetap diamankan.`,
      });
    }

    if (createRes.status !== 201 && createRes.status !== 200) {
      const bodyText = sanitizeSecrets((await createRes.text().catch(() => "")).slice(0, 300));
      throw new TusUploadError({
        code:
          createRes.status === 401 || createRes.status === 403
            ? "AUTH_ERROR"
            : createRes.status >= 500 || createRes.status === 429
              ? "UPSTREAM_UNAVAILABLE"
              : "UNKNOWN_ERROR",
        httpStatus: createRes.status,
        retryable: createRes.status >= 500 || createRes.status === 429,
        tusUploadUrl: null,
        lastConfirmedOffset: 0,
        message: `TUS session creation failed (HTTP ${createRes.status}): ${bodyText || "no details"}`,
      });
    }

    const location = createRes.headers.get("location");
    if (!location) {
      throw new TusUploadError({
        code: "UPSTREAM_UNAVAILABLE",
        httpStatus: createRes.status,
        retryable: true,
        message: "TUS server returned 201 without Location header.",
      });
    }

    uploadUrl = resolveSafeTusUploadUrl(endpointUrl, location);
    offset = parseNumericHeader(createRes.headers, "upload-offset") ?? 0;
    await params.onSessionCreated?.(uploadUrl);
  }

  // Step 3: Stream fixed 6 MiB chunks via PATCH with single reusable buffer & HEAD offset reconciliation
  const fh = await fsp.open(/*turbopackIgnore: true*/ params.localFilePath, "r");
  let chunksUploaded = 0;

  try {
    const chunkBuf = Buffer.allocUnsafe(Math.min(chunkSizeBytes, fileSizeBytes));

    while (offset < fileSizeBytes) {
      const remaining = fileSizeBytes - offset;
      const toRead = Math.min(chunkSizeBytes, remaining);
      const { bytesRead } = await fh.read(chunkBuf, 0, toRead, offset);
      if (bytesRead <= 0) {
        throw new TusUploadError({
          code: "VALIDATION_ERROR",
          retryable: false,
          tusUploadUrl: uploadUrl,
          lastConfirmedOffset: offset,
          message: `Unexpected EOF while reading local file at offset ${offset} / ${fileSizeBytes}.`,
        });
      }

      const slice = chunkBuf.subarray(0, bytesRead);
      let attempt = 0;
      let chunkConfirmed = false;

      while (!chunkConfirmed) {
        try {
          const patchRes = await fetchFn(uploadUrl, {
            method: "PATCH",
            headers: {
              ...baseAuthHeaders,
              "Upload-Offset": String(offset),
              "Content-Type": "application/offset+octet-stream",
              "Content-Length": String(bytesRead),
            },
            body: new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength),
            redirect: "manual",
            signal: params.abortSignal,
          });
          assertNoUnexpectedTusRedirect(patchRes, "PATCH", uploadUrl, offset);

          if (patchRes.status === 413) {
            throw new TusUploadError({
              code: "PAYLOAD_TOO_LARGE",
              httpStatus: 413,
              retryable: false,
              tusUploadUrl: uploadUrl,
              lastConfirmedOffset: offset,
              message:
                "TUS PATCH rejected (HTTP 413 Payload Too Large). Hasil render lokal tetap diamankan.",
            });
          }

          if (patchRes.status === 204 || patchRes.status === 200) {
            const nextOffset = parseNumericHeader(patchRes.headers, "upload-offset");
            if (nextOffset === null || nextOffset !== offset + bytesRead) {
              throw new TusUploadError({
                code: "UPSTREAM_UNAVAILABLE",
                httpStatus: patchRes.status,
                retryable: true,
                tusUploadUrl: uploadUrl,
                lastConfirmedOffset: offset,
                message: `TUS Upload-Offset mismatch: expected ${offset + bytesRead}, got ${String(nextOffset)}.`,
              });
            }
            offset = nextOffset;
            chunksUploaded += 1;
            chunkConfirmed = true;
            await params.onChunkProgress?.({
              uploadedBytes: offset,
              totalBytes: fileSizeBytes,
              chunkIndex: chunksUploaded,
              tusUploadUrl: uploadUrl,
            });
            break;
          }

          const isRetryableStatus =
            patchRes.status === 409 ||
            patchRes.status === 423 ||
            patchRes.status === 429 ||
            patchRes.status >= 500;

          if (!isRetryableStatus) {
            const errBody = sanitizeSecrets((await patchRes.text().catch(() => "")).slice(0, 300));
            throw new TusUploadError({
              code: patchRes.status === 401 || patchRes.status === 403 ? "AUTH_ERROR" : "UNKNOWN_ERROR",
              httpStatus: patchRes.status,
              retryable: false,
              tusUploadUrl: uploadUrl,
              lastConfirmedOffset: offset,
              message: `TUS PATCH failed (HTTP ${patchRes.status}): ${errBody || "non-retryable"}`,
            });
          }

          throw new TusUploadError({
            code: "UPSTREAM_UNAVAILABLE",
            httpStatus: patchRes.status,
            retryable: true,
            tusUploadUrl: uploadUrl,
            lastConfirmedOffset: offset,
            message: `TUS PATCH transient error (HTTP ${patchRes.status}) at offset ${offset}.`,
          });
        } catch (chunkErr) {
          if (chunkErr instanceof TusUploadError && !chunkErr.retryable) {
            throw chunkErr;
          }
          if (params.abortSignal?.aborted) {
            throw new TusUploadError({
              code: "NETWORK_ERROR",
              retryable: true,
              tusUploadUrl: uploadUrl,
              lastConfirmedOffset: offset,
              message: "TUS upload aborted; session URL and local file preserved for resume.",
              cause: chunkErr,
            });
          }

          attempt += 1;
          if (attempt > maxChunkRetries) {
            throw new TusUploadError({
              code: "NETWORK_ERROR",
              retryable: true,
              tusUploadUrl: uploadUrl,
              lastConfirmedOffset: offset,
              message: `TUS upload interrupted after ${maxChunkRetries} chunk retries at offset ${offset}/${fileSizeBytes}: ${sanitizeSecrets(chunkErr instanceof Error ? chunkErr.message : String(chunkErr))}`,
              cause: chunkErr,
            });
          }

          await sleepMs(retryBaseDelayMs * 2 ** (attempt - 1));

          // Reconcile exact server-confirmed Upload-Offset via HEAD before re-sending chunk
          try {
            const reconciledOffset = await queryServerOffset(uploadUrl);
            if (reconciledOffset !== null && reconciledOffset !== offset) {
              offset = reconciledOffset;
              // Re-read from new reconciled offset in outer loop
              chunkConfirmed = true;
              break;
            }
          } catch {
            // If HEAD also transiently fails, retry loop continues cleanly
          }
        }
      }
    }
  } finally {
    await fh.close();
  }

  if (offset !== fileSizeBytes) {
    throw new TusUploadError({
      code: "UPSTREAM_UNAVAILABLE",
      retryable: true,
      tusUploadUrl: uploadUrl,
      lastConfirmedOffset: offset,
      message: `TUS upload incomplete: confirmed ${offset} of ${fileSizeBytes} bytes.`,
    });
  }

  return {
    uploadUrl,
    fileSizeBytes,
    resumedFromOffset,
    chunksUploaded,
    completed: true,
    uploadMode: "tus_resumable",
  };
}
