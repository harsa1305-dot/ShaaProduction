import { CreateProjectWizard } from "@/components/CreateProjectWizard";
import { DraftAndSeriesManager } from "@/components/DraftAndSeriesManager";
import { loadCreatePageSnapshot } from "@/lib/creative/creative-repository";
import { getServerI18n } from "@/lib/i18n/server";
import {
  listOwnerProjectDrafts,
  listOwnerSeriesWithEpisodes,
} from "@/lib/studio/draft-series-repository";
import {
  getOwnerStudioSettings,
  requireOwnerSession,
} from "@/lib/supabase/studio-service";

export const dynamic = "force-dynamic";

export default async function CreateNewAnimePage() {
  const owner = await requireOwnerSession();
  const [settings, createSnapshot, drafts, seriesWithEpisodes] = await Promise.all([
    getOwnerStudioSettings(owner.id),
    loadCreatePageSnapshot(owner.id),
    listOwnerProjectDrafts(owner.id, { includeArchived: true, includeTrashed: true }),
    listOwnerSeriesWithEpisodes(owner.id),
  ]);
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

      <DraftAndSeriesManager
        lang={lang}
        initialDrafts={drafts}
        initialSeries={seriesWithEpisodes}
        initialView="drafts"
      />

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
    </div>
  );
}
