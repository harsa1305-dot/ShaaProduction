export default function StudioLoading() {
  return (
    <div className="space-y-6 animate-pulse" aria-busy="true" aria-label="Loading studio view">
      <div className="space-y-2">
        <div className="h-3 w-32 rounded bg-white/10" />
        <div className="h-8 w-64 rounded-lg bg-white/10" />
        <div className="h-4 w-96 max-w-full rounded bg-white/5" />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="studio-card rounded-2xl p-5 space-y-3">
            <div className="h-3 w-24 rounded bg-white/10" />
            <div className="h-7 w-20 rounded bg-white/10" />
            <div className="h-3 w-32 rounded bg-white/5" />
          </div>
        ))}
      </div>

      <div className="studio-card rounded-2xl p-6 space-y-4">
        <div className="h-5 w-48 rounded bg-white/10" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="h-16 rounded-xl bg-[#090A0F] border border-white/8" />
          <div className="h-16 rounded-xl bg-[#090A0F] border border-white/8" />
        </div>
      </div>
    </div>
  );
}
