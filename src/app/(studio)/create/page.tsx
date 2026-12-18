import { AlertTriangle } from "lucide-react";
import { CreateProjectWizard } from "@/components/CreateProjectWizard";
import { DraftAndSeriesManager } from "@/components/DraftAndSeriesManager";
import { StudioModuleBoundary } from "@/components/StudioModuleBoundary";
import { loadCreatePageSnapshot } from "@/lib/creative/creative-repository";
import { getServerI18n } from "@/lib/i18n/server";
import { OFFICIAL_MASCOTS } from "@/lib/mascots/official-mascots";
import {
  listOwnerProjectDrafts,
  listOwnerSeriesWithEpisodes,
} from "@/lib/studio/draft-series-repository";
import { safeStudioLoad } from "@/lib/studio/safe-loader";
import {
  getOwnerStudioSettings,
  requireOwnerSession,
  type StudioSettingsRecord,
} from "@/lib/supabase/studio-service";

export const dynamic = "force-dynamic";

const DEFAULT_SETTINGS_FALLBACK: StudioSettingsRecord = {
  uiLanguage: "id",
  defaultVideoLanguage: "id",
  defaultResolution: "1080p",
  defaultAspectRatio: "16:9",
  defaultPresenterSlug: "neoz",
  renderWorkerMode: "local",
};

function buildFallbackCreateSnapshot(): Awaited<
  ReturnType<typeof loadCreatePageSnapshot>
> {
  return {
    series: [],
    projects: [],
    selectableCharacters: OFFICIAL_MASCOTS.map((m) => ({
      slug: m.slug,
      characterId: null,
      name: m.name,
      isOfficialMascot: true,
      role: "protagonist",
      personalitySummary: m.personality.id.join(", "),
      visualSummary: `${m.visual.hair} · ${m.visual.outfit} · ${m.visual.eyes}`,
      accentColor: m.accentHex,
      referenceStoragePath: null,
      referenceSignedUrl: null,
      voiceApproved: false,
      voiceStatusLabel: "Voice Approval Diperlukan",
      voiceProfileId: null,
      providerVoiceId: null,
      identityLocked: false,
      lockedAt: null,
      designStatus: "approved",
    })),
    activeVideoProvider: "kiosapi",
    activeVideoProviderStatus: "primary_active",
    defaultVideoModel: "MiniMax-H3",
    configuredVideoProviders: [],
    activeVoiceProvider: "kiosapi_id",
    defaultVoiceModel: "xai/grok-tts",
    configuredVoiceProviders: [],
  };
}

export default async function CreateNewAnimePage() {
  const owner = await requireOwnerSession();
  const [settingsRes, createSnapshotRes, draftsRes, seriesRes] = await Promise.all([
    safeStudioLoad(
      "studio_settings",
      () => getOwnerStudioSettings(owner.id),
      DEFAULT_SETTINGS_FALLBACK
    ),
    safeStudioLoad(
      "create_page_snapshot",
      () => loadCreatePageSnapshot(owner.id),
      buildFallbackCreateSnapshot()
    ),
    safeStudioLoad(
      "project_drafts",
      () => listOwnerProjectDrafts(owner.id, { includeArchived: true, includeTrashed: true }),
      []
    ),
    safeStudioLoad(
      "series_list",
      () => listOwnerSeriesWithEpisodes(owner.id),
      []
    ),
  ]);

  const settings = settingsRes.data;
  const createSnapshot = createSnapshotRes.data;
  const drafts = draftsRes.data;
  const seriesWithEpisodes = seriesRes.data;
  const bootstrapWarnings = [
    settingsRes.errorMessage,
    createSnapshotRes.errorMessage,
    draftsRes.errorMessage,
    seriesRes.errorMessage,
  ].filter((msg): msg is string => Boolean(msg));

  const { lang, t } = await getServerI18n(settings.uiLanguage);

  return (
    <div className="space-y-8">
      <header className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#E11D48]">
          Stage 1 · {t.brand.name}
        </p>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
          {t.create.title}
        </h1>
        <p className="text-sm text-gray-400 max-w-3xl">{t.create.subtitle}</p>
      </header>

      {bootstrapWarnings.length > 0 && (
        <div
          role="alert"
          data-error-category="bootstrap_api_error"
          className="rounded-2xl bg-[#F59E0B]/12 border border-[#F59E0B]/40 px-5 py-4 space-y-1.5 text-xs text-[#FBBF24]"
        >
          <div className="flex items-center gap-2 font-bold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              {lang === "id"
                ? "Sebagian data awal Stage 1 gagal dimuat sementara (mode degradasi aman · $0.00)"
                : "Some Stage 1 bootstrap data failed to load temporarily (safe degraded mode · $0.00)"}
            </span>
          </div>
          <ul className="list-disc pl-5 font-mono text-[10px] text-amber-200/80 space-y-0.5">
            {bootstrapWarnings.map((warn, idx) => (
              <li key={`create-boot-warn-${idx}`}>{warn}</li>
            ))}
          </ul>
        </div>
      )}

      <StudioModuleBoundary moduleName="Draft & Series Manager" lang={lang}>
        <DraftAndSeriesManager
          lang={lang}
          initialDrafts={drafts}
          initialSeries={seriesWithEpisodes}
          initialView="drafts"
        />
      </StudioModuleBoundary>

      <StudioModuleBoundary moduleName="Create Project Wizard" lang={lang}>
        <CreateProjectWizard
          lang={lang}
          initialSeries={createSnapshot.series}
          initialProjects={createSnapshot.projects}
          selectableCharacters={createSnapshot.selectableCharacters}
          activeVideoProvider={createSnapshot.activeVideoProvider}
          activeVideoProviderStatus={createSnapshot.activeVideoProviderStatus}
          defaultVideoModel={createSnapshot.defaultVideoModel}
          configuredVideoProviders={createSnapshot.configuredVideoProviders}
          activeVoiceProvider={createSnapshot.activeVoiceProvider}
          defaultVoiceModel={createSnapshot.defaultVoiceModel}
          configuredVoiceProviders={createSnapshot.configuredVoiceProviders}
        />
      </StudioModuleBoundary>
    </div>
  );
}
