import {
  DraftAndSeriesManager,
  type ProjectManagerInitialView,
} from "@/components/DraftAndSeriesManager";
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

interface ProjectsPageProps {
  searchParams: Promise<{ view?: string | string[] }>;
}

function resolveView(raw: string | string[] | undefined): ProjectManagerInitialView {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === "series" || value === "completed" || value === "drafts") return value;
  return "projects";
}

export default async function ProjectsPage({ searchParams }: ProjectsPageProps) {
  const owner = await requireOwnerSession();
  const params = await searchParams;
  const view = resolveView(params.view);
  const [settings, drafts, seriesWithEpisodes] = await Promise.all([
    getOwnerStudioSettings(owner.id),
    listOwnerProjectDrafts(owner.id, { includeArchived: true, includeTrashed: true }),
    listOwnerSeriesWithEpisodes(owner.id),
  ]);
  const { lang } = await getServerI18n(settings.uiLanguage);
  const isId = lang === "id";

  return (
    <div className="space-y-8">
      <header className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#E11D48]">
          Project Management Center
        </p>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
          {view === "series"
            ? isId
              ? "Pustaka Series"
              : "Series Library"
            : view === "completed"
              ? isId
                ? "Video Selesai"
                : "Completed Videos"
              : isId
                ? "Proyek"
                : "Projects"}
        </h1>
        <p className="text-sm text-gray-400 max-w-3xl">
          {isId
            ? "Kelola draft, proyek dalam produksi, video selesai, arsip, dan Trash. Semua data tersimpan persisten tanpa biaya."
            : "Manage drafts, in-production projects, completed videos, archive, and Trash. All data is persisted at zero cost."}
        </p>
      </header>

      <DraftAndSeriesManager
        lang={lang}
        initialDrafts={drafts}
        initialSeries={seriesWithEpisodes}
        initialView={view}
      />
    </div>
  );
}
