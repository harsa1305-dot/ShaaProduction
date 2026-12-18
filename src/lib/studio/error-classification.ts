import type { UiLanguage } from "@/lib/i18n/types";

export type StudioErrorCategory =
  | "studio_chunk_load_error"
  | "studio_module_runtime_error"
  | "auth_session_error"
  | "bootstrap_api_error"
  | "missing_service_config"
  | "deepseek_connection_error"
  | "deepseek_auth_error"
  | "rate_limited"
  | "invalid_model_response"
  | "token_truncation"
  | "server_internal_error";

export type StudioErrorContext =
  | "studio_boundary"
  | "studio_module"
  | "bootstrap"
  | "deepseek_generation"
  | "autonomous_research";

export interface ClassifiedStudioError {
  category: StudioErrorCategory;
  badge: string;
  title: string;
  message: string;
  actionHint: string;
  safeDetail: string | null;
  digest: string | null;
  httpStatus: number | null;
  requiresHardReload: boolean;
  requiresReauth: boolean;
  paidApiCalled: boolean;
  retryable: boolean;
}

/**
 * Client- and server-safe secret scrubber.
 * Strips API keys, bearer tokens, Supabase keys, JWTs, and sensitive query params
 * so credentials can NEVER be displayed in UI errors or diagnostic logs.
 */
export function sanitizeStudioErrorText(input: string): string {
  if (!input) return "";
  return input
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_API_KEY]")
    .replace(/\bkios_(?:live|test)_[A-Za-z0-9_-]{8,}\b/gi, "[REDACTED_PROVIDER_KEY]")
    .replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{8,}\b/gi, "[REDACTED_SUPABASE_KEY]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_JWT]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/(api[_-]?key|secret|token|password|authorization)\s*[:=]\s*[^\s,;'"&]+/gi, "$1=[REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 420);
}

/**
 * Detects webpack/Turbopack/Next.js dynamic chunk loading errors and stale deployment
 * asset mismatches (common right after a new Vercel Production deployment replaces chunk hashes).
 */
export function isChunkLoadError(err: unknown): boolean {
  if (!err) return false;
  const name =
    err instanceof Error
      ? err.name
      : typeof err === "object" && "name" in err
        ? String((err as { name?: unknown }).name ?? "")
        : "";
  const message =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : typeof err === "object" && "message" in err
          ? String((err as { message?: unknown }).message ?? "")
          : "";

  return (
    name === "ChunkLoadError" ||
    /ChunkLoadError|CSS_CHUNK_LOAD_FAILED|Loading chunk [^ ]+ failed|Loading CSS chunk|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|_next\/static\/chunks/i.test(
      `${name} ${message}`
    )
  );
}

function extractRawErrorInfo(error: unknown): {
  name: string;
  message: string;
  digest: string | null;
} {
  if (error instanceof Error) {
    const withDigest = error as Error & { digest?: unknown };
    return {
      name: error.name || "Error",
      message: error.message || "",
      digest:
        typeof withDigest.digest === "string" && withDigest.digest.trim().length > 0
          ? withDigest.digest.trim()
          : null,
    };
  }
  if (typeof error === "string") {
    return { name: "Error", message: error, digest: null };
  }
  if (error && typeof error === "object") {
    const rec = error as Record<string, unknown>;
    return {
      name: typeof rec.name === "string" ? rec.name : "Error",
      message:
        typeof rec.message === "string"
          ? rec.message
          : typeof rec.error === "string"
            ? rec.error
            : "",
      digest:
        typeof rec.digest === "string" && rec.digest.trim().length > 0
          ? rec.digest.trim()
          : null,
    };
  }
  return { name: "Error", message: "", digest: null };
}

function isNextGenericServerDigestMessage(message: string): boolean {
  return /An error occurred in the Server Components render/i.test(message);
}

/**
 * Classifies Studio UI, Bootstrap, Auth, Config, and DeepSeek/Sumopod failures into
 * distinct, accurate, secret-safe diagnostics so the owner never receives one misleading
 * generic error for unrelated root causes.
 */
export function classifyStudioError(params: {
  error?: unknown;
  httpStatus?: number | null;
  code?: string | null;
  errorCategory?: string | null;
  provider?: string | null;
  finishReason?: string | null;
  context?: StudioErrorContext;
  lang?: UiLanguage;
}): ClassifiedStudioError {
  const isId = (params.lang ?? "id") === "id";
  const context = params.context ?? "studio_boundary";
  const raw = extractRawErrorInfo(params.error);
  const code = (params.code ?? "").trim().toUpperCase();
  const explicitCat = (params.errorCategory ?? "").trim().toLowerCase();
  const provider = (params.provider ?? "").trim().toLowerCase();
  const finishReason = (params.finishReason ?? "").trim().toLowerCase();
  const httpStatus =
    typeof params.httpStatus === "number" && Number.isFinite(params.httpStatus)
      ? params.httpStatus
      : null;
  const sanitizedMessage = sanitizeStudioErrorText(raw.message);
  const combined = `${raw.name} ${sanitizedMessage} ${code} ${provider} ${finishReason}`;
  const isLlmContext =
    context === "deepseek_generation" ||
    context === "autonomous_research" ||
    provider === "sumopod" ||
    provider === "deepseek";

  const make = (
    category: StudioErrorCategory,
    opts: {
      badge: string;
      titleId: string;
      titleEn: string;
      messageId: string;
      messageEn: string;
      actionId: string;
      actionEn: string;
      requiresHardReload?: boolean;
      requiresReauth?: boolean;
      paidApiCalled: boolean;
      retryable?: boolean;
      includeDetail?: boolean;
    }
  ): ClassifiedStudioError => ({
    category,
    badge: opts.badge,
    title: isId ? opts.titleId : opts.titleEn,
    message: isId ? opts.messageId : opts.messageEn,
    actionHint: isId ? opts.actionId : opts.actionEn,
    safeDetail:
      opts.includeDetail === false
        ? null
        : sanitizedMessage && !isNextGenericServerDigestMessage(sanitizedMessage)
          ? sanitizedMessage
          : null,
    digest: raw.digest,
    httpStatus,
    requiresHardReload: Boolean(opts.requiresHardReload),
    requiresReauth: Boolean(opts.requiresReauth),
    paidApiCalled: opts.paidApiCalled,
    retryable: opts.retryable !== false,
  });

  // 1. Studio JavaScript dynamic module / chunk load failure (stale deployment asset mismatch)
  if (
    explicitCat === "studio_chunk_load_error" ||
    isChunkLoadError(params.error) ||
    code === "CHUNK_LOAD_ERROR"
  ) {
    return make("studio_chunk_load_error", {
      badge: "STUDIO_CHUNK_LOAD_ERROR",
      titleId: "Chunk Modul Studio Tidak Cocok atau Gagal Diunduh",
      titleEn: "Studio JavaScript Module Chunk Failed to Load",
      messageId:
        "Browser gagal memuat file modul JavaScript Studio terbaru (sering terjadi sesaat setelah deployment Vercel baru mengganti hash chunk lama atau saat koneksi terputus). Tidak ada API berbayar yang dipanggil.",
      messageEn:
        "The browser failed to load the latest Studio JavaScript module chunk (commonly caused by a fresh Vercel deployment replacing previous chunk hashes or a transient network drop). No paid API was called.",
      actionId:
        "Klik 'Muat Ulang Halaman Penuh' untuk mengambil manifest dan modul Studio terbaru dengan aman tanpa membuat job produksi duplikat.",
      actionEn:
        "Click 'Full Page Reload' to fetch the latest Studio asset manifest cleanly without creating duplicate production jobs.",
      requiresHardReload: true,
      paidApiCalled: false,
    });
  }

  // 2. Token truncation (`finish_reason=length` / output token budget exhausted)
  if (
    explicitCat === "token_truncation" ||
    code === "TOKEN_TRUNCATION" ||
    finishReason === "length" ||
    /finish_reason\s*=\s*length|hit max_tokens|reasoning tokens exhausted|truncated before emitting|output budget/i.test(
      combined
    )
  ) {
    return make("token_truncation", {
      badge: "DEEPSEEK_TOKEN_TRUNCATION",
      titleId: "Output DeepSeek Terpotong (Batas Token Output Tercapai)",
      titleEn: "DeepSeek Output Truncated (Output Token Limit Reached)",
      messageId:
        "Model DeepSeek V4 Flash (Sumopod) berhenti sebelum menyelesaikan JSON lengkap (finish_reason=length). Modul Studio berjalan normal; masalah berasal dari panjang output generasi AI.",
      messageEn:
        "Sumopod DeepSeek V4 Flash stopped before finishing the complete JSON payload (finish_reason=length). The Studio module loaded normally; the issue occurred in model output length.",
      actionId:
        "Coba jalankan ulang dengan prompt lebih ringkas atau durasi target lebih terfokus. Model tetap deepseek-v4-flash (tanpa fallback otomatis).",
      actionEn:
        "Retry with a slightly more focused prompt or target duration. Fixed model deepseek-v4-flash remains enforced with zero automatic fallback.",
      paidApiCalled: true,
    });
  }

  // 3. Invalid model response (invalid JSON / schema validation failure from DeepSeek)
  if (
    explicitCat === "invalid_model_response" ||
    code === "INVALID_MODEL_RESPONSE" ||
    (isLlmContext &&
      /did not match required json schema|did not return valid json|returned empty content|invalid json from deepseek|pre-storyboard script quality gate|schema validation/i.test(
        combined
      ))
  ) {
    return make("invalid_model_response", {
      badge: "DEEPSEEK_INVALID_RESPONSE",
      titleId: "Respons Model DeepSeek Tidak Sesuai Format JSON",
      titleEn: "Invalid Model Response from DeepSeek",
      messageId:
        "Sumopod DeepSeek V4 Flash merespons, tetapi output tidak valid terhadap skema JSON naskah/storyboard SHAA. Studio UI berjalan normal.",
      messageEn:
        "Sumopod DeepSeek V4 Flash responded, but the output failed SHAA structured JSON schema validation. Studio UI initialized normally.",
      actionId:
        "Klik 'Coba Lagi' atau tambahkan catatan revisi yang lebih spesifik agar DeepSeek V4 Flash menghasilkan JSON terstruktur yang valid.",
      actionEn:
        "Click 'Retry' or provide more specific revision notes so DeepSeek V4 Flash emits valid structured JSON.",
      paidApiCalled: true,
    });
  }

  // 4. Rate limiting (HTTP 429)
  if (
    explicitCat === "rate_limited" ||
    httpStatus === 429 ||
    code === "RATE_LIMITED" ||
    /rate limit|too many requests|terlalu banyak permintaan/i.test(combined)
  ) {
    return make("rate_limited", {
      badge: "RATE_LIMITED",
      titleId: "Batas Kecepatan Permintaan (Rate Limit) Tercapai",
      titleEn: "Request Rate Limit Reached",
      messageId: isLlmContext
        ? "Permintaan ke endpoint generasi atau Sumopod DeepSeek V4 Flash sementara dibatasi karena frekuensi permintaan tinggi."
        : "Permintaan ke layanan Studio sementara dibatasi oleh rate limiter.",
      messageEn: isLlmContext
        ? "Requests to the generation route or Sumopod DeepSeek V4 Flash are temporarily rate limited."
        : "Requests to Studio endpoints are temporarily rate limited.",
      actionId: "Tunggu beberapa detik lalu klik 'Coba Lagi'.",
      actionEn: "Wait a few seconds and click 'Retry'.",
      paidApiCalled: false,
    });
  }

  // 5. Missing service configuration (HTTP 503 CONFIG_ERROR / missing env)
  if (
    explicitCat === "missing_service_config" ||
    code === "CONFIG_ERROR" ||
    /not configured|missing .*api.?key|deepseek_api_key|supabase.*not configured|belum dikonfigurasi|key missing/i.test(
      combined
    )
  ) {
    return make("missing_service_config", {
      badge: "MISSING_SERVICE_CONFIG",
      titleId: "Konfigurasi Layanan Belum Lengkap",
      titleEn: "Missing Service Configuration",
      messageId:
        "Variabel environment layanan yang dibutuhkan belum tersedia atau tidak valid pada runtime server. Tidak ada panggilan berbayar yang dijalankan.",
      messageEn:
        "A required server service environment variable is missing or invalid in this runtime. No paid call was executed.",
      actionId:
        "Periksa status konfigurasi di halaman Settings (tanpa mengekspos kredensial) lalu coba lagi.",
      actionEn:
        "Verify configuration status on the Settings page (credentials stay server-side) and retry.",
      paidApiCalled: false,
      retryable: false,
    });
  }

  // 6. DeepSeek / Sumopod authentication failure
  if (
    explicitCat === "deepseek_auth_error" ||
    (isLlmContext &&
      (code === "AUTH_ERROR" ||
        httpStatus === 401 ||
        httpStatus === 403) &&
      !/unauthorized|owner session|sesi owner|login/i.test(sanitizedMessage))
  ) {
    return make("deepseek_auth_error", {
      badge: "DEEPSEEK_AUTH_ERROR",
      titleId: "Autentikasi Provider DeepSeek (Sumopod) Ditolak",
      titleEn: "DeepSeek (Sumopod) Provider Authentication Failed",
      messageId:
        "Gateway Sumopod menolak kredensial DEEPSEEK_API_KEY (HTTP 401/403). Modul Studio berhasil dimuat; periksa kredensial server Sumopod.",
      messageEn:
        "The Sumopod gateway rejected server DEEPSEEK_API_KEY credentials (HTTP 401/403). Studio modules loaded normally; verify Sumopod server credentials.",
      actionId:
        "Buka Settings → Uji Koneksi Sumopod (gratis $0.00) untuk memverifikasi status DEEPSEEK_API_KEY di Vercel Production.",
      actionEn:
        "Open Settings → Verify Sumopod Connection ($0.00) to confirm DEEPSEEK_API_KEY status in Vercel Production.",
      paidApiCalled: false,
    });
  }

  // 7. Authentication / Owner session failure
  if (
    explicitCat === "auth_session_error" ||
    httpStatus === 401 ||
    httpStatus === 403 ||
    code === "UNAUTHORIZED" ||
    code === "FORBIDDEN" ||
    /unauthorized|owner session|sesi.*habis|session expired|jwt|owner_mismatch|not authenticated|login required/i.test(
      combined
    )
  ) {
    return make("auth_session_error", {
      badge: "AUTH_SESSION_ERROR",
      titleId: "Sesi Autentikasi Owner Tidak Valid atau Berakhir",
      titleEn: "Owner Authentication Session Expired or Invalid",
      messageId:
        "Sesi login Studio Owner tidak terverifikasi atau telah berakhir sehingga permintaan ditolak secara aman. Tidak ada API berbayar yang dipanggil.",
      messageEn:
        "Your Studio Owner authentication session could not be verified or has expired. The request was safely blocked with zero paid API calls.",
      actionId: "Masuk kembali melalui halaman Login lalu ulangi langkah Anda.",
      actionEn: "Sign in again via the Login page and retry your action.",
      requiresReauth: true,
      paidApiCalled: false,
    });
  }

  // 8. DeepSeek / Sumopod connection, upstream 502/503, or 504 timeout failure
  if (
    explicitCat === "deepseek_connection_error" ||
    (isLlmContext &&
      (code === "NETWORK_ERROR" ||
        code === "TIMEOUT" ||
        code === "UPSTREAM_UNAVAILABLE" ||
        httpStatus === 502 ||
        httpStatus === 503 ||
        httpStatus === 504 ||
        /timed out|timeout|function_invocation_timeout|econnreset|fetch failed|network error|upstream|502|504|bad gateway|gateway timeout|sumopod/i.test(
          combined
        )))
  ) {
    const isTimeout =
      httpStatus === 504 ||
      code === "TIMEOUT" ||
      /timed out|timeout|504|60 seconds/i.test(combined);
    return make("deepseek_connection_error", {
      badge: isTimeout ? "DEEPSEEK_TIMEOUT" : "DEEPSEEK_CONNECTION_ERROR",
      titleId: isTimeout
        ? "Waktu Proses DeepSeek V4 Flash Melebihi Batas (Timeout)"
        : "Koneksi ke Provider DeepSeek (Sumopod) Gagal",
      titleEn: isTimeout
        ? "DeepSeek V4 Flash Request Timed Out"
        : "DeepSeek (Sumopod) Provider Connection Failed",
      messageId: isTimeout
        ? "Modul Studio berhasil dimuat, namun rangkaian generasi SHAA AI Brain via Sumopod DeepSeek V4 Flash melebihi batas waktu serverless (60 detik). Jika Riset Internet Otonom aktif bersamaan, jalankan riset terpisah terlebih dahulu atau coba lagi."
        : "Modul Studio berhasil dimuat, namun koneksi ke gateway Sumopod (deepseek-v4-flash) mengalami gangguan jaringan atau upstream tidak tersedia.",
      messageEn: isTimeout
        ? "Studio modules loaded normally, but the multi-stage SHAA AI Brain run via Sumopod DeepSeek V4 Flash exceeded the 60s serverless timeout. If Autonomous Research was also enabled, run research separately first or retry."
        : "Studio modules loaded normally, but the connection to the Sumopod gateway (deepseek-v4-flash) encountered a network or upstream error.",
      actionId:
        "Klik 'Coba Lagi' secara aman (sistem mencegah pengiriman ganda) atau uji koneksi Sumopod di halaman Settings ($0.00).",
      actionEn:
        "Click 'Retry' safely (duplicate submissions are prevented) or check Sumopod connectivity on Settings ($0.00).",
      paidApiCalled: true,
    });
  }

  // 9. Bootstrap API / Server Component data load failure
  if (
    explicitCat === "bootstrap_api_error" ||
    context === "bootstrap" ||
    code === "BOOTSTRAP_ERROR" ||
    (context === "studio_boundary" &&
      (Boolean(raw.digest) ||
        isNextGenericServerDigestMessage(raw.message) ||
        /supabase|postgrest|failed to load|failed to read|bootstrap|database/i.test(
          combined
        )))
  ) {
    return make("bootstrap_api_error", {
      badge: "STUDIO_BOOTSTRAP_ERROR",
      titleId: "Gagal Memuat Data Awal (Bootstrap) Studio",
      titleEn: "Studio Bootstrap Data Failed to Load",
      messageId:
        "Server Studio gagal mengambil data awal proyek/pengaturan dari Supabase saat membuka halaman. Tidak ada API AI berbayar yang dipanggil.",
      messageEn:
        "The Studio server failed to load initial project or settings data from Supabase while opening this page. No paid AI API was called.",
      actionId:
        "Klik 'Muat Ulang Modul' untuk mencoba mengambil data awal kembali tanpa membuat proyek atau job produksi duplikat.",
      actionEn:
        "Click 'Reload Module' to retry loading initial Studio data safely without creating duplicate projects or production jobs.",
      paidApiCalled: false,
    });
  }

  // 10. Server internal error (HTTP 500 or explicit server error)
  if (
    explicitCat === "server_internal_error" ||
    (httpStatus !== null && httpStatus >= 500) ||
    code === "INTERNAL_ERROR" ||
    code === "UNKNOWN_ERROR"
  ) {
    return make("server_internal_error", {
      badge: "SERVER_INTERNAL_ERROR",
      titleId: "Kesalahan Internal Server SHAA Productions",
      titleEn: "SHAA Productions Server Internal Error",
      messageId: isLlmContext
        ? "Server mengalami kesalahan internal saat memproses permintaan pembuatan naskah. Modul Studio tetap aktif."
        : "Server mengalami kesalahan internal saat memproses permintaan Studio. Data proyek Anda tetap aman.",
      messageEn: isLlmContext
        ? "An internal server error occurred while processing the script generation request. Studio UI remains active."
        : "An internal server error occurred while processing the Studio request. Your project data remains safe.",
      actionId:
        "Klik 'Coba Lagi'. Jika berulang, periksa halaman Settings dan runtime logs Vercel menggunakan kode digest.",
      actionEn:
        "Click 'Retry'. If the issue persists, check Settings and Vercel runtime logs using the error digest.",
      paidApiCalled: false,
    });
  }

  // 11. Client-side Studio JavaScript runtime / hydration / module initialization exception
  return make("studio_module_runtime_error", {
    badge: "STUDIO_MODULE_RUNTIME_ERROR",
    titleId: "Kesalahan Inisialisasi / Runtime Modul Studio",
    titleEn: "Studio Module Initialization / Runtime Error",
    messageId:
      "Terjadi pengecualian JavaScript di browser saat menginisialisasi komponen Studio (sebelum panggilan API AI dilakukan). Tidak ada API berbayar yang dipanggil.",
    messageEn:
      "A browser JavaScript runtime exception occurred while initializing a Studio component (before any AI API call). No paid API was called.",
    actionId:
      "Klik 'Muat Ulang Modul' untuk mereset komponen ini, atau 'Muat Ulang Halaman Penuh' jika browser masih menyimpan cache lama.",
    actionEn:
      "Click 'Reload Module' to reset this component, or 'Full Page Reload' if stale browser assets are cached.",
    paidApiCalled: false,
  });
}

/**
 * Safely parses any Fetch `Response` without throwing `SyntaxError` on plain-text or HTML
 * gateway responses (such as Vercel 504 60s timeout or 502 Bad Gateway pages).
 */
export async function parseApiResponseSafely<T>(res: Response): Promise<{
  ok: boolean;
  status: number;
  data: T | null;
  rawText: string;
  isJson: boolean;
}> {
  let rawText = "";
  try {
    rawText = await res.text();
  } catch {
    return { ok: res.ok, status: res.status, data: null, rawText: "", isJson: false };
  }

  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: res.ok, status: res.status, data: null, rawText: "", isJson: false };
  }

  try {
    const parsed = JSON.parse(trimmed) as T;
    return { ok: res.ok, status: res.status, data: parsed, rawText: trimmed, isJson: true };
  } catch {
    return {
      ok: res.ok,
      status: res.status,
      data: null,
      rawText: sanitizeStudioErrorText(trimmed.replace(/<[^>]+>/g, " ")),
      isJson: false,
    };
  }
}

/**
 * Bounded dynamic import wrapper for `next/dynamic` Studio modules.
 * Retries transient network/chunk glitches cleanly (default 1 retry after 350ms) and
 * rejects with an explicit error so `StudioModuleBoundary` can render an isolated recovery UI
 * instead of getting stuck in an infinite loading skeleton or crashing the entire route.
 */
export async function loadDynamicModuleWithRetry<T>(
  loader: () => Promise<T>,
  options: { maxRetries?: number; retryDelayMs?: number } = {}
): Promise<T> {
  const maxRetries = Math.max(0, Math.min(2, Math.round(options.maxRetries ?? 1)));
  const retryDelayMs = Math.max(0, Math.min(2000, Math.round(options.retryDelayMs ?? 350)));
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const mod = await loader();
      if (!mod) {
        const missingErr = new Error("Dynamic Studio module resolved to an empty export.");
        missingErr.name = "ChunkLoadError";
        throw missingErr;
      }
      return mod;
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries && retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Failed to load dynamic Studio module chunk.");
}

const CHUNK_RELOAD_GUARD_KEY = "shaa_studio_chunk_reload_ts";

/**
 * Performs a safe full-page reload when recovering from a stale deployment `ChunkLoadError`,
 * guarded against reload loops within 15 seconds. Never triggers paid API calls or mutations.
 */
export function triggerSafeHardReload(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const now = Date.now();
    const prevRaw = window.sessionStorage.getItem(CHUNK_RELOAD_GUARD_KEY);
    const prevTs = prevRaw ? Number(prevRaw) : 0;
    if (Number.isFinite(prevTs) && now - prevTs < 15_000) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_GUARD_KEY, String(now));
  } catch {
    // Ignore storage unavailability in private browsing modes
  }
  window.location.reload();
  return true;
}
