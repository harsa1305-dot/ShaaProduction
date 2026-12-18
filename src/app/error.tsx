"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, RefreshCw, RotateCcw } from "lucide-react";
import {
  classifyStudioError,
  sanitizeStudioErrorText,
  triggerSafeHardReload,
} from "@/lib/studio/error-classification";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const classified = classifyStudioError({
    error,
    context: "studio_boundary",
    lang: "id",
  });

  useEffect(() => {
    const safeMsg = sanitizeStudioErrorText(error.message || error.name);
    console.error(
      `[SHAA Productions Error Boundary:${classified.category}]`,
      error.digest ?? error.name,
      safeMsg
    );
  }, [error, classified.category]);

  return (
    <div className="min-h-screen bg-[#090A0F] text-white flex items-center justify-center p-6">
      <div
        role="alert"
        data-error-category={classified.category}
        className="w-full max-w-lg rounded-2xl bg-[#17181F] border border-[#E11D48]/40 p-6 space-y-4 text-center"
      >
        <div className="mx-auto h-12 w-12 rounded-2xl bg-[#E11D48]/15 border border-[#E11D48]/35 flex items-center justify-center">
          <AlertTriangle className="h-6 w-6 text-[#E11D48]" />
        </div>
        <div className="space-y-1.5">
          <p className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#F59E0B]">
            SHAA Productions · {classified.badge}
          </p>
          <h1 className="text-xl font-extrabold text-white">{classified.title}</h1>
          <p className="text-xs text-gray-300 leading-relaxed">{classified.message}</p>
          <p className="text-xs text-gray-400 leading-relaxed">{classified.actionHint}</p>
          {classified.safeDetail && (
            <p className="rounded-lg bg-[#090A0F] border border-white/10 px-3 py-2 text-[10px] font-mono text-gray-400 break-words text-left">
              {classified.safeDetail}
            </p>
          )}
          {classified.digest && (
            <p className="text-[10px] font-mono text-gray-500">
              Ref: {classified.digest}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
          {classified.requiresHardReload ? (
            <button
              type="button"
              onClick={() => {
                if (!triggerSafeHardReload()) reset();
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-4 py-2.5 text-xs font-bold text-white cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Muat Ulang Halaman Penuh</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => reset()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-4 py-2.5 text-xs font-bold text-white cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Coba Lagi</span>
            </button>
          )}
          <Link
            href="/"
            className="inline-flex items-center rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-4 py-2.5 text-xs font-semibold text-gray-200"
          >
            Dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}
