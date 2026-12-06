import { CreateProjectWizard } from "@/components/CreateProjectWizard";
import { loadCreatePageSnapshot } from "@/lib/creative/creative-repository";
import { getServerI18n } from "@/lib/i18n/server";
import {
  getOwnerStudioSettings,
  requireOwnerSession,
} from "@/lib/supabase/studio-service";

export default async function CreateNewAnimePage() {
  const owner = await requireOwnerSession();
  const [settings, createSnapshot] = await Promise.all([
    getOwnerStudioSettings(owner.id),
    loadCreatePageSnapshot(owner.id),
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

      <CreateProjectWizard
        lang={lang}
        initialSeries={createSnapshot.series}
        initialProjects={createSnapshot.projects}
        selectableCharacters={createSnapshot.selectableCharacters}
        activeVideoProvider={createSnapshot.activeVideoProvider}
        activeVideoProviderStatus={createSnapshot.activeVideoProviderStatus}
      />
    </div>
  );
}
