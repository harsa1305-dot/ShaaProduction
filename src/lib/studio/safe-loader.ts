import { sanitizeSecrets } from "@/lib/env";

export interface SafeStudioLoadResult<T> {
  ok: boolean;
  data: T;
  errorMessage: string | null;
}

/**
 * Checks whether a thrown error is a Next.js internal navigation/control-flow signal
 * (`redirect()`, `notFound()`, etc.) that MUST NEVER be swallowed by a fallback loader.
 */
export function isNextControlFlowError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const digest = "digest" in err ? (err as { digest?: unknown }).digest : null;
  if (typeof digest !== "string") return false;
  return (
    digest.startsWith("NEXT_REDIRECT") ||
    digest.startsWith("NEXT_NOT_FOUND") ||
    digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")
  );
}

/**
 * Wraps a non-critical Studio SSR bootstrap loader so a transient Supabase/Storage/balance
 * exception degrades cleanly with a sanitized diagnostic warning instead of crashing the
 * entire Studio route into the generic error boundary.
 *
 * Authentication & Next.js redirect signals are strictly re-thrown untouched.
 */
export async function safeStudioLoad<T>(
  label: string,
  loader: () => Promise<T>,
  fallback: T
): Promise<SafeStudioLoadResult<T>> {
  try {
    const data = await loader();
    return { ok: true, data, errorMessage: null };
  } catch (err) {
    if (isNextControlFlowError(err)) {
      throw err;
    }
    const rawMsg =
      err instanceof Error ? err.message : typeof err === "string" ? err : "Unknown bootstrap error";
    const safeMsg = sanitizeSecrets(rawMsg).slice(0, 260);
    console.error(`[SHAA Studio Bootstrap:${label}]`, safeMsg);
    return {
      ok: false,
      data: fallback,
      errorMessage: `${label}: ${safeMsg}`,
    };
  }
}
