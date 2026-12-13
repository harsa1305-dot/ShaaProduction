"use client";

import { useCallback, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  PlugZap,
  RefreshCw,
  Volume2,
  XCircle,
} from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import type { AudioCapabilityStatus } from "@/lib/providers/audio-adapter";
import {
  createSingleFlightVerifier,
  sanitizeVerifyPayloadForClient,
  type UnifiedProviderVerifyPayload,
} from "@/lib/providers/env-verification";

export interface ProviderVerificationCardProps {
  lang: UiLanguage;
  audioCapabilities: AudioCapabilityStatus;
  /** Optional controlled props provided by SettingsVerificationSection for unified shared state. */
  loading?: boolean;
  result?: UnifiedProviderVerifyPayload | null;
  requestError?: string | null;
  expiredAt?: string | null;
  onVerify?: () => void | Promise<void>;
}

function formatVerifiedTime(iso: string, lang: UiLanguage): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleTimeString(lang === "id" ? "id-ID" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function ProviderVerificationCard({
  lang,
  audioCapabilities,
  loading: controlledLoading,
  result: controlledResult,
  requestError: controlledError,
  expiredAt = null,
  onVerify,
}: ProviderVerificationCardProps) {
  const [internalLoading, setInternalLoading] = useState(false);
  const [internalResult, setInternalResult] =
    useState<UnifiedProviderVerifyPayload | null>(null);
  const [internalError, setInternalError] = useState<string | null>(null);

  const isControlled = typeof onVerify === "function";
  const loading = isControlled ? Boolean(controlledLoading) : internalLoading;
  const result = isControlled ? (controlledResult ?? null) : internalResult;
  const requestError = isControlled ? (controlledError ?? null) : internalError;

  const standaloneLockRef = useRef(
    createSingleFlightVerifier(async () => {
      const res = await fetch("/api/providers/verify", {
        method: "POST",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(errJson?.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as UnifiedProviderVerifyPayload;
      return sanitizeVerifyPayloadForClient(data);
    })
  );

  const handleVerify = useCallback(async () => {
    if (isControlled) {
      await onVerify();
      return;
    }
    if (standaloneLockRef.current.isRunning()) return;
    setInternalLoading(true);
    setInternalError(null);
    try {
      const data = await standaloneLockRef.current.run();
      setInternalResult(data);
    } catch (err) {
      setInternalError(
        err instanceof Error ? err.message : "Verification request failed"
      );
    } finally {
      setInternalLoading(false);
    }
  }, [isControlled, onVerify]);

  const isId = lang === "id";
  const envSummary = result?.envVerification.summary;
  const overallStatus = result?.envVerification.overallStatus;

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
                ? "Satu klik untuk memeriksa Supabase (auth + read-only SELECT), Sumopod, KiosAPI.com, dan Kiosapi.id secara gratis ($0.00 / Rp 0) serta memperbarui seluruh tabel Environment Variables."
                : "One click verifies Supabase (owner auth + read-only SELECT), Sumopod, KiosAPI.com, and Kiosapi.id at $0.00 / Rp 0 and updates the entire Environment Variables table."}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleVerify}
          disabled={loading}
          aria-busy={loading}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 disabled:cursor-not-allowed px-5 py-2.5 text-xs font-bold text-white shadow-lg shadow-[#E11D48]/25 transition-all cursor-pointer shrink-0"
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

      {expiredAt && !result && !loading && (
        <div className="rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/35 px-4 py-3 text-xs text-[#FDE68A] flex items-center gap-2">
          <Clock className="h-4 w-4 shrink-0 text-[#F59E0B]" />
          <span>
            {isId
              ? `Hasil verifikasi terakhir (${formatVerifiedTime(expiredAt, lang)}) telah kedaluwarsa. Klik "Uji Koneksi & Model ID" untuk memverifikasi ulang.`
              : `Last verification (${formatVerifiedTime(expiredAt, lang)}) has expired. Click "Verify Connections & Models" to re-verify.`}
          </span>
        </div>
      )}

      {requestError && (
        <div
          role="alert"
          className="rounded-xl bg-rose-500/15 border border-rose-500/40 px-4 py-3 text-xs text-rose-200 flex items-center gap-2"
        >
          <XCircle className="h-4 w-4 shrink-0" />
          <span>{requestError}</span>
        </div>
      )}

      {result && envSummary && (
        <div
          className={`rounded-xl px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-2 border ${
            overallStatus === "all_passed"
              ? "bg-emerald-500/10 border-emerald-500/35 text-emerald-200"
              : overallStatus === "partial_failure"
                ? "bg-[#F59E0B]/10 border-[#F59E0B]/35 text-[#FDE68A]"
                : "bg-rose-500/15 border-rose-500/40 text-rose-200"
          }`}
        >
          <div className="flex items-center gap-2 font-semibold">
            {overallStatus === "all_passed" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            ) : overallStatus === "partial_failure" ? (
              <AlertTriangle className="h-4 w-4 shrink-0 text-[#F59E0B]" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
            )}
            <span>
              {overallStatus === "all_passed"
                ? isId
                  ? `Seluruh ${envSummary.passed}/${envSummary.total} Environment Variables terverifikasi & siap.`
                  : `All ${envSummary.passed}/${envSummary.total} Environment Variables verified & ready.`
                : isId
                  ? `${envSummary.passed}/${envSummary.total} variabel lulus · ${envSummary.failed} gagal · ${envSummary.notConfigured} belum dikonfigurasi.`
                  : `${envSummary.passed}/${envSummary.total} variables passed · ${envSummary.failed} failed · ${envSummary.notConfigured} not configured.`}
            </span>
          </div>
          <span className="font-mono text-[11px] opacity-85">
            {isId ? "Terakhir diverifikasi:" : "Last verified:"}{" "}
            {formatVerifiedTime(result.verifiedAt, lang)} · {result.runtimeEnvironment}
          </span>
        </div>
      )}

      {result && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Supabase Owner Auth & Read-Only Service-Role Check Card */}
          <div className="lg:col-span-2 rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 font-bold text-white">
                <Database className="h-3.5 w-3.5 text-emerald-400" />
                <span>Supabase · Owner Auth &amp; Read-Only Service-Role Check</span>
              </span>
              {result.supabase.urlValid &&
              result.supabase.connectionOk &&
              result.supabase.publishableKeyAuthOk &&
              result.supabase.secretKeyReadOnlySelectOk ? (
                <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {isId ? "Terverifikasi" : "Verified"}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-rose-400 font-semibold">
                  <XCircle className="h-3.5 w-3.5" />
                  {isId ? "Verifikasi gagal" : "Verification failed"}
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-gray-400 font-mono text-[11px]">
              <span>
                SUPABASE_URL: {result.supabase.urlValid && result.supabase.connectionOk ? "OK" : "FAIL"}
              </span>
              <span>
                PUBLISHABLE_KEY (Auth): {result.supabase.publishableKeyAuthOk ? "OK" : "FAIL"}
              </span>
              <span>
                SECRET_KEY (Read-only SELECT):{" "}
                {result.supabase.secretKeyReadOnlySelectOk ? "OK (0 writes)" : "FAIL"}
              </span>
              <span>Latency: {result.supabase.durationMs}ms</span>
            </div>
          </div>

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
              <span className="font-bold text-white">KiosAPI.com · MiniMax H3 (Video Utama)</span>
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

          {/* Kiosapi.id Card (5-state connection status + KIOS_ID_API_KEY diagnosis) */}
          {result.kiosapiId && (
            <div className="lg:col-span-2 rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-white">
                  Kiosapi.id · Voice Utama Grok TTS (xai/grok-tts) &amp; Video Cadangan MiniMax H3 (IDR)
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                    result.connectionStatuses?.kiosapi_id === "verified"
                      ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                      : result.connectionStatuses?.kiosapi_id === "provider_unavailable"
                        ? "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40"
                        : "bg-rose-500/15 text-rose-300 border-rose-500/40"
                  }`}
                >
                  {result.connectionStatuses?.kiosapi_id ??
                    (result.kiosapiId.ok ? "verified" : "provider_unavailable")}
                </span>
              </div>
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-gray-400 font-mono text-[11px]">
                <span>Base URL: {result.kiosapiId.baseUrl}</span>
                <span>
                  Voice Utama: {result.kiosapiId.ttsModels.primaryId ?? "xai/grok-tts"} (
                  {result.kiosapiId.ttsModels.primaryFound
                    ? result.kiosapiId.ttsModels.primaryHealth ?? "found"
                    : "not found"}
                  )
                </span>
                <span>Env: KIOS_ID_API_KEY ({result.runtimeEnvironment ?? "local"})</span>
                <span>Latency: {result.kiosapiId.durationMs}ms</span>
                {result.kiosapiId.balance && (
                  <span className="text-[#FBBF24]">
                    Saldo: Rp{" "}
                    {Math.round(result.kiosapiId.balance.balanceRupiah).toLocaleString("id-ID")}
                  </span>
                )}
              </div>
              {result.kiosapiId.error && (
                <p className="text-rose-300 leading-relaxed">
                  {result.kiosapiId.error.message}
                </p>
              )}
              {result.kiosapiIdDiagnosis?.ownerActionHint && !result.kiosapiId.ok && (
                <p className="text-[11px] text-[#FBBF24] leading-relaxed">
                  {result.kiosapiIdDiagnosis.ownerActionHint}
                </p>
              )}
            </div>
          )}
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
