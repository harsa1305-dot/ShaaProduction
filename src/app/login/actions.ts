"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { resolveOwnerLoginEmail } from "@/lib/supabase/owner-auth";
import { bootstrapOwnerStudioData } from "@/lib/supabase/studio-service";
import { normalizeUiLanguage, UI_LANG_COOKIE, type UiLanguage } from "@/lib/i18n/types";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";

const loginSchema = z.object({
  identifier: z.string().trim().min(3).max(254),
  password: z.string().min(6),
  next: z.string().optional(),
});

export interface LoginActionState {
  error:
    | "invalid_credentials"
    | "supabase_unconfigured"
    | "owner_mismatch"
    | "bootstrap_failed"
    | "rate_limited"
    | null;
}

export async function signInOwnerAction(
  _prevState: LoginActionState,
  formData: FormData
): Promise<LoginActionState> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return { error: "supabase_unconfigured" };
  }

  const rawIdentifier = formData.get("identifier") ?? formData.get("email");
  const parsed = loginSchema.safeParse({
    identifier: rawIdentifier,
    password: formData.get("password"),
    next: formData.get("next") || undefined,
  });

  if (!parsed.success) {
    return { error: "invalid_credentials" };
  }

  const loginRate = checkApiRouteRateLimit(
    `owner-login:${parsed.data.identifier}`,
    STUDIO_RATE_LIMITS.ownerLogin
  );
  if (!loginRate.allowed) {
    return { error: "rate_limited" };
  }

  const resolved = await resolveOwnerLoginEmail(parsed.data.identifier);
  if (!resolved.ok) {
    if (resolved.reason === "supabase_unconfigured") {
      return { error: "supabase_unconfigured" };
    }
    if (resolved.reason === "owner_conflict") {
      return { error: "owner_mismatch" };
    }
    if (resolved.reason === "database_error") {
      return { error: "bootstrap_failed" };
    }
    return { error: "invalid_credentials" };
  }

  const { data, error } = await supabase.auth.signInWithPassword({
    email: resolved.email,
    password: parsed.data.password,
  });

  if (error || !data.user || !data.user.email) {
    return { error: "invalid_credentials" };
  }

  if (
    resolved.resolvedFromAlias &&
    resolved.expectedAuthUserId &&
    data.user.id !== resolved.expectedAuthUserId
  ) {
    await supabase.auth.signOut();
    return { error: "owner_mismatch" };
  }

  const bootstrap = await bootstrapOwnerStudioData({
    id: data.user.id,
    email: data.user.email,
    displayName:
      typeof data.user.user_metadata?.display_name === "string" &&
      data.user.user_metadata.display_name.trim().length > 0
        ? data.user.user_metadata.display_name.trim()
        : "SHAA Studio Owner",
  });

  if (!bootstrap.ownerAllowed) {
    await supabase.auth.signOut();
    if (bootstrap.errorCode === "supabase_unconfigured") {
      return { error: "supabase_unconfigured" };
    }
    if (bootstrap.errorCode === "database_error") {
      return { error: "bootstrap_failed" };
    }
    return { error: "owner_mismatch" };
  }

  const nextPath =
    parsed.data.next &&
    parsed.data.next.startsWith("/") &&
    !parsed.data.next.startsWith("//") &&
    !parsed.data.next.startsWith("/login")
      ? parsed.data.next
      : "/";

  redirect(nextPath);
}

export async function signOutOwnerAction(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  if (supabase) {
    await supabase.auth.signOut();
  }
  redirect("/login");
}

export async function setPreAuthUiLanguageAction(langInput: string): Promise<void> {
  const lang: UiLanguage = normalizeUiLanguage(langInput);
  const cookieStore = await cookies();
  cookieStore.set(UI_LANG_COOKIE, lang, {
    path: "/",
    httpOnly: false,
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 365,
  });
}
