import { Cpu, Film, ShieldAlert } from "lucide-react";
import { getServerI18n } from "@/lib/i18n/server";
import {
  checkSupabaseInfrastructure,
  getOwnerStudioSettings,
  requireOwnerSession,
} from "@/lib/supabase/studio-service";

export default async function ProductionRoomPage() {
  const owner = await requireOwnerSession();
  const [settings, infra] = await Promise.all([
    getOwnerStudioSettings(owner.id),
    checkSupabaseInfrastructure(),
  ]);
  const { t } = await getServerI18n(
    infra.schemaMigrated ? settings.uiLanguage : undefined
  );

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

      <section className="studio-card rounded-2xl p-6 space-y-3">
        <div className="flex items-center gap-2.5 text-sm font-bold text-[#F59E0B]">
          <ShieldAlert className="h-4 w-4 text-[#E11D48]" />
          <span>{t.production.phaseNoticeTitle}</span>
        </div>
        <p className="text-xs sm:text-sm text-gray-300 leading-relaxed">
          {t.production.phaseNoticeBody}
        </p>
      </section>

      <section className="studio-card rounded-2xl p-6 space-y-4">
        <div className="flex items-center gap-2.5">
          <Film className="h-4 w-4 text-[#E11D48]" />
          <h2 className="text-base font-bold text-white">
            {t.production.architectureTitle}
          </h2>
        </div>

        <ul className="space-y-3">
          {t.production.architectureItems.map((item) => (
            <li
              key={item}
              className="rounded-xl bg-[#090A0F] border border-white/8 px-4 py-3 text-xs sm:text-sm text-gray-300 flex items-start gap-3"
            >
              <Cpu className="h-4 w-4 text-[#F59E0B] shrink-0 mt-0.5" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
