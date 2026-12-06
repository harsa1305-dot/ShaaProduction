import { Lock, Unlock } from "lucide-react";
import type { OfficialMascotSpec } from "@/lib/mascots/official-mascots";
import type { UiLanguage } from "@/lib/i18n/types";

interface MascotShowcaseCardProps {
  mascot: OfficialMascotSpec;
  lang: UiLanguage;
  identityLocked: boolean;
  referenceSignedUrl: string | null;
  lockedLabel: string;
  unlockedLabel: string;
}

export function MascotShowcaseCard({
  mascot,
  lang,
  identityLocked,
  referenceSignedUrl,
  lockedLabel,
  unlockedLabel,
}: MascotShowcaseCardProps) {
  return (
    <article className="studio-card studio-card-hover rounded-2xl p-5 flex flex-col justify-between relative overflow-hidden">
      <div
        className="absolute inset-x-0 top-0 h-1"
        style={{ backgroundColor: mascot.accentHex }}
      />

      <div>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            {referenceSignedUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={referenceSignedUrl}
                alt={`${mascot.name} canonical reference`}
                decoding="async"
                width={56}
                height={56}
                className="h-14 w-14 rounded-xl object-cover ring-2"
                style={{ ["--tw-ring-color" as string]: mascot.accentHex }}
              />
            ) : (
              <div
                className="h-14 w-14 rounded-xl flex items-center justify-center text-lg font-black text-white shadow-inner border border-white/10"
                style={{
                  background: `linear-gradient(135deg, ${mascot.accentHex}55, #090A0F)`,
                }}
              >
                {mascot.name.slice(0, 2).toUpperCase()}
              </div>
            )}

            <div>
              <h3 className="text-lg font-bold text-white tracking-wide">
                {mascot.name.toUpperCase()}
              </h3>
              <p className="text-xs font-medium" style={{ color: mascot.accentHex }}>
                {mascot.accentLabel[lang]}
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
              identityLocked
                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                : "bg-[#F59E0B]/10 text-[#F59E0B] border-[#F59E0B]/30"
            }`}
          >
            {identityLocked ? (
              <Lock className="h-3 w-3" />
            ) : (
              <Unlock className="h-3 w-3" />
            )}
            <span>{identityLocked ? lockedLabel : unlockedLabel}</span>
          </span>
        </div>

        <p className="mt-3.5 text-xs text-gray-300 leading-relaxed">
          {mascot.description[lang]}
        </p>

        <div className="mt-4 flex flex-wrap gap-1.5">
          {mascot.personality[lang].map((trait) => (
            <span
              key={trait}
              className="px-2.5 py-1 rounded-lg text-[11px] bg-white/[0.04] text-gray-300 border border-white/8"
            >
              {trait}
            </span>
          ))}
        </div>
      </div>

      <div className="mt-4 pt-3.5 border-t border-white/8 text-[11px] text-gray-400 space-y-1">
        <p>
          <span className="text-gray-300 font-medium">Voice:</span>{" "}
          {mascot.voiceBaseline.pitch} · {mascot.voiceBaseline.timbre}
        </p>
      </div>
    </article>
  );
}
