"use client";

import { useActionState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Globe, Lock, ShieldCheck } from "lucide-react";
import type { StudioDictionary } from "@/lib/i18n/dictionaries";
import type { UiLanguage } from "@/lib/i18n/types";
import {
  setPreAuthUiLanguageAction,
  signInOwnerAction,
  type LoginActionState,
} from "@/app/login/actions";

interface LoginFormProps {
  dict: StudioDictionary;
  lang: UiLanguage;
  supabaseConfigured: boolean;
  nextPath?: string;
  initialError?: string;
}

const initialState: LoginActionState = { error: null };

export function LoginForm({
  dict,
  lang,
  supabaseConfigured,
  nextPath,
  initialError,
}: LoginFormProps) {
  const router = useRouter();
  const [state, formAction, isPending] = useActionState(signInOwnerAction, initialState);
  const [isLangPending, startLangTransition] = useTransition();

  const effectiveError =
    state.error ??
    (initialError === "owner_mismatch"
      ? "owner_mismatch"
      : initialError === "bootstrap_failed"
        ? "bootstrap_failed"
        : null);

  const handleLanguageChange = (nextLang: UiLanguage) => {
    startLangTransition(async () => {
      await setPreAuthUiLanguageAction(nextLang);
      router.refresh();
    });
  };

  return (
    <div className="w-full max-w-md space-y-6">
      {/* Brand Header */}
      <div className="text-center space-y-3">
        <div className="mx-auto h-14 w-14 rounded-2xl bg-gradient-to-br from-[#E11D48] to-[#9F1239] flex items-center justify-center shadow-xl shadow-[#E11D48]/30 ring-1 ring-white/20">
          <span className="text-xl font-black tracking-tight text-white">SH</span>
        </div>
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
            {dict.brand.name}
          </h1>
          <p className="mt-1 text-xs uppercase tracking-[0.22em] text-[#F59E0B] font-semibold">
            {dict.brand.tagline}
          </p>
        </div>
      </div>

      {/* Main Card */}
      <div className="studio-card rounded-2xl p-6 sm:p-8 space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-white">{dict.login.title}</h2>
            <p className="mt-1 text-xs text-gray-400">{dict.login.subtitle}</p>
          </div>

          {/* Language Switcher on Login */}
          <div className="inline-flex items-center rounded-xl bg-[#090A0F] border border-white/10 p-0.5 shrink-0">
            <Globe className="h-3.5 w-3.5 text-gray-400 ml-2 mr-1" />
            {(["id", "en"] as const).map((code) => (
              <button
                key={code}
                type="button"
                disabled={isLangPending}
                onClick={() => handleLanguageChange(code)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                  lang === code
                    ? "bg-[#E11D48] text-white"
                    : "text-gray-400 hover:text-white"
                }`}
              >
                {code.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        {!supabaseConfigured && (
          <div className="rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/35 p-4 flex gap-3">
            <AlertTriangle className="h-4 w-4 text-[#F59E0B] shrink-0 mt-0.5" />
            <div className="text-xs space-y-1">
              <p className="font-semibold text-[#F59E0B]">
                {dict.login.supabaseMissingTitle}
              </p>
              <p className="text-gray-300 leading-relaxed">
                {dict.login.supabaseMissingBody}
              </p>
            </div>
          </div>
        )}

        {effectiveError && (
          <div
            role="alert"
            className="rounded-xl bg-[#E11D48]/15 border border-[#E11D48]/45 p-3.5 text-xs text-rose-200 leading-relaxed"
          >
            {effectiveError === "owner_mismatch"
              ? dict.login.ownerMismatch
              : effectiveError === "bootstrap_failed"
                ? dict.login.bootstrapFailed
                : effectiveError === "supabase_unconfigured"
                  ? dict.login.supabaseMissingBody
                  : effectiveError === "rate_limited"
                    ? lang === "id"
                      ? "Terlalu banyak percobaan login. Tunggu 1 menit sebelum mencoba kembali."
                      : "Too many login attempts. Please wait 1 minute before trying again."
                    : dict.login.invalidCredentials}
          </div>
        )}

        <form action={formAction} className="space-y-4">
          {nextPath && <input type="hidden" name="next" value={nextPath} />}

          <div className="space-y-1.5">
            <label
              htmlFor="identifier"
              className="block text-xs font-semibold text-gray-300"
            >
              {dict.login.emailLabel}
            </label>
            <input
              id="identifier"
              name="identifier"
              type="text"
              required
              minLength={3}
              autoComplete="username"
              placeholder={dict.login.emailPlaceholder}
              className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-4 py-3 text-sm text-white placeholder:text-gray-500 focus:outline-none focus:border-[#E11D48] focus:ring-1 focus:ring-[#E11D48] transition-colors"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="password"
              className="block text-xs font-semibold text-gray-300"
            >
              {dict.login.passwordLabel}
            </label>
            <input
              id="password"
              name="password"
              type="password"
              required
              minLength={6}
              autoComplete="current-password"
              placeholder={dict.login.passwordPlaceholder}
              className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-4 py-3 text-sm text-white placeholder:text-gray-500 focus:outline-none focus:border-[#E11D48] focus:ring-1 focus:ring-[#E11D48] transition-colors"
            />
          </div>

          <button
            type="submit"
            disabled={isPending || !supabaseConfigured}
            className="w-full mt-2 flex items-center justify-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 disabled:cursor-not-allowed px-4 py-3 text-sm font-bold text-white shadow-lg shadow-[#E11D48]/25 transition-all cursor-pointer"
          >
            <Lock className="h-4 w-4" />
            <span>{isPending ? dict.login.submitting : dict.login.submit}</span>
          </button>
        </form>

        <div className="pt-4 border-t border-white/8 flex items-start gap-2.5 text-[11px] text-gray-400 leading-relaxed">
          <ShieldCheck className="h-4 w-4 text-[#F59E0B] shrink-0 mt-0.5" />
          <p>{dict.login.privateNotice}</p>
        </div>
      </div>
    </div>
  );
}
