"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import {
  resolveDefaultTtsModelForProvider,
  type OwnerProviderSelectionRecord,
  type TtsProviderId,
} from "@/lib/providers/owner-selection-types";
import type { VideoProviderId } from "@/lib/video/types";

interface ProductionRunLifecycleControlsProps {
  lang: UiLanguage;
  projectId?: string | null;
  activeRun: {
    id: string;
    status: string;
    stage: string;
    totalClips: number;
    completedClips: number;
    failedClips: number;
    reconcilingClips: number;
    errorCode: string | null;
    errorMessage: string | null;
  } | null;
  initialSelection: OwnerProviderSelectionRecord;
  syncedVideoProvider?: VideoProviderId;
  syncedVideoModel?: string;
  syncedVoiceProvider?: TtsProviderId;
  syncedVoiceModel?: string;
  videoSelectionLocked?: boolean;
  hasExhaustedQueuedClips?: boolean;
  onSelectionApplied?: (selection: OwnerProviderSelectionRecord) => void;
  onRefreshSnapshot?: () => Promise<void> | void;
}

export function ProductionRunLifecycleControls({
  lang,
  projectId = null,
  activeRun,
  initialSelection,
  syncedVideoProvider,
  syncedVideoModel,
  syncedVoiceProvider,
  syncedVoiceModel,
  videoSelectionLocked = false,
  hasExhaustedQueuedClips = false,
  onSelectionApplied,
  onRefreshSnapshot,
}: ProductionRunLifecycleControlsProps) {
  const isId = lang === "id";
  const [selection, setSelection] =
    useState<OwnerProviderSelectionRecord>(initialSelection);
  const syncedKey = `${syncedVideoProvider ?? ""}|${syncedVideoModel ?? ""}|${syncedVoiceProvider ?? ""}|${syncedVoiceModel ?? ""}`;
  const [draftOverride, setDraftOverride] = useState<{
    forKey: string;
    videoProvider?: VideoProviderId;
    videoModel?: string;
    ttsProvider?: TtsProviderId;
    ttsModel?: string;
  } | null>(null);
  const activeDraft = draftOverride?.forKey === syncedKey ? draftOverride : null;
  const videoProvider: VideoProviderId =
    activeDraft?.videoProvider ?? syncedVideoProvider ?? selection.videoProvider;
  const videoModel: string =
    activeDraft?.videoModel ?? syncedVideoModel ?? selection.videoModel;
  const ttsProvider: TtsProviderId =
    activeDraft?.ttsProvider ?? syncedVoiceProvider ?? selection.ttsProvider;
  const ttsModel: string =
    activeDraft?.ttsModel ?? syncedVoiceModel ?? selection.ttsModel;
  const [savingProvider, setSavingProvider] = useState(false);

  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const [cancelChecked, setCancelChecked] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [busyAction, setBusyAction] = useState<"cancel" | "recover" | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "warn" | "err";
    text: string;
  } | null>(null);

  const isCompletedRun = activeRun?.status === "completed";
  const canCancel = Boolean(activeRun && !isCompletedRun);
  const canRecover = Boolean(
    activeRun &&
      !isCompletedRun &&
      (activeRun.status === "failed" ||
        activeRun.status === "retrying" ||
        activeRun.status === "needs_reconciliation" ||
        activeRun.failedClips > 0 ||
        activeRun.reconcilingClips > 0 ||
        hasExhaustedQueuedClips)
  );

  const handleSwitchProvider = async () => {
    setSavingProvider(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/providers/selection", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          videoProvider,
          videoModel,
          ttsProvider,
          ttsModel,
          ...(projectId ? { projectId } : {}),
          ...(activeRun?.id ? { productionRunId: activeRun.id } : {}),
          verifyVideoProviderFirst: false,
          ownerConfirmed: true,
        }),
      });
      const data = (await res.json()) as {
        selection?: OwnerProviderSelectionRecord;
        error?: string;
      };
      if (!res.ok || !data.selection) {
        throw new Error(data.error ?? "Gagal memperbarui pilihan provider.");
      }
      setSelection(data.selection);
      setDraftOverride(null);
      onSelectionApplied?.(data.selection);
      setFeedback({
        tone: "ok",
        text: isId
          ? `Pilihan provider diperbarui ($0): Video ${data.selection.videoProvider === "kiosapi_id" ? "Kiosapi.id" : "KiosAPI.com"} (${data.selection.videoModel}) · TTS ${data.selection.ttsModel}. Stage 5 & Stage 6 tersinkronisasi; tidak ada auto-fallback.`
          : `Provider selection updated ($0): Video ${data.selection.videoProvider === "kiosapi_id" ? "Kiosapi.id" : "KiosAPI.com"} (${data.selection.videoModel}) · TTS ${data.selection.ttsModel}. Stage 5 & Stage 6 synced; auto-fallback is OFF.`,
      });
      await onRefreshSnapshot?.();
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Gagal menyimpan provider.",
      });
    } finally {
      setSavingProvider(false);
    }
  };

  const handleCancelRun = async () => {
    if (!activeRun || !cancelChecked) return;
    setBusyAction("cancel");
    setFeedback(null);
    try {
      const res = await fetch("/api/production/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          productionRunId: activeRun.id,
          reason:
            cancelReason.trim() ||
            (isId
              ? "Dibatalkan secara manual oleh owner dari Production Control Center."
              : "Manually cancelled by owner from Production Control Center."),
          ownerConfirmed: true,
        }),
      });
      const data = (await res.json()) as {
        cancelledJobsCount?: number;
        cancelledClipsCount?: number;
        preservedCompletedClipsCount?: number;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? "Gagal membatalkan production run.");
      }
      setCancelConfirmOpen(false);
      setCancelChecked(false);
      setCancelReason("");
      setFeedback({
        tone: "warn",
        text: isId
          ? `Run dibatalkan aman ($0): ${data.cancelledJobsCount ?? 0} job dibatalkan, ${data.preservedCompletedClipsCount ?? 0} klip selesai tetap dipertahankan.`
          : `Run safely cancelled ($0): ${data.cancelledJobsCount ?? 0} jobs cancelled, ${data.preservedCompletedClipsCount ?? 0} completed clips preserved.`,
      });
      await onRefreshSnapshot?.();
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Gagal membatalkan run.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRecoverRun = async (
    action: "resume_incomplete" | "release_stale_leases"
  ) => {
    if (!activeRun) return;
    setBusyAction("recover");
    setFeedback(null);
    try {
      const res = await fetch("/api/production/recover", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          productionRunId: activeRun.id,
          action,
        }),
      });
      const data = (await res.json()) as {
        requeuedClipsCount?: number;
        preservedCompletedClipsCount?: number;
        releasedLeasesCount?: number;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? "Gagal memulihkan production run.");
      }
      setFeedback({
        tone: "ok",
        text: isId
          ? `Pemulihan selesai ($0): ${data.requeuedClipsCount ?? 0} klip belum selesai diantrekan ulang, ${data.preservedCompletedClipsCount ?? 0} klip selesai dipertahankan (tanpa tagihan ganda), ${data.releasedLeasesCount ?? 0} lease kedaluwarsa dilepas.`
          : `Recovery complete ($0): ${data.requeuedClipsCount ?? 0} incomplete clips requeued, ${data.preservedCompletedClipsCount ?? 0} completed clips preserved (zero double billing), ${data.releasedLeasesCount ?? 0} stale leases released.`,
      });
      await onRefreshSnapshot?.();
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Gagal memulihkan run.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <section className="studio-card rounded-2xl p-5 space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="h-9 w-9 rounded-xl bg-[#F59E0B]/15 border border-[#F59E0B]/35 flex items-center justify-center text-[#F59E0B] shrink-0">
            <Cpu className="h-4 w-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-white">
                {isId
                  ? "Production Control Center — Provider Independen, Pembatalan & Pemulihan"
                  : "Production Control Center — Independent Provider, Cancellation & Recovery"}
              </h2>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                <ShieldCheck className="h-3 w-3" />
                <span>Auto-Fallback OFF</span>
              </span>
            </div>
            <p className="text-[11px] text-gray-400 mt-0.5">
              {isId
                ? "Pilih provider Video & TTS secara independen sebelum produksi. Run selesai dilindungi immutable (Completed Run Protection); klip selesai tidak pernah dihapus."
                : "Select Video & TTS providers independently before dispatching. Completed runs remain immutable (Completed Run Protection); completed clips are never deleted."}
            </p>
          </div>
        </div>
      </div>

      {/* Inline Independent Provider & Model Selector */}
      <div className="grid grid-cols-1 md:grid-cols-5 gap-2.5 text-xs">
        <div className="space-y-1">
          <label className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">
            Video Provider {videoSelectionLocked ? (isId ? "(Terkunci Run)" : "(Run Locked)") : ""}
          </label>
          <select
            disabled={videoSelectionLocked}
            value={videoProvider}
            onChange={(e) => {
              const p = e.target.value as VideoProviderId;
              setDraftOverride({
                ...(activeDraft ?? {}),
                forKey: syncedKey,
                videoProvider: p,
                videoModel: p === "kiosapi_id" ? "minimax/h3" : "MiniMax-H3",
              });
            }}
            className="w-full rounded-lg bg-[#090A0F] border border-white/15 px-3 py-2 text-white disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <option value="kiosapi">KiosAPI.com (USD)</option>
            <option value="kiosapi_id">Kiosapi.id (IDR)</option>
          </select>
        </div>

        <div className="space-y-1">
          <label className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">
            Video Model
          </label>
          <select
            disabled={videoSelectionLocked}
            value={videoModel}
            onChange={(e) =>
              setDraftOverride({
                ...(activeDraft ?? {}),
                forKey: syncedKey,
                videoModel: e.target.value,
              })
            }
            className="w-full rounded-lg bg-[#090A0F] border border-white/15 px-3 py-2 text-white font-mono disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {videoProvider === "kiosapi" ? (
              <option value="MiniMax-H3">MiniMax-H3</option>
            ) : (
              <>
                <option value="minimax/h3">minimax/h3</option>
                <option value="minimax/h3-i2v">minimax/h3-i2v</option>
              </>
            )}
          </select>
        </div>

        <div className="space-y-1">
          <label className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">
            Audio / TTS Provider
          </label>
          <select
            value={ttsProvider}
            onChange={(e) => {
              const p = e.target.value as TtsProviderId;
              setDraftOverride({
                ...(activeDraft ?? {}),
                forKey: syncedKey,
                ttsProvider: p,
                ttsModel: resolveDefaultTtsModelForProvider(p),
              });
            }}
            className="w-full rounded-lg bg-[#090A0F] border border-white/15 px-3 py-2 text-white"
          >
            <option value="kiosapi_id">Kiosapi.id (IDR)</option>
            <option value="kiosapi">KiosAPI.com (USD)</option>
          </select>
        </div>

        <div className="space-y-1">
          <label className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">
            TTS Model
          </label>
          <select
            value={ttsModel}
            onChange={(e) =>
              setDraftOverride({
                ...(activeDraft ?? {}),
                forKey: syncedKey,
                ttsModel: e.target.value,
              })
            }
            className="w-full rounded-lg bg-[#090A0F] border border-white/15 px-3 py-2 text-white font-mono"
          >
            {ttsProvider === "kiosapi_id" ? (
              <>
                <option value="xai/grok-tts">xai/grok-tts (Rp 500/1k)</option>
                <option value="minimax/speech-2.8-turbo">
                  minimax/speech-2.8-turbo (Rp 2.500/1k)
                </option>
                <option value="minimax/speech-2.8-hd">
                  minimax/speech-2.8-hd (Rp 4.000/1k)
                </option>
              </>
            ) : (
              <>
                <option value="grok-tts">grok-tts (schema unverified)</option>
                <option value="minimax-speech-2.8-hd-tts">
                  minimax-speech-2.8-hd-tts (schema unverified)
                </option>
                <option value="elevenlabs-v4-tts">
                  elevenlabs-v4-tts (schema unverified)
                </option>
              </>
            )}
          </select>
        </div>

        <div className="flex items-end">
          <button
            type="button"
            disabled={savingProvider}
            onClick={handleSwitchProvider}
            className="w-full rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 px-3 py-2 font-bold text-white transition-colors cursor-pointer"
          >
            {savingProvider
              ? "..."
              : isId
                ? "Terapkan Pilihan ($0)"
                : "Apply Selection ($0)"}
          </button>
        </div>
      </div>

      {/* Run Lifecycle Controls: Cancel & Recover */}
      {activeRun && (
        <div className="pt-3 border-t border-white/8 flex flex-col gap-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-gray-300 font-mono text-[11px]">
              Run: <span className="text-white">{activeRun.id.slice(0, 8)}…</span> ·
              Status: <span className="text-[#FBBF24]">{activeRun.status}</span> ·
              Clips: {activeRun.completedClips}/{activeRun.totalClips} ok,{" "}
              {activeRun.failedClips} failed · Selected: {selection.videoProvider}/
              {selection.videoModel}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!canRecover || busyAction !== null}
                onClick={() => handleRecoverRun("resume_incomplete")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600/80 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed px-3 py-1.5 font-bold text-white cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>
                  {isId ? "Pulihkan Klip Gagal ($0)" : "Recover Incomplete Clips ($0)"}
                </span>
              </button>

              <button
                type="button"
                disabled={!canCancel || busyAction !== null}
                onClick={() => handleRecoverRun("release_stale_leases")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 disabled:cursor-not-allowed px-3 py-1.5 font-semibold text-gray-200 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{isId ? "Lepas Lease Macet" : "Release Stale Leases"}</span>
              </button>

              <button
                type="button"
                disabled={!canCancel || busyAction !== null}
                onClick={() => {
                  setCancelConfirmOpen((v) => !v);
                  setCancelChecked(false);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/40 disabled:opacity-40 disabled:cursor-not-allowed px-3 py-1.5 font-bold text-rose-200 cursor-pointer"
              >
                <XCircle className="h-3.5 w-3.5" />
                <span>
                  {isCompletedRun
                    ? isId
                      ? "Completed (Immutable)"
                      : "Completed (Immutable)"
                    : isId
                      ? "Batalkan Run Aktif"
                      : "Cancel Active Run"}
                </span>
              </button>
            </div>
          </div>

          {cancelConfirmOpen && canCancel && (
            <div className="rounded-xl bg-[#090A0F] border border-rose-500/40 p-4 space-y-2.5">
              <p className="font-bold text-rose-200">
                {isId
                  ? "Konfirmasi Pembatalan Run Produksi (Aset Selesai Tetap Aman)"
                  : "Confirm Production Run Cancellation (Completed Assets Preserved)"}
              </p>
              <input
                type="text"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder={isId ? "Alasan pembatalan (opsional)..." : "Cancellation reason (optional)..."}
                className="w-full rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-white"
              />
              <label className="flex items-start gap-2 text-gray-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cancelChecked}
                  onChange={(e) => setCancelChecked(e.target.checked)}
                  className="mt-0.5 accent-[#E11D48]"
                />
                <span>
                  {isId
                    ? "Saya konfirmasi membatalkan job yang belum selesai pada run ini. Seluruh klip selesai, audio, dan catatan biaya tetap dipertahankan tanpa dihapus."
                    : "I confirm cancelling unfinished jobs in this run. All completed clips, audio takes, and cost records remain preserved."}
                </span>
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={!cancelChecked || busyAction === "cancel"}
                  onClick={handleCancelRun}
                  className="rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-45 px-4 py-2 font-bold text-white cursor-pointer"
                >
                  {busyAction === "cancel"
                    ? "..."
                    : isId
                      ? "Konfirmasi Batalkan Run ($0)"
                      : "Confirm Cancel Run ($0)"}
                </button>
                <button
                  type="button"
                  onClick={() => setCancelConfirmOpen(false)}
                  className="rounded-lg bg-white/[0.06] px-3 py-2 font-semibold text-gray-300 cursor-pointer"
                >
                  {isId ? "Tutup" : "Close"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className={`rounded-xl px-4 py-2.5 text-xs flex items-start gap-2 border ${
            feedback.tone === "ok"
              ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
              : feedback.tone === "warn"
                ? "bg-[#F59E0B]/15 border-[#F59E0B]/35 text-[#FBBF24]"
                : "bg-rose-500/15 border-rose-500/40 text-rose-200"
          }`}
        >
          {feedback.tone === "ok" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          ) : feedback.tone === "warn" ? (
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          ) : (
            <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}
    </section>
  );
}
