"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, RotateCcw } from "lucide-react";

export default function StudioSegmentError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[SHAA Studio Segment Error]", error.digest ?? error.name);
  }, [error]);

  return (
    <div className="min-h-[60vh] flex items-center justify-center p-6">
      <div className="w-full max-w-lg rounded-2xl bg-[#17181F] border border-[#E11D48]/35 p-6 space-y-4">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-[#E11D48]/15 border border-[#E11D48]/35 flex items-center justify-center shrink-0">
            <AlertTriangle className="h-5 w-5 text-[#E11D48]" />
          </div>
          <div>
            <p className="text-[11px] font-mono uppercase tracking-[0.18em] text-[#F59E0B]">
              Studio Error Boundary
            </p>
            <h2 className="text-base font-bold text-white">
              Modul Studio Gagal Dimuat
            </h2>
          </div>
        </div>
        <p className="text-xs text-gray-400 leading-relaxed">
          Tidak ada API berbayar yang dipanggil. Muat ulang modul ini atau periksa koneksi
          layanan melalui halaman Settings.
        </p>
        {error.digest && (
          <p className="text-[10px] font-mono text-gray-500">Digest: {error.digest}</p>
        )}
        <div className="flex flex-wrap gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-4 py-2 text-xs font-bold text-white cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Muat Ulang Modul</span>
          </button>
          <Link
            href="/settings"
            className="inline-flex items-center rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-4 py-2 text-xs font-semibold text-gray-200"
          >
            Buka Settings
          </Link>
        </div>
      </div>
    </div>
  );
}
