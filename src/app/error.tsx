"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, RotateCcw } from "lucide-react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[SHAA Productions Error Boundary]", error.digest ?? error.name);
  }, [error]);

  return (
    <div className="min-h-screen bg-[#090A0F] text-white flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl bg-[#17181F] border border-[#E11D48]/40 p-6 space-y-4 text-center">
        <div className="mx-auto h-12 w-12 rounded-2xl bg-[#E11D48]/15 border border-[#E11D48]/35 flex items-center justify-center">
          <AlertTriangle className="h-6 w-6 text-[#E11D48]" />
        </div>
        <div className="space-y-1.5">
          <p className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#F59E0B]">
            SHAA Productions · Recovery
          </p>
          <h1 className="text-xl font-extrabold text-white">
            Terjadi Kesalahan Tampilan
          </h1>
          <p className="text-xs text-gray-400 leading-relaxed">
            Halaman mengalami gangguan tak terduga. Data studio Anda tetap aman; coba muat
            ulang bagian ini atau kembali ke Dashboard.
          </p>
          {error.digest && (
            <p className="text-[10px] font-mono text-gray-500">
              Ref: {error.digest}
            </p>
          )}
        </div>
        <div className="flex items-center justify-center gap-2.5 pt-2">
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-4 py-2.5 text-xs font-bold text-white cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Coba Lagi</span>
          </button>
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
