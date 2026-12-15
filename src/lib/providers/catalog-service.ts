import {
  getDeepSeekConfig,
  getKiosApiIdConfig,
  getMiniMaxConfig,
  KIOSAPI_ID_DEFAULTS,
  PROVIDER_ENDPOINTS,
  sanitizeSecrets,
} from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  formatCompositeModelId,
  getBaselineCapabilityRegistry,
  lookupModelCapability,
  type DataFreshnessKind,
  type ModelVerificationStatus,
} from "./capability-registry";
import {
  CENTRALIZED_VIDEO_PRICING,
  KIOSAPI_ID_TTS_IDR_PER_1K_CHARS,
  KIOSAPI_ID_VIDEO_IDR_PER_SECOND,
} from "./cost-calculator";
import { createKiosApiIdAdapter } from "./kiosapi-id";
import { createKiosApiAdapter } from "./kiosapi-minimax";
import { SumopodDeepSeekAdapter } from "./sumopod-deepseek";

export type CatalogProviderId = "kiosapi" | "kiosapi_id" | "sumopod";
export type CatalogModality =
  | "video"
  | "tts"
  | "voice_cloning"
  | "llm"
  | "image"
  | "audio_other";
export type CatalogCurrency = "USD" | "IDR";

export interface DynamicCatalogModelItem {
  id: string;
  compositeId: string;
  provider: CatalogProviderId;
  providerLabel: string;
  modality: CatalogModality;
  vendor: string | null;
  currency: CatalogCurrency;
  /** True when the currently configured API key can directly invoke this model. */
  callableWithCurrentKey: boolean;
  /** True ONLY when `verificationStatus === "verified"` AND SHAA has a verified execution adapter. */
  verifiedExecutionAdapter: boolean;
  /** Explicit 6-state verification status (Master Prompt 3.2 & Consolidated Section 4). */
  verificationStatus: ModelVerificationStatus;
  /** Freshness of this model entry (`live`, `cached`, `not_verified`, `unavailable`). */
  dataFreshness: DataFreshnessKind;
  tokenGroups: string[];
  health: string | null;
  options: string[];
  inputFormats: string[];
  outputFormats: string[];
  supportedParameters: string[];
  endpoint: string | null;
  pricingSummary: string;
  pricingFreshness: DataFreshnessKind;
  description: string | null;
  restrictionReason: string | null;
   newlyDiscovered: boolean;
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
  docsUrl: string;
  balanceSummary: string | null;
  balanceFreshness: DataFreshnessKind;
  usageSummary: string | null;
  usageFreshness: DataFreshnessKind;
  statusFreshness: DataFreshnessKind;
  lastSyncedAt: string;
  errorMessage: string | null;
  durationMs: number;
}

export interface VoiceCloningAuditStatus {
  modelName: "voice-clone-tts";
  compositeId: "kiosapi:voice-clone-tts";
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
  verificationStatus: "documentation_pending";
  status: "unverified_provider_schema";
  blockers: readonly string[];
  recommendedNextStep: string;
}

export interface DynamicProviderCatalogSnapshot {
  fetchedAt: string;
  lastSyncedAt: string;
  cached: boolean;
  dataFreshness: DataFreshnessKind;
  catalogPersistedToDb: boolean;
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

function describeKiosApiComPrice(row: KiosApiComPricingRow, groupRatio?: number): {
  summary: string;
  freshness: DataFreshnessKind;
} {
  const name = String(row.model_name ?? "");
  if (name === "MiniMax-H3") {
    const r768 = CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond["768P"];
    const r2k = CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond["2K"];
    return {
      summary: `Verified: $${r768}/s (768P) · $${r2k}/s (2K) · USD`,
      freshness: "live",
    };
  }
  if (row.billing_expr) {
    const ratioNote =
      typeof groupRatio === "number" ? ` · group_ratio=${groupRatio}` : "";
    return {
      summary: `Catalog expr: ${row.billing_expr}${ratioNote} (unit not verified in docs)`,
      freshness: "not_verified",
    };
  }
  return {
    summary: "USD billing (unit not verified in docs)",
    freshness: "not_verified",
  };
}

function describeKiosApiIdPrice(
  modelId: string,
  kind: string,
  unit?: string
): { summary: string; freshness: DataFreshnessKind } {
  if (modelId === "xai/grok-tts") {
    return {
      summary: `Verified: Rp ${KIOSAPI_ID_TTS_IDR_PER_1K_CHARS["xai/grok-tts"].toLocaleString("id-ID")} / 1.000 chars (IDR)`,
      freshness: "live",
    };
  }
  if (modelId === "minimax/speech-2.8-turbo") {
    return {
      summary: `Verified (Legacy): Rp ${KIOSAPI_ID_TTS_IDR_PER_1K_CHARS["minimax/speech-2.8-turbo"].toLocaleString("id-ID")} / 1.000 chars (IDR)`,
      freshness: "live",
    };
  }
  if (modelId === "minimax/speech-2.8-hd") {
    return {
      summary: `Verified (Legacy): Rp ${KIOSAPI_ID_TTS_IDR_PER_1K_CHARS["minimax/speech-2.8-hd"].toLocaleString("id-ID")} / 1.000 chars (IDR)`,
      freshness: "live",
    };
  }
  if (modelId === "minimax/h3" || modelId === "minimax/h3-i2v") {
    return {
      summary: `Verified: Rp ${KIOSAPI_ID_VIDEO_IDR_PER_SECOND["768p"].toLocaleString("id-ID")}/s (768p) · Rp ${KIOSAPI_ID_VIDEO_IDR_PER_SECOND["2k"].toLocaleString("id-ID")}/s (2k) · IDR`,
      freshness: "live",
    };
  }
  if (kind === "audio") {
    return {
      summary:
        "IDR per 1.000 chars via X-Kiosapi-Cost-IDR header (exact per-model rate not yet verified in SHAA table)",
      freshness: "not_verified",
    };
  }
  if (kind === "video") {
    return {
      summary: `IDR per ${unit ?? "unit"} via /v1/jobs estimate (exact SHAA rate not yet verified)`,
      freshness: "not_verified",
    };
  }
  return { summary: "IDR billing (not verified)", freshness: "not_verified" };
}

export interface FetchDynamicCatalogOptions {
  forceRefresh?: boolean;
  ownerIdForPersistence?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

async function tryPersistDiscoveredCatalog(
  ownerId: string,
  items: DynamicCatalogModelItem[],
  syncedAtIso: string
): Promise<boolean> {
  const admin = createSupabaseAdminClient();
  if (!admin || items.length === 0) return false;
  try {
    const rows = items
      .filter((item) => {
        const cleanId = item.id.trim();
        if (!cleanId) return false;
        if (item.provider === "kiosapi") return !cleanId.includes("/");
        if (item.provider === "kiosapi_id") {
          return (
            cleanId.includes("/") &&
            !cleanId.startsWith("/") &&
            !cleanId.endsWith("/") &&
            !cleanId.includes("//")
          );
        }
        return true;
      })
      .slice(0, 120)
      .map((item) => {
        const cleanId = item.id.trim();
        const isBlockedKiosApiVoiceClone =
          item.provider === "kiosapi" &&
          (item.modality === "voice_cloning" || cleanId === "voice-clone-tts");
        const safeStatus = isBlockedKiosApiVoiceClone
          ? "documentation_pending"
          : item.verificationStatus;
        const safeExecutable =
          !isBlockedKiosApiVoiceClone &&
          item.verifiedExecutionAdapter === true &&
          safeStatus === "verified";

        return {
          user_id: ownerId,
          provider: item.provider,
          model_id: cleanId,
          capability_category: item.modality,
          verification_status: safeStatus,
          is_executable: safeExecutable,
          currency: item.currency,
          token_groups: item.tokenGroups,
          pricing_summary: item.pricingSummary,
          pricing_metadata: { pricingFreshness: item.pricingFreshness },
          capability_metadata: {
            options: item.options,
            inputFormats: item.inputFormats,
            outputFormats: item.outputFormats,
            supportedParameters: item.supportedParameters,
            endpoint: item.endpoint,
            newlyDiscovered: item.newlyDiscovered,
          },
          last_synced_at: syncedAtIso,
        };
      });

    const { error } = await admin
      .from("provider_model_catalog")
      .upsert(rows, { onConflict: "user_id,provider,model_id" });
    return !error;
  } catch {
    return false;
  }
}

/**
 * Fetches live, read-only, ZERO-COST ($0.00 / Rp 0) model catalogs across
 * KiosAPI.com (`GET /v1/models` + `GET /api/pricing`), Kiosapi.id (`GET /v1/models` +
 * `GET /v1/saldo` + `GET /v1/pemakaian`), and Sumopod (`GET /v1/models`).
 *
 * Explicitly tags `live` vs `cached` vs `unavailable` vs `not_verified` so cached or
 * unverified data is NEVER presented as live data.
 */
export async function fetchDynamicProviderCatalog(
  options: FetchDynamicCatalogOptions = {}
): Promise<DynamicProviderCatalogSnapshot> {
  const now = Date.now();
  if (!options.forceRefresh && cachedCatalog && cachedCatalog.expiresAt > now) {
    return {
      ...cachedCatalog.snapshot,
      cached: true,
      dataFreshness: "cached",
      providers: cachedCatalog.snapshot.providers.map((p) => ({
        ...p,
        statusFreshness: p.statusFreshness === "live" ? "cached" : p.statusFreshness,
        balanceFreshness: p.balanceFreshness === "live" ? "cached" : p.balanceFreshness,
        usageFreshness: p.usageFreshness === "live" ? "cached" : p.usageFreshness,
      })),
      models: cachedCatalog.snapshot.models.map((m) => ({
        ...m,
        dataFreshness: m.dataFreshness === "live" ? "cached" : m.dataFreshness,
      })),
    };
  }

  const syncedAtIso = new Date().toISOString();
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const modelsMap = new Map<string, DynamicCatalogModelItem>();
  const providers: ProviderHealthSummary[] = [];
  const baseline = getBaselineCapabilityRegistry();
  const baselineIds = new Set(baseline.map((b) => b.compositeId));

  // Seed baseline capability registry entries first so required models are ALWAYS tracked
  // with their exact verification states & distinct composite identities.
  for (const reg of baseline) {
    modelsMap.set(reg.compositeId, {
      id: reg.modelId,
      compositeId: reg.compositeId,
      provider: reg.provider,
      providerLabel: reg.providerDisplayName,
      modality: reg.capability,
      vendor: null,
      currency: reg.currency,
      callableWithCurrentKey: reg.executableForPaidProduction,
      verifiedExecutionAdapter: reg.executableForPaidProduction,
      verificationStatus: reg.verificationStatus,
      dataFreshness: reg.pricingVerified ? "synced" : "not_verified",
      tokenGroups: reg.requiredTokenGroup ? [reg.requiredTokenGroup] : [],
      health: reg.executableForPaidProduction ? "operational" : "unverified",
      options: [],
      inputFormats: [...reg.inputFormats],
      outputFormats: [...reg.outputFormats],
      supportedParameters: [...reg.supportedParameters],
      endpoint: reg.endpoint,
      pricingSummary: reg.pricingSummary,
      pricingFreshness: reg.pricingVerified ? "synced" : "not_verified",
      description: null,
      restrictionReason: reg.executableForPaidProduction ? null : reg.verificationNotes,
      newlyDiscovered: false,
    });
  }

  // 1. KiosAPI.com (authenticated key models + public /api/pricing discovery)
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

    const compositeId = formatCompositeModelId("kiosapi", modelName);
    const reg = lookupModelCapability("kiosapi", modelName);
    const groups = Array.isArray(row.enable_groups) ? row.enable_groups : [];
    const callableWithCurrentKey = kiosApiAccessibleSet.has(modelName);
    const primaryGroup = groups[0];
    const ratio = primaryGroup ? kiosApiGroupRatios[primaryGroup] : undefined;
    const priceInfo = describeKiosApiComPrice(row, ratio);

    const verificationStatus: ModelVerificationStatus = reg
      ? reg.verificationStatus === "verified" && !callableWithCurrentKey && kiosApiReachable
        ? "credentials_required"
        : reg.verificationStatus
      : "documentation_pending";

    const verifiedExecutionAdapter =
      verificationStatus === "verified" && callableWithCurrentKey;

    let restrictionReason: string | null = null;
    if (!verifiedExecutionAdapter) {
      restrictionReason =
        reg?.verificationNotes ??
        (!callableWithCurrentKey
          ? `Discovered in KiosAPI.com catalog (group: ${groups.join(", ") || "unknown"}), requires matching group token and SHAA adapter verification.`
          : "Discovered in KiosAPI.com catalog; blocked from paid execution until capability & pricing verification completes.");
    }

    modelsMap.set(compositeId, {
      id: modelName,
      compositeId,
      provider: "kiosapi",
      providerLabel: "KiosAPI.com",
      modality,
      vendor: row.owner_by?.trim() || null,
      currency: "USD",
      callableWithCurrentKey,
      verifiedExecutionAdapter,
      verificationStatus,
      dataFreshness: "live",
      tokenGroups: groups,
      health: callableWithCurrentKey ? "accessible" : "catalog_discovered",
      options: Array.isArray(row.supported_endpoint_types)
        ? row.supported_endpoint_types
        : [],
      inputFormats: reg ? [...reg.inputFormats] : ["not_verified"],
      outputFormats: reg ? [...reg.outputFormats] : ["not_verified"],
      supportedParameters: reg ? [...reg.supportedParameters] : [],
      endpoint: reg?.endpoint ?? null,
      pricingSummary: priceInfo.summary,
      pricingFreshness: priceInfo.freshness,
      description: row.description ? String(row.description).slice(0, 220) : null,
      restrictionReason,
      newlyDiscovered: !baselineIds.has(compositeId),
    });
  }

  // Sync MiniMax-H3 key accessibility even when /api/pricing wasn't returned
  const existingH3 = modelsMap.get("kiosapi:MiniMax-H3");
  if (existingH3 && kiosApiReachable) {
    const h3Accessible = kiosApiAccessibleSet.has("MiniMax-H3");
    modelsMap.set("kiosapi:MiniMax-H3", {
      ...existingH3,
      callableWithCurrentKey: h3Accessible,
      verifiedExecutionAdapter: h3Accessible,
      verificationStatus: h3Accessible ? "verified" : "credentials_required",
      dataFreshness: "live",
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
    docsUrl: "https://docs.kiosapi.com",
    balanceSummary:
      "Data unavailable via API (KiosAPI.com does not expose a programmatic balance endpoint; inspect kiosapi.com console)",
    balanceFreshness: "unavailable",
    usageSummary: "Tracked locally via SHAA cost_records & provider_logs (USD)",
    usageFreshness: "synced",
    statusFreshness: kiosApiReachable || kiosApiPublicRows.length > 0 ? "live" : "unavailable",
    lastSyncedAt: syncedAtIso,
    errorMessage: kiosApiError,
    durationMs: Date.now() - kiosApiStart,
  });

  // 2. Kiosapi.id (live /v1/models + /v1/saldo + /v1/pemakaian)
  const kiosIdCfg = getKiosApiIdConfig();
  const kiosIdStart = Date.now();
  let kiosIdReachable = false;
  let kiosIdError: string | null = null;
  let kiosIdBalanceSummary: string | null = null;
  let kiosIdBalanceFreshness: DataFreshnessKind = "unavailable";
  let kiosIdUsageSummary: string | null = null;
  let kiosIdUsageFreshness: DataFreshnessKind = "unavailable";
  let kiosIdCount = 0;

  try {
    const adapter = kiosIdCfg
      ? createKiosApiIdAdapter({ apiKey: kiosIdCfg.apiKey, fetchImpl: fetchFn })
      : null;

    const [modelsRes, balanceRes, usageRes] = await Promise.allSettled([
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
      adapter ? adapter.getUsageHistory(7, timeoutMs) : Promise.resolve(null),
    ]);

    if (balanceRes.status === "fulfilled" && balanceRes.value) {
      kiosIdBalanceSummary = `Rp ${Math.round(balanceRes.value.balanceRupiah).toLocaleString("id-ID")} (Month spend: Rp ${Math.round(balanceRes.value.monthSpendRupiah).toLocaleString("id-ID")})`;
      kiosIdBalanceFreshness = "live";
    }

    if (usageRes.status === "fulfilled" && usageRes.value) {
      kiosIdUsageSummary = `7d: ${usageRes.value.totalRequests} requests · Rp ${Math.round(usageRes.value.totalRupiah).toLocaleString("id-ID")}`;
      kiosIdUsageFreshness = "live";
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

        const compositeId = formatCompositeModelId("kiosapi_id", id);
        const reg = lookupModelCapability("kiosapi_id", id);
        const priceInfo = describeKiosApiIdPrice(id, kind, item.media?.unit);
        const isDegraded =
          item.health && item.health !== "operational" && item.health !== "healthy";

        let verificationStatus: ModelVerificationStatus;
        if (!kiosIdCfg) {
          verificationStatus = "credentials_required";
        } else if (isDegraded) {
          verificationStatus = "temporarily_unavailable";
        } else if (reg) {
          verificationStatus = reg.verificationStatus;
        } else if (kind === "audio" && (id === "openai/tts-1" || id === "openai/tts-1-hd")) {
          verificationStatus = "partially_verified";
        } else {
          verificationStatus = "documentation_pending";
        }

        const verifiedExecutionAdapter =
          verificationStatus === "verified" && Boolean(kiosIdCfg);

        let restrictionReason: string | null = null;
        if (!verifiedExecutionAdapter) {
          restrictionReason =
            reg?.verificationNotes ??
            (verificationStatus === "partially_verified"
              ? "Endpoint OpenAPI terverifikasi, namun pemetaan preset suara maskot & tabel tarif SHAA belum dikunci untuk produksi berbayar."
              : "Terdeteksi otomatis dari katalog live Kiosapi.id; dikunci dari produksi berbayar sampai kompatibilitas parameter & tarif diverifikasi.");
        }

        modelsMap.set(compositeId, {
          id,
          compositeId,
          provider: "kiosapi_id",
          providerLabel: "Kiosapi.id",
          modality,
          vendor: item.provider ?? null,
          currency: "IDR",
          callableWithCurrentKey: Boolean(kiosIdCfg),
          verifiedExecutionAdapter,
          verificationStatus,
          dataFreshness: "live",
          tokenGroups: [],
          health: item.health ?? null,
          options: Array.isArray(item.media?.options) ? item.media.options : [],
          inputFormats: reg ? [...reg.inputFormats] : ["not_verified"],
          outputFormats: reg ? [...reg.outputFormats] : ["not_verified"],
          supportedParameters: reg ? [...reg.supportedParameters] : [],
          endpoint: reg?.endpoint ?? null,
          pricingSummary: priceInfo.summary,
          pricingFreshness: priceInfo.freshness,
          description: null,
          restrictionReason,
          newlyDiscovered: !baselineIds.has(compositeId),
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
    docsUrl: "https://api.kiosapi.id/openapi.json",
    balanceSummary: kiosIdBalanceSummary,
    balanceFreshness: kiosIdBalanceFreshness,
    usageSummary: kiosIdUsageSummary,
    usageFreshness: kiosIdUsageFreshness,
    statusFreshness: kiosIdReachable ? "live" : "unavailable",
    lastSyncedAt: syncedAtIso,
    errorMessage: kiosIdError,
    durationMs: Date.now() - kiosIdStart,
  });

  // 3. Sumopod DeepSeek (existing production LLM integration preserved)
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
      const deepseekModels = v.matchingDeepSeekModels;
      for (const m of deepseekModels) {
        const compositeId = formatCompositeModelId("sumopod", m);
        const isLiveVerified = v.ok && v.matchingDeepSeekModels.includes(m);
        modelsMap.set(compositeId, {
          id: m,
          compositeId,
          provider: "sumopod",
          providerLabel: "Sumopod (DeepSeek)",
          modality: "llm",
          vendor: "DeepSeek",
          currency: "USD",
          callableWithCurrentKey: isLiveVerified,
          verifiedExecutionAdapter: isLiveVerified,
          verificationStatus: isLiveVerified ? "verified" : "temporarily_unavailable",
          dataFreshness: "live",
          tokenGroups: [],
          health: v.ok ? "accessible" : "error",
          options: ["chat-completions"],
          inputFormats: ["application/json (messages[], tools[])"],
          outputFormats: ["application/json"],
          supportedParameters: ["model", "messages", "temperature", "max_tokens", "tools"],
          endpoint: "POST https://ai.sumopod.com/v1/chat/completions",
          pricingSummary: "Sumopod DeepSeek token billing (USD)",
          pricingFreshness: "synced",
          description:
            m === deepseekCfg.model
              ? "Active DeepSeek reasoning/scriptwriting model configured for this environment."
              : null,
          restrictionReason: null,
          newlyDiscovered: false,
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
    docsUrl: "https://ai.sumopod.com",
    balanceSummary: "Data unavailable via API (managed in Sumopod console)",
    balanceFreshness: "unavailable",
    usageSummary: "Tracked locally via SHAA cost_records & provider_logs",
    usageFreshness: "synced",
    statusFreshness: sumopodReachable ? "live" : "unavailable",
    lastSyncedAt: syncedAtIso,
    errorMessage: sumopodError,
    durationMs: Date.now() - sumopodStart,
  });

  const models = Array.from(modelsMap.values());
  const catalogPersistedToDb = options.ownerIdForPersistence
    ? await tryPersistDiscoveredCatalog(
        options.ownerIdForPersistence,
        models,
        syncedAtIso
      )
    : false;

  const voiceCloningInvestigation: VoiceCloningAuditStatus = {
    modelName: "voice-clone-tts",
    compositeId: "kiosapi:voice-clone-tts",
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
    verificationStatus: "documentation_pending",
    status: "unverified_provider_schema",
    blockers: [
      "Model `kiosapi:voice-clone-tts` terdeteksi di katalog publik `GET https://kiosapi.com/api/pricing` (grup `Audio`), tetapi `docs.kiosapi.com` belum menyediakan dokumentasi endpoint, schema payload upload sampel suara, maupun format respons.",
      "API key KiosAPI.com saat ini (`MINIMAX_API_KEY`) terikat ke grup `Video` (hanya mengembalikan `MiniMax-H3`), sehingga membutuhkan API key grup `Audio` terpisah (`KIOSAPI_AUDIO_API_KEY`).",
      "Belum ada bukti dokumentasi apakah `voice-clone-tts` menghasilkan persistent `voice_id` atau hanya one-shot audio per request, serta satuan billing `p` pada `tier(\"base\", p * 1)` belum terdokumentasi.",
      "Kiosapi.id (`api.kiosapi.id/openapi.json`) tidak menyediakan endpoint voice cloning (`/v1/voice_clone` atau `/v1/files/upload`).",
    ],
    recommendedNextStep:
      "Minta dokumentasi resmi endpoint & schema payload `voice-clone-tts` (serta konfirmasi persistent `voice_id` & satuan harga) dari KiosAPI.com, lalu siapkan API key grup `Audio` sebelum melakukan 1 eksperimen berbayar dengan persetujuan eksplisit owner.",
  };

  const snapshot: DynamicProviderCatalogSnapshot = {
    fetchedAt: syncedAtIso,
    lastSyncedAt: syncedAtIso,
    cached: false,
    dataFreshness: "live",
    catalogPersistedToDb,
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
