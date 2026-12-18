import { AlertTriangle, Coins, Receipt } from "lucide-react";
import { ProviderBalanceMonitorLazy } from "@/components/ProviderBalanceMonitorLazy";
import { ProviderIntelligenceCenter } from "@/components/ProviderIntelligenceCenter";
import { SpendingControlsCard } from "@/components/SpendingControlsCard";
import { VideoProviderRouterCard } from "@/components/VideoProviderRouterCard";
import {
  getOwnerPaymentReadinessReport,
  loadOwnerSpendingControls,
  loadProviderBalanceMonitorSnapshot,
} from "@/lib/billing";
import { getServerI18n } from "@/lib/i18n/server";
import { loadOwnerProviderSelection } from "@/lib/providers/owner-selection-repository";
import { buildClientSafeDefaultSelection } from "@/lib/providers/owner-selection-types";
import { safeStudioLoad } from "@/lib/studio/safe-loader";
import {
  getOwnerStudioSettings,
  loadOwnerCostLedgerSummary,
  requireOwnerSession,
  summarizeUsdActualCostsByCategory,
} from "@/lib/supabase/studio-service";
import { loadVideoProviderDashboardSnapshot } from "@/lib/video/video-repository";

function formatUsd(value: number): string {
  return `$${value.toFixed(4)}`;
}

function formatRowScope(
  loaded: number,
  total: number | null,
  lang: "id" | "en"
): string {
  const locale = lang === "id" ? "id-ID" : "en-US";
  if (total !== null) {
    return lang === "id"
      ? `${loaded.toLocaleString(locale)} dari ${total.toLocaleString(locale)} baris`
      : `${loaded.toLocaleString(locale)} of ${total.toLocaleString(locale)} rows`;
  }
  return lang === "id"
    ? `${loaded.toLocaleString(locale)} baris (total tidak diketahui)`
    : `${loaded.toLocaleString(locale)} rows (total unknown)`;
}

export const dynamic = "force-dynamic";

export default async function UsageAndCostPage() {
  const owner = await requireOwnerSession();
  const [
    settings,
    ledgerSummary,
    videoRouterSnapshot,
    balanceSnapshot,
    spendingControls,
    providerSelectionRes,
  ] = await Promise.all([
    getOwnerStudioSettings(owner.id),
    loadOwnerCostLedgerSummary(owner.id),
    loadVideoProviderDashboardSnapshot(owner.id),
    loadProviderBalanceMonitorSnapshot(owner.id),
    loadOwnerSpendingControls(owner.id),
    safeStudioLoad(
      "owner_provider_selection",
      () => loadOwnerProviderSelection(owner.id),
      buildClientSafeDefaultSelection(owner.id, "kiosapi", "kiosapi_id")
    ),
  ]);
  const providerSelection = providerSelectionRes.data;
  const costs = summarizeUsdActualCostsByCategory(ledgerSummary);
  const paymentReadiness = getOwnerPaymentReadinessReport();
  const isPartial = costs.isTruncated || !costs.isComplete;
  const { lang, t } = await getServerI18n(settings.uiLanguage);
  const isId = lang === "id";
  const locale = isId ? "id-ID" : "en-US";
  const scopeText = formatRowScope(costs.loadedRowCount, costs.totalRowCount, lang);

  const cards = [
    { label: t.usage.cards.videoCost, value: costs.video, highlight: false },
    { label: t.usage.cards.voiceCost, value: costs.voice, highlight: false },
    { label: t.usage.cards.musicCost, value: costs.music, highlight: false },
    { label: t.usage.cards.sfxCost, value: costs.sfx, highlight: false },
    { label: t.usage.cards.processingCost, value: costs.processing, highlight: false },
    {
      label: isPartial
        ? `${t.usage.cards.totalCost} (${isId ? "Parsial" : "Partial"})`
        : t.usage.cards.totalCost,
      value: costs.total,
      highlight: true,
    },
  ];

  return (
    <div className="space-y-8">
      <header className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#F59E0B]">
            Cost Ledger · {t.brand.name}
          </p>
          {isPartial ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-[#F59E0B]/15 text-[#FBBF24] border border-[#F59E0B]/40">
              {isId ? `Parsial · ${scopeText}` : `Partial · ${scopeText}`}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-500/12 text-emerald-300 border border-emerald-500/30">
              {isId
                ? `Total Lifetime · ${costs.loadedRowCount.toLocaleString(locale)} baris`
                : `Lifetime Total · ${costs.loadedRowCount.toLocaleString(locale)} rows`}
            </span>
          )}
        </div>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
          {t.usage.title}
        </h1>
        <p className="text-sm text-gray-400 max-w-3xl">{t.usage.subtitle}</p>
      </header>

      {isPartial && (
        <div
          role="alert"
          className="rounded-2xl bg-[#F59E0B]/12 border border-[#F59E0B]/40 px-4 py-3 text-xs text-[#FBBF24] flex items-start gap-2.5"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            {isId
              ? `Parsial: hanya ${scopeText} cost_records yang berhasil dimuat. Angka di bawah BUKAN Total Lifetime penuh.`
              : `Partial summary: only ${scopeText} from cost_records were loaded. Figures below are NOT complete Lifetime totals.`}
          </p>
        </div>
      )}

      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {cards.map((card) => (
          <div
            key={card.label}
            className={`studio-card rounded-2xl p-5 space-y-2 ${
              card.highlight ? "border-[#E11D48]/45" : ""
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-xs text-gray-400">
              <span className="truncate">{card.label}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                {isPartial && !card.highlight && (
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-[#F59E0B]/15 text-[#FBBF24] border border-[#F59E0B]/35">
                    {isId ? "Parsial" : "Partial"}
                  </span>
                )}
                <Coins
                  className={`h-4 w-4 ${
                    card.highlight ? "text-[#E11D48]" : "text-[#F59E0B]"
                  }`}
                />
              </div>
            </div>
            <p className="text-2xl font-extrabold font-mono text-white">
              {formatUsd(card.value)}
            </p>
          </div>
        ))}
      </section>

      {/* Provider Balance & Budget Monitor (Live Kiosapi.id IDR + Manual USD Snapshots) */}
      <ProviderBalanceMonitorLazy lang={lang} initialSnapshot={balanceSnapshot} />

      {/* Spending Controls & Single-Owner Official Provider Portals */}
      <SpendingControlsCard
        lang={lang}
        initialControls={spendingControls}
        paymentReadiness={paymentReadiness}
      />

      {/* Provider Intelligence Center & Independent Selection */}
      <ProviderIntelligenceCenter lang={lang} initialSelection={providerSelection} />

      {/* Video Provider Selection Telemetry & Separated USD / IDR Cost Overview */}
      <VideoProviderRouterCard lang={lang} initialSnapshot={videoRouterSnapshot} />

      <section className="studio-card rounded-2xl p-6 space-y-3">
        <div className="flex items-center gap-2.5 text-sm font-bold text-[#F59E0B]">
          <Receipt className="h-4 w-4 text-[#E11D48]" />
          <span>{t.usage.verifiedRatesTitle}</span>
        </div>
        <p className="text-xs sm:text-sm text-gray-300 font-mono leading-relaxed">
          {t.usage.verifiedRatesNote}
        </p>
        <p className="text-xs text-gray-400 leading-relaxed pt-2 border-t border-white/8">
          {t.usage.phaseNoticeBody}
        </p>
      </section>
    </div>
  );
}
