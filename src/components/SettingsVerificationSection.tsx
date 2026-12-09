"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  KeyRound,
  XCircle,
} from "lucide-react";
import type { StudioConfigStatus } from "@/lib/env";
import type { UiLanguage } from "@/lib/i18n/types";
import type { AudioCapabilityStatus } from "@/lib/providers/audio-adapter";
import {
  buildAuthFailureEnvVerification,
  buildInitialEnvVerification,
  createSingleFlightVerifier,
  ENV_VERIFICATION_STORAGE_KEY,
  getEnvVerificationStatusLabel,
  readCachedVerificationPayload,
  sanitizeVerifyPayloadForClient,
  writeCachedVerificationPayload,
  type EnvVerificationStatus,
  type UnifiedEnvVerificationReport,
  type UnifiedProviderVerifyPayload,
} from "@/lib/providers/env-verification";
import { ProviderVerificationCard } from "./ProviderVerificationCard";

interface SettingsVerificationSectionProps {
  lang: UiLanguage;
  initialEnvStatus: StudioConfigStatus;
  audioCapabilities: AudioCapabilityStatus;
  configTitle: string;
  configDesc: string;
  endpointsNote: string;
}

function getStatusBadgeClasses(status: EnvVerificationStatus): string {
  switch (status) {
    case "verified":
    case "ready":
      return "bg-emerald-500/15 text-emerald-300 border border-emerald-500/35";
    case "configured_not_verified":
      return "bg-[#F59E0B]/15 text-[#FDE68A] border border-[#F59E0B]/35";
    case "not_configured":
    case "failed":
      return "bg-rose-500/15 text-rose-300 border border-rose-500/40";
  }
}

function renderStatusIcon(status: EnvVerificationStatus) {
  switch (status) {
    case "verified":
    case "ready":
      return <CheckCircle2 className="h-3 w-3 shrink-0" />;
    case "configured_not_verified":
      return <Clock className="h-3 w-3 shrink-0" />;
    case "not_configured":
      return <XCircle className="h-3 w-3 shrink-0" />;
    case "failed":
      return <AlertTriangle className="h-3 w-3 shrink-0" />;
  }
}

function formatTimestamp(iso: string, lang: UiLanguage): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleTimeString(lang === "id" ? "id-ID" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function SettingsVerificationSection({
  lang,
  initialEnvStatus,
  audioCapabilities,
  configTitle,
  configDesc,
  endpointsNote,
}: SettingsVerificationSectionProps) {
  const isId = lang === "id";
  const initialReport = useMemo(
    () => buildInitialEnvVerification(initialEnvStatus),
    [initialEnvStatus]
  );

  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<UnifiedProviderVerifyPayload | null>(null);
  const [authFailureReport, setAuthFailureReport] =
    useState<UnifiedEnvVerificationReport | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [expiredAt, setExpiredAt] = useState<string | null>(null);

  // Hydrate fresh verification metadata from browser sessionStorage after mount
  useEffect(() => {
    if (typeof window === "undefined") return;
    const cached = readCachedVerificationPayload(window.sessionStorage, {
      expectedRuntimeEnvironment: initialEnvStatus.runtimeEnvironment,
    });
    const timerId = window.setTimeout(() => {
      if (cached.state === "fresh") {
        setResult(cached.payload);
        setExpiredAt(null);
      } else if (cached.state === "expired") {
        setResult(null);
        setExpiredAt(cached.lastVerifiedAt);
      }
    }, 0);
    return () => window.clearTimeout(timerId);
  }, [initialEnvStatus.runtimeEnvironment]);

  // Automatically expire live verification status once TTL elapses while page remains open
  useEffect(() => {
    if (!result?.envVerification.expiresAt) return;
    const expiresMs = Date.parse(result.envVerification.expiresAt);
    if (!Number.isFinite(expiresMs)) return;

    const delayMs = Math.max(0, expiresMs - Date.now());
    const lastVerified = result.verifiedAt;
    const timerId = window.setTimeout(() => {
      setResult(null);
      setExpiredAt(lastVerified);
      try {
        window.sessionStorage.removeItem(ENV_VERIFICATION_STORAGE_KEY);
      } catch {
        // ignore storage errors
      }
    }, delayMs);

    return () => window.clearTimeout(timerId);
  }, [result]);

  const initialEnvRef = useRef(initialEnvStatus);
  useEffect(() => {
    initialEnvRef.current = initialEnvStatus;
  }, [initialEnvStatus]);

  const verifierRef = useRef(
    createSingleFlightVerifier(async () => {
      const res = await fetch("/api/providers/verify", {
        method: "POST",
        headers: { Accept: "application/json" },
      });

      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as {
          error?: string;
          code?: string;
        } | null;
        return {
          ok: false as const,
          httpStatus: res.status,
          errorCode: errJson?.code ?? null,
          errorMessage: errJson?.error ?? `HTTP ${res.status}`,
        };
      }

      const rawPayload = (await res.json()) as UnifiedProviderVerifyPayload;
      return {
        ok: true as const,
        payload: sanitizeVerifyPayloadForClient(rawPayload),
      };
    })
  );

  const handleVerify = useCallback(async () => {
    if (verifierRef.current.isRunning()) return;
    setLoading(true);
    setRequestError(null);
    setExpiredAt(null);

    try {
      const outcome = await verifierRef.current.run();
      if (!outcome.ok) {
        const failureReport = buildAuthFailureEnvVerification(initialEnvRef.current, {
          httpStatus: outcome.httpStatus,
          errorCode: outcome.errorCode,
          errorMessage: outcome.errorMessage,
        });
        setResult(null);
        setAuthFailureReport(failureReport);
        setRequestError(outcome.errorMessage);
        if (typeof window !== "undefined") {
          try {
            window.sessionStorage.removeItem(ENV_VERIFICATION_STORAGE_KEY);
          } catch {
            // ignore
          }
        }
        return;
      }

      setAuthFailureReport(null);
      setResult(outcome.payload);
      if (typeof window !== "undefined") {
        writeCachedVerificationPayload(window.sessionStorage, outcome.payload);
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Verification request failed";
      setRequestError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  const activeReport: UnifiedEnvVerificationReport =
    result?.envVerification ?? authFailureReport ?? initialReport;

  const progressPct =
    activeReport.summary.total > 0
      ? Math.round((activeReport.summary.passed / activeReport.summary.total) * 100)
      : 0;

  return (
    <div className="space-y-8">
      {/* Unified One-Click Provider & Environment Verification Card */}
      <ProviderVerificationCard
        lang={lang}
        audioCapabilities={audioCapabilities}
        loading={loading}
        result={result}
        requestError={requestError}
        expiredAt={expiredAt}
        onVerify={handleVerify}
      />

      {/* Synchronized Environment Variables & Verified Backend Endpoints Table */}
      <section className="studio-card rounded-2xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 rounded-xl bg-[#E11D48]/15 border border-[#E11D48]/35 flex items-center justify-center text-[#E11D48] shrink-0">
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">{configTitle}</h2>
              <p className="text-xs text-gray-400 mt-0.5">{configDesc}</p>
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border self-start ${
              activeReport.overallStatus === "all_passed"
                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                : activeReport.overallStatus === "failed"
                  ? "bg-rose-500/15 text-rose-300 border-rose-500/40"
                  : "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35"
            }`}
          >
            {activeReport.overallStatus === "all_passed" ? (
              <CheckCircle2 className="h-3.5 w-3.5" />
            ) : activeReport.overallStatus === "failed" ? (
              <XCircle className="h-3.5 w-3.5" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5" />
            )}
            <span>
              {activeReport.overallStatus === "all_passed"
                ? isId
                  ? `Terverifikasi (${activeReport.summary.passed}/${activeReport.summary.total})`
                  : `Verified (${activeReport.summary.passed}/${activeReport.summary.total})`
                : activeReport.overallStatus === "partial_failure"
                  ? isId
                    ? `${activeReport.summary.passed}/${activeReport.summary.total} Lulus · Perlu Perhatian`
                    : `${activeReport.summary.passed}/${activeReport.summary.total} Passed · Attention`
                  : activeReport.overallStatus === "failed"
                    ? isId
                      ? "Verifikasi gagal"
                      : "Verification failed"
                    : expiredAt
                      ? isId
                        ? "Kedaluwarsa — Perlu Uji Ulang"
                        : "Expired — Re-verify"
                      : isId
                        ? `Belum diverifikasi (${activeReport.summary.configuredNotVerified}/${activeReport.summary.total})`
                        : `Not verified (${activeReport.summary.configuredNotVerified}/${activeReport.summary.total})`}
            </span>
          </span>
        </div>

        {/* Unified Verification Progress & Metadata Bar */}
        <div className="rounded-xl bg-[#090A0F] border border-white/8 p-4 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-gray-300 font-medium">
              {loading
                ? isId
                  ? "Menjalankan verifikasi terpadu (Supabase, Sumopod, KiosAPI.com, Kiosapi.id)..."
                  : "Running unified verification (Supabase, Sumopod, KiosAPI.com, Kiosapi.id)..."
                : activeReport.verifiedAt
                  ? isId
                    ? `Progress verifikasi: ${activeReport.summary.passed}/${activeReport.summary.total} variabel lulus (${progressPct}%)`
                    : `Verification progress: ${activeReport.summary.passed}/${activeReport.summary.total} variables passed (${progressPct}%)`
                  : isId
                    ? `Klik "Uji Koneksi & Model ID" di atas untuk memverifikasi seluruh ${activeReport.summary.total} variabel sekaligus.`
                    : `Click "Verify Connections & Models" above to verify all ${activeReport.summary.total} variables in one click.`}
            </span>
            <span className="font-mono text-[11px] text-gray-400">
              {activeReport.verifiedAt
                ? `${isId ? "Terakhir diverifikasi:" : "Last verified:"} ${formatTimestamp(
                    activeReport.verifiedAt,
                    lang
                  )}`
                : expiredAt
                  ? `${isId ? "Kedaluwarsa sejak:" : "Expired from:"} ${formatTimestamp(
                      expiredAt,
                      lang
                    )}`
                  : `Env: ${activeReport.runtimeEnvironment}`}
            </span>
          </div>

          <div className="h-1.5 w-full rounded-full bg-white/8 overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                activeReport.overallStatus === "all_passed"
                  ? "bg-emerald-400"
                  : activeReport.overallStatus === "failed"
                    ? "bg-rose-400"
                    : activeReport.overallStatus === "partial_failure"
                      ? "bg-[#F59E0B]"
                      : "bg-white/25"
              }`}
              style={{ width: `${loading ? 35 : progressPct}%` }}
            />
          </div>

          <p className="text-[11px] text-gray-400 font-mono">{endpointsNote}</p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/10 text-gray-400">
                <th className="py-2.5 pr-4 font-semibold">Variable</th>
                <th className="py-2.5 px-4 font-semibold">Group</th>
                <th className="py-2.5 px-4 font-semibold">Status</th>
                <th className="py-2.5 pl-4 font-semibold">Safe Preview</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/6">
              {activeReport.items.map((item) => (
                <tr key={item.key}>
                  <td className="py-3 pr-4 align-top">
                    <div className="font-mono text-white font-medium">{item.key}</div>
                    <div className="text-[11px] text-gray-500 mt-0.5">
                      {item.verificationSource}
                    </div>
                  </td>
                  <td className="py-3 px-4 uppercase text-[11px] text-gray-400 align-top">
                    {item.group}
                  </td>
                  <td className="py-3 px-4 align-top space-y-1">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${getStatusBadgeClasses(
                        item.status
                      )}`}
                    >
                      {renderStatusIcon(item.status)}
                      <span>{getEnvVerificationStatusLabel(item.status, lang)}</span>
                    </span>
                    <p className="text-[11px] text-gray-400 leading-snug max-w-md">
                      {isId ? item.detailId : item.detailEn}
                      {item.latencyMs !== null && (
                        <span className="ml-1.5 font-mono text-gray-500">
                          ({item.latencyMs}ms)
                        </span>
                      )}
                    </p>
                  </td>
                  <td className="py-3 pl-4 font-mono text-gray-400 align-top">
                    {item.isSecret
                      ? item.configured
                        ? "•••••••• (Server-side secret)"
                        : "—"
                      : item.safePreview ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
