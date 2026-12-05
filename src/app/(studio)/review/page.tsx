import { Clapperboard, ShieldCheck, UserCheck } from "lucide-react";
import { VoiceAuditionStudio } from "@/components/VoiceAuditionStudio";
import { getServerI18n } from "@/lib/i18n/server";
import {
  checkSupabaseInfrastructure,
  getOwnerStudioSettings,
  requireOwnerSession,
} from "@/lib/supabase/studio-service";
import { loadVoiceStudioState } from "@/lib/voice/voice-repository";

export default async function CreativeReviewPage() {
  const owner = await requireOwnerSession();
  const [settings, infra, voiceSnapshot] = await Promise.all([
    getOwnerStudioSettings(owner.id),
    checkSupabaseInfrastructure(),
    loadVoiceStudioState(owner.id),
  ]);
  const { lang, t } = await getServerI18n(
    infra.schemaMigrated ? settings.uiLanguage : undefined
  );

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

      {/* Phase 2 Voice Engine: Audition Studio, Voice Identity Bible & NPC Voice Assignment */}
      <VoiceAuditionStudio lang={lang} initialSnapshot={voiceSnapshot} />

      <section className="studio-card rounded-2xl p-6 space-y-3">
        <div className="flex items-center gap-2.5 text-sm font-bold text-[#F59E0B]">
          <Clapperboard className="h-4 w-4 text-[#E11D48]" />
          <span>{t.review.phaseNoticeTitle}</span>
        </div>
        <p className="text-xs sm:text-sm text-gray-300 leading-relaxed">
          {t.review.phaseNoticeBody}
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="text-base font-bold text-white">{t.review.gatesTitle}</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="studio-card rounded-2xl p-6 space-y-3">
            <div className="h-10 w-10 rounded-xl bg-[#E11D48]/15 border border-[#E11D48]/35 flex items-center justify-center text-[#E11D48]">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <h3 className="text-base font-bold text-white">
              {t.review.gates.approval1Title}
            </h3>
            <p className="text-xs sm:text-sm text-gray-400 leading-relaxed">
              {t.review.gates.approval1Desc}
            </p>
          </div>

          <div className="studio-card rounded-2xl p-6 space-y-3">
            <div className="h-10 w-10 rounded-xl bg-[#F59E0B]/15 border border-[#F59E0B]/35 flex items-center justify-center text-[#F59E0B]">
              <UserCheck className="h-5 w-5" />
            </div>
            <h3 className="text-base font-bold text-white">
              {t.review.gates.characterTitle}
            </h3>
            <p className="text-xs sm:text-sm text-gray-400 leading-relaxed">
              {t.review.gates.characterDesc}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
