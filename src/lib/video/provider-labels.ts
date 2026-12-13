import type { UiLanguage } from "@/lib/i18n/types";
import type {
  MediaProviderStateRecord,
  MediaProviderStatus,
  VideoProviderId,
} from "./types";

/**
 * Standardized owner-controlled provider selection copy shared across `/create`,
 * `/review`, `/production`, `/usage`, and `/settings`.
 *
 * Architectural invariant:
 * - NO primary provider hierarchy.
 * - NO backup provider hierarchy.
 * - NO automatic fallback or automatic provider switching.
 * - Owner independently selects provider and model per modality.
 */
export const PROVIDER_ROUTING_EXPLANATION_ID =
  "Pemilihan provider dan model sepenuhnya dikendalikan oleh owner secara independen. Tidak ada primary/backup provider dan tidak ada automatic fallback atau perpindahan provider otomatis.";

export const PROVIDER_ROUTING_EXPLANATION_EN =
  "Provider and model selection is strictly owner-controlled and independent. There is no primary/backup hierarchy and no automatic fallback or automatic provider switching.";

export const PROVIDER_COST_SEPARATION_EXPLANATION_ID =
  "Biaya aktual hanya mengikuti provider yang memproses job. Kedua estimasi tidak dijumlahkan.";

export const PROVIDER_COST_SEPARATION_EXPLANATION_EN =
  "Actual cost follows only the provider that processes each job. Both estimates are alternative scenarios and are never summed.";

export interface DynamicVideoProviderLabels {
  activeProvider: VideoProviderId;
  status: MediaProviderStatus;
  /** Always false: automatic fallback is permanently disabled. */
  autoFallbackEnabled: false;
  /** Legacy field preserved for component type compatibility (true when owner selected `kiosapi_id`). */
  isFallbackActive: boolean;
  /** Canonical header tag for currently owner-selected provider. */
  activeHeading: string;
  activeDisplayName: string;
  activeCurrency: "USD" | "IDR";
  activeBadgeText: string;
  /** Neutral owner-selectable label for KiosAPI.com (no primary/backup hierarchy). */
  primaryRoleLabel: string;
  primaryStatusBadge: string;
  primaryDisplayName: "KiosAPI.com";
  /** Neutral owner-selectable label for Kiosapi.id (no primary/backup hierarchy). */
  secondaryRoleLabel: string;
  secondaryStatusBadge: string;
  secondaryDisplayName: "Kiosapi.id";
  /** Standard owner-controlled selection explanation copy. */
  routingExplanation: string;
  /** Standard non-summing scenario cost explanation copy. */
  costSeparationExplanation: string;
}

/**
 * Derives standardized owner-controlled provider labels strictly from persisted
 * `media_provider_state` without primary/backup hierarchy or automatic fallback copy.
 */
export function resolveVideoProviderLabels(
  state: Pick<MediaProviderStateRecord, "activeProvider" | "status">,
  lang: UiLanguage = "id"
): DynamicVideoProviderLabels {
  const isId = lang === "id";
  const isKiosApiIdSelected = state.activeProvider === "kiosapi_id";

  if (isKiosApiIdSelected) {
    return {
      activeProvider: "kiosapi_id",
      status: state.status,
      autoFallbackEnabled: false,
      isFallbackActive: true,
      activeHeading: isId ? "Provider Video Pilihan Owner" : "Owner-Selected Video Provider",
      activeDisplayName: "Kiosapi.id",
      activeCurrency: "IDR",
      activeBadgeText: isId
        ? "Dipilih Owner: Kiosapi.id (Tanpa Auto-Fallback)"
        : "Owner Selected: Kiosapi.id (No Auto-Fallback)",
      primaryRoleLabel: isId ? "Opsi Provider (USD)" : "Provider Option (USD)",
      primaryStatusBadge: isId ? "Tersedia untuk Dipilih" : "Available to Select",
      primaryDisplayName: "KiosAPI.com",
      secondaryRoleLabel: isId ? "Opsi Provider (IDR)" : "Provider Option (IDR)",
      secondaryStatusBadge: isId ? "Aktif Dipilih Owner" : "Active (Owner Selected)",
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
    autoFallbackEnabled: false,
    isFallbackActive: false,
    activeHeading: isId ? "Provider Video Pilihan Owner" : "Owner-Selected Video Provider",
    activeDisplayName: "KiosAPI.com",
    activeCurrency: "USD",
    activeBadgeText: isId
      ? "Dipilih Owner: KiosAPI.com (Tanpa Auto-Fallback)"
      : "Owner Selected: KiosAPI.com (No Auto-Fallback)",
    primaryRoleLabel: isId ? "Opsi Provider (USD)" : "Provider Option (USD)",
    primaryStatusBadge: isId ? "Aktif Dipilih Owner" : "Active (Owner Selected)",
    primaryDisplayName: "KiosAPI.com",
    secondaryRoleLabel: isId ? "Opsi Provider (IDR)" : "Provider Option (IDR)",
    secondaryStatusBadge: isId ? "Tersedia untuk Dipilih" : "Available to Select",
    secondaryDisplayName: "Kiosapi.id",
    routingExplanation: isId
      ? PROVIDER_ROUTING_EXPLANATION_ID
      : PROVIDER_ROUTING_EXPLANATION_EN,
    costSeparationExplanation: isId
      ? PROVIDER_COST_SEPARATION_EXPLANATION_ID
      : PROVIDER_COST_SEPARATION_EXPLANATION_EN,
  };
}
