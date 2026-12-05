"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { bootstrapOwnerStudioData } from "@/lib/supabase/studio-service";
import { normalizeUiLanguage, UI_LANG_COOKIE, type UiLanguage } from "@/lib/i18n/types";

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(6),
  next: z.string().optional(),
});

export interface LoginActionState {
  error: "invalid_credentials" | "supabase_unconfigured" | "owner_mismatch" | null;
}

export async function signInOwnerAction(
  _prevState: LoginActionState,
  formData: FormData
): Promise<LoginActionState> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return { error: "supabase_unconfigured" };
  }

  const parsed = loginSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    next: formData.get("next") || undefined,
  });

  if (!parsed.success) {
    return { error: "invalid_credentials" };
  }

  const { data, error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  if (error || !data.user || !data.user.email) {
    return { error: "invalid_credentials" };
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
