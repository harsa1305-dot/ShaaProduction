import { CheckCircle2, Sparkles } from "lucide-react";
import { getServerI18n } from "@/lib/i18n/server";
import {
  checkSupabaseInfrastructure,
  getOwnerStudioSettings,
  requireOwnerSession,
} from "@/lib/supabase/studio-service";

export default async function CreateNewAnimePage() {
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
          Stage 1 · {t.brand.name}
        </p>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
          {t.create.title}
        </h1>
        <p className="text-sm text-gray-400 max-w-3xl">{t.create.subtitle}</p>
      </header>

      <section className="studio-card rounded-2xl p-6 border-[#E11D48]/30 space-y-3">
        <div className="flex items-center gap-2.5 text-sm font-bold text-[#F59E0B]">
          <Sparkles className="h-4 w-4 text-[#E11D48]" />
          <span>{t.create.phaseNoticeTitle}</span>
        </div>
        <p className="text-xs sm:text-sm text-gray-300 leading-relaxed">
          {t.create.phaseNoticeBody}
        </p>
      </section>

      <section className="studio-card rounded-2xl p-6 space-y-4">
        <h2 className="text-base font-bold text-white">
          {t.create.specChecklistTitle}
        </h2>
        <ul className="space-y-3">
          {t.create.specs.map((item) => (
            <li
              key={item}
              className="rounded-xl bg-[#090A0F] border border-white/8 px-4 py-3 text-xs sm:text-sm text-gray-300 flex items-start gap-3"
            >
              <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
