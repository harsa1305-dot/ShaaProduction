import type { UiLanguage } from "@/lib/i18n/types";
import type {
  MediaProviderStateRecord,
  MediaProviderStatus,
  VideoProviderId,
} from "./types";

/**
 * Exact standardized routing explanation copy shared across `/create`, `/review`,
 * `/production`, `/usage`, and `/settings` (Section C).
 */
export const PROVIDER_ROUTING_EXPLANATION_ID =
  "KiosAPI.com digunakan terlebih dahulu. Jika provider utama secara resmi mengembalikan insufficient balance, job baru dialihkan ke Kiosapi.id.";

export const PROVIDER_ROUTING_EXPLANATION_EN =
  "KiosAPI.com is used first. Only if the primary provider officially returns insufficient balance are new jobs routed to Kiosapi.id.";

export const PROVIDER_COST_SEPARATION_EXPLANATION_ID =
  "Biaya aktual hanya mengikuti provider yang memproses job. Kedua estimasi tidak dijumlahkan.";

export const PROVIDER_COST_SEPARATION_EXPLANATION_EN =
  "Actual cost follows only the provider that processes each job. Both estimates are alternative scenarios and are never summed.";

export interface DynamicVideoProviderLabels {
  activeProvider: VideoProviderId;
  status: MediaProviderStatus;
  isFallbackActive: boolean;
  /** Canonical header tag for currently active provider. */
  activeHeading: string;
  activeDisplayName: string;
  activeCurrency: "USD" | "IDR";
  activeBadgeText: string;
  /** Role badge for KiosAPI.com (Primary). */
  primaryRoleLabel: string;
  primaryStatusBadge: string;
  primaryDisplayName: "KiosAPI.com";
  /** Role badge for Kiosapi.id (Secondary fallback). */
  secondaryRoleLabel: string;
  secondaryStatusBadge: string;
  secondaryDisplayName: "Kiosapi.id";
  /** Standard routing explanation copy. */
  routingExplanation: string;
  /** Standard non-summing scenario cost explanation copy. */
  costSeparationExplanation: string;
}

/**
 * Derives standardized dynamic provider routing labels strictly from persisted
 * `media_provider_state` — NEVER hardcodes an active provider in UI.
 */
export function resolveVideoProviderLabels(
  state: Pick<MediaProviderStateRecord, "activeProvider" | "status">,
  lang: UiLanguage = "id"
): DynamicVideoProviderLabels {
  const isId = lang === "id";
  const isFallbackActive =
    state.status === "fallback_active" || state.activeProvider === "kiosapi_id";

  if (isFallbackActive) {
    return {
      activeProvider: "kiosapi_id",
      status: state.status,
      isFallbackActive: true,
      activeHeading: isId ? "Provider Aktif Saat Ini" : "Currently Active Provider",
      activeDisplayName: "Kiosapi.id",
      activeCurrency: "IDR",
      activeBadgeText: isId
        ? "Provider Aktif Saat Ini: Kiosapi.id (Fallback)"
        : "Currently Active Provider: Kiosapi.id (Fallback)",
      primaryRoleLabel: isId ? "Provider Utama" : "Primary Provider",
      primaryStatusBadge: isId
        ? "Provider Utama (menunggu reaktivasi manual)"
        : "Primary Provider (awaiting manual reactivation)",
      primaryDisplayName: "KiosAPI.com",
      secondaryRoleLabel: isId ? "Provider Cadangan" : "Backup Provider",
      secondaryStatusBadge: isId
        ? "Provider Aktif Saat Ini"
        : "Currently Active Provider",
      secondaryDisplayName: "Kiosapi.id",
      routingExplanation: isId
        ? PROVIDER_ROUTING_EXPLANATION_ID
        : PROVIDER_ROUTING_EXPLANATION_EN,
      costSeparationExplanation: isId
        ? PROVIDER_COST_SEPARATION_EXPLANATION_ID
        : PROVIDER_COST_SEPARATION_EXPLANATION_EN,
    };
  }

  return {
    activeProvider: "kiosapi",
    status: state.status,
    isFallbackActive: false,
    activeHeading: isId ? "Provider Aktif Saat Ini" : "Currently Active Provider",
    activeDisplayName: "KiosAPI.com",
    activeCurrency: "USD",
    activeBadgeText: isId
      ? "Provider Utama Aktif: KiosAPI.com"
      : "Active Primary Provider: KiosAPI.com",
    primaryRoleLabel: isId ? "Provider Utama" : "Primary Provider",
    primaryStatusBadge: isId ? "Provider Utama Aktif" : "Active Primary Provider",
    primaryDisplayName: "KiosAPI.com",
    secondaryRoleLabel: isId ? "Provider Cadangan" : "Backup Provider",
    secondaryStatusBadge: isId ? "Provider Cadangan" : "Backup Provider",
    secondaryDisplayName: "Kiosapi.id",
    routingExplanation: isId
      ? PROVIDER_ROUTING_EXPLANATION_ID
      : PROVIDER_ROUTING_EXPLANATION_EN,
    costSeparationExplanation: isId
      ? PROVIDER_COST_SEPARATION_EXPLANATION_ID
      : PROVIDER_COST_SEPARATION_EXPLANATION_EN,
  };
}
