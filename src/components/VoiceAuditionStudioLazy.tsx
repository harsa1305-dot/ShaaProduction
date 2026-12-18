"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Mic } from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import { loadDynamicModuleWithRetry } from "@/lib/studio/error-classification";
import type { VoiceStudioSnapshot } from "@/lib/voice/voice-repository";
import { StudioModuleBoundary } from "./StudioModuleBoundary";

function VoiceAuditionStudioSkeleton({ lang }: { lang: UiLanguage }) {
  return (
    <section
      aria-busy="true"
      className="studio-card rounded-2xl p-6 space-y-4 animate-pulse"
    >
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 rounded-xl bg-white/10" />
        <div className="space-y-2 flex-1">
          <div className="h-4 w-56 rounded bg-white/10" />
          <div className="h-3 w-80 max-w-full rounded bg-white/5" />
        </div>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="h-24 rounded-xl bg-white/5" />
        <div className="h-24 rounded-xl bg-white/5" />
        <div className="h-24 rounded-xl bg-white/5" />
      </div>
      <p className="text-xs text-gray-400">
        {lang === "id"
          ? "Memuat Voice Audition Studio & Voice Identity Bible..."
          : "Loading Voice Audition Studio & Voice Identity Bible..."}
      </p>
    </section>
  );
}

const VoiceAuditionStudioDynamic = dynamic(
  () =>
    loadDynamicModuleWithRetry(() =>
      import("./VoiceAuditionStudio").then((mod) => {
        if (!mod?.VoiceAuditionStudio) {
          const err = new Error("VoiceAuditionStudio export missing from chunk.");
          err.name = "ChunkLoadError";
          throw err;
        }
        return mod.VoiceAuditionStudio;
      })
    ),
  {
    ssr: false,
    loading: () => <VoiceAuditionStudioSkeleton lang="id" />,
  }
);

interface VoiceAuditionStudioLazyProps {
  lang: UiLanguage;
  initialSnapshot: VoiceStudioSnapshot;
  projectId?: string | null;
}

/**
 * Defers downloading and hydrating the VoiceAuditionStudio chunk on `/review` ONLY when all
 * official mascots are already Approved & Locked. Isolated inside `StudioModuleBoundary`
 * with bounded chunk retry so a lazy chunk error NEVER crashes `/review` or blocks DeepSeek.
 */
export function VoiceAuditionStudioLazy({
  lang,
  initialSnapshot,
  projectId = null,
}: VoiceAuditionStudioLazyProps) {
  const hasUnapprovedMascot = initialSnapshot.mascotBible.some(
    (entry) => !(entry.isLocked && entry.approvedStatus === "approved" && entry.approvedVoiceId)
  );
  const [shouldLoad, setShouldLoad] = useState(hasUnapprovedMascot);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (shouldLoad) return;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldLoad(true);
          observer.disconnect();
        }
      },
      { rootMargin: "320px 0px" }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [shouldLoad]);

  if (shouldLoad) {
    return (
      <div id="voice-audition-studio" className="scroll-mt-6">
        <StudioModuleBoundary moduleName="Voice Audition Studio" lang={lang}>
          <VoiceAuditionStudioDynamic
            lang={lang}
            initialSnapshot={initialSnapshot}
            projectId={projectId}
          />
        </StudioModuleBoundary>
      </div>
    );
  }

  const lockedCount = initialSnapshot.mascotBible.filter(
    (entry) => entry.isLocked
  ).length;
  const auditionsCount = initialSnapshot.auditions.length;
  const npcCount = initialSnapshot.npcAssignments.filter(
    (entry) => entry.isActive
  ).length;

  return (
    <div id="voice-audition-studio" ref={sentinelRef} className="scroll-mt-6">
      <section className="studio-card rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-[#F59E0B]/15 border border-[#F59E0B]/35 flex items-center justify-center text-[#F59E0B] shrink-0">
            <Mic className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-bold text-white">
              {lang === "id"
                ? "Voice Engine · Audition Studio & Voice Identity Bible"
                : "Voice Engine · Audition Studio & Voice Identity Bible"}
            </h2>
            <p className="text-xs text-gray-400">
              {lang === "id"
                ? `Suara terkunci ${lockedCount}/3 maskot · ${auditionsCount} sampel audisi · ${npcCount} NPC aktif`
                : `Locked voices ${lockedCount}/3 mascots · ${auditionsCount} audition samples · ${npcCount} active NPCs`}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShouldLoad(true)}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 px-4 py-2.5 text-xs font-semibold text-white transition-colors shrink-0 cursor-pointer"
        >
          <span>
            {lang === "id"
              ? "Buka Voice Audition Studio"
              : "Open Voice Audition Studio"}
          </span>
          <ChevronDown className="h-4 w-4 text-[#F59E0B]" />
        </button>
      </section>
    </div>
  );
}
