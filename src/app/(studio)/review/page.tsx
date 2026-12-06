import { CreativeReviewClient } from "@/components/CreativeReviewClient";
import { VoiceAuditionStudioLazy } from "@/components/VoiceAuditionStudioLazy";
import { loadCreativeReviewSnapshot } from "@/lib/creative/creative-repository";
import { getServerI18n } from "@/lib/i18n/server";
import {
  getOwnerStudioSettings,
  requireOwnerSession,
} from "@/lib/supabase/studio-service";
import { loadVoiceStudioState } from "@/lib/voice/voice-repository";

interface CreativeReviewPageProps {
  searchParams: Promise<{ project?: string }>;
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

  const [settings, voiceSnapshot, creativeSnapshot] = await Promise.all([
    getOwnerStudioSettings(owner.id),
    loadVoiceStudioState(owner.id),
    loadCreativeReviewSnapshot(owner.id, requestedProjectId),
  ]);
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

      {/* Stage 2–4 Creative Flow: Story Generation, Creative Review, Approval 1 & Creative Bible */}
      <CreativeReviewClient lang={lang} initialSnapshot={creativeSnapshot} />

      {/* Phase 2 Voice Engine: Audition Studio, Voice Identity Bible & NPC Voice Assignment */}
      <VoiceAuditionStudioLazy lang={lang} initialSnapshot={voiceSnapshot} />
    </div>
  );
}
