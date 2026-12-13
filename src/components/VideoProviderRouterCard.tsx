"use client";

import { useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Coins,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import { resolveVideoProviderLabels } from "@/lib/video/provider-labels";
import type {
  MediaProviderStateRecord,
  VideoProviderDashboardSnapshot,
} from "@/lib/video/types";

interface VideoProviderRouterCardProps {
  lang: UiLanguage;
  initialSnapshot: VideoProviderDashboardSnapshot;
}

function formatTimestamp(iso: string | null, isId: boolean): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(isId ? "id-ID" : "en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function formatUsd(amount: number): string {
  return `$${amount.toFixed(4)}`;
}

function formatIdr(amount: number): string {
  return `Rp ${Math.round(amount).toLocaleString("id-ID")}`;
}

export function VideoProviderRouterCard({
  lang,
  initialSnapshot,
}: VideoProviderRouterCardProps) {
  const isId = lang === "id";
  const [snapshot, setSnapshot] =
    useState<VideoProviderDashboardSnapshot>(initialSnapshot);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [reactivating, setReactivating] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: "success" | "warning" | "error";
    text: string;
  } | null>(null);

  const state: MediaProviderStateRecord = snapshot.state;
  const labels = resolveVideoProviderLabels(state, lang);
  const isFallbackActive = labels.isFallbackActive;

  const handleConfirmReactivate = async () => {
    if (!confirmChecked) return;
    setReactivating(true);
    setFeedback(null);

    try {
      const res = await fetch("/api/video/provider-state/reactivate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ ownerConfirmed: true }),
      });

      const data = (await res.json()) as {
        reactivated?: boolean;
        failureReason?: string | null;
        providerState?: MediaProviderStateRecord;
        verification?: { error?: { message?: string }; configuredModelFound?: boolean };
        error?: string;
      };

      if (data.providerState) {
        setSnapshot((prev) => ({
          ...prev,
          state: data.providerState!,
        }));
      }

      if (res.ok && data.reactivated) {
        setConfirmOpen(false);
        setConfirmChecked(false);
        setFeedback({
          tone: "success",
          text: isId
            ? "KiosAPI.com (MiniMax H3) berhasil dipilih & diverifikasi melalui GET /v1/models ($0.00 / Rp 0). Tidak ada automatic fallback; job video yang sudah berjalan tetap terikat ke provider asalnya."
            : "KiosAPI.com (MiniMax H3) selected & verified via free GET /v1/models ($0.00 / Rp 0). Automatic fallback is disabled; existing bound jobs remain tied to their originating provider.",
        });
      } else {
        setFeedback({
          tone: "warning",
          text:
            data.failureReason ??
            data.verification?.error?.message ??
            data.error ??
            (isId
              ? "Verifikasi KiosAPI.com belum berhasil. Pilihan provider saat ini tetap dipertahankan tanpa perpindahan otomatis."
              : "KiosAPI.com verification did not pass. Current owner provider selection remains unchanged with zero automatic switching."),
        });
      }
    } catch (err) {
      setFeedback({
        tone: "error",
        text:
          err instanceof Error
            ? err.message
            : isId
              ? "Gagal menghubungi endpoint aktivasi ulang provider."
              : "Failed to contact provider reactivation endpoint.",
      });
    } finally {
      setReactivating(false);
    }
  };

  return (
    <section className="studio-card rounded-2xl p-6 space-y-5">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-[#E11D48]/15 border border-[#E11D48]/35 flex items-center justify-center text-[#E11D48] shrink-0">
            <ArrowRightLeft className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-white">
                {isId
                  ? "Video Provider Selection (Owner-Controlled · Tanpa Auto-Fallback)"
                  : "Video Provider Selection (Owner-Controlled · No Auto-Fallback)"}
              </h2>
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                  isFallbackActive
                    ? "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40"
                    : "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                }`}
              >
                {isFallbackActive ? (
                  <AlertTriangle className="h-3 w-3" />
                ) : (
                  <CheckCircle2 className="h-3 w-3" />
                )}
                <span>{labels.activeBadgeText}</span>
              </span>
            </div>
            <p className="text-xs text-gray-400 mt-1">{labels.routingExplanation}</p>
            <p className="text-[11px] text-[#FBBF24] mt-0.5">
              {labels.costSeparationExplanation}
            </p>
          </div>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold border self-start shrink-0 ${
            snapshot.paidVideoGenerationEnabled
              ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
              : "bg-white/[0.04] border-white/10 text-gray-300"
          }`}
        >
          <ShieldCheck
            className={`h-3.5 w-3.5 ${
              snapshot.paidVideoGenerationEnabled
                ? "text-emerald-300"
                : "text-[#F59E0B]"
            }`}
          />
          <span>
            {snapshot.paidVideoGenerationEnabled
              ? "Paid Video Gen: ON"
              : "Paid Video Gen: OFF"}
          </span>
        </span>
      </div>

      {(!snapshot.providerStateTableReady || !snapshot.videoJobsTableReady) && (
        <div className="rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/30 px-4 py-3 text-xs text-[#FBBF24] leading-relaxed">
          {isId
            ? "Sebagian atau seluruh tabel Phase 3 (`20261206000005_phase3_video_provider_router.sql`) belum tersedia di Supabase. Menampilkan status default/degraded secara aman tanpa request video otomatis."
            : "One or more Phase 3 tables (`20261206000005_phase3_video_provider_router.sql`) are not available in Supabase yet. Showing safe default/degraded state without automatic video requests."}
        </div>
      )}

      {/* Active / Primary / Secondary Summary Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 text-xs">
        <div className="rounded-xl bg-[#090A0F] border border-[#E11D48]/35 p-4 space-y-1.5">
          <p className="text-[11px] uppercase tracking-wider text-gray-400 font-semibold">
            {labels.activeHeading}
          </p>
          <p className="text-sm font-extrabold text-white">
            {labels.activeDisplayName} · MiniMax H3
          </p>
          <p className="font-mono text-[11px] text-[#FBBF24]">
            {state.activeProvider === "kiosapi_id"
              ? "Currency: IDR · minimax/h3 & h3-i2v"
              : "Currency: USD · MiniMax-H3"}
          </p>
        </div>

        <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] uppercase tracking-wider text-gray-400 font-semibold">
              {labels.primaryRoleLabel}
            </p>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                !isFallbackActive
                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                  : "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35"
              }`}
            >
              {labels.primaryStatusBadge}
            </span>
          </div>
          <p className="text-sm font-bold text-white">KiosAPI.com · MiniMax H3</p>
          <p className="font-mono text-[11px] text-gray-400">
            POST /v1/videos · 4–15s · 768P/2K · USD
          </p>
        </div>

        <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] uppercase tracking-wider text-gray-400 font-semibold">
              {labels.secondaryRoleLabel}
            </p>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                isFallbackActive
                  ? "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35"
                  : "bg-white/[0.04] text-gray-300 border-white/10"
              }`}
            >
              {labels.secondaryStatusBadge}
            </span>
          </div>
          <p className="text-sm font-bold text-white">Kiosapi.id · MiniMax H3</p>
          <p className="font-mono text-[11px] text-gray-400">
            POST /v1/videos/generations · 4–12s · 768p/2k · IDR
          </p>
        </div>
      </div>

      {/* Fallback Status, Reason & Timestamps + Separated USD & IDR Cost Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
        <div className="rounded-xl bg-[#090A0F] border border-white/8 p-4 space-y-2.5">
          <p className="font-bold text-white">
            {isId
              ? "Status Pemilihan Provider Persisten (Auto-Fallback: OFF)"
              : "Persistent Provider Selection State (Auto-Fallback: OFF)"}
          </p>
          <div className="space-y-1.5">
            <div className="flex justify-between gap-3">
              <span className="text-gray-400">
                {isId ? "Mode Pemilihan" : "Selection Mode"}
              </span>
              <span className="font-semibold text-emerald-400">
                {isId
                  ? "Independen oleh Owner (Auto-Fallback OFF)"
                  : "Owner-Controlled Independent (Auto-Fallback OFF)"}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-gray-400">
                {isId ? "Catatan Pemilihan" : "Selection Audit Note"}
              </span>
              <span className="text-gray-200 text-right max-w-[65%] break-words">
                {state.fallbackReason ??
                  (isId
                    ? "Dipilih langsung oleh owner (KiosAPI.com · MiniMax-H3)"
                    : "Selected directly by owner (KiosAPI.com · MiniMax-H3)")}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-gray-400">
                {isId ? "Waktu Perpindahan Fallback" : "Fallback Activated At"}
              </span>
              <span className="text-gray-300 font-mono text-[11px]">
                {formatTimestamp(state.activatedAt, isId)}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-gray-400">
                {isId ? "Verifikasi Terakhir" : "Last Verified At"}
              </span>
              <span className="text-gray-300 font-mono text-[11px]">
                {formatTimestamp(state.lastVerifiedAt, isId)}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-gray-400">
                {isId ? "Aktivasi Ulang Manual Terakhir" : "Last Manual Reactivation"}
              </span>
              <span className="text-gray-300 font-mono text-[11px]">
                {formatTimestamp(state.manualReactivatedAt, isId)}
              </span>
            </div>
          </div>
        </div>

        {/* Strictly Separated USD & IDR Cost Telemetry */}
        {(() => {
          const costMeta = snapshot.costs.meta;
          const isCostPartial = Boolean(
            costMeta && (costMeta.isTruncated || !costMeta.isComplete)
          );
          const jobCountIsExact = costMeta ? costMeta.jobCountIsExact : true;
          const locale = isId ? "id-ID" : "en-US";
          const rowScope = costMeta
            ? costMeta.totalRowCount !== null
              ? isId
                ? `${costMeta.loadedRowCount.toLocaleString(locale)} dari ${costMeta.totalRowCount.toLocaleString(locale)} baris`
                : `${costMeta.loadedRowCount.toLocaleString(locale)} of ${costMeta.totalRowCount.toLocaleString(locale)} rows`
              : isId
                ? `${costMeta.loadedRowCount.toLocaleString(locale)} baris (total tidak diketahui)`
                : `${costMeta.loadedRowCount.toLocaleString(locale)} rows (total unknown)`
            : null;

          return (
            <div className="rounded-xl bg-[#090A0F] border border-white/8 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-bold text-white">
                  <Coins className="h-4 w-4 text-[#F59E0B]" />
                  <span>
                    {isId
                      ? "Informasi Biaya Terpisah (USD vs IDR)"
                      : "Separated Cost Telemetry (USD vs IDR)"}
                  </span>
                </div>
                {costMeta && isCostPartial && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-[#F59E0B]/15 text-[#FBBF24] border border-[#F59E0B]/40">
                    {isId ? `Parsial · ${rowScope}` : `Partial · ${rowScope}`}
                  </span>
                )}
                {costMeta && !isCostPartial && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-500/12 text-emerald-300 border border-emerald-500/30">
                    {isId
                      ? `Lifetime · ${costMeta.loadedRowCount.toLocaleString(locale)} baris`
                      : `Lifetime · ${costMeta.loadedRowCount.toLocaleString(locale)} rows`}
                  </span>
                )}
              </div>

              {isCostPartial && rowScope && (
                <p className="rounded-lg bg-[#F59E0B]/10 border border-[#F59E0B]/35 px-2.5 py-1.5 text-[11px] text-[#FBBF24]">
                  {isId
                    ? `Parsial: menampilkan ${rowScope} cost_records (bukan Total Lifetime penuh).`
                    : `Partial: showing ${rowScope} from cost_records (not complete Lifetime totals).`}
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-lg bg-[#17181F] border border-white/8 p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-gray-400">
                    <span>
                      KiosAPI.com (USD){" "}
                      {isCostPartial ? (isId ? "· Parsial" : "· Partial") : ""}
                    </span>
                    <span className="font-mono text-[10px] text-gray-300">
                      {jobCountIsExact
                        ? `${snapshot.costs.usd.jobCount.toLocaleString(locale)} ${isId ? "job total" : "total jobs"}`
                        : isId
                          ? `Parsial: ${snapshot.costs.usd.jobCount} job terbaru (maks 25)`
                          : `Partial: ${snapshot.costs.usd.jobCount} recent jobs (max 25)`}
                    </span>
                  </div>
                  <p className="text-base font-extrabold font-mono text-white">
                    {formatUsd(snapshot.costs.usd.totalActualUsd)}
                  </p>
                  <p className="text-[11px] text-gray-400">
                    {isId ? "Video aktual:" : "Video actual:"}{" "}
                    <span className="font-mono text-gray-200">
                      {formatUsd(snapshot.costs.usd.videoActualUsd)}
                    </span>
                  </p>
                  <p className="text-[11px] text-gray-500">
                    768P $0.096/s · 2K $0.156/s
                  </p>
                </div>

                <div className="rounded-lg bg-[#17181F] border border-white/8 p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-gray-400">
                    <span>
                      Kiosapi.id (IDR){" "}
                      {isCostPartial ? (isId ? "· Parsial" : "· Partial") : ""}
                    </span>
                    <span className="font-mono text-[10px] text-gray-300">
                      {jobCountIsExact
                        ? `${snapshot.costs.idr.jobCount.toLocaleString(locale)} ${isId ? "job total" : "total jobs"}`
                        : isId
                          ? `Parsial: ${snapshot.costs.idr.jobCount} job terbaru (maks 25)`
                          : `Partial: ${snapshot.costs.idr.jobCount} recent jobs (max 25)`}
                    </span>
                  </div>
                  <p className="text-base font-extrabold font-mono text-[#FBBF24]">
                    {formatIdr(snapshot.costs.idr.totalActualIdr)}
                  </p>
                  <p className="text-[11px] text-gray-400">
                    {isId ? "Video:" : "Video:"}{" "}
                    <span className="font-mono text-gray-200">
                      {formatIdr(snapshot.costs.idr.videoActualIdr)}
                    </span>{" "}
                    · {isId ? "Suara:" : "Voice:"}{" "}
                    <span className="font-mono text-gray-200">
                      {formatIdr(snapshot.costs.idr.voiceActualIdr)}
                    </span>
                  </p>
                  <p className="text-[11px] text-gray-500">
                    768p Rp 2.500/s · 2k Rp 4.000/s
                  </p>
                </div>
              </div>
            </div>
          );
        })()}
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          role="status"
          className={`rounded-xl px-4 py-3 text-xs flex items-start gap-2 border ${
            feedback.tone === "success"
              ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
              : feedback.tone === "warning"
                ? "bg-[#F59E0B]/15 border-[#F59E0B]/35 text-[#FBBF24]"
                : "bg-rose-500/15 border-rose-500/40 text-rose-200"
          }`}
        >
          {feedback.tone === "success" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          ) : feedback.tone === "warning" ? (
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          ) : (
            <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Manual Reactivation Control with Explicit Owner Confirmation */}
      <div className="pt-2 border-t border-white/8 flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="text-xs text-gray-400">
            {isId
              ? "Verifikasi gratis GET /v1/models ($0.00 / Rp 0) untuk memilih KiosAPI.com (MiniMax-H3). Untuk berganti antara KiosAPI.com dan Kiosapi.id secara independen, gunakan Provider Intelligence Center di atas."
              : "Run free GET /v1/models ($0.00 / Rp 0) verification to select KiosAPI.com (MiniMax-H3). To switch independently between KiosAPI.com and Kiosapi.id, use the Provider Intelligence Center above."}
          </div>

          {!confirmOpen && (
            <button
              type="button"
              disabled={!snapshot.providerStateTableReady}
              onClick={() => {
                setConfirmOpen(true);
                setConfirmChecked(false);
                setFeedback(null);
              }}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-45 disabled:cursor-not-allowed px-4 py-2.5 text-xs font-bold text-white transition-colors cursor-pointer shrink-0"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>
                {isFallbackActive
                  ? isId
                    ? "Pilih & Verifikasi KiosAPI.com ($0.00)"
                    : "Select & Verify KiosAPI.com ($0.00)"
                  : isId
                    ? "Verifikasi Ulang KiosAPI.com ($0.00)"
                    : "Re-verify KiosAPI.com ($0.00)"}
              </span>
            </button>
          )}
        </div>

        {confirmOpen && (
          <div className="rounded-xl bg-[#090A0F] border border-[#F59E0B]/40 p-4 space-y-3 text-xs">
            <p className="font-bold text-[#FBBF24]">
              {isId
                ? "Konfirmasi Owner Diperlukan — Aktivasi Ulang KiosAPI.com"
                : "Owner Confirmation Required — Reactivate KiosAPI.com"}
            </p>
            <label className="flex items-start gap-2.5 text-gray-300 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmChecked}
                onChange={(e) => setConfirmChecked(e.target.checked)}
                className="mt-0.5 accent-[#E11D48]"
              />
              <span>
                {isId
                  ? "Saya konfirmasi saldo KiosAPI.com sudah mencukupi dan menyetujui pengecekan gratis GET /v1/models ($0.00 / Rp 0) untuk mengembalikan KiosAPI.com sebagai provider video utama tanpa membuat job video berbayar."
                  : "I confirm KiosAPI.com balance is ready and approve running a free GET /v1/models check ($0.00 / Rp 0) to reactivate KiosAPI.com as primary video provider without creating any paid video job."}
              </span>
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!confirmChecked || reactivating}
                onClick={handleConfirmReactivate}
                className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 px-4 py-2 text-xs font-bold text-white transition-colors cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${reactivating ? "animate-spin" : ""}`} />
                <span>
                  {reactivating
                    ? isId
                      ? "Memverifikasi KiosAPI.com..."
                      : "Verifying KiosAPI.com..."
                    : isId
                      ? "Konfirmasi & Aktifkan KiosAPI.com ($0.00)"
                      : "Confirm & Reactivate KiosAPI.com ($0.00)"}
                </span>
              </button>
              <button
                type="button"
                disabled={reactivating}
                onClick={() => {
                  setConfirmOpen(false);
                  setConfirmChecked(false);
                }}
                className="rounded-lg bg-white/[0.06] hover:bg-white/[0.1] px-3.5 py-2 text-xs font-semibold text-gray-300 transition-colors cursor-pointer"
              >
                {isId ? "Batal" : "Cancel"}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
