"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  Coins,
  Layers,
  Lock,
  Mic,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Volume2,
  XCircle,
} from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import type { MascotSlug } from "@/lib/mascots/official-mascots";
import type {
  ProductionAudioAssetTakeSummary,
  ProductionRoomSnapshot,
} from "@/lib/production/types";
import { getCharacterBaselineSpeed } from "@/lib/voice/expressive-cues";
import { MASCOT_VOICE_CANDIDATE_PLANS } from "@/lib/voice/presets";
import type { KiosApiIdTtsModelId } from "@/lib/providers/cost-calculator";
import {
  getDefaultVoiceModelDescriptor,
  type ConfiguredVoiceProviderOption,
  type VoiceProviderId,
} from "@/lib/voice/manual-selection";
import { ManualVoiceProviderSelector } from "./ManualVoiceProviderSelector";
import {
  buildInitialProductionVoiceCueStates,
  estimateProductionVoiceBatch,
  getVoiceLineBlockInfo,
  resolveEffectiveVoiceCapIdr,
  synthesizeDialogueLineRequest,
  synthesizeSceneDialoguesSequentially,
  type ProductionVoiceCueState,
  type ProductionVoiceLineStatus,
  type ProductionVoiceSynthesizeApiSuccess,
} from "@/lib/production/voice-tts-client";
import {
  driveDurableJobToCompletion,
  type PublicVoiceBatchJob,
} from "@/lib/studio/durable-job-client";
import { parseApiResponseSafely } from "@/lib/studio/error-classification";

interface ProductionVoiceTtsPanelProps {
  lang: UiLanguage;
  snapshot: ProductionRoomSnapshot;
  voiceProviders?: ConfiguredVoiceProviderOption[];
  selectedVoiceProvider?: VoiceProviderId;
  selectedVoiceModel?: string;
  onVoiceSelectionChange?: (provider: VoiceProviderId, modelId: string) => void;
  onVerifyVoiceProviders?: () => Promise<void> | void;
  verifyingVoiceProviders?: boolean;
  onTakePersisted?: (
    take: ProductionAudioAssetTakeSummary,
    response: ProductionVoiceSynthesizeApiSuccess
  ) => void;
  onRefreshSnapshot?: () => Promise<void> | void;
}

function formatIdr(amount: number): string {
  return `Rp ${Math.round(Math.max(0, amount)).toLocaleString("id-ID")}`;
}

function voiceStatusMeta(
  status: ProductionVoiceLineStatus,
  isId: boolean
): { label: string; classes: string } {
  switch (status) {
    case "completed":
      return {
        label: isId ? "Selesai" : "Completed",
        classes: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
      };
    case "processing":
      return {
        label: isId ? "Sedang Diproses" : "Processing",
        classes: "bg-sky-500/15 text-sky-300 border-sky-500/35",
      };
    case "failed":
      return {
        label: isId ? "Gagal" : "Failed",
        classes: "bg-rose-500/15 text-rose-300 border-rose-500/40",
      };
    default:
      return {
        label: isId ? "Belum Dibuat" : "Not Created",
        classes: "bg-white/[0.05] text-gray-300 border-white/15",
      };
  }
}

export function ProductionVoiceTtsPanel({
  lang,
  snapshot,
  voiceProviders,
  selectedVoiceProvider,
  selectedVoiceModel,
  onVoiceSelectionChange,
  onVerifyVoiceProviders,
  verifyingVoiceProviders = false,
  onTakePersisted,
  onRefreshSnapshot,
}: ProductionVoiceTtsPanelProps) {
  const isId = lang === "id";
  const effectiveVoiceProviders = voiceProviders ?? snapshot.configuredVoiceProviders ?? [];
  const [localVoiceProvider, setLocalVoiceProvider] = useState<VoiceProviderId>(
    selectedVoiceProvider ??
      snapshot.activeRunVoiceProvider ??
      snapshot.project?.voiceProvider ??
      snapshot.activeVoiceProvider ??
      "kiosapi_id"
  );
  const [localVoiceModel, setLocalVoiceModel] = useState<string>(
    selectedVoiceModel ??
      snapshot.activeRunVoiceModel ??
      snapshot.project?.voiceModel ??
      getDefaultVoiceModelDescriptor("kiosapi_id").modelId
  );
  const activeVoiceProvider: VoiceProviderId = selectedVoiceProvider ?? localVoiceProvider;
  const activeVoiceModel: string = selectedVoiceModel ?? localVoiceModel;
  const handleVoiceChange = (prov: VoiceProviderId, modelId: string) => {
    setLocalVoiceProvider(prov);
    setLocalVoiceModel(modelId);
    onVoiceSelectionChange?.(prov, modelId);
  };
  const paidVoiceEnabled = Boolean(snapshot.paidVoiceGenerationEnabled);
  const spendingCapIdr = snapshot.voiceBudgetControl?.perJobCapIdr ?? null;
  const monthlyCapIdr = snapshot.voiceBudgetControl?.monthlyCapIdr ?? null;
  const hardStopEnabled = Boolean(snapshot.voiceBudgetControl?.hardStopEnabled);

  const [runtimeOverrides, setRuntimeOverrides] = useState<
    Record<string, ProductionVoiceCueState>
  >({});
  const [maxCapInput, setMaxCapInput] = useState<string>(
    spendingCapIdr !== null ? String(spendingCapIdr) : ""
  );
  const [busySceneId, setBusySceneId] = useState<string | null>(null);
  const [durableVoiceJob, setDurableVoiceJob] = useState<PublicVoiceBatchJob | null>(null);
  const durableVoiceAbortRef = useRef<AbortController | null>(null);
  const durableVoiceRunningRef = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const [panelFeedback, setPanelFeedback] = useState<{
    tone: "ok" | "warn" | "err";
    text: string;
  } | null>(null);

  // Derive current cues cleanly from server snapshot + transient client execution overlays (zero useEffect setState)
  const cues = useMemo(() => {
    const targetModelId = (
      activeVoiceModel === "xai/grok-tts" ||
      activeVoiceModel === "minimax/speech-2.8-turbo" ||
      activeVoiceModel === "minimax/speech-2.8-hd"
        ? activeVoiceModel
        : "xai/grok-tts"
    ) as KiosApiIdTtsModelId;
    const fresh = buildInitialProductionVoiceCueStates(snapshot, targetModelId);
    return fresh.map((nextItem) => {
      const override = runtimeOverrides[`${nextItem.sceneId}:${nextItem.dialogueLineId}`];
      if (!override) return nextItem;
      if (override.status === "processing") return override;
      if (nextItem.status === "completed") {
        if (
          override.status === "completed" &&
          override.takeVersion > nextItem.takeVersion
        ) {
          return override;
        }
        return nextItem;
      }
      if (override.status === "completed" && override.audioAssetId) return override;
      if (override.status === "failed") {
        return {
          ...nextItem,
          status: "failed" as const,
          errorCode: override.errorCode,
          errorMessage: override.errorMessage,
        };
      }
      return nextItem;
    });
  }, [snapshot, runtimeOverrides, activeVoiceModel]);

  const parsedRequestedCap = useMemo(() => {
    const trimmed = maxCapInput.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }, [maxCapInput]);

  const effectiveCapIdr = useMemo(
    () =>
      resolveEffectiveVoiceCapIdr({
        requestedCapIdr: parsedRequestedCap,
        spendingControlCapIdr: spendingCapIdr,
        hardStopEnabled,
      }),
    [parsedRequestedCap, spendingCapIdr, hardStopEnabled]
  );

  const summary = useMemo(
    () =>
      estimateProductionVoiceBatch({
        cues,
        requestedCapIdr: parsedRequestedCap,
        spendingControlCapIdr: spendingCapIdr,
        hardStopEnabled,
      }),
    [cues, parsedRequestedCap, spendingCapIdr, hardStopEnabled]
  );

  const cuesByScene = useMemo(() => {
    const map = new Map<
      string,
      {
        sceneId: string;
        sceneNumber: number;
        sceneTitle: string;
        cues: ProductionVoiceCueState[];
      }
    >();
    for (const cue of cues) {
      const existing = map.get(cue.sceneId);
      if (existing) {
        existing.cues.push(cue);
      } else {
        map.set(cue.sceneId, {
          sceneId: cue.sceneId,
          sceneNumber: cue.sceneNumber,
          sceneTitle: cue.sceneTitle,
          cues: [cue],
        });
      }
    }
    return [...map.values()].sort((a, b) => a.sceneNumber - b.sceneNumber);
  }, [cues]);

  const updateCue = (updated: ProductionVoiceCueState) => {
    const key = `${updated.sceneId}:${updated.dialogueLineId}`;
    setRuntimeOverrides((prev) => ({
      ...prev,
      [key]: updated,
    }));
  };

  const emitPersistedTake = (
    cue: ProductionVoiceCueState,
    res: ProductionVoiceSynthesizeApiSuccess
  ) => {
    if (!onTakePersisted) return;
    onTakePersisted(
      {
        id: res.audioAssetId,
        sceneId: cue.sceneId,
        dialogueLineId: cue.dialogueLineId,
        speakerSlug: res.characterSlug,
        storageBucket: res.storageBucket,
        storagePath: res.storagePath,
        voiceProfileId: res.voiceProfileId,
        voiceProfileVersion: res.voiceProfileVersion,
        voiceId: res.voiceId,
        modelId: res.modelId,
        language: res.language,
        takeVersion: res.takeVersion,
        totalTakeVersions: cue.totalTakeVersions,
        isActiveTake: res.isActiveTake,
        idempotencyHash: res.idempotencyHash,
        durationSeconds: res.durationSeconds,
        startOffsetSeconds: res.startOffsetSeconds,
        offsetMs: res.offsetMs,
        volumeGain: res.volumeGain,
        estimatedCostIdr: res.estimatedCostIdr,
        billedCostIdr: res.billedCostIdr,
        createdAt: new Date().toISOString(),
      },
      res
    );
  };

  const handleSynthesizeLine = async (
    cue: ProductionVoiceCueState,
    regenerate = false
  ) => {
    if (!snapshot.project) return;
    setPanelFeedback(null);

    const blockInfo = getVoiceLineBlockInfo({
      cue,
      paidVoiceGenerationEnabled: paidVoiceEnabled,
      effectiveCapIdr,
      lang,
    });
    if (blockInfo) {
      setPanelFeedback({
        tone: blockInfo.code === "paid_gate_off" ? "warn" : "err",
        text: blockInfo.message,
      });
      return;
    }

    const processingCue: ProductionVoiceCueState = {
      ...cue,
      status: "processing",
      errorCode: null,
      errorMessage: null,
    };
    updateCue(processingCue);

    const outcome = await synthesizeDialogueLineRequest({
      projectId: snapshot.project.id,
      episodeId: snapshot.project.episodeId ?? null,
      productionRunId: snapshot.activeRun?.id ?? null,
      provider: activeVoiceProvider,
      modelId: activeVoiceModel as KiosApiIdTtsModelId,
      cue: processingCue,
      paidVoiceGenerationEnabled: paidVoiceEnabled,
      effectiveCapIdr,
      regenerate,
      lang,
    });

    updateCue(outcome.cue);

    if (outcome.ok && outcome.response) {
      emitPersistedTake(outcome.cue, outcome.response);
      setPanelFeedback({
        tone: "ok",
        text: isId
          ? `${outcome.cue.speakerName} (${outcome.cue.dialogueLineId}) · ${outcome.response.deduplicated ? "Reuse idempoten (Rp 0)" : `Tersimpan v${outcome.response.takeVersion} · Biaya ${formatIdr(outcome.response.billedCostIdr)}`} · Durasi ${outcome.response.durationSeconds.toFixed(2)}s · Siap untuk FFmpeg Worker.`
          : `${outcome.cue.speakerName} (${outcome.cue.dialogueLineId}) · ${outcome.response.deduplicated ? "Idempotent reuse (Rp 0)" : `Saved v${outcome.response.takeVersion} · Billed ${formatIdr(outcome.response.billedCostIdr)}`} · Duration ${outcome.response.durationSeconds.toFixed(2)}s · Ready for FFmpeg Worker.`,
      });
    } else {
      setPanelFeedback({
        tone: outcome.httpStatus === 403 ? "warn" : "err",
        text:
          outcome.cue.errorMessage ??
          (isId ? "Sintesis dialog gagal." : "Dialogue synthesis failed."),
      });
    }
  };

  const handleSynthesizeScene = async (
    sceneId: string,
    sceneNumber: number,
    sceneCues: ProductionVoiceCueState[]
  ) => {
    if (!snapshot.project) return;
    setPanelFeedback(null);

    const sceneEst = estimateProductionVoiceBatch({
      cues: sceneCues,
      requestedCapIdr: parsedRequestedCap,
      spendingControlCapIdr: spendingCapIdr,
      hardStopEnabled,
    });

    if (sceneEst.pendingLines === 0) {
      setPanelFeedback({
        tone: "ok",
        text: isId
          ? `Seluruh ${sceneEst.completedLines} baris dialog di Scene ${sceneNumber} sudah memiliki audio aktif di audio_assets (Rp 0). Gunakan tombol "Versi Baru" pada baris tertentu jika ingin meregenerasi append-only.`
          : `All ${sceneEst.completedLines} dialogue lines in Scene ${sceneNumber} already have active audio_assets takes (Rp 0). Use "New Version" on a specific line for append-only regeneration.`,
      });
      return;
    }

    if (!paidVoiceEnabled) {
      setPanelFeedback({
        tone: "warn",
        text: isId
          ? "Paid Voice Generation masih OFF (PAID_VOICE_GENERATION_ENABLED=false). Tidak ada panggilan KiosAPI.id TTS yang dikirim (Rp 0)."
          : "Paid Voice Generation is OFF (PAID_VOICE_GENERATION_ENABLED=false). Zero KiosAPI.id TTS requests were sent (Rp 0).",
      });
      return;
    }

    if (sceneEst.unapprovedSpeakers.length > 0) {
      setPanelFeedback({
        tone: "err",
        text: isId
          ? `Scene ${sceneNumber} belum dapat disintesis karena Voice Identity Bible belum disetujui untuk: ${sceneEst.unapprovedSpeakers.join(", ")}. Selesaikan approval di /review terlebih dahulu.`
          : `Scene ${sceneNumber} cannot be synthesized because Voice Identity Bible is not approved for: ${sceneEst.unapprovedSpeakers.join(", ")}. Complete approval in /review first.`,
      });
      return;
    }

    if (sceneEst.exceedsCap) {
      setPanelFeedback({
        tone: "err",
        text: isId
          ? `Estimasi biaya Scene ${sceneNumber} (${formatIdr(sceneEst.estimatedPendingIdr)}) melebihi batas anggaran efektif (${formatIdr(sceneEst.effectiveCapIdr ?? 0)}).`
          : `Scene ${sceneNumber} estimate (${formatIdr(sceneEst.estimatedPendingIdr)}) exceeds effective budget cap (${formatIdr(sceneEst.effectiveCapIdr ?? 0)}).`,
      });
      return;
    }

    setBusySceneId(sceneId);
    try {
      const batch = await synthesizeSceneDialoguesSequentially({
        projectId: snapshot.project.id,
        episodeId: snapshot.project.episodeId ?? null,
        productionRunId: snapshot.activeRun?.id ?? null,
        provider: activeVoiceProvider,
        modelId: activeVoiceModel as KiosApiIdTtsModelId,
        sceneCues,
        paidVoiceGenerationEnabled: paidVoiceEnabled,
        batchCapIdr: effectiveCapIdr,
        includeCompleted: false,
        lang,
        onCueStateChange: (updated) => {
          updateCue(updated);
        },
      });

      if (onRefreshSnapshot) {
        await onRefreshSnapshot();
      }

      setPanelFeedback({
        tone: batch.failedCount > 0 ? "warn" : "ok",
        text: isId
          ? `Scene ${sceneNumber}: ${batch.succeededCount} berhasil (${batch.deduplicatedCount} reuse idempoten), ${batch.failedCount} gagal, ${batch.skippedCount} dilewati · Total tagihan ${formatIdr(batch.totalBilledIdr)}${batch.haltedEarly && batch.haltReason ? ` · Berhenti otomatis: ${batch.haltReason}` : ""}`
          : `Scene ${sceneNumber}: ${batch.succeededCount} succeeded (${batch.deduplicatedCount} idempotent reuse), ${batch.failedCount} failed, ${batch.skippedCount} skipped · Total billed ${formatIdr(batch.totalBilledIdr)}${batch.haltedEarly && batch.haltReason ? ` · Halted: ${batch.haltReason}` : ""}`,
      });
    } finally {
      setBusySceneId(null);
    }
  };

  const trackDurableVoiceBatch = async (
    projectId: string,
    initialJob: PublicVoiceBatchJob
  ) => {
    const controller = new AbortController();
    durableVoiceAbortRef.current = controller;
    setDurableVoiceJob(initialJob);
    const outcome = await driveDurableJobToCompletion<PublicVoiceBatchJob>({
      endpoint: "/api/production/voice/jobs",
      projectId,
      initialJob,
      signal: controller.signal,
      onUpdate: (updated) => setDurableVoiceJob(updated),
    });
    if (outcome.aborted) return;
    if (onRefreshSnapshot) {
      await onRefreshSnapshot();
    }
    const finalJob = outcome.job;
    if (finalJob) {
      setPanelFeedback({
        tone: finalJob.failedCount > 0 ? "warn" : "ok",
        text: isId
          ? `Batch Suara Durable selesai (${finalJob.executionEngine === "vercel_workflow" ? "Vercel Workflow" : "Checkpoint"}): ${finalJob.completedCount}/${finalJob.totalLines} baris berhasil (${finalJob.reusedCount} reuse Rp 0), ${finalJob.failedCount} gagal · Total tagihan ${formatIdr(finalJob.totalBilledCostIdr)}.`
          : `Durable Voice Batch finished (${finalJob.executionEngine === "vercel_workflow" ? "Vercel Workflow" : "Checkpoint"}): ${finalJob.completedCount}/${finalJob.totalLines} lines succeeded (${finalJob.reusedCount} Rp 0 reused), ${finalJob.failedCount} failed · Total billed ${formatIdr(finalJob.totalBilledCostIdr)}.`,
      });
    } else if (!outcome.ok && outcome.errorMessage) {
      setPanelFeedback({ tone: "err", text: outcome.errorMessage });
    }
  };

  useEffect(() => {
    const projectId = snapshot.project?.id;
    if (!projectId) return;
    let cancelled = false;
    const controller = new AbortController();

    const reconnectVoice = async () => {
      try {
        const res = await fetch(
          `/api/production/voice/jobs?projectId=${encodeURIComponent(projectId)}`,
          { headers: { Accept: "application/json" }, cache: "no-store", signal: controller.signal }
        );
        if (cancelled) return;
        const parsed = await parseApiResponseSafely<{
          ok?: boolean;
          found?: boolean;
          job?: PublicVoiceBatchJob | null;
        }>(res);
        const existing = parsed.data?.job ?? null;
        if (!existing || cancelled) return;
        if (existing.status === "running" && !durableVoiceRunningRef.current) {
          durableVoiceRunningRef.current = true;
          setBusySceneId("__episode_durable__");
          try {
            await trackDurableVoiceBatch(projectId, existing);
          } finally {
            durableVoiceRunningRef.current = false;
            if (!cancelled) setBusySceneId(null);
          }
        } else if (existing.status === "failed" && existing.hasResumableSpecs) {
          setDurableVoiceJob(existing);
        }
      } catch {
        // Ignore transient reconnect error on mount
      }
    };

    void reconnectVoice();
    return () => {
      cancelled = true;
      controller.abort();
      durableVoiceAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot.project?.id]);

  const handleSynthesizeEpisodeDurable = async () => {
    if (!snapshot.project || durableVoiceRunningRef.current) return;
    setPanelFeedback(null);

    if (summary.pendingLines === 0) {
      setPanelFeedback({
        tone: "ok",
        text: isId
          ? `Seluruh ${summary.completedLines} baris dialog episode sudah memiliki audio aktif di audio_assets (Rp 0).`
          : `All ${summary.completedLines} episode dialogue lines already have active audio_assets takes (Rp 0).`,
      });
      return;
    }
    if (!paidVoiceEnabled) {
      setPanelFeedback({
        tone: "warn",
        text: isId
          ? "Paid Voice Generation masih OFF (PAID_VOICE_GENERATION_ENABLED=false)."
          : "Paid Voice Generation is OFF (PAID_VOICE_GENERATION_ENABLED=false).",
      });
      return;
    }
    if (summary.unapprovedSpeakers.length > 0) {
      setPanelFeedback({
        tone: "err",
        text: isId
          ? `Voice Identity Bible belum disetujui untuk: ${summary.unapprovedSpeakers.join(", ")}.`
          : `Voice Identity Bible not approved for: ${summary.unapprovedSpeakers.join(", ")}.`,
      });
      return;
    }
    if (summary.exceedsCap) {
      setPanelFeedback({
        tone: "err",
        text: isId
          ? `Estimasi total (${formatIdr(summary.estimatedPendingIdr)}) melebihi batas anggaran (${formatIdr(summary.effectiveCapIdr ?? 0)}).`
          : `Estimated total (${formatIdr(summary.estimatedPendingIdr)}) exceeds budget cap (${formatIdr(summary.effectiveCapIdr ?? 0)}).`,
      });
      return;
    }

    const pendingCues = cues.filter((c) => c.status !== "completed" && c.voiceApproved);
    if (pendingCues.length === 0) return;

    durableVoiceRunningRef.current = true;
    setBusySceneId("__episode_durable__");
    try {
      const res = await fetch("/api/production/voice/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: "start",
          projectId: snapshot.project.id,
          scope: "episode",
          provider: activeVoiceProvider,
          modelId: activeVoiceModel,
          lines: pendingCues.map((cue) => ({
            projectId: snapshot.project!.id,
            episodeId: snapshot.project!.episodeId ?? null,
            sceneId: cue.sceneId,
            sceneNumber: cue.sceneNumber,
            productionRunId: snapshot.activeRun?.id ?? null,
            dialogueLineId: cue.dialogueLineId,
            characterSlug: cue.speakerSlug,
            npcAssignmentId: cue.npcAssignmentId ?? null,
            text: cue.text,
            language: cue.language,
            provider: activeVoiceProvider,
            modelId: activeVoiceModel,
            voiceId: cue.effectiveVoiceId ?? cue.lockedVoiceId ?? undefined,
            startOffsetSeconds: cue.startOffsetSeconds,
            expressive: {
              emotion: cue.emotion,
              speed: cue.baselineSpeed,
              pauseBeforeMs: cue.pauseBeforeMs,
              pauseAfterMs: cue.pauseAfterMs,
              interruptionMode: cue.interruptionMode,
            },
            ...(effectiveCapIdr !== null ? { maxCapIdr: effectiveCapIdr } : {}),
            regenerate: false,
          })),
        }),
      });
      const parsed = await parseApiResponseSafely<{
        ok?: boolean;
        job?: PublicVoiceBatchJob;
        error?: string;
      }>(res);
      if (!parsed.ok || !parsed.data?.ok || !parsed.data.job) {
        setPanelFeedback({
          tone: "err",
          text:
            parsed.data?.error ??
            (isId
              ? `Gagal memulai batch suara durable (HTTP ${parsed.status}).`
              : `Failed to start durable voice batch (HTTP ${parsed.status}).`),
        });
        return;
      }
      await trackDurableVoiceBatch(snapshot.project.id, parsed.data.job);
    } catch (err) {
      setPanelFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error starting durable voice batch.",
      });
    } finally {
      durableVoiceRunningRef.current = false;
      setBusySceneId(null);
    }
  };

  const handleResumeDurableVoiceBatch = async () => {
    if (!snapshot.project || !durableVoiceJob || durableVoiceRunningRef.current) return;
    durableVoiceRunningRef.current = true;
    setBusySceneId("__episode_durable__");
    setPanelFeedback(null);
    try {
      const res = await fetch("/api/production/voice/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          action: "resume",
          projectId: snapshot.project.id,
          jobId: durableVoiceJob.jobId,
        }),
      });
      const parsed = await parseApiResponseSafely<{
        ok?: boolean;
        job?: PublicVoiceBatchJob;
        error?: string;
      }>(res);
      if (!parsed.ok || !parsed.data?.ok || !parsed.data.job) {
        setPanelFeedback({
          tone: "err",
          text:
            parsed.data?.error ??
            (isId
              ? "Gagal melanjutkan batch suara durable."
              : "Failed to resume durable voice batch."),
        });
        return;
      }
      await trackDurableVoiceBatch(snapshot.project.id, parsed.data.job);
    } finally {
      durableVoiceRunningRef.current = false;
      setBusySceneId(null);
    }
  };

  const handleManualRefresh = async () => {
    if (!onRefreshSnapshot) return;
    setRefreshing(true);
    try {
      await onRefreshSnapshot();
    } finally {
      setRefreshing(false);
    }
  };

  const isAnyProcessing =
    busySceneId !== null || cues.some((c) => c.status === "processing");
  const reviewHref = snapshot.project
    ? `/review?project=${encodeURIComponent(snapshot.project.id)}#voice-audition-studio`
    : "/review#voice-audition-studio";

  return (
    <section
      aria-label="Production Dialogue TTS Pipeline"
      className="studio-card rounded-2xl p-6 space-y-5 border border-[#F59E0B]/25"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Mic className="h-4 w-4 text-[#E11D48]" />
            <h3 className="text-base font-bold text-white">
              {isId
                ? "Production TTS Pipeline — Sintesis Dialog (Kiosapi.id · Grok TTS · xai/grok-tts)"
                : "Production TTS Pipeline — Dialogue Synthesis (Kiosapi.id · Grok TTS · xai/grok-tts)"}
            </h3>
            <span
              className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                paidVoiceEnabled
                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                  : "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40"
              }`}
            >
              {paidVoiceEnabled
                ? "PAID VOICE GATE: ON"
                : "PAID VOICE GATE: OFF (Rp 0)"}
            </span>
          </div>
          <p className="text-xs text-gray-400">
            {isId
              ? "Eksklusif Kiosapi.id · Grok TTS (xai/grok-tts · Rp 500/1k karakter · MP3 · maxAttempts=1 · tanpa fallback otomatis ke MiniMax). Setiap audio tersimpan ke private bucket audio & public.audio_assets serta otomatis terhubung ke FFmpeg Worker."
              : "Exclusively Kiosapi.id · Grok TTS (xai/grok-tts · Rp 500/1k chars · MP3 · maxAttempts=1 · no automatic fallback to MiniMax). Persisted to private audio bucket & public.audio_assets and auto-loaded by FFmpeg Worker."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Link
            href={reviewHref}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 px-3 py-1.5 text-[11px] font-semibold text-gray-200 transition-colors"
          >
            <Volume2 className="h-3.5 w-3.5 text-[#F59E0B]" />
            <span>{isId ? "Voice Identity Bible (/review)" : "Voice Identity Bible (/review)"}</span>
          </Link>
          {onRefreshSnapshot && (
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleManualRefresh()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/12 px-3 py-1.5 text-[11px] font-semibold text-gray-200 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              <span>{isId ? "Refresh ($0.00)" : "Refresh ($0.00)"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Independent Manual AI Voice Provider & Model Selection + Persona Compatibility + Cost Estimate */}
      <ManualVoiceProviderSelector
        lang={lang}
        providers={effectiveVoiceProviders}
        selectedProvider={activeVoiceProvider}
        selectedModelId={activeVoiceModel}
        onChange={handleVoiceChange}
        language={snapshot.project?.dialogueLanguage ?? "id"}
        totalChars={summary.pendingChars > 0 ? summary.pendingChars : summary.totalChars}
        segments={cues.map((c) => ({
          id: `${c.sceneId}:${c.dialogueLineId}`,
          speakerName: `${c.speakerName} (S${c.sceneNumber})`,
          charCount: c.charCount,
        }))}
        personas={snapshot.characters
          .filter((ch) => ch.isOfficialMascot)
          .map((ch) => ({
            slug: ch.slug,
            name: ch.name,
            approvedStatus: ch.voiceApproved ? "approved" : "draft",
            isLocked: Boolean(ch.voiceApproved && ch.providerVoiceId),
            lockedVoiceId: ch.providerVoiceId ?? null,
            lockedProvider: "kiosapi_id",
          }))}
        locked={summary.completedLines > 0 && Boolean(snapshot.activeRun)}
        lockedReason={
          isId
            ? `${summary.completedLines} audio dialog sudah selesai pada run ini. Aset suara yang sudah selesai tetap utuh dan tidak diganti otomatis.`
            : `${summary.completedLines} dialogue take(s) are already completed on this run. Completed audio assets remain untouched.`
        }
        onVerifyConnections={onVerifyVoiceProviders}
        verifyingConnections={verifyingVoiceProviders}
      />

      {/* Explicit Gate & Voice Identity Bible Warnings */}
      {!paidVoiceEnabled && (
        <div className="rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/35 px-4 py-3 text-xs text-[#FBBF24] flex items-start gap-2.5">
          <Lock className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="font-bold">
              {isId
                ? "Paid Voice Generation Masih OFF (`PAID_VOICE_GENERATION_ENABLED = false`)"
                : "Paid Voice Generation is Still OFF (`PAID_VOICE_GENERATION_ENABLED = false`)"}
            </p>
            <p className="text-[11px] text-[#FDE68A]/90">
              {isId
                ? "Tombol sintesis berbayar ke POST /api/production/voice/synthesize terkunci fail-closed di klien dan server (HTTP 403). Tidak ada panggilan KiosAPI.id TTS, upload Storage, atau pemotongan saldo yang terjadi sampai owner membuka gate secara eksplisit."
                : "Paid synthesis triggers to POST /api/production/voice/synthesize are locked fail-closed on both client and server (HTTP 403). Zero KiosAPI.id TTS calls, Storage uploads, or balance charges occur until explicitly enabled by the owner."}
            </p>
          </div>
        </div>
      )}

      {summary.unapprovedSpeakers.length > 0 && (
        <div className="rounded-xl bg-rose-500/12 border border-rose-500/35 px-4 py-3 text-xs text-rose-200 flex items-start gap-2.5">
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-300" />
          <div className="space-y-1">
            <p className="font-bold">
              {isId
                ? `Voice Profile Belum Disetujui Owner: ${summary.unapprovedSpeakers.join(", ")}`
                : `Voice Profile Pending Owner Approval: ${summary.unapprovedSpeakers.join(", ")}`}
            </p>
            <p className="text-[11px] text-rose-200/85">
              {isId
                ? "Preset suara Neoz, Vara, Yuji, dan NPC hanya boleh berasal dari Voice Identity Bible yang sudah disetujui & dikunci owner. Sistem tidak pernah memilih preset otomatis. Lakukan audisi dan persetujuan di "
                : "Voice presets for Neoz, Vara, Yuji, and NPCs must come strictly from owner-approved & locked Voice Identity Bible entries. No voice is ever auto-selected. Approve voices in "}
              <Link href={reviewHref} className="underline font-bold text-white">
                Voice Audition Studio (/review)
              </Link>
              .
            </p>
          </div>
        </div>
      )}

      {/* Preset Conflict Warning (Mascot↔Mascot or Retroactive Mascot↔NPC) */}
      {(snapshot.voicePresetConflicts?.length ?? 0) > 0 && (
        <div className="rounded-xl bg-rose-500/15 border border-rose-500/45 px-4 py-3 text-xs text-rose-200 space-y-1">
          <p className="font-bold flex items-center gap-1.5 text-rose-100">
            <AlertTriangle className="h-4 w-4 text-rose-300 shrink-0" />
            {isId
              ? "Konflik Preset Suara Terdeteksi (Maskot / NPC)"
              : "Voice Preset Conflict Detected (Mascot / NPC)"}
          </p>
          <ul className="list-disc pl-5 text-[11px] space-y-0.5">
            {snapshot.voicePresetConflicts!.map((c, idx) => (
              <li key={`${c.kind}-${c.voiceId}-${idx}`}>{c.message}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Voice Identity Bible & Immutable Version History Strip */}
      {snapshot.characters.some((c) => c.isOfficialMascot) && (
        <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#F59E0B]">
              {isId
                ? "Identitas Suara Maskot, Baseline Speed, Bilingual & Riwayat Versi"
                : "Mascot Voice Identity, Baseline Speed, Bilingual & Version History"}
            </p>
            <span className="text-[10px] font-mono text-gray-400">
              {isId
                ? "Konflik preset: "
                : "Preset conflicts: "}
              <strong
                className={
                  (snapshot.voicePresetConflicts?.length ?? 0) === 0
                    ? "text-emerald-300"
                    : "text-rose-300"
                }
              >
                {snapshot.voicePresetConflicts?.length ?? 0}
              </strong>
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[11px]">
            {snapshot.characters
              .filter((c) => c.isOfficialMascot)
              .map((char) => {
                const slug = (char.officialMascotSlug ?? char.slug) as MascotSlug;
                const plan =
                  slug === "neoz" || slug === "vara" || slug === "yuji"
                    ? MASCOT_VOICE_CANDIDATE_PLANS[slug]
                    : null;
                const effectiveSpeed = getCharacterBaselineSpeed(
                  slug,
                  char.approvedSpeed ?? char.baselineSpeed ?? null
                );
                const history = char.voiceVersionHistory ?? [];
                const bi = char.bilingualStatus;

                return (
                  <div
                    key={char.slug}
                    className="rounded-xl bg-[#17181F] border border-white/8 p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-white">
                        {char.name}{" "}
                        {plan && (
                          <span className="text-[10px] font-mono text-[#F59E0B]">
                            ({plan.personalityCanon})
                          </span>
                        )}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[9px] font-bold border ${
                          char.voiceApproved && char.providerVoiceId
                            ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                            : "bg-amber-500/15 text-amber-300 border-amber-500/35"
                        }`}
                      >
                        {char.voiceApproved && char.providerVoiceId
                          ? `v${char.voiceVersion ?? 1} · LOCKED`
                          : isId
                            ? "BELUM DIKUNCI"
                            : "UNLOCKED"}
                      </span>
                    </div>
                    <p className="font-mono text-[10px] text-gray-300 truncate">
                      {char.providerVoiceId ??
                        (plan
                          ? `${isId ? "Kandidat:" : "Candidates:"} ${plan.primaryAuditionCandidates.join(" / ")}`
                          : "—")}
                    </p>
                    <p className="font-mono text-[10px] text-gray-400">
                      Speed: <strong className="text-white">{effectiveSpeed.toFixed(2)}x</strong>
                      {char.approvedSpeed ? " (approved)" : " (default)"} ·{" "}
                      ID:{" "}
                      <strong
                        className={
                          bi?.idStatus === "approved_real_audition"
                            ? "text-emerald-300"
                            : "text-amber-300"
                        }
                      >
                        {bi?.idStatus === "approved_real_audition"
                          ? isId
                            ? "Teruji"
                            : "Audited"
                          : isId
                            ? "Perlu Audisi"
                            : "Pending"}
                      </strong>{" "}
                      · EN:{" "}
                      <strong
                        className={
                          bi?.enStatus === "approved_real_audition"
                            ? "text-emerald-300"
                            : "text-amber-300"
                        }
                      >
                        {bi?.enStatus === "approved_real_audition"
                          ? isId
                            ? "Teruji"
                            : "Audited"
                          : isId
                            ? "Perlu Audisi"
                            : "Pending"}
                      </strong>
                    </p>
                    <p className="font-mono text-[10px] text-gray-500 truncate">
                      {isId ? "Riwayat versi:" : "Version history:"}{" "}
                      {history.length > 0
                        ? history
                            .slice(0, 3)
                            .map((h) => `v${h.version}(${h.voiceId ?? "draft"})`)
                            .join(" → ")
                        : isId
                          ? "v1 draft (belum ada lock)"
                          : "v1 draft (unlocked)"}
                    </p>
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {/* Cost Estimate & Budget Cap Summary Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3.5 space-y-1">
          <span className="text-[10px] text-gray-400 block uppercase tracking-wide">
            {isId ? "Status Audio Dialog" : "Dialogue Audio Status"}
          </span>
          <p className="text-lg font-extrabold font-mono text-white">
            {summary.completedLines} / {summary.totalLines}{" "}
            <span className="text-xs font-normal text-emerald-300">
              {isId ? "selesai" : "done"}
            </span>
          </p>
          <p className="text-[10px] font-mono text-gray-400">
            {isId
              ? `${summary.pendingLines} belum/antre · ${summary.processingLines} proses · ${summary.failedLines} gagal`
              : `${summary.pendingLines} pending · ${summary.processingLines} processing · ${summary.failedLines} failed`}
          </p>
        </div>

        <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3.5 space-y-1">
          <span className="text-[10px] text-gray-400 block uppercase tracking-wide flex items-center gap-1">
            <Coins className="h-3 w-3 text-[#F59E0B]" />
            {isId ? "Estimasi Sisa Dialog (IDR)" : "Remaining Dialogue Est. (IDR)"}
          </span>
          <p className="text-lg font-extrabold font-mono text-[#FBBF24]">
            {formatIdr(summary.estimatedPendingIdr)}
          </p>
          <p className="text-[10px] font-mono text-gray-400">
            {summary.pendingChars.toLocaleString("id-ID")}{" "}
            {isId ? "karakter tersisa" : "remaining chars"} ·{" "}
            {isId ? "Total episode:" : "Episode total:"}{" "}
            {formatIdr(summary.estimatedAllIdr)}
          </p>
        </div>

        <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3.5 space-y-1.5">
          <label
            htmlFor="production-tts-max-cap-idr"
            className="text-[10px] text-gray-400 block uppercase tracking-wide"
          >
            {isId ? "Batas Anggaran per Proses (IDR)" : "Per-Synthesis Budget Cap (IDR)"}
          </label>
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-mono text-gray-400">Rp</span>
            <input
              id="production-tts-max-cap-idr"
              type="number"
              min={0}
              step={500}
              placeholder={isId ? "Tanpa batas" : "Unlimited"}
              value={maxCapInput}
              onChange={(e) => setMaxCapInput(e.target.value)}
              className="w-full rounded-lg bg-[#17181F] border border-white/15 px-2 py-1 text-xs font-mono font-bold text-white focus:outline-none focus:border-[#F59E0B]"
            />
          </div>
          <p className="text-[10px] font-mono text-gray-400">
            {isId ? "Efektif:" : "Effective:"}{" "}
            <strong className={summary.exceedsCap ? "text-rose-300" : "text-emerald-300"}>
              {effectiveCapIdr !== null
                ? formatIdr(effectiveCapIdr)
                : isId
                  ? "Tanpa Batas (Owner)"
                  : "Unlimited (Owner)"}
            </strong>
            {monthlyCapIdr !== null
              ? ` · ${isId ? "Bulanan:" : "Monthly:"} ${formatIdr(monthlyCapIdr)}`
              : ""}
            {hardStopEnabled ? " (Hard Stop)" : ""}
          </p>
        </div>

        <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3.5 space-y-1">
          <span className="text-[10px] text-gray-400 block uppercase tracking-wide flex items-center gap-1">
            <Layers className="h-3 w-3 text-emerald-400" />
            {isId ? "Koneksi FFmpeg Worker" : "FFmpeg Worker Binding"}
          </span>
          <p className="text-sm font-bold text-emerald-300">
            {summary.completedLines > 0
              ? isId
                ? `${summary.completedLines} track audio_assets siap`
                : `${summary.completedLines} audio_assets tracks ready`
              : isId
                ? "Menunggu sintesis audio"
                : "Awaiting audio synthesis"}
          </p>
          <p className="text-[10px] text-gray-400 leading-snug">
            {isId
              ? "Private bucket audio · Idempotent SHA-256 · Append-only versioning · Otomatis dimuat POST /api/production/assemble."
              : "Private audio bucket · SHA-256 idempotent · Append-only versions · Auto-loaded by POST /api/production/assemble."}
          </p>
        </div>
      </div>

      {/* Durable Background Episode Voice Synthesis Bar (Zero-Timeout Workflow) */}
      {summary.totalLines > 0 && (
        <div className="rounded-xl bg-[#090A0F] border border-sky-500/30 p-3.5 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-bold text-white flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-sky-400" />
                {isId
                  ? "Sintesis Batch Seluruh Episode (Durable · Bebas Timeout)"
                  : "Full-Episode Durable Voice Batch (Zero-Timeout)"}
              </p>
              <p className="text-[11px] text-gray-400">
                {isId
                  ? "Menjalankan 1 baris per tahap durable di background — aman untuk episode panjang, tahan refresh, dan otomatis melewati baris yang sudah selesai (Rp 0)."
                  : "Runs one dialogue line per durable background step — safe for long episodes, survives page refresh, and skips completed lines automatically (Rp 0)."}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {durableVoiceJob?.status === "failed" && durableVoiceJob.hasResumableSpecs && (
                <button
                  type="button"
                  disabled={isAnyProcessing}
                  onClick={() => void handleResumeDurableVoiceBatch()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>
                    {isId ? "Lanjutkan Batch Terakhir" : "Resume Last Batch"}
                  </span>
                </button>
              )}
              <button
                type="button"
                disabled={
                  !paidVoiceEnabled ||
                  summary.unapprovedSpeakers.length > 0 ||
                  summary.exceedsCap ||
                  summary.pendingLines === 0 ||
                  isAnyProcessing
                }
                onClick={() => void handleSynthesizeEpisodeDurable()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-45 disabled:cursor-not-allowed px-3.5 py-1.5 text-[11px] font-bold text-white cursor-pointer"
              >
                <Mic className="h-3.5 w-3.5" />
                <span>
                  {busySceneId === "__episode_durable__"
                    ? isId
                      ? "Memproses Batch Durable..."
                      : "Processing Durable Batch..."
                    : isId
                      ? `Sintesis ${summary.pendingLines} Baris Tersisa (${formatIdr(summary.estimatedPendingIdr)})`
                      : `Synthesize ${summary.pendingLines} Remaining Lines (${formatIdr(summary.estimatedPendingIdr)})`}
                </span>
              </button>
            </div>
          </div>
          {durableVoiceJob && durableVoiceJob.status === "running" && (
            <div className="space-y-1.5 pt-1 border-t border-white/10">
              <div className="flex flex-wrap items-center justify-between text-[11px] font-mono text-sky-300">
                <span>
                  {durableVoiceJob.executionEngine === "vercel_workflow"
                    ? "Vercel Durable Workflow"
                    : "Checkpointed Step Engine"}{" "}
                  · {durableVoiceJob.completedCount + durableVoiceJob.failedCount}/
                  {durableVoiceJob.totalLines}{" "}
                  {isId ? "baris diproses" : "lines processed"}
                </span>
                <span>
                  {durableVoiceJob.progressPercent}% ·{" "}
                  {formatIdr(durableVoiceJob.totalBilledCostIdr)}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full bg-sky-400 transition-all duration-500"
                  style={{ width: `${Math.max(5, durableVoiceJob.progressPercent)}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Inline Feedback Banner */}
      {panelFeedback && (
        <div
          role="status"
          className={`rounded-xl px-4 py-3 text-xs flex items-start gap-2 border ${
            panelFeedback.tone === "ok"
              ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
              : panelFeedback.tone === "warn"
                ? "bg-[#F59E0B]/15 border-[#F59E0B]/35 text-[#FBBF24]"
                : "bg-rose-500/15 border-rose-500/40 text-rose-200"
          }`}
        >
          {panelFeedback.tone === "ok" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          ) : panelFeedback.tone === "warn" ? (
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          ) : (
            <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          )}
          <span>{panelFeedback.text}</span>
        </div>
      )}

      {/* Scene & Per-Line Dialogue Synthesis List */}
      {cuesByScene.length === 0 ? (
        <div className="rounded-xl bg-[#090A0F] border border-white/8 p-5 text-xs text-gray-400">
          {isId
            ? "Belum ada baris dialog pada scene proyek ini. Buat cerita & dialog terlebih dahulu melalui Create (/create) dan Creative Review (/review)."
            : "No dialogue lines found in this project's scenes yet. Generate story & dialogue in Create (/create) and Creative Review (/review) first."}
        </div>
      ) : (
        <div className="space-y-4">
          {cuesByScene.map((group) => {
            const sceneEst = estimateProductionVoiceBatch({
              cues: group.cues,
              requestedCapIdr: parsedRequestedCap,
              spendingControlCapIdr: spendingCapIdr,
              hardStopEnabled,
            });
            const sceneBlocked =
              !paidVoiceEnabled ||
              sceneEst.unapprovedSpeakers.length > 0 ||
              sceneEst.exceedsCap ||
              sceneEst.pendingLines === 0 ||
              isAnyProcessing;

            return (
              <div
                key={group.sceneId}
                className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3"
              >
                {/* Scene Header + Scene-Level Trigger */}
                <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/8 pb-3">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-extrabold text-white">
                        Scene {group.sceneNumber}: {group.sceneTitle}
                      </span>
                      <span className="text-[10px] font-mono text-gray-400">
                        {sceneEst.completedLines}/{sceneEst.totalLines}{" "}
                        {isId ? "selesai" : "done"} ·{" "}
                        {sceneEst.totalChars.toLocaleString("id-ID")}{" "}
                        {isId ? "karakter" : "chars"}
                      </span>
                    </div>
                    <p className="text-[11px] font-mono text-[#FBBF24]">
                      {isId ? "Estimasi sisa adegan:" : "Remaining scene est.:"}{" "}
                      {formatIdr(sceneEst.estimatedPendingIdr)}
                      {sceneEst.exceedsCap
                        ? isId
                          ? " · Melebihi batas anggaran!"
                          : " · Exceeds budget cap!"
                        : ""}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={sceneBlocked}
                    onClick={() =>
                      void handleSynthesizeScene(
                        group.sceneId,
                        group.sceneNumber,
                        group.cues
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:bg-white/[0.06] disabled:text-gray-500 disabled:cursor-not-allowed px-3.5 py-2 text-[11px] font-bold text-white transition cursor-pointer"
                  >
                    {busySceneId === group.sceneId ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : !paidVoiceEnabled ? (
                      <Lock className="h-3.5 w-3.5" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {busySceneId === group.sceneId
                        ? isId
                          ? "Mensintesis Adegan..."
                          : "Synthesizing Scene..."
                        : sceneEst.pendingLines === 0
                          ? isId
                            ? "Semua Baris Selesai"
                            : "All Lines Completed"
                          : !paidVoiceEnabled
                            ? isId
                              ? `Sintesis Adegan (${sceneEst.pendingLines} baris · Terkunci OFF)`
                              : `Synthesize Scene (${sceneEst.pendingLines} lines · Locked OFF)`
                            : isId
                              ? `Sintesis Adegan (${sceneEst.pendingLines} baris · ${formatIdr(sceneEst.estimatedPendingIdr)})`
                              : `Synthesize Scene (${sceneEst.pendingLines} lines · ${formatIdr(sceneEst.estimatedPendingIdr)})`}
                    </span>
                  </button>
                </div>

                {/* Per-Line Dialogue Rows */}
                <div className="space-y-2.5">
                  {group.cues.map((cue) => {
                    const pill = voiceStatusMeta(cue.status, isId);
                    const blockInfo = getVoiceLineBlockInfo({
                      cue,
                      paidVoiceGenerationEnabled: paidVoiceEnabled,
                      effectiveCapIdr,
                      lang,
                    });
                    const lineDisabled =
                      Boolean(blockInfo) || cue.status === "processing" || busySceneId !== null;

                    return (
                      <div
                        key={`${cue.sceneId}:${cue.dialogueLineId}`}
                        className="rounded-xl bg-[#17181F] border border-white/8 p-3.5 space-y-2 text-xs"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="space-y-1 min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-bold text-white">{cue.speakerName}</span>
                              <span className="px-2 py-0.5 rounded-md bg-white/[0.05] text-[10px] font-mono text-gray-300">
                                {cue.dialogueLineId}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold border inline-flex items-center gap-1 ${pill.classes}`}
                              >
                                {cue.status === "processing" && (
                                  <RefreshCw className="h-2.5 w-2.5 animate-spin" />
                                )}
                                {pill.label}
                              </span>
                              {cue.voiceApproved && cue.lockedVoiceId ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">
                                  {cue.voiceMappingMode === "provider_mapped_grok" &&
                                  cue.effectiveVoiceId
                                    ? `Grok: ${cue.effectiveVoiceId} · ${activeVoiceModel} (Bible: ${cue.lockedVoiceId})`
                                    : `${cue.lockedVoiceId} · ${activeVoiceModel}`}
                                  {cue.voiceVersion ? ` · v${cue.voiceVersion}` : ""}
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/15 text-rose-300 border border-rose-500/35">
                                  {isId
                                    ? "Voice Bible Belum Disetujui"
                                    : "Voice Bible Unapproved"}
                                </span>
                              )}
                            </div>

                            <p className="text-gray-200 leading-relaxed">“{cue.text}”</p>

                            <p className="text-[10px] font-mono text-gray-400">
                              {cue.language.toUpperCase()} · {cue.charCount}{" "}
                              {isId ? "karakter" : "chars"} · t={cue.startOffsetSeconds}s
                              {cue.canonicalEmotion
                                ? ` · emotion: ${cue.canonicalEmotion}`
                                : cue.emotion
                                  ? ` · emotion: ${cue.emotion}`
                                  : ""}
                              {cue.resolvedSpeed !== undefined
                                ? ` · speed: ${cue.resolvedSpeed.toFixed(2)}x`
                                : ""}
                              {cue.interruptionMode && cue.interruptionMode !== "none"
                                ? ` · ${cue.interruptionMode}`
                                : ""} ·{" "}
                              {isId ? "Est:" : "Est:"}{" "}
                              <strong className="text-[#FBBF24]">
                                {formatIdr(cue.estimatedCostIdr)}
                              </strong>
                            </p>

                            {cue.emotionNormalizationWarning && (
                              <p className="text-[10px] text-amber-300/90">
                                ⚠ {cue.emotionNormalizationWarning}
                              </p>
                            )}

                            {/* Persisted audio_assets & Append-Only Versioning Metadata */}
                            {cue.audioAssetId && cue.storagePath && (
                              <p className="text-[10px] font-mono text-emerald-300/90 break-all">
                                audio_assets:{cue.audioAssetId.slice(0, 8)} · take v
                                {cue.takeVersion}
                                {cue.totalTakeVersions > 1
                                  ? ` (${cue.totalTakeVersions} versi append-only)`
                                  : ""}
                                {cue.durationSeconds !== null
                                  ? ` · ${cue.durationSeconds.toFixed(2)}s MP3`
                                  : ""}
                                {cue.billedCostIdr !== null
                                  ? cue.lastDeduplicated
                                    ? " · Reuse Rp 0"
                                    : ` · Aktual ${formatIdr(cue.billedCostIdr)}`
                                  : ""}
                                {` · ${cue.storageBucket}/${cue.storagePath}`}
                              </p>
                            )}

                            {cue.status === "failed" && cue.errorMessage && (
                              <p className="text-[11px] text-rose-300">
                                <strong>{cue.errorCode ?? "ERROR"}:</strong>{" "}
                                {cue.errorMessage}
                              </p>
                            )}

                            {blockInfo && cue.status !== "failed" && (
                              <p className="text-[11px] text-[#FBBF24]/90">
                                {blockInfo.message}
                              </p>
                            )}
                          </div>

                          {/* Per-Line Actions */}
                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            {cue.status === "completed" ? (
                              <>
                                <button
                                  type="button"
                                  disabled={lineDisabled}
                                  onClick={() => void handleSynthesizeLine(cue, false)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 disabled:cursor-not-allowed border border-white/15 px-2.5 py-1.5 text-[11px] font-semibold text-gray-200 cursor-pointer"
                                >
                                  <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                                  <span>
                                    {isId ? "Reuse Idempoten (Rp 0)" : "Idempotent Reuse (Rp 0)"}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  disabled={lineDisabled}
                                  onClick={() => void handleSynthesizeLine(cue, true)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#E11D48]/20 hover:bg-[#E11D48]/35 disabled:opacity-40 disabled:cursor-not-allowed border border-[#E11D48]/45 px-2.5 py-1.5 text-[11px] font-bold text-rose-200 cursor-pointer"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  <span>
                                    {isId
                                      ? `Versi Baru v${cue.takeVersion + 1} (${formatIdr(cue.estimatedCostIdr)})`
                                      : `New Version v${cue.takeVersion + 1} (${formatIdr(cue.estimatedCostIdr)})`}
                                  </span>
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={lineDisabled}
                                onClick={() => void handleSynthesizeLine(cue, false)}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] disabled:bg-white/[0.06] disabled:text-gray-500 disabled:cursor-not-allowed px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                              >
                                {cue.status === "processing" ? (
                                  <RefreshCw className="h-3 w-3 animate-spin" />
                                ) : !paidVoiceEnabled || !cue.voiceApproved ? (
                                  <Lock className="h-3 w-3" />
                                ) : (
                                  <Mic className="h-3 w-3" />
                                )}
                                <span>
                                  {cue.status === "processing"
                                    ? isId
                                      ? "Memproses..."
                                      : "Processing..."
                                    : !cue.voiceApproved
                                      ? isId
                                        ? "Perlu Voice Approval"
                                        : "Voice Approval Needed"
                                      : !paidVoiceEnabled
                                        ? isId
                                          ? "Sintesis Baris (Terkunci OFF)"
                                          : "Synthesize Line (Locked OFF)"
                                        : isId
                                          ? `Sintesis Baris (${formatIdr(cue.estimatedCostIdr)})`
                                          : `Synthesize Line (${formatIdr(cue.estimatedCostIdr)})`}
                                </span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
