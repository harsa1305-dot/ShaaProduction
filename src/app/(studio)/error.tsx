"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, LogIn, RefreshCw, RotateCcw, Settings } from "lucide-react";
import {
  classifyStudioError,
  sanitizeStudioErrorText,
  triggerSafeHardReload,
} from "@/lib/studio/error-classification";

export default function StudioSegmentError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [reloadBlockedByLoopGuard, setReloadBlockedByLoopGuard] = useState(false);

  const classified = classifyStudioError({
    error,
    context: "studio_boundary",
    lang: "id",
  });

  useEffect(() => {
    const safeMsg = sanitizeStudioErrorText(error.message || error.name);
    console.error(
      `[SHAA Studio Segment Error:${classified.category}]`,
      error.digest ?? error.name,
      safeMsg
    );
  }, [error, classified.category]);

  const handleHardReload = () => {
    const reloaded = triggerSafeHardReload();
    if (!reloaded) {
      setReloadBlockedByLoopGuard(true);
      reset();
    }
  };

  return (
    <div className="min-h-[60vh] flex items-center justify-center p-6">
      <div
        role="alert"
        data-error-category={classified.category}
        className="w-full max-w-xl rounded-2xl bg-[#17181F] border border-[#E11D48]/35 p-6 space-y-4"
      >
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-[#E11D48]/15 border border-[#E11D48]/35 flex items-center justify-center shrink-0">
            <AlertTriangle className="h-5 w-5 text-[#E11D48]" />
          </div>
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[11px] font-mono uppercase tracking-[0.18em] text-[#F59E0B]">
                Studio Error Boundary
              </p>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-rose-500/15 text-rose-200 border border-rose-500/35">
                {classified.badge}
              </span>
            </div>
            <h2 className="text-base font-bold text-white">{classified.title}</h2>
          </div>
        </div>

        <p className="text-xs text-gray-300 leading-relaxed">{classified.message}</p>
        <p className="text-xs text-gray-400 leading-relaxed">{classified.actionHint}</p>

        {classified.safeDetail && (
          <div className="rounded-xl bg-[#090A0F] border border-white/10 px-3.5 py-2.5 space-y-1">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-400">
              Detail Diagnostik Aman
            </p>
            <p className="text-[11px] font-mono text-gray-300 break-words">
              {classified.safeDetail}
            </p>
          </div>
        )}

        {classified.digest && (
          <p className="text-[10px] font-mono text-gray-500">
            Digest: {classified.digest}
          </p>
        )}

        {reloadBlockedByLoopGuard && (
          <p className="text-[11px] text-amber-300 leading-relaxed">
            Halaman baru saja dimuat ulang dalam 15 detik terakhir. Gunakan tombol Muat Ulang
            Modul atau lakukan hard refresh browser (Ctrl+Shift+R).
          </p>
        )}

        <p className="text-[11px] font-mono text-emerald-300/90">
          Keamanan biaya: Retry hanya memuat ulang tampilan Studio ($0.00) dan tidak membuat
          job produksi atau panggilan API berbayar duplikat.
        </p>

        <div className="flex flex-wrap gap-2.5 pt-1">
          {classified.requiresReauth ? (
            <Link
              href="/login"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-4 py-2 text-xs font-bold text-white"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>Masuk Kembali (Login)</span>
            </Link>
          ) : classified.requiresHardReload ? (
            <>
              <button
                type="button"
                onClick={handleHardReload}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-4 py-2 text-xs font-bold text-white cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Muat Ulang Halaman Penuh</span>
              </button>
              <button
                type="button"
                onClick={() => reset()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-4 py-2 text-xs font-semibold text-gray-200 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Coba Muat Ulang Modul</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => reset()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-4 py-2 text-xs font-bold text-white cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Muat Ulang Modul</span>
              </button>
              <button
                type="button"
                onClick={handleHardReload}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-4 py-2 text-xs font-semibold text-gray-200 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Muat Ulang Halaman Penuh</span>
              </button>
            </>
          )}
          <Link
            href="/settings"
            className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-4 py-2 text-xs font-semibold text-gray-200"
          >
            <Settings className="h-3.5 w-3.5" />
            <span>Buka Settings</span>
          </Link>
        </div>
      </div>
    </div>
  );
}
