import {
  getDeepSeekConfig,
  getKiosApiIdConfig,
  getMiniMaxConfig,
  KIOSAPI_ID_DEFAULTS,
  PROVIDER_ENDPOINTS,
  sanitizeSecrets,
} from "@/lib/env";
import {
  CENTRALIZED_VIDEO_PRICING,
  KIOSAPI_ID_TTS_IDR_PER_1K_CHARS,
  KIOSAPI_ID_VIDEO_IDR_PER_SECOND,
} from "./cost-calculator";
import { createKiosApiIdAdapter } from "./kiosapi-id";
import { createKiosApiAdapter } from "./kiosapi-minimax";
import { SumopodDeepSeekAdapter } from "./sumopod-deepseek";

export type CatalogProviderId = "kiosapi" | "kiosapi_id" | "sumopod";
export type CatalogModality = "video" | "tts" | "voice_cloning" | "llm" | "image" | "audio_other";
export type CatalogCurrency = "USD" | "IDR";

export interface DynamicCatalogModelItem {
  id: string;
  provider: CatalogProviderId;
  providerLabel: string;
  modality: CatalogModality;
  vendor: string | null;
  currency: CatalogCurrency;
  /** True when the currently configured API key can directly invoke this model. */
  callableWithCurrentKey: boolean;
  /** True when SHAA Productions has a verified, documented execution adapter for this model. */
  verifiedExecutionAdapter: boolean;
  /** Token group on KiosAPI.com (e.g. `Video`, `Audio`, `Image`) or `null` when flat. */
  tokenGroups: string[];
  health: string | null;
  options: string[];
  pricingSummary: string;
  description: string | null;
  restrictionReason: string | null;
}

export interface ProviderHealthSummary {
  provider: CatalogProviderId;
  displayName: string;
  currency: CatalogCurrency;
  configured: boolean;
  reachable: boolean;
  keyAccessibleModelCount: number;
  publicCatalogModelCount: number;
  endpointBaseUrl: string;
  balanceSummary: string | null;
  errorMessage: string | null;
  durationMs: number;
}

export interface VoiceCloningAuditStatus {
  modelName: "voice-clone-tts";
  provider: "kiosapi";
  foundInPublicPricingCatalog: boolean;
  kiosapiTokenGroup: "Audio";
  kiosapiGroupRatio: number | null;
  kiosapiBillingExpr: string | null;
  publicDocsVerified: false;
  endpointSchemaVerified: false;
  persistentVoiceIdVerified: false;
  currentApiKeyHasAudioGroupAccess: boolean;
  kiosapiIdCloningSupported: false;
  status: "unverified_provider_schema";
  blockers: readonly string[];
  recommendedNextStep: string;
}

export interface DynamicProviderCatalogSnapshot {
  fetchedAt: string;
  cached: boolean;
  autoFallbackEnabled: false;
  primaryBackupHierarchy: "none";
  billedCostUsd: 0;
  billedCostIdr: 0;
  providers: ProviderHealthSummary[];
  models: DynamicCatalogModelItem[];
  voiceCloningInvestigation: VoiceCloningAuditStatus;
}

const CATALOG_CACHE_TTL_MS = 60_000;
let cachedCatalog: { expiresAt: number; snapshot: DynamicProviderCatalogSnapshot } | null =
  null;

export function clearDynamicCatalogCache(): void {
  cachedCatalog = null;
}

interface KiosApiComPricingRow {
  model_name?: string;
  enable_groups?: string[];
  supported_endpoint_types?: string[];
  billing_expr?: string;
  description?: string;
  owner_by?: string;
}

interface KiosApiComPricingResponse {
  data?: KiosApiComPricingRow[];
  group_ratio?: Record<string, number>;
}

const VERIFIED_KIOSAPI_VIDEO_ADAPTER_MODELS = new Set(["MiniMax-H3"]);
const VERIFIED_KIOSAPI_ID_VIDEO_ADAPTER_MODELS = new Set(["minimax/h3", "minimax/h3-i2v"]);
const VERIFIED_KIOSAPI_ID_TTS_ADAPTER_MODELS = new Set([
  "xai/grok-tts",
  "minimax/speech-2.8-turbo",
  "minimax/speech-2.8-hd",
]);

function classifyKiosApiComModality(row: KiosApiComPricingRow): CatalogModality | null {
  const name = String(row.model_name ?? "").trim();
  const lower = name.toLowerCase();
  const groups = (row.enable_groups ?? []).map((g) => g.toLowerCase());
  const eps = (row.supported_endpoint_types ?? []).map((e) => e.toLowerCase());

  if (lower.includes("voice-clone")) return "voice_cloning";
  if (groups.includes("video") || eps.includes("openai-video")) return "video";
  if (groups.includes("audio")) {
    if (lower.includes("tts") || lower.includes("speech")) return "tts";
    return "audio_other";
  }
  if (groups.includes("image") || eps.includes("image-generation")) return "image";
  if (groups.includes("deepseek") || lower.includes("deepseek")) return "llm";
  return null;
}

function describeKiosApiComPrice(row: KiosApiComPricingRow, groupRatio?: number): string {
  const name = String(row.model_name ?? "");
  if (name === "MiniMax-H3") {
    const r768 = CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond["768P"];
    const r2k = CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond["2K"];
    return `Verified: $${r768}/s (768P) · $${r2k}/s (2K) · USD`;
  }
  if (row.billing_expr) {
    const ratioNote =
      typeof groupRatio === "number" ? ` · group_ratio=${groupRatio}` : "";
    return `Catalog expr: ${row.billing_expr}${ratioNote} (unit not documented in public docs)`;
  }
  return "USD billing (see kiosapi.com/pricing)";
}

function describeKiosApiIdPrice(modelId: string, kind: string, unit?: string): string {
  if (modelId === "xai/grok-tts") {
    return `Verified: Rp ${KIOSAPI_ID_TTS_IDR_PER_1K_CHARS["xai/grok-tts"].toLocaleString("id-ID")} / 1.000 chars (IDR)`;
  }
  if (modelId === "minimax/speech-2.8-turbo") {
    return `Verified: Rp ${KIOSAPI_ID_TTS_IDR_PER_1K_CHARS["minimax/speech-2.8-turbo"].toLocaleString("id-ID")} / 1.000 chars (IDR)`;
  }
  if (modelId === "minimax/speech-2.8-hd") {
    return `Verified: Rp ${KIOSAPI_ID_TTS_IDR_PER_1K_CHARS["minimax/speech-2.8-hd"].toLocaleString("id-ID")} / 1.000 chars (IDR)`;
  }
  if (modelId === "minimax/h3" || modelId === "minimax/h3-i2v") {
    return `Verified: Rp ${KIOSAPI_ID_VIDEO_IDR_PER_SECOND["768p"].toLocaleString("id-ID")}/s (768p) · Rp ${KIOSAPI_ID_VIDEO_IDR_PER_SECOND["2k"].toLocaleString("id-ID")}/s (2k) · IDR`;
  }
  if (kind === "audio") {
    return "IDR billing per 1.000 chars (reported via X-Kiosapi-Cost-IDR header)";
  }
  if (kind === "video") {
    return `IDR billing per ${unit ?? "unit"} (reported via /v1/jobs estimate & cost_rupiah)`;
  }
  return "IDR billing (Kiosapi.id)";
}

export interface FetchDynamicCatalogOptions {
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Fetches live, read-only, ZERO-COST ($0.00 / Rp 0) model catalogs across
 * KiosAPI.com (`GET /v1/models` + `GET /api/pricing`), Kiosapi.id (`GET /v1/models` +
 * `GET /v1/saldo`), and Sumopod (`GET /v1/models`).
 *
 * Strictly read-only: NEVER sends paid generation requests, NEVER exposes API keys.
 */
export async function fetchDynamicProviderCatalog(
  options: FetchDynamicCatalogOptions = {}
): Promise<DynamicProviderCatalogSnapshot> {
  const now = Date.now();
  if (!options.forceRefresh && cachedCatalog && cachedCatalog.expiresAt > now) {
    return {
      ...cachedCatalog.snapshot,
      cached: true,
    };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const models: DynamicCatalogModelItem[] = [];
  const providers: ProviderHealthSummary[] = [];

  // 1. KiosAPI.com (authenticated key models + public /api/pricing catalog)
  const kiosApiCfg = getMiniMaxConfig();
  const kiosApiStart = Date.now();
  let kiosApiAccessibleSet = new Set<string>();
  let kiosApiReachable = false;
  let kiosApiError: string | null = null;
  let kiosApiPublicRows: KiosApiComPricingRow[] = [];
  let kiosApiGroupRatios: Record<string, number> = {};

  const [kiosApiKeyProbe, kiosApiPricingProbe] = await Promise.allSettled([
    (async () => {
      if (!kiosApiCfg) return null;
      const adapter = createKiosApiAdapter({
        apiKey: kiosApiCfg.apiKey,
        model: kiosApiCfg.model,
        fetchImpl: fetchFn,
      });
      return adapter.verifyConnection(timeoutMs);
    })(),
    (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchFn("https://kiosapi.com/api/pricing", {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        if (!res.ok) return null;
        return (await res.json()) as KiosApiComPricingResponse;
      } finally {
        clearTimeout(timer);
      }
    })(),
  ]);

  if (kiosApiKeyProbe.status === "fulfilled" && kiosApiKeyProbe.value) {
    const v = kiosApiKeyProbe.value;
    kiosApiReachable = v.ok;
    if (v.ok) {
      kiosApiAccessibleSet = new Set([
        ...v.availableVideoModels,
        ...v.availableImageModels,
        ...(v.configuredModelFound ? [v.configuredModel] : []),
      ]);
    } else if (v.error) {
      kiosApiError = sanitizeSecrets(v.error.message);
    }
  } else if (kiosApiKeyProbe.status === "rejected") {
    kiosApiError = sanitizeSecrets(
      kiosApiKeyProbe.reason instanceof Error
        ? kiosApiKeyProbe.reason.message
        : "Failed to verify KiosAPI.com"
    );
  }

  if (kiosApiPricingProbe.status === "fulfilled" && kiosApiPricingProbe.value) {
    kiosApiPublicRows = Array.isArray(kiosApiPricingProbe.value.data)
      ? kiosApiPricingProbe.value.data
      : [];
    kiosApiGroupRatios = kiosApiPricingProbe.value.group_ratio ?? {};
  }

  let voiceCloneRow: KiosApiComPricingRow | null = null;

  for (const row of kiosApiPublicRows) {
    const modelName = String(row.model_name ?? "").trim();
    if (!modelName) continue;
    if (modelName === "voice-clone-tts") {
      voiceCloneRow = row;
    }

    const modality = classifyKiosApiComModality(row);
    if (!modality) continue;

    const groups = Array.isArray(row.enable_groups) ? row.enable_groups : [];
    const callableWithCurrentKey = kiosApiAccessibleSet.has(modelName);
    const verifiedExecutionAdapter =
      modality === "video" && VERIFIED_KIOSAPI_VIDEO_ADAPTER_MODELS.has(modelName);
    const primaryGroup = groups[0];
    const ratio = primaryGroup ? kiosApiGroupRatios[primaryGroup] : undefined;

    let restrictionReason: string | null = null;
    if (modality === "voice_cloning") {
      restrictionReason =
        "Terdaftar di katalog publik grup Audio, tetapi dokumentasi endpoint/parameter & persistent Voice ID BELUM TERVERIFIKASI dan API key saat ini hanya mencakup grup Video.";
    } else if (modality === "tts" || modality === "audio_other") {
      restrictionReason =
        "Membutuhkan API key KiosAPI.com grup Audio terpisah dan verifikasi skema endpoint resmi di docs.kiosapi.com.";
    } else if (!callableWithCurrentKey) {
      restrictionReason = `Tidak tersedia pada token group API key saat ini (membutuhkan grup: ${groups.join(", ") || "unknown"}).`;
    } else if (!verifiedExecutionAdapter) {
      restrictionReason =
        "Terdeteksi di katalog, tetapi adapter eksekusi SHAA belum diverifikasi untuk model ini.";
    }

    models.push({
      id: modelName,
      provider: "kiosapi",
      providerLabel: "KiosAPI.com",
      modality,
      vendor: row.owner_by?.trim() || null,
      currency: "USD",
      callableWithCurrentKey,
      verifiedExecutionAdapter,
      tokenGroups: groups,
      health: callableWithCurrentKey ? "accessible" : "catalog_only",
      options: Array.isArray(row.supported_endpoint_types)
        ? row.supported_endpoint_types
        : [],
      pricingSummary: describeKiosApiComPrice(row, ratio),
      description: row.description ? String(row.description).slice(0, 220) : null,
      restrictionReason,
    });
  }

  // Ensure MiniMax-H3 appears even if /api/pricing temporarily failed
  if (!models.some((m) => m.provider === "kiosapi" && m.id === "MiniMax-H3")) {
    models.push({
      id: "MiniMax-H3",
      provider: "kiosapi",
      providerLabel: "KiosAPI.com",
      modality: "video",
      vendor: "MiniMax",
      currency: "USD",
      callableWithCurrentKey: kiosApiAccessibleSet.has("MiniMax-H3"),
      verifiedExecutionAdapter: true,
      tokenGroups: ["Video"],
      health: kiosApiAccessibleSet.has("MiniMax-H3") ? "accessible" : "unknown",
      options: ["openai-video"],
      pricingSummary: describeKiosApiComPrice({ model_name: "MiniMax-H3" }),
      description: "MiniMax H3 video generation model on KiosAPI.com (4–15s, 768P/2K, USD).",
      restrictionReason: null,
    });
  }

  providers.push({
    provider: "kiosapi",
    displayName: "KiosAPI.com",
    currency: "USD",
    configured: Boolean(kiosApiCfg),
    reachable: kiosApiReachable || kiosApiPublicRows.length > 0,
    keyAccessibleModelCount: kiosApiAccessibleSet.size,
    publicCatalogModelCount: kiosApiPublicRows.length,
    endpointBaseUrl: PROVIDER_ENDPOINTS.kiosapi.baseUrl,
    balanceSummary:
      "USD balance managed in kiosapi.com console (no public balance API endpoint)",
    errorMessage: kiosApiError,
    durationMs: Date.now() - kiosApiStart,
  });

  // 2. Kiosapi.id (live /v1/models + /v1/saldo)
  const kiosIdCfg = getKiosApiIdConfig();
  const kiosIdStart = Date.now();
  let kiosIdReachable = false;
  let kiosIdError: string | null = null;
  let kiosIdBalanceSummary: string | null = null;
  let kiosIdCount = 0;

  try {
    const adapter = kiosIdCfg
      ? createKiosApiIdAdapter({ apiKey: kiosIdCfg.apiKey, fetchImpl: fetchFn })
      : null;

    const [modelsRes, balanceRes] = await Promise.allSettled([
      (async () => {
        if (adapter) return adapter.listModels(timeoutMs);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const res = await fetchFn(`${KIOSAPI_ID_DEFAULTS.baseUrl}/models`, {
            method: "GET",
            headers: { Accept: "application/json" },
            signal: controller.signal,
          });
          if (!res.ok) return [];
          const raw = (await res.json()) as { data?: Array<Record<string, unknown>> };
          return Array.isArray(raw.data) ? raw.data : [];
        } finally {
          clearTimeout(timer);
        }
      })(),
      adapter ? adapter.getBalance(timeoutMs) : Promise.resolve(null),
    ]);

    if (balanceRes.status === "fulfilled" && balanceRes.value) {
      kiosIdBalanceSummary = `Rp ${Math.round(balanceRes.value.balanceRupiah).toLocaleString("id-ID")} (Month spend: Rp ${Math.round(balanceRes.value.monthSpendRupiah).toLocaleString("id-ID")})`;
    }

    if (modelsRes.status === "fulfilled" && Array.isArray(modelsRes.value)) {
      kiosIdReachable = modelsRes.value.length > 0;
      kiosIdCount = modelsRes.value.length;

      for (const rawItem of modelsRes.value) {
        const item = rawItem as {
          id?: string;
          kind?: string;
          provider?: string;
          health?: string;
          media?: { unit?: string; options?: string[] };
        };
        const id = String(item.id ?? "").trim();
        const kind = String(item.kind ?? "").trim().toLowerCase();
        if (!id) continue;

        let modality: CatalogModality | null = null;
        if (kind === "video") modality = "video";
        else if (kind === "audio") modality = "tts";
        else if (kind === "image") modality = "image";
        else if (kind === "text" && id.toLowerCase().includes("deepseek")) modality = "llm";
        if (!modality) continue;

        const verifiedExecutionAdapter =
          (modality === "video" && VERIFIED_KIOSAPI_ID_VIDEO_ADAPTER_MODELS.has(id)) ||
          (modality === "tts" && VERIFIED_KIOSAPI_ID_TTS_ADAPTER_MODELS.has(id));

        let restrictionReason: string | null = null;
        if (!kiosIdCfg) {
          restrictionReason = "KIOS_ID_API_KEY belum dikonfigurasi pada environment ini.";
        } else if (!verifiedExecutionAdapter) {
          restrictionReason =
            "Terdeteksi di katalog live Kiosapi.id, tetapi adapter parameter & preset suara/video SHAA baru diverifikasi untuk model yang bertanda Verified.";
        }

        models.push({
          id,
          provider: "kiosapi_id",
          providerLabel: "Kiosapi.id",
          modality,
          vendor: item.provider ?? null,
          currency: "IDR",
          callableWithCurrentKey: Boolean(kiosIdCfg),
          verifiedExecutionAdapter,
          tokenGroups: [],
          health: item.health ?? null,
          options: Array.isArray(item.media?.options) ? item.media.options : [],
          pricingSummary: describeKiosApiIdPrice(id, kind, item.media?.unit),
          description: null,
          restrictionReason,
        });
      }
    } else if (modelsRes.status === "rejected") {
      kiosIdError = sanitizeSecrets(
        modelsRes.reason instanceof Error
          ? modelsRes.reason.message
          : "Failed to fetch Kiosapi.id models"
      );
    }
  } catch (err) {
    kiosIdError = sanitizeSecrets(
      err instanceof Error ? err.message : "Failed to inspect Kiosapi.id"
    );
  }

  providers.push({
    provider: "kiosapi_id",
    displayName: "Kiosapi.id",
    currency: "IDR",
    configured: Boolean(kiosIdCfg),
    reachable: kiosIdReachable,
    keyAccessibleModelCount: kiosIdCfg ? kiosIdCount : 0,
    publicCatalogModelCount: kiosIdCount,
    endpointBaseUrl: KIOSAPI_ID_DEFAULTS.baseUrl,
    balanceSummary: kiosIdBalanceSummary,
    errorMessage: kiosIdError,
    durationMs: Date.now() - kiosIdStart,
  });

  // 3. Sumopod DeepSeek (LLM)
  const deepseekCfg = getDeepSeekConfig();
  const sumopodStart = Date.now();
  let sumopodReachable = false;
  let sumopodCount = 0;
  let sumopodError: string | null = null;

  if (deepseekCfg) {
    try {
      const adapter = new SumopodDeepSeekAdapter({
        apiKey: deepseekCfg.apiKey,
        model: deepseekCfg.model,
        fetchImpl: fetchFn,
      });
      const v = await adapter.verifyConnection(timeoutMs);
      sumopodReachable = v.ok;
      sumopodCount = v.totalModelsAvailable;
      if (!v.ok && v.error) {
        sumopodError = sanitizeSecrets(v.error.message);
      }
      const deepseekModels =
        v.matchingDeepSeekModels.length > 0
          ? v.matchingDeepSeekModels
          : [deepseekCfg.model];
      for (const m of deepseekModels) {
        models.push({
          id: m,
          provider: "sumopod",
          providerLabel: "Sumopod (DeepSeek)",
          modality: "llm",
          vendor: "DeepSeek",
          currency: "USD",
          callableWithCurrentKey: v.ok,
          verifiedExecutionAdapter: true,
          tokenGroups: [],
          health: v.ok ? "accessible" : "error",
          options: ["chat-completions"],
          pricingSummary: "Sumopod DeepSeek token billing (USD)",
          description:
            m === deepseekCfg.model
              ? "Active DeepSeek reasoning/scriptwriting model configured for this environment."
              : null,
          restrictionReason: null,
        });
      }
    } catch (err) {
      sumopodError = sanitizeSecrets(
        err instanceof Error ? err.message : "Failed to verify Sumopod DeepSeek"
      );
    }
  }

  providers.push({
    provider: "sumopod",
    displayName: "Sumopod (DeepSeek LLM)",
    currency: "USD",
    configured: Boolean(deepseekCfg),
    reachable: sumopodReachable,
    keyAccessibleModelCount: sumopodCount,
    publicCatalogModelCount: sumopodCount,
    endpointBaseUrl: PROVIDER_ENDPOINTS.sumopod.baseUrl,
    balanceSummary: "Managed in Sumopod dashboard",
    errorMessage: sumopodError,
    durationMs: Date.now() - sumopodStart,
  });

  const voiceCloningInvestigation: VoiceCloningAuditStatus = {
    modelName: "voice-clone-tts",
    provider: "kiosapi",
    foundInPublicPricingCatalog: Boolean(voiceCloneRow),
    kiosapiTokenGroup: "Audio",
    kiosapiGroupRatio:
      typeof kiosApiGroupRatios.Audio === "number" ? kiosApiGroupRatios.Audio : 0.5,
    kiosapiBillingExpr: voiceCloneRow?.billing_expr ?? 'tier("base", p * 1)',
    publicDocsVerified: false,
    endpointSchemaVerified: false,
    persistentVoiceIdVerified: false,
    currentApiKeyHasAudioGroupAccess: kiosApiAccessibleSet.has("voice-clone-tts"),
    kiosapiIdCloningSupported: false,
    status: "unverified_provider_schema",
    blockers: [
      "Model `voice-clone-tts` terdeteksi di katalog publik `GET https://kiosapi.com/api/pricing` (grup `Audio`), tetapi `docs.kiosapi.com` belum menyediakan dokumentasi endpoint, schema payload upload sampel suara, maupun format respons.",
      "API key KiosAPI.com saat ini (`MINIMAX_API_KEY`) terikat ke grup `Video` (hanya mengembalikan `MiniMax-H3`), sehingga tidak dapat mengakses model grup `Audio` tanpa key grup `Audio` terpisah.",
      "Belum ada bukti dokumentasi apakah `voice-clone-tts` menghasilkan persistent `voice_id` atau hanya one-shot audio per request, serta satuan billing `p` pada `tier(\"base\", p * 1)` belum terdokumentasi.",
      "Kiosapi.id (`api.kiosapi.id/openapi.json`) tidak menyediakan endpoint voice cloning (`/v1/voice_clone` atau `/v1/files/upload`).",
    ],
    recommendedNextStep:
      "Minta dokumentasi resmi endpoint & schema payload `voice-clone-tts` (serta konfirmasi persistent `voice_id` & satuan harga) dari KiosAPI.com, lalu siapkan API key grup `Audio` sebelum melakukan 1 eksperimen berbayar dengan persetujuan owner.",
  };

  const snapshot: DynamicProviderCatalogSnapshot = {
    fetchedAt: new Date().toISOString(),
    cached: false,
    autoFallbackEnabled: false,
    primaryBackupHierarchy: "none",
    billedCostUsd: 0,
    billedCostIdr: 0,
    providers,
    models,
    voiceCloningInvestigation,
  };

  cachedCatalog = {
    expiresAt: Date.now() + CATALOG_CACHE_TTL_MS,
    snapshot,
  };

  return snapshot;
}
