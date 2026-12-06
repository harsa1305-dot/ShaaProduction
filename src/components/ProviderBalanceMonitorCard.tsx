"use client";

import { useState, type FormEvent } from "react";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  ExternalLink,
  KeyRound,
  RefreshCw,
  Save,
  ShieldCheck,
  Wallet,
  XCircle,
} from "lucide-react";
import type {
  BalanceTruthStatus,
  ProviderBalanceMonitorSnapshot,
} from "@/lib/billing/balance-monitor";
import type { ProviderConnectionStatus } from "@/lib/env";
import type { UiLanguage } from "@/lib/i18n/types";
import type { VideoGenerationResolution } from "@/lib/providers/cost-calculator";

interface ProviderBalanceMonitorCardProps {
  lang: UiLanguage;
  initialSnapshot: ProviderBalanceMonitorSnapshot;
}

function formatUsd(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return `$${val.toFixed(digits)}`;
}

function formatIdr(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return `Rp ${Math.round(val).toLocaleString("id-ID")}`;
}

function formatTime(iso: string | null | undefined, isId: boolean): string {
  if (!iso) return isId ? "Belum pernah diperbarui" : "Never updated";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(isId ? "id-ID" : "en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function truthBadge(status: BalanceTruthStatus): { label: string; cls: string } {
  switch (status) {
    case "live":
      return {
        label: "Live",
        cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
      };
    case "manual_snapshot":
      return {
        label: "Manual Snapshot",
        cls: "bg-sky-500/15 text-sky-300 border-sky-500/35",
      };
    case "stale":
      return {
        label: "Stale",
        cls: "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40",
      };
    default:
      return {
        label: "Unavailable",
        cls: "bg-white/[0.05] text-gray-400 border-white/12",
      };
  }
}

function connectionBadge(status: ProviderConnectionStatus): { label: string; cls: string } {
  switch (status) {
    case "verified":
      return {
        label: "Verified",
        cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
      };
    case "configured_not_verified":
      return {
        label: "Configured, not verified",
        cls: "bg-sky-500/15 text-sky-300 border-sky-500/35",
      };
    case "unauthorized":
      return {
        label: "Unauthorized",
        cls: "bg-rose-500/15 text-rose-300 border-rose-500/40",
      };
    case "provider_unavailable":
      return {
        label: "Provider unavailable",
        cls: "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40",
      };
    default:
      return {
        label: "Not configured",
        cls: "bg-rose-500/15 text-rose-300 border-rose-500/40",
      };
  }
}

function parseOptionalNumber(raw: string): number | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function ProviderBalanceMonitorCard({
  lang,
  initialSnapshot,
}: ProviderBalanceMonitorCardProps) {
  const isId = lang === "id";
  const [snapshot, setSnapshot] = useState<ProviderBalanceMonitorSnapshot>(initialSnapshot);
  const [usageDays, setUsageDays] = useState<number>(initialSnapshot.kiosapiId.usageDays || 7);
  const [forecastRes, setForecastRes] = useState<VideoGenerationResolution>("768P");
  const [refreshing, setRefreshing] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "warn" | "err";
    text: string;
  } | null>(null);

  // Manual USD snapshot form states — KiosAPI.com
  const [editingKiosapi, setEditingKiosapi] = useState(false);
  const [kiosapiUsdInput, setKiosapiUsdInput] = useState(
    initialSnapshot.kiosapi.manualBalanceUsd !== null
      ? String(initialSnapshot.kiosapi.manualBalanceUsd)
      : ""
  );
  const [kiosapiNotesInput, setKiosapiNotesInput] = useState(initialSnapshot.kiosapi.notes);
  const [savingKiosapi, setSavingKiosapi] = useState(false);

  // Manual USD snapshot form states — Sumopod (3 strictly separated fields!)
  const [editingSumopod, setEditingSumopod] = useState(false);
  const [sumopodAiInput, setSumopodAiInput] = useState(
    initialSnapshot.sumopod.aiBalanceUsd !== null
      ? String(initialSnapshot.sumopod.aiBalanceUsd)
      : ""
  );
  const [sumopodMainInput, setSumopodMainInput] = useState(
    initialSnapshot.sumopod.mainBillingCreditUsd !== null
      ? String(initialSnapshot.sumopod.mainBillingCreditUsd)
      : ""
  );
  const [sumopodLimitInput, setSumopodLimitInput] = useState(
    initialSnapshot.sumopod.apiKeySpendingLimitUsd !== null
      ? String(initialSnapshot.sumopod.apiKeySpendingLimitUsd)
      : ""
  );
  const [sumopodNotesInput, setSumopodNotesInput] = useState(initialSnapshot.sumopod.notes);
  const [savingSumopod, setSavingSumopod] = useState(false);

  const handleRefresh = async (daysOverride?: number, force = true) => {
    const targetDays = daysOverride ?? usageDays;
    setRefreshing(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/billing/balances?refresh=${force ? "1" : "0"}&days=${targetDays}`,
        { method: "GET", headers: { Accept: "application/json" } }
      );
      const data = (await res.json()) as ProviderBalanceMonitorSnapshot & { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setSnapshot(data);
      setFeedback({
        tone: data.kiosapiId.lastError ? "warn" : "ok",
        text: data.kiosapiId.lastError
          ? isId
            ? `Snapshot diperbarui ($0.00 / Rp 0). Kiosapi.id: ${data.kiosapiId.lastError}`
            : `Snapshot refreshed ($0.00 / Rp 0). Kiosapi.id: ${data.kiosapiId.lastError}`
          : isId
            ? `Saldo live Kiosapi.id & snapshot manual diperbarui ($0.00 / Rp 0; media_provider_state tidak diubah).`
            : `Live Kiosapi.id balance & manual snapshots refreshed ($0.00 / Rp 0; media_provider_state untouched).`,
      });
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Failed to refresh provider balances.",
      });
    } finally {
      setRefreshing(false);
    }
  };

  const handleSaveKiosapiSnapshot = async (e: FormEvent) => {
    e.preventDefault();
    const balanceUsd = parseOptionalNumber(kiosapiUsdInput);
    if (balanceUsd === null) {
      setFeedback({
        tone: "err",
        text: isId
          ? "Masukkan angka saldo USD KiosAPI.com yang valid (>= 0)."
          : "Enter a valid non-negative USD balance for KiosAPI.com.",
      });
      return;
    }
    setSavingKiosapi(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/billing/snapshots", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          provider: "kiosapi",
          balanceUsd,
          notes: kiosapiNotesInput.trim(),
        }),
      });
      const data = (await res.json()) as {
        saved?: boolean;
        snapshot?: ProviderBalanceMonitorSnapshot;
        error?: string;
      };
      if (!res.ok || !data.saved) {
        setFeedback({
          tone: res.status === 503 ? "warn" : "err",
          text: data.error ?? "Failed to save KiosAPI.com manual snapshot.",
        });
        return;
      }
      if (data.snapshot) setSnapshot(data.snapshot);
      setEditingKiosapi(false);
      setFeedback({
        tone: "ok",
        text: isId
          ? `Manual Snapshot KiosAPI.com ($${balanceUsd.toFixed(2)} USD) tersimpan.`
          : `KiosAPI.com manual snapshot ($${balanceUsd.toFixed(2)} USD) saved.`,
      });
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error saving snapshot.",
      });
    } finally {
      setSavingKiosapi(false);
    }
  };

  const handleSaveSumopodSnapshot = async (e: FormEvent) => {
    e.preventDefault();
    const aiBalanceUsd = parseOptionalNumber(sumopodAiInput);
    const mainBillingCreditUsd = parseOptionalNumber(sumopodMainInput);
    const apiKeySpendingLimitUsd = parseOptionalNumber(sumopodLimitInput);
    if (
      aiBalanceUsd === null &&
      mainBillingCreditUsd === null &&
      apiKeySpendingLimitUsd === null
    ) {
      setFeedback({
        tone: "err",
        text: isId
          ? "Isi minimal satu field USD Sumopod (AI Balance, Main Billing Credit, atau API Key Limit)."
          : "Enter at least one non-negative USD value for Sumopod.",
      });
      return;
    }
    setSavingSumopod(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/billing/snapshots", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          provider: "sumopod",
          aiBalanceUsd,
          mainBillingCreditUsd,
          apiKeySpendingLimitUsd,
          notes: sumopodNotesInput.trim(),
        }),
      });
      const data = (await res.json()) as {
        saved?: boolean;
        snapshot?: ProviderBalanceMonitorSnapshot;
        error?: string;
      };
      if (!res.ok || !data.saved) {
        setFeedback({
          tone: res.status === 503 ? "warn" : "err",
          text: data.error ?? "Failed to save Sumopod manual snapshot.",
        });
        return;
      }
      if (data.snapshot) setSnapshot(data.snapshot);
      setEditingSumopod(false);
      setFeedback({
        tone: "ok",
        text: isId
          ? "Manual Snapshot Sumopod (3 bucket USD terpisah) tersimpan."
          : "Sumopod manual snapshot (3 separated USD buckets) saved.",
      });
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error saving snapshot.",
      });
    } finally {
      setSavingSumopod(false);
    }
  };

  const kiosapiTruth = truthBadge(snapshot.kiosapi.truthStatus);
  const kiosIdTruth = truthBadge(snapshot.kiosapiId.truthStatus);
  const sumopodTruth = truthBadge(snapshot.sumopod.truthStatus);
  const kiosIdConn = connectionBadge(snapshot.kiosapiId.connectionStatus);
  const diag = snapshot.kiosapiIdDiagnosis;

  const usdForecast = snapshot.forecasts.kiosapiUsd.byResolution[forecastRes];
  const idrForecast = snapshot.forecasts.kiosapiIdIdr.byResolution[forecastRes];

  return (
    <section className="studio-card rounded-2xl p-6 space-y-5">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-[#F59E0B]/15 border border-[#F59E0B]/35 flex items-center justify-center text-[#F59E0B] shrink-0">
            <Wallet className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-white">
                {isId
                  ? "Provider Balance & Budget Monitor"
                  : "Provider Balance & Budget Monitor"}
              </h2>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-500/12 text-emerald-300 border border-emerald-500/30">
                <ShieldCheck className="h-3 w-3" />
                Read-only · $0.00 / Rp 0
              </span>
              {snapshot.cached && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-white/[0.05] text-gray-300 border border-white/10">
                  Cache {snapshot.cacheTtlSeconds}s
                </span>
              )}
            </div>
            <p className="text-xs text-gray-400 mt-1">
              {isId
                ? "Menampilkan status jujur setiap provider (Live vs Manual Snapshot vs Stale vs Unavailable). Saldo USD & IDR selalu dipisah dan tidak pernah dijumlahkan lintas provider."
                : "Shows honest source status per provider (Live vs Manual Snapshot vs Stale vs Unavailable). USD & IDR balances stay strictly separated and are never summed across providers."}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            aria-label={isId ? "Rentang riwayat pemakaian Kiosapi.id" : "Kiosapi.id usage window"}
            value={usageDays}
            onChange={(e) => {
              const d = Number(e.target.value) || 7;
              setUsageDays(d);
              void handleRefresh(d, true);
            }}
            className="rounded-xl bg-[#090A0F] border border-white/12 px-3 py-2 text-xs text-gray-200 font-mono"
          >
            <option value={7}>7 {isId ? "hari" : "days"}</option>
            <option value={14}>14 {isId ? "hari" : "days"}</option>
            <option value={30}>30 {isId ? "hari" : "days"}</option>
          </select>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh(usageDays, true)}
            className="inline-flex items-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 px-4 py-2 text-xs font-bold text-white transition-colors cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>{refreshing ? (isId ? "Memuat..." : "Refreshing...") : "Refresh Now"}</span>
          </button>
        </div>
      </div>

      {/* KIOS_ID_API_KEY Environment Diagnostics Banner */}
      <div
        className={`rounded-xl border px-4 py-3 text-xs space-y-1.5 ${
          diag.configured && diag.validFormat
            ? "bg-[#090A0F] border-white/10 text-gray-300"
            : "bg-[#F59E0B]/10 border-[#F59E0B]/35 text-[#FBBF24]"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold inline-flex items-center gap-1.5">
            <KeyRound className="h-3.5 w-3.5" />
            <span>
              Diagnostik Env: <code className="font-mono">KIOS_ID_API_KEY</code> (
              {snapshot.runtimeEnvironment})
            </span>
          </span>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${kiosIdConn.cls}`}
          >
            {kiosIdConn.label}
          </span>
        </div>
        <p className="text-[11px] leading-relaxed">{diag.summary}</p>
        {diag.wrongAliasesDetected.length > 0 && (
          <p className="text-[11px] font-mono text-rose-300">
            Alias salah nama terdeteksi di runtime:{" "}
            {diag.wrongAliasesDetected.join(", ")} (tidak digunakan; aplikasi mempertahankan nama resmi{" "}
            <code>KIOS_ID_API_KEY</code>).
          </p>
        )}
        {diag.ownerActionHint && (
          <p className="text-[11px] text-gray-400">{diag.ownerActionHint}</p>
        )}
      </div>

      {!snapshot.snapshotTableReady && (
        <div className="rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/30 px-4 py-2.5 text-[11px] text-[#FBBF24]">
          {isId
            ? "Tabel `public.provider_balance_snapshots` belum tersedia di Supabase (menunggu migration `20261206000008_phase4_master_enhancements.sql`). Saldo live Kiosapi.id tetap dapat dicek via Refresh Now tanpa crash."
            : "Table `public.provider_balance_snapshots` is not created yet (waiting for `20261206000008_phase4_master_enhancements.sql`). Live Kiosapi.id refresh still works safely via server cache."}
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className={`rounded-xl px-4 py-2.5 text-xs flex items-start gap-2 border ${
            feedback.tone === "ok"
              ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
              : feedback.tone === "warn"
                ? "bg-[#F59E0B]/15 border-[#F59E0B]/40 text-[#FBBF24]"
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

      {/* 3 Provider Balance Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
        {/* 1. KiosAPI.com — Video Utama (USD) */}
        <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 flex flex-col justify-between gap-3">
          <div className="space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-sm font-extrabold text-white">KiosAPI.com</p>
                <p className="text-[11px] text-gray-400">
                  {isId ? "Provider Utama · Video MiniMax H3" : "Primary Video · MiniMax H3"}
                </p>
              </div>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 ${kiosapiTruth.cls}`}
              >
                {kiosapiTruth.label}
              </span>
            </div>

            <div className="rounded-lg bg-[#14161D] border border-white/8 p-3 space-y-1">
              <p className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">
                {isId ? "Saldo Manual (USD)" : "Manual Balance (USD)"}
              </p>
              <p className="text-xl font-extrabold font-mono text-white">
                {formatUsd(snapshot.kiosapi.manualBalanceUsd, 4)}
              </p>
              <p className="text-[10px] text-[#FBBF24] leading-snug">
                {snapshot.kiosapi.publicApiNotice}
              </p>
            </div>

            <p className="text-[10px] text-gray-500 flex items-center gap-1 font-mono">
              <Clock className="h-3 w-3" />
              <span>{formatTime(snapshot.kiosapi.lastManualUpdatedAt, isId)}</span>
            </p>
            {snapshot.kiosapi.notes && (
              <p className="text-[11px] text-gray-400 italic">{snapshot.kiosapi.notes}</p>
            )}
          </div>

          {editingKiosapi ? (
            <form
              onSubmit={(e) => void handleSaveKiosapiSnapshot(e)}
              className="space-y-2 pt-2 border-t border-white/8"
            >
              <input
                type="number"
                step="0.0001"
                min="0"
                required
                value={kiosapiUsdInput}
                onChange={(e) => setKiosapiUsdInput(e.target.value)}
                placeholder="Saldo USD (mis. 25.00)"
                className="w-full rounded-lg bg-[#14161D] border border-white/12 px-2.5 py-1.5 text-white font-mono text-xs"
              />
              <input
                type="text"
                maxLength={400}
                value={kiosapiNotesInput}
                onChange={(e) => setKiosapiNotesInput(e.target.value)}
                placeholder={isId ? "Catatan opsional..." : "Optional note..."}
                className="w-full rounded-lg bg-[#14161D] border border-white/12 px-2.5 py-1.5 text-white text-[11px]"
              />
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={savingKiosapi}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                >
                  <Save className="h-3 w-3" />
                  <span>{savingKiosapi ? "..." : isId ? "Simpan" : "Save"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setEditingKiosapi(false)}
                  className="rounded-lg bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-gray-300 cursor-pointer"
                >
                  {isId ? "Batal" : "Cancel"}
                </button>
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/8">
              <button
                type="button"
                onClick={() => setEditingKiosapi(true)}
                className="rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-2.5 py-1.5 text-[11px] font-semibold text-white cursor-pointer"
              >
                {isId ? "Input Snapshot USD" : "Update USD Snapshot"}
              </button>
              <a
                href={snapshot.kiosapi.dashboardUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-[#FBBF24] hover:underline"
              >
                <span>Dashboard</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          )}
        </div>

        {/* 2. Kiosapi.id — Video Cadangan & Voice (IDR LIVE) */}
        <div className="rounded-xl bg-[#090A0F] border border-[#F59E0B]/25 p-4 flex flex-col justify-between gap-3">
          <div className="space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-sm font-extrabold text-white">Kiosapi.id</p>
                <p className="text-[11px] text-gray-400">
                  {isId
                    ? "Provider Cadangan Video & Voice"
                    : "Backup Video & Primary Voice"}
                </p>
              </div>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 ${kiosIdTruth.cls}`}
              >
                {kiosIdTruth.label}
              </span>
            </div>

            <div className="rounded-lg bg-[#14161D] border border-white/8 p-3 space-y-1">
              <p className="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">
                {isId ? "Saldo Rupiah (GET /v1/saldo)" : "IDR Balance (GET /v1/saldo)"}
              </p>
              <p className="text-xl font-extrabold font-mono text-[#FBBF24]">
                {formatIdr(snapshot.kiosapiId.balanceRupiah)}
              </p>
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] font-mono text-gray-400">
                <span>
                  Tier:{" "}
                  <strong className="text-gray-200">
                    {snapshot.kiosapiId.tier?.name ?? "—"}
                  </strong>
                  {snapshot.kiosapiId.tier && snapshot.kiosapiId.tier.effectiveDiscountPct > 0
                    ? ` (-${snapshot.kiosapiId.tier.effectiveDiscountPct}%)`
                    : ""}
                </span>
                <span>
                  {isId ? "Bulan ini:" : "Month:"}{" "}
                  {formatIdr(snapshot.kiosapiId.monthSpendRupiah)}
                </span>
              </div>
              {snapshot.kiosapiId.monthlyCapRupiah !== null && (
                <p className="text-[10px] font-mono text-gray-500">
                  Cap: {formatIdr(snapshot.kiosapiId.monthlyCapRupiah)}
                </p>
              )}
            </div>

            {snapshot.kiosapiId.lastError && (
              <p className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-2.5 py-1.5 text-[10px] text-rose-200 leading-relaxed">
                {snapshot.kiosapiId.lastError}
                {snapshot.kiosapiId.balanceRupiah !== null
                  ? isId
                    ? " (Saldo terakhir tetap dipertahankan, tidak di-reset ke Rp 0.)"
                    : " (Last known balance preserved; not reset to Rp 0.)"
                  : ""}
              </p>
            )}

            <p className="text-[10px] text-gray-500 flex items-center gap-1 font-mono">
              <Clock className="h-3 w-3" />
              <span>{formatTime(snapshot.kiosapiId.lastUpdatedAt, isId)}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/8">
            <span className="text-[10px] font-mono text-gray-400">
              {snapshot.kiosapiId.usageHistory
                ? `${snapshot.kiosapiId.usageDays}d: ${formatIdr(snapshot.kiosapiId.usageHistory.totalRupiah)} (${snapshot.kiosapiId.usageHistory.totalRequests} req)`
                : isId
                  ? "Klik Refresh Now untuk cek live"
                  : "Click Refresh Now for live read"}
            </span>
            <a
              href={snapshot.kiosapiId.dashboardUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[11px] text-[#FBBF24] hover:underline"
            >
              <span>Dashboard</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>

        {/* 3. Sumopod — DeepSeek AI Brain (3 strictly separated USD fields) */}
        <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 flex flex-col justify-between gap-3">
          <div className="space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-sm font-extrabold text-white">Sumopod</p>
                <p className="text-[11px] text-gray-400">
                  AI Brain · DeepSeek V4.1 Flash
                </p>
              </div>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 ${sumopodTruth.cls}`}
              >
                {sumopodTruth.label}
              </span>
            </div>

            <div className="rounded-lg bg-[#14161D] border border-white/8 p-3 space-y-1.5 text-[11px]">
              <div className="flex justify-between gap-2">
                <span className="text-gray-400">AI Balance (USD)</span>
                <span className="font-mono font-extrabold text-white">
                  {formatUsd(snapshot.sumopod.aiBalanceUsd, 4)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-gray-400">Main Billing Credit (USD)</span>
                <span className="font-mono text-gray-200">
                  {formatUsd(snapshot.sumopod.mainBillingCreditUsd, 2)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-gray-400">API Key Spending Limit (USD)</span>
                <span className="font-mono text-gray-200">
                  {formatUsd(snapshot.sumopod.apiKeySpendingLimitUsd, 2)}
                </span>
              </div>
              <p className="text-[10px] text-[#FBBF24] pt-1 border-t border-white/8">
                {snapshot.sumopod.publicApiNotice}
              </p>
            </div>

            <div className="rounded-lg bg-[#14161D]/60 border border-white/6 px-2.5 py-2 text-[10px] space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <p className="font-semibold text-gray-300">
                  {isId ? "Estimasi Histori DeepSeek:" : "Historical DeepSeek Estimate:"}{" "}
                  <span className="font-mono text-[#FBBF24]">
                    {snapshot.sumopod.usageEstimate.statusText}
                  </span>
                </p>
                {snapshot.sumopod.usageEstimate.isIncompleteHistory && (
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-[#F59E0B]/15 text-[#FBBF24] border border-[#F59E0B]/35">
                    {isId ? "Parsial" : "Partial"}
                    {typeof snapshot.sumopod.usageEstimate.loadedRowCount === "number"
                      ? ` (${snapshot.sumopod.usageEstimate.loadedRowCount.toLocaleString(
                          isId ? "id-ID" : "en-US"
                        )}/${
                          snapshot.sumopod.usageEstimate.totalRowCount !== null &&
                          snapshot.sumopod.usageEstimate.totalRowCount !== undefined
                            ? snapshot.sumopod.usageEstimate.totalRowCount.toLocaleString(
                                isId ? "id-ID" : "en-US"
                              )
                            : "?"
                        })`
                      : ""}
                  </span>
                )}
              </div>
              {snapshot.sumopod.usageEstimate.isIncompleteHistory ? (
                <p className="text-[#FBBF24] leading-relaxed">
                  {snapshot.sumopod.usageEstimate.note}
                </p>
              ) : (
                snapshot.sumopod.usageEstimate.estimatedRemainingCallsFromAiBalance !==
                  null && (
                  <p className="text-gray-400 font-mono">
                    ~{snapshot.sumopod.usageEstimate.estimatedRemainingCallsFromAiBalance}{" "}
                    {isId ? "generasi tersisa (AI Balance)" : "est. runs left (AI Balance)"}
                  </p>
                )
              )}
            </div>

            <p className="text-[10px] text-gray-500 flex items-center gap-1 font-mono">
              <Clock className="h-3 w-3" />
              <span>{formatTime(snapshot.sumopod.lastManualUpdatedAt, isId)}</span>
            </p>
          </div>

          {editingSumopod ? (
            <form
              onSubmit={(e) => void handleSaveSumopodSnapshot(e)}
              className="space-y-2 pt-2 border-t border-white/8"
            >
              <input
                type="number"
                step="0.0001"
                min="0"
                value={sumopodAiInput}
                onChange={(e) => setSumopodAiInput(e.target.value)}
                placeholder="AI Balance (USD)"
                className="w-full rounded-lg bg-[#14161D] border border-white/12 px-2.5 py-1.5 text-white font-mono text-xs"
              />
              <input
                type="number"
                step="0.01"
                min="0"
                value={sumopodMainInput}
                onChange={(e) => setSumopodMainInput(e.target.value)}
                placeholder="Main Billing Credit (USD)"
                className="w-full rounded-lg bg-[#14161D] border border-white/12 px-2.5 py-1.5 text-white font-mono text-xs"
              />
              <input
                type="number"
                step="0.01"
                min="0"
                value={sumopodLimitInput}
                onChange={(e) => setSumopodLimitInput(e.target.value)}
                placeholder="API Key Spending Limit (USD)"
                className="w-full rounded-lg bg-[#14161D] border border-white/12 px-2.5 py-1.5 text-white font-mono text-xs"
              />
              <input
                type="text"
                maxLength={400}
                value={sumopodNotesInput}
                onChange={(e) => setSumopodNotesInput(e.target.value)}
                placeholder={isId ? "Catatan opsional..." : "Optional note..."}
                className="w-full rounded-lg bg-[#14161D] border border-white/12 px-2.5 py-1.5 text-white text-[11px]"
              />
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={savingSumopod}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                >
                  <Save className="h-3 w-3" />
                  <span>{savingSumopod ? "..." : isId ? "Simpan" : "Save"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setEditingSumopod(false)}
                  className="rounded-lg bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-gray-300 cursor-pointer"
                >
                  {isId ? "Batal" : "Cancel"}
                </button>
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/8">
              <button
                type="button"
                onClick={() => setEditingSumopod(true)}
                className="rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-2.5 py-1.5 text-[11px] font-semibold text-white cursor-pointer"
              >
                {isId ? "Input Snapshot USD" : "Update USD Snapshot"}
              </button>
              <a
                href={snapshot.sumopod.dashboardUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-[#FBBF24] hover:underline"
              >
                <span>Dashboard</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          )}
        </div>
      </div>

      {/* Kiosapi.id Usage History (when fetched) */}
      {snapshot.kiosapiId.usageHistory &&
        snapshot.kiosapiId.usageHistory.entries.length > 0 && (
          <div className="rounded-xl bg-[#090A0F] border border-white/8 p-4 space-y-2.5 text-xs">
            <p className="font-bold text-white">
              {isId
                ? `Riwayat Pemakaian Kiosapi.id (${snapshot.kiosapiId.usageDays} hari terakhir — GET /v1/pemakaian)`
                : `Kiosapi.id Usage History (last ${snapshot.kiosapiId.usageDays} days — GET /v1/pemakaian)`}
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[11px] font-mono">
                <thead>
                  <tr className="border-b border-white/10 text-gray-400">
                    <th className="py-1.5 pr-3">Tanggal</th>
                    <th className="py-1.5 px-3">Model</th>
                    <th className="py-1.5 px-3">Req</th>
                    <th className="py-1.5 pl-3 text-right">Biaya (IDR)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6 text-gray-300">
                  {snapshot.kiosapiId.usageHistory.entries.slice(0, 14).map((e, i) => (
                    <tr key={`${e.date}-${e.model ?? "all"}-${i}`}>
                      <td className="py-1.5 pr-3">{e.date}</td>
                      <td className="py-1.5 px-3">{e.model ?? "—"}</td>
                      <td className="py-1.5 px-3">{e.requests}</td>
                      <td className="py-1.5 pl-3 text-right text-[#FBBF24]">
                        {formatIdr(e.costRupiah)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

      {/* Separated Video Budget Forecast (USD vs IDR — NEVER SUMMED!) */}
      <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-4 text-xs">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-2 font-bold text-white">
            <BarChart3 className="h-4 w-4 text-[#E11D48]" />
            <span>
              {isId
                ? "Budget Forecast Video Terpisah (Berdasarkan Generation Resolution)"
                : "Separated Video Budget Forecast (By Generation Resolution)"}
            </span>
          </div>
          <div className="inline-flex rounded-lg bg-[#14161D] border border-white/10 p-0.5 text-[11px] font-mono">
            {(["768P", "2K"] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setForecastRes(r)}
                className={`px-3 py-1 rounded-md font-bold cursor-pointer transition-colors ${
                  forecastRes === r
                    ? "bg-[#E11D48] text-white"
                    : "text-gray-400 hover:text-white"
                }`}
              >
                {r}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* KiosAPI.com USD Forecast */}
          <div className="rounded-lg bg-[#14161D] border border-white/8 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-white">
                Provider Utama · KiosAPI.com (USD) — {forecastRes}
              </span>
              <span className="font-mono text-[11px] text-gray-400">
                ${usdForecast.effectiveRatePerSec.toFixed(3)}/s
              </span>
            </div>
            <p className="text-[11px] text-gray-300 font-mono">
              {snapshot.forecasts.kiosapiUsd.availableBalance !== null
                ? `Max ${usdForecast.maxGenerationSeconds}s (${usdForecast.formattedMaxDuration}) · est. ${usdForecast.estimatedClipsRange.minClips12s}–${usdForecast.estimatedClipsRange.maxClips4s} klip (4–12s)`
                : isId
                  ? "Input manual snapshot USD untuk menghitung kapasitas maksimal."
                  : "Enter manual USD snapshot to calculate max generation capacity."}
            </p>
            <div className="grid grid-cols-5 gap-1.5 text-center font-mono text-[10px]">
              {usdForecast.scenarios.map((s) => (
                <div
                  key={s.label}
                  className={`rounded-md p-2 border ${
                    snapshot.forecasts.kiosapiUsd.availableBalance === null
                      ? "bg-[#090A0F] border-white/8 text-gray-300"
                      : s.affordable
                        ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
                        : "bg-rose-500/10 border-rose-500/25 text-rose-300"
                  }`}
                >
                  <p className="font-bold">{s.label}</p>
                  <p>${s.estimatedCost.toFixed(2)}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Kiosapi.id IDR Forecast */}
          <div className="rounded-lg bg-[#14161D] border border-white/8 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-[#FBBF24]">
                Provider Cadangan · Kiosapi.id (IDR) — {forecastRes}
              </span>
              <span className="font-mono text-[11px] text-gray-400">
                {formatIdr(idrForecast.effectiveRatePerSec)}/s
                {idrForecast.discountPct > 0 ? ` (-${idrForecast.discountPct}%)` : ""}
              </span>
            </div>
            <p className="text-[11px] text-gray-300 font-mono">
              {snapshot.forecasts.kiosapiIdIdr.availableBalance !== null
                ? `Max ${idrForecast.maxGenerationSeconds}s (${idrForecast.formattedMaxDuration}) · est. ${idrForecast.estimatedClipsRange.minClips12s}–${idrForecast.estimatedClipsRange.maxClips4s} klip (4–12s)`
                : isId
                  ? "Refresh saldo live Kiosapi.id untuk menghitung kapasitas maksimal."
                  : "Refresh live Kiosapi.id balance to calculate max generation capacity."}
            </p>
            <div className="grid grid-cols-5 gap-1.5 text-center font-mono text-[10px]">
              {idrForecast.scenarios.map((s) => (
                <div
                  key={s.label}
                  className={`rounded-md p-2 border ${
                    snapshot.forecasts.kiosapiIdIdr.availableBalance === null
                      ? "bg-[#090A0F] border-white/8 text-gray-300"
                      : s.affordable
                        ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
                        : "bg-rose-500/10 border-rose-500/25 text-rose-300"
                  }`}
                >
                  <p className="font-bold">{s.label}</p>
                  <p>{formatIdr(s.estimatedCost)}</p>
                </div>
              ))}
            </div>
          </div>
        </div>

        <p className="text-[10px] text-gray-500 leading-relaxed">
          {snapshot.forecasts.separationNote} {snapshot.forecasts.disclaimer}
        </p>
      </div>
    </section>
  );
}
