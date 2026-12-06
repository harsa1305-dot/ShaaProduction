"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { UI_LANG_COOKIE } from "@/lib/i18n/types";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  bootstrapOwnerStudioData,
  requireOwnerSession,
} from "@/lib/supabase/studio-service";

const settingsFormSchema = z.object({
  uiLanguage: z.enum(["id", "en"]),
  defaultVideoLanguage: z.enum(["id", "en"]),
  defaultResolution: z.enum(["720p", "1080p"]),
  defaultAspectRatio: z.enum(["16:9", "9:16"]),
  defaultPresenterSlug: z.enum(["neoz", "vara", "yuji"]),
  renderWorkerMode: z.enum(["local", "cloud"]),
});

export interface SettingsActionResult {
  ok: boolean;
  message: string;
}

export async function updateStudioSettingsAction(
  _prev: SettingsActionResult | null,
  formData: FormData
): Promise<SettingsActionResult> {
  const owner = await requireOwnerSession();

  const parsed = settingsFormSchema.safeParse({
    uiLanguage: formData.get("uiLanguage"),
    defaultVideoLanguage: formData.get("defaultVideoLanguage"),
    defaultResolution: formData.get("defaultResolution"),
    defaultAspectRatio: formData.get("defaultAspectRatio"),
    defaultPresenterSlug: formData.get("defaultPresenterSlug"),
    renderWorkerMode: formData.get("renderWorkerMode"),
  });

  if (!parsed.success) {
    return { ok: false, message: "Invalid settings input." };
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return { ok: false, message: "Supabase client is not configured." };
  }

  const bootstrap = await bootstrapOwnerStudioData(owner);
  if (!bootstrap.ownerAllowed) {
    await supabase.auth.signOut();
    return {
      ok: false,
      message:
        bootstrap.errorCode === "owner_conflict"
          ? "Access denied: authenticated account is not the registered studio owner."
          : "Unable to verify studio owner profile. Settings update rejected.",
    };
  }

  // Update fast UI language cookie ONLY after owner verification succeeds
  // (strictly UI only; never alters project dialogue_language)
  const cookieStore = await cookies();
  cookieStore.set(UI_LANG_COOKIE, parsed.data.uiLanguage, {
    path: "/",
    httpOnly: false,
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 365,
  });

  const { error } = await supabase.from("user_settings").upsert(
    {
      user_id: owner.id,
      ui_language: parsed.data.uiLanguage,
      default_video_language: parsed.data.defaultVideoLanguage,
      default_resolution: parsed.data.defaultResolution,
      default_aspect_ratio: parsed.data.defaultAspectRatio,
      default_presenter_slug: parsed.data.defaultPresenterSlug,
      render_worker_mode: parsed.data.renderWorkerMode,
    },
    { onConflict: "user_id" }
  );

  if (error) {
    return {
      ok: false,
      message:
        parsed.data.uiLanguage === "en"
          ? "Failed to save studio settings to Supabase."
          : "Gagal menyimpan pengaturan studio ke Supabase.",
    };
  }

  revalidatePath("/", "layout");
  return {
    ok: true,
    message:
      parsed.data.uiLanguage === "en"
        ? "Studio settings saved successfully."
        : "Pengaturan studio berhasil disimpan.",
  };
}

const mascotSlugSchema = z.enum(["neoz", "vara", "yuji"]);
const ALLOWED_IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_MASCOT_BYTES = 10 * 1024 * 1024; // 10MB

export async function uploadMascotReferenceAction(
  _prev: SettingsActionResult | null,
  formData: FormData
): Promise<SettingsActionResult> {
  const owner = await requireOwnerSession();
  const slugParsed = mascotSlugSchema.safeParse(formData.get("slug"));
  const file = formData.get("file");

  if (!slugParsed.success) {
    return { ok: false, message: "Invalid mascot slug." };
  }

  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, message: "Please select an image file first." };
  }

  if (!ALLOWED_IMAGE_MIME.has(file.type)) {
    return { ok: false, message: "Only PNG, JPG, and WebP images are supported." };
  }

  if (file.size > MAX_MASCOT_BYTES) {
    return { ok: false, message: "Maximum file size is 10MB." };
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return { ok: false, message: "Supabase client is not configured." };
  }

  const bootstrap = await bootstrapOwnerStudioData(owner);
  if (!bootstrap.ownerAllowed) {
    await supabase.auth.signOut();
    return {
      ok: false,
      message:
        bootstrap.errorCode === "owner_conflict"
          ? "Access denied: authenticated account is not the registered studio owner."
          : "Unable to verify studio owner profile. Mascot upload rejected.",
    };
  }
  if (!bootstrap.migrated) {
    return {
      ok: false,
      message:
        "Phase 1 SQL migration must be executed in Supabase before locking mascot references.",
    };
  }

  const { data: mascotRow, error: charError } = await supabase
    .from("characters")
    .select("id")
    .eq("user_id", owner.id)
    .eq("slug", slugParsed.data)
    .eq("is_official_mascot", true)
    .single();

  if (charError || !mascotRow?.id) {
    return { ok: false, message: "Official mascot record not found in database." };
  }

  const ext =
    file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
  const storagePath = `${owner.id}/${slugParsed.data}/canonical-${Date.now()}.${ext}`;
  const buffer = Buffer.from(await file.arrayBuffer());

  const { error: uploadError } = await supabase.storage
    .from("mascots")
    .upload(storagePath, buffer, {
      contentType: file.type,
      upsert: true,
    });

  if (uploadError) {
    return {
      ok: false,
      message: `Storage upload failed: ${uploadError.message}`,
    };
  }

  // Demote previous primary references for this mascot
  await supabase
    .from("character_references")
    .update({ is_primary: false })
    .eq("user_id", owner.id)
    .eq("character_id", mascotRow.id);

  // Insert newly approved canonical reference
  const { error: refError } = await supabase.from("character_references").insert({
    user_id: owner.id,
    character_id: mascotRow.id,
    reference_type: "canonical_sheet",
    storage_bucket: "mascots",
    storage_path: storagePath,
    public_note: "Owner-approved canonical official mascot visual reference",
    is_primary: true,
    is_approved: true,
    version: 1,
  });

  if (refError) {
    return {
      ok: false,
      message: `Database reference record failed: ${refError.message}`,
    };
  }

  // Lock canonical identity on the mascot row
  await supabase
    .from("characters")
    .update({
      design_status: "approved",
      identity_locked: true,
      locked_at: new Date().toISOString(),
    })
    .eq("id", mascotRow.id)
    .eq("user_id", owner.id);

  revalidatePath("/settings");
  revalidatePath("/");

  return {
    ok: true,
    message: `${slugParsed.data.toUpperCase()} canonical reference uploaded & locked.`,
  };
}
