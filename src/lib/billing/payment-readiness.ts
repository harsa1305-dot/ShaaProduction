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
  /** Strictly false until owner explicitly approves a verified Indonesian payment gateway integration. */
  automatedPaymentGatewayActive: false;
  /** Strictly false: NEVER generates fake/mock QRIS payloads or fake settlement webhooks. */
  fakeQrisGenerated: false;
  summaryId: string;
  summaryEn: string;
  providerTopUpChannels: ProviderTopUpChannel[];
  qrisIntegrationReadinessChecklist: Array<{
    key: string;
    labelId: string;
    labelEn: string;
    status: "ready_in_architecture" | "requires_owner_approval";
  }>;
}

/**
 * Honest single-owner top-up & Indonesian IDR/QRIS readiness descriptor.
 * Keeps billing 100% single-owner with zero SaaS subscription bloat and zero fake QRIS codes.
 */
export function getOwnerPaymentReadinessReport(): PaymentReadinessReport {
  return {
    architectureModel: "private_single_owner_studio",
    multiUserSaasCheckoutEnabled: false,
    automatedPaymentGatewayActive: false,
    fakeQrisGenerated: false,
    summaryId:
      "SHAA Productions adalah studio privat single-owner (bukan SaaS publik). Top-up saldo dilakukan langsung oleh owner di portal resmi masing-masing provider (termasuk QRIS / transfer IDR di Kiosapi.id), lalu dipantau secara jujur di Provider Balance Monitor.",
    summaryEn:
      "SHAA Productions is a private single-owner studio (not a public SaaS). Balance top-ups are performed directly by the owner in each official provider portal (including IDR QRIS / bank transfer on Kiosapi.id), and tracked honestly in the Provider Balance Monitor.",
    providerTopUpChannels: [
      {
        providerId: "kiosapi_id",
        displayName: "Kiosapi.id",
        currency: "IDR",
        role: "Primary Voice Engine (MiniMax TTS) & Fallback Video (MiniMax H3)",
        portalUrl: PROVIDER_DASHBOARD_URLS.kiosapi_id,
        topUpMethodSummary:
          "Portal resmi Kiosapi.id (IDR — mendukung kanal top-up Indonesia / QRIS resmi dari Kiosapi.id). Saldo terverifikasi otomatis lewat GET /v1/saldo (gratis Rp 0).",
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
    qrisIntegrationReadinessChecklist: [
      {
        key: "owner_only_isolation",
        labelId: "Autentikasi single-owner & isolasi server-only tanpa checkout publik",
        labelEn: "Single-owner auth & server-only isolation with zero public checkout",
        status: "ready_in_architecture",
      },
      {
        key: "idempotent_cost_ledger",
        labelId: "Buku besar biaya idempotent (billing_idempotency_key + pemisahan USD/IDR)",
        labelEn: "Idempotent cost ledger (billing_idempotency_key + USD/IDR separation)",
        status: "ready_in_architecture",
      },
      {
        key: "owner_approval_for_gateway",
        labelId: "Persetujuan eksplisit owner + kredensial merchant QRIS terverifikasi (Midtrans/Xendit/BI-SNAP) + verifikasi tanda tangan HMAC webhook",
        labelEn: "Explicit owner approval + verified QRIS merchant credentials + HMAC webhook verification",
        status: "requires_owner_approval",
      },
    ],
  };
}
