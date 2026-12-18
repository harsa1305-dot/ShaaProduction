import { ProductionRoomClient } from "@/components/ProductionRoomClient";
import { StudioModuleBoundary } from "@/components/StudioModuleBoundary";
import { getServerI18n } from "@/lib/i18n/server";
import { loadProductionRoomSnapshot } from "@/lib/production/production-repository";
import { loadOwnerProviderSelection } from "@/lib/providers/owner-selection-repository";
import { buildClientSafeDefaultSelection } from "@/lib/providers/owner-selection-types";
import { safeStudioLoad } from "@/lib/studio/safe-loader";
import {
  getOwnerStudioSettings,
  requireOwnerSession,
  type StudioSettingsRecord,
} from "@/lib/supabase/studio-service";

export const dynamic = "force-dynamic";

interface ProductionRoomPageProps {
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

export default async function ProductionRoomPage({
  searchParams,
}: ProductionRoomPageProps) {
  const [owner, resolvedParams] = await Promise.all([
    requireOwnerSession(),
    searchParams,
  ]);
  const requestedProjectId =
    typeof resolvedParams.project === "string" && resolvedParams.project.trim().length > 0
      ? resolvedParams.project.trim()
      : null;

  const [settingsRes, snapshot, providerSelectionRes] = await Promise.all([
    safeStudioLoad(
      "studio_settings",
      () => getOwnerStudioSettings(owner.id),
      DEFAULT_SETTINGS_FALLBACK
    ),
    loadProductionRoomSnapshot(owner.id, requestedProjectId),
    safeStudioLoad(
      "owner_provider_selection",
      () => loadOwnerProviderSelection(owner.id),
      buildClientSafeDefaultSelection(owner.id, "kiosapi", "kiosapi_id")
    ),
  ]);
  const settings = settingsRes.data;
  const providerSelection = providerSelectionRes.data;
  const { lang, t } = await getServerI18n(settings.uiLanguage);

  return (
    <div className="space-y-8">
      <header className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#E11D48]">
          Stage 5–7 · {t.brand.name}
        </p>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
          {t.production.title}
        </h1>
        <p className="text-sm text-gray-400 max-w-3xl">{t.production.subtitle}</p>
      </header>

      <StudioModuleBoundary moduleName="Production Room" lang={lang}>
        <ProductionRoomClient
          key={snapshot.project?.id ?? "no-project"}
          lang={lang}
          initialSnapshot={snapshot}
          initialProviderSelection={providerSelection}
        />
      </StudioModuleBoundary>
    </div>
  );
}
