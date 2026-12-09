import Link from "next/link";
import { Clapperboard } from "lucide-react";

export default function NotFoundPage() {
  return (
    <div className="min-h-screen bg-[#090A0F] text-white flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl bg-[#17181F] border border-white/10 p-7 text-center space-y-4">
        <div className="mx-auto h-12 w-12 rounded-2xl bg-[#F59E0B]/15 border border-[#F59E0B]/35 flex items-center justify-center">
          <Clapperboard className="h-6 w-6 text-[#F59E0B]" />
        </div>
        <div className="space-y-1.5">
          <p className="text-xs font-mono uppercase tracking-[0.22em] text-[#E11D48]">
            404 · Scene Not Found
          </p>
          <h1 className="text-xl font-extrabold text-white">
            Halaman Tidak Ditemukan
          </h1>
          <p className="text-xs text-gray-400 leading-relaxed">
            Rute yang Anda buka tidak tersedia di SHAA Productions.
          </p>
        </div>
        <Link
          href="/"
          className="inline-flex items-center justify-center rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] px-5 py-2.5 text-xs font-bold text-white transition-colors"
        >
          Kembali ke Studio Dashboard
        </Link>
      </div>
    </div>
  );
}
