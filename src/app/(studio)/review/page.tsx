import { AlertTriangle } from "lucide-react";
import { CreativeReviewClient } from "@/components/CreativeReviewClient";
import { StudioModuleBoundary } from "@/components/StudioModuleBoundary";
import { loadCreativeReviewSnapshot } from "@/lib/creative/creative-repository";
import type { CreativeReviewSnapshot } from "@/lib/creative/types";
import { getDeepSeekConfig } from "@/lib/env";
import { getServerI18n } from "@/lib/i18n/server";
import { safeStudioLoad } from "@/lib/studio/safe-loader";
import {
  getOwnerStudioSettings,
  requireOwnerSession,
  type StudioSettingsRecord,
} from "@/lib/supabase/studio-service";

export const dynamic = "force-dynamic";

interface CreativeReviewPageProps {
  searchParams: Promise<{ project?: string }>;
}

const DEFAULT_SETTINGS_FALLBACK: StudioSettingsRecord = {
  uiLanguage: "id",
  defaultVideoLanguage: "id",
  defaultResolution: "1080p",
  defaultAspectRatio: "16:9",
  defaultPresenterSlug: "neoz",
  renderWorkerMode: "local",
};

function buildFallbackCreativeSnapshot(): CreativeReviewSnapshot {
  return {
    projects: [],
    selectedProject: null,
    currentScript: null,
    scriptVersionsCount: 0,
    researchSources: [],
    environments: [],
    characters: [],
    castMembers: [],
    scenes: [],
    creativeApproval: null,
    characterApprovals: [],
    allCharactersApproved: true,
    costEstimate: null,
    activeVideoProvider: "kiosapi",
    activeVideoProviderStatus: "primary_active",
    deepseekConfigured: Boolean(getDeepSeekConfig()?.apiKey),
  };
}

export default async function CreativeReviewPage({
  searchParams,
}: CreativeReviewPageProps) {
  const [owner, resolvedParams] = await Promise.all([
    requireOwnerSession(),
    searchParams,
  ]);
  const requestedProjectId =
    typeof resolvedParams.project === "string" && resolvedParams.project.trim().length > 0
      ? resolvedParams.project.trim()
      : null;

  const [settingsRes, creativeRes] = await Promise.all([
    safeStudioLoad(
      "studio_settings",
      () => getOwnerStudioSettings(owner.id),
      DEFAULT_SETTINGS_FALLBACK
    ),
    safeStudioLoad(
      "creative_review",
      () => loadCreativeReviewSnapshot(owner.id, requestedProjectId),
      buildFallbackCreativeSnapshot()
    ),
  ]);

  const settings = settingsRes.data;
  const creativeSnapshot = creativeRes.data;
  const bootstrapWarnings = [
    settingsRes.errorMessage,
    creativeRes.errorMessage,
  ].filter((msg): msg is string => Boolean(msg));

  const { lang, t } = await getServerI18n(settings.uiLanguage);

  return (
    <div className="space-y-8">
      <header className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#F59E0B]">
          Stage 2–4 · {t.brand.name}
        </p>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
          {t.review.title}
        </h1>
        <p className="text-sm text-gray-400 max-w-3xl">{t.review.subtitle}</p>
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
                ? "Sebagian data bootstrap Studio gagal dimuat sementara (mode degradasi aman · $0.00)"
                : "Some Studio bootstrap data failed to load temporarily (safe degraded mode · $0.00)"}
            </span>
          </div>
          <p className="text-[11px] text-amber-100/90 leading-relaxed">
            {lang === "id"
              ? "Form pembuatan naskah tetap dapat dibuka. Muat ulang halaman bila diperlukan; tidak ada API berbayar yang dipanggil."
              : "Script creation controls remain available. Reload the page if needed; zero paid APIs were called."}
          </p>
          <ul className="list-disc pl-5 font-mono text-[10px] text-amber-200/80 space-y-0.5">
            {bootstrapWarnings.map((warn, idx) => (
              <li key={`boot-warn-${idx}`}>{warn}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Stage 2–4 Creative Flow: Story Generation, Creative Review, Approval 1 & Creative Bible */}
      <StudioModuleBoundary moduleName="Creative Review & DeepSeek Script Studio" lang={lang}>
        <CreativeReviewClient lang={lang} initialSnapshot={creativeSnapshot} />
      </StudioModuleBoundary>
    </div>
  );
}
