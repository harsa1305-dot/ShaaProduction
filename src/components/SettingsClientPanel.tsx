"use client";

import { useActionState } from "react";
import {
  CheckCircle2,
  Globe,
  Lock,
  Save,
  Sliders,
  Upload,
  AlertCircle,
} from "lucide-react";
import type { StudioDictionary } from "@/lib/i18n/dictionaries";
import type { UiLanguage } from "@/lib/i18n/types";
import { OFFICIAL_MASCOTS, type OfficialMascotSpec } from "@/lib/mascots/official-mascots";
import type {
  MascotWithReference,
  StudioSettingsRecord,
} from "@/lib/supabase/studio-service";
import {
  updateStudioSettingsAction,
  uploadMascotReferenceAction,
  type SettingsActionResult,
} from "@/app/(studio)/settings/actions";

interface SettingsClientPanelProps {
  dict: StudioDictionary;
  lang: UiLanguage;
  settings: StudioSettingsRecord;
  mascots: MascotWithReference[];
  schemaMigrated: boolean;
}

function MascotUploadCard({
  spec,
  refData,
  dict,
  lang,
  disabled,
}: {
  spec: OfficialMascotSpec;
  refData: MascotWithReference;
  dict: StudioDictionary;
  lang: UiLanguage;
  disabled: boolean;
}) {
  const [state, action, isPending] = useActionState<SettingsActionResult | null, FormData>(
    uploadMascotReferenceAction,
    null
  );

  return (
    <div className="rounded-2xl bg-[#090A0F]/80 border border-white/10 p-5 flex flex-col justify-between gap-4 relative overflow-hidden">
      <div
        className="absolute inset-x-0 top-0 h-1"
        style={{ backgroundColor: spec.accentHex }}
      />

      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h4 className="text-base font-bold text-white">{spec.name.toUpperCase()}</h4>
            <p className="text-xs font-medium" style={{ color: spec.accentHex }}>
              {spec.accentLabel[lang]}
            </p>
          </div>
          {refData.identityLocked ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
              <Lock className="h-3 w-3" />
              {dict.settings.refLockedBadge}
            </span>
          ) : (
            <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[#F59E0B]/10 text-[#F59E0B] border border-[#F59E0B]/30">
              {dict.common.unlocked}
            </span>
          )}
        </div>

        <div className="aspect-[4/3] w-full rounded-xl bg-[#17181F] border border-white/8 overflow-hidden flex items-center justify-center">
          {refData.referenceSignedUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={refData.referenceSignedUrl}
              alt={`${spec.name} locked reference`}
              loading="lazy"
              decoding="async"
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="text-center px-4 space-y-2">
              <div
                className="mx-auto h-12 w-12 rounded-xl flex items-center justify-center text-sm font-black text-white border border-white/10"
                style={{ backgroundColor: `${spec.accentHex}33` }}
              >
                {spec.name.slice(0, 2).toUpperCase()}
              </div>
              <p className="text-xs text-gray-400">{dict.settings.noRefYet}</p>
            </div>
          )}
        </div>

        <p className="text-xs text-gray-400 leading-relaxed">
          {spec.tagline[lang]}
        </p>
      </div>

      <form action={action} className="space-y-2.5 pt-2 border-t border-white/8">
        <input type="hidden" name="slug" value={spec.slug} />
        <label className="block text-[11px] text-gray-400">
          {dict.settings.uploadRefLabel}
        </label>
        <input
          type="file"
          name="file"
          accept="image/png,image/jpeg,image/webp"
          required
          disabled={disabled || isPending}
          className="block w-full text-xs text-gray-300 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-white/10 file:text-white hover:file:bg-[#E11D48]/30 cursor-pointer disabled:opacity-40"
        />
        <button
          type="submit"
          disabled={disabled || isPending}
          className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl text-xs font-bold text-white bg-white/[0.06] hover:bg-[#E11D48] border border-white/10 hover:border-[#E11D48] disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer"
        >
          <Upload className="h-3.5 w-3.5" />
          <span>{isPending ? dict.common.saving : dict.settings.uploadRefButton}</span>
        </button>

        {state && (
          <p
            className={`text-[11px] flex items-center gap-1.5 ${
              state.ok ? "text-emerald-400" : "text-rose-400"
            }`}
          >
            {state.ok ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            )}
            <span>{state.message}</span>
          </p>
        )}
      </form>
    </div>
  );
}

export function SettingsClientPanel({
  dict,
  lang,
  settings,
  mascots,
  schemaMigrated,
}: SettingsClientPanelProps) {
  const [settingsState, settingsAction, isSaving] = useActionState<
    SettingsActionResult | null,
    FormData
  >(updateStudioSettingsAction, null);

  return (
    <div className="space-y-8">
      {/* Bilingual UI + Studio Default Preferences Form */}
      <form action={settingsAction} className="studio-card rounded-2xl p-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-white/8 pb-5">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 rounded-xl bg-[#E11D48]/15 border border-[#E11D48]/35 flex items-center justify-center text-[#E11D48] shrink-0">
              <Globe className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">
                {dict.settings.uiLanguageTitle} &amp; {dict.settings.studioDefaultsTitle}
              </h2>
              <p className="text-xs text-gray-400 mt-0.5">
                {dict.settings.studioDefaultsDesc}
              </p>
            </div>
          </div>

          <button
            type="submit"
            disabled={isSaving}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 px-5 py-2.5 text-xs font-bold text-white shadow-lg shadow-[#E11D48]/25 transition-all cursor-pointer shrink-0"
          >
            <Save className="h-4 w-4" />
            <span>{isSaving ? dict.common.saving : dict.common.save}</span>
          </button>
        </div>

        {/* Highlighted note: UI language strictly decoupled from video dialogue language */}
        <div className="rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/30 px-4 py-3 text-xs text-[#FBBF24] leading-relaxed">
          {dict.settings.uiLanguageDecoupledNote}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* UI Language */}
          <div className="space-y-2">
            <label
              htmlFor="uiLanguage"
              className="block text-xs font-semibold text-gray-200"
            >
              {dict.settings.uiLanguageTitle}
            </label>
            <select
              id="uiLanguage"
              name="uiLanguage"
              defaultValue={lang}
              className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-4 py-3 text-sm text-white focus:outline-none focus:border-[#E11D48]"
            >
              <option value="id">{dict.settings.languageIndonesian}</option>
              <option value="en">{dict.settings.languageEnglish}</option>
            </select>
          </div>

          {/* Default Video Dialogue Language */}
          <div className="space-y-2">
            <label
              htmlFor="defaultVideoLanguage"
              className="block text-xs font-semibold text-gray-200"
            >
              {dict.settings.defaultVideoLang}
            </label>
            <select
              id="defaultVideoLanguage"
              name="defaultVideoLanguage"
              defaultValue={settings.defaultVideoLanguage}
              className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-4 py-3 text-sm text-white focus:outline-none focus:border-[#E11D48]"
            >
              <option value="id">{dict.settings.languageIndonesian}</option>
              <option value="en">{dict.settings.languageEnglish}</option>
            </select>
          </div>

          {/* Default Export Resolution */}
          <div className="space-y-2">
            <label
              htmlFor="defaultResolution"
              className="block text-xs font-semibold text-gray-200"
            >
              {dict.settings.defaultResolution}
            </label>
            <select
              id="defaultResolution"
              name="defaultResolution"
              defaultValue={settings.defaultResolution}
              className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-4 py-3 text-sm text-white focus:outline-none focus:border-[#E11D48]"
            >
              <option value="1080p">1080p (Standard Utama — 2K downscaled @ 24 FPS)</option>
              <option value="720p">720p (Hemat — 768P downscaled @ 24 FPS)</option>
            </select>
          </div>

          {/* Default Aspect Ratio */}
          <div className="space-y-2">
            <label
              htmlFor="defaultAspectRatio"
              className="block text-xs font-semibold text-gray-200"
            >
              {dict.settings.defaultAspectRatio}
            </label>
            <select
              id="defaultAspectRatio"
              name="defaultAspectRatio"
              defaultValue={settings.defaultAspectRatio}
              className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-4 py-3 text-sm text-white focus:outline-none focus:border-[#E11D48]"
            >
              <option value="16:9">16:9 — YouTube Landscape</option>
              <option value="9:16">9:16 — TikTok &amp; YouTube Shorts</option>
            </select>
          </div>

          {/* Default Mascot Presenter */}
          <div className="space-y-2">
            <label
              htmlFor="defaultPresenterSlug"
              className="block text-xs font-semibold text-gray-200"
            >
              {dict.settings.defaultPresenter}
            </label>
            <select
              id="defaultPresenterSlug"
              name="defaultPresenterSlug"
              defaultValue={settings.defaultPresenterSlug}
              className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-4 py-3 text-sm text-white focus:outline-none focus:border-[#E11D48]"
            >
              <option value="neoz">NEOZ — Cool / Mysterious (Black &amp; Dark Purple)</option>
              <option value="vara">VARA — Warm / Elegant (Pink Accent)</option>
              <option value="yuji">YUJI — Energetic / Mischievous (Yellow Accent)</option>
            </select>
          </div>

          {/* FFmpeg Render Worker Mode */}
          <div className="space-y-2">
            <label
              htmlFor="renderWorkerMode"
              className="block text-xs font-semibold text-gray-200"
            >
              {dict.settings.renderWorkerMode}
            </label>
            <select
              id="renderWorkerMode"
              name="renderWorkerMode"
              defaultValue={settings.renderWorkerMode}
              className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-4 py-3 text-sm text-white focus:outline-none focus:border-[#E11D48]"
            >
              <option value="local">{dict.settings.workerLocal}</option>
              <option value="cloud">{dict.settings.workerCloud}</option>
            </select>
          </div>
        </div>

        {settingsState && (
          <div
            className={`rounded-xl px-4 py-3 text-xs flex items-center gap-2 border ${
              settingsState.ok
                ? "bg-emerald-500/10 border-emerald-500/35 text-emerald-300"
                : "bg-rose-500/15 border-rose-500/40 text-rose-200"
            }`}
          >
            {settingsState.ok ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{settingsState.message}</span>
          </div>
        )}
      </form>

      {/* Official Mascots Reference Manager */}
      <section className="studio-card rounded-2xl p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-[#F59E0B]/15 border border-[#F59E0B]/35 flex items-center justify-center text-[#F59E0B] shrink-0">
            <Sliders className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">{dict.settings.mascotsTitle}</h2>
            <p className="text-xs text-gray-400 mt-0.5">{dict.settings.mascotsDesc}</p>
          </div>
        </div>

        {!schemaMigrated && (
          <div className="rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/30 px-4 py-3 text-xs text-[#FBBF24]">
            {dict.dashboard.migrationHint}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {OFFICIAL_MASCOTS.map((spec) => {
            const refData = mascots.find((m) => m.slug === spec.slug) ?? {
              slug: spec.slug,
              characterId: null,
              identityLocked: false,
              referenceSignedUrl: null,
              referencePath: null,
              referenceUpdatedAt: null,
            };

            return (
              <MascotUploadCard
                key={spec.slug}
                spec={spec}
                refData={refData}
                dict={dict}
                lang={lang}
                disabled={!schemaMigrated}
              />
            );
          })}
        </div>
      </section>
    </div>
  );
}
