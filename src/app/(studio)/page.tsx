import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clapperboard,
  Film,
  Lock,
  PlaySquare,
  Settings,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { getStudioConfigStatus } from "@/lib/env";
import { getServerI18n } from "@/lib/i18n/server";
import { OFFICIAL_MASCOTS } from "@/lib/mascots/official-mascots";
import {
  getOfficialMascotsWithReferences,
  getOwnerStudioSettings,
  getStudioDashboardSummary,
  requireOwnerSession,
} from "@/lib/supabase/studio-service";
import { MascotShowcaseCard } from "@/components/MascotShowcaseCard";
import { loadOwnerProviderSelection } from "@/lib/providers/owner-selection-repository";
import { buildClientSafeDefaultSelection } from "@/lib/providers/owner-selection-types";
import { safeStudioLoad } from "@/lib/studio/safe-loader";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const owner = await requireOwnerSession();
  const [settings, summary, mascots, providerSelectionRes] = await Promise.all([
    getOwnerStudioSettings(owner.id),
    getStudioDashboardSummary(owner.id, { includeCostTotal: false }),
    getOfficialMascotsWithReferences(owner.id),
    safeStudioLoad(
      "owner_provider_selection",
      () => loadOwnerProviderSelection(owner.id),
      buildClientSafeDefaultSelection(owner.id, "kiosapi", "kiosapi_id")
    ),
  ]);
  const providerSelection = providerSelectionRes.data;

  const { lang, t } = await getServerI18n(
    summary.infra.schemaMigrated ? settings.uiLanguage : undefined
  );
  const envStatus = getStudioConfigStatus();

  const readinessChecks = [
    envStatus.supabaseReady,
    envStatus.deepseekReady,
    envStatus.minimaxReady,
    summary.infra.schemaMigrated,
    summary.infra.storageReady,
  ];
  const readinessPct = Math.round(
    (readinessChecks.filter(Boolean).length / readinessChecks.length) * 100
  );

  const stages = [
    { key: "s1", label: t.dashboard.stages.s1, href: "/create" },
    { key: "s2", label: t.dashboard.stages.s2, href: "/review" },
    { key: "s3", label: t.dashboard.stages.s3, href: "/review" },
    { key: "s4", label: t.dashboard.stages.s4, href: "/review" },
    { key: "s5", label: t.dashboard.stages.s5, href: "/production" },
    { key: "s6", label: t.dashboard.stages.s6, href: "/production" },
    { key: "s7", label: t.dashboard.stages.s7, href: "/production" },
  ];

  return (
    <div className="space-y-8">
      {/* Cinematic Hero Banner — zero-cost CSS radial gradient glow (no GPU blur-3xl) */}
      <section
        className="studio-card rounded-3xl p-6 sm:p-8 lg:p-10 relative overflow-hidden"
        style={{
          backgroundImage:
            "radial-gradient(circle at 92% 8%, rgba(225, 29, 72, 0.18), transparent 48%), radial-gradient(circle at 42% 105%, rgba(245, 158, 11, 0.10), transparent 50%)",
        }}
      >

        <div className="relative flex flex-col lg:flex-row lg:items-end lg:justify-between gap-6">
          <div className="space-y-3 max-w-2xl">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#E11D48]/15 border border-[#E11D48]/35 text-[11px] font-semibold uppercase tracking-[0.16em] text-rose-200">
              <Sparkles className="h-3.5 w-3.5 text-[#E11D48]" />
              <span>{t.common.phase1Active}</span>
            </div>

            <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-white">
              {t.dashboard.welcomeTitle}
            </h1>
            <p className="text-sm sm:text-base text-gray-300 leading-relaxed">
              {t.dashboard.welcomeSubtitle}
            </p>
          </div>

          <div className="flex flex-wrap gap-3 shrink-0">
            <Link
              href="/create"
              prefetch={false}
              className="inline-flex items-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-5 py-3 text-sm font-bold text-white shadow-lg shadow-[#E11D48]/30 transition-colors"
            >
              <Sparkles className="h-4 w-4" />
              <span>{t.dashboard.ctaCreate}</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/library"
              prefetch={false}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 px-5 py-3 text-sm font-semibold text-emerald-200 transition-colors"
            >
              <PlaySquare className="h-4 w-4 text-emerald-400" />
              <span>Video Library</span>
            </Link>
            <Link
              href="/settings"
              prefetch={false}
              className="inline-flex items-center gap-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/12 px-5 py-3 text-sm font-semibold text-white transition-colors"
            >
              <Settings className="h-4 w-4 text-[#F59E0B]" />
              <span>{t.dashboard.ctaSettings}</span>
            </Link>
          </div>
        </div>
      </section>

      {/* Active Multi-Provider Configuration */}
      <section className="studio-card rounded-2xl p-6 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-bold text-white">
            {lang === "id"
              ? "Konfigurasi Multi-Provider Aktif"
              : "Active Multi-Provider Configuration"}
          </h2>
          <Link
            href="/providers"
            prefetch={false}
            className="text-xs font-semibold text-[#F59E0B] hover:text-[#FBBF24] transition-colors"
          >
            Provider Center →
          </Link>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          {[
            {
              label: "Audio / TTS",
              id: providerSelection.ttsCompositeId,
              status: providerSelection.ttsVerificationStatus,
            },
            {
              label: "Video Generation",
              id: providerSelection.videoCompositeId,
              status: providerSelection.videoVerificationStatus,
            },
            {
              label: "Voice Cloning",
              id: providerSelection.voiceCloningProvider
                ? `${providerSelection.voiceCloningProvider}:${providerSelection.voiceCloningModel ?? "—"}`
                : "—",
              status: providerSelection.voiceCloningVerificationStatus ?? "documentation_pending",
            },
          ].map((row) => (
            <div
              key={row.label}
              className="rounded-xl bg-[#090A0F] border border-white/8 p-4 space-y-1.5"
            >
              <p className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">
                {row.label}
              </p>
              <p className="font-mono text-white break-all">{row.id}</p>
              <span
                className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                  row.status === "verified"
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                    : "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35"
                }`}
              >
                {row.status}
              </span>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-gray-400">
          {lang === "id"
            ? "Audio dan Video dipilih independen. Tanpa provider utama/cadangan dan tanpa perpindahan otomatis."
            : "Audio and Video are chosen independently. No primary/backup hierarchy and no automatic switching."}
        </p>
      </section>

      {/* Studio KPI Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="studio-card rounded-2xl p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-gray-400">
            <span>{t.dashboard.stats.activeSeries}</span>
            <Clapperboard className="h-4 w-4 text-[#E11D48]" />
          </div>
          <p className="text-lg font-bold text-white truncate">
            {summary.activeSeriesTitle ?? t.common.none}
          </p>
          <p className="text-[11px] text-gray-400">
            {summary.activeSeriesProgress
              ? `${summary.activeSeriesPlatform?.toUpperCase()} · Ep ${summary.activeSeriesProgress}`
              : "1 active series policy"}
          </p>
        </div>

        <div className="studio-card rounded-2xl p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-gray-400">
            <span>{t.dashboard.stats.activeProjects}</span>
            <Film className="h-4 w-4 text-[#F59E0B]" />
          </div>
          <p className="text-2xl font-extrabold text-white">
            {summary.activeProjectsCount}
          </p>
          <div className="flex items-center justify-between gap-2 text-[11px] text-gray-400">
            <span>
              {lang === "id"
                ? `Selesai: ${summary.completedProjectsCount} · Video Final: ${summary.finalVideosCount}`
                : `Completed: ${summary.completedProjectsCount} · Final Videos: ${summary.finalVideosCount}`}
            </span>
            <Link
              href="/library"
              prefetch={false}
              className="text-emerald-400 hover:text-emerald-300 font-semibold shrink-0"
            >
              {lang === "id" ? "Video Library →" : "Video Library →"}
            </Link>
          </div>
        </div>

        <div className="studio-card rounded-2xl p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-gray-400">
            <span>{t.dashboard.stats.mascotsLocked}</span>
            <Lock className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="text-2xl font-extrabold text-white">
            {summary.lockedMascotsCount} / 3
          </p>
          <p className="text-[11px] text-gray-400">Neoz · Vara · Yuji</p>
        </div>

        <div className="studio-card rounded-2xl p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-gray-400">
            <span>{t.dashboard.stats.systemReadiness}</span>
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="text-2xl font-extrabold text-white">{readinessPct}%</p>
          <p className="text-[11px] text-gray-400">
            Supabase · DeepSeek · MiniMax H3
          </p>
        </div>
      </section>

      {/* Infrastructure & Migration Status */}
      <section className="studio-card rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-bold text-white">
            {t.dashboard.readinessTitle}
          </h2>
          <Link
            href="/settings"
            prefetch={false}
            className="text-xs font-semibold text-[#F59E0B] hover:text-[#FBBF24] transition-colors"
          >
            {t.nav.settings} →
          </Link>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="rounded-xl bg-[#090A0F] border border-white/8 p-4 flex items-start gap-3">
            {summary.infra.schemaMigrated ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-[#F59E0B] shrink-0 mt-0.5" />
            )}
            <p className="text-gray-300 leading-relaxed">
              {summary.infra.schemaMigrated
                ? t.dashboard.readinessDbReady
                : t.dashboard.readinessDbPending}
            </p>
          </div>

          <div className="rounded-xl bg-[#090A0F] border border-white/8 p-4 flex items-start gap-3">
            {summary.infra.storageReady ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-[#F59E0B] shrink-0 mt-0.5" />
            )}
            <p className="text-gray-300 leading-relaxed">
              {summary.infra.storageReady
                ? t.dashboard.readinessStorageReady
                : t.dashboard.readinessStoragePending}
            </p>
          </div>
        </div>

        {!summary.infra.schemaMigrated && (
          <div className="rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/30 px-4 py-3 text-xs text-[#FBBF24] leading-relaxed">
            {t.dashboard.migrationHint}
          </div>
        )}
      </section>

      {/* 7-Stage Production Pipeline */}
      <section className="studio-card rounded-2xl p-6 space-y-4">
        <div>
          <h2 className="text-base font-bold text-white">
            {t.dashboard.pipelineTitle}
          </h2>
          <p className="text-xs text-gray-400 mt-0.5">
            {t.dashboard.pipelineSubtitle}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2.5">
          {stages.map((stage, idx) => (
            <Link
              key={stage.key}
              href={stage.href}
              prefetch={false}
              className="rounded-xl bg-[#090A0F] border border-white/8 hover:border-[#E11D48]/45 p-3.5 flex flex-col justify-between gap-2 transition-colors"
            >
              <span className="text-[10px] font-mono uppercase tracking-wider text-[#F59E0B]">
                Stage {idx + 1}
              </span>
              <span className="text-xs font-semibold text-white leading-snug">
                {stage.label.replace(/^\d+\.\s*/, "")}
              </span>
            </Link>
          ))}
        </div>
      </section>

      {/* Official Mascots Showcase */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold text-white">
              {t.dashboard.mascotsTitle}
            </h2>
            <p className="text-xs text-gray-400 mt-0.5">
              {t.dashboard.mascotsSubtitle}
            </p>
          </div>
          <Link
            href="/settings"
            prefetch={false}
            className="text-xs font-semibold text-[#E11D48] hover:text-[#F43F5E] transition-colors"
          >
            {t.settings.uploadRefButton} →
          </Link>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {OFFICIAL_MASCOTS.map((spec) => {
            const refData = mascots.find((m) => m.slug === spec.slug);
            return (
              <MascotShowcaseCard
                key={spec.slug}
                mascot={spec}
                lang={lang}
                identityLocked={Boolean(refData?.identityLocked)}
                referenceSignedUrl={refData?.referenceSignedUrl ?? null}
                lockedLabel={t.common.locked}
                unlockedLabel={t.common.unlocked}
              />
            );
          })}
        </div>
      </section>
    </div>
  );
}
