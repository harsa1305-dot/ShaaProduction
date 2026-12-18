import { loadProviderBalanceMonitorSnapshot } from "@/lib/billing/balance-repository";
import { getKiosApiIdConfig } from "@/lib/env";
import { ProviderError } from "@/lib/providers/errors";
import { createKiosApiIdAdapter } from "@/lib/providers/kiosapi-id";
import {
  getVoiceModelDescriptor,
  getVoiceProviderDescriptor,
  MANUAL_VOICE_PROVIDER_CATALOG,
  validateManualVoiceSelectionShape,
  type ConfiguredVoiceProviderOption,
  type VoiceConnectionStatus,
  type VoiceModelDescriptor,
  type VoiceProviderBalanceSummary,
  type VoiceProviderDescriptor,
  type VoiceProviderId,
} from "./manual-selection";

/**
 * Server-side Extensible Voice Provider Registry (mirroring `src/lib/video/provider-registry.ts`).
 *
 * Guarantees:
 *   1. Exposes ONLY voice providers that possess BOTH an active server adapter AND valid server credentials.
 *   2. NEVER sends API keys, tokens, or secrets to the browser.
 *   3. Free `$0.00` connection check uses `GET /v1/models` + `GET /v1/saldo` (NEVER generates paid speech!).
 *   4. Re-validates every owner voice provider & model selection strictly on the server before execution.
 *   5. Extensible via `registerVoiceProviderEntry()` for future verified voice providers.
 */

export interface VoiceProviderConnectionCheckResult {
  status: VoiceConnectionStatus;
  ok: boolean;
  message: string;
  availableModelIds: string[];
  modelHealthById: Record<string, string | null>;
}

export interface VoiceProviderRegistryEntry {
  descriptor: VoiceProviderDescriptor;
  isConfigured: (env?: Record<string, string | undefined>) => boolean;
  verifyConnection: () => Promise<VoiceProviderConnectionCheckResult>;
}

const VOICE_REGISTRY_ENTRIES = new Map<VoiceProviderId, VoiceProviderRegistryEntry>();

function buildDefaultVoiceRegistryEntries(): VoiceProviderRegistryEntry[] {
  const kiosapiIdDesc = getVoiceProviderDescriptor("kiosapi_id")!;

  return [
    {
      descriptor: kiosapiIdDesc,
      isConfigured: (env = process.env) =>
        Boolean(
          env.KIOS_ID_API_KEY?.trim() || (env === process.env && getKiosApiIdConfig()?.apiKey)
        ),
      verifyConnection: async (): Promise<VoiceProviderConnectionCheckResult> => {
        const adapter = createKiosApiIdAdapter();
        const res = await adapter.verifyConnection(12_000);
        if (!res.ok) {
          const httpStatus = res.error?.httpStatus ?? null;
          const code = res.error?.code ?? "";
          const status: VoiceConnectionStatus =
            httpStatus === 401 || httpStatus === 403 || code === "AUTH_ERROR"
              ? "auth_error"
              : "unavailable";
          return {
            status,
            ok: false,
            message:
              res.error?.message ?? "Gagal memverifikasi konektivitas Kiosapi.id (/v1/models).",
            availableModelIds: [],
            modelHealthById: {},
          };
        }

        const primaryId = res.ttsModels.primaryId ?? "xai/grok-tts";
        const primaryFound = Boolean(res.ttsModels.primaryFound);
        const primaryHealth = res.ttsModels.primaryHealth ?? null;
        const availableModelIds: string[] = [];
        const modelHealthById: Record<string, string | null> = {};

        if (primaryFound) {
          availableModelIds.push(primaryId);
          modelHealthById[primaryId] = primaryHealth;
        }
        if (res.ttsModels.turboFound) {
          availableModelIds.push(res.ttsModels.turboId);
          modelHealthById[res.ttsModels.turboId] = res.ttsModels.turboHealth;
        }
        if (res.ttsModels.hdFound) {
          availableModelIds.push(res.ttsModels.hdId);
          modelHealthById[res.ttsModels.hdId] = res.ttsModels.hdHealth;
        }

        const primaryDown =
          !primaryFound ||
          (typeof primaryHealth === "string" &&
            /down|outage|unavailable|offline/i.test(primaryHealth));

        if (primaryDown) {
          return {
            status: "model_unavailable",
            ok: false,
            message: `Terhubung ke Kiosapi.id, namun model aktif ${primaryId} sedang tidak tersedia (health=${primaryHealth ?? "not_found"}).`,
            availableModelIds,
            modelHealthById,
          };
        }

        const balanceHint =
          res.balance && Number.isFinite(res.balance.balanceRupiah)
            ? ` · Saldo live: Rp ${Math.round(res.balance.balanceRupiah).toLocaleString("id-ID")}`
            : "";

        return {
          status: "connected",
          ok: true,
          message: `Terhubung ke Kiosapi.id (${primaryId} operasional · ${res.verifiedGrokVoicesCount ?? 5} preset suara)${balanceHint}.`,
          availableModelIds,
          modelHealthById,
        };
      },
    },
  ];
}

for (const entry of buildDefaultVoiceRegistryEntries()) {
  VOICE_REGISTRY_ENTRIES.set(entry.descriptor.id, entry);
}

/**
 * Extension hook allowing future verified voice providers to be registered cleanly
 * without refactoring UI or backend voice orchestration.
 */
export function registerVoiceProviderEntry(entry: VoiceProviderRegistryEntry): void {
  VOICE_REGISTRY_ENTRIES.set(entry.descriptor.id, entry);
}

export function getRegisteredVoiceProviderEntries(): VoiceProviderRegistryEntry[] {
  return [...VOICE_REGISTRY_ENTRIES.values()];
}

export function isVoiceProviderConfigured(
  providerId: VoiceProviderId,
  env: Record<string, string | undefined> = process.env
): boolean {
  const entry = VOICE_REGISTRY_ENTRIES.get(providerId);
  if (!entry) return false;
  return entry.isConfigured(env);
}

/**
 * Pure server helper listing ONLY configured, adapter-backed voice providers (zero network, zero secrets).
 */
export function getConfiguredVoiceProviderOptionsSync(
  env: Record<string, string | undefined> = process.env
): ConfiguredVoiceProviderOption[] {
  const out: ConfiguredVoiceProviderOption[] = [];
  for (const descriptor of MANUAL_VOICE_PROVIDER_CATALOG) {
    const entry = VOICE_REGISTRY_ENTRIES.get(descriptor.id);
    if (!entry || !entry.isConfigured(env)) continue;
    out.push({
      id: descriptor.id,
      displayName: descriptor.displayName,
      shortLabel: descriptor.shortLabel,
      currency: descriptor.currency,
      configured: true,
      connectionStatus: "unknown",
      connectionMessage: null,
      supportsLiveBalanceApi: descriptor.supportsLiveBalanceApi,
      balance: {
        available: null,
        currency: descriptor.currency,
        status: "unavailable",
        capturedAt: null,
        noteId: descriptor.supportsLiveBalanceApi
          ? "Klik Cek Koneksi ($0.00) untuk membaca status model dan saldo live Kiosapi.id."
          : "Provider tidak menyediakan endpoint saldo publik.",
        noteEn: descriptor.supportsLiveBalanceApi
          ? "Click Check Connection ($0.00) to query model status and live Kiosapi.id balance."
          : "Provider does not expose a public balance endpoint.",
      },
      models: descriptor.models,
    });
  }
  return out;
}

/**
 * Loads ONLY configured voice providers with balance monitor data and optional free `$0.00`
 * live connectivity verification (`GET /v1/models` + `GET /v1/saldo`).
 * NEVER generates paid speech and NEVER exposes API keys or fake providers.
 */
export async function listConfiguredVoiceProviders(
  ownerId: string,
  options: {
    verifyConnections?: boolean;
    includeBalances?: boolean;
    env?: Record<string, string | undefined>;
  } = {}
): Promise<ConfiguredVoiceProviderOption[]> {
  const env = options.env ?? process.env;
  const baseOptions = getConfiguredVoiceProviderOptionsSync(env);
  if (baseOptions.length === 0) return [];

  let balanceSnap: Awaited<ReturnType<typeof loadProviderBalanceMonitorSnapshot>> | null = null;
  if (options.includeBalances !== false) {
    try {
      balanceSnap = await loadProviderBalanceMonitorSnapshot(ownerId, {
        skipLiveFetch: !options.verifyConnections,
        forceRefresh: Boolean(options.verifyConnections),
      });
    } catch {
      balanceSnap = null;
    }
  }

  return Promise.all(
    baseOptions.map(async (opt): Promise<ConfiguredVoiceProviderOption> => {
      let balance: VoiceProviderBalanceSummary = opt.balance;
      if (balanceSnap && opt.id === "kiosapi_id") {
        const kid = balanceSnap.kiosapiId;
        balance = {
          available: kid.balanceRupiah,
          currency: "IDR",
          status: kid.truthStatus,
          capturedAt: kid.lastUpdatedAt,
          noteId:
            kid.balanceRupiah !== null
              ? `Saldo Kiosapi.id (${kid.truthStatus === "live" ? "live /v1/saldo" : kid.truthStatus}): Rp ${Math.round(kid.balanceRupiah).toLocaleString("id-ID")}.`
              : "Saldo live Kiosapi.id belum terbaca; periksa koneksi KIOS_ID_API_KEY.",
          noteEn:
            kid.balanceRupiah !== null
              ? `Kiosapi.id balance (${kid.truthStatus === "live" ? "live /v1/saldo" : kid.truthStatus}): Rp ${Math.round(kid.balanceRupiah).toLocaleString("id-ID")}.`
              : "Kiosapi.id live balance not loaded yet; check KIOS_ID_API_KEY connectivity.",
        };
      }

      let connectionStatus: VoiceConnectionStatus = opt.connectionStatus;
      let connectionMessage: string | null = opt.connectionMessage;
      if (options.verifyConnections) {
        const entry = VOICE_REGISTRY_ENTRIES.get(opt.id);
        if (entry) {
          try {
            const check = await entry.verifyConnection();
            connectionStatus = check.status;
            connectionMessage = check.message;
          } catch (err) {
            connectionStatus = "unavailable";
            connectionMessage =
              err instanceof Error ? err.message : "Gagal memeriksa koneksi provider suara.";
          }
        }
      }

      return {
        ...opt,
        connectionStatus,
        connectionMessage,
        balance,
      };
    })
  );
}

/**
 * Authoritative server-side fail-closed guard re-validating provider, credentials, model
 * membership, executable status, language, format, speed, and input length BEFORE any
 * paid synthesis, audition, or project/run persistence executes.
 *
 * ZERO silent provider switching. ZERO silent model switching.
 */
export function assertValidConfiguredVoiceSelection(params: {
  provider: string;
  modelId: string;
  language?: "id" | "en";
  responseFormat?: string;
  inputChars?: number;
  speed?: number;
  requireExecutable?: boolean;
  requireConfiguredCredentials?: boolean;
  env?: Record<string, string | undefined>;
}): {
  provider: VoiceProviderId;
  modelId: string;
  compositeId: string;
  currency: "IDR" | "USD";
  modelSpec: VoiceModelDescriptor;
} {
  const shape = validateManualVoiceSelectionShape({
    provider: params.provider,
    modelId: params.modelId,
    language: params.language,
    responseFormat: params.responseFormat,
    inputChars: params.inputChars,
    speed: params.speed,
    requireExecutable: params.requireExecutable !== false,
  });

  if (!shape.valid || !shape.provider || !shape.model) {
    const isUnavailableModel = Boolean(shape.model && !shape.model.executable);
    throw new ProviderError({
      provider: params.provider === "kiosapi" ? "kiosapi" : "kiosapi_id",
      code: isUnavailableModel ? "UNSUPPORTED_CAPABILITY" : "VALIDATION_ERROR",
      httpStatus: isUnavailableModel ? 403 : 400,
      retryable: false,
      responseOrigin: "shaa_validation",
      modelId: params.modelId,
      message: shape.errors.join(" "),
    });
  }

  if (params.requireConfiguredCredentials !== false) {
    const configured = isVoiceProviderConfigured(shape.provider.id, params.env);
    if (!configured) {
      throw new ProviderError({
        provider: shape.provider.id,
        code: "CONFIG_ERROR",
        httpStatus: 503,
        retryable: false,
        responseOrigin: "shaa_validation",
        modelId: shape.model.modelId,
        message: `Provider suara ${shape.provider.displayName} belum dikonfigurasi di server (${shape.provider.requiredEnvVar} tidak tersedia). Tidak ada fallback otomatis ke provider lain.`,
      });
    }
  }

  const exactModel = getVoiceModelDescriptor(shape.provider.id, shape.model.modelId)!;
  return {
    provider: shape.provider.id,
    modelId: exactModel.modelId,
    compositeId: exactModel.compositeId,
    currency: exactModel.currency,
    modelSpec: exactModel,
  };
}
