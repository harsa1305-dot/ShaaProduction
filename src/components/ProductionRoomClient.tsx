"use client";

import { startTransition, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Coins,
  Copy,
  Cpu,
  Download,
  Film,
  Layers,
  Lock,
  Mic,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Share2,
  ShieldCheck,
  Sparkles,
  Subtitles,
  Terminal,
  Video,
  XCircle,
} from "lucide-react";
import {
  getPresentationStyleLabel,
} from "@/lib/creative/informational-selection";
import type { UiLanguage } from "@/lib/i18n/types";
import type { AnimeMotionMode } from "@/lib/production/anime-motion";
import type {
  ProductionApprovalRecord,
  ProductionAudioAssetTakeSummary,
  ProductionJobState,
  ProductionRoomSnapshot,
  ProductionTimelineRecord,
} from "@/lib/production/types";
import {
  ENTERTAINMENT_INTENSITY_IDS,
  ENTERTAINMENT_PALETTES,
  INFORMATIONAL_INTENSITY_IDS,
  VISUAL_PROFILE_PRESETS,
  normalizeEntertainmentPaletteId,
  normalizeVisualIntensityId,
  type CompositingEffectFlags,
  type EntertainmentPaletteId,
  type VisualIntensityId,
} from "@/lib/production/visual-profiles";
import { resolveVideoResolutionPlan } from "@/lib/providers/cost-calculator";
import {
  buildClientSafeDefaultSelection,
  type OwnerProviderSelectionRecord,
} from "@/lib/providers/owner-selection-types";
import {
  estimateManualVideoProductionCost,
  getDefaultVideoModelDescriptor,
  type ConfiguredVideoProviderOption,
} from "@/lib/video/manual-selection";
import { resolveVideoProviderLabels } from "@/lib/video/provider-labels";
import type { VideoProviderId } from "@/lib/video/types";
import {
  getDefaultVoiceModelDescriptor,
  type ConfiguredVoiceProviderOption,
  type VoiceProviderId,
} from "@/lib/voice/manual-selection";
import { ManualVideoProviderSelector } from "./ManualVideoProviderSelector";
import { ProductionRunLifecycleControls } from "./ProductionRunLifecycleControls";
import { SocialMediaMetadataPanel } from "./SocialMediaMetadataPanel";
import { StudioModuleBoundary } from "./StudioModuleBoundary";
import { loadDynamicModuleWithRetry } from "@/lib/studio/error-classification";
import { isLocalExportStoragePath } from "@/lib/studio/video-library-types";
const TimelineEditor = dynamic(
  () =>
    loadDynamicModuleWithRetry(() =>
      import("./TimelineEditor").then((mod) => {
        if (!mod?.TimelineEditor) {
          const err = new Error("TimelineEditor export missing from chunk.");
          err.name = "ChunkLoadError";
          throw err;
        }
        return mod.TimelineEditor;
      })
    ),
  {
    ssr: false,
    loading: () => (
      <div
        aria-busy="true"
        className="studio-card rounded-2xl p-8 text-xs text-gray-400 animate-pulse"
      >
        Memuat Timeline Editor...
      </div>
    ),
  }
);
const ProductionVoiceTtsPanel = dynamic(
  () =>
    loadDynamicModuleWithRetry(() =>
      import("./ProductionVoiceTtsPanel").then((mod) => {
        if (!mod?.ProductionVoiceTtsPanel) {
          const err = new Error("ProductionVoiceTtsPanel export missing from chunk.");
          err.name = "ChunkLoadError";
          throw err;
        }
        return mod.ProductionVoiceTtsPanel;
      })
    ),
  {
    ssr: false,
    loading: () => (
      <div
        aria-busy="true"
        className="studio-card rounded-2xl p-6 text-xs text-gray-400 animate-pulse"
      >
        Memuat Panel Production TTS (Kiosapi.id · Grok TTS · xai/grok-tts)...
      </div>
    ),
  }
);

interface ProductionRoomClientProps {
  lang: UiLanguage;
  initialSnapshot: ProductionRoomSnapshot;
  initialProviderSelection?: OwnerProviderSelectionRecord;
}

type ActiveTab = "plan" | "orchestrator" | "timeline" | "player";

function formatUsd(n: number): string {
  return `$${n.toFixed(4)}`;
}

function formatIdr(n: number): string {
  return `Rp ${Math.round(n).toLocaleString("id-ID")}`;
}

function statusPillClasses(status: ProductionJobState): string {
  switch (status) {
    case "completed":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/35";
    case "processing":
      return "bg-sky-500/15 text-sky-300 border-sky-500/35";
    case "retrying":
    case "needs_reconciliation":
      return "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40";
    case "failed":
      return "bg-rose-500/15 text-rose-300 border-rose-500/40";
    default:
      return "bg-white/[0.05] text-gray-300 border-white/12";
  }
}

export function ProductionRoomClient({
  lang,
  initialSnapshot,
  initialProviderSelection,
}: ProductionRoomClientProps) {
  const isId = lang === "id";
  const [snapshot, setSnapshot] = useState<ProductionRoomSnapshot>(initialSnapshot);
  const resolvedProviderSelection = useMemo<OwnerProviderSelectionRecord>(() => {
    if (initialProviderSelection) return initialProviderSelection;
    return buildClientSafeDefaultSelection(
      "studio-owner",
      initialSnapshot.activeVideoProvider,
      "kiosapi_id"
    );
  }, [initialProviderSelection, initialSnapshot.activeVideoProvider]);
  // Smart initial tab: open Stage 7 if project already completed, Stage 6 if a run is active, Stage 5 for new plans.
  const [activeTab, setActiveTab] = useState<ActiveTab>(() => {
    if (initialSnapshot.activeRun?.status === "completed") return "player";
    if (initialSnapshot.activeRun) return "orchestrator";
    return "plan";
  });
  const [confirmRegenForRunId, setConfirmRegenForRunId] = useState<string | null>(null);
  const activeRunIdKey = snapshot.activeRun?.id ?? "__none__";
  const isActiveRunCompleted = snapshot.activeRun?.status === "completed";
  const isRunCurrentlyInProgress = Boolean(
    snapshot.activeRun &&
      snapshot.activeRun.status !== "completed" &&
      (snapshot.activeRun.status === "processing" ||
        snapshot.activeRun.stage === "assembling" ||
        (snapshot.activeRun.totalClips > 0 &&
          snapshot.activeRun.completedClips >= snapshot.activeRun.totalClips))
  );
  const confirmRegenerateCompletedRun =
    isActiveRunCompleted && confirmRegenForRunId === activeRunIdKey;

  // Manual AI Video Provider & Model Selection state (owner-controlled, zero automatic switching)
  const [videoProviders, setVideoProviders] = useState<ConfiguredVideoProviderOption[]>(
    initialSnapshot.configuredVideoProviders ?? []
  );
  const [verifyingVideoProviders, setVerifyingVideoProviders] = useState(false);
  const preferredInitialProvider: VideoProviderId =
    initialSnapshot.activeRunVideoProvider ??
    initialSnapshot.project?.videoProvider ??
    resolvedProviderSelection.videoProvider ??
    initialSnapshot.activeVideoProvider;
  const resolvedInitProvider: VideoProviderId =
    (initialSnapshot.configuredVideoProviders ?? []).find(
      (p) => p.id === preferredInitialProvider
    )?.id ??
    initialSnapshot.configuredVideoProviders?.[0]?.id ??
    preferredInitialProvider;
  const preferredInitialModel =
    initialSnapshot.activeRunVideoModel ??
    (initialSnapshot.project?.videoProvider === resolvedInitProvider
      ? initialSnapshot.project?.videoModel
      : null) ??
    (resolvedProviderSelection.videoProvider === resolvedInitProvider
      ? resolvedProviderSelection.videoModel
      : null) ??
    getDefaultVideoModelDescriptor(resolvedInitProvider).modelId;
  const initProviderObj = (initialSnapshot.configuredVideoProviders ?? []).find(
    (p) => p.id === resolvedInitProvider
  );
  const resolvedInitModel =
    initProviderObj &&
    initProviderObj.models.some((m) => m.modelId === preferredInitialModel)
      ? preferredInitialModel
      : initProviderObj?.models[0]?.modelId ??
        getDefaultVideoModelDescriptor(resolvedInitProvider).modelId;

  const [selectedVideoProvider, setSelectedVideoProvider] =
    useState<VideoProviderId>(resolvedInitProvider);
  const [selectedVideoModel, setSelectedVideoModel] = useState<string>(resolvedInitModel);
  const [selectedAudioMode, setSelectedAudioMode] = useState<
    "voice_bible_tts_mix" | "minimax_h3_native"
  >(
    initialSnapshot.activeRun?.audioMode ??
      (initialSnapshot.paidVoiceGenerationEnabled
        ? "voice_bible_tts_mix"
        : "minimax_h3_native")
  );

  // Independent Manual AI Voice Provider & Model Selection state (never coupled to video provider!)
  const [voiceProviders, setVoiceProviders] = useState<ConfiguredVoiceProviderOption[]>(
    initialSnapshot.configuredVoiceProviders ?? []
  );
  const [verifyingVoiceProviders, setVerifyingVoiceProviders] = useState(false);
  const preferredVoiceProvider: VoiceProviderId =
    initialSnapshot.activeRunVoiceProvider ??
    initialSnapshot.project?.voiceProvider ??
    resolvedProviderSelection.ttsProvider ??
    initialSnapshot.activeVoiceProvider ??
    "kiosapi_id";
  const resolvedInitVoiceProvider: VoiceProviderId =
    (initialSnapshot.configuredVoiceProviders ?? []).find(
      (p) => p.id === preferredVoiceProvider
    )?.id ??
    initialSnapshot.configuredVoiceProviders?.[0]?.id ??
    "kiosapi_id";
  const initVoiceProviderObj = (initialSnapshot.configuredVoiceProviders ?? []).find(
    (p) => p.id === resolvedInitVoiceProvider
  );
  const preferredVoiceModel =
    initialSnapshot.activeRunVoiceModel ??
    (initialSnapshot.project?.voiceProvider === resolvedInitVoiceProvider
      ? initialSnapshot.project?.voiceModel
      : null) ??
    (resolvedProviderSelection.ttsProvider === resolvedInitVoiceProvider
      ? resolvedProviderSelection.ttsModel
      : null) ??
    getDefaultVoiceModelDescriptor(resolvedInitVoiceProvider).modelId;
  const resolvedInitVoiceModel =
    initVoiceProviderObj &&
    initVoiceProviderObj.models.some((m) => m.modelId === preferredVoiceModel && m.executable)
      ? preferredVoiceModel
      : initVoiceProviderObj?.models.find((m) => m.executable)?.modelId ??
        getDefaultVoiceModelDescriptor(resolvedInitVoiceProvider).modelId;

  const [selectedVoiceProvider, setSelectedVoiceProvider] =
    useState<VoiceProviderId>(resolvedInitVoiceProvider);
  const [selectedVoiceModel, setSelectedVoiceModel] = useState<string>(resolvedInitVoiceModel);

  const handleVerifyVoiceProviders = async () => {
    setVerifyingVoiceProviders(true);
    try {
      const res = await fetch("/api/voice/providers?verify=1", {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        providers?: ConfiguredVoiceProviderOption[];
      };
      if (Array.isArray(data.providers)) {
        setVoiceProviders(data.providers);
      }
    } catch {
      // Non-fatal connection verification error
    } finally {
      setVerifyingVoiceProviders(false);
    }
  };

  const hasBoundClipsOnActiveRun = useMemo(
    () =>
      Boolean(
        snapshot.activeRun &&
          snapshot.activeRun.status !== "completed" &&
          snapshot.clips.some(
            (c) =>
              Boolean(c.boundProvider || c.videoProviderJobId) &&
              (c.status === "completed" ||
                c.status === "processing" ||
                c.status === "needs_reconciliation")
          )
      ),
    [snapshot.activeRun, snapshot.clips]
  );

  const selectedProviderEstimate = useMemo(() => {
    if (!snapshot.project) return null;
    const effGenRes =
      snapshot.project.generationResolution ??
      (snapshot.project.targetResolution === "720p" ? "768P" : "2K");
    const totalDialogueChars = snapshot.scenes.reduce(
      (acc, s) =>
        acc +
        s.dialogueCues.reduce((lineSum, d) => lineSum + (d.text?.length ?? 0), 0),
      0
    );
    const activeOpt = videoProviders.find((p) => p.id === selectedVideoProvider) ?? null;
    const activeMod =
      activeOpt?.models.find((m) => m.modelId === selectedVideoModel) ?? null;
    return estimateManualVideoProductionCost({
      provider: selectedVideoProvider,
      modelId: selectedVideoModel,
      totalDurationSeconds:
        snapshot.estimate?.totalDurationSeconds ??
        snapshot.project.targetDurationSeconds,
      sceneCount: snapshot.scenes.length,
      clipCount: snapshot.estimate?.clipCount ?? snapshot.clips.length,
      generationResolution: effGenRes,
      exportResolution: snapshot.project.targetResolution,
      aspectRatio: snapshot.project.aspectRatio,
      audioMode: snapshot.activeRun?.audioMode ?? selectedAudioMode,
      dialogueCharCount: totalDialogueChars,
      balance: activeOpt?.balance ?? null,
      customModelOverride: activeMod,
    });
  }, [
    snapshot.project,
    snapshot.scenes,
    snapshot.estimate,
    snapshot.clips.length,
    snapshot.activeRun?.audioMode,
    selectedAudioMode,
    videoProviders,
    selectedVideoProvider,
    selectedVideoModel,
  ]);

  const handleVerifyVideoProviders = async () => {
    setVerifyingVideoProviders(true);
    try {
      const res = await fetch("/api/video/providers?verify=1", {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      const data = (await res.json()) as {
        ok?: boolean;
        providers?: ConfiguredVideoProviderOption[];
        error?: string;
      };
      if (res.ok && Array.isArray(data.providers)) {
        setVideoProviders(data.providers);
        setActionBanner({
          tone: "ok",
          text: isId
            ? `Status koneksi & saldo ${data.providers.length} provider video terkonfigurasi telah diperbarui ($0.00).`
            : `Verified connectivity & balances for ${data.providers.length} configured video provider(s) ($0.00).`,
        });
      } else {
        setActionBanner({
          tone: "warn",
          text: data.error ?? (isId ? "Gagal memeriksa koneksi provider." : "Failed to verify providers."),
        });
      }
    } catch {
      setActionBanner({
        tone: "err",
        text: isId ? "Kesalahan jaringan saat memeriksa provider." : "Network error checking providers.",
      });
    } finally {
      setVerifyingVideoProviders(false);
    }
  };

  const providerLabels = useMemo(
    () =>
      resolveVideoProviderLabels(
        {
          activeProvider: snapshot.activeVideoProvider,
          status: snapshot.activeVideoProviderStatus,
        },
        lang
      ),
    [snapshot.activeVideoProvider, snapshot.activeVideoProviderStatus, lang]
  );

  const activeResolutionPlan = useMemo(() => {
    if (!snapshot.project) return null;
    const effGenRes =
      snapshot.project.generationResolution ??
      (snapshot.project.targetResolution === "720p" ? "768P" : "2K");
    return resolveVideoResolutionPlan(effGenRes, snapshot.project.targetResolution);
  }, [snapshot.project]);

  // Stage 5 — 5-Checkpoint Production Approval Gate state
  const [gateCreative, setGateCreative] = useState(
    Boolean(initialSnapshot.approval?.creativeApproved) ||
      initialSnapshot.stage3CreativeApprovalStatus === "approved"
  );
  const [gateCharacter, setGateCharacter] = useState(
    Boolean(initialSnapshot.approval?.characterDesignApproved) ||
      initialSnapshot.stage4CharactersApproved
  );
  const [gateVoice, setGateVoice] = useState(
    Boolean(initialSnapshot.approval?.voiceAssignmentApproved)
  );
  const [gatePlan, setGatePlan] = useState(
    Boolean(initialSnapshot.approval?.productionPlanApproved)
  );
  const [gateCost, setGateCost] = useState(
    Boolean(initialSnapshot.approval?.costEstimateApproved)
  );
  const [feedbackNotes, setFeedbackNotes] = useState(
    initialSnapshot.approval?.feedbackNotes ?? ""
  );
  const [submittingApproval, setSubmittingApproval] = useState(false);
  const [creatingPlan, setCreatingPlan] = useState(false);
  const [dispatchingMode, setDispatchingMode] = useState<
    "dispatch_live" | "retry_failed" | null
  >(null);
  const [subLang, setSubLang] = useState<"id" | "en">(
    initialSnapshot.project?.dialogueLanguage ?? "id"
  );
  const [loadingSubPreview, setLoadingSubPreview] = useState(false);
  const [subtitlePreview, setSubtitlePreview] = useState<{
    language: "id" | "en";
    cueCount: number;
    byteLength: number;
    suggestedStoragePath: string;
    content: string;
  } | null>(null);
  const [actionBanner, setActionBanner] = useState<{
    tone: "ok" | "warn" | "err";
    text: string;
  } | null>(null);

  // Stage 7 — Private signed URL video player state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [signedVideoUrl, setSignedVideoUrl] = useState<string | null>(null);
  const [signedExpiresAt, setSignedExpiresAt] = useState<string | null>(null);
  const [loadingSignedUrl, setLoadingSignedUrl] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [videoProgressPct, setVideoProgressPct] = useState(0);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [enqueuingAssembly, setEnqueuingAssembly] = useState(false);
  const [enqueuingTeaser, setEnqueuingTeaser] = useState(false);
  const [loadingTeaserUrl, setLoadingTeaserUrl] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  // Category-aware Anime Compositing & Motion Engine overrides before queuing local FFmpeg render
  const initialVisual = initialSnapshot.project?.visualProfileConfig ?? null;
  const [renderIntensity, setRenderIntensity] = useState<VisualIntensityId>(
    normalizeVisualIntensityId(initialVisual?.intensity) ??
      (initialSnapshot.project?.contentType === "informational"
        ? "cinematic_informative"
        : "cinematic_painterly")
  );
  const [renderPalette, setRenderPalette] = useState<EntertainmentPaletteId | null>(
    normalizeEntertainmentPaletteId(initialVisual?.entertainmentPalette)
  );
  const [renderFlagsOverride, setRenderFlagsOverride] = useState<
    Partial<CompositingEffectFlags>
  >(initialVisual?.flags ?? {});
  const [renderMotionMode, setRenderMotionMode] = useState<AnimeMotionMode>(
    initialSnapshot.project?.motionMode ?? "smooth_24fps"
  );
  // Owner decision: subtitles are strictly OFF by default across the rendering pipeline.
  const [includeSubtitlesOnRender, setIncludeSubtitlesOnRender] = useState(false);
  const activeRenderPreset = VISUAL_PROFILE_PRESETS[renderIntensity];
  const effectiveRenderFlags: CompositingEffectFlags = {
    ...activeRenderPreset.defaultFlags,
    ...renderFlagsOverride,
  };

  const shouldAutoPollCloudWorker = Boolean(
    snapshot.project?.id &&
      snapshot.activeRun &&
      (snapshot.activeRun.status === "queued" ||
        snapshot.activeRun.status === "processing" ||
        snapshot.activeRun.status === "retrying" ||
        snapshot.activeRun.stage === "assembling" ||
        snapshot.clips.some(
          (c) =>
            (c.status === "processing" || c.status === "retrying") &&
            Boolean(c.videoProviderJobId)
        ))
  );

  // Auto-load private signed URL for the final rendered video once FFmpeg worker completes
  // (skipped for `local_direct` exports saved straight to owner's Downloads folder!)
  const autoLoadedFinalAssetIdRef = useRef<string | null>(null);
  useEffect(() => {
    const finalAssetId = snapshot.finalVideoAsset?.id ?? null;
    if (
      !finalAssetId ||
      isLocalExportStoragePath(snapshot.finalVideoAsset?.storagePath) ||
      autoLoadedFinalAssetIdRef.current === finalAssetId
    ) {
      return;
    }
    autoLoadedFinalAssetIdRef.current = finalAssetId;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/production/assets/${encodeURIComponent(finalAssetId)}/url?ttl=300`,
          { headers: { Accept: "application/json" } }
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { signedUrl?: string; expiresAt?: string };
        if (!cancelled && data.signedUrl) {
          setSignedVideoUrl(data.signedUrl);
          setSignedExpiresAt(data.expiresAt ?? null);
        }
      } catch {
        // Non-fatal; owner can still click Load Video manually
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [snapshot.finalVideoAsset?.id, snapshot.finalVideoAsset?.storagePath]);

  // Always-current snapshot for the polling loop (avoids stale closure without re-creating the timer).
  const latestSnapshotRef = useRef(snapshot);
  useEffect(() => {
    latestSnapshotRef.current = snapshot;
  }, [snapshot]);

  useEffect(() => {
    const projectId = snapshot.project?.id;
    if (!shouldAutoPollCloudWorker || !projectId) return;

    let cancelled = false;
    let activeController: AbortController | null = null;
    let clipPollBusy = false;
    let lastClipPollAt = 0;
    const CLIP_POLL_MIN_INTERVAL_MS = 10_000;

    /**
     * Asynchronous task polling for already-submitted video clips (free: never submits new tasks).
     * Completed MP4s are archived to private Storage by the server before temporary URLs expire.
     */
    const pollInFlightVideoClips = async () => {
      const current = latestSnapshotRef.current;
      const runId = current.activeRun?.id;
      if (!runId || current.activeRun?.status === "completed" || clipPollBusy) return;
      const hasInFlight = current.clips.some(
        (c) =>
          (c.status === "processing" || c.status === "retrying") &&
          Boolean(c.videoProviderJobId)
      );
      if (!hasInFlight) return;
      if (Date.now() - lastClipPollAt < CLIP_POLL_MIN_INTERVAL_MS) return;
      clipPollBusy = true;
      lastClipPollAt = Date.now();
      try {
        await fetch("/api/production/poll", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ productionRunId: runId, autoEnqueueAssembly: true }),
          cache: "no-store",
        });
      } catch {
        // Transient network error; next tick retries safely (polling is idempotent).
      } finally {
        clipPollBusy = false;
      }
    };

    const pollSnapshot = async () => {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        return;
      }
      await pollInFlightVideoClips();
      if (cancelled) return;
      activeController?.abort();
      activeController = new AbortController();
      try {
        const res = await fetch(
          `/api/production/snapshot?project=${encodeURIComponent(projectId)}`,
          {
            method: "GET",
            headers: { Accept: "application/json" },
            cache: "no-store",
            signal: activeController.signal,
          }
        );
        if (!res.ok || cancelled) return;
        const fresh = (await res.json()) as ProductionRoomSnapshot;
        if (cancelled) return;
        startTransition(() => {
          setSnapshot(fresh);
          setLastSyncedAt(new Date().toISOString());
        });
      } catch {
        // Ignore aborted or transient polling errors; next 5s tick will retry safely
      }
    };

    const timer = window.setInterval(() => {
      void pollSnapshot();
    }, 5_000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void pollSnapshot();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      activeController?.abort();
    };
  }, [shouldAutoPollCloudWorker, snapshot.project?.id]);

  const allFiveChecked =
    gateCreative && gateCharacter && gateVoice && gatePlan && gateCost;
  const isApprovedPersisted = snapshot.approval?.status === "approved";

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard blocked in non-HTTPS context
    }
  };

  const refreshProductionSnapshot = async () => {
    const projectId = snapshot.project?.id;
    if (!projectId) return;
    try {
      const res = await fetch(
        `/api/production/snapshot?project=${encodeURIComponent(projectId)}`,
        {
          method: "GET",
          headers: { Accept: "application/json" },
          cache: "no-store",
        }
      );
      if (!res.ok) return;
      const fresh = (await res.json()) as ProductionRoomSnapshot;
      startTransition(() => {
        setSnapshot(fresh);
        setLastSyncedAt(new Date().toISOString());
      });
    } catch {
      // Non-fatal manual refresh failure; keep existing state intact
    }
  };

  const handleVoiceTakePersisted = (take: ProductionAudioAssetTakeSummary) => {
    setSnapshot((prev) => {
      const others = (prev.voiceAudioTakes ?? []).filter(
        (t) => t.dialogueLineId !== take.dialogueLineId
      );
      const nextTakes = [...others, take];
      const nextScenes = prev.scenes.map((scene) =>
        scene.sceneId !== take.sceneId
          ? scene
          : {
              ...scene,
              dialogueCues: scene.dialogueCues.map((cue) =>
                cue.id !== take.dialogueLineId
                  ? cue
                  : {
                      ...cue,
                      audioAssetId: take.id,
                      takeVersion: take.takeVersion,
                      actualAudioDurationSec:
                        take.durationSeconds > 0
                          ? take.durationSeconds
                          : cue.actualAudioDurationSec,
                      voiceProfileId: take.voiceProfileId ?? cue.voiceProfileId,
                      providerVoiceId: take.voiceId ?? cue.providerVoiceId,
                    }
              ),
            }
      );
      return {
        ...prev,
        scenes: nextScenes,
        voiceAudioTakes: nextTakes,
      };
    });
  };

  const handleEnqueueFullAssembly = async () => {
    if (!snapshot.activeRun) return;
    setEnqueuingAssembly(true);
    setActionBanner(null);
    try {
      const res = await fetch("/api/production/assemble", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          runId: snapshot.activeRun.id,
          includeSubtitles: includeSubtitlesOnRender,
          visualIntensity: renderIntensity,
          entertainmentPalette:
            activeRenderPreset.profile === "entertainment_anime"
              ? renderPalette
              : null,
          visualEffectFlags: effectiveRenderFlags,
          motionMode: renderMotionMode,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        run?: ProductionRoomSnapshot["activeRun"];
        subtitlesEnabled?: boolean;
        subtitleStoragePath?: string | null;
        subtitleCueCount?: number;
        audioTrackCount?: number;
        created?: boolean;
        assemblyJob?: { id?: string; status?: string };
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setActionBanner({
          tone: "err",
          text:
            data.error ??
            (isId
              ? "Gagal mengantrekan render episode penuh ke FFmpeg Worker."
              : "Failed to enqueue full episode assembly for FFmpeg Worker."),
        });
      } else {
        setSnapshot((prev) => ({
          ...prev,
          activeRun: data.run ?? prev.activeRun,
          subtitleStoragePath:
            data.subtitlesEnabled && data.subtitleStoragePath
              ? data.subtitleStoragePath
              : prev.subtitleStoragePath,
        }));
        const jobLabel = data.assemblyJob?.id
          ? ` (Job ${data.assemblyJob.id.slice(0, 8)})`
          : "";
        const subStatusText = data.subtitlesEnabled
          ? isId
            ? `${data.subtitleCueCount ?? 0} subtitle cue (opt-in)`
            : `${data.subtitleCueCount ?? 0} subtitle cues (opt-in)`
          : isId
            ? "subtitle nonaktif (default)"
            : "subtitles disabled (default)";
        setActionBanner({
          tone: "ok",
          text: isId
            ? `Job Render Episode Penuh${jobLabel} ${data.created === false ? "sudah ada di antrean (idempoten)" : "berhasil masuk antrean"} · ${subStatusText} · ${data.audioTrackCount ?? 0} track audio eksternal ($0.00). Jalankan \`npm run worker:ffmpeg:poll\` secara manual di terminal Windows untuk memproses antrean.`
            : `Full Episode Assembly${jobLabel} ${data.created === false ? "already queued (idempotent)" : "enqueued"} · ${subStatusText} · ${data.audioTrackCount ?? 0} external audio tracks ($0.00). Run \`npm run worker:ffmpeg:poll\` manually in your Windows terminal to process the queue.`,
        });
      }
    } catch {
      setActionBanner({
        tone: "err",
        text: isId
          ? "Kesalahan jaringan saat mengantrekan render episode penuh."
          : "Network error while enqueuing full episode assembly.",
      });
    } finally {
      setEnqueuingAssembly(false);
    }
  };

  const handleEnqueueTeaser = async () => {
    if (!snapshot.activeRun) return;
    setEnqueuingTeaser(true);
    setActionBanner(null);
    try {
      const res = await fetch("/api/production/teaser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          runId: snapshot.activeRun.id,
          includeSubtitles: includeSubtitlesOnRender,
          visualIntensity: renderIntensity,
          entertainmentPalette:
            activeRenderPreset.profile === "entertainment_anime"
              ? renderPalette
              : null,
          visualEffectFlags: effectiveRenderFlags,
          motionMode: renderMotionMode,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        selectedDurationSeconds?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setActionBanner({
          tone: "err",
          text:
            data.error ??
            (isId
              ? "Gagal menjadwalkan teaser TikTok 30 detik."
              : "Failed to enqueue 30s TikTok teaser."),
        });
      } else {
        setActionBanner({
          tone: "ok",
          text: isId
            ? `Job Teaser TikTok 9:16 (${data.selectedDurationSeconds ?? 30}s) berhasil masuk antrean FFmpeg Worker ($0.00 biaya provider tambahan).`
            : `9:16 TikTok Teaser job (${data.selectedDurationSeconds ?? 30}s) enqueued for FFmpeg Worker ($0.00 extra provider cost).`,
        });
      }
    } catch {
      setActionBanner({
        tone: "err",
        text: isId
          ? "Kesalahan jaringan saat menjadwalkan teaser."
          : "Network error while enqueuing teaser.",
      });
    } finally {
      setEnqueuingTeaser(false);
    }
  };

  const handleDownloadTeaserAsset = async () => {
    if (!snapshot.teaserVideoAsset) return;
    setLoadingTeaserUrl(true);
    try {
      const res = await fetch(
        `/api/production/assets/${snapshot.teaserVideoAsset.id}/url?download=1`
      );
      const data = (await res.json()) as { signedUrl?: string; error?: string };
      if (res.ok && data.signedUrl) {
        window.open(data.signedUrl, "_blank", "noopener,noreferrer");
      } else {
        setActionBanner({
          tone: "err",
          text: data.error ?? (isId ? "Gagal memuat signed URL teaser." : "Failed to load teaser signed URL."),
        });
      }
    } finally {
      setLoadingTeaserUrl(false);
    }
  };

  const handleSaveApproval = async () => {
    if (!snapshot.project || !allFiveChecked) return;
    setSubmittingApproval(true);
    setActionBanner(null);
    try {
      const res = await fetch("/api/production/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          projectId: snapshot.project.id,
          productionRunId: snapshot.activeRun?.id ?? null,
          creativeApproved: gateCreative,
          characterDesignApproved: gateCharacter,
          voiceAssignmentApproved: gateVoice,
          productionPlanApproved: gatePlan,
          costEstimateApproved: gateCost,
          estimatedCostUsd: snapshot.estimate?.usd.subtotalUsd ?? 0,
          estimatedCostIdr:
            snapshot.activeVideoProvider === "kiosapi_id"
              ? (snapshot.estimate?.idr.subtotalWhenFallbackActiveIdr ?? 0)
              : (snapshot.estimate?.idr.subtotalWhenPrimaryActiveIdr ?? 0),
          feedbackNotes,
        }),
      });
      const data = (await res.json()) as {
        approved?: boolean;
        approval?: ProductionApprovalRecord;
        error?: string;
      };
      if (res.ok && data.approved && data.approval) {
        setSnapshot((prev) => ({ ...prev, approval: data.approval! }));
        setActionBanner({
          tone: "ok",
          text: snapshot.paidVideoGenerationEnabled
            ? isId
              ? "Stage 5 Production Approval berhasil disimpan persisten di Supabase ($0.00 / Rp 0). Paid Video Gen: ON — generasi baru berjalan setelah Anda menekan tombol Generate/Dispatch."
              : "Stage 5 Production Approval saved persistently to Supabase ($0.00 / Rp 0). Paid Video Gen: ON — generation only starts after you click Generate/Dispatch."
            : isId
              ? "Stage 5 Production Approval berhasil disimpan persisten di Supabase. Paid generation tetap terkunci OFF ($0.00 / Rp 0)."
              : "Stage 5 Production Approval saved persistently to Supabase. Paid generation remains locked OFF ($0.00 / Rp 0).",
        });
      } else {
        setActionBanner({
          tone: "err",
          text: data.error ?? "Failed to save Stage 5 approval.",
        });
      }
    } catch (err) {
      setActionBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error.",
      });
    } finally {
      setSubmittingApproval(false);
    }
  };

  const handleCreatePersistentPlan = async (forceNewRunKey = false) => {
    if (!snapshot.project) return;
    setCreatingPlan(true);
    setActionBanner(null);
    try {
      const customRunKey = forceNewRunKey
        ? `plan-${snapshot.project.id.slice(0, 8)}-${selectedVideoProvider}-${Date.now().toString(36).slice(-5)}`
        : undefined;
      const res = await fetch("/api/production/start", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          projectId: snapshot.project.id,
          mode: "plan_only",
          audioMode: selectedAudioMode,
          ...(customRunKey ? { runKey: customRunKey } : {}),
          videoProvider: selectedVideoProvider,
          videoModel: selectedVideoModel,
        }),
      });
      const data = (await res.json()) as {
        run?: ProductionRoomSnapshot["activeRun"];
        clips?: ProductionRoomSnapshot["clips"];
        timeline?: ProductionTimelineRecord;
        selectedVideoProvider?: VideoProviderId;
        selectedVideoModel?: string;
        error?: string;
      };
      if (res.ok && data.run) {
        setSnapshot((prev) => ({
          ...prev,
          activeRun: data.run!,
          clips: data.clips ?? prev.clips,
          timeline: data.timeline ?? prev.timeline,
          activeRunVideoProvider:
            data.selectedVideoProvider ?? selectedVideoProvider,
          activeRunVideoModel: data.selectedVideoModel ?? selectedVideoModel,
        }));
        const provDisplay =
          (data.selectedVideoProvider ?? selectedVideoProvider) === "kiosapi_id"
            ? "Kiosapi.id"
            : "KiosAPI.com";
        const modelDisplay = data.selectedVideoModel ?? selectedVideoModel;
        setActionBanner({
          tone: "ok",
          text: isId
            ? `Rencana produksi & klip 4–12s tersimpan di Supabase untuk ${provDisplay} (${modelDisplay}) ($0.00 / Rp 0). Tidak ada panggilan API berbayar.`
            : `Production run & 4–12s clip plan saved to Supabase for ${provDisplay} (${modelDisplay}) ($0.00 / Rp 0). Zero paid API calls invoked.`,
        });
        if (!forceNewRunKey) {
          startTransition(() => setActiveTab("orchestrator"));
        }
      } else {
        setActionBanner({
          tone: "warn",
          text: data.error ?? "Unable to create persistent plan.",
        });
      }
    } catch (err) {
      setActionBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error.",
      });
    } finally {
      setCreatingPlan(false);
    }
  };

  const handleDispatchLiveAttempt = async (mode: "dispatch_live" | "retry_failed") => {
    if (!snapshot.project) return;
    setDispatchingMode(mode);
    setActionBanner(null);
    try {
      const dispatchProvider =
        hasBoundClipsOnActiveRun && snapshot.activeRunVideoProvider
          ? snapshot.activeRunVideoProvider
          : selectedVideoProvider;
      const dispatchModel =
        hasBoundClipsOnActiveRun && snapshot.activeRunVideoModel
          ? snapshot.activeRunVideoModel
          : selectedVideoModel;
      const res = await fetch("/api/production/start", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          projectId: snapshot.project.id,
          productionRunId: snapshot.activeRun?.id ?? null,
          mode,
          audioMode: snapshot.activeRun?.audioMode ?? selectedAudioMode,
          videoProvider: dispatchProvider,
          videoModel: dispatchModel,
        }),
      });
      const data = (await res.json()) as {
        code?: string;
        error?: string;
        selectedVideoProvider?: VideoProviderId;
        selectedVideoModel?: string;
        outcomes?: Array<{
          clipOrder?: number;
          action?: string;
          errorCode?: string | null;
          errorMessage?: string | null;
        }>;
      };
      if (res.status === 409 && data.code === "PAID_GENERATION_DISABLED") {
        setActionBanner({
          tone: "warn",
          text: isId
            ? "Terkunci oleh server (`PAID_VIDEO_GENERATION_ENABLED=false`, HTTP 409). Nol panggilan KiosAPI.com / Kiosapi.id dilakukan ($0.00 / Rp 0)."
            : data.error ??
              "Blocked at server boundary (`PAID_VIDEO_GENERATION_ENABLED=false`, HTTP 409). Zero paid calls made.",
        });
      } else if (!res.ok) {
        setActionBanner({
          tone: "err",
          text: data.error ?? `Dispatch rejected (HTTP ${res.status}).`,
        });
      } else {
        const provLabel =
          (data.selectedVideoProvider ?? dispatchProvider) === "kiosapi_id"
            ? "Kiosapi.id"
            : "KiosAPI.com";
        const modelLabel = data.selectedVideoModel ?? dispatchModel;
        const outcomes = Array.isArray(data.outcomes) ? data.outcomes : [];
        const submittedCount = outcomes.filter((o) => o.action === "submitted").length;
        const maxAttemptsCount = outcomes.filter(
          (o) => o.action === "max_attempts_reached"
        ).length;
        const failedOutcomes = outcomes.filter((o) => o.action === "failed");
        const inFlightCount = outcomes.filter(
          (o) => o.action === "deduplicated_in_flight"
        ).length;

        if (outcomes.length > 0 && submittedCount === 0) {
          if (failedOutcomes.length > 0) {
            const firstErr =
              failedOutcomes[0]?.errorMessage ??
              (isId ? "Gagal mengirim klip ke provider terpilih." : "Failed to submit clips.");
            setActionBanner({
              tone: "err",
              text: isId
                ? `0 klip berhasil dikirim via ${provLabel} (${modelLabel}); ${failedOutcomes.length} klip gagal: ${firstErr}`
                : `0 clips submitted via ${provLabel} (${modelLabel}); ${failedOutcomes.length} failed: ${firstErr}`,
            });
          } else if (maxAttemptsCount > 0) {
            setActionBanner({
              tone: "warn",
              text: isId
                ? `0 klip dikirim karena ${maxAttemptsCount} klip sudah mencapai batas percobaan (3/3). Klik "Pulihkan Klip Gagal ($0)" di bagian atas terlebih dahulu untuk mereset hitungan percobaan klip yang belum terkirim, lalu klik Dispatch lagi.`
                : `0 clips submitted because ${maxAttemptsCount} clip(s) reached the 3/3 attempt limit. Click "Recover Incomplete Clips ($0)" at the top first to reset unsubmitted attempts, then click Dispatch again.`,
            });
          } else if (mode === "retry_failed" && inFlightCount > 0) {
            setActionBanner({
              tone: "warn",
              text: isId
                ? `0 klip berstatus "failed" untuk dicoba ulang. Untuk mengirim klip berstatus "queued", gunakan tombol "Dispatch Live Clips (${provLabel} · ${modelLabel})".`
                : `0 clips in "failed" state to retry. To dispatch "queued" clips, click "Dispatch Live Clips (${provLabel} · ${modelLabel})".`,
            });
          } else {
            setActionBanner({
              tone: "warn",
              text: isId
                ? `Tidak ada klip baru yang perlu dikirim melalui ${provLabel} (${modelLabel}) — seluruh klip yang tersisa sudah selesai atau sedang diproses.`
                : `No new clips submitted via ${provLabel} (${modelLabel}) — remaining clips are already completed or in flight.`,
            });
          }
        } else {
          setActionBanner({
            tone: "ok",
            text: isId
              ? `${submittedCount > 0 ? `${submittedCount} klip` : "Klip"} dikirim melalui ${provLabel} (${modelLabel}) secara asynchronous. Tidak ada auto-failover; polling otomatis & auto-assembly FFmpeg aktif.`
              : `${submittedCount > 0 ? `${submittedCount} clip(s)` : "Clips"} submitted asynchronously via ${provLabel} (${modelLabel}). No auto-failover; automatic polling & FFmpeg auto-assembly active.`,
          });
        }
        await refreshProductionSnapshot();
      }
    } catch (err) {
      setActionBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error.",
      });
    } finally {
      setDispatchingMode(null);
    }
  };

  /**
   * Single-flow owner-approved production launcher:
   * 1) Persists Stage 5 approval (explicitly requires all 5 checkboxes including cost estimate)
   * 2) Initializes or reuses the persistent 4–12s clip plan
   * 3) Submits MiniMax H3 async video tasks (`dispatch_live`)
   * 4) Transitions to Stage 6 where auto-poll -> archive -> auto-subtitles/FFmpeg assembly -> final player run automatically.
   */
  const handleApproveAndGenerateAnime = async () => {
    if (!snapshot.project || !allFiveChecked) return;
    if (isActiveRunCompleted && !confirmRegenerateCompletedRun) {
      setActionBanner({
        tone: "warn",
        text: isId
          ? "Episode ini sudah selesai (completed). Buka Stage 7 untuk melihat hasil, atau centang konfirmasi versi baru berbayar terlebih dahulu jika memang ingin generate ulang."
          : "This episode is already completed. Open Stage 7 to view results, or tick the explicit paid re-generation checkbox first.",
      });
      return;
    }
    if (isRunCurrentlyInProgress) {
      setActionBanner({
        tone: "warn",
        text: isId
          ? "Produksi sedang berjalan atau menunggu perakitan FFmpeg. Pantau progresnya di Stage 6 agar tidak mengirim klip ganda."
          : "Production is already in progress or assembling. Monitor progress in Stage 6 to avoid duplicate clip dispatch.",
      });
      startTransition(() => setActiveTab("orchestrator"));
      return;
    }
    const confirmedDuplicatePaid = Boolean(
      isActiveRunCompleted && confirmRegenerateCompletedRun
    );
    setDispatchingMode("dispatch_live");
    setActionBanner(null);
    try {
      // 1) Persist Stage 5 approval if not yet saved
      if (!isApprovedPersisted) {
        const approveRes = await fetch("/api/production/approve", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            projectId: snapshot.project.id,
            productionRunId: snapshot.activeRun?.id ?? null,
            creativeApproved: gateCreative,
            characterDesignApproved: gateCharacter,
            voiceAssignmentApproved: gateVoice,
            productionPlanApproved: gatePlan,
            costEstimateApproved: gateCost,
            estimatedCostUsd: snapshot.estimate?.usd.subtotalUsd ?? 0,
            estimatedCostIdr:
              snapshot.activeVideoProvider === "kiosapi_id"
                ? (snapshot.estimate?.idr.subtotalWhenFallbackActiveIdr ?? 0)
                : (snapshot.estimate?.idr.subtotalWhenPrimaryActiveIdr ?? 0),
            feedbackNotes,
          }),
        });
        const approveData = (await approveRes.json()) as {
          approved?: boolean;
          approval?: ProductionApprovalRecord;
          error?: string;
        };
        if (!approveRes.ok || !approveData.approved) {
          setActionBanner({
            tone: "err",
            text: approveData.error ?? "Failed to save Stage 5 owner approval.",
          });
          return;
        }
        if (approveData.approval) {
          setSnapshot((prev) => ({ ...prev, approval: approveData.approval! }));
        }
      }

      // 2) Ensure persistent run & 4–12s clip plan exist (completed runs are immutable, so allocate a new run!)
      let targetRunId =
        snapshot.activeRun && snapshot.activeRun.status !== "completed"
          ? snapshot.activeRun.id
          : null;
      if (!targetRunId) {
        const planRes = await fetch("/api/production/start", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            projectId: snapshot.project.id,
            mode: "plan_only",
            audioMode: selectedAudioMode,
            videoProvider: selectedVideoProvider,
            videoModel: selectedVideoModel,
            ...(voiceProviders.length > 0
              ? {
                  voiceProvider: selectedVoiceProvider,
                  voiceModel: selectedVoiceModel,
                }
              : {}),
          }),
        });
        const planData = (await planRes.json()) as {
          run?: ProductionRoomSnapshot["activeRun"];
          clips?: ProductionRoomSnapshot["clips"];
          timeline?: ProductionTimelineRecord;
          selectedVideoProvider?: VideoProviderId;
          selectedVideoModel?: string;
          error?: string;
        };
        if (!planRes.ok || !planData.run) {
          setActionBanner({
            tone: "err",
            text: planData.error ?? "Unable to initialize production plan.",
          });
          return;
        }
        targetRunId = planData.run.id;
        setSnapshot((prev) => ({
          ...prev,
          activeRun: planData.run!,
          clips: planData.clips ?? prev.clips,
          timeline: planData.timeline ?? prev.timeline,
          activeRunVideoProvider:
            planData.selectedVideoProvider ?? selectedVideoProvider,
          activeRunVideoModel: planData.selectedVideoModel ?? selectedVideoModel,
        }));
      }

      // 3) Dispatch asynchronous video generation STRICTLY via owner-selected provider & model (zero auto-failover!)
      const effectiveDispatchProvider =
        hasBoundClipsOnActiveRun && snapshot.activeRunVideoProvider
          ? snapshot.activeRunVideoProvider
          : selectedVideoProvider;
      const effectiveDispatchModel =
        hasBoundClipsOnActiveRun && snapshot.activeRunVideoModel
          ? snapshot.activeRunVideoModel
          : selectedVideoModel;
      const dispatchRes = await fetch("/api/production/start", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          projectId: snapshot.project.id,
          productionRunId: targetRunId,
          mode: "dispatch_live",
          audioMode: snapshot.activeRun?.audioMode ?? selectedAudioMode,
          videoProvider: effectiveDispatchProvider,
          videoModel: effectiveDispatchModel,
          ...(confirmedDuplicatePaid ? { confirmDuplicatePaidRun: true } : {}),
        }),
      });
      const dispatchData = (await dispatchRes.json()) as {
        code?: string;
        error?: string;
        outcomes?: Array<{
          action?: string;
          errorMessage?: string | null;
        }>;
      };
      if (dispatchRes.status === 409 && dispatchData.code === "PAID_GENERATION_DISABLED") {
        setActionBanner({
          tone: "warn",
          text: isId
            ? "Stage 5 & rencana klip tersimpan ($0.00), tetapi paid video gate server masih OFF (`SHAA_ENABLE_PAID_VIDEO_GENERATION=false`). Aktifkan flag server saat siap menjalankan generasi MiniMax H3 nyata."
            : "Stage 5 & clip plan saved ($0.00), while the server paid video gate is still OFF (`SHAA_ENABLE_PAID_VIDEO_GENERATION=false`). Enable the server flag when ready for live MiniMax H3 generation.",
        });
        startTransition(() => setActiveTab("orchestrator"));
        return;
      }
      if (!dispatchRes.ok) {
        setActionBanner({
          tone: "err",
          text: dispatchData.error ?? `Dispatch rejected (HTTP ${dispatchRes.status}).`,
        });
        return;
      }

      const dispatchOutcomes = Array.isArray(dispatchData.outcomes)
        ? dispatchData.outcomes
        : [];
      const submittedNow = dispatchOutcomes.filter((o) => o.action === "submitted").length;
      const maxAttNow = dispatchOutcomes.filter(
        (o) => o.action === "max_attempts_reached"
      ).length;
      const failedNow = dispatchOutcomes.filter((o) => o.action === "failed");
      const provDisplay =
        effectiveDispatchProvider === "kiosapi_id" ? "Kiosapi.id" : "KiosAPI.com";

      if (dispatchOutcomes.length > 0 && submittedNow === 0) {
        setActionBanner({
          tone: failedNow.length > 0 ? "err" : "warn",
          text:
            failedNow.length > 0
              ? isId
                ? `0 klip dikirim melalui ${provDisplay} (${effectiveDispatchModel}); ${failedNow.length} klip gagal: ${failedNow[0]?.errorMessage ?? "Provider error"}`
                : `0 clips submitted via ${provDisplay} (${effectiveDispatchModel}); ${failedNow.length} failed: ${failedNow[0]?.errorMessage ?? "Provider error"}`
              : maxAttNow > 0
                ? isId
                  ? `0 klip dikirim karena ${maxAttNow} klip mencapai batas percobaan (3/3). Klik "Pulihkan Klip Gagal ($0)" terlebih dahulu lalu Dispatch ulang.`
                  : `0 clips submitted because ${maxAttNow} clip(s) hit the 3/3 attempt limit. Click "Recover Incomplete Clips ($0)" first, then dispatch again.`
                : isId
                  ? `Tidak ada klip baru yang perlu dikirim melalui ${provDisplay} (${effectiveDispatchModel}).`
                  : `No new clips needed submission via ${provDisplay} (${effectiveDispatchModel}).`,
        });
      } else {
        setActionBanner({
          tone: "ok",
          text: isId
            ? `Produksi anime via ${provDisplay} (${effectiveDispatchModel}) dimulai (${submittedNow > 0 ? `${submittedNow} klip dikirim` : "aktif"})! Polling klip, pengarsipan Storage, dan auto-enqueue FFmpeg berjalan otomatis.`
            : `Anime production via ${provDisplay} (${effectiveDispatchModel}) started (${submittedNow > 0 ? `${submittedNow} clips submitted` : "active"})! Polling, Storage archival, and FFmpeg assembly enqueue are now running.`,
        });
      }
      await refreshProductionSnapshot();
      startTransition(() => setActiveTab("orchestrator"));
    } catch (err) {
      setActionBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error.",
      });
    } finally {
      setDispatchingMode(null);
    }
  };

  const handleGenerateSubtitlePreview = async () => {
    if (!snapshot.project) return;
    setLoadingSubPreview(true);
    setActionBanner(null);
    try {
      const res = await fetch("/api/production/subtitles", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          projectId: snapshot.project.id,
          language: subLang,
          includeSpeakerPrefix: false,
        }),
      });
      const data = (await res.json()) as {
        language?: "id" | "en";
        cueCount?: number;
        byteLength?: number;
        suggestedStoragePath?: string;
        content?: string;
        error?: string;
      };
      if (!res.ok || !data.content) {
        setActionBanner({
          tone: "warn",
          text: data.error ?? "Failed to generate .ass subtitle preview.",
        });
        return;
      }
      setSubtitlePreview({
        language: data.language === "en" ? "en" : "id",
        cueCount: data.cueCount ?? 0,
        byteLength: data.byteLength ?? data.content.length,
        suggestedStoragePath: data.suggestedStoragePath ?? "subtitles.ass",
        content: data.content,
      });
      setActionBanner({
        tone: "ok",
        text: isId
          ? `Pratinjau subtitle anime .ass (${(data.language ?? subLang).toUpperCase()}, ${data.cueCount ?? 0} cue) siap — $0.00 / Rp 0.`
          : `Anime .ass subtitle preview (${(data.language ?? subLang).toUpperCase()}, ${data.cueCount ?? 0} cues) generated — $0.00 / Rp 0.`,
      });
    } catch (err) {
      setActionBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error.",
      });
    } finally {
      setLoadingSubPreview(false);
    }
  };

  const handleDownloadSubtitleBlob = () => {
    if (!subtitlePreview || !snapshot.project) return;
    const blob = new Blob([subtitlePreview.content], {
      type: "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeSlug = snapshot.project.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "shaa-episode";
    a.href = url;
    a.download = `${safeSlug}-${subtitlePreview.language}.ass`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleLoadSignedVideo = async (download = false) => {
    if (!snapshot.finalVideoAsset) return;
    setLoadingSignedUrl(true);
    try {
      const query = download ? "?download=1&ttl=300" : "?ttl=300";
      const res = await fetch(
        `/api/production/assets/${encodeURIComponent(snapshot.finalVideoAsset.id)}/url${query}`,
        { headers: { Accept: "application/json" } }
      );
      const data = (await res.json()) as {
        signedUrl?: string;
        expiresAt?: string;
        error?: string;
      };
      if (res.ok && data.signedUrl) {
        if (download) {
          window.open(data.signedUrl, "_blank", "noopener,noreferrer");
        } else {
          setSignedVideoUrl(data.signedUrl);
          setSignedExpiresAt(data.expiresAt ?? null);
        }
      } else {
        setActionBanner({
          tone: "err",
          text: data.error ?? "Failed to issue private signed URL.",
        });
      }
    } catch (err) {
      setActionBanner({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error.",
      });
    } finally {
      setLoadingSignedUrl(false);
    }
  };

  const tabs: Array<{ id: ActiveTab; label: string; icon: typeof ClipboardCheck }> = [
    {
      id: "plan",
      label: isId ? "Stage 5 · Plan & Approval" : "Stage 5 · Plan & Approval",
      icon: ClipboardCheck,
    },
    {
      id: "orchestrator",
      label: isId ? "Stage 6 · Orchestrator & Klip" : "Stage 6 · Orchestrator & Clips",
      icon: Cpu,
    },
    {
      id: "timeline",
      label: isId ? "Timeline Editor" : "Timeline Editor",
      icon: Layers,
    },
    {
      id: "player",
      label: isId ? "Stage 7 · Player & Publishing" : "Stage 7 · Player & Publishing",
      icon: Video,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Workflow Breadcrumb & Quick Links */}
      <nav
        aria-label="Studio workflow"
        className="flex flex-wrap items-center gap-2 text-[11px] font-semibold"
      >
        <Link
          href="/create"
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.04] border border-white/10 text-gray-300 hover:text-white hover:border-white/25 transition-colors"
        >
          1. Create (/create)
        </Link>
        <ArrowRight className="h-3 w-3 text-gray-500" />
        <Link
          href={
            snapshot.project
              ? `/review?project=${encodeURIComponent(snapshot.project.id)}`
              : "/review"
          }
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.04] border border-white/10 text-gray-300 hover:text-white hover:border-white/25 transition-colors"
        >
          2–4. Creative Review (/review)
        </Link>
        <ArrowRight className="h-3 w-3 text-gray-500" />
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#E11D48]/20 border border-[#E11D48]/50 text-white">
          <Cpu className="h-3 w-3 text-[#E11D48]" />
          5–7. Production Room (/production)
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          <Link
            href="/usage"
            className="px-2.5 py-1 rounded-full bg-white/[0.03] border border-white/10 text-gray-400 hover:text-white transition-colors"
          >
            Usage
          </Link>
          <Link
            href="/settings"
            className="px-2.5 py-1 rounded-full bg-white/[0.03] border border-white/10 text-gray-400 hover:text-white transition-colors"
          >
            Settings
          </Link>
        </div>
      </nav>

      {/* Production Control Center: Owner-Controlled Provider Selection, Safe Cancellation & Recovery */}
      <ProductionRunLifecycleControls
        lang={lang}
        projectId={snapshot.project?.id ?? null}
        activeRun={
          snapshot.activeRun
            ? {
                id: snapshot.activeRun.id,
                status: snapshot.activeRun.status,
                stage: snapshot.activeRun.stage,
                totalClips: snapshot.activeRun.totalClips,
                completedClips: snapshot.activeRun.completedClips,
                failedClips: snapshot.activeRun.failedClips,
                reconcilingClips: snapshot.activeRun.reconcilingClips,
                errorCode: snapshot.activeRun.errorCode,
                errorMessage: snapshot.activeRun.errorMessage,
              }
            : null
        }
        initialSelection={resolvedProviderSelection}
        syncedVideoProvider={selectedVideoProvider}
        syncedVideoModel={selectedVideoModel}
        syncedVoiceProvider={selectedVoiceProvider}
        syncedVoiceModel={selectedVoiceModel}
        videoSelectionLocked={hasBoundClipsOnActiveRun}
        hasExhaustedQueuedClips={snapshot.clips.some(
          (c) => c.status === "queued" && c.attemptCount > 0 && !c.videoProviderJobId
        )}
        onSelectionApplied={(sel) => {
          if (!hasBoundClipsOnActiveRun) {
            setSelectedVideoProvider(sel.videoProvider);
            setSelectedVideoModel(sel.videoModel);
          }
          setSelectedVoiceProvider(sel.ttsProvider);
          setSelectedVoiceModel(sel.ttsModel);
          setSnapshot((prev) => ({
            ...prev,
            activeVideoProvider: sel.videoProvider,
            activeRunVideoProvider: hasBoundClipsOnActiveRun
              ? prev.activeRunVideoProvider
              : sel.videoProvider,
            activeRunVideoModel: hasBoundClipsOnActiveRun
              ? prev.activeRunVideoModel
              : sel.videoModel,
            activeVoiceProvider: sel.ttsProvider,
            activeRunVoiceProvider: sel.ttsProvider,
            activeRunVoiceModel: sel.ttsModel,
          }));
        }}
        onRefreshSnapshot={refreshProductionSnapshot}
      />

      {/* Multi-Project Switcher */}
      {snapshot.availableProjects.length > 0 && (
        <section className="studio-card rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-gray-200 flex items-center gap-2">
              <Film className="h-3.5 w-3.5 text-[#E11D48]" />
              {isId ? "Pilih Proyek:" : "Select Project:"}
            </span>
            <Link
              href="/create"
              className="text-[11px] font-semibold text-[#FBBF24] hover:underline"
            >
              + {isId ? "Proyek Baru" : "New Project"}
            </Link>
          </div>
          <div className="flex flex-wrap gap-2">
            {snapshot.availableProjects.map((p) => {
              const isCurrent = snapshot.project?.id === p.id;
              return (
                <Link
                  key={p.id}
                  href={`/production?project=${encodeURIComponent(p.id)}`}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                    isCurrent
                      ? "bg-[#E11D48] border-[#E11D48] text-white"
                      : "bg-[#090A0F] border-white/10 text-gray-300 hover:text-white hover:border-white/25"
                  }`}
                >
                  {p.title}
                  {p.episodeNumber
                    ? ` · EP ${String(p.episodeNumber).padStart(2, "0")}`
                    : ""}
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {/* Global Safety & Pipeline Status Strip */}
      <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border ${
            snapshot.paidVideoGenerationEnabled
              ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
              : "bg-white/[0.04] border-white/10 text-gray-200"
          }`}
        >
          <ShieldCheck
            className={`h-3.5 w-3.5 ${
              snapshot.paidVideoGenerationEnabled
                ? "text-emerald-300"
                : "text-[#F59E0B]"
            }`}
          />
          {snapshot.paidVideoGenerationEnabled
            ? "Paid Video Gen: ON"
            : "Paid Video Gen: OFF"}
        </span>
        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border ${
            snapshot.paidVoiceGenerationEnabled
              ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
              : "bg-white/[0.04] border-white/10 text-gray-200"
          }`}
        >
          <Mic
            className={`h-3.5 w-3.5 ${
              snapshot.paidVoiceGenerationEnabled
                ? "text-emerald-300"
                : "text-[#F59E0B]"
            }`}
          />
          {snapshot.paidVoiceGenerationEnabled
            ? "Paid Voice Gen: ON"
            : "Paid Voice Gen: OFF"}
        </span>
        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border ${
            snapshot.activeVideoProvider === "kiosapi_id"
              ? "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35"
              : "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
          }`}
        >
          <Film className="h-3.5 w-3.5" />
          {providerLabels.activeBadgeText}
        </span>
        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border ${
            snapshot.ffmpegAvailable
              ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
              : "bg-white/[0.04] text-gray-300 border-white/12"
          }`}
        >
          <Terminal className="h-3.5 w-3.5" />
          {snapshot.ffmpegAvailable
            ? "Local FFmpeg: Ready"
            : snapshot.ffmpegInstallHint.includes("Vercel Serverless")
              ? isId
                ? "FFmpeg Worker: Lokal Manual (Terminal)"
                : "FFmpeg Worker: Local Manual (Terminal)"
              : isId
                ? "Local FFmpeg: Belum Terpasang"
                : "Local FFmpeg: Not Installed"}
        </span>
        {shouldAutoPollCloudWorker && (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full border bg-sky-500/15 text-sky-300 border-sky-500/35">
            <RefreshCw className="h-3 w-3 animate-spin" />
            {isId
              ? `Auto-sync Worker Lokal aktif (5 dtk)${lastSyncedAt ? ` · ${new Date(lastSyncedAt).toLocaleTimeString()}` : ""}`
              : `Local Worker live sync (5s)${lastSyncedAt ? ` · ${new Date(lastSyncedAt).toLocaleTimeString()}` : ""}`}
          </span>
        )}
      </div>

      {/* Pending Phase 4 Migration Banner (graceful degradation) */}
      {!snapshot.phase4TablesReady && (
        <div className="rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/30 px-4 py-3 text-xs text-[#FBBF24] leading-relaxed flex items-start gap-2.5">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            {isId
              ? "Migrasi SQL Phase 4 (`supabase/migrations/20261206000006_phase4_anime_production.sql`) belum dijalankan di Supabase. Halaman tetap berjalan aman dalam mode baca/pratinjau tanpa error."
              : "Phase 4 SQL migration (`supabase/migrations/20261206000006_phase4_anime_production.sql`) has not been applied in Supabase yet. Displaying safe read-only preview mode."}
          </span>
        </div>
      )}

      {actionBanner && (
        <div
          role="status"
          className={`rounded-xl px-4 py-3 text-xs flex items-start gap-2 border ${
            actionBanner.tone === "ok"
              ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
              : actionBanner.tone === "warn"
                ? "bg-[#F59E0B]/15 border-[#F59E0B]/35 text-[#FBBF24]"
                : "bg-rose-500/15 border-rose-500/40 text-rose-200"
          }`}
        >
          {actionBanner.tone === "ok" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          ) : actionBanner.tone === "warn" ? (
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          ) : (
            <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          )}
          <span>{actionBanner.text}</span>
        </div>
      )}

      {/* Stage Navigation Tabs */}
      <nav
        aria-label="Production stages"
        className="flex flex-wrap gap-2 border-b border-white/10 pb-3"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => startTransition(() => setActiveTab(tab.id))}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold border transition-colors cursor-pointer ${
                active
                  ? "bg-[#E11D48] text-white border-[#E11D48]"
                  : "bg-[#14161D] text-gray-300 border-white/10 hover:text-white hover:border-white/25"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* ===================================================================== */}
      {/* TAB 1: STAGE 5 — PRODUCTION PLANNING & 5-CHECKPOINT APPROVAL GATE     */}
      {/* ===================================================================== */}
      {activeTab === "plan" && (
        <div className="space-y-6">
          {/* Project & Episode Summary */}
          <section className="studio-card rounded-2xl p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div>
                <p className="text-[11px] uppercase tracking-wider text-[#F59E0B] font-semibold">
                  {isId ? "Proyek & Episode Aktif" : "Active Project & Episode"}
                </p>
                <h2 className="text-xl font-extrabold text-white mt-0.5">
                  {snapshot.project
                    ? `${snapshot.project.title}${
                        snapshot.project.episodeNumber
                          ? ` · EP ${String(snapshot.project.episodeNumber).padStart(2, "0")}`
                          : ""
                      }`
                    : isId
                      ? "Belum Ada Proyek Anime di Database"
                      : "No Anime Project Created Yet"}
                </h2>
                <p className="text-xs text-gray-400 mt-1 max-w-3xl leading-relaxed">
                  {snapshot.project
                    ? snapshot.project.storySummary || "—"
                    : isId
                      ? "Selesaikan Stage 1–4 pada halaman Create New Anime dan Creative Review untuk memuat judul episode, ringkasan cerita, storyboard, dan pembagian klip 4–12 detik."
                      : "Complete Stages 1–4 in Create New Anime and Creative Review to populate episode title, story summary, storyboards, and 4–12s clips."}
                </p>
              </div>
              {snapshot.project ? (
                <div className="flex flex-wrap items-center gap-2 shrink-0 text-[11px] font-semibold">
                  <span
                    className={`px-2.5 py-1 rounded-full border ${
                      snapshot.stage3CreativeApprovalStatus === "approved"
                        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                        : "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35"
                    }`}
                  >
                    Stage 3: {snapshot.stage3CreativeApprovalStatus}
                  </span>
                  <span
                    className={`px-2.5 py-1 rounded-full border ${
                      snapshot.stage4CharactersApproved
                        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                        : "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35"
                    }`}
                  >
                    {snapshot.stage4CharactersApproved
                      ? "Stage 4 Cast: Locked"
                      : "Stage 4 Cast: Pending"}
                  </span>
                  <Link
                    href={`/review?project=${encodeURIComponent(snapshot.project.id)}`}
                    className="px-3 py-1 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 text-gray-200 transition-colors"
                  >
                    {isId ? "Edit di /review" : "Edit in /review"}
                  </Link>
                </div>
              ) : (
                <Link
                  href="/create"
                  className="inline-flex items-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-4 py-2 text-xs font-bold text-white shrink-0"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{isId ? "Ke Create New Anime" : "Go to Create New Anime"}</span>
                </Link>
              )}
            </div>

            {snapshot.project && activeResolutionPlan && (() => {
              const effCast = snapshot.project.mainCastSlugs ?? [
                snapshot.project.presenterSlug ?? "neoz",
              ];
              const plan = activeResolutionPlan;
              return (
                <div className="rounded-xl bg-[#090A0F] border border-white/8 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="font-mono text-gray-300">
                    Cast ({effCast.length}):{" "}
                    <strong className="text-white">{effCast.join(", ")}</strong> ·
                    Presenter:{" "}
                    <strong className="text-[#FBBF24]">
                      {snapshot.project.presenterSlugs &&
                      snapshot.project.presenterSlugs.length > 0
                        ? snapshot.project.presenterSlugs.join(" + ")
                        : snapshot.project.presenterSlug ??
                          (isId ? "Tanpa Presenter" : "None")}
                    </strong>
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                      plan.isUpscaled
                        ? "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40"
                        : "bg-white/[0.05] text-gray-300 border-white/10"
                    }`}
                  >
                    {plan.conversionLabel}
                  </span>
                </div>
              );
            })()}

            {snapshot.project &&
              snapshot.project.contentType === "informational" &&
              snapshot.project.informationalSelection && (() => {
                const infoSel = snapshot.project.informationalSelection!;
                return (
                  <div className="rounded-xl bg-[#090A0F] border border-[#F59E0B]/25 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="text-gray-300">
                      <strong className="text-[#FBBF24]">
                        {isId ? "Fokus Riset:" : "Research Focus:"}
                      </strong>{" "}
                      <strong className="text-white">{infoSel.primaryCategory}</strong>
                      {infoSel.supportingCategories.length > 0
                        ? ` (+ ${infoSel.supportingCategories.join(", ")})`
                        : ""}{" "}
                      ·{" "}
                      <strong className="text-sky-300">
                        {isId ? "Gaya Narasi:" : "Presentation:"}
                      </strong>{" "}
                      {getPresentationStyleLabel(infoSel.primaryPresentationStyle, lang)}
                      {infoSel.supportingPresentationStyle
                        ? ` + ${getPresentationStyleLabel(infoSel.supportingPresentationStyle, lang)}`
                        : ""}
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border bg-white/[0.05] text-gray-300 border-white/10">
                      {infoSel.selectionMode === "auto"
                        ? infoSel.ownerOverridden
                          ? isId
                            ? "Auto AI (Disesuaikan Owner)"
                            : "Auto AI (Owner Overridden)"
                          : isId
                            ? "Auto — Direkomendasikan AI"
                            : "Auto — AI Recommended"
                        : isId
                          ? "Manual Owner"
                          : "Owner Manual"}
                    </span>
                  </div>
                );
              })()}

            {snapshot.project && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="rounded-xl bg-[#090A0F] border border-white/8 p-3">
                  <span className="text-[10px] text-gray-400 block">
                    {isId ? "Gen → Export Resolusi" : "Gen → Export Res"}
                  </span>
                  <span className="font-mono font-bold text-white">
                    {snapshot.project.generationResolution ??
                      (snapshot.project.targetResolution === "720p" ? "768P" : "2K")}{" "}
                    → {snapshot.project.targetResolution.toUpperCase()} · 24 FPS
                  </span>
                  <span className="text-[10px] text-gray-500 block mt-0.5">
                    {activeResolutionPlan?.conversionLabel ?? ""}
                  </span>
                </div>
                <div className="rounded-xl bg-[#090A0F] border border-white/8 p-3">
                  <span className="text-[10px] text-gray-400 block">Aspect Ratio</span>
                  <span className="font-mono font-bold text-white">
                    {snapshot.project.aspectRatio}
                  </span>
                </div>
                <div className="rounded-xl bg-[#090A0F] border border-white/8 p-3">
                  <span className="text-[10px] text-gray-400 block">
                    {isId ? "Target Durasi" : "Target Duration"}
                  </span>
                  <span className="font-mono font-bold text-white">
                    {snapshot.project.targetDurationSeconds}s
                  </span>
                </div>
                <div className="rounded-xl bg-[#090A0F] border border-white/8 p-3">
                  <span className="text-[10px] text-gray-400 block">
                    {isId ? "Bahasa Dialog / Sub" : "Dialogue / Sub Lang"}
                  </span>
                  <span className="font-mono font-bold text-white uppercase">
                    {snapshot.project.dialogueLanguage} (.ass)
                  </span>
                </div>
              </div>
            )}
          </section>

          {/* Official Mascots Character Identity Lock & Voice Bible Assignment */}
          <section className="studio-card rounded-2xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4 text-[#F59E0B]" />
                <h3 className="text-base font-bold text-white">
                  {isId
                    ? "Character Identity Lock & Voice Assignment (Neoz, Vara, Yuji)"
                    : "Character Identity Lock & Voice Assignment (Neoz, Vara, Yuji)"}
                </h3>
              </div>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                  snapshot.voiceReadiness.ready
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                    : "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35"
                }`}
              >
                {snapshot.voiceReadiness.ready
                  ? isId
                    ? "Voice Bible Disetujui"
                    : "Voice Bible Approved"
                  : isId
                    ? "Voice Approval Diperlukan"
                    : "Voice Approval Required"}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 text-xs">
              {snapshot.characters.map((char) => (
                <div
                  key={char.slug}
                  className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-white text-sm flex items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 rounded-full inline-block"
                        style={{ backgroundColor: char.accentHex }}
                      />
                      {char.name}
                    </span>
                    <span className="text-[10px] font-mono text-emerald-300">
                      {char.identityLocked ? "IDENTITY LOCKED" : "UNLOCKED"}
                    </span>
                  </div>
                  <p className="text-[11px] text-gray-400 leading-relaxed">
                    {char.visualSummary}
                  </p>
                  <div className="pt-2 border-t border-white/8 space-y-1 text-[11px]">
                    <div className="flex justify-between gap-2">
                      <span className="text-gray-500">
                        {isId ? "Ref Gambar:" : "Visual Ref:"}
                      </span>
                      <span
                        className={
                          char.referenceStoragePath ? "text-emerald-300" : "text-gray-400"
                        }
                      >
                        {char.referenceStoragePath
                          ? isId
                            ? "Tersimpan"
                            : "Uploaded"
                          : isId
                            ? "Belum diunggah"
                            : "Not uploaded"}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-gray-500">Voice ID:</span>
                      <span
                        className={`font-mono ${
                          char.voiceApproved ? "text-emerald-300" : "text-[#FBBF24]"
                        }`}
                      >
                        {char.voiceApproved && char.providerVoiceId
                          ? char.providerVoiceId
                          : isId
                            ? "Perlu approval"
                            : "Approval needed"}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {!snapshot.voiceReadiness.ready && (
              <p className="text-[11px] text-[#FBBF24]">
                {isId
                  ? `Tidak ada voice yang dipilih otomatis. Selesaikan persetujuan suara di Voice Audition Studio (/review) untuk: ${snapshot.voiceReadiness.missingSpeakers.join(", ")}.`
                  : `No voice is auto-selected. Approve locked voices in Voice Audition Studio (/review) for: ${snapshot.voiceReadiness.missingSpeakers.join(", ")}.`}
              </p>
            )}
            <div className="pt-2 border-t border-white/8 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-mono text-gray-300">
                {isId ? "Production TTS (KiosAPI.id · audio_assets):" : "Production TTS (KiosAPI.id · audio_assets):"}{" "}
                <strong className="text-emerald-300">
                  {(snapshot.voiceAudioTakes ?? []).length}/
                  {snapshot.scenes.reduce((acc, s) => acc + s.dialogueCues.length, 0)}{" "}
                  {isId ? "dialog selesai" : "lines completed"}
                </strong>{" "}
                · Paid Gate:{" "}
                <strong
                  className={
                    snapshot.paidVoiceGenerationEnabled
                      ? "text-emerald-300"
                      : "text-[#FBBF24]"
                  }
                >
                  {snapshot.paidVoiceGenerationEnabled ? "ON" : "OFF"}
                </strong>
              </span>
              <button
                type="button"
                onClick={() => startTransition(() => setActiveTab("orchestrator"))}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 px-3 py-1.5 font-semibold text-white cursor-pointer"
              >
                <Mic className="h-3.5 w-3.5 text-[#E11D48]" />
                <span>
                  {isId
                    ? "Buka Panel Sintesis Dialog (Stage 6)"
                    : "Open Dialogue TTS Panel (Stage 6)"}
                </span>
              </button>
            </div>
          </section>

          {/* Scenes & Dual-Provider 4–12s Clip Breakdown + Zero-Cost .ass Subtitle Preview */}
          {snapshot.scenes.length > 0 && (
            <section className="studio-card rounded-2xl p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Subtitles className="h-4 w-4 text-[#E11D48]" />
                  <h3 className="text-base font-bold text-white">
                    {isId
                      ? `Daftar Scene, Storyboard, Audio & Subtitle Direction (${snapshot.scenes.length} Scene)`
                      : `Scenes, Storyboards, Audio & Subtitle Direction (${snapshot.scenes.length} Scenes)`}
                  </h3>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <select
                    aria-label="Subtitle language"
                    value={subLang}
                    onChange={(e) => setSubLang(e.target.value === "en" ? "en" : "id")}
                    className="rounded-lg bg-[#090A0F] border border-white/12 px-2.5 py-1.5 text-[11px] text-white font-mono"
                  >
                    <option value="id">ID (.ass)</option>
                    <option value="en">EN (.ass)</option>
                  </select>
                  <button
                    type="button"
                    disabled={loadingSubPreview}
                    onClick={() => void handleGenerateSubtitlePreview()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] border border-white/15 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                  >
                    <Subtitles className="h-3.5 w-3.5 text-[#F59E0B]" />
                    <span>
                      {loadingSubPreview
                        ? isId
                          ? "Membuat .ass..."
                          : "Building .ass..."
                        : isId
                          ? "Preview Subtitle .ass ($0.00)"
                          : "Preview .ass Subtitle ($0.00)"}
                    </span>
                  </button>
                </div>
              </div>

              {subtitlePreview && (
                <div className="rounded-xl bg-[#090A0F] border border-[#F59E0B]/35 p-4 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[11px] text-[#FBBF24]">
                      ASS ({subtitlePreview.language.toUpperCase()}) ·{" "}
                      {subtitlePreview.cueCount} cue · {subtitlePreview.byteLength} bytes ·
                      $0.00
                    </span>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void copyText("ass", subtitlePreview.content)}
                        className="inline-flex items-center gap-1 rounded-md bg-white/[0.06] hover:bg-white/[0.12] px-2.5 py-1 text-[11px] text-gray-200 cursor-pointer"
                      >
                        <Copy className="h-3 w-3" />
                        <span>{copiedKey === "ass" ? "Copied" : "Copy .ass"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadSubtitleBlob}
                        className="inline-flex items-center gap-1 rounded-md bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-[11px] font-bold text-white cursor-pointer"
                      >
                        <Download className="h-3 w-3" />
                        <span>Download .ass</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSubtitlePreview(null)}
                        className="rounded-md bg-white/[0.05] px-2 py-1 text-[11px] text-gray-400 hover:text-white cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                  <pre className="max-h-56 overflow-auto rounded-lg bg-[#050609] border border-white/8 p-3 font-mono text-[10px] text-gray-300 leading-relaxed whitespace-pre-wrap">
                    {subtitlePreview.content}
                  </pre>
                </div>
              )}

              <div className="space-y-2.5 text-xs">
                {snapshot.scenes.map((s) => (
                  <div
                    key={s.sceneId}
                    className="rounded-xl bg-[#090A0F] border border-white/8 p-4 space-y-2"
                  >
                    <div className="flex flex-wrap justify-between gap-2">
                      <span className="font-bold text-white">
                        Scene {s.sceneNumber}: {s.title}
                        {s.environmentLock ? (
                          <span className="ml-2 text-[10px] font-normal text-gray-400">
                            · {s.environmentLock}
                          </span>
                        ) : null}
                      </span>
                      <span className="font-mono text-[#FBBF24]">
                        {s.durationSeconds}s · {s.dialogueCues.length}{" "}
                        {isId ? "dialog" : "lines"}
                        {s.storyboards && s.storyboards.length > 0
                          ? ` · ${s.storyboards.length} panel`
                          : ""}
                      </span>
                    </div>
                    <p className="text-gray-400">{s.promptVisual}</p>
                    <p className="text-[11px] text-gray-500">
                      Audio: {s.audioDirection.mood} · Target {s.audioDirection.targetLufs}{" "}
                      LUFS · Subtitle: {s.subtitleDirection.language.toUpperCase()} (.ass,{" "}
                      {s.subtitleDirection.position})
                    </p>
                    {s.storyboards && s.storyboards.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-1">
                        {s.storyboards.map((p) => (
                          <div
                            key={`${s.sceneId}-p${p.panelOrder}`}
                            className="rounded-lg bg-[#14161D] border border-white/8 p-2 text-[10px] space-y-0.5"
                          >
                            <p className="font-mono text-[#E11D48] font-bold">
                              PANEL #{p.panelOrder} · {p.shotType}
                            </p>
                            <p className="text-gray-300">{p.actionDescription}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Separated USD & IDR Cost Estimation (NO invented exchange rate!) */}
          <section className="studio-card rounded-2xl p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Coins className="h-4 w-4 text-[#F59E0B]" />
              <h3 className="text-base font-bold text-white">
                {isId
                  ? "Estimasi Biaya Terpisah (USD vs IDR — Tanpa Kurs Fiktif)"
                  : "Separated Cost Estimate (USD vs IDR — Zero Invented FX)"}
              </h3>
            </div>
            {(() => {
              const pLabels = providerLabels;
              return (
                <>
                  <div className="rounded-lg bg-[#090A0F] border border-white/8 px-3.5 py-2 text-[11px] text-gray-300 space-y-0.5">
                    <p>
                      <strong className="text-white">{pLabels.activeHeading}:</strong>{" "}
                      <span className="text-[#FBBF24] font-semibold">
                        {pLabels.activeDisplayName} ({pLabels.activeCurrency})
                      </span>
                    </p>
                    <p className="text-gray-400">{pLabels.routingExplanation}</p>
                    <p className="text-[#FBBF24]">{pLabels.costSeparationExplanation}</p>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                    <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-bold text-white">
                          {pLabels.primaryRoleLabel} · KiosAPI.com (USD)
                        </p>
                        <span className="text-[10px] font-mono text-emerald-300">
                          {pLabels.primaryStatusBadge}
                        </span>
                      </div>
                      <p className="text-2xl font-extrabold font-mono text-white">
                        {formatUsd(snapshot.estimate?.usd.subtotalUsd ?? 0)}
                      </p>
                      <div className="space-y-1 text-[11px] text-gray-400 font-mono">
                        <p>
                          Video ({snapshot.estimate?.generationResolution ?? "2K"}):{" "}
                          {formatUsd(snapshot.estimate?.usd.videoPrimaryUsd ?? 0)} ($
                          {(snapshot.estimate?.usd.videoRatePerSecUsd ?? 0.156).toFixed(3)}/s)
                        </p>
                        <p>
                          Processing (LLM):{" "}
                          {formatUsd(snapshot.estimate?.usd.processingLlmUsd ?? 0)}
                        </p>
                        <p>
                          Audio Mixing / BGM / SFX (FFmpeg Lokal): $0.0000
                        </p>
                        {snapshot.estimate?.itemizedOperations?.teaser30s && (
                          <p>
                            Teaser 30s (9:16 Reuse): $0.0000 (ref baru 30s:{" "}
                            {formatUsd(
                              snapshot.estimate.itemizedOperations.teaser30s
                                .standalone30sReferenceUsd
                            )}
                            )
                          </p>
                        )}
                        <p>Local FFmpeg Worker: $0.0000</p>
                      </div>
                    </div>
                    <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-bold text-white">
                          {pLabels.secondaryRoleLabel} · Kiosapi.id (IDR)
                        </p>
                        <span className="text-[10px] font-mono text-[#FBBF24]">
                          {pLabels.secondaryStatusBadge}
                        </span>
                      </div>
                      <p className="text-2xl font-extrabold font-mono text-[#FBBF24]">
                        {formatIdr(
                          snapshot.activeVideoProvider === "kiosapi_id"
                            ? (snapshot.estimate?.idr.subtotalWhenFallbackActiveIdr ?? 0)
                            : (snapshot.estimate?.idr.videoFallbackIdr ?? 0)
                        )}
                      </p>
                      <div className="space-y-1 text-[11px] text-gray-400 font-mono">
                        <p>
                          Voice TTS (IDR):{" "}
                          {formatIdr(snapshot.estimate?.idr.voiceTtsIdr ?? 0)} (Grok TTS
                          xai/grok-tts · Rp 500/1k)
                        </p>
                        <p>
                          Video ({snapshot.estimate?.kiosApiIdOption ?? "2k"}):{" "}
                          {formatIdr(snapshot.estimate?.idr.videoFallbackIdr ?? 0)} (Rp{" "}
                          {(
                            snapshot.estimate?.idr.videoRatePerSecIdr ?? 4000
                          ).toLocaleString("id-ID")}
                          /s)
                        </p>
                        <p>
                          Audio Mixing / BGM / SFX (FFmpeg Lokal): Rp 0
                        </p>
                        {snapshot.estimate?.itemizedOperations?.teaser30s && (
                          <p>
                            Teaser 30s (9:16 Reuse): Rp 0 (ref baru 30s:{" "}
                            {formatIdr(
                              snapshot.estimate.itemizedOperations.teaser30s
                                .standalone30sReferenceIdr
                            )}
                            )
                          </p>
                        )}
                        <p>Local FFmpeg Worker: Rp 0</p>
                      </div>
                    </div>
                  </div>
                </>
              );
            })()}
            <p className="text-[11px] text-gray-400">
              {snapshot.estimate?.resolutionDisclosure ??
                (isId
                  ? "Aturan durasi klip: 4–12 detik per klip agar kompatibel penuh dengan KiosAPI.com (4–15s) dan Kiosapi.id (4–12s). Resolusi 2K didownscale ke 1080p dan 768P didownscale ke 720p @ 24 FPS."
                  : "Clip rule: 4–12s per clip for full compatibility with KiosAPI.com (4–15s) and Kiosapi.id (4–12s). 2K downscales to 1080p and 768P downscales to 720p @ 24 FPS.")}
            </p>
          </section>

          {/* Manual AI Video Provider & Model Selection (Owner-Controlled, Zero Auto-Failover) */}
          {snapshot.project && (
            <ManualVideoProviderSelector
              lang={lang}
              providers={videoProviders}
              selectedProvider={selectedVideoProvider}
              selectedModelId={selectedVideoModel}
              onChange={(prov, modelId) => {
                setSelectedVideoProvider(prov);
                setSelectedVideoModel(modelId);
              }}
              durationSeconds={
                snapshot.estimate?.totalDurationSeconds ??
                snapshot.project.targetDurationSeconds
              }
              sceneCount={snapshot.scenes.length}
              clipCount={snapshot.estimate?.clipCount ?? snapshot.clips.length}
              generationResolution={
                snapshot.project.generationResolution ??
                (snapshot.project.targetResolution === "720p" ? "768P" : "2K")
              }
              exportResolution={snapshot.project.targetResolution}
              aspectRatio={snapshot.project.aspectRatio}
              audioMode={snapshot.activeRun?.audioMode ?? selectedAudioMode}
              dialogueCharCount={snapshot.scenes.reduce(
                (acc, s) =>
                  acc +
                  s.dialogueCues.reduce(
                    (lineSum, d) => lineSum + (d.text?.length ?? 0),
                    0
                  ),
                0
              )}
              locked={hasBoundClipsOnActiveRun}
              onRequestNewRunForSwitch={() => void handleCreatePersistentPlan(true)}
              onVerifyConnections={handleVerifyVideoProviders}
              verifyingConnections={verifyingVideoProviders}
            />
          )}

          {/* Audio Pipeline Mode Selector + Transparent Lip-Sync Disclosure */}
          {snapshot.project && (
            <section className="studio-card rounded-2xl p-5 space-y-3 border border-white/10">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-white">
                    {isId
                      ? "Jalur Audio & Dubbing Karakter"
                      : "Character Voice & Audio Pipeline Mode"}
                  </h3>
                  <p className="text-[11px] text-gray-400 mt-0.5">
                    {isId
                      ? "Grok TTS (Voice Bible) direkomendasikan untuk Bahasa Indonesia jernih & suara konsisten Neoz/Vara/Yuji."
                      : "Grok TTS (Voice Bible) is recommended for clear dialogue and consistent Neoz/Vara/Yuji voices."}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={hasBoundClipsOnActiveRun}
                    onClick={() => setSelectedAudioMode("voice_bible_tts_mix")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer disabled:opacity-60 ${
                      selectedAudioMode === "voice_bible_tts_mix"
                        ? "bg-emerald-500/20 border-emerald-400 text-emerald-100"
                        : "bg-[#090A0F] border-white/10 text-gray-300"
                    }`}
                  >
                    {isId
                      ? "Voice Bible · Grok TTS (Direkomendasikan)"
                      : "Voice Bible · Grok TTS (Recommended)"}
                  </button>
                  <button
                    type="button"
                    disabled={hasBoundClipsOnActiveRun}
                    onClick={() => setSelectedAudioMode("minimax_h3_native")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer disabled:opacity-60 ${
                      selectedAudioMode === "minimax_h3_native"
                        ? "bg-amber-500/20 border-amber-400 text-amber-100"
                        : "bg-[#090A0F] border-white/10 text-gray-300"
                    }`}
                  >
                    {isId ? "MiniMax-H3 Native Audio" : "MiniMax-H3 Native Audio"}
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-gray-400 leading-relaxed">
                {selectedAudioMode === "voice_bible_tts_mix"
                  ? isId
                    ? "Keterbukaan Lip-Sync: MiniMax-H3 belum menerima input MP3 eksternal untuk lip-sync fonem per-frame. Klip dirender tanpa suara native (menghindari bahasa acak), diarahkan dengan akting mulut & reaksi visual, lalu disinkronkan dengan MP3 Grok TTS dan pemotongan trailing silence teknis di FFmpeg."
                    : "Lip-Sync Transparency: MiniMax-H3 does not accept external MP3 audio for frame-exact phoneme lip-sync. Clips generate silent prompt-guided mouth acting, then sync cleanly with Grok TTS MP3s and safe trailing-silence trimming in FFmpeg."
                  : isId
                    ? "Catatan Mode Native: MiniMax-H3 menghasilkan suara sendiri per klip sehingga nada suara atau bahasa bisa berubah antarklip."
                    : "Native Mode Note: MiniMax-H3 synthesizes speech independently per clip, so vocal timbre or language can drift across cuts."}
              </p>
            </section>
          )}

          {/* 5-Checkpoint Persistent Production Approval Gate */}
          <section className="studio-card rounded-2xl p-6 space-y-4 border border-[#E11D48]/30">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ClipboardCheck className="h-4 w-4 text-[#E11D48]" />
                <h3 className="text-base font-bold text-white">
                  {isId
                    ? "Stage 5 · Production Approval Gate (5 Persetujuan Wajib)"
                    : "Stage 5 · Production Approval Gate (5 Required Sign-Offs)"}
                </h3>
              </div>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                  isApprovedPersisted
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                    : "bg-white/[0.05] text-gray-300 border-white/12"
                }`}
              >
                {isApprovedPersisted
                  ? isId
                    ? "Disetujui (Persisten di DB)"
                    : "Approved (Persisted)"
                  : isId
                    ? "Menunggu Persetujuan Owner"
                    : "Pending Owner Approval"}
              </span>
            </div>

            <div className="space-y-2.5 text-xs text-gray-200">
              {[
                {
                  checked: gateCreative,
                  set: setGateCreative,
                  label: isId
                    ? "1. Creative approval (cerita, dialog, riset, dan pacing)."
                    : "1. Creative approval (story, dialogue, research, pacing).",
                },
                {
                  checked: gateCharacter,
                  set: setGateCharacter,
                  label: isId
                    ? "2. Character design approval & Identity Lock (Neoz, Vara, Yuji + karakter episode)."
                    : "2. Character design approval & Identity Lock (Neoz, Vara, Yuji + episode cast).",
                },
                {
                  checked: gateVoice,
                  set: setGateVoice,
                  label: isId
                    ? "3. Voice assignment yang sudah disetujui di Voice Identity Bible."
                    : "3. Owner-approved voice assignments from Voice Identity Bible.",
                },
                {
                  checked: gatePlan,
                  set: setGatePlan,
                  label: isId
                    ? "4. Production plan (pembagian klip 4–12 detik, kontinuitas, subtitle .ass, dan audio -14 LUFS)."
                    : "4. Production plan (4–12s clip split, continuity, .ass subtitles, -14 LUFS audio).",
                },
                {
                  checked: gateCost,
                  set: setGateCost,
                  label: isId
                    ? "5. Estimasi biaya terpisah USD & IDR telah diperiksa dan disetujui."
                    : "5. Separated USD & IDR cost estimate reviewed and approved.",
                },
              ].map((row) => (
                <label
                  key={row.label}
                  className="flex items-start gap-2.5 rounded-xl bg-[#090A0F] border border-white/8 px-3.5 py-2.5 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={row.checked}
                    onChange={(e) => row.set(e.target.checked)}
                    className="mt-0.5 accent-[#E11D48]"
                  />
                  <span>{row.label}</span>
                </label>
              ))}
            </div>

            <textarea
              rows={2}
              value={feedbackNotes}
              onChange={(e) => setFeedbackNotes(e.target.value)}
              placeholder={
                isId
                  ? "Catatan persetujuan owner (opsional)..."
                  : "Owner approval notes (optional)..."
              }
              className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2 text-xs text-white placeholder:text-gray-500"
            />

            {isActiveRunCompleted && (
              <div className="rounded-xl bg-emerald-500/12 border border-emerald-500/40 p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 font-bold text-emerald-200">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    {isId
                      ? "Episode Ini Sudah Selesai (Completed) — Tombol Generate Dikunci!"
                      : "This Episode Is Already Completed — Generate Button Locked!"}
                  </span>
                  <button
                    type="button"
                    onClick={() => startTransition(() => setActiveTab("player"))}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                  >
                    <Video className="h-3.5 w-3.5" />
                    <span>{isId ? "Buka Hasil di Stage 7 →" : "Open Results in Stage 7 →"}</span>
                  </button>
                </div>
                <p className="text-[11px] text-emerald-100/85">
                  {isId
                    ? "Untuk mencegah tagihan ganda tanpa sengaja, Anda tidak bisa langsung menekan Generate pada proyek yang sudah selesai. Jika memang sengaja ingin merender versi BARU berbayar, centang konfirmasi di bawah ini:"
                    : "To prevent accidental double billing, Generate is locked on completed projects. If you intentionally want to render a brand-new paid version, check the explicit confirmation below:"}
                </p>
                <label className="flex items-start gap-2.5 rounded-lg bg-[#090A0F] border border-[#F59E0B]/40 px-3 py-2 text-[11px] text-[#FBBF24] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmRegenerateCompletedRun}
                    onChange={(e) =>
                      setConfirmRegenForRunId(e.target.checked ? activeRunIdKey : null)
                    }
                    className="mt-0.5 accent-[#F59E0B]"
                  />
                  <span>
                    {isId
                      ? "Saya sadar episode ini SUDAH SELESAI dan saya sengaja ingin membuat Production Run versi BARU berbayar di provider video."
                      : "I understand this episode is ALREADY COMPLETED and I intentionally want to start a brand-new paid Production Run."}
                  </span>
                </label>
              </div>
            )}

            {isRunCurrentlyInProgress && (
              <div className="rounded-xl bg-sky-500/12 border border-sky-500/40 p-4 flex flex-wrap items-center justify-between gap-2 text-xs text-sky-200">
                <span>
                  {isId
                    ? "Produksi sedang berjalan atau menunggu perakitan FFmpeg. Tombol Generate dikunci agar tidak terjadi pengiriman ganda."
                    : "Production is currently running or awaiting FFmpeg assembly. Generate is locked to prevent duplicate dispatch."}
                </span>
                <button
                  type="button"
                  onClick={() => startTransition(() => setActiveTab("orchestrator"))}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                >
                  <Cpu className="h-3.5 w-3.5" />
                  <span>{isId ? "Pantau di Stage 6 →" : "Monitor in Stage 6 →"}</span>
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={
                  !snapshot.project ||
                  !snapshot.phase4TablesReady ||
                  !allFiveChecked ||
                  submittingApproval
                }
                onClick={handleSaveApproval}
                className="inline-flex items-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-45 disabled:cursor-not-allowed px-4 py-2.5 text-xs font-bold text-white cursor-pointer"
              >
                <ShieldCheck className="h-4 w-4" />
                <span>
                  {submittingApproval
                    ? isId
                      ? "Menyimpan Approval..."
                      : "Saving Approval..."
                    : isId
                      ? "Simpan Persetujuan Stage 5 ($0.00)"
                      : "Save Stage 5 Approval ($0.00)"}
                </span>
              </button>

              <button
                type="button"
                disabled={
                  !snapshot.project ||
                  !snapshot.phase4TablesReady ||
                  !isApprovedPersisted ||
                  snapshot.scenes.length === 0 ||
                  creatingPlan ||
                  (isActiveRunCompleted && !confirmRegenerateCompletedRun) ||
                  isRunCurrentlyInProgress
                }
                onClick={() => void handleCreatePersistentPlan(false)}
                className="inline-flex items-center gap-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] disabled:opacity-40 disabled:cursor-not-allowed px-4 py-2.5 text-xs font-bold text-white cursor-pointer"
              >
                <Cpu className="h-4 w-4 text-[#F59E0B]" />
                <span>
                  {creatingPlan
                    ? isId
                      ? "Menyimpan Plan..."
                      : "Creating Plan..."
                    : isId
                      ? "Inisialisasi Run & Klip 4–12s ($0.00)"
                      : "Initialize Run & 4–12s Plan ($0.00)"}
                </span>
              </button>
              <button
                type="button"
                disabled={
                  !snapshot.project ||
                  !snapshot.phase4TablesReady ||
                  !allFiveChecked ||
                  snapshot.scenes.length === 0 ||
                  videoProviders.length === 0 ||
                  (selectedProviderEstimate?.compatibilityErrors.length ?? 0) > 0 ||
                  dispatchingMode !== null ||
                  (isActiveRunCompleted && !confirmRegenerateCompletedRun) ||
                  isRunCurrentlyInProgress
                }
                onClick={() => void handleApproveAndGenerateAnime()}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed px-4 py-2.5 text-xs font-bold text-white cursor-pointer"
              >
                <Play className="h-4 w-4" />
                <span>
                  {dispatchingMode === "dispatch_live"
                    ? isId
                      ? "Memulai Produksi Anime..."
                      : "Starting Anime Production..."
                    : isActiveRunCompleted && !confirmRegenerateCompletedRun
                      ? isId
                        ? "Terkunci — Episode Sudah Selesai"
                        : "Locked — Episode Already Completed"
                      : isRunCurrentlyInProgress
                        ? isId
                          ? "Terkunci — Produksi Sedang Berjalan"
                          : "Locked — Production In Progress"
                        : snapshot.paidVideoGenerationEnabled
                          ? isId
                            ? `Setujui & Generate via ${selectedVideoProvider === "kiosapi_id" ? "Kiosapi.id" : "KiosAPI.com"} (${selectedVideoModel})${selectedProviderEstimate ? ` · ${selectedProviderEstimate.formattedTotal}` : ""}`
                            : `Approve & Generate via ${selectedVideoProvider === "kiosapi_id" ? "Kiosapi.id" : "KiosAPI.com"} (${selectedVideoModel})${selectedProviderEstimate ? ` · ${selectedProviderEstimate.formattedTotal}` : ""}`
                          : isId
                            ? "Setujui & Uji Gate Generate (Server OFF)"
                            : "Approve & Test Generate Gate (Server OFF)"}
                </span>
              </button>
            </div>
            <p className="text-[11px] text-gray-400">
              {snapshot.paidVideoGenerationEnabled
                ? isId
                  ? "Server Paid Video Gate: AKTIF (`SHAA_ENABLE_PAID_VIDEO_GENERATION=true`). Generasi MiniMax H3 hanya berjalan setelah Anda mencentang seluruh 5 persetujuan biaya di atas dan menekan tombol Generate."
                  : "Server Paid Video Gate: ENABLED (`SHAA_ENABLE_PAID_VIDEO_GENERATION=true`). MiniMax H3 runs ONLY after checking all 5 cost-approval gates above and clicking Generate."
                : isId
                  ? "Menyetujui Stage 5 TIDAK otomatis mengaktifkan paid generation. Gate server masih terkunci OFF (`SHAA_ENABLE_PAID_VIDEO_GENERATION=false`)."
                  : "Approving Stage 5 NEVER automatically enables paid generation. Server gate remains locked OFF (`SHAA_ENABLE_PAID_VIDEO_GENERATION=false`)."}
            </p>
          </section>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 2: STAGE 6 — PERSISTENT ORCHESTRATOR, CLIPS & FFMPEG WORKER       */}
      {/* ===================================================================== */}
      {activeTab === "orchestrator" && (
        <div className="space-y-6">
          <section className="studio-card rounded-2xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-white">
                  {isId
                    ? "Parent Production Run & Progress Persisten"
                    : "Persistent Parent Production Run"}
                </h2>
                <p className="text-xs text-gray-400 mt-0.5">
                  {snapshot.activeRun
                    ? `${snapshot.activeRun.title} · Stage: ${snapshot.activeRun.stage} · ${snapshot.activeRun.completedClips}/${snapshot.activeRun.totalClips} clips`
                    : isId
                      ? "Belum ada production run yang dimulai. Setujui Stage 5 lalu inisialisasi rencana klip."
                      : "No active production run yet. Approve Stage 5 and initialize a clip plan first."}
                </p>
              </div>
              {snapshot.activeRun && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-1 rounded-full text-[11px] font-mono font-semibold border bg-[#F59E0B]/12 text-[#FBBF24] border-[#F59E0B]/35">
                    {(snapshot.activeRunVideoProvider ?? selectedVideoProvider) === "kiosapi_id"
                      ? "Kiosapi.id"
                      : "KiosAPI.com"}{" "}
                    · {snapshot.activeRunVideoModel ?? selectedVideoModel}
                  </span>
                  <span
                    className={`px-3 py-1 rounded-full text-xs font-bold border uppercase ${statusPillClasses(
                      snapshot.activeRun.status
                    )}`}
                  >
                    {snapshot.activeRun.status}
                  </span>
                </div>
              )}
            </div>

            {snapshot.activeRun && (
              <>
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs font-mono text-gray-300">
                    <span>Progress</span>
                    <span>{snapshot.activeRun.progress}%</span>
                  </div>
                  <div className="h-2.5 rounded-full bg-[#090A0F] border border-white/10 overflow-hidden">
                    <div
                      className="h-full bg-[#E11D48] transition-all"
                      style={{ width: `${snapshot.activeRun.progress}%` }}
                    />
                  </div>
                </div>

                {(snapshot.activeRun.errorMessage ||
                  snapshot.activeRun.failedClips > 0 ||
                  snapshot.activeRun.status === "failed") &&
                  (() => {
                    const errCode = snapshot.activeRun.errorCode ?? "PROVIDER_ERROR";
                    const isWorkerOrStorageErr =
                      errCode === "PAYLOAD_TOO_LARGE" ||
                      errCode === "WORKER_ERROR" ||
                      errCode === "FFMPEG_FAILED" ||
                      errCode === "INSUFFICIENT_RESOURCES" ||
                      errCode === "LOCAL_EXPORT_VERIFY_FAILED" ||
                      errCode === "DB_TRANSIENT_ERROR" ||
                      (snapshot.activeRun.failedClips === 0 &&
                        snapshot.activeRun.completedClips === snapshot.activeRun.totalClips &&
                        snapshot.activeRun.totalClips > 0);
                    return (
                      <div className="rounded-xl bg-rose-500/15 border border-rose-500/35 px-4 py-3.5 text-xs text-rose-200 space-y-2.5">
                        <div>
                          <strong>
                            {errCode} (
                            {isWorkerOrStorageErr
                              ? isId
                                ? "FFmpeg Worker Lokal / Storage"
                                : "Local FFmpeg Worker / Storage"
                              : `${
                                  (snapshot.activeRunVideoProvider ?? selectedVideoProvider) ===
                                  "kiosapi_id"
                                    ? "Kiosapi.id"
                                    : "KiosAPI.com"
                                } · ${snapshot.activeRunVideoModel ?? selectedVideoModel}`}
                            ):
                          </strong>{" "}
                          {snapshot.activeRun.errorMessage ??
                            (isId
                              ? `${snapshot.activeRun.failedClips} klip gagal pada provider terpilih. Sistem TIDAK melakukan auto-failover ke provider lain.`
                              : `${snapshot.activeRun.failedClips} clip(s) failed on the selected provider. Automatic provider failover is disabled.`)}
                        </div>
                        {isWorkerOrStorageErr ? (
                          <p className="text-[11px] text-rose-200/85">
                            {isId
                              ? "Seluruh klip video yang sudah selesai tetap aman (tidak ada biaya AI tambahan). Jalankan ulang FFmpeg Worker lokal (`npm run worker:ffmpeg:once` atau `:poll`) — mode default menyimpan video kualitas penuh langsung ke folder Downloads\\ShaaProduction tanpa batas 50 MB."
                              : "All completed video clips remain safe (zero extra AI cost). Restart the Local FFmpeg Worker (`npm run worker:ffmpeg:once` or `:poll`) — default mode saves full-quality MP4s straight to Downloads\\ShaaProduction with zero 50 MB limit."}
                          </p>
                        ) : (
                          <>
                            <p className="text-[11px] text-rose-200/85">
                              {isId
                                ? "Pilih tindakan secara eksplisit: coba ulang hanya klip yang gagal pada provider yang sama (klip selesai tidak ditagih ulang), atau pindah ke Stage 5 untuk mengganti provider secara manual pada Production Run baru."
                                : "Choose explicitly: retry failed clips on the same provider (completed clips are never re-billed), or open Stage 5 to switch providers manually on a new Production Run."}
                            </p>
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                disabled={dispatchingMode !== null}
                                onClick={() => void handleDispatchLiveAttempt("retry_failed")}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600/30 hover:bg-rose-600/45 border border-rose-400/50 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer disabled:opacity-45"
                              >
                                <RefreshCw className="h-3 w-3" />
                                <span>
                                  {isId
                                    ? "Coba Lagi dengan Provider Sama"
                                    : "Retry Same Provider"}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => startTransition(() => setActiveTab("plan"))}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] border border-white/20 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                              >
                                <Cpu className="h-3 w-3 text-[#F59E0B]" />
                                <span>
                                  {isId
                                    ? "Ganti Provider Secara Manual (Stage 5)"
                                    : "Switch Provider Manually (Stage 5)"}
                                </span>
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })()}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono">
                  <div className="rounded-xl bg-[#090A0F] border border-white/8 p-3">
                    <span className="text-gray-400 block text-[10px]">Actual USD</span>
                    <span className="text-white font-bold">
                      {formatUsd(snapshot.activeRun.actualCostUsd)}
                    </span>
                  </div>
                  <div className="rounded-xl bg-[#090A0F] border border-white/8 p-3">
                    <span className="text-gray-400 block text-[10px]">Actual IDR</span>
                    <span className="text-[#FBBF24] font-bold">
                      {formatIdr(snapshot.activeRun.actualCostIdr)}
                    </span>
                  </div>
                  <div className="rounded-xl bg-[#090A0F] border border-white/8 p-3">
                    <span className="text-gray-400 block text-[10px]">Failed</span>
                    <span className="text-rose-300 font-bold">
                      {snapshot.activeRun.failedClips}
                    </span>
                  </div>
                  <div className="rounded-xl bg-[#090A0F] border border-white/8 p-3">
                    <span className="text-gray-400 block text-[10px]">Reconciling</span>
                    <span className="text-[#FBBF24] font-bold">
                      {snapshot.activeRun.reconcilingClips}
                    </span>
                  </div>
                </div>

                {/* Stage 6 Server-Gated Dispatch Controls (honestly reflects server paid video gate) */}
                <div className="pt-3 border-t border-white/8 flex flex-wrap items-center gap-2.5 text-xs">
                  {snapshot.activeRun.status === "completed" ? (
                    <>
                      <button
                        type="button"
                        disabled={
                          !snapshot.project ||
                          !snapshot.phase4TablesReady ||
                          snapshot.scenes.length === 0 ||
                          creatingPlan
                        }
                        onClick={() => void handleCreatePersistentPlan(true)}
                        className="inline-flex items-center gap-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/50 disabled:opacity-40 disabled:cursor-not-allowed px-3.5 py-2 text-xs font-bold text-emerald-200 cursor-pointer"
                      >
                        <Cpu className="h-3.5 w-3.5" />
                        <span>
                          {creatingPlan
                            ? isId
                              ? "Membuat Run Baru..."
                              : "Creating New Run..."
                            : isId
                              ? "Buat Production Run Baru ($0.00 Plan)"
                              : "Create New Production Run ($0.00 Plan)"}
                        </span>
                      </button>
                      <span className="text-[11px] text-emerald-300/90">
                        {isId
                          ? "Run ini sudah selesai (status terminal permanen) dan aset ekspornya terkunci aman. Buat run baru di atas jika perlu memproduksi versi baru."
                          : "This run is completed (immutable terminal state) and its exported assets are locked safely. Create a new run above to produce a new version."}
                      </span>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={dispatchingMode !== null}
                        onClick={() => void handleDispatchLiveAttempt("dispatch_live")}
                        className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold cursor-pointer ${
                          snapshot.paidVideoGenerationEnabled
                            ? "bg-emerald-600/20 hover:bg-emerald-600/30 border-emerald-500/50 text-emerald-200"
                            : "bg-white/[0.06] hover:bg-white/[0.12] border-[#F59E0B]/40 text-[#FBBF24]"
                        }`}
                      >
                        {snapshot.paidVideoGenerationEnabled ? (
                          <Play className="h-3.5 w-3.5" />
                        ) : (
                          <Lock className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {dispatchingMode === "dispatch_live"
                            ? isId
                              ? `Mengirim Klip via ${(snapshot.activeRunVideoProvider ?? selectedVideoProvider) === "kiosapi_id" ? "Kiosapi.id" : "KiosAPI.com"}...`
                              : `Dispatching Clips via ${(snapshot.activeRunVideoProvider ?? selectedVideoProvider) === "kiosapi_id" ? "Kiosapi.id" : "KiosAPI.com"}...`
                            : snapshot.paidVideoGenerationEnabled
                              ? isId
                                ? `Dispatch Live Clips (${(snapshot.activeRunVideoProvider ?? selectedVideoProvider) === "kiosapi_id" ? "Kiosapi.id" : "KiosAPI.com"} · ${snapshot.activeRunVideoModel ?? selectedVideoModel})`
                                : `Dispatch Live Clips (${(snapshot.activeRunVideoProvider ?? selectedVideoProvider) === "kiosapi_id" ? "Kiosapi.id" : "KiosAPI.com"} · ${snapshot.activeRunVideoModel ?? selectedVideoModel})`
                              : isId
                                ? "Dispatch Live Clips (Locked OFF)"
                                : "Dispatch Live Clips (Locked OFF)"}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={dispatchingMode !== null}
                        onClick={() => void handleDispatchLiveAttempt("retry_failed")}
                        className="inline-flex items-center gap-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/12 px-3.5 py-2 text-xs font-semibold text-gray-200 cursor-pointer"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${
                            dispatchingMode === "retry_failed" ? "animate-spin" : ""
                          }`}
                        />
                        <span>
                          {snapshot.paidVideoGenerationEnabled
                            ? isId
                              ? "Retry Klip Gagal Saja (Aman)"
                              : "Retry Failed Clips Only (Safe)"
                            : isId
                              ? "Retry Failed Clips Only (Locked OFF)"
                              : "Retry Failed Clips Only (Locked OFF)"}
                        </span>
                      </button>
                      <span className="text-[11px] text-gray-500">
                        {snapshot.paidVideoGenerationEnabled
                          ? isId
                            ? "Gate server aktif: terhubung ke POST /api/production/start (wajib Stage 5 approval, belanja owner tanpa cap, cost tracking & idempotency aktif) lalu auto-poll & auto-assembly FFmpeg."
                            : "Server gate active: wired to POST /api/production/start (requires Stage 5 approval, uncapped owner spending, cost tracking & idempotency active) followed by auto-poll & FFmpeg auto-assembly."
                          : isId
                            ? "Tombol terhubung langsung ke POST /api/production/start; server menolak dengan HTTP 409 saat PAID_VIDEO_GENERATION_ENABLED=false."
                            : "Wired directly to POST /api/production/start; server enforces HTTP 409 while PAID_VIDEO_GENERATION_ENABLED=false."}
                      </span>
                    </>
                  )}
                </div>
              </>
            )}
          </section>

          {/* Per-Clip Child Jobs */}
          {snapshot.clips.length > 0 && (
            <section className="studio-card rounded-2xl p-6 space-y-3">
              <h3 className="text-sm font-bold text-white">
                {isId
                  ? `Child Video Jobs & Provider Binding (${snapshot.clips.length} Klip)`
                  : `Child Video Jobs & Provider Binding (${snapshot.clips.length} Clips)`}
              </h3>
              <div className="space-y-2.5 text-xs">
                {snapshot.clips.map((clip) => (
                  <div
                    key={clip.id}
                    className="rounded-xl bg-[#090A0F] border border-white/8 p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-white">
                          Clip #{clip.clipOrder} · {clip.sceneTitle}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${statusPillClasses(
                            clip.status
                          )}`}
                        >
                          {clip.status}
                        </span>
                        {clip.boundProvider && (
                          <span className="px-2 py-0.5 rounded-md bg-white/[0.06] font-mono text-[10px] text-gray-200">
                            {clip.boundProvider === "kiosapi_id"
                              ? "kiosapi_id (IDR)"
                              : "kiosapi (USD)"}
                          </span>
                        )}
                        {clip.archivedFromSecondary && (
                          <span className="inline-flex items-center gap-1 text-[10px] text-emerald-300">
                            <Archive className="h-3 w-3" />
                            Archived
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] font-mono text-gray-500">
                        {clip.durationSeconds}s · {clip.continuityMode} · key:{" "}
                        {clip.idempotencyKey}
                      </p>
                      {clip.errorMessage && (
                        <p className="text-[11px] text-rose-300">{clip.errorMessage}</p>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-gray-400 shrink-0">
                      Est: {formatUsd(clip.estimatedCostUsd)} /{" "}
                      {formatIdr(clip.estimatedCostIdr)}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Stage 6 — Production Dialogue TTS Pipeline (Independent Manual Voice Provider & Model Selection) */}
          <StudioModuleBoundary moduleName="Production Voice TTS Panel" lang={lang}>
            <ProductionVoiceTtsPanel
              lang={lang}
              snapshot={snapshot}
              voiceProviders={voiceProviders}
              selectedVoiceProvider={selectedVoiceProvider}
              selectedVoiceModel={selectedVoiceModel}
              onVoiceSelectionChange={(prov, modelId) => {
                setSelectedVoiceProvider(prov);
                setSelectedVoiceModel(modelId);
              }}
              onVerifyVoiceProviders={handleVerifyVoiceProviders}
              verifyingVoiceProviders={verifyingVoiceProviders}
              onTakePersisted={handleVoiceTakePersisted}
              onRefreshSnapshot={refreshProductionSnapshot}
            />
          </StudioModuleBoundary>

          {/* Stage 6 — Anime Compositing Profile & Motion Engine Controls (Phase 1–3) */}
          {snapshot.project && (
            <section className="studio-card rounded-2xl p-6 space-y-4 text-xs border border-sky-500/25">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-bold text-white text-sm">
                  <Sparkles className="h-4 w-4 text-sky-400" />
                  <span>
                    {isId
                      ? "Profil Compositing Anime & Motion Engine (FFmpeg Lokal $0.00)"
                      : "Anime Compositing Profile & Motion Engine (Local FFmpeg $0.00)"}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                  <span className="px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/12 text-sky-300">
                    {activeRenderPreset.profile} · {renderIntensity}
                  </span>
                  {snapshot.project.narratorSlug && (
                    <span className="px-2 py-0.5 rounded-full bg-[#F59E0B]/15 border border-[#F59E0B]/35 text-[#FBBF24]">
                      Narrator: {snapshot.project.narratorSlug}
                    </span>
                  )}
                  <span className="px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/12 text-gray-300">
                    Motion: {renderMotionMode}
                  </span>
                  <label className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/[0.04] border border-white/12 text-gray-300 cursor-pointer font-sans">
                    <input
                      type="checkbox"
                      checked={includeSubtitlesOnRender}
                      onChange={(e) => setIncludeSubtitlesOnRender(e.target.checked)}
                      className="rounded border-white/30 bg-[#090A0F] accent-[#E11D48]"
                    />
                    <span>
                      {isId
                        ? includeSubtitlesOnRender
                          ? "Burn Subtitle .ass (Opt-In)"
                          : "Subtitle: OFF (Default)"
                        : includeSubtitlesOnRender
                          ? "Burn .ass Subtitles (Opt-In)"
                          : "Subtitles: OFF (Default)"}
                    </span>
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {(activeRenderPreset.profile === "informational_anime"
                  ? INFORMATIONAL_INTENSITY_IDS
                  : ENTERTAINMENT_INTENSITY_IDS
                ).map((id) => {
                  const spec = VISUAL_PROFILE_PRESETS[id];
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        setRenderIntensity(id);
                        setRenderFlagsOverride(spec.defaultFlags);
                      }}
                      className={`rounded-lg p-2.5 border text-left cursor-pointer ${
                        renderIntensity === id
                          ? "bg-[#E11D48]/15 border-[#E11D48] text-white"
                          : "bg-[#090A0F] border-white/10 text-gray-300"
                      }`}
                    >
                      <span className="font-bold block text-[11px]">{spec.label[lang]}</span>
                      <span className="text-[10px] text-gray-400 block mt-0.5 line-clamp-2">
                        {spec.summary[lang]}
                      </span>
                    </button>
                  );
                })}
              </div>

              {activeRenderPreset.profile === "entertainment_anime" && (
                <div className="flex flex-wrap gap-1.5">
                  {(Object.keys(ENTERTAINMENT_PALETTES) as EntertainmentPaletteId[]).map(
                    (palId) => (
                      <button
                        key={palId}
                        type="button"
                        onClick={() => setRenderPalette(palId)}
                        className={`px-2.5 py-1 rounded-lg border text-[10px] font-semibold cursor-pointer ${
                          renderPalette === palId
                            ? "bg-[#F59E0B]/20 border-[#F59E0B] text-[#FBBF24]"
                            : "bg-[#090A0F] border-white/10 text-gray-400"
                        }`}
                      >
                        {ENTERTAINMENT_PALETTES[palId].label[lang]}
                      </button>
                    )
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { key: "enabled", label: "Compositing" },
                    { key: "colorGrading", label: "Color Grade" },
                    ...(activeRenderPreset.profile === "informational_anime"
                      ? ([
                          { key: "edgeEnhancement", label: "Sobel Edge" },
                          { key: "bloomRimLight", label: "Bloom Rim" },
                          { key: "vignette", label: "Vignette" },
                          { key: "filmGrain", label: "Fine Grain" },
                        ] as const)
                      : ([
                          { key: "bloomRimLight", label: "Bloom Glow" },
                          { key: "softDiffusion", label: "Orton Diffusion" },
                          { key: "vignette", label: "Vignette" },
                          { key: "filmGrain", label: "Fine Grain" },
                          { key: "paperTexture", label: "Paper Texture (Opt)" },
                          { key: "liftedBlacks", label: "Lifted Blacks (Opt)" },
                          { key: "coloredLineart", label: "Warm Lineart (Opt)" },
                        ] as const)),
                  ] as Array<{ key: keyof CompositingEffectFlags; label: string }>
                ).map((item) => {
                  const on = effectiveRenderFlags[item.key];
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() =>
                        setRenderFlagsOverride((prev) => ({
                          ...effectiveRenderFlags,
                          ...prev,
                          [item.key]: !on,
                        }))
                      }
                      className={`px-2 py-1 rounded-md border font-mono text-[10px] cursor-pointer ${
                        on
                          ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
                          : "bg-[#090A0F] border-white/10 text-gray-500"
                      }`}
                    >
                      {on ? "ON " : "OFF "}
                      {item.label}
                    </button>
                  );
                })}

                <select
                  aria-label="Anime Motion Mode"
                  value={renderMotionMode}
                  onChange={(e) =>
                    setRenderMotionMode(e.target.value as AnimeMotionMode)
                  }
                  className="ml-auto rounded-lg bg-[#090A0F] border border-white/12 px-2.5 py-1 text-[11px] text-white font-mono"
                >
                  <option value="smooth_24fps">Smooth 24 FPS (Direkomendasikan)</option>
                  <option value="auto_smart">Auto Smart (12-in-24 + 24p Pans · Opsional)</option>
                  <option value="animate_on_twos_12_in_24">Animate on Twos (12-in-24 · Opsional)</option>
                </select>
              </div>
            </section>
          )}

          {/* Local Modular FFmpeg Worker Card */}
          <section className="studio-card rounded-2xl p-6 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 font-bold text-white text-sm">
                <Terminal className="h-4 w-4 text-[#F59E0B]" />
                <span>
                  {isId
                    ? "Local Manual FFmpeg Worker (Dijalankan Manual via Terminal Windows · $0.00/bln)"
                    : "Local Manual FFmpeg Worker (Started Manually via Windows Terminal · $0.00/mo)"}
                </span>
              </div>
              {snapshot.activeRun && (
                <button
                  type="button"
                  disabled={
                    enqueuingAssembly ||
                    snapshot.activeRun.totalClips === 0 ||
                    snapshot.activeRun.completedClips < snapshot.activeRun.totalClips
                  }
                  onClick={() => void handleEnqueueFullAssembly()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-white/[0.06] disabled:text-gray-500 disabled:cursor-not-allowed px-3.5 py-2 text-xs font-bold text-white transition cursor-pointer"
                >
                  <Film className="h-3.5 w-3.5" />
                  <span>
                    {enqueuingAssembly
                      ? isId
                        ? "Mengantrekan..."
                        : "Enqueuing..."
                      : isId
                        ? `Antrekan Render Episode Penuh ($0.00 · ${snapshot.activeRun.completedClips}/${snapshot.activeRun.totalClips} klip)`
                        : `Enqueue Full Episode Assembly ($0.00 · ${snapshot.activeRun.completedClips}/${snapshot.activeRun.totalClips} clips)`}
                  </span>
                </button>
              )}
            </div>
            <p className="text-gray-300">
              {snapshot.ffmpegAvailable
                ? `Terdeteksi: ${snapshot.ffmpegVersion}`
                : snapshot.ffmpegInstallHint}
            </p>
            <div className="rounded-xl bg-[#090A0F] border border-white/8 p-3.5 font-mono text-[11px] text-gray-300 space-y-1">
              <p># 1. Jalankan worker manual di terminal Windows (simpan video final kualitas penuh langsung ke Downloads\ShaaProduction &amp; bersihkan klip sementara di Supabase):</p>
              <p className="text-sky-300 font-bold">npm run worker:ffmpeg:poll</p>
              <p className="pt-1"># 2. Cek FFmpeg 9.1, font drawtext &amp; konfigurasi lokal ($0.00):</p>
              <p className="text-[#FBBF24]">npm run worker:ffmpeg</p>
              <p className="pt-1"># 3. Opsi lain — proses 1 job saja atau self-test tanpa DB ($0.00):</p>
              <p className="text-emerald-300">npm run worker:ffmpeg:once   # atau: npm run worker:ffmpeg:test</p>
              <p className="pt-1 text-gray-500">
                Mode aktif: Local-Direct Export (Downloads\ShaaProduction · kualitas penuh CRF 18 · bebas batas 50 MB) ·
                24 FPS · -14 LUFS · Watermark sudut ShaaProduction · Teks tengah 2–5s akhir · Cerita &amp; metadata tetap tersimpan di Supabase
              </p>
            </div>
          </section>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 3: PERSISTENT 6-TRACK TIMELINE EDITOR                             */}
      {/* ===================================================================== */}
      {activeTab === "timeline" && (
        <StudioModuleBoundary moduleName="Timeline Editor" lang={lang}>
          <TimelineEditor
            lang={lang}
            initialTimeline={snapshot.timeline}
            canPersist={Boolean(snapshot.phase4TablesReady && snapshot.activeRun)}
            onSaved={(saved) =>
              setSnapshot((prev) => ({ ...prev, timeline: saved }))
            }
          />
        </StudioModuleBoundary>
      )}

      {/* ===================================================================== */}
      {/* TAB 4: STAGE 7 — PRIVATE VIDEO PLAYER & PUBLISHING PACKAGE            */}
      {/* ===================================================================== */}
      {activeTab === "player" && (
        <div className="space-y-6">
          <section className="studio-card rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Video className="h-4 w-4 text-[#E11D48]" />
                <h2 className="text-base font-bold text-white">
                  {isId
                    ? "Stage 7 · Pemutar Video Final (Private Signed URL)"
                    : "Stage 7 · Final Video Player (Private Signed URL)"}
                </h2>
              </div>
              <div className="flex items-center gap-2">
                {snapshot.finalVideoAsset && (
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                    {isId ? "Video Final Siap" : "Final Video Ready"}
                  </span>
                )}
                <Link
                  href="/projects?view=completed"
                  prefetch={false}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 text-white transition-colors"
                >
                  Final Video Library →
                </Link>
              </div>
            </div>

            {snapshot.finalVideoAsset ? (
              <div className="space-y-4">
                {isLocalExportStoragePath(snapshot.finalVideoAsset.storagePath) ? (() => {
                  const localDiag =
                    snapshot.activeRun?.diagnostics?.localExport &&
                    typeof snapshot.activeRun.diagnostics.localExport === "object"
                      ? (snapshot.activeRun.diagnostics.localExport as Record<string, unknown>)
                      : null;
                  const savedLocalPath =
                    typeof localDiag?.localFilePath === "string" && localDiag.localFilePath.trim()
                      ? localDiag.localFilePath.trim()
                      : snapshot.finalVideoAsset.storagePath;
                  const cleanedClips =
                    typeof localDiag?.cleanedClipCount === "number"
                      ? localDiag.cleanedClipCount
                      : 0;
                  return (
                    <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/35 p-5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 text-xs font-bold text-emerald-200">
                          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                          {isId
                            ? "Video Final Tersimpan Langsung di Laptop (Kualitas Penuh · Bebas Batas 50 MB)"
                            : "Final Video Saved Directly to PC (Full Quality · Zero 50 MB Cloud Limit)"}
                        </span>
                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-emerald-500/20 text-emerald-200 border border-emerald-400/35">
                          LOCAL DIRECT · {(snapshot.finalVideoAsset.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB
                        </span>
                      </div>
                      <div className="rounded-lg bg-[#090A0F] border border-white/10 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                        <code className="text-[11px] text-sky-300 break-all">{savedLocalPath}</code>
                        <button
                          type="button"
                          onClick={() => void copyText("local-export-path", savedLocalPath)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer shrink-0"
                        >
                          <Copy className="h-3 w-3" />
                          <span>
                            {copiedKey === "local-export-path"
                              ? isId
                                ? "Tersalin!"
                                : "Copied!"
                              : isId
                                ? "Copy Lokasi File"
                                : "Copy File Path"}
                          </span>
                        </button>
                      </div>
                      <p className="text-[11px] text-gray-300 leading-relaxed">
                        {isId
                          ? `File MP4 final tidak disimpan di Supabase Storage${cleanedClips > 0 ? ` (${cleanedClips} klip mentah sementara sudah dibersihkan otomatis dari cloud)` : ""}. Seluruh cerita, naskah, serial, dan metadata TikTok/YouTube tetap tersimpan di Supabase untuk kelanjutan serial — dan tetap bisa kamu hapus kapan saja lewat Video Library / Trash.`
                          : `Final MP4 is not stored in Supabase Storage${cleanedClips > 0 ? ` (${cleanedClips} temporary raw cloud clips automatically cleaned up)` : ""}. Story, script, series continuity, and TikTok/YouTube metadata remain saved in Supabase and can be deleted anytime via Video Library / Trash.`}
                      </p>
                    </div>
                  );
                })() : signedVideoUrl ? (
                  <div className="space-y-3">
                    <video
                      ref={videoRef}
                      src={signedVideoUrl}
                      onPlay={() => setIsPlaying(true)}
                      onPause={() => setIsPlaying(false)}
                      onTimeUpdate={(e) => {
                        const v = e.currentTarget;
                        if (v.duration > 0) {
                          setVideoProgressPct(
                            Math.round((v.currentTime / v.duration) * 100)
                          );
                        }
                      }}
                      className="w-full rounded-xl bg-black border border-white/10 max-h-[520px]"
                      playsInline
                    />
                    <div className="h-1.5 rounded-full bg-[#090A0F] overflow-hidden">
                      <div
                        className="h-full bg-[#E11D48]"
                        style={{ width: `${videoProgressPct}%` }}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (!videoRef.current) return;
                          if (videoRef.current.paused) {
                            void videoRef.current.play();
                          } else {
                            videoRef.current.pause();
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-4 py-2 text-xs font-bold text-white cursor-pointer"
                      >
                        {isPlaying ? (
                          <Pause className="h-3.5 w-3.5" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                        <span>{isPlaying ? "Pause" : "Play"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (!videoRef.current) return;
                          videoRef.current.currentTime = 0;
                          void videoRef.current.play();
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Replay</span>
                      </button>
                      <button
                        type="button"
                        disabled={loadingSignedUrl}
                        onClick={() => void handleLoadSignedVideo(true)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3.5 py-2 text-xs font-bold text-white cursor-pointer"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Download MP4</span>
                      </button>
                      {signedExpiresAt && (
                        <span className="text-[11px] font-mono text-gray-400 ml-auto">
                          Signed URL TTL · exp{" "}
                          {new Date(signedExpiresAt).toLocaleTimeString()}
                        </span>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl bg-[#090A0F] border border-white/10 p-6 text-center space-y-3">
                    <p className="text-xs text-gray-300">
                      {isId
                        ? "Video tersimpan aman di private Storage bucket `exports`. Minta signed URL sementara (5 menit) untuk memutar atau mengunduh."
                        : "Video is stored in private Storage bucket `exports`. Request a short-lived (5 min) signed URL to play or download."}
                    </p>
                    <div className="flex justify-center gap-2.5">
                      <button
                        type="button"
                        disabled={loadingSignedUrl}
                        onClick={() => void handleLoadSignedVideo(false)}
                        className="inline-flex items-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-4 py-2.5 text-xs font-bold text-white cursor-pointer"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>
                          {loadingSignedUrl
                            ? "Memuat..."
                            : isId
                              ? "Muat Private Player"
                              : "Load Private Player"}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={loadingSignedUrl}
                        onClick={() => void handleLoadSignedVideo(true)}
                        className="inline-flex items-center gap-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] px-4 py-2.5 text-xs font-semibold text-white cursor-pointer"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Download MP4</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Honest Final Output Metadata */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono">
                  <div className="rounded-lg bg-[#090A0F] border border-white/8 p-3">
                    <span className="text-gray-400 text-[10px] block">Source → Export</span>
                    <span className="text-white font-bold">
                      {snapshot.finalVideoAsset.nativeResolution} →{" "}
                      {snapshot.finalVideoAsset.exportResolution}
                    </span>
                  </div>
                  <div className="rounded-lg bg-[#090A0F] border border-white/8 p-3">
                    <span className="text-gray-400 text-[10px] block">FPS / Ratio</span>
                    <span className="text-white font-bold">
                      {snapshot.finalVideoAsset.fps} FPS ·{" "}
                      {snapshot.finalVideoAsset.aspectRatio}
                    </span>
                  </div>
                  <div className="rounded-lg bg-[#090A0F] border border-white/8 p-3">
                    <span className="text-gray-400 text-[10px] block">Duration</span>
                    <span className="text-white font-bold">
                      {snapshot.finalVideoAsset.durationSeconds}s
                    </span>
                  </div>
                  <div className="rounded-lg bg-[#090A0F] border border-white/8 p-3">
                    <span className="text-gray-400 text-[10px] block">Branding</span>
                    <span className="text-emerald-300 font-bold">
                      {snapshot.finalVideoAsset.brandingApplied
                        ? "ShaaProduction ✓"
                        : "Pending"}
                    </span>
                  </div>
                </div>
                {snapshot.finalVideoAsset.resolutionDisclosure && (
                  <p className="text-[11px] text-gray-400">
                    {snapshot.finalVideoAsset.resolutionDisclosure}
                  </p>
                )}
              </div>
            ) : (
              <div className="rounded-xl bg-[#090A0F] border border-white/10 p-6 text-center space-y-2">
                <Film className="h-7 w-7 text-gray-500 mx-auto" />
                <p className="text-sm font-bold text-white">
                  {isId ? "Video Final Belum Tersedia" : "Final Video Not Ready Yet"}
                </p>
                <p className="text-xs text-gray-400 max-w-xl mx-auto">
                  {snapshot.activeRun
                    ? isId
                      ? `Status produksi saat ini: ${snapshot.activeRun.status} (${snapshot.activeRun.stage}, ${snapshot.activeRun.progress}%). Player hanya akan aktif setelah Local Modular FFmpeg Worker selesai mengunggah MP4 final ke private bucket exports.`
                      : `Current production status: ${snapshot.activeRun.status} (${snapshot.activeRun.stage}, ${snapshot.activeRun.progress}%). The player activates only once the Local Modular FFmpeg Worker uploads the final MP4 to private bucket exports.`
                    : isId
                      ? "Belum ada job assembly yang selesai. Pemutar video tidak ditampilkan sampai MP4 final benar-benar tersedia di bucket privat exports."
                      : "No completed assembly job yet. The video player remains inactive until a real MP4 exists in private bucket exports."}
                </p>
              </div>
            )}

            {/* Audio Sync & Honest Lip-Sync Diagnostics */}
            <div className="rounded-xl bg-[#090A0F] border border-white/8 p-4 text-xs space-y-1.5">
              <p className="font-bold text-white">
                {isId
                  ? "Diagnostik Audio-Video & Lip-Sync"
                  : "Audio-Video & Lip-Sync Diagnostics"}
              </p>
              <p className="text-gray-400 font-mono text-[11px]">
                Normalization: {snapshot.audioSyncDiagnostics.targetLufs} LUFS · Lip-Sync:{" "}
                {snapshot.audioSyncDiagnostics.lipSyncStatus === "data_unavailable"
                  ? isId
                    ? "Data viseme/fonem tidak disediakan provider (tidak dikarang)"
                    : "Provider viseme/phoneme telemetry unavailable (not fabricated)"
                  : "Timing aligned"}
              </p>
              {snapshot.audioSyncDiagnostics.warnings.map((w) => (
                <p key={w} className="text-[#FBBF24] text-[11px]">
                  • {w}
                </p>
              ))}
              {snapshot.audioSyncDiagnostics.errors.map((e) => (
                <p key={e} className="text-rose-300 text-[11px]">
                  • {e}
                </p>
              ))}
            </div>
          </section>

          {/* Publishing Package (Derived Strictly from Creative Flow, Zero Paid Image Gen) */}
          <section className="studio-card rounded-2xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Share2 className="h-4 w-4 text-[#F59E0B]" />
                <h3 className="text-base font-bold text-white">
                  {isId
                    ? "Publishing Package (YouTube, Shorts & Teaser TikTok 30 Detik)"
                    : "Publishing Package (YouTube, Shorts & 30s TikTok Teaser)"}
                </h3>
              </div>
              {snapshot.publishingPackage && (
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono font-semibold border ${
                    snapshot.publishingPackage.groundingStatus === "grounded_to_final_video"
                      ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                      : "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35"
                  }`}
                >
                  {snapshot.publishingPackage.groundingStatus === "grounded_to_final_video"
                    ? isId
                      ? "TERHUBUNG KE VIDEO FINAL"
                      : "GROUNDED TO FINAL MP4"
                    : isId
                      ? "DRAFT DARI RENCANA KLIP"
                      : "DRAFT FROM PLAN"}
                </span>
              )}
            </div>

            {snapshot.publishingPackage ? (
              <div className="space-y-5 text-xs">
                <SocialMediaMetadataPanel
                  key={snapshot.publishingPackage.productionRunId}
                  lang={lang}
                  projectId={snapshot.publishingPackage.projectId}
                  productionRunId={snapshot.publishingPackage.productionRunId}
                  initialMetadata={snapshot.publishingPackage.socialMetadata ?? null}
                  isSeries={Boolean(snapshot.publishingPackage.socialMetadata?.seriesTitle)}
                  onMetadataUpdated={(updatedMeta) => {
                    setSnapshot((prev) =>
                      prev.publishingPackage
                        ? {
                            ...prev,
                            publishingPackage: {
                              ...prev.publishingPackage,
                              videoTitle: updatedMeta.videoTitle,
                              description: updatedMeta.youtubeDescription,
                              caption: updatedMeta.tiktokCaption,
                              hashtags: updatedMeta.hashtags,
                              socialMetadata: updatedMeta,
                            },
                          }
                        : prev
                    );
                  }}
                />

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 pt-2 border-t border-white/8">
                  <div className="rounded-xl bg-[#090A0F] border border-white/8 p-4 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-bold text-white">
                        {isId ? "Teaser TikTok 30 Detik" : "30s TikTok Teaser Plan"}
                      </p>
                      <button
                        type="button"
                        onClick={() =>
                          void copyText(
                            "teaser_caption",
                            snapshot.publishingPackage!.tiktokTeaser30s.caption
                          )
                        }
                        className="inline-flex items-center gap-1 text-[11px] text-[#FBBF24] cursor-pointer"
                      >
                        <Copy className="h-3 w-3" />
                        {copiedKey === "teaser_caption" ? "Copied" : "Copy Caption"}
                      </button>
                    </div>
                    <p className="text-gray-300">
                      {snapshot.publishingPackage.tiktokTeaser30s.hookTitle}
                    </p>
                    {snapshot.publishingPackage.tiktokTeaser30s.hookLine && (
                      <p className="text-[11px] text-gray-400">
                        {snapshot.publishingPackage.tiktokTeaser30s.hookLine}
                      </p>
                    )}
                    {snapshot.publishingPackage.tiktokTeaser30s.separateOutputNotice && (
                      <p className="text-[10px] text-emerald-300">
                        {snapshot.publishingPackage.tiktokTeaser30s.separateOutputNotice}
                      </p>
                    )}
                    <p className="font-mono text-[11px] text-[#FBBF24]">
                      Clips:{" "}
                      {snapshot.publishingPackage.tiktokTeaser30s.clipOrders
                        .map((o) => `#${o}`)
                        .join(", ") || "—"}{" "}
                      · {snapshot.publishingPackage.tiktokTeaser30s.selectedSeconds}s / 30s
                      · 9:16
                    </p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {snapshot.activeRun && (
                        <button
                          type="button"
                          disabled={enqueuingTeaser || snapshot.activeRun.completedClips === 0}
                          onClick={() => void handleEnqueueTeaser()}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] disabled:opacity-45 border border-white/12 px-3 py-1.5 text-[11px] font-semibold text-white cursor-pointer"
                        >
                          <Film className="h-3.5 w-3.5 text-[#E11D48]" />
                          <span>
                            {enqueuingTeaser
                              ? isId
                                ? "Menjadwalkan..."
                                : "Enqueuing..."
                              : isId
                                ? "Antrekan Render Teaser 30s ($0.00)"
                                : "Enqueue 30s Teaser Render ($0.00)"}
                          </span>
                        </button>
                      )}
                      {snapshot.teaserVideoAsset && (
                        <button
                          type="button"
                          disabled={loadingTeaserUrl}
                          onClick={() => void handleDownloadTeaserAsset()}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>
                            {loadingTeaserUrl ? "Loading..." : "Download Teaser 9:16 MP4"}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="rounded-xl bg-[#090A0F] border border-white/8 p-4 space-y-1.5">
                    <p className="font-bold text-white">
                      {isId
                        ? "Thumbnail (Frame Video + Tipografi)"
                        : "Thumbnail (Video Frame + Typography)"}
                    </p>
                    <p className="text-gray-300">
                      Headline: {snapshot.publishingPackage.thumbnail.headlineText}
                    </p>
                    <p className="font-mono text-[11px] text-emerald-300">
                      Paid Image Generation: OFF ($0.00) · Frame @{" "}
                      {snapshot.publishingPackage.thumbnail.frameTimestampSeconds}s
                    </p>
                    <p className="text-[11px] text-gray-500">
                      {isId
                        ? "Auto-posting sosial media nonaktif (unduh & unggah manual oleh owner)."
                        : "Automated social posting disabled (owner downloads & publishes manually)."}
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-xs text-gray-400">
                {isId
                  ? "Publishing package akan otomatis diturunkan dari data Creative Flow proyek Anda (tanpa mengarang detail cerita dan tanpa image generation berbayar)."
                  : "Publishing package is automatically derived strictly from your project's Creative Flow data (zero invented story details, zero paid image generation)."}
              </p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
