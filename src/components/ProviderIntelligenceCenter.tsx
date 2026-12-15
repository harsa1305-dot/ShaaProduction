"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Layers,
  Mic,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Video,
  XCircle,
} from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import type {
  CatalogModality,
  CatalogProviderId,
  DynamicProviderCatalogSnapshot,
} from "@/lib/providers/catalog-service";
import {
  resolveDefaultTtsModelForProvider,
  type OwnerProviderSelectionRecord,
  type TtsProviderId,
} from "@/lib/providers/owner-selection-types";
import type {
  DataFreshnessKind,
  ModelVerificationStatus,
} from "@/lib/providers/capability-registry";
import type { VideoProviderId } from "@/lib/video/types";

interface ProviderIntelligenceCenterProps {
  lang: UiLanguage;
  initialSelection: OwnerProviderSelectionRecord;
  initialCatalog?: DynamicProviderCatalogSnapshot | null;
  initialView?: "all" | "selection" | "catalog";
}

const VERIFICATION_BADGE: Record<ModelVerificationStatus, string> = {
  verified: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
  partially_verified: "bg-sky-500/15 text-sky-300 border-sky-500/35",
  documentation_pending: "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35",
  credentials_required: "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35",
  temporarily_unavailable: "bg-rose-500/15 text-rose-300 border-rose-500/35",
  unsupported: "bg-rose-500/15 text-rose-300 border-rose-500/35",
};

const FRESHNESS_BADGE: Record<DataFreshnessKind, string> = {
  live: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
  synced: "bg-sky-500/10 text-sky-300 border-sky-500/30",
  cached: "bg-white/[0.05] text-gray-300 border-white/15",
  unavailable: "bg-rose-500/10 text-rose-300 border-rose-500/30",
  not_verified: "bg-[#F59E0B]/10 text-[#FBBF24] border-[#F59E0B]/30",
};

function StatusBadge({
  status,
}: {
  status: ModelVerificationStatus;
}) {
  return (
    <span
      className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold border ${VERIFICATION_BADGE[status]}`}
    >
      {status}
    </span>
  );
}

function FreshnessBadge({ freshness }: { freshness: DataFreshnessKind }) {
  return (
    <span
      className={`inline-flex px-1.5 py-0.5 rounded text-[10px] font-mono border ${FRESHNESS_BADGE[freshness]}`}
    >
      {freshness}
    </span>
  );
}

const VIDEO_MODELS_BY_PROVIDER: Record<
  VideoProviderId,
  ReadonlyArray<{ id: string; label: string; rateNote: string }>
> = {
  kiosapi: [
    {
      id: "MiniMax-H3",
      label: "MiniMax-H3 (T2V / Ref Images / First-Frame)",
      rateNote: "$0.096/s (768P) · $0.156/s (2K) · 4–15s · USD",
    },
  ],
  kiosapi_id: [
    {
      id: "minimax/h3",
      label: "minimax/h3 (Text-to-Video · partially_verified)",
      rateNote: "Rp 2.500/s (768p) · Rp 4.000/s (2k) · 4–12s · IDR · awaiting live paid test",
    },
    {
      id: "minimax/h3-i2v",
      label: "minimax/h3-i2v (Image-to-Video Base64 · partially_verified)",
      rateNote: "Rp 2.500/s (768p) · Rp 4.000/s (2k) · 4–12s · IDR · awaiting live paid test",
    },
  ],
};

const TTS_MODELS_BY_PROVIDER: Record<
  TtsProviderId,
  ReadonlyArray<{ id: string; label: string; rateNote: string }>
> = {
  kiosapi: [
    {
      id: "grok-tts",
      label: "grok-tts (KiosAPI.com · Audio group · schema unverified)",
      rateNote: "USD · documentation_pending · fail-closed",
    },
    {
      id: "minimax-speech-2.8-hd-tts",
      label: "minimax-speech-2.8-hd-tts (KiosAPI.com · schema unverified)",
      rateNote: "USD · documentation_pending · fail-closed",
    },
    {
      id: "elevenlabs-v4-tts",
      label: "elevenlabs-v4-tts (KiosAPI.com · schema unverified)",
      rateNote: "USD · documentation_pending · fail-closed",
    },
  ],
  kiosapi_id: [
    {
      id: "xai/grok-tts",
      label: "xai/grok-tts (Grok TTS · leo/ara/rex/eve/sal · ID/EN)",
      rateNote: "Rp 500 / 1.000 karakter · IDR",
    },
    {
      id: "minimax/speech-2.8-turbo",
      label: "minimax/speech-2.8-turbo (Legacy · temporarily_unavailable)",
      rateNote: "Rp 2.500 / 1.000 karakter · IDR · non-executable (502 upstream)",
    },
    {
      id: "minimax/speech-2.8-hd",
      label: "minimax/speech-2.8-hd (Legacy HD · temporarily_unavailable)",
      rateNote: "Rp 4.000 / 1.000 karakter · IDR · non-executable (502 upstream)",
    },
  ],
};

export function ProviderIntelligenceCenter({
  lang,
  initialSelection,
  initialCatalog = null,
  initialView = "all",
}: ProviderIntelligenceCenterProps) {
  const showSelection = initialView === "all" || initialView === "selection";
  const showCatalog = initialView === "all" || initialView === "catalog";
  const isId = lang === "id";
  const [selection, setSelection] =
    useState<OwnerProviderSelectionRecord>(initialSelection);
  const [videoProvider, setVideoProvider] = useState<VideoProviderId>(
    initialSelection.videoProvider
  );
  const [videoModel, setVideoModel] = useState<string>(initialSelection.videoModel);
  const [ttsProvider, setTtsProvider] = useState<TtsProviderId>(initialSelection.ttsProvider);
  const [ttsModel, setTtsModel] = useState<string>(initialSelection.ttsModel);
  const [verifyBeforeSave, setVerifyBeforeSave] = useState(false);

  const [catalog, setCatalog] = useState<DynamicProviderCatalogSnapshot | null>(
    initialCatalog
  );
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [savingSelection, setSavingSelection] = useState(false);
  const [modalityFilter, setModalityFilter] = useState<"all" | CatalogModality>("all");
  const [providerFilter, setProviderFilter] = useState<"all" | CatalogProviderId>("all");
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "warn" | "err";
    text: string;
  } | null>(null);

  const handleVideoProviderChange = (nextProvider: VideoProviderId) => {
    setVideoProvider(nextProvider);
    const defaultModel = VIDEO_MODELS_BY_PROVIDER[nextProvider][0]?.id ?? "MiniMax-H3";
    setVideoModel(defaultModel);
  };

  const handleTtsProviderChange = (nextProvider: TtsProviderId) => {
    setTtsProvider(nextProvider);
    setTtsModel(
      TTS_MODELS_BY_PROVIDER[nextProvider][0]?.id ??
        resolveDefaultTtsModelForProvider(nextProvider)
    );
  };

  const handleFetchCatalog = async (forceRefresh: boolean) => {
    setLoadingCatalog(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/providers/catalog${forceRefresh ? "?refresh=true" : ""}`,
        { method: "GET", headers: { Accept: "application/json" } }
      );
      const data = (await res.json()) as {
        catalog?: DynamicProviderCatalogSnapshot;
        selection?: OwnerProviderSelectionRecord;
        error?: string;
      };
      if (!res.ok || !data.catalog) {
        throw new Error(data.error ?? "Gagal memuat katalog model dinamis.");
      }
      setCatalog(data.catalog);
      if (data.selection) {
        setSelection(data.selection);
      }
      setFeedback({
        tone: "ok",
        text: isId
          ? `Katalog dinamis diperbarui ($0.00 / Rp 0): ${data.catalog.models.length} model lintas KiosAPI.com, Kiosapi.id, dan Sumopod.`
          : `Dynamic catalog refreshed ($0.00 / Rp 0): ${data.catalog.models.length} models across KiosAPI.com, Kiosapi.id, and Sumopod.`,
      });
    } catch (err) {
      setFeedback({
        tone: "err",
        text:
          err instanceof Error
            ? err.message
            : isId
              ? "Gagal memuat katalog model dinamis."
              : "Failed to load dynamic model catalog.",
      });
    } finally {
      setLoadingCatalog(false);
    }
  };

  const handleSaveSelection = async () => {
    setSavingSelection(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/providers/selection", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          videoProvider,
          videoModel,
          ttsProvider,
          ttsModel,
          verifyVideoProviderFirst: verifyBeforeSave,
          ownerConfirmed: true,
        }),
      });
      const data = (await res.json()) as {
        selection?: OwnerProviderSelectionRecord;
        videoVerificationFailure?: string | null;
        error?: string;
      };
      if (!res.ok || !data.selection) {
        throw new Error(
          data.videoVerificationFailure ??
            data.error ??
            "Gagal menyimpan pilihan provider owner."
        );
      }
      setSelection(data.selection);
      setVideoProvider(data.selection.videoProvider);
      setVideoModel(data.selection.videoModel);
      setTtsProvider(data.selection.ttsProvider);
      setTtsModel(data.selection.ttsModel);
      setFeedback({
        tone: data.selection.preferencesTableReady ? "ok" : "warn",
        text: data.selection.preferencesTableReady
          ? isId
            ? `Pilihan independen owner tersimpan ($0.00 / Rp 0): Video ${data.selection.videoProvider} (${data.selection.videoModel}) · TTS ${data.selection.ttsProvider} (${data.selection.ttsModel}). Auto-fallback tetap OFF.`
            : `Owner independent selection saved ($0.00 / Rp 0): Video ${data.selection.videoProvider} (${data.selection.videoModel}) · TTS ${data.selection.ttsProvider} (${data.selection.ttsModel}). Auto-fallback remains OFF.`
          : isId
            ? `Video provider (${data.selection.videoProvider}) tersimpan ke media_provider_state ($0.00 / Rp 0). Untuk persistensi penuh preferensi model lintas restart, jalankan migrasi SQL 000013 setelah review owner.`
            : `Video provider (${data.selection.videoProvider}) persisted to media_provider_state ($0.00 / Rp 0). Apply SQL migration 000013 after owner review for full multi-modality model persistence.`,
      });
    } catch (err) {
      setFeedback({
        tone: "err",
        text:
          err instanceof Error
            ? err.message
            : isId
              ? "Gagal menyimpan pilihan provider."
              : "Failed to save provider selection.",
      });
    } finally {
      setSavingSelection(false);
    }
  };

  const filteredModels = useMemo(() => {
    if (!catalog) return [];
    return catalog.models.filter((m) => {
      if (modalityFilter !== "all" && m.modality !== modalityFilter) return false;
      if (providerFilter !== "all" && m.provider !== providerFilter) return false;
      return true;
    });
  }, [catalog, modalityFilter, providerFilter]);

  return (
    <section
      id="provider-intelligence-center"
      className="studio-card rounded-2xl p-6 space-y-6"
    >
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-[#F59E0B]/15 border border-[#F59E0B]/35 flex items-center justify-center text-[#F59E0B] shrink-0">
            <Cpu className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-white">
                {isId
                  ? "Provider Intelligence Center & Pemilihan Independen"
                  : "Provider Intelligence Center & Independent Selection"}
              </h2>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                <ShieldCheck className="h-3 w-3" />
                <span>{isId ? "Auto-Fallback: OFF" : "Auto-Fallback: OFF"}</span>
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-white/[0.05] text-gray-200 border border-white/12">
                <span>
                  {isId ? "Tanpa Hirarki Primary/Backup" : "No Primary/Backup Hierarchy"}
                </span>
              </span>
            </div>
            <p className="text-xs text-gray-400 mt-1 max-w-3xl leading-relaxed">
              {isId
                ? "Owner memilih provider dan model Video serta TTS secara independen. Tidak ada primary provider, tidak ada backup provider, dan tidak ada perpindahan provider otomatis saat error atau saldo habis."
                : "Owner independently selects Video and TTS providers and models. There is no primary provider, no backup provider, and zero automatic provider switching on errors or low balance."}
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={loadingCatalog}
          onClick={() => handleFetchCatalog(true)}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 px-4 py-2.5 text-xs font-bold text-white transition-colors cursor-pointer shrink-0 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loadingCatalog ? "animate-spin" : ""}`} />
          <span>
            {loadingCatalog
              ? isId
                ? "Memuat Katalog Live..."
                : "Fetching Live Catalog..."
              : isId
                ? "Muat Katalog Model Dinamis ($0)"
                : "Load Dynamic Model Catalog ($0)"}
          </span>
        </button>
      </div>

      {/* Independent Owner-Controlled Selection Grid */}
      {showSelection && (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Video Provider + Model */}
        <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-white">
              <Video className="h-4 w-4 text-[#E11D48]" />
              <span>{isId ? "Pilihan Video Generation" : "Video Generation Selection"}</span>
            </div>
            <span className="text-[11px] font-mono text-[#FBBF24]">
              {videoProvider === "kiosapi" ? "USD" : "IDR"}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {(["kiosapi", "kiosapi_id"] as const).map((pid) => {
              const active = videoProvider === pid;
              return (
                <button
                  key={pid}
                  type="button"
                  onClick={() => handleVideoProviderChange(pid)}
                  className={`rounded-lg px-3 py-2.5 text-left border text-xs transition-colors cursor-pointer ${
                    active
                      ? "bg-[#E11D48]/18 border-[#E11D48]/60 text-white"
                      : "bg-[#17181F] border-white/10 text-gray-300 hover:border-white/25"
                  }`}
                >
                  <p className="font-bold">
                    {pid === "kiosapi" ? "KiosAPI.com" : "Kiosapi.id"}
                  </p>
                  <p className="text-[11px] text-gray-400">
                    {pid === "kiosapi" ? "USD · 4–15s · MiniMax-H3" : "IDR · 4–12s · minimax/h3"}
                  </p>
                </button>
              );
            })}
          </div>

          <div className="space-y-1.5">
            <label className="block text-[11px] font-semibold text-gray-400">
              {isId ? "Model Video Terverifikasi" : "Verified Video Model"}
            </label>
            <select
              value={videoModel}
              onChange={(e) => setVideoModel(e.target.value)}
              className="w-full rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-xs text-white focus:outline-none focus:border-[#E11D48]"
            >
              {VIDEO_MODELS_BY_PROVIDER[videoProvider].map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] font-mono text-gray-400">
              {VIDEO_MODELS_BY_PROVIDER[videoProvider].find((m) => m.id === videoModel)
                ?.rateNote ?? ""}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <StatusBadge
                status={
                  videoProvider === "kiosapi" && videoModel === "MiniMax-H3"
                    ? "verified"
                    : "partially_verified"
                }
              />
              <span className="text-[10px] font-mono text-gray-400">
                {videoProvider}:{videoModel}
              </span>
            </div>
          </div>
        </div>

        {/* TTS Provider + Model */}
        <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-white">
              <Mic className="h-4 w-4 text-[#F59E0B]" />
              <span>{isId ? "Pilihan TTS Suara" : "Voice TTS Selection"}</span>
            </div>
            <span className="text-[11px] font-mono text-[#FBBF24]">
              {ttsProvider === "kiosapi" ? "USD" : "IDR"}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {(["kiosapi_id", "kiosapi"] as const).map((pid) => {
              const active = ttsProvider === pid;
              return (
                <button
                  key={pid}
                  type="button"
                  onClick={() => handleTtsProviderChange(pid)}
                  className={`rounded-lg px-3 py-2.5 text-left border text-xs transition-colors cursor-pointer ${
                    active
                      ? "bg-[#E11D48]/18 border-[#E11D48]/60 text-white"
                      : "bg-[#17181F] border-white/10 text-gray-300 hover:border-white/25"
                  }`}
                >
                  <p className="font-bold">
                    {pid === "kiosapi" ? "KiosAPI.com (Audio)" : "Kiosapi.id"}
                  </p>
                  <p
                    className={`text-[11px] ${
                      pid === "kiosapi" ? "text-amber-300" : "text-gray-300"
                    }`}
                  >
                    {pid === "kiosapi"
                      ? isId
                        ? "Skema belum terverifikasi (fail-closed)"
                        : "Schema unverified (fail-closed)"
                      : "POST /v1/audio/speech · Verified"}
                  </p>
                </button>
              );
            })}
          </div>

          <div className="space-y-1.5">
            <label className="block text-[11px] font-semibold text-gray-400">
              {isId ? "Model TTS" : "TTS Model"}
            </label>
            <select
              value={ttsModel}
              onChange={(e) => setTtsModel(e.target.value)}
              className="w-full rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-xs text-white focus:outline-none focus:border-[#E11D48]"
            >
              {TTS_MODELS_BY_PROVIDER[ttsProvider].map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] font-mono text-gray-400">
              {TTS_MODELS_BY_PROVIDER[ttsProvider].find((m) => m.id === ttsModel)?.rateNote ??
                ""}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <StatusBadge
                status={
                  ttsProvider === "kiosapi_id" && ttsModel === "xai/grok-tts"
                    ? "verified"
                    : ttsProvider === "kiosapi_id" &&
                        (ttsModel === "minimax/speech-2.8-turbo" ||
                          ttsModel === "minimax/speech-2.8-hd")
                      ? "temporarily_unavailable"
                      : "documentation_pending"
                }
              />
              <span className="text-[10px] font-mono text-gray-400">
                {ttsProvider}:{ttsModel}
              </span>
            </div>
          </div>
        </div>
      </div>
      )}

      {/* Save bar */}
      {showSelection && (
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-1">
        <label className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer">
          <input
            type="checkbox"
            checked={verifyBeforeSave}
            onChange={(e) => setVerifyBeforeSave(e.target.checked)}
            className="accent-[#E11D48]"
          />
          <span>
            {isId
              ? "Verifikasi gratis GET /v1/models sebelum menyimpan KiosAPI.com ($0.00)"
              : "Run free GET /v1/models check before saving KiosAPI.com ($0.00)"}
          </span>
        </label>

        <button
          type="button"
          disabled={savingSelection}
          onClick={handleSaveSelection}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 px-5 py-2.5 text-xs font-bold text-white transition-colors cursor-pointer shrink-0"
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span>
            {savingSelection
              ? isId
                ? "Menyimpan Pilihan..."
                : "Saving Selection..."
              : isId
                ? "Simpan Pilihan Independen Owner ($0)"
                : "Save Owner Independent Selection ($0)"}
          </span>
        </button>
      </div>
      )}

      {/* Persisted summary strip */}
      <div className="rounded-xl bg-[#090A0F] border border-white/8 px-4 py-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-[11px] text-gray-300">
        <span>
          <strong className="text-white">Video:</strong>{" "}
          <span className="font-mono text-emerald-300">
            {selection.videoProvider} / {selection.videoModel}
          </span>
        </span>
        <span>
          <strong className="text-white">TTS:</strong>{" "}
          <span className="font-mono text-emerald-300">
            {selection.ttsProvider} / {selection.ttsModel}
          </span>
        </span>
        <span>
          <strong className="text-white">LLM:</strong>{" "}
          <span className="font-mono text-sky-300">
            {selection.llmProvider} / {selection.llmModel}
          </span>
        </span>
        <span>
          <strong className="text-white">Auto-Fallback:</strong>{" "}
          <span className="font-mono text-rose-300">DISABLED (false)</span>
        </span>
      </div>

      {feedback && (
        <div
          role="status"
          className={`rounded-xl px-4 py-3 text-xs flex items-start gap-2 border ${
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

      {/* KiosAPI.com voice-clone-tts Honest Investigation Card */}
      <div className="rounded-xl bg-[#090A0F] border border-[#F59E0B]/35 p-4 space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-bold text-[#FBBF24]">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              {isId
                ? "Audit KiosAPI.com `voice-clone-tts` — BELUM TERVERIFIKASI (Fail-Closed)"
                : "KiosAPI.com `voice-clone-tts` Audit — UNVERIFIED (Fail-Closed)"}
            </span>
          </div>
          <span className="px-2 py-0.5 rounded-full font-mono text-[10px] bg-[#F59E0B]/15 text-[#FBBF24] border border-[#F59E0B]/40">
            Audio Group · Docs Missing
          </span>
        </div>
        <p className="text-gray-300 leading-relaxed">
          {catalog?.voiceCloningInvestigation.blockers[0] ??
            (isId
              ? "Model `voice-clone-tts` terdeteksi pada katalog publik `GET https://kiosapi.com/api/pricing` (grup `Audio`, `billing_expr: tier(\"base\", p * 1)`, `group_ratio: 0.5`), namun `docs.kiosapi.com` belum mendokumentasikan endpoint upload sampel, schema parameter, maupun dukungan persistent `voice_id`. Selain itu, API key KiosAPI.com aktif saat ini hanya memiliki akses grup `Video` (`MiniMax-H3`)."
              : "Model `voice-clone-tts` is listed in public `GET https://kiosapi.com/api/pricing` (`Audio` group, `billing_expr: tier(\"base\", p * 1)`, `group_ratio: 0.5`), but `docs.kiosapi.com` has no documented endpoint, payload schema, or persistent `voice_id` specification, and the active KiosAPI.com key only covers the `Video` token group (`MiniMax-H3`).")}
        </p>
        <p className="text-[11px] text-gray-400">
          {isId
            ? "SHAA Productions TIDAK membuat endpoint cloning spekulatif dan TIDAK mengirim request cloning berbayar sebelum dokumentasi resmi & persetujuan owner tersedia."
            : "SHAA Productions does NOT fabricate speculative cloning endpoints and sends ZERO paid cloning calls until verified docs & explicit owner approval exist."}
        </p>
      </div>

      {showCatalog && !catalog && (
        <div className="rounded-xl bg-[#090A0F] border border-white/8 p-4 text-xs text-gray-400">
          {isId
            ? "Katalog belum dimuat. Tekan “Muat Katalog Model Dinamis ($0)” untuk sinkronisasi gratis (data diberi label live/synced/cached)."
            : "Catalog not loaded yet. Press “Load Dynamic Model Catalog ($0)” for a free sync (data is labelled live/synced/cached)."}
        </div>
      )}

      {/* Live Dynamic Model Catalog Explorer */}
      {showCatalog && catalog && (
        <div className="space-y-3 pt-2 border-t border-white/8">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-bold text-white">
              <Layers className="h-4 w-4 text-[#F59E0B]" />
              <span>
                {isId
                  ? `Katalog Model Dinamis Live (${filteredModels.length} ditampilkan)`
                  : `Live Dynamic Model Catalog (${filteredModels.length} shown)`}
              </span>
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              <select
                value={modalityFilter}
                onChange={(e) =>
                  setModalityFilter(e.target.value as "all" | CatalogModality)
                }
                aria-label="Filter Modality"
                className="rounded-lg bg-[#090A0F] border border-white/15 px-2.5 py-1.5 text-xs text-white"
              >
                <option value="all">{isId ? "Semua Modalitas" : "All Modalities"}</option>
                <option value="video">Video</option>
                <option value="tts">TTS / Audio</option>
                <option value="voice_cloning">Voice Cloning</option>
                <option value="llm">LLM</option>
                <option value="image">Image</option>
              </select>
              <select
                value={providerFilter}
                onChange={(e) =>
                  setProviderFilter(e.target.value as "all" | CatalogProviderId)
                }
                aria-label="Filter Provider"
                className="rounded-lg bg-[#090A0F] border border-white/15 px-2.5 py-1.5 text-xs text-white"
              >
                <option value="all">{isId ? "Semua Provider" : "All Providers"}</option>
                <option value="kiosapi">KiosAPI.com (USD)</option>
                <option value="kiosapi_id">Kiosapi.id (IDR)</option>
                <option value="sumopod">Sumopod (DeepSeek)</option>
              </select>
            </div>
          </div>

          {/* Provider health cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            {catalog.providers.map((p) => (
              <div
                key={p.provider}
                className="rounded-xl bg-[#090A0F] border border-white/8 p-3.5 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-white">{p.displayName}</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                      p.reachable
                        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                        : "bg-rose-500/15 text-rose-300 border-rose-500/35"
                    }`}
                  >
                    {p.reachable ? "ONLINE" : "CHECK"}
                  </span>
                </div>
                <p className="text-[11px] font-mono text-gray-400">
                  Key models: {p.keyAccessibleModelCount} · Catalog: {p.publicCatalogModelCount} · {p.currency}
                </p>
                <p className="text-[10px] text-gray-500 font-mono">
                  <FreshnessBadge freshness={p.statusFreshness} /> · synced{" "}
                  {p.lastSyncedAt}
                </p>
                {p.balanceSummary && (
                  <p className="text-[11px] text-gray-300 truncate" title={p.balanceSummary}>
                    {p.balanceSummary}
                  </p>
                )}
              </div>
            ))}
          </div>

          {/* Models table */}
          <div className="overflow-x-auto rounded-xl border border-white/8">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#090A0F] text-gray-400 uppercase text-[10px] tracking-wider">
                <tr>
                  <th className="px-3.5 py-2.5">Model</th>
                  <th className="px-3.5 py-2.5">Provider</th>
                  <th className="px-3.5 py-2.5">Modality</th>
                  <th className="px-3.5 py-2.5">Verification</th>
                  <th className="px-3.5 py-2.5">Data</th>
                  <th className="px-3.5 py-2.5">Pricing</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/6 bg-[#11121A]">
                {filteredModels.slice(0, 40).map((m) => (
                  <tr key={`${m.provider}:${m.id}`} className="hover:bg-white/[0.02]">
                    <td className="px-3.5 py-2.5">
                      <p className="font-mono font-semibold text-white">{m.id}</p>
                      {m.restrictionReason && (
                        <p className="text-[10px] text-amber-300/90 mt-0.5 max-w-md">
                          {m.restrictionReason}
                        </p>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 text-gray-300">
                      {m.providerLabel}
                      {m.tokenGroups.length > 0 && (
                        <span className="ml-1.5 px-1.5 py-0.5 rounded bg-white/[0.06] text-[10px] font-mono text-gray-300">
                          {m.tokenGroups.join(",")}
                        </span>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono uppercase text-[10px] text-gray-300">
                      {m.modality}
                    </td>
                    <td className="px-3.5 py-2.5 space-y-1">
                      <StatusBadge status={m.verificationStatus} />
                      <p className="text-[10px] text-gray-400">
                        {m.verifiedExecutionAdapter && m.callableWithCurrentKey
                          ? "Verified Ready"
                          : m.callableWithCurrentKey
                            ? "Catalog Only"
                            : "Key Group Needed"}
                      </p>
                    </td>
                    <td className="px-3.5 py-2.5">
                      <FreshnessBadge freshness={m.dataFreshness} />
                    </td>
                    <td className="px-3.5 py-2.5 text-[11px] font-mono text-gray-300">
                      {m.pricingSummary}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
