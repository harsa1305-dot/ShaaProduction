"use client";

import { useState } from "react";
import { ExternalLink, ShieldAlert, ShieldCheck, Sliders, Wallet } from "lucide-react";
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
  initialControls,
  paymentReadiness,
}: SpendingControlsCardProps) {
  const isId = lang === "id";
  const [controls, setControls] = useState<SpendingControlConfig>(initialControls);
  const [perJobCapUsd, setPerJobCapUsd] = useState(String(initialControls.perJobCapUsd));
  const [monthlyCapUsd, setMonthlyCapUsd] = useState(String(initialControls.monthlyCapUsd));
  const [perJobCapIdr, setPerJobCapIdr] = useState(String(initialControls.perJobCapIdr));
  const [monthlyCapIdr, setMonthlyCapIdr] = useState(String(initialControls.monthlyCapIdr));
  const [warningPct, setWarningPct] = useState(String(initialControls.warningThresholdPct));
  const [hardStopEnabled, setHardStopEnabled] = useState(initialControls.hardStopEnabled);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/billing/spending-controls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          perJobCapUsd: Number(perJobCapUsd),
          monthlyCapUsd: Number(monthlyCapUsd),
          perJobCapIdr: Number(perJobCapIdr),
          monthlyCapIdr: Number(monthlyCapIdr),
          warningThresholdPct: Number(warningPct),
          hardStopEnabled,
        }),
      });
      const data = (await res.json()) as {
        controls?: SpendingControlConfig;
        error?: string;
      };
      if (!res.ok || !data.controls) {
        setFeedback({
          kind: "err",
          text: data.error ?? (isId ? "Gagal menyimpan batas biaya." : "Failed to save spending limits."),
        });
      } else {
        setControls(data.controls);
        setFeedback({
          kind: "ok",
          text: isId
            ? "Batas biaya terpisah (USD & IDR) tersimpan persisten di Supabase (tetap berlaku pasca cold start/redeploy)."
            : "Separated USD & IDR spending guardrails persisted in Supabase (survives cold starts/redeploys).",
        });
      }
    } catch {
      setFeedback({
        kind: "err",
        text: isId ? "Kesalahan jaringan saat menyimpan batas biaya." : "Network error while saving spending limits.",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Spending Guardrails */}
      <form onSubmit={handleSave} className="studio-card rounded-2xl p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Sliders className="h-4 w-4 text-[#E11D48]" />
              <h2 className="text-base font-bold text-white">
                {isId
                  ? "Batas Belanja & Hard-Stop (USD vs IDR)"
                  : "Spending Guardrails & Hard-Stop (USD vs IDR)"}
              </h2>
            </div>
            <p className="text-xs text-gray-400">
              {isId
                ? "Batas USD (KiosAPI.com / Sumopod) dan IDR (Kiosapi.id) dikelola terpisah tanpa kurs fiktif."
                : "USD (KiosAPI.com / Sumopod) and IDR (Kiosapi.id) caps are enforced separately without invented FX."}
            </p>
          </div>
          <div className="flex flex-col items-end gap-1 shrink-0">
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-500/12 text-emerald-300 border border-emerald-500/30">
              {controls.hardStopEnabled ? "HARD STOP ON" : "WARN ONLY"}
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[9px] font-mono font-semibold border ${
                controls.persistenceStatus === "persisted"
                  ? "bg-sky-500/12 text-sky-300 border-sky-500/30"
                  : controls.persistenceStatus === "default"
                    ? "bg-white/[0.06] text-gray-300 border-white/12"
                    : "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40"
              }`}
            >
              {controls.persistenceStatus === "persisted"
                ? isId
                  ? "PERSISTEN · SUPABASE"
                  : "PERSISTED · SUPABASE"
                : controls.persistenceStatus === "default"
                  ? isId
                    ? "DEFAULT KETAT"
                    : "STRICT DEFAULTS"
                  : controls.persistenceStatus === "migration_required"
                    ? isId
                      ? "BUTUH MIGRASI 000011"
                      : "MIGRATION 000011 NEEDED"
                    : isId
                      ? "DB TIDAK TERSEDIA (FAIL-CLOSED)"
                      : "DB UNAVAILABLE (FAIL-CLOSED)"}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <label className="space-y-1">
            <span className="text-gray-300 font-semibold">Per-Job Cap (USD)</span>
            <input
              type="number"
              step="0.5"
              min="0.1"
              value={perJobCapUsd}
              onChange={(e) => setPerJobCapUsd(e.target.value)}
              className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3 py-2 text-white font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="text-gray-300 font-semibold">Monthly Cap (USD)</span>
            <input
              type="number"
              step="1"
              min="0.5"
              value={monthlyCapUsd}
              onChange={(e) => setMonthlyCapUsd(e.target.value)}
              className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3 py-2 text-white font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="text-gray-300 font-semibold">Per-Job Cap (IDR)</span>
            <input
              type="number"
              step="5000"
              min="1000"
              value={perJobCapIdr}
              onChange={(e) => setPerJobCapIdr(e.target.value)}
              className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3 py-2 text-white font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="text-gray-300 font-semibold">Monthly Cap (IDR)</span>
            <input
              type="number"
              step="25000"
              min="5000"
              value={monthlyCapIdr}
              onChange={(e) => setMonthlyCapIdr(e.target.value)}
              className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3 py-2 text-white font-mono"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs">
          <label className="flex items-center gap-2 text-gray-300">
            <span>{isId ? "Ambang Peringatan (%)" : "Warning Threshold (%)"}:</span>
            <input
              type="number"
              min="50"
              max="99"
              value={warningPct}
              onChange={(e) => setWarningPct(e.target.value)}
              className="w-20 rounded-lg bg-[#090A0F] border border-white/12 px-2.5 py-1 text-white font-mono"
            />
          </label>
          <label className="inline-flex items-center gap-2 text-gray-200 cursor-pointer">
            <input
              type="checkbox"
              checked={hardStopEnabled}
              onChange={(e) => setHardStopEnabled(e.target.checked)}
              className="rounded border-white/20 bg-[#090A0F] accent-[#E11D48]"
            />
            <span>{isId ? "Hentikan otomatis jika melampaui cap" : "Hard-stop when cap exceeded"}</span>
          </label>
        </div>

        {feedback && (
          <p
            role="status"
            className={`text-xs rounded-xl px-3 py-2 border ${
              feedback.kind === "ok"
                ? "bg-emerald-500/10 border-emerald-500/35 text-emerald-300"
                : "bg-rose-500/10 border-rose-500/35 text-rose-200"
            }`}
          >
            {feedback.text}
          </p>
        )}

        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 px-4 py-2 text-xs font-bold text-white cursor-pointer"
        >
          <ShieldCheck className="h-3.5 w-3.5" />
          <span>
            {saving
              ? isId
                ? "Menyimpan..."
                : "Saving..."
              : isId
                ? "Simpan Batas Belanja"
                : "Save Spending Guardrails"}
          </span>
        </button>
      </form>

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
