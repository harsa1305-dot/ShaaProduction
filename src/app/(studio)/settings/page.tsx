import {
  Database,
  HardDrive,
  ShieldCheck,
} from "lucide-react";
import { getStudioConfigStatus } from "@/lib/env";
import { getServerI18n } from "@/lib/i18n/server";
import { getAudioCapabilityStatus } from "@/lib/providers";
import {
  checkSupabaseInfrastructure,
  EXPECTED_STORAGE_BUCKETS,
  getOfficialMascotsWithReferences,
  getOwnerStudioSettings,
  requireOwnerSession,
} from "@/lib/supabase/studio-service";
import { ProviderBalanceMonitorLazy } from "@/components/ProviderBalanceMonitorLazy";
import { ProviderIntelligenceCenter } from "@/components/ProviderIntelligenceCenter";
import { SettingsClientPanel } from "@/components/SettingsClientPanel";
import { SettingsVerificationSection } from "@/components/SettingsVerificationSection";
import { VideoProviderRouterCard } from "@/components/VideoProviderRouterCard";
import { loadProviderBalanceMonitorSnapshot } from "@/lib/billing";
import { loadOwnerProviderSelection } from "@/lib/providers/owner-selection-repository";
import { buildClientSafeDefaultSelection } from "@/lib/providers/owner-selection-types";
import { safeStudioLoad } from "@/lib/studio/safe-loader";
import { loadVideoProviderDashboardSnapshot } from "@/lib/video/video-repository";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const owner = await requireOwnerSession();
  const [
    settings,
    mascots,
    infra,
    videoRouterSnapshot,
    balanceSnapshot,
    providerSelectionRes,
  ] = await Promise.all([
    getOwnerStudioSettings(owner.id),
    getOfficialMascotsWithReferences(owner.id),
    checkSupabaseInfrastructure(),
    loadVideoProviderDashboardSnapshot(owner.id),
    loadProviderBalanceMonitorSnapshot(owner.id),
    safeStudioLoad(
      "owner_provider_selection",
      () => loadOwnerProviderSelection(owner.id),
      buildClientSafeDefaultSelection(owner.id, "kiosapi", "kiosapi_id")
    ),
  ]);
  const providerSelection = providerSelectionRes.data;

  const { lang, t } = await getServerI18n(
    infra.schemaMigrated ? settings.uiLanguage : undefined
  );
  const envStatus = getStudioConfigStatus();

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <header className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#F59E0B]">
          {t.brand.name}
        </p>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
          {t.settings.title}
        </h1>
        <p className="text-sm text-gray-400 max-w-3xl">{t.settings.subtitle}</p>
      </header>

      {/* Interactive Bilingual UI, Studio Defaults, and Mascot Reference Upload */}
      <SettingsClientPanel
        dict={t}
        lang={lang}
        settings={settings}
        mascots={mascots}
        schemaMigrated={infra.schemaMigrated}
      />

      {/* Provider Balance & Budget Monitor (Live Kiosapi.id IDR + Manual USD Snapshots) */}
      <ProviderBalanceMonitorLazy lang={lang} initialSnapshot={balanceSnapshot} />

      {/* Provider Intelligence Center, Dynamic Model Catalog & Owner-Controlled Selection */}
      <ProviderIntelligenceCenter lang={lang} initialSelection={providerSelection} />

      {/* Video Provider Selection Telemetry & Separated USD / IDR Costs */}
      <VideoProviderRouterCard lang={lang} initialSnapshot={videoRouterSnapshot} />

      {/* Unified One-Click Provider Verification & Synchronized Environment Variables Table */}
      <SettingsVerificationSection
        lang={lang}
        initialEnvStatus={envStatus}
        audioCapabilities={getAudioCapabilityStatus()}
        configTitle={t.settings.configTitle}
        configDesc={t.settings.configDesc}
        endpointsNote={t.settings.endpointsNote}
      />

      {/* Live Supabase Database, Storage & Owner Account Security */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="studio-card rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center text-emerald-400">
              <Database className="h-4 w-4" />
            </div>
            <h2 className="text-base font-bold text-white">{t.settings.dbHealthTitle}</h2>
          </div>

          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between rounded-xl bg-[#090A0F] border border-white/8 px-4 py-3">
              <span className="text-gray-300">PostgreSQL Schema (20 Tables + RLS)</span>
              <span
                className={`font-semibold ${
                  infra.schemaMigrated ? "text-emerald-400" : "text-[#F59E0B]"
                }`}
              >
                {infra.schemaMigrated ? t.common.ready : t.common.attention}
              </span>
            </div>

            <div className="rounded-xl bg-[#090A0F] border border-white/8 px-4 py-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-gray-300 inline-flex items-center gap-1.5">
                  <HardDrive className="h-3.5 w-3.5 text-gray-400" />
                  Private Storage Buckets (6)
                </span>
                <span
                  className={`font-semibold ${
                    infra.storageReady ? "text-emerald-400" : "text-[#F59E0B]"
                  }`}
                >
                  {infra.existingBuckets.filter((b) =>
                    (EXPECTED_STORAGE_BUCKETS as readonly string[]).includes(b)
                  ).length}
                  /{EXPECTED_STORAGE_BUCKETS.length}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {EXPECTED_STORAGE_BUCKETS.map((bucket) => {
                  const ok = infra.existingBuckets.includes(bucket);
                  return (
                    <span
                      key={bucket}
                      className={`px-2 py-0.5 rounded-md font-mono text-[11px] border ${
                        ok
                          ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/30"
                          : "bg-white/[0.03] text-gray-400 border-white/10"
                      }`}
                    >
                      {bucket}
                    </span>
                  );
                })}
              </div>
            </div>

            {!infra.schemaMigrated && (
              <p className="text-[11px] text-[#FBBF24] leading-relaxed">
                {t.dashboard.migrationHint}
              </p>
            )}
          </div>
        </section>

        <section className="studio-card rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-xl bg-[#F59E0B]/15 border border-[#F59E0B]/35 flex items-center justify-center text-[#F59E0B]">
              <ShieldCheck className="h-4 w-4" />
            </div>
            <h2 className="text-base font-bold text-white">
              {t.settings.ownerAccountTitle}
            </h2>
          </div>

          <p className="text-xs text-gray-400 leading-relaxed">
            {t.settings.ownerAccountDesc}
          </p>

          <div className="rounded-xl bg-[#090A0F] border border-white/8 p-4 space-y-2 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-gray-400">Owner Email</span>
              <span className="text-white font-medium">{owner.email}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-gray-400">Access Mode</span>
              <span className="text-emerald-400 font-semibold">Single Owner Only</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-gray-400">Public Signup</span>
              <span className="text-gray-300">Disabled</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-gray-400">Database Isolation</span>
              <span className="text-emerald-400 font-semibold">Supabase RLS Enforced</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
