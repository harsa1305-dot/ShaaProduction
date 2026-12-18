import Link from "next/link";
import {
  DraftAndSeriesManager,
  type ProjectManagerInitialView,
} from "@/components/DraftAndSeriesManager";
import { FinalVideoLibraryPanel } from "@/components/FinalVideoLibraryPanel";
import { getServerI18n } from "@/lib/i18n/server";
import {
  listOwnerProjectDrafts,
  listOwnerSeriesWithEpisodes,
} from "@/lib/studio/draft-series-repository";
import { listOwnerFinalVideoLibrary } from "@/lib/studio/final-video-library";
import { safeStudioLoad } from "@/lib/studio/safe-loader";
import { StudioModuleBoundary } from "@/components/StudioModuleBoundary";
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
  const [settings, draftsRes, seriesRes, finalVideosRes] = await Promise.all([
    getOwnerStudioSettings(owner.id),
    safeStudioLoad(
      "project_drafts",
      () => listOwnerProjectDrafts(owner.id, { includeArchived: true, includeTrashed: true }),
      []
    ),
    safeStudioLoad("series_list", () => listOwnerSeriesWithEpisodes(owner.id), []),
    safeStudioLoad("final_video_library", () => listOwnerFinalVideoLibrary(owner.id), []),
  ]);
  const drafts = draftsRes.data;
  const seriesWithEpisodes = seriesRes.data;
  const finalVideos = finalVideosRes.data;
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
                ? "Final Video Library & Proyek Selesai"
                : "Final Video Library & Completed Projects"
              : isId
                ? "Proyek"
                : "Projects"}
        </h1>
        <p className="text-sm text-gray-400 max-w-3xl">
          {isId
            ? "Kelola draft, proyek dalam produksi, Final Video Library (MP4 selesai yang dapat diputar), arsip, dan Trash. Semua data tersimpan persisten tanpa biaya."
            : "Manage drafts, in-production projects, playable Final Video Library exports, archive, and Trash. All data is persisted at zero cost."}
        </p>
        <div className="pt-1">
          <Link
            href="/library"
            prefetch={false}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 px-3.5 py-1.5 text-xs font-semibold text-emerald-200 transition-colors"
          >
            <span>
              {isId
                ? "Buka Video Library & Series Manager (AI Social Metadata) →"
                : "Open Video Library & Series Manager (AI Social Metadata) →"}
            </span>
          </Link>
        </div>
      </header>

      {(view === "completed" || (view === "projects" && finalVideos.length > 0)) && (
        <FinalVideoLibraryPanel lang={lang} initialVideos={finalVideos} />
      )}

      <StudioModuleBoundary moduleName="Draft & Series Manager" lang={lang}>
        <DraftAndSeriesManager
          lang={lang}
          initialDrafts={drafts}
          initialSeries={seriesWithEpisodes}
          initialView={view}
        />
      </StudioModuleBoundary>
    </div>
  );
}
