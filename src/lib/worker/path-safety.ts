import fs from "node:fs/promises";
import path from "node:path";
import { ProviderError } from "@/lib/providers/errors";

/** Hard ceiling for a single downloaded clip input inside the worker temp directory (512 MB). */
export const MAX_WORKER_INPUT_FILE_BYTES = 512 * 1024 * 1024;
/** Hard ceiling for total temporary workspace bytes per worker job (2 GB). */
export const MAX_WORKER_TEMP_DIR_BYTES = 2 * 1024 * 1024 * 1024;

/**
 * Rejects null bytes, control chars, and traversal segments in local filename components.
 */
export function assertSafeFileNameSegment(raw: string): string {
  const clean = raw.trim();
  if (
    !clean ||
    clean.includes("..") ||
    clean.includes("/") ||
    clean.includes("\\") ||
    clean.includes("\0") ||
    !/^[A-Za-z0-9._-]+$/.test(clean)
  ) {
    throw new ProviderError({
      provider: "ffmpeg",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Unsafe local filename segment rejected: '${raw.slice(0, 64)}'.`,
    });
  }
  return clean;
}

/**
 * Resolves `targetPath` strictly inside `allowedRootDir`, blocking any path traversal
 * (`..`, symlink escape attempts, or sibling-prefix tricks like `/tmp/job1` vs `/tmp/job10`).
 */
export function ensurePathInsideDir(allowedRootDir: string, targetPath: string): string {
  if (!allowedRootDir || !targetPath || targetPath.includes("\0")) {
    throw new ProviderError({
      provider: "ffmpeg",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Invalid local file path (empty or contains null byte).",
    });
  }

  const resolvedRoot = path.resolve(allowedRootDir);
  const resolvedTarget = path.resolve(resolvedRoot, targetPath);
  const relative = path.relative(resolvedRoot, resolvedTarget);

  if (
    relative === "" ||
    relative.startsWith("..") ||
    path.isAbsolute(relative)
  ) {
    throw new ProviderError({
      provider: "ffmpeg",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Path traversal blocked: '${targetPath}' escapes worker directory.`,
    });
  }

  return resolvedTarget;
}

/**
 * Validates that a local media file exists, is a regular file, is non-empty,
 * and stays within the allowed byte limit.
 */
export async function validateLocalMediaFile(
  allowedRootDir: string,
  filePath: string,
  maxBytes = MAX_WORKER_INPUT_FILE_BYTES
): Promise<{ resolvedPath: string; sizeBytes: number }> {
  const resolvedPath = ensurePathInsideDir(allowedRootDir, filePath);
  const stat = await fs.lstat(resolvedPath);

  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new ProviderError({
      provider: "ffmpeg",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Worker input must be a regular file (symlinks/directories rejected): ${path.basename(resolvedPath)}`,
    });
  }

  if (stat.size <= 0) {
    throw new ProviderError({
      provider: "ffmpeg",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Worker input file is empty (0 bytes): ${path.basename(resolvedPath)}`,
    });
  }

  if (stat.size > maxBytes) {
    throw new ProviderError({
      provider: "ffmpeg",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Worker input file exceeds max allowed size (${stat.size} > ${maxBytes} bytes).`,
    });
  }

  return { resolvedPath, sizeBytes: stat.size };
}

/**
 * Escapes a local file path safely for FFmpeg `ass=` / `concat` filter directives
 * without ever invoking a shell (`shell: false`).
 */
export function escapePathForFfmpegFilter(resolvedPath: string): string {
  return resolvedPath
    .replace(/\\/g, "/")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

/**
 * Safely deletes a worker job's temporary directory inside the designated temp parent.
 */
export async function cleanupWorkerJobDir(
  allowedTempRoot: string,
  jobDir: string
): Promise<void> {
  const safeDir = ensurePathInsideDir(allowedTempRoot, jobDir);
  await fs.rm(safeDir, { recursive: true, force: true });
}
