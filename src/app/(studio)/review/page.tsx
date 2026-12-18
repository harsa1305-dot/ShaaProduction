import { AlertTriangle } from "lucide-react";
import { CreativeReviewClient } from "@/components/CreativeReviewClient";
import { CustomVoiceLibraryPanel } from "@/components/CustomVoiceLibraryPanel";
import { StudioModuleBoundary } from "@/components/StudioModuleBoundary";
import { VoiceAuditionStudioLazy } from "@/components/VoiceAuditionStudioLazy";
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
import {
  buildVerifiedBuiltInPresetsCatalog,
  loadCustomVoiceLibrarySnapshot,
  type CustomVoiceLibrarySnapshot,
} from "@/lib/voice/custom-voice-library";
import { isPaidVoiceGenerationEnabled } from "@/lib/voice/presets";
import {
  loadVoiceStudioState,
  type VoiceStudioSnapshot,
} from "@/lib/voice/voice-repository";
import { buildInitialMascotVoiceBible } from "@/lib/voice/voice-service";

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

function buildFallbackVoiceSnapshot(): VoiceStudioSnapshot {
  return {
    paidVoiceGenerationEnabled: isPaidVoiceGenerationEnabled(),
    voiceTablesReady: false,
    audioBucketReady: false,
    mascotBible: buildInitialMascotVoiceBible(),
    auditions: [],
    npcAssignments: [],
    totalAuditionEstimatedCostIdr: 0,
    totalAuditionActualCostIdr: 0,
  };
}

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

function buildFallbackVoiceLibrary(): CustomVoiceLibrarySnapshot {
  return {
    tableReady: false,
    entries: [],
    verifiedBuiltInPresets: buildVerifiedBuiltInPresetsCatalog(),
    voiceCloningStatus: {
      modelId: "voice-clone-tts",
      provider: "kiosapi",
      compositeModelId: "kiosapi:voice-clone-tts",
      verificationStatus: "documentation_pending",
      executableNow: false,
      persistentVoiceIdSupported: "not_verified",
      summary:
        "Model `kiosapi:voice-clone-tts` menunggu verifikasi dokumentasi resmi KiosAPI.com (fail-closed).",
    },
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

  const [settingsRes, voiceRes, creativeRes, voiceLibraryRes] = await Promise.all([
    safeStudioLoad(
      "studio_settings",
      () => getOwnerStudioSettings(owner.id),
      DEFAULT_SETTINGS_FALLBACK
    ),
    safeStudioLoad(
      "voice_studio",
      () => loadVoiceStudioState(owner.id),
      buildFallbackVoiceSnapshot()
    ),
    safeStudioLoad(
      "creative_review",
      () => loadCreativeReviewSnapshot(owner.id, requestedProjectId),
      buildFallbackCreativeSnapshot()
    ),
    safeStudioLoad(
      "custom_voice_library",
      () => loadCustomVoiceLibrarySnapshot(owner.id, { includeArchived: true }),
      buildFallbackVoiceLibrary()
    ),
  ]);

  const settings = settingsRes.data;
  const voiceSnapshot = voiceRes.data;
  const creativeSnapshot = creativeRes.data;
  const voiceLibrary = voiceLibraryRes.data;
  const bootstrapWarnings = [
    settingsRes.errorMessage,
    voiceRes.errorMessage,
    creativeRes.errorMessage,
    voiceLibraryRes.errorMessage,
  ].filter((msg): msg is string => Boolean(msg));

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
      <StudioModuleBoundary moduleName="Creative Review & DeepSeek Script Studio" lang={lang}>
        <CreativeReviewClient lang={lang} initialSnapshot={creativeSnapshot} />
      </StudioModuleBoundary>

      {/* Once all 3 official mascots are Approved & Locked, keep Voice Studio cleanly below Creative Review */}
      {unapprovedMascots.length === 0 && (
        <VoiceAuditionStudioLazy
          lang={lang}
          initialSnapshot={voiceSnapshot}
          projectId={creativeSnapshot.selectedProject?.id ?? null}
        />
      )}

      {/* Owner Custom Voice Library & Honest voice-clone-tts Status (Isolated from Mascot Approval Locks) */}
      <StudioModuleBoundary moduleName="Custom Voice Library" lang={lang}>
        <CustomVoiceLibraryPanel lang={lang} initialLibrary={voiceLibrary} />
      </StudioModuleBoundary>
    </div>
  );
}
