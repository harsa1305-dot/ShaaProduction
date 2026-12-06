import { Coins, Receipt } from "lucide-react";
import { ProviderBalanceMonitorCard } from "@/components/ProviderBalanceMonitorCard";
import { VideoProviderRouterCard } from "@/components/VideoProviderRouterCard";
import { loadProviderBalanceMonitorSnapshot } from "@/lib/billing";
import { getServerI18n } from "@/lib/i18n/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  getOwnerStudioSettings,
  requireOwnerSession,
} from "@/lib/supabase/studio-service";
import { loadVideoProviderDashboardSnapshot } from "@/lib/video/video-repository";

type CostTotals = {
  video: number;
  voice: number;
  music: number;
  sfx: number;
  processing: number;
  total: number;
};

async function loadActualCostTotals(ownerId: string): Promise<CostTotals> {
  const empty: CostTotals = {
    video: 0,
    voice: 0,
    music: 0,
    sfx: 0,
    processing: 0,
    total: 0,
  };

  const supabase = await createSupabaseServerClient();
  if (!supabase) return empty;

  const { data, error } = await supabase
    .from("cost_records")
    .select("category, record_type, total_cost_usd")
    .eq("user_id", ownerId)
    .eq("currency", "USD")
    .in("record_type", ["actual", "refund"]);

  if (error) return empty;

  for (const row of data ?? []) {
    const sign = row.record_type === "refund" ? -1 : 1;
    const amount = Number(row.total_cost_usd ?? 0) * sign;

    switch (row.category) {
      case "video_generation":
        empty.video += amount;
        break;
      case "voice_generation":
        empty.voice += amount;
        break;
      case "music":
        empty.music += amount;
        break;
      case "sfx":
        empty.sfx += amount;
        break;
      default:
        empty.processing += amount;
        break;
    }
    empty.total += amount;
  }

  return {
    video: Math.max(0, empty.video),
    voice: Math.max(0, empty.voice),
    music: Math.max(0, empty.music),
    sfx: Math.max(0, empty.sfx),
    processing: Math.max(0, empty.processing),
    total: Math.max(0, empty.total),
  };
}

function formatUsd(value: number): string {
  return `$${value.toFixed(4)}`;
}

export default async function UsageAndCostPage() {
  const owner = await requireOwnerSession();
  const [settings, costs, videoRouterSnapshot, balanceSnapshot] = await Promise.all([
    getOwnerStudioSettings(owner.id),
    loadActualCostTotals(owner.id),
    loadVideoProviderDashboardSnapshot(owner.id),
    loadProviderBalanceMonitorSnapshot(owner.id),
  ]);
  const { lang, t } = await getServerI18n(settings.uiLanguage);

  const cards = [
    { label: t.usage.cards.videoCost, value: costs.video, highlight: false },
    { label: t.usage.cards.voiceCost, value: costs.voice, highlight: false },
    { label: t.usage.cards.musicCost, value: costs.music, highlight: false },
    { label: t.usage.cards.sfxCost, value: costs.sfx, highlight: false },
    { label: t.usage.cards.processingCost, value: costs.processing, highlight: false },
    { label: t.usage.cards.totalCost, value: costs.total, highlight: true },
  ];

  return (
    <div className="space-y-8">
      <header className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#F59E0B]">
          Cost Ledger · {t.brand.name}
        </p>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
          {t.usage.title}
        </h1>
        <p className="text-sm text-gray-400 max-w-3xl">{t.usage.subtitle}</p>
      </header>

      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {cards.map((card) => (
          <div
            key={card.label}
            className={`studio-card rounded-2xl p-5 space-y-2 ${
              card.highlight ? "border-[#E11D48]/45" : ""
            }`}
          >
            <div className="flex items-center justify-between text-xs text-gray-400">
              <span>{card.label}</span>
              <Coins
                className={`h-4 w-4 ${
                  card.highlight ? "text-[#E11D48]" : "text-[#F59E0B]"
                }`}
              />
            </div>
            <p className="text-2xl font-extrabold font-mono text-white">
              {formatUsd(card.value)}
            </p>
          </div>
        ))}
      </section>

      {/* Provider Balance & Budget Monitor (Live Kiosapi.id IDR + Manual USD Snapshots) */}
      <ProviderBalanceMonitorCard lang={lang} initialSnapshot={balanceSnapshot} />

      {/* Phase 3 Dual Video Provider Status & Separated USD / IDR Cost Overview */}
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
