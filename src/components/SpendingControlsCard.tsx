"use client";

import { CheckCircle2, ExternalLink, Infinity as InfinityIcon, ShieldAlert, Wallet } from "lucide-react";
import type { PaymentReadinessReport } from "@/lib/billing/payment-readiness";
import type { SpendingControlConfig } from "@/lib/billing/spending-controls";
import type { UiLanguage } from "@/lib/i18n/types";

interface SpendingControlsCardProps {
  lang: UiLanguage;
  initialControls: SpendingControlConfig;
  paymentReadiness: PaymentReadinessReport;
}

export function SpendingControlsCard({
  lang,
  paymentReadiness,
}: SpendingControlsCardProps) {
  const isId = lang === "id";

  const retainedSafeguards = isId
    ? [
        "Pencatatan biaya aktual (cost_records) terpisah USD & IDR tetap aktif penuh",
        "Estimasi biaya pra-produksi & riwayat biaya tetap ditampilkan akurat",
        "Provider billing ID & rekonsiliasi tagihan tetap tersimpan",
        "Idempotency, pencegahan duplikasi job, proteksi retry, & preservasi aset selesai tetap aktif",
        "Autentikasi single-owner & otorisasi server-only tetap wajib",
      ]
    : [
        "Actual cost tracking (cost_records) with strict USD & IDR separation remains active",
        "Pre-production cost estimates and lifetime cost history remain visible",
        "Provider billing IDs and billing reconciliation remain intact",
        "Idempotency, duplicate-job prevention, retry protection, and completed-asset preservation remain active",
        "Single-owner authentication and server-only authorization remain enforced",
      ];

  return (
    <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Unlimited Single-Owner Spending Policy */}
      <div className="studio-card rounded-2xl p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <InfinityIcon className="h-4 w-4 text-emerald-400" />
              <h2 className="text-base font-bold text-white">
                {isId
                  ? "Kebijakan Belanja Owner — Tanpa Batas (Uncapped)"
                  : "Owner Spending Policy — Unlimited (Uncapped)"}
              </h2>
            </div>
            <p className="text-xs text-gray-400 leading-relaxed">
              {isId
                ? "Batas pengeluaran per-job, batas bulanan, ambang peringatan, dan hard-stop spending cap telah dihapus atas persetujuan owner. Pemilik bertanggung jawab langsung atas saldo pada portal provider."
                : "Per-job caps, monthly caps, spending warning thresholds, and spending hard-stops have been removed by owner approval. The owner manages provider balances directly."}
            </p>
          </div>
          <div className="flex flex-col items-end gap-1 shrink-0">
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-500/12 text-emerald-300 border border-emerald-500/30">
              UNLIMITED OWNER
            </span>
            <span className="px-2 py-0.5 rounded-full text-[9px] font-mono font-semibold bg-sky-500/12 text-sky-300 border border-sky-500/30">
              {isId ? "COST TRACKING AKTIF" : "COST TRACKING ACTIVE"}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3.5 space-y-1">
            <span className="text-[10px] text-gray-400 uppercase tracking-wide block">
              USD (KiosAPI.com / Sumopod)
            </span>
            <p className="font-mono font-bold text-emerald-300">
              {isId ? "Tanpa Batas" : "Unlimited"}
            </p>
            <p className="text-[10px] text-gray-500">
              {isId ? "Per-job & bulanan tidak dibatasi" : "No per-job or monthly cap"}
            </p>
          </div>
          <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3.5 space-y-1">
            <span className="text-[10px] text-gray-400 uppercase tracking-wide block">
              IDR (Kiosapi.id)
            </span>
            <p className="font-mono font-bold text-emerald-300">
              {isId ? "Tanpa Batas" : "Unlimited"}
            </p>
            <p className="text-[10px] text-gray-500">
              {isId ? "Per-job & bulanan tidak dibatasi" : "No per-job or monthly cap"}
            </p>
          </div>
        </div>

        <div className="rounded-xl bg-[#090A0F] border border-emerald-500/25 p-3.5 space-y-2 text-[11px]">
          <p className="font-semibold text-emerald-300 flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>
              {isId
                ? "Pengaman Produksi & Audit Biaya yang Tetap Aktif"
                : "Production Safeguards & Cost Auditing Retained"}
            </span>
          </p>
          <ul className="space-y-1 text-gray-300">
            {retainedSafeguards.map((line) => (
              <li key={line} className="leading-relaxed">
                • {line}
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* Honest Single-Owner Official Provider Portals (Zero Payment Gateway / Zero Multi-User SaaS) */}
      <div className="studio-card rounded-2xl p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Wallet className="h-4 w-4 text-[#F59E0B]" />
              <h2 className="text-base font-bold text-white">
                {isId
                  ? "Portal Saldo Resmi Provider (Single-Owner)"
                  : "Official Provider Balance Portals (Single-Owner)"}
              </h2>
            </div>
            <p className="text-xs text-gray-400 leading-relaxed">
              {isId ? paymentReadiness.summaryId : paymentReadiness.summaryEn}
            </p>
          </div>
          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-white/[0.06] text-gray-300 border border-white/12 shrink-0">
            SINGLE-OWNER ONLY
          </span>
        </div>

        <div className="space-y-2.5 text-xs">
          {paymentReadiness.providerTopUpChannels.map((ch) => (
            <div
              key={ch.providerId}
              className="rounded-xl bg-[#090A0F] border border-white/8 p-3.5 space-y-1"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-white">
                  {ch.displayName}{" "}
                  <span className="font-mono text-[11px] text-[#FBBF24]">({ch.currency})</span>
                </span>
                <a
                  href={ch.portalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-[#FBBF24] hover:underline"
                >
                  <span>{isId ? "Portal Resmi" : "Official Portal"}</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
              <p className="text-[11px] text-gray-400 leading-relaxed">
                {ch.topUpMethodSummary}
              </p>
            </div>
          ))}
        </div>

        <div className="rounded-xl bg-[#090A0F] border border-[#F59E0B]/25 p-3.5 space-y-1.5 text-[11px]">
          <p className="font-semibold text-[#FBBF24] flex items-center gap-1.5">
            <ShieldAlert className="h-3.5 w-3.5" />
            <span>
              {isId
                ? "Batasan Arsitektur Billing (Private Studio)"
                : "Billing Architecture Boundaries (Private Studio)"}
            </span>
          </p>
          {paymentReadiness.billingBoundaryChecks.map((item) => (
            <p key={item.key} className="text-gray-400">
              • {isId ? item.labelId : item.labelEn} —{" "}
              <span className="font-mono text-gray-200">{item.status}</span>
            </p>
          ))}
        </div>
      </div>
    </section>
  );
}
