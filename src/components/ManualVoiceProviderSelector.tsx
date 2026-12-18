"use client";

import { useMemo } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Coins,
  Info,
  Lock,
  Mic,
  RefreshCw,
  ShieldCheck,
  Users,
  Wallet,
} from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import {
  CANONICAL_VOICE_PERSONAS,
  checkVoicePersonaCompatibility,
  estimateManualVoiceCost,
  formatVoiceCurrencyAmount,
  getDefaultVoiceModelDescriptor,
  type ConfiguredVoiceProviderOption,
  type VoiceConnectionStatus,
  type VoiceCostSegmentInput,
  type VoiceProviderId,
} from "@/lib/voice/manual-selection";

export interface VoiceSelectorPersonaInput {
  slug: string;
  name?: string;
  approvedStatus?: string | null;
  isLocked?: boolean;
  lockedVoiceId?: string | null;
  lockedProvider?: string | null;
}

export interface ManualVoiceProviderSelectorProps {
  lang: UiLanguage;
  providers: ConfiguredVoiceProviderOption[];
  selectedProvider: VoiceProviderId;
  selectedModelId: string;
  onChange: (provider: VoiceProviderId, modelId: string) => void;
  language?: "id" | "en";
  totalChars?: number;
  segments?: readonly VoiceCostSegmentInput[];
  personas?: readonly VoiceSelectorPersonaInput[];
  locked?: boolean;
  lockedReason?: string;
  onVerifyConnections?: () => Promise<void> | void;
  verifyingConnections?: boolean;
  compact?: boolean;
}

function voiceConnectionBadge(
  status: VoiceConnectionStatus,
  isId: boolean
): { label: string; className: string } {
  switch (status) {
    case "connected":
      return {
        label: isId ? "Connected" : "Connected",
        className: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
      };
    case "auth_error":
      return {
        label: "Authentication Error",
        className: "bg-rose-500/15 text-rose-300 border-rose-500/40",
      };
    case "model_unavailable":
      return {
        label: "Model Unavailable",
        className: "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40",
      };
    case "unavailable":
      return {
        label: "Unavailable",
        className: "bg-rose-500/15 text-rose-300 border-rose-500/40",
      };
    default:
      return {
        label: "Unknown",
        className: "bg-sky-500/15 text-sky-300 border-sky-500/35",
      };
  }
}

export function ManualVoiceProviderSelector({
  lang,
  providers,
  selectedProvider,
  selectedModelId,
  onChange,
  language = "id",
  totalChars = 0,
  segments,
  personas,
  locked = false,
  lockedReason,
  onVerifyConnections,
  verifyingConnections = false,
  compact = false,
}: ManualVoiceProviderSelectorProps) {
  const isId = lang === "id";

  const activeProviderOption = useMemo(() => {
    if (providers.length === 0) return null;
    return providers.find((p) => p.id === selectedProvider) ?? providers[0] ?? null;
  }, [providers, selectedProvider]);

  const effectiveProvider: VoiceProviderId =
    activeProviderOption?.id ?? selectedProvider;

  const activeModelOption = useMemo(() => {
    if (!activeProviderOption) return null;
    return (
      activeProviderOption.models.find((m) => m.modelId === selectedModelId) ??
      activeProviderOption.models.find((m) => m.executable) ??
      activeProviderOption.models[0] ??
      null
    );
  }, [activeProviderOption, selectedModelId]);

  const effectiveModelId =
    activeModelOption?.modelId ??
    getDefaultVoiceModelDescriptor(effectiveProvider).modelId;

  const estimate = useMemo(
    () =>
      estimateManualVoiceCost({
        provider: effectiveProvider,
        modelId: effectiveModelId,
        language,
        totalChars,
        segments,
        balance: activeProviderOption?.balance ?? null,
        customModelOverride: activeModelOption,
      }),
    [
      effectiveProvider,
      effectiveModelId,
      language,
      totalChars,
      segments,
      activeProviderOption,
      activeModelOption,
    ]
  );

  const personaChecks = useMemo(() => {
    const list: readonly VoiceSelectorPersonaInput[] =
      personas && personas.length > 0
        ? personas
        : [
            { slug: "neoz", name: "Neoz" },
            { slug: "vara", name: "Vara" },
            { slug: "yuji", name: "Yuji" },
          ];
    return list.map((p) =>
      checkVoicePersonaCompatibility({
        characterSlug: p.slug,
        characterName: p.name,
        approvedStatus: p.approvedStatus ?? null,
        isLocked: Boolean(p.isLocked),
        lockedVoiceId: p.lockedVoiceId ?? null,
        lockedProvider: p.lockedProvider ?? "kiosapi_id",
        selectedProvider: effectiveProvider,
        selectedModelId: effectiveModelId,
      })
    );
  }, [personas, effectiveProvider, effectiveModelId]);

  const handleProviderSelect = (nextProviderId: VoiceProviderId) => {
    const nextProv = providers.find((p) => p.id === nextProviderId);
    const defaultModel =
      nextProv?.models.find((m) => m.executable)?.modelId ??
      nextProv?.models[0]?.modelId ??
      getDefaultVoiceModelDescriptor(nextProviderId).modelId;
    onChange(nextProviderId, defaultModel);
  };

  if (providers.length === 0) {
    return (
      <section className="studio-card rounded-2xl p-5 space-y-3 border border-rose-500/40 text-xs">
        <div className="flex items-center gap-2 text-rose-300 font-bold text-sm">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            {isId
              ? "Belum Ada Provider AI Suara Terkonfigurasi"
              : "No AI Voice Provider Configured"}
          </span>
        </div>
        <p className="text-gray-300 leading-relaxed">
          {isId
            ? "Server belum memiliki kredensial API suara yang aktif (`KIOS_ID_API_KEY` untuk Kiosapi.id). Tambahkan API key di environment server agar pemilihan provider suara dan generasi TTS dapat digunakan."
            : "No server-side voice provider credentials are configured (`KIOS_ID_API_KEY` for Kiosapi.id). Configure a verified voice API key on the server before generating speech."}
        </p>
      </section>
    );
  }

  const connBadge = activeProviderOption
    ? voiceConnectionBadge(activeProviderOption.connectionStatus, isId)
    : null;

  return (
    <section
      aria-label="Manual Voice Provider Selector"
      className={`studio-card rounded-2xl ${compact ? "p-4" : "p-5"} space-y-4 text-xs border border-sky-500/30`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Mic className="h-4 w-4 text-sky-400" />
          <h3 className="text-sm sm:text-base font-bold text-white">
            {isId
              ? "Pemilihan Manual Provider & Model AI Suara (TTS)"
              : "Manual AI Voice (TTS) Provider & Model Selection"}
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

      {/* Independence & No-Silent-Fallback Notice */}
      <p className="text-[11px] text-gray-400 leading-relaxed">
        {isId
          ? "Konfigurasi suara bersifat independen dari provider video. Backend selalu memakai provider dan model yang Anda pilih di sini tanpa fallback otomatis, tanpa downgrade model, dan tanpa mengganti Voice ID terkunci (Neoz, Vara, Yuji)."
          : "Voice provider selection is independent of video provider selection. The backend executes strictly the provider and model chosen here with zero silent fallback, zero model downgrade, and zero mutation of locked Voice IDs (Neoz, Vara, Yuji)."}
      </p>

      {providers.length === 1 && (
        <div className="rounded-xl bg-sky-500/10 border border-sky-500/25 px-3 py-2 text-[11px] text-sky-200 flex items-start gap-2">
          <Info className="h-3.5 w-3.5 shrink-0 mt-0.5 text-sky-300" />
          <span>
            {isId
              ? `Saat ini hanya 1 provider suara yang terintegrasi aktif dan terkonfigurasi di server (${providers[0]!.displayName}). Provider lain yang belum memiliki adapter & kredensial terverifikasi tidak ditampilkan.`
              : `Currently 1 voice provider has an active verified adapter and server credentials (${providers[0]!.displayName}). Unverified or unconfigured providers are intentionally hidden.`}
          </span>
        </div>
      )}

      {/* Locked mid-run warning */}
      {locked && (
        <div className="rounded-xl bg-[#F59E0B]/12 border border-[#F59E0B]/40 p-3 text-[11px] text-[#FBBF24] flex items-start gap-2">
          <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            {lockedReason ??
              (isId
                ? "Audio untuk sebagian dialog pada production run ini sudah selesai. Mengubah provider suara tidak akan mengubah aset audio yang sudah selesai secara otomatis."
                : "Audio takes already exist for this production run. Switching voice provider will never alter completed audio assets automatically.")}
          </p>
        </div>
      )}

      {/* A. Provider & B. Model Dropdowns */}
      <div className={`grid grid-cols-1 ${compact ? "" : "md:grid-cols-2"} gap-3`}>
        <div className="space-y-1.5">
          <label
            htmlFor="manual-voice-provider-select"
            className="text-[11px] font-bold text-gray-200 block"
          >
            {isId ? "1. Pilih Platform / Provider Suara" : "1. Select Voice Provider"}
          </label>
          <select
            id="manual-voice-provider-select"
            disabled={locked}
            value={effectiveProvider}
            onChange={(e) => handleProviderSelect(e.target.value as VoiceProviderId)}
            className="w-full rounded-xl bg-[#090A0F] border border-white/15 focus:border-sky-400 focus:outline-none px-3.5 py-2.5 text-xs font-semibold text-white disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {providers.map((prov) => {
              const activeCount = prov.models.filter((m) => m.executable).length;
              return (
                <option key={prov.id} value={prov.id}>
                  {prov.shortLabel} ({activeCount}{" "}
                  {isId ? "model aktif terverifikasi" : "active verified model"})
                </option>
              );
            })}
          </select>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="manual-voice-model-select"
            className="text-[11px] font-bold text-gray-200 block"
          >
            {isId ? "2. Pilih Model TTS" : "2. Select TTS Model"}
          </label>
          <select
            id="manual-voice-model-select"
            disabled={locked || !activeProviderOption}
            value={effectiveModelId}
            onChange={(e) => onChange(effectiveProvider, e.target.value)}
            className="w-full rounded-xl bg-[#090A0F] border border-white/15 focus:border-sky-400 focus:outline-none px-3.5 py-2.5 text-xs font-semibold text-white disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {(activeProviderOption?.models ?? []).map((m) => (
              <option key={m.modelId} value={m.modelId} disabled={!m.executable}>
                {m.displayName}
                {!m.executable
                  ? isId
                    ? " — Tidak Tersedia"
                    : " — Unavailable"
                  : ""}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* C. Model Capabilities & Balance */}
      {activeProviderOption && activeModelOption && (
        <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="px-2 py-0.5 rounded-md bg-sky-500/15 border border-sky-500/35 text-[10px] font-bold text-sky-200">
                {activeProviderOption.displayName}
              </span>
              <span className="px-2 py-0.5 rounded-md bg-white/[0.06] border border-white/10 font-mono text-[10px] text-white">
                {activeModelOption.modelId}
              </span>
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-semibold text-emerald-200">
                Text-to-Speech
              </span>
              <span className="px-2 py-0.5 rounded-md bg-white/[0.05] border border-white/10 font-mono text-[10px] text-gray-300">
                {activeModelOption.supportedLanguages.map((l) => l.toUpperCase()).join(" · ")}
              </span>
            </div>
            <span className="font-mono text-[10px] text-gray-400">
              {activeModelOption.supportedFormats.join("/")} · max{" "}
              {activeModelOption.maxInputChars.toLocaleString("id-ID")} chars ·{" "}
              {activeModelOption.speedRange[0]}–{activeModelOption.speedRange[1]}x ·{" "}
              {activeModelOption.currency}
            </span>
          </div>

          <p className="text-[11px] text-gray-300 leading-relaxed">
            {isId ? activeModelOption.descriptionId : activeModelOption.descriptionEn}
          </p>

          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-gray-400">
            <span className="font-semibold text-gray-300">
              {isId ? "Voice ID Didukung:" : "Supported Voice IDs:"}
            </span>
            {activeModelOption.supportedVoiceIds.map((vid) => (
              <span
                key={vid}
                className="px-1.5 py-0.5 rounded bg-white/[0.05] border border-white/10 font-mono text-gray-200"
              >
                {vid}
              </span>
            ))}
          </div>

          {activeProviderOption.connectionMessage && (
            <p
              className={`text-[11px] font-mono ${
                activeProviderOption.connectionStatus === "connected"
                  ? "text-emerald-300"
                  : "text-amber-300"
              }`}
            >
              • {activeProviderOption.connectionMessage}
            </p>
          )}

          {/* Live / Cached Balance */}
          <div className="pt-1 border-t border-white/8 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 text-gray-300">
              <Wallet className="h-3.5 w-3.5 text-[#F59E0B]" />
              {isId
                ? activeProviderOption.balance.noteId
                : activeProviderOption.balance.noteEn}
            </span>
            {estimate.balanceSufficient === true && (
              <span className="inline-flex items-center gap-1 text-emerald-300 font-semibold">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {isId ? "Saldo Mencukupi" : "Balance Sufficient"}
              </span>
            )}
            {estimate.balanceSufficient === false && (
              <span className="inline-flex items-center gap-1 text-rose-300 font-semibold">
                <AlertTriangle className="h-3.5 w-3.5" />
                {isId ? "Saldo Kurang (Tidak Ada Auto-Failover)" : "Insufficient Balance (No Auto-Failover)"}
              </span>
            )}
          </div>
        </div>
      )}

      {/* E. Voice Persona Compatibility (Neoz, Vara, Yuji) */}
      <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-white">
            <Users className="h-3.5 w-3.5 text-[#E11D48]" />
            {isId
              ? "Kompatibilitas Persona Maskot (Voice Bible Terkunci)"
              : "Mascot Persona Compatibility (Locked Voice Bible)"}
          </span>
          <span className="text-[10px] text-gray-400">
            {isId ? "ID & EN · Tanpa Ganti Otomatis" : "ID & EN · Zero Silent Override"}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
          {personaChecks.map((check) => {
            const canonical =
              check.characterSlug === "neoz" ||
              check.characterSlug === "vara" ||
              check.characterSlug === "yuji"
                ? CANONICAL_VOICE_PERSONAS[check.characterSlug]
                : null;
            return (
              <div
                key={check.characterSlug}
                className={`rounded-lg p-2.5 border text-[11px] space-y-1 ${
                  check.compatible
                    ? "bg-emerald-500/8 border-emerald-500/30"
                    : check.status === "incompatible_with_locked_voice"
                      ? "bg-rose-500/10 border-rose-500/35"
                      : "bg-[#F59E0B]/8 border-[#F59E0B]/30"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-bold text-white">{check.characterName}</span>
                  <span
                    className={`font-mono text-[10px] font-bold ${
                      check.compatible
                        ? "text-emerald-300"
                        : check.status === "incompatible_with_locked_voice"
                          ? "text-rose-300"
                          : "text-[#FBBF24]"
                    }`}
                  >
                    {check.status === "compatible_mapped_grok" && check.effectiveVoiceId
                      ? `Grok: ${check.effectiveVoiceId} ✓`
                      : check.lockedVoiceId
                        ? `${check.lockedVoiceId} ${check.compatible ? "✓" : "✕"}`
                        : isId
                          ? "Belum Disetujui"
                          : "Draft"}
                  </span>
                </div>
                {canonical && (
                  <p className="text-[10px] text-gray-400">
                    {isId ? canonical.traitsId : canonical.traitsEn}
                  </p>
                )}
                {check.status === "compatible_mapped_grok" && check.lockedVoiceId && (
                  <p className="text-[10px] text-emerald-200/90 leading-snug">
                    {isId
                      ? `Siap pakai Grok TTS tanpa unlock · Voice Bible MiniMax (${check.lockedVoiceId}) tetap terkunci aman dan tidak dikirim ke Grok.`
                      : `Ready on Grok TTS without unlock · Locked MiniMax Bible (${check.lockedVoiceId}) stays preserved and is never sent to Grok.`}
                  </p>
                )}
                {!check.compatible && (
                  <p className="text-[10px] text-amber-200 leading-snug">
                    {isId ? check.messageId : check.messageEn}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* F. Itemized Voice Cost Estimation */}
      <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-white">
            <Coins className="h-3.5 w-3.5 text-[#F59E0B]" />
            {isId ? "Estimasi Biaya Suara" : "Voice Cost Estimate"}
          </span>
          <span className="text-sm font-extrabold font-mono text-[#FBBF24]">
            {estimate.formattedTotal}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
          <div className="rounded-lg bg-white/[0.03] border border-white/8 px-2.5 py-1.5">
            <span className="text-[10px] text-gray-400 block">Provider</span>
            <span className="font-semibold text-white">{estimate.providerDisplayName}</span>
          </div>
          <div className="rounded-lg bg-white/[0.03] border border-white/8 px-2.5 py-1.5">
            <span className="text-[10px] text-gray-400 block">Model</span>
            <span className="font-mono text-white text-[10px]">{estimate.modelId}</span>
          </div>
          <div className="rounded-lg bg-white/[0.03] border border-white/8 px-2.5 py-1.5">
            <span className="text-[10px] text-gray-400 block">
              {isId ? "Unit / Karakter" : "Chars / Segments"}
            </span>
            <span className="font-mono text-white">
              {estimate.totalChars.toLocaleString("id-ID")} chars · {estimate.segmentCount} seg
            </span>
          </div>
          <div className="rounded-lg bg-white/[0.03] border border-white/8 px-2.5 py-1.5">
            <span className="text-[10px] text-gray-400 block">
              {isId ? "Tarif & Mata Uang" : "Rate & Currency"}
            </span>
            <span className="font-mono text-white">
              {estimate.pricingAvailable && estimate.unitRate !== null
                ? `${formatVoiceCurrencyAmount(estimate.unitRate, estimate.currency)}/1k · ${estimate.currency}`
                : isId
                  ? "Belum pasti"
                  : "Uncertain"}
            </span>
          </div>
        </div>

        {estimate.segments.length > 1 && !compact && (
          <div className="space-y-1 pt-1 border-t border-white/8 max-h-28 overflow-y-auto">
            {estimate.segments.slice(0, 8).map((seg) => (
              <div
                key={seg.id}
                className="flex items-center justify-between gap-2 text-[10px] text-gray-300"
              >
                <span className="truncate">{seg.speakerName}</span>
                <span className="font-mono text-gray-400 shrink-0">
                  {isId ? seg.detailId : seg.detailEn}
                </span>
              </div>
            ))}
            {estimate.segments.length > 8 && (
              <p className="text-[10px] text-gray-500">
                +{estimate.segments.length - 8}{" "}
                {isId ? "segmen dialog lainnya" : "more dialogue segments"}
              </p>
            )}
          </div>
        )}

        <div className="space-y-1 text-[10px] text-gray-400 pt-1 border-t border-white/8">
          {(isId ? estimate.uncertaintyNotesId : estimate.uncertaintyNotesEn).map(
            (note, idx) => (
              <p key={idx}>• {note}</p>
            )
          )}
          <p className="text-gray-500">
            •{" "}
            {isId
              ? "Unlimited Owner Spending aktif: tidak ada cap buatan, namun konfirmasi eksplisit tetap diwajibkan sebelum generasi berbayar."
              : "Unlimited Owner Spending active: no artificial caps, while explicit owner confirmation remains required before paid generation."}
          </p>
        </div>
      </div>
    </section>
  );
}
