import { VideoLibraryClient } from "@/components/VideoLibraryClient";
import { getServerI18n } from "@/lib/i18n/server";
import { listOwnerVideoLibrarySnapshot } from "@/lib/studio/final-video-library";
import {
  getOwnerStudioSettings,
  requireOwnerSession,
} from "@/lib/supabase/studio-service";

export const dynamic = "force-dynamic";

interface LibraryPageProps {
  searchParams: Promise<{
    tab?: string | string[];
    video?: string | string[];
  }>;
}

function resolveTab(
  raw: string | string[] | undefined
): "all" | "series" | "projects" | "individual" | "trash" {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (
    value === "series" ||
    value === "projects" ||
    value === "individual" ||
    value === "trash"
  ) {
    return value;
  }
  return "all";
}

export default async function VideoLibraryPage({ searchParams }: LibraryPageProps) {
  const owner = await requireOwnerSession();
  const params = await searchParams;
  const [settings, snapshot] = await Promise.all([
    getOwnerStudioSettings(owner.id),
    listOwnerVideoLibrarySnapshot(owner.id),
  ]);
  const { lang } = await getServerI18n(settings.uiLanguage);
  const initialVideo = Array.isArray(params.video) ? params.video[0] : params.video;

  return (
    <VideoLibraryClient
      lang={lang}
      initialVideos={snapshot.videos}
      initialTrashedVideos={snapshot.trashedVideos}
      initialSeries={snapshot.seriesList}
      initialTrashedSeries={snapshot.trashedSeries}
      initialTab={resolveTab(params.tab)}
      initialSelectedVideoId={initialVideo ?? null}
    />
  );
}
