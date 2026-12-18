"use client";

import { useMemo } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Coins,
  Cpu,
  Info,
  Lock,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import type {
  TargetExportResolution,
  VideoGenerationResolution,
} from "@/lib/providers/cost-calculator";
import {
  estimateManualVideoProductionCost,
  formatCurrencyAmount,
  getDefaultVideoModelDescriptor,
  type ConfiguredVideoProviderOption,
} from "@/lib/video/manual-selection";
import type { VideoProviderId } from "@/lib/video/types";

export interface ManualVideoProviderSelectorProps {
  lang: UiLanguage;
  providers: ConfiguredVideoProviderOption[];
  selectedProvider: VideoProviderId;
  selectedModelId: string;
  onChange: (provider: VideoProviderId, modelId: string) => void;
  durationSeconds: number;
  sceneCount?: number;
  clipCount?: number;
  generationResolution: VideoGenerationResolution;
  exportResolution: TargetExportResolution;
  aspectRatio: string;
  audioMode?: "minimax_h3_native" | "voice_bible_tts_mix";
  dialogueCharCount?: number;
  locked?: boolean;
  lockedReason?: string;
  onRequestNewRunForSwitch?: () => void;
  onVerifyConnections?: () => Promise<void> | void;
  verifyingConnections?: boolean;
  compact?: boolean;
}

function modeBadgeLabel(mode: "t2v_and_i2v" | "t2v" | "i2v", isId: boolean): string {
  if (mode === "t2v_and_i2v") return "Text + Reference / I2V";
  if (mode === "i2v") return isId ? "Image-to-Video (1 Ref Base64)" : "Image-to-Video (1 Base64 Ref)";
  return "Text-to-Video";
}

function connectionBadge(
  status: ConfiguredVideoProviderOption["connectionStatus"],
  isId: boolean
): { label: string; className: string } {
  switch (status) {
    case "verified":
      return {
        label: isId ? "Koneksi Terverifikasi" : "Connection Verified",
        className: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
      };
    case "degraded":
      return {
        label: isId ? "Perlu Perhatian" : "Degraded",
        className: "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40",
      };
    case "error":
      return {
        label: isId ? "Gagal Terhubung" : "Connection Error",
        className: "bg-rose-500/15 text-rose-300 border-rose-500/40",
      };
    default:
      return {
        label: isId ? "Terkonfigurasi di Server" : "Configured on Server",
        className: "bg-sky-500/15 text-sky-300 border-sky-500/35",
      };
  }
}

export function ManualVideoProviderSelector({
  lang,
  providers,
  selectedProvider,
  selectedModelId,
  onChange,
  durationSeconds,
  sceneCount,
  clipCount,
  generationResolution,
  exportResolution,
  aspectRatio,
  audioMode = "minimax_h3_native",
  dialogueCharCount = 0,
  locked = false,
  lockedReason,
  onRequestNewRunForSwitch,
  onVerifyConnections,
  verifyingConnections = false,
  compact = false,
}: ManualVideoProviderSelectorProps) {
  const isId = lang === "id";

  const activeProviderOption = useMemo(() => {
    if (providers.length === 0) return null;
    return providers.find((p) => p.id === selectedProvider) ?? providers[0] ?? null;
  }, [providers, selectedProvider]);

  const effectiveProvider: VideoProviderId =
    activeProviderOption?.id ?? selectedProvider;

  const activeModelOption = useMemo(() => {
    if (!activeProviderOption) return null;
    return (
      activeProviderOption.models.find((m) => m.modelId === selectedModelId) ??
      activeProviderOption.models[0] ??
      null
    );
  }, [activeProviderOption, selectedModelId]);

  const effectiveModelId =
    activeModelOption?.modelId ?? getDefaultVideoModelDescriptor(effectiveProvider).modelId;

  const estimate = useMemo(
    () =>
      estimateManualVideoProductionCost({
        provider: effectiveProvider,
        modelId: effectiveModelId,
        totalDurationSeconds: durationSeconds,
        sceneCount,
        clipCount,
        generationResolution,
        exportResolution,
        aspectRatio,
        audioMode,
        dialogueCharCount,
        balance: activeProviderOption?.balance ?? null,
        customModelOverride: activeModelOption,
      }),
    [
      effectiveProvider,
      effectiveModelId,
      durationSeconds,
      sceneCount,
      clipCount,
      generationResolution,
      exportResolution,
      aspectRatio,
      audioMode,
      dialogueCharCount,
      activeProviderOption,
      activeModelOption,
    ]
  );

  const handleProviderSelect = (nextProviderId: VideoProviderId) => {
    const nextProv = providers.find((p) => p.id === nextProviderId);
    const defaultModel =
      nextProv?.models[0]?.modelId ?? getDefaultVideoModelDescriptor(nextProviderId).modelId;
    onChange(nextProviderId, defaultModel);
  };

  if (providers.length === 0) {
    return (
      <section className="studio-card rounded-2xl p-5 space-y-3 border border-rose-500/40 text-xs">
        <div className="flex items-center gap-2 text-rose-300 font-bold text-sm">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            {isId
              ? "Belum Ada Provider AI Video Terkonfigurasi"
              : "No AI Video Provider Configured"}
          </span>
        </div>
        <p className="text-gray-300 leading-relaxed">
          {isId
            ? "Server belum memiliki kredensial API video yang aktif (`MINIMAX_API_KEY` untuk KiosAPI.com atau `KIOS_ID_API_KEY` untuk Kiosapi.id). Tambahkan minimal satu API key di environment server agar pemilihan provider dan generasi video dapat digunakan."
            : "No server-side video provider credentials are configured (`MINIMAX_API_KEY` for KiosAPI.com or `KIOS_ID_API_KEY` for Kiosapi.id). Configure at least one API key on the server before generating videos."}
        </p>
      </section>
    );
  }

  const connBadge = activeProviderOption
    ? connectionBadge(activeProviderOption.connectionStatus, isId)
    : null;

  return (
    <section
      className={`studio-card rounded-2xl ${compact ? "p-5" : "p-6"} space-y-4 text-xs border border-[#F59E0B]/30`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Cpu className="h-4 w-4 text-[#F59E0B]" />
          <h3 className="text-sm sm:text-base font-bold text-white">
            {isId
              ? "Pemilihan Manual Provider & Model AI Video"
              : "Manual AI Video Provider & Model Selection"}
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {connBadge && (
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${connBadge.className}`}
            >
              <ShieldCheck className="h-3 w-3" />
              {connBadge.label}
            </span>
          )}
          {onVerifyConnections && (
            <button
              type="button"
              disabled={verifyingConnections}
              onClick={() => void onVerifyConnections()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-2.5 py-1 text-[11px] font-semibold text-gray-200 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3 w-3 ${verifyingConnections ? "animate-spin" : ""}`}
              />
              <span>
                {verifyingConnections
                  ? isId
                    ? "Memeriksa..."
                    : "Checking..."
                  : isId
                    ? "Cek Koneksi ($0.00)"
                    : "Check Connection ($0.00)"}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Explicit no-auto-switch guarantee */}
      <p className="text-[11px] text-gray-400 leading-relaxed">
        {isId
          ? "Anda memegang kendali penuh: backend hanya akan memanggil provider dan model yang Anda pilih di sini. Tidak ada fallback atau pergantian provider otomatis saat saldo kurang atau error."
          : "You are in full control: the backend executes strictly the provider and model you choose here. Automatic fallback or silent provider switching is permanently disabled."}
      </p>

      {/* Locked Run Warning (if active run already has bound/dispatched clips) */}
      {locked && (
        <div className="rounded-xl bg-[#F59E0B]/12 border border-[#F59E0B]/40 p-3.5 space-y-2 text-[11px] text-[#FBBF24]">
          <div className="flex items-start gap-2">
            <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              {lockedReason ??
                (isId
                  ? "Provider terkunci pada production run ini karena sebagian klip sudah dikirim/selesai. Seluruh scene dalam satu run memakai provider yang sama."
                  : "Provider is locked on this production run because clips are already dispatched/completed. All scenes in one run remain on one consistent provider.")}
            </p>
          </div>
          {onRequestNewRunForSwitch && (
            <button
              type="button"
              onClick={onRequestNewRunForSwitch}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#F59E0B]/20 hover:bg-[#F59E0B]/30 border border-[#F59E0B]/50 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
            >
              <span>
                {isId
                  ? "Buat Production Run Baru untuk Ganti Provider"
                  : "Create New Production Run to Switch Provider"}
              </span>
            </button>
          )}
        </div>
      )}

      {/* Provider & Model Dropdowns */}
      <div className={`grid grid-cols-1 ${compact ? "" : "md:grid-cols-2"} gap-3`}>
        <div className="space-y-1.5">
          <label
            htmlFor="manual-video-provider-select"
            className="text-[11px] font-bold text-gray-200 block"
          >
            {isId ? "1. Pilih Platform / Provider Video" : "1. Select Video Provider"}
          </label>
          <select
            id="manual-video-provider-select"
            disabled={locked}
            value={effectiveProvider}
            onChange={(e) => handleProviderSelect(e.target.value as VideoProviderId)}
            className="w-full rounded-xl bg-[#090A0F] border border-white/15 focus:border-[#E11D48] focus:outline-none px-3.5 py-2.5 text-xs font-semibold text-white disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {providers.map((prov) => (
              <option key={prov.id} value={prov.id}>
                {prov.shortLabel} ({prov.models.length}{" "}
                {isId ? "model terverifikasi" : "verified models"})
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="manual-video-model-select"
            className="text-[11px] font-bold text-gray-200 block"
          >
            {isId ? "2. Pilih Model AI Video" : "2. Select AI Video Model"}
          </label>
          <select
            id="manual-video-model-select"
            disabled={locked || !activeProviderOption}
            value={effectiveModelId}
            onChange={(e) => onChange(effectiveProvider, e.target.value)}
            className="w-full rounded-xl bg-[#090A0F] border border-white/15 focus:border-[#E11D48] focus:outline-none px-3.5 py-2.5 text-xs font-semibold text-white disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {(activeProviderOption?.models ?? []).map((m) => (
              <option key={m.modelId} value={m.modelId}>
                {m.displayName}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Active Provider + Model Details & Balance */}
      {activeProviderOption && activeModelOption && (
        <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="px-2 py-0.5 rounded-md bg-[#E11D48]/15 border border-[#E11D48]/35 text-[10px] font-bold text-rose-200">
                {activeProviderOption.displayName}
              </span>
              <span className="px-2 py-0.5 rounded-md bg-white/[0.06] border border-white/10 font-mono text-[10px] text-white">
                {activeModelOption.modelId}
              </span>
              <span className="px-2 py-0.5 rounded-md bg-sky-500/15 border border-sky-500/30 text-[10px] font-semibold text-sky-200">
                {modeBadgeLabel(activeModelOption.mode, isId)}
              </span>
            </div>
            <span className="font-mono text-[10px] text-gray-400">
              {activeModelOption.minSeconds}–{activeModelOption.maxSeconds}s/klip ·{" "}
              {activeModelOption.supportedResolutions.join(" / ")} ·{" "}
              {activeModelOption.currency}
            </span>
          </div>

          <p className="text-[11px] text-gray-300 leading-relaxed">
            {isId ? activeModelOption.descriptionId : activeModelOption.descriptionEn}
          </p>

          {activeProviderOption.connectionMessage && (
            <p className="text-[11px] text-emerald-300 font-mono">
              • {activeProviderOption.connectionMessage}
            </p>
          )}

          {activeModelOption.requiresReferenceImage && (
            <div className="rounded-lg bg-sky-500/10 border border-sky-500/30 px-3 py-2 text-[11px] text-sky-200 flex items-start gap-2">
              <Info className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span>
                {isId
                  ? "Model Image-to-Video ini membutuhkan minimal 1 gambar referensi karakter (Neoz/Vara/Yuji) yang sudah disimpan di private bucket `mascots`. Jika ingin tanpa gambar referensi, pilih model Text-to-Video (`minimax/h3`)."
                  : "This Image-to-Video model requires at least 1 character reference image (Neoz/Vara/Yuji) stored in private `mascots` bucket. Choose `minimax/h3` for Text-to-Video without image reference."}
              </span>
            </div>
          )}

          {/* Balance Indicator */}
          <div className="pt-2 border-t border-white/8 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 text-gray-300">
              <Wallet className="h-3.5 w-3.5 text-[#F59E0B]" />
              <span>{isId ? "Saldo Provider:" : "Provider Balance:"}</span>
              <strong className="font-mono text-white">
                {activeProviderOption.balance.available !== null
                  ? formatCurrencyAmount(
                      activeProviderOption.balance.available,
                      activeProviderOption.balance.currency
                    )
                  : isId
                    ? "Tidak tersedia via API"
                    : "Unavailable via API"}
              </strong>
            </span>
            {estimate.balanceSufficient === true && (
              <span className="inline-flex items-center gap-1 text-emerald-300 font-semibold">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {isId ? "Saldo mencukupi estimasi" : "Balance covers estimate"}
              </span>
            )}
            {estimate.balanceSufficient === false && (
              <span className="inline-flex items-center gap-1 text-rose-300 font-semibold">
                <AlertTriangle className="h-3.5 w-3.5" />
                {isId
                  ? "Saldo lebih rendah dari estimasi"
                  : "Balance below estimate"}
              </span>
            )}
          </div>
          <p className="text-[10px] text-gray-500">
            {isId
              ? activeProviderOption.balance.noteId
              : activeProviderOption.balance.noteEn}
          </p>
        </div>
      )}

      {/* Compatibility Errors */}
      {estimate.compatibilityErrors.length > 0 && (
        <div className="rounded-xl bg-rose-500/15 border border-rose-500/40 p-3.5 space-y-1 text-[11px] text-rose-200">
          <div className="flex items-center gap-1.5 font-bold">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>
              {isId
                ? "Parameter Tidak Kompatibel dengan Model Terpilih"
                : "Parameters Incompatible with Selected Model"}
            </span>
          </div>
          {estimate.compatibilityErrors.map((err) => (
            <p key={err}>• {err}</p>
          ))}
        </div>
      )}

      {/* Dynamic Transparent Itemized Cost Estimate */}
      <div className="rounded-xl bg-[#090A0F] border border-[#F59E0B]/30 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-bold text-white">
            <Coins className="h-4 w-4 text-[#F59E0B]" />
            <span>
              {isId ? "Estimasi Biaya Sebelum Generate" : "Pre-Generation Cost Estimate"}
            </span>
          </div>
          <span className="font-mono text-lg font-extrabold text-[#FBBF24]">
            {estimate.formattedTotal}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px] font-mono">
          <div className="rounded-lg bg-[#14161D] border border-white/8 px-2.5 py-1.5">
            <span className="text-gray-500 block">Provider / Model</span>
            <span className="text-white font-semibold truncate block">
              {estimate.providerDisplayName} · {estimate.modelId}
            </span>
          </div>
          <div className="rounded-lg bg-[#14161D] border border-white/8 px-2.5 py-1.5">
            <span className="text-gray-500 block">
              {isId ? "Durasi / Klip" : "Duration / Clips"}
            </span>
            <span className="text-white font-semibold">
              {estimate.totalDurationSeconds}s ({estimate.estimatedClipCount}{" "}
              {isId ? "klip" : "clips"})
            </span>
          </div>
          <div className="rounded-lg bg-[#14161D] border border-white/8 px-2.5 py-1.5">
            <span className="text-gray-500 block">
              {isId ? "Resolusi" : "Resolution"}
            </span>
            <span className="text-white font-semibold">
              {estimate.generationResolution} → {estimate.exportResolution.toUpperCase()}
            </span>
          </div>
          <div className="rounded-lg bg-[#14161D] border border-white/8 px-2.5 py-1.5">
            <span className="text-gray-500 block">Aspect Ratio</span>
            <span className="text-white font-semibold">{estimate.aspectRatio}</span>
          </div>
        </div>

        <div className="space-y-1.5 border-t border-white/8 pt-2.5 text-[11px]">
          {estimate.items.map((item) => (
            <div
              key={item.id}
              className="flex flex-wrap items-baseline justify-between gap-2"
            >
              <div>
                <p className="text-gray-200 font-semibold">
                  {isId ? item.labelId : item.labelEn}
                </p>
                <p className="text-[10px] text-gray-500">
                  {isId ? item.detailId : item.detailEn}
                </p>
              </div>
              <span
                className={`font-mono font-bold ${
                  item.uncertain ? "text-[#FBBF24]" : "text-white"
                }`}
              >
                {item.amount !== null
                  ? formatCurrencyAmount(item.amount, item.currency)
                  : isId
                    ? "Belum pasti"
                    : "Uncertain"}
              </span>
            </div>
          ))}
        </div>

        <div className="pt-2 border-t border-white/8 space-y-1 text-[10px] text-gray-400">
          <p className="font-mono text-gray-500">
            {isId ? "Sumber tarif:" : "Pricing source:"} {estimate.pricingSource} (
            {estimate.pricingVerifiedAt})
          </p>
          {(isId ? estimate.uncertaintyNotesId : estimate.uncertaintyNotesEn).map(
            (note) => (
              <p key={note} className="leading-relaxed">
                • {note}
              </p>
            )
          )}
        </div>
      </div>
    </section>
  );
}
