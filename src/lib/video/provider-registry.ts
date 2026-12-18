import { loadProviderBalanceMonitorSnapshot } from "@/lib/billing/balance-repository";
import { getKiosApiIdConfig, getMiniMaxConfig } from "@/lib/env";
import { createKiosApiIdAdapter } from "@/lib/providers/kiosapi-id";
import { createKiosApiAdapter } from "@/lib/providers/kiosapi-minimax";
import { ProviderError } from "@/lib/providers/errors";
import type { VideoGenerationResolution } from "@/lib/providers/cost-calculator";
import {
  getVideoModelDescriptor,
  getVideoProviderDescriptor,
  MANUAL_VIDEO_PROVIDER_CATALOG,
  validateManualVideoSelectionShape,
  type ConfiguredVideoProviderOption,
  type ProviderBalanceOptionSummary,
  type VideoModelDescriptor,
  type VideoProviderDescriptor,
} from "./manual-selection";
import type { VideoProviderId } from "./types";

/**
 * Server-side Extensible Video Provider Registry.
 *
 * Guarantees:
 *   1. Exposes ONLY providers that are genuinely configured with server API credentials.
 *   2. NEVER sends API keys or secret fragments to the browser.
 *   3. Re-validates every owner provider & model selection strictly on the server before execution.
 *   4. Makes adding future video providers a clean registry entry without rewriting orchestration.
 */

export interface VideoProviderRegistryEntry {
  descriptor: VideoProviderDescriptor;
  isConfigured: (env?: Record<string, string | undefined>) => boolean;
  verifyConnection: () => Promise<{
    ok: boolean;
    message: string;
    availableModelIds: string[];
  }>;
}

const REGISTRY_ENTRIES = new Map<VideoProviderId, VideoProviderRegistryEntry>();

function buildDefaultEntries(): VideoProviderRegistryEntry[] {
  const kiosapiDesc = getVideoProviderDescriptor("kiosapi")!;
  const kiosapiIdDesc = getVideoProviderDescriptor("kiosapi_id")!;

  return [
    {
      descriptor: kiosapiDesc,
      isConfigured: (env = process.env) =>
        Boolean(env.MINIMAX_API_KEY?.trim() || (env === process.env && getMiniMaxConfig()?.apiKey)),
      verifyConnection: async () => {
        const adapter = createKiosApiAdapter();
        const res = await adapter.verifyConnection(12_000);
        if (!res.ok) {
          return {
            ok: false,
            message: res.error?.message ?? "Gagal memverifikasi KiosAPI.com (/v1/models).",
            availableModelIds: [],
          };
        }
        return {
          ok: res.configuredModelFound || res.availableVideoModels.length > 0,
          message:
            res.tokenGroupHint ??
            `Terhubung ke KiosAPI.com (${res.availableVideoModels.length} model video tersedia).`,
          availableModelIds: res.availableVideoModels,
        };
      },
    },
    {
      descriptor: kiosapiIdDesc,
      isConfigured: (env = process.env) =>
        Boolean(
          env.KIOS_ID_API_KEY?.trim() || (env === process.env && getKiosApiIdConfig()?.apiKey)
        ),
      verifyConnection: async () => {
        const adapter = createKiosApiIdAdapter();
        const res = await adapter.verifyConnection(12_000);
        if (!res.ok) {
          return {
            ok: false,
            message: res.error?.message ?? "Gagal memverifikasi Kiosapi.id (/v1/models).",
            availableModelIds: [],
          };
        }
        const videoModels: string[] = [];
        if (res.videoModels.t2vFound) videoModels.push(res.videoModels.t2vId);
        if (res.videoModels.i2vFound) videoModels.push(res.videoModels.i2vId);
        return {
          ok: res.ok && videoModels.length > 0,
          message:
            videoModels.length > 0
              ? `Terhubung ke Kiosapi.id (${videoModels.join(", ")} tersedia).`
              : "Terhubung ke Kiosapi.id (katalog model aktif).",
          availableModelIds: videoModels,
        };
      },
    },
  ];
}

for (const entry of buildDefaultEntries()) {
  REGISTRY_ENTRIES.set(entry.descriptor.id, entry);
}

/**
 * Extension hook allowing new verified video providers to be registered cleanly.
 */
export function registerVideoProviderEntry(entry: VideoProviderRegistryEntry): void {
  REGISTRY_ENTRIES.set(entry.descriptor.id, entry);
}

export function getRegisteredVideoProviderEntries(): VideoProviderRegistryEntry[] {
  return [...REGISTRY_ENTRIES.values()];
}

export function isVideoProviderConfigured(
  providerId: VideoProviderId,
  env: Record<string, string | undefined> = process.env
): boolean {
  const entry = REGISTRY_ENTRIES.get(providerId);
  if (!entry) return false;
  return entry.isConfigured(env);
}

/**
 * Pure server helper listing ONLY configured providers (zero network calls, zero secrets).
 */
export function getConfiguredVideoProviderOptionsSync(
  env: Record<string, string | undefined> = process.env
): ConfiguredVideoProviderOption[] {
  const out: ConfiguredVideoProviderOption[] = [];
  for (const descriptor of MANUAL_VIDEO_PROVIDER_CATALOG) {
    const entry = REGISTRY_ENTRIES.get(descriptor.id);
    if (!entry || !entry.isConfigured(env)) continue;
    out.push({
      id: descriptor.id,
      displayName: descriptor.displayName,
      shortLabel: descriptor.shortLabel,
      currency: descriptor.currency,
      configured: true,
      connectionStatus: "configured_unchecked",
      connectionMessage: null,
      supportsLiveBalanceApi: descriptor.supportsLiveBalanceApi,
      balance: {
        available: null,
        currency: descriptor.currency,
        status: "unavailable",
        capturedAt: null,
        noteId: descriptor.supportsLiveBalanceApi
          ? "Klik segarkan saldo untuk membaca saldo live Kiosapi.id."
          : "KiosAPI.com tidak menyediakan API publik saldo; gunakan snapshot manual di halaman Usage.",
        noteEn: descriptor.supportsLiveBalanceApi
          ? "Refresh balance to query live Kiosapi.id balance."
          : "KiosAPI.com does not expose a public balance API; record manual snapshot on Usage page.",
      },
      models: descriptor.models,
    });
  }
  return out;
}

/**
 * Loads ONLY configured video providers with real server-side balance snapshot / live balance
 * and optional free `GET /v1/models` connection verification ($0.00).
 * Never exposes API keys or unconfigured/fake providers.
 */
export async function listConfiguredVideoProviders(
  ownerId: string,
  options: {
    verifyConnections?: boolean;
    includeBalances?: boolean;
    env?: Record<string, string | undefined>;
  } = {}
): Promise<ConfiguredVideoProviderOption[]> {
  const env = options.env ?? process.env;
  const baseOptions = getConfiguredVideoProviderOptionsSync(env);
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

  const enriched = await Promise.all(
    baseOptions.map(async (opt): Promise<ConfiguredVideoProviderOption> => {
      let balance: ProviderBalanceOptionSummary = opt.balance;
      if (balanceSnap) {
        if (opt.id === "kiosapi") {
          const kb = balanceSnap.kiosapi;
          balance = {
            available: kb.manualBalanceUsd,
            currency: "USD",
            status: kb.truthStatus,
            capturedAt: kb.lastManualUpdatedAt,
            noteId:
              kb.manualBalanceUsd !== null
                ? `Snapshot manual owner: $${kb.manualBalanceUsd.toFixed(2)} USD.`
                : "Saldo KiosAPI.com tidak tersedia melalui API publik terverifikasi.",
            noteEn:
              kb.manualBalanceUsd !== null
                ? `Manual owner snapshot: $${kb.manualBalanceUsd.toFixed(2)} USD.`
                : "KiosAPI.com balance is unavailable via public API.",
          };
        } else if (opt.id === "kiosapi_id") {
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
      }

      let connectionStatus = opt.connectionStatus;
      let connectionMessage = opt.connectionMessage;
      if (options.verifyConnections) {
        const entry = REGISTRY_ENTRIES.get(opt.id);
        if (entry) {
          try {
            const check = await entry.verifyConnection();
            connectionStatus = check.ok ? "verified" : "degraded";
            connectionMessage = check.message;
          } catch (err) {
            connectionStatus = "error";
            connectionMessage =
              err instanceof Error ? err.message : "Gagal memeriksa koneksi provider.";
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

  return enriched;
}

/**
 * Authoritative server-side guard re-validating provider, credentials, model compatibility,
 * resolution, aspect ratio, and clip duration before any production run or video job executes.
 */
export function assertValidConfiguredVideoSelection(params: {
  provider: string;
  modelId: string;
  generationResolution?: VideoGenerationResolution;
  aspectRatio?: string;
  clipDurationSeconds?: number;
  requireConfiguredCredentials?: boolean;
  env?: Record<string, string | undefined>;
}): {
  provider: VideoProviderId;
  modelId: string;
  compositeId: string;
  currency: "USD" | "IDR";
  modelSpec: VideoModelDescriptor;
} {
  const shape = validateManualVideoSelectionShape({
    provider: params.provider,
    modelId: params.modelId,
    generationResolution: params.generationResolution,
    aspectRatio: params.aspectRatio,
    clipDurationSeconds: params.clipDurationSeconds,
  });

  if (!shape.valid || !shape.provider || !shape.model) {
    throw new ProviderError({
      provider: params.provider === "kiosapi_id" ? "kiosapi_id" : "kiosapi",
      code: "VALIDATION_ERROR",
      retryable: false,
      responseOrigin: "shaa_validation",
      message: shape.errors.join(" "),
    });
  }

  if (params.requireConfiguredCredentials !== false) {
    const configured = isVideoProviderConfigured(shape.provider.id, params.env);
    if (!configured) {
      const envVarName = shape.provider.id === "kiosapi" ? "MINIMAX_API_KEY" : "KIOS_ID_API_KEY";
      throw new ProviderError({
        provider: shape.provider.id,
        code: "CONFIG_ERROR",
        retryable: false,
        responseOrigin: "shaa_validation",
        message: `Provider video ${shape.provider.displayName} belum dikonfigurasi di server (${envVarName} tidak tersedia). Pilih provider yang sudah terkonfigurasi atau tambahkan kredensial di server.`,
      });
    }
  }

  const exactModel = getVideoModelDescriptor(shape.provider.id, shape.model.modelId)!;
  return {
    provider: shape.provider.id,
    modelId: exactModel.modelId,
    compositeId: exactModel.compositeId,
    currency: exactModel.currency,
    modelSpec: exactModel,
  };
}
