import {
  AlertTriangle,
  CheckCircle2,
  Database,
  HardDrive,
  KeyRound,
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
import { ProviderBalanceMonitorCard } from "@/components/ProviderBalanceMonitorCard";
import { ProviderVerificationCard } from "@/components/ProviderVerificationCard";
import { SettingsClientPanel } from "@/components/SettingsClientPanel";
import { VideoProviderRouterCard } from "@/components/VideoProviderRouterCard";
import { loadProviderBalanceMonitorSnapshot } from "@/lib/billing";
import { loadVideoProviderDashboardSnapshot } from "@/lib/video/video-repository";

export default async function SettingsPage() {
  const owner = await requireOwnerSession();
  const [settings, mascots, infra, videoRouterSnapshot, balanceSnapshot] =
    await Promise.all([
      getOwnerStudioSettings(owner.id),
      getOfficialMascotsWithReferences(owner.id),
      checkSupabaseInfrastructure(),
      loadVideoProviderDashboardSnapshot(owner.id),
      loadProviderBalanceMonitorSnapshot(owner.id),
    ]);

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
      <ProviderBalanceMonitorCard lang={lang} initialSnapshot={balanceSnapshot} />

      {/* Phase 3 Dual Video Provider Router Management (KiosAPI.com Primary + Kiosapi.id Fallback) */}
      <VideoProviderRouterCard lang={lang} initialSnapshot={videoRouterSnapshot} />

      {/* Live Non-Billed AI Provider & Model ID Verification */}
      <ProviderVerificationCard
        lang={lang}
        audioCapabilities={getAudioCapabilityStatus()}
      />

      {/* 7 Environment Variables & Verified Backend Endpoints */}
      <section className="studio-card rounded-2xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 rounded-xl bg-[#E11D48]/15 border border-[#E11D48]/35 flex items-center justify-center text-[#E11D48] shrink-0">
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">{t.settings.configTitle}</h2>
              <p className="text-xs text-gray-400 mt-0.5">{t.settings.configDesc}</p>
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border self-start ${
              envStatus.allReady
                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                : "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35"
            }`}
          >
            {envStatus.allReady ? (
              <CheckCircle2 className="h-3.5 w-3.5" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5" />
            )}
            <span>{envStatus.allReady ? t.common.ready : t.common.attention}</span>
          </span>
        </div>

        <div className="rounded-xl bg-[#090A0F] border border-white/8 px-4 py-3 text-xs text-gray-300 font-mono">
          {t.settings.endpointsNote}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/10 text-gray-400">
                <th className="py-2.5 pr-4 font-semibold">Variable</th>
                <th className="py-2.5 px-4 font-semibold">Group</th>
                <th className="py-2.5 px-4 font-semibold">Status</th>
                <th className="py-2.5 pl-4 font-semibold">Safe Preview</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/6">
              {envStatus.items.map((item) => (
                <tr key={item.key}>
                  <td className="py-3 pr-4 font-mono text-white font-medium">
                    {item.key}
                  </td>
                  <td className="py-3 px-4 uppercase text-[11px] text-gray-400">
                    {item.group}
                  </td>
                  <td className="py-3 px-4">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                        item.configured && item.valid
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-rose-500/15 text-rose-300"
                      }`}
                    >
                      {item.configured && item.valid
                        ? item.isSecret
                          ? "Configured, not verified"
                          : t.common.ready
                        : "Not configured"}
                    </span>
                  </td>
                  <td className="py-3 pl-4 font-mono text-gray-400">
                    {item.isSecret
                      ? item.configured
                        ? "•••••••• (Server-side secret)"
                        : "—"
                      : item.safePreview ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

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
