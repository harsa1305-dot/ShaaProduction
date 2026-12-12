"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  registerInitialOwnerAccount,
  resolveOwnerLoginEmail,
} from "@/lib/supabase/owner-auth";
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

export interface RegisterOwnerActionState {
  error:
    | "registration_locked"
    | "validation_error"
    | "supabase_unconfigured"
    | "database_error"
    | "rate_limited"
    | null;
  message?: string;
}

const registerOwnerSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(10).max(128),
  displayName: z.string().trim().min(2).max(80).optional(),
  usernameAlias: z.string().trim().max(64).optional(),
});

/**
 * First-time single-owner registration Server Action (Addendum #1).
 * Permanently rejects all calls once any owner exists in `public.users`.
 */
export async function registerInitialOwnerAction(
  _prevState: RegisterOwnerActionState,
  formData: FormData
): Promise<RegisterOwnerActionState> {
  const rate = checkApiRouteRateLimit("owner-register:initial", STUDIO_RATE_LIMITS.ownerLogin);
  if (!rate.allowed) {
    return { error: "rate_limited" };
  }

  const parsed = registerOwnerSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    displayName: formData.get("displayName") || undefined,
    usernameAlias: formData.get("usernameAlias") || undefined,
  });
  if (!parsed.success) {
    return {
      error: "validation_error",
      message: parsed.error.issues.map((i) => i.message).join("; "),
    };
  }

  const created = await registerInitialOwnerAccount(parsed.data);
  if (!created.ok) {
    if (created.code === "OWNER_REGISTRATION_LOCKED") {
      return { error: "registration_locked", message: created.message };
    }
    if (created.code === "SUPABASE_UNCONFIGURED") {
      return { error: "supabase_unconfigured", message: created.message };
    }
    if (created.code === "VALIDATION_ERROR") {
      return { error: "validation_error", message: created.message };
    }
    return { error: "database_error", message: created.message };
  }

  const supabase = await createSupabaseServerClient();
  if (supabase) {
    await supabase.auth.signInWithPassword({
      email: created.email,
      password: parsed.data.password,
    });
    await bootstrapOwnerStudioData({
      id: created.ownerId,
      email: created.email,
      displayName: created.displayName,
    });
  }

  redirect("/");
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
