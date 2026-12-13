import { PROVIDER_DASHBOARD_URLS } from "./balance-monitor";

export interface ProviderTopUpChannel {
  providerId: "kiosapi_id" | "kiosapi" | "sumopod";
  displayName: string;
  currency: "IDR" | "USD";
  role: string;
  portalUrl: string;
  topUpMethodSummary: string;
  liveBalanceApiSupported: boolean;
  requiresManualSnapshotAfterTopUp: boolean;
}

export interface PaymentReadinessReport {
  architectureModel: "private_single_owner_studio";
  /** Strictly false: SHAA Productions is NOT a multi-user SaaS with public checkout/subscriptions. */
  multiUserSaasCheckoutEnabled: false;
  /** Strictly false: SHAA Productions does NOT integrate any automated payment gateway or store checkout. */
  automatedPaymentGatewayActive: false;
  summaryId: string;
  summaryEn: string;
  providerTopUpChannels: ProviderTopUpChannel[];
  billingBoundaryChecks: Array<{
    key: string;
    labelId: string;
    labelEn: string;
    status: "enforced_in_architecture";
  }>;
}

/**
 * Honest single-owner provider billing boundary descriptor.
 * Keeps billing 100% single-owner with zero multi-user SaaS checkout and zero payment gateways.
 */
export function getOwnerPaymentReadinessReport(): PaymentReadinessReport {
  return {
    architectureModel: "private_single_owner_studio",
    multiUserSaasCheckoutEnabled: false,
    automatedPaymentGatewayActive: false,
    summaryId:
      "SHAA Productions adalah studio privat single-owner (bukan SaaS multi-user dan tidak memiliki payment gateway). Pengisian saldo dilakukan langsung oleh owner di portal resmi masing-masing provider, lalu dipantau secara jujur di Provider Balance Monitor.",
    summaryEn:
      "SHAA Productions is a private single-owner studio (not a multi-user SaaS and contains no payment gateway). Balance top-ups are performed directly by the owner in each official provider portal and tracked honestly in the Provider Balance Monitor.",
    providerTopUpChannels: [
      {
        providerId: "kiosapi_id",
        displayName: "Kiosapi.id",
        currency: "IDR",
        role: "Primary Voice Engine (Grok TTS · xai/grok-tts) & Fallback Video (MiniMax H3)",
        portalUrl: PROVIDER_DASHBOARD_URLS.kiosapi_id,
        topUpMethodSummary:
          "Portal resmi Kiosapi.id (IDR). Saldo terverifikasi otomatis lewat GET /v1/saldo (gratis Rp 0).",
        liveBalanceApiSupported: true,
        requiresManualSnapshotAfterTopUp: false,
      },
      {
        providerId: "kiosapi",
        displayName: "KiosAPI.com",
        currency: "USD",
        role: "Primary Video Provider (MiniMax H3)",
        portalUrl: PROVIDER_DASHBOARD_URLS.kiosapi,
        topUpMethodSummary:
          "Portal resmi KiosAPI.com (USD). Setelah top-up, perbarui Manual Balance Snapshot USD di menu Usage & Cost karena tidak tersedia API saldo publik.",
        liveBalanceApiSupported: false,
        requiresManualSnapshotAfterTopUp: true,
      },
      {
        providerId: "sumopod",
        displayName: "Sumopod",
        currency: "USD",
        role: "AI Brain (DeepSeek V4.1 Flash)",
        portalUrl: PROVIDER_DASHBOARD_URLS.sumopod,
        topUpMethodSummary:
          "Portal resmi Sumopod (USD). Catat AI Balance & Main Billing Credit secara terpisah di Manual Balance Snapshot setelah top-up.",
        liveBalanceApiSupported: false,
        requiresManualSnapshotAfterTopUp: true,
      },
    ],
    billingBoundaryChecks: [
      {
        key: "owner_only_isolation",
        labelId: "Autentikasi single-owner & isolasi server-only tanpa checkout publik atau multi-user",
        labelEn: "Single-owner auth & server-only isolation with zero public checkout or multi-user mode",
        status: "enforced_in_architecture",
      },
      {
        key: "idempotent_cost_ledger",
        labelId: "Buku besar biaya idempotent (billing_idempotency_key + pemisahan USD/IDR tanpa konversi kurs)",
        labelEn: "Idempotent cost ledger (billing_idempotency_key + strict USD/IDR separation)",
        status: "enforced_in_architecture",
      },
      {
        key: "no_external_payment_gateway",
        labelId: "Tanpa payment gateway / checkout pihak ketiga — seluruh top-up dilakukan langsung di portal resmi provider",
        labelEn: "No third-party payment gateway — all balance top-ups occur directly in official provider portals",
        status: "enforced_in_architecture",
      },
    ],
  };
}
