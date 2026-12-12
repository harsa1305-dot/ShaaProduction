"use client";

import { useActionState, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Globe, Lock, ShieldCheck, UserPlus } from "lucide-react";
import type { StudioDictionary } from "@/lib/i18n/dictionaries";
import type { UiLanguage } from "@/lib/i18n/types";
import {
  registerInitialOwnerAction,
  setPreAuthUiLanguageAction,
  signInOwnerAction,
  type LoginActionState,
  type RegisterOwnerActionState,
} from "@/app/login/actions";

interface LoginFormProps {
  dict: StudioDictionary;
  lang: UiLanguage;
  supabaseConfigured: boolean;
  /** True ONLY when zero owner rows exist in PostgreSQL (`public.users`); permanently false once locked. */
  registrationOpen?: boolean;
  nextPath?: string;
  initialError?: string;
}

const initialState: LoginActionState = { error: null };
const initialRegisterState: RegisterOwnerActionState = { error: null };

export function LoginForm({
  dict,
  lang,
  supabaseConfigured,
  registrationOpen = false,
  nextPath,
  initialError,
}: LoginFormProps) {
  const router = useRouter();
  const [mode, setMode] = useState<"login" | "register">(
    registrationOpen ? "register" : "login"
  );
  const [state, formAction, isPending] = useActionState(signInOwnerAction, initialState);
  const [regState, registerAction, isRegistering] = useActionState(
    registerInitialOwnerAction,
    initialRegisterState
  );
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

        {registrationOpen && (
          <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[#090A0F] border border-white/10 p-1 text-xs">
            <button
              type="button"
              onClick={() => setMode("register")}
              className={`rounded-lg py-2 font-bold transition-colors cursor-pointer ${
                mode === "register"
                  ? "bg-[#E11D48] text-white"
                  : "text-gray-400 hover:text-white"
              }`}
            >
              {lang === "id" ? "Registrasi Owner Pertama" : "Initial Owner Setup"}
            </button>
            <button
              type="button"
              onClick={() => setMode("login")}
              className={`rounded-lg py-2 font-bold transition-colors cursor-pointer ${
                mode === "login"
                  ? "bg-[#E11D48] text-white"
                  : "text-gray-400 hover:text-white"
              }`}
            >
              {lang === "id" ? "Masuk Owner" : "Owner Sign In"}
            </button>
          </div>
        )}

        {registrationOpen && mode === "register" ? (
          <form action={registerAction} className="space-y-4">
            <div className="rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/35 p-3.5 text-[11px] text-[#FDE68A] leading-relaxed">
              {lang === "id"
                ? "Belum ada akun owner terdaftar. Akun pertama yang dibuat menjadi satu-satunya Owner SHAA Productions dan registrasi langsung terkunci permanen di server."
                : "No owner account exists yet. The first account created becomes the sole SHAA Productions Owner and registration locks permanently on the server."}
            </div>

            {regState.error && (
              <div
                role="alert"
                className="rounded-xl bg-[#E11D48]/15 border border-[#E11D48]/45 p-3.5 text-xs text-rose-200 leading-relaxed"
              >
                {regState.message ??
                  (regState.error === "registration_locked"
                    ? lang === "id"
                      ? "Registrasi sudah terkunci permanen — akun owner sudah terdaftar."
                      : "Registration is permanently locked — an owner account already exists."
                    : lang === "id"
                      ? "Gagal mendaftarkan akun owner awal."
                      : "Failed to register initial owner account.")}
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="reg-email" className="block text-xs font-semibold text-gray-300">
                {lang === "id" ? "Email Owner *" : "Owner Email *"}
              </label>
              <input
                id="reg-email"
                name="email"
                type="email"
                required
                autoComplete="email"
                placeholder="owner@shaaproductions.studio"
                className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-4 py-3 text-sm text-white placeholder:text-gray-500 focus:outline-none focus:border-[#E11D48]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="reg-password" className="block text-xs font-semibold text-gray-300">
                {lang === "id" ? "Password Owner (min. 10 karakter) *" : "Owner Password (min 10 chars) *"}
              </label>
              <input
                id="reg-password"
                name="password"
                type="password"
                required
                minLength={10}
                autoComplete="new-password"
                className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-4 py-3 text-sm text-white placeholder:text-gray-500 focus:outline-none focus:border-[#E11D48]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="reg-display" className="block text-xs font-semibold text-gray-300">
                  {lang === "id" ? "Nama Tampilan" : "Display Name"}
                </label>
                <input
                  id="reg-display"
                  name="displayName"
                  type="text"
                  defaultValue="SHAA Studio Owner"
                  className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-[#E11D48]"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="reg-alias" className="block text-xs font-semibold text-gray-300">
                  {lang === "id" ? "Username Alias (Opsional)" : "Username Alias (Optional)"}
                </label>
                <input
                  id="reg-alias"
                  name="usernameAlias"
                  type="text"
                  placeholder="ShaaProduction"
                  className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2.5 text-xs text-white placeholder:text-gray-500 focus:outline-none focus:border-[#E11D48]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isRegistering || !supabaseConfigured}
              className="w-full mt-2 flex items-center justify-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 disabled:cursor-not-allowed px-4 py-3 text-sm font-bold text-white shadow-lg shadow-[#E11D48]/25 transition-all cursor-pointer"
            >
              <UserPlus className="h-4 w-4" />
              <span>
                {isRegistering
                  ? lang === "id"
                    ? "Mendaftarkan & Mengunci..."
                    : "Registering & Locking..."
                  : lang === "id"
                    ? "Buat Akun Owner Tunggal & Kunci Registrasi"
                    : "Create Sole Owner & Lock Registration"}
              </span>
            </button>
          </form>
        ) : (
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
        )}

        <div className="pt-4 border-t border-white/8 flex items-start gap-2.5 text-[11px] text-gray-400 leading-relaxed">
          <ShieldCheck className="h-4 w-4 text-[#F59E0B] shrink-0 mt-0.5" />
          <p>{dict.login.privateNotice}</p>
        </div>
      </div>
    </div>
  );
}
