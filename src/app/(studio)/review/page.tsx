import { CreativeReviewClient } from "@/components/CreativeReviewClient";
import { CustomVoiceLibraryPanel } from "@/components/CustomVoiceLibraryPanel";
import { VoiceAuditionStudioLazy } from "@/components/VoiceAuditionStudioLazy";
import { loadCreativeReviewSnapshot } from "@/lib/creative/creative-repository";
import { getServerI18n } from "@/lib/i18n/server";
import {
  getOwnerStudioSettings,
  requireOwnerSession,
} from "@/lib/supabase/studio-service";
import { loadCustomVoiceLibrarySnapshot } from "@/lib/voice/custom-voice-library";
import { loadVoiceStudioState } from "@/lib/voice/voice-repository";

export const dynamic = "force-dynamic";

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

  const [settings, voiceSnapshot, creativeSnapshot, voiceLibrary] = await Promise.all([
    getOwnerStudioSettings(owner.id),
    loadVoiceStudioState(owner.id),
    loadCreativeReviewSnapshot(owner.id, requestedProjectId),
    loadCustomVoiceLibrarySnapshot(owner.id, { includeArchived: true }),
  ]);
  const { lang, t } = await getServerI18n(settings.uiLanguage);
  const unapprovedMascots = voiceSnapshot.mascotBible
    .filter((m) => !(m.isLocked && m.approvedStatus === "approved" && m.approvedVoiceId))
    .map((m) => m.characterName);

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

      {unapprovedMascots.length > 0 && (
        <div className="rounded-2xl bg-rose-500/12 border border-rose-500/40 px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs">
          <div className="space-y-1">
            <p className="font-bold text-rose-200">
              {lang === "id"
                ? `Voice Profile Belum Disetujui Owner: ${unapprovedMascots.join(", ")}`
                : `Voice Profile Pending Owner Approval: ${unapprovedMascots.join(", ")}`}
            </p>
            <p className="text-rose-200/80">
              {lang === "id"
                ? "Selesaikan audisi Live MP3 Kiosapi.id, dengarkan, klik 'Pilih Suara Ini', lalu klik 'Setujui & Kunci Voice ID' di Voice Audition Studio di bawah ini."
                : "Complete Live Kiosapi.id MP3 audition, listen, click 'Select This Voice', then click 'Approve & Lock Voice ID' in the Voice Audition Studio below."}
            </p>
          </div>
          <a
            href="#voice-audition-studio"
            className="inline-flex items-center justify-center rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-2.5 text-xs font-extrabold text-white shrink-0 transition-colors"
          >
            {lang === "id"
              ? "Buka Persetujuan & Kunci Voice ID ↓"
              : "Go to Voice Approval & Lock ↓"}
          </a>
        </div>
      )}

      {/* When mascots still await owner Voice Approval, surface Voice Audition Studio directly at top */}
      {unapprovedMascots.length > 0 && (
        <VoiceAuditionStudioLazy
          lang={lang}
          initialSnapshot={voiceSnapshot}
          projectId={creativeSnapshot.selectedProject?.id ?? null}
        />
      )}

      {/* Stage 2–4 Creative Flow: Story Generation, Creative Review, Approval 1 & Creative Bible */}
      <CreativeReviewClient lang={lang} initialSnapshot={creativeSnapshot} />

      {/* Once all 3 official mascots are Approved & Locked, keep Voice Studio cleanly below Creative Review */}
      {unapprovedMascots.length === 0 && (
        <VoiceAuditionStudioLazy
          lang={lang}
          initialSnapshot={voiceSnapshot}
          projectId={creativeSnapshot.selectedProject?.id ?? null}
        />
      )}

      {/* Owner Custom Voice Library & Honest voice-clone-tts Status (Isolated from Mascot Approval Locks) */}
      <CustomVoiceLibraryPanel lang={lang} initialLibrary={voiceLibrary} />
    </div>
  );
}
