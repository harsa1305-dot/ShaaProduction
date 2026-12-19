import { ProviderIntelligenceCenter } from "@/components/ProviderIntelligenceCenter";
import { StudioModuleBoundary } from "@/components/StudioModuleBoundary";
import { getServerI18n } from "@/lib/i18n/server";
import { loadOwnerProviderSelection } from "@/lib/providers/owner-selection-repository";
import { buildClientSafeDefaultSelection } from "@/lib/providers/owner-selection-types";
import { safeStudioLoad } from "@/lib/studio/safe-loader";
import {
  getOwnerStudioSettings,
  requireOwnerSession,
} from "@/lib/supabase/studio-service";

export const dynamic = "force-dynamic";

interface ProvidersPageProps {
  searchParams: Promise<{ tab?: string | string[] }>;
}

function resolveTab(raw: string | string[] | undefined): "all" | "selection" | "catalog" {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === "catalog" || value === "selection") return value;
  return "all";
}

export default async function ProvidersPage({ searchParams }: ProvidersPageProps) {
  const owner = await requireOwnerSession();
  const params = await searchParams;
  const tab = resolveTab(params.tab);
  const [settings, providerSelectionRes] = await Promise.all([
    getOwnerStudioSettings(owner.id),
    safeStudioLoad(
      "owner_provider_selection",
      () => loadOwnerProviderSelection(owner.id),
      buildClientSafeDefaultSelection(owner.id, "kiosapi", "kiosapi_id")
    ),
  ]);
  const providerSelection = providerSelectionRes.data;
  const { lang } = await getServerI18n(settings.uiLanguage);
  const isId = lang === "id";

  return (
    <div className="space-y-8">
      <header className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#E11D48]">
          Provider Intelligence
        </p>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
          {tab === "catalog"
            ? isId
              ? "Katalog Model"
              : "Model Catalog"
            : tab === "selection"
              ? isId
                ? "Pemilihan Provider"
                : "Provider Selection"
              : isId
                ? "Provider Center"
                : "Provider Center"}
        </h1>
        <p className="text-sm text-gray-400 max-w-3xl">
          {isId
            ? "Pilih provider Video dan model secara independen (Standar 1 · MiniMax-H3 Native Audio). Tidak ada provider utama/cadangan dan tidak ada perpindahan otomatis."
            : "Independently choose your Video provider and model (Standard 1 · MiniMax-H3 Native Audio). No primary/backup hierarchy and no automatic switching."}
        </p>
      </header>

      <StudioModuleBoundary moduleName="Provider Intelligence Center" lang={lang}>
        <ProviderIntelligenceCenter
          lang={lang}
          initialSelection={providerSelection}
          initialView={tab}
        />
      </StudioModuleBoundary>
    </div>
  );
}
