import fsp from "node:fs/promises";

/** Official TUS protocol version required by Supabase Storage resumable uploads. */
export const TUS_PROTOCOL_VERSION = "1.0.0";
/** Official Supabase Storage TUS fixed chunk size: 6 MiB (6,291,456 bytes). */
export const TUS_CHUNK_SIZE_BYTES = 6 * 1024 * 1024;
/** Files larger than 6 MiB automatically use TUS resumable chunked upload. */
export const TUS_RESUMABLE_THRESHOLD_BYTES = 6 * 1024 * 1024;

function redactSecrets(text) {
  return String(text ?? "")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/sb_secret_[A-Za-z0-9._-]+/gi, "sb_secret_[REDACTED]")
    .replace(/eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[JWT_REDACTED]");
}

/**
 * Encodes TUS `Upload-Metadata` header (`key base64val,key2 base64val2`).
 */
export function encodeTusMetadata(entries) {
  return Object.entries(entries)
    .filter(([, val]) => val !== undefined && val !== null)
    .map(([key, val]) => `${key} ${Buffer.from(String(val), "utf8").toString("base64")}`)
    .join(",");
}

/**
 * Validates TUS `Location` response header against same-origin or trusted project storage host
 * so Bearer credentials never leak to untrusted redirects.
 */
export function resolveSafeTusUploadUrl(endpointUrl, locationHeader) {
  const base = new URL(endpointUrl);
  const resolved = new URL(locationHeader, base);

  if (resolved.protocol !== "https:" && resolved.protocol !== "http:") {
    const err = new Error(`Unsafe TUS upload URL protocol rejected: ${resolved.protocol}`);
    err.code = "VALIDATION_ERROR";
    err.retryable = false;
    throw err;
  }

  const sameOrigin = resolved.origin === base.origin;
  const trustedSupabaseStorageHost =
    base.hostname.endsWith(".supabase.co") &&
    resolved.protocol === "https:" &&
    resolved.hostname === `${base.hostname.split(".")[0]}.storage.supabase.co`;

  if (!sameOrigin && !trustedSupabaseStorageHost) {
    const err = new Error(
      `Cross-origin TUS Location header rejected to prevent credential leakage (${resolved.origin}).`
    );
    err.code = "VALIDATION_ERROR";
    err.retryable = false;
    throw err;
  }

  return resolved.toString();
}

function buildTusEndpoint(supabaseUrl) {
  return `${String(supabaseUrl).replace(/\/+$/, "")}/storage/v1/upload/resumable`;
}

function parseNumericHeader(headers, name) {
  const raw = headers.get(name);
  if (raw === null || raw.trim() === "") return null;
  const n = Number(raw.trim());
  return Number.isInteger(n) && n >= 0 ? n : null;
}

function makeTusError({
  code,
  message,
  httpStatus,
  retryable,
  tusUploadUrl = null,
  lastConfirmedOffset = 0,
}) {
  const err = new Error(redactSecrets(message));
  err.code = code;
  err.httpStatus = httpStatus;
  err.retryable = retryable;
  err.tusUploadUrl = tusUploadUrl;
  err.lastConfirmedOffset = lastConfirmedOffset;
  return err;
}

async function sleepMs(ms) {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function assertNoUnexpectedTusRedirect(res, method, tusUploadUrl, lastConfirmedOffset) {
  if ((res.status >= 300 && res.status < 400) || res.type === "opaqueredirect" || res.redirected) {
    throw makeTusError({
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
 * Zero-dependency TUS v1.0.0 resumable upload client (100% parity with
 * `src/lib/production/tus-upload.ts`) for the standalone local FFmpeg worker.
 */
export async function uploadFileViaTusResumable({
  supabaseUrl,
  apiKey,
  bucket,
  objectPath,
  localFilePath,
  contentType,
  upsert = true,
  cacheControl = "3600",
  chunkSizeBytes = TUS_CHUNK_SIZE_BYTES,
  resumeUploadUrl = null,
  maxChunkRetries = 3,
  retryBaseDelayMs = 750,
  abortSignal,
  fetchImpl = fetch,
  onSessionCreated,
  onChunkProgress,
}) {
  const endpointUrl = buildTusEndpoint(supabaseUrl);
  const safeChunkSize = Math.max(64 * 1024, Math.round(chunkSizeBytes));
  const safeMaxRetries = Math.max(0, Math.min(8, maxChunkRetries));
  const safeRetryDelay = Math.max(0, retryBaseDelayMs);

  const stat = await fsp.stat(localFilePath);
  if (!stat.isFile() || stat.size <= 0) {
    throw makeTusError({
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "TUS upload requires an existing non-empty local file.",
    });
  }
  const fileSizeBytes = stat.size;

  const baseAuthHeaders = {
    Authorization: `Bearer ${apiKey}`,
    apikey: apiKey,
    "Tus-Resumable": TUS_PROTOCOL_VERSION,
  };

  let uploadUrl = null;
  let offset = 0;
  let resumedFromOffset = 0;

  const queryServerOffset = async (targetUrl) => {
    const headRes = await fetchImpl(targetUrl, {
      method: "HEAD",
      headers: { ...baseAuthHeaders },
      redirect: "manual",
      signal: abortSignal,
    });
    assertNoUnexpectedTusRedirect(headRes, "HEAD", targetUrl, offset);
    if (headRes.status === 404 || headRes.status === 410 || headRes.status === 412) {
      return null;
    }
    if (!headRes.ok) {
      throw makeTusError({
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

  if (resumeUploadUrl) {
    const safeResumeUrl = resolveSafeTusUploadUrl(endpointUrl, resumeUploadUrl);
    try {
      const existingOffset = await queryServerOffset(safeResumeUrl);
      if (existingOffset !== null) {
        uploadUrl = safeResumeUrl;
        offset = existingOffset;
        resumedFromOffset = existingOffset;
      }
    } catch (err) {
      if (err && typeof err === "object" && "retryable" in err && err.retryable === false) {
        throw err;
      }
      throw makeTusError({
        code: "NETWORK_ERROR",
        retryable: true,
        tusUploadUrl: safeResumeUrl,
        lastConfirmedOffset: offset,
        message: `TUS resume HEAD request failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  if (!uploadUrl) {
    const metadataHeader = encodeTusMetadata({
      bucketName: bucket,
      objectName: objectPath,
      contentType,
      cacheControl,
    });
    const createRes = await fetchImpl(endpointUrl, {
      method: "POST",
      headers: {
        ...baseAuthHeaders,
        "Upload-Length": String(fileSizeBytes),
        "Upload-Metadata": metadataHeader,
        "x-upsert": String(upsert),
      },
      redirect: "manual",
      signal: abortSignal,
    });
    assertNoUnexpectedTusRedirect(createRes, "POST", null, 0);

    if (createRes.status === 413) {
      throw makeTusError({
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
      const bodyText = redactSecrets((await createRes.text().catch(() => "")).slice(0, 300));
      throw makeTusError({
        code:
          createRes.status === 401 || createRes.status === 403
            ? "AUTH_ERROR"
            : createRes.status >= 500 || createRes.status === 429
              ? "UPSTREAM_UNAVAILABLE"
              : "UNKNOWN_ERROR",
        httpStatus: createRes.status,
        retryable: createRes.status >= 500 || createRes.status === 429,
        message: `TUS session creation failed (HTTP ${createRes.status}): ${bodyText || "no details"}`,
      });
    }

    const location = createRes.headers.get("location");
    if (!location) {
      throw makeTusError({
        code: "UPSTREAM_UNAVAILABLE",
        httpStatus: createRes.status,
        retryable: true,
        message: "TUS server returned 201 without Location header.",
      });
    }

    uploadUrl = resolveSafeTusUploadUrl(endpointUrl, location);
    offset = parseNumericHeader(createRes.headers, "upload-offset") ?? 0;
    await onSessionCreated?.(uploadUrl);
  }

  const fh = await fsp.open(localFilePath, "r");
  let chunksUploaded = 0;

  try {
    const chunkBuf = Buffer.allocUnsafe(Math.min(safeChunkSize, fileSizeBytes));

    while (offset < fileSizeBytes) {
      const remaining = fileSizeBytes - offset;
      const toRead = Math.min(safeChunkSize, remaining);
      const { bytesRead } = await fh.read(chunkBuf, 0, toRead, offset);
      if (bytesRead <= 0) {
        throw makeTusError({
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
          const patchRes = await fetchImpl(uploadUrl, {
            method: "PATCH",
            headers: {
              ...baseAuthHeaders,
              "Upload-Offset": String(offset),
              "Content-Type": "application/offset+octet-stream",
              "Content-Length": String(bytesRead),
            },
            body: new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength),
            redirect: "manual",
            signal: abortSignal,
          });
          assertNoUnexpectedTusRedirect(patchRes, "PATCH", uploadUrl, offset);

          if (patchRes.status === 413) {
            throw makeTusError({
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
              throw makeTusError({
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
            await onChunkProgress?.({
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
            const errBody = redactSecrets((await patchRes.text().catch(() => "")).slice(0, 300));
            throw makeTusError({
              code: patchRes.status === 401 || patchRes.status === 403 ? "AUTH_ERROR" : "UNKNOWN_ERROR",
              httpStatus: patchRes.status,
              retryable: false,
              tusUploadUrl: uploadUrl,
              lastConfirmedOffset: offset,
              message: `TUS PATCH failed (HTTP ${patchRes.status}): ${errBody || "non-retryable"}`,
            });
          }

          throw makeTusError({
            code: "UPSTREAM_UNAVAILABLE",
            httpStatus: patchRes.status,
            retryable: true,
            tusUploadUrl: uploadUrl,
            lastConfirmedOffset: offset,
            message: `TUS PATCH transient error (HTTP ${patchRes.status}) at offset ${offset}.`,
          });
        } catch (chunkErr) {
          if (chunkErr && typeof chunkErr === "object" && "retryable" in chunkErr && chunkErr.retryable === false) {
            throw chunkErr;
          }
          if (abortSignal?.aborted) {
            throw makeTusError({
              code: "NETWORK_ERROR",
              retryable: true,
              tusUploadUrl: uploadUrl,
              lastConfirmedOffset: offset,
              message: "TUS upload aborted; session URL and local file preserved for resume.",
            });
          }

          attempt += 1;
          if (attempt > safeMaxRetries) {
            throw makeTusError({
              code: "NETWORK_ERROR",
              retryable: true,
              tusUploadUrl: uploadUrl,
              lastConfirmedOffset: offset,
              message: `TUS upload interrupted after ${safeMaxRetries} chunk retries at offset ${offset}/${fileSizeBytes}: ${chunkErr instanceof Error ? chunkErr.message : String(chunkErr)}`,
            });
          }

          await sleepMs(safeRetryDelay * 2 ** (attempt - 1));

          try {
            const reconciledOffset = await queryServerOffset(uploadUrl);
            if (reconciledOffset !== null && reconciledOffset !== offset) {
              offset = reconciledOffset;
              chunkConfirmed = true;
              break;
            }
          } catch {
            // Continue retry loop cleanly
          }
        }
      }
    }
  } finally {
    await fh.close();
  }

  if (offset !== fileSizeBytes) {
    throw makeTusError({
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
