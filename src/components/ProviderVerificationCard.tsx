"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  PlugZap,
  RefreshCw,
  Volume2,
  XCircle,
} from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import type {
  AudioCapabilityStatus,
  KiosApiVerificationResult,
  SumopodVerificationResult,
} from "@/lib/providers";

interface VerifyResponsePayload {
  verifiedAt: string;
  billedCostUsd: number;
  sumopod: SumopodVerificationResult;
  kiosapi: KiosApiVerificationResult;
  audioCapabilities: AudioCapabilityStatus;
}

interface ProviderVerificationCardProps {
  lang: UiLanguage;
  audioCapabilities: AudioCapabilityStatus;
}

export function ProviderVerificationCard({
  lang,
  audioCapabilities,
}: ProviderVerificationCardProps) {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<VerifyResponsePayload | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);

  const isId = lang === "id";

  const handleVerify = async () => {
    setLoading(true);
    setRequestError(null);
    try {
      const res = await fetch("/api/providers/verify", {
        method: "POST",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errJson?.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as VerifyResponsePayload;
      setResult(data);
    } catch (err) {
      setRequestError(err instanceof Error ? err.message : "Verification request failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="studio-card rounded-2xl p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-[#F59E0B]/15 border border-[#F59E0B]/35 flex items-center justify-center text-[#F59E0B] shrink-0">
            <PlugZap className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">
              {isId
                ? "Verifikasi Koneksi & Model ID AI (Gratis — $0.00)"
                : "AI Provider & Model ID Verification (Free — $0.00)"}
            </h2>
            <p className="text-xs text-gray-400 mt-0.5">
              {isId
                ? "Hanya memanggil GET /v1/models ke Sumopod dan KiosAPI. Tidak pernah menjalankan generasi teks, gambar, atau video berbayar."
                : "Calls only GET /v1/models on Sumopod and KiosAPI. Never triggers paid chat, image, or video generation."}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleVerify}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 px-5 py-2.5 text-xs font-bold text-white shadow-lg shadow-[#E11D48]/25 transition-all cursor-pointer shrink-0"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          <span>
            {loading
              ? isId
                ? "Memeriksa Katalog..."
                : "Checking Catalogs..."
              : isId
                ? "Uji Koneksi & Model ID"
                : "Verify Connections & Models"}
          </span>
        </button>
      </div>

      {requestError && (
        <div className="rounded-xl bg-rose-500/15 border border-rose-500/40 px-4 py-3 text-xs text-rose-200 flex items-center gap-2">
          <XCircle className="h-4 w-4 shrink-0" />
          <span>{requestError}</span>
        </div>
      )}

      {result && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Sumopod DeepSeek Card */}
          <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-white">Sumopod · DeepSeek V4.1 Flash</span>
              {result.sumopod.ok && result.sumopod.configuredModelFound ? (
                <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {isId ? "Terverifikasi" : "Verified"}
                </span>
              ) : result.sumopod.ok ? (
                <span className="inline-flex items-center gap-1 text-[#F59E0B] font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {isId ? "Model ID Berbeda" : "Model ID Mismatch"}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-rose-400 font-semibold">
                  <XCircle className="h-3.5 w-3.5" />
                  {result.sumopod.error?.code ?? "ERROR"}
                </span>
              )}
            </div>

            <div className="space-y-1 text-gray-400 font-mono text-[11px]">
              <p>Base URL: {result.sumopod.baseUrl}</p>
              <p>DEEPSEEK_MODEL: {result.sumopod.configuredModel}</p>
              <p>Latency: {result.sumopod.durationMs}ms</p>
            </div>

            {result.sumopod.ok && (
              <div className="pt-2 border-t border-white/8 space-y-1.5">
                <p className="text-gray-300">
                  {isId ? "Model DeepSeek tersedia:" : "Available DeepSeek models:"}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {result.sumopod.matchingDeepSeekModels.length > 0 ? (
                    result.sumopod.matchingDeepSeekModels.map((m) => (
                      <span
                        key={m}
                        className={`px-2 py-0.5 rounded font-mono text-[11px] border ${
                          m === result.sumopod.configuredModel
                            ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                            : "bg-white/[0.04] text-gray-300 border-white/10"
                        }`}
                      >
                        {m}
                      </span>
                    ))
                  ) : (
                    <span className="text-gray-500">—</span>
                  )}
                </div>
                {!result.sumopod.configuredModelFound && result.sumopod.suggestedModelId && (
                  <p className="text-[#FBBF24]">
                    {isId
                      ? `Rekomendasi DEEPSEEK_MODEL: ${result.sumopod.suggestedModelId}`
                      : `Suggested DEEPSEEK_MODEL: ${result.sumopod.suggestedModelId}`}
                  </p>
                )}
              </div>
            )}

            {result.sumopod.error && (
              <p className="text-rose-300 leading-relaxed">{result.sumopod.error.message}</p>
            )}
          </div>

          {/* KiosAPI MiniMax H3 Card */}
          <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-white">KiosAPI · MiniMax H3 (Video Group)</span>
              {result.kiosapi.ok && result.kiosapi.configuredModelFound ? (
                <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {isId ? "Terverifikasi" : "Verified"}
                </span>
              ) : result.kiosapi.ok ? (
                <span className="inline-flex items-center gap-1 text-[#F59E0B] font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {isId ? "Model Tidak Ditemukan" : "Model Not In Group"}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-rose-400 font-semibold">
                  <XCircle className="h-3.5 w-3.5" />
                  {result.kiosapi.error?.code ?? "ERROR"}
                </span>
              )}
            </div>

            <div className="space-y-1 text-gray-400 font-mono text-[11px]">
              <p>Base URL: {result.kiosapi.baseUrl}</p>
              <p>MINIMAX_MODEL: {result.kiosapi.configuredModel}</p>
              <p>
                Image Access (auto):{" "}
                {result.kiosapi.autoGroupImageCapable
                  ? `YES (${result.kiosapi.availableImageModels.length} models)`
                  : "NO (Video-only token or unavailable)"}
              </p>
              <p>Latency: {result.kiosapi.durationMs}ms</p>
            </div>

            {result.kiosapi.ok && (
              <div className="pt-2 border-t border-white/8 space-y-1.5">
                <p className="text-gray-300">
                  {isId ? "Model Video tersedia:" : "Available Video models:"}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {result.kiosapi.availableVideoModels.length > 0 ? (
                    result.kiosapi.availableVideoModels.map((m) => (
                      <span
                        key={m}
                        className={`px-2 py-0.5 rounded font-mono text-[11px] border ${
                          m === result.kiosapi.configuredModel
                            ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                            : "bg-white/[0.04] text-gray-300 border-white/10"
                        }`}
                      >
                        {m}
                      </span>
                    ))
                  ) : (
                    <span className="text-gray-500">—</span>
                  )}
                </div>
              </div>
            )}

            {result.kiosapi.tokenGroupHint && (
              <p className="text-[#FBBF24] leading-relaxed">
                {result.kiosapi.tokenGroupHint}
              </p>
            )}

            {result.kiosapi.error && (
              <p className="text-rose-300 leading-relaxed">{result.kiosapi.error.message}</p>
            )}
          </div>
        </div>
      )}

      {/* Honest Audio Capability Transparency */}
      <div className="rounded-xl bg-[#090A0F] border border-white/8 p-4 space-y-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-white">
          <Volume2 className="h-4 w-4 text-[#F59E0B]" />
          <span>
            {isId
              ? "Strategi Audio Aktif & Transparansi Kapabilitas"
              : "Active Audio Strategy & Honest Capability Transparency"}
          </span>
        </div>
        <p className="text-gray-300 leading-relaxed">
          {audioCapabilities.nativeVideoAudio.details} {audioCapabilities.ffmpegPostProcessing.details}
        </p>
        <p className="text-[11px] text-gray-400 leading-relaxed">
          {audioCapabilities.dedicatedVoiceTts.reason}
        </p>
      </div>
    </section>
  );
}
