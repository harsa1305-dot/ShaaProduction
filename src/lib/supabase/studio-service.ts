import { redirect } from "next/navigation";
import { OFFICIAL_MASCOTS, type MascotSlug } from "@/lib/mascots/official-mascots";
import { sanitizeSecrets } from "@/lib/env";
import { createSupabaseAdminClient, createSupabaseServerClient } from "./server";
import type { UiLanguage } from "@/lib/i18n/types";

export const EXPECTED_STORAGE_BUCKETS = [
  "mascots",
  "references",
  "clips",
  "audio",
  "subtitles",
  "exports",
] as const;

export interface OwnerProfile {
  id: string;
  email: string;
  displayName: string;
}

export interface StudioSettingsRecord {
  uiLanguage: UiLanguage;
  defaultVideoLanguage: "id" | "en";
  defaultResolution: "720p" | "1080p";
  defaultAspectRatio: "16:9" | "9:16";
  defaultPresenterSlug: MascotSlug;
  renderWorkerMode: "local" | "cloud";
}

export interface MascotWithReference {
  slug: MascotSlug;
  characterId: string | null;
  identityLocked: boolean;
  referenceSignedUrl: string | null;
  referencePath: string | null;
  referenceUpdatedAt: string | null;
}

export interface SupabaseInfraHealth {
  connected: boolean;
  schemaMigrated: boolean;
  storageReady: boolean;
  existingBuckets: string[];
  missingBuckets: string[];
  diagnosticMessage: string | null;
}

export interface StudioDashboardSummary {
  activeSeriesTitle: string | null;
  activeSeriesPlatform: string | null;
  activeSeriesProgress: string | null;
  activeProjectsCount: number;
  lockedMascotsCount: number;
  totalSpentUsd: number;
  infra: SupabaseInfraHealth;
}

const DEFAULT_STUDIO_SETTINGS: StudioSettingsRecord = {
  uiLanguage: "id",
  defaultVideoLanguage: "id",
  defaultResolution: "1080p",
  defaultAspectRatio: "16:9",
  defaultPresenterSlug: "neoz",
  renderWorkerMode: "local",
};

/**
 * Strictly validates the currently authenticated studio owner via Supabase Auth getUser().
 * Redirects to /login if unauthenticated.
 */
export async function requireOwnerSession(): Promise<OwnerProfile> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    redirect("/login");
  }

  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user || !data.user.email) {
    redirect("/login");
  }

  return {
    id: data.user.id,
    email: data.user.email,
    displayName:
      typeof data.user.user_metadata?.display_name === "string" &&
      data.user.user_metadata.display_name.trim().length > 0
        ? data.user.user_metadata.display_name.trim()
        : "SHAA Studio Owner",
  };
}

/**
 * Checks whether the current Supabase project has the Phase 1 tables and private Storage buckets.
 * Uses server-only admin client purely for metadata health check (never leaks secrets).
 */
export async function checkSupabaseInfrastructure(): Promise<SupabaseInfraHealth> {
  const admin = createSupabaseAdminClient();
  if (!admin) {
    return {
      connected: false,
      schemaMigrated: false,
      storageReady: false,
      existingBuckets: [],
      missingBuckets: [...EXPECTED_STORAGE_BUCKETS],
      diagnosticMessage: "SUPABASE_URL or SUPABASE_SECRET_KEY is not configured.",
    };
  }

  let connected = false;
  let schemaMigrated = false;
  let existingBuckets: string[] = [];
  let diagnosticMessage: string | null = null;

  try {
    const { data: buckets, error: bucketError } = await admin.storage.listBuckets();
    if (!bucketError && Array.isArray(buckets)) {
      connected = true;
      existingBuckets = buckets.map((b) => b.id);
    } else if (bucketError) {
      diagnosticMessage = sanitizeSecrets(bucketError.message);
    }
  } catch (err) {
    diagnosticMessage = sanitizeSecrets(
      err instanceof Error ? err.message : "Unable to reach Supabase Storage"
    );
  }

  try {
    // Lightweight probe against core Phase 1 tables
    const { error: tableError } = await admin
      .from("user_settings")
      .select("id", { head: true, count: "exact" });

    if (!tableError) {
      connected = true;
      schemaMigrated = true;
    } else {
      connected = true;
      schemaMigrated = false;
      if (!diagnosticMessage) {
        diagnosticMessage = sanitizeSecrets(tableError.message);
      }
    }
  } catch (err) {
    if (!diagnosticMessage) {
      diagnosticMessage = sanitizeSecrets(
        err instanceof Error ? err.message : "Unable to query Supabase database"
      );
    }
  }

  const missingBuckets = EXPECTED_STORAGE_BUCKETS.filter(
    (expected) => !existingBuckets.includes(expected)
  );

  return {
    connected,
    schemaMigrated,
    storageReady: missingBuckets.length === 0,
    existingBuckets,
    missingBuckets,
    diagnosticMessage,
  };
}

/**
 * Ensures the single studio owner exists in `public.users`, has `user_settings`,
 * and has the 3 official mascots (Neoz, Vara, Yuji) + baseline voice_profiles seeded.
 * Safe no-op if Phase 1 SQL migration has not been applied yet.
 */
export async function bootstrapOwnerStudioData(owner: OwnerProfile): Promise<{
  migrated: boolean;
  ownerAllowed: boolean;
}> {
  const supabase = await createSupabaseServerClient();
  const admin = createSupabaseAdminClient();
  if (!supabase || !admin) {
    return { migrated: false, ownerAllowed: true };
  }

  // Enforce single-owner isolation using server-only admin check
  const { data: existingOwners, error: ownerCheckError } = await admin
    .from("users")
    .select("id")
    .limit(2);

  if (ownerCheckError) {
    // Migration likely not applied yet
    return { migrated: false, ownerAllowed: true };
  }

  if (existingOwners && existingOwners.length > 0) {
    const isRegisteredOwner = existingOwners.some((row) => row.id === owner.id);
    if (!isRegisteredOwner) {
      return { migrated: true, ownerAllowed: false };
    }
  }

  // Upsert owner row via RLS-scoped authenticated client
  await supabase.from("users").upsert(
    {
      id: owner.id,
      email: owner.email,
      display_name: owner.displayName,
      role: "owner",
      is_active: true,
    },
    { onConflict: "id" }
  );

  // Ensure default user_settings row
  await supabase.from("user_settings").upsert(
    {
      user_id: owner.id,
    },
    { onConflict: "user_id", ignoreDuplicates: true }
  );

  // Seed canonical official mascots (Neoz, Vara, Yuji) if missing
  const { data: existingMascots } = await supabase
    .from("characters")
    .select("id, slug")
    .eq("user_id", owner.id)
    .eq("is_official_mascot", true);

  const existingSlugs = new Set((existingMascots ?? []).map((m) => m.slug));

  for (const mascot of OFFICIAL_MASCOTS) {
    if (existingSlugs.has(mascot.slug)) continue;

    const { data: insertedChar } = await supabase
      .from("characters")
      .insert({
        user_id: owner.id,
        series_id: null,
        slug: mascot.slug,
        name: mascot.name,
        is_official_mascot: true,
        role: "mascot",
        description: mascot.description.id,
        face_spec: mascot.visual.face,
        hair_spec: mascot.visual.hair,
        eye_spec: mascot.visual.eyes,
        body_proportions: mascot.visual.bodyProportions,
        outfit_spec: mascot.visual.outfit,
        accessories_spec: mascot.visual.accessories,
        personality_spec: mascot.personality.id.join(", "),
        accent_color: mascot.accentHex,
        design_status: "approved",
        identity_locked: false,
      })
      .select("id")
      .single();

    if (insertedChar?.id) {
      // Seed baseline Voice Identity Bible in both ID and EN as DRAFT/UNLOCKED.
      // Phase 2 Rule: NEVER auto-lock or auto-approve main mascot Voice IDs;
      // the owner locks the final Kiosapi.id preset only after listening to live samples.
      const voiceRows = (["id", "en"] as const).map((language) => ({
        user_id: owner.id,
        character_id: insertedChar.id,
        version: 1,
        is_locked: false,
        provider: "minimax_speech",
        provider_voice_id: null,
        language,
        pitch: mascot.voiceBaseline.pitch,
        timbre: mascot.voiceBaseline.timbre,
        resonance: mascot.voiceBaseline.resonance,
        articulation: mascot.voiceBaseline.articulation,
        tempo: mascot.voiceBaseline.tempo,
        intonation: mascot.voiceBaseline.intonation,
        characteristics: mascot.voiceBaseline.characteristics,
        laugh_style: mascot.voiceBaseline.laughStyle,
        cry_style: mascot.voiceBaseline.cryStyle,
        shout_style: mascot.voiceBaseline.shoutStyle,
        whisper_style: mascot.voiceBaseline.whisperStyle,
        approved_at: null,
      }));

      // Writes to voice_profiles use server-only service_role (admin) because
      // authenticated clients are strictly read-only (SELECT) on voice_profiles.
      await admin
        .from("voice_profiles")
        .upsert(voiceRows, { onConflict: "character_id,version,language", ignoreDuplicates: true });
    }
  }

  return { migrated: true, ownerAllowed: true };
}

export async function getOwnerStudioSettings(
  ownerId: string
): Promise<StudioSettingsRecord> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return DEFAULT_STUDIO_SETTINGS;

  const { data, error } = await supabase
    .from("user_settings")
    .select(
      "ui_language, default_video_language, default_resolution, default_aspect_ratio, default_presenter_slug, render_worker_mode"
    )
    .eq("user_id", ownerId)
    .maybeSingle();

  if (error || !data) return DEFAULT_STUDIO_SETTINGS;

  return {
    uiLanguage: data.ui_language === "en" ? "en" : "id",
    defaultVideoLanguage: data.default_video_language === "en" ? "en" : "id",
    defaultResolution: data.default_resolution === "720p" ? "720p" : "1080p",
    defaultAspectRatio: data.default_aspect_ratio === "9:16" ? "9:16" : "16:9",
    defaultPresenterSlug:
      data.default_presenter_slug === "vara" || data.default_presenter_slug === "yuji"
        ? data.default_presenter_slug
        : "neoz",
    renderWorkerMode: data.render_worker_mode === "cloud" ? "cloud" : "local",
  };
}

export async function getOfficialMascotsWithReferences(
  ownerId: string
): Promise<MascotWithReference[]> {
  const fallback: MascotWithReference[] = OFFICIAL_MASCOTS.map((m) => ({
    slug: m.slug,
    characterId: null,
    identityLocked: false,
    referenceSignedUrl: null,
    referencePath: null,
    referenceUpdatedAt: null,
  }));

  const supabase = await createSupabaseServerClient();
  if (!supabase) return fallback;

  const { data: chars, error: charError } = await supabase
    .from("characters")
    .select("id, slug, identity_locked, locked_at")
    .eq("user_id", ownerId)
    .eq("is_official_mascot", true);

  if (charError || !chars) return fallback;

  const charIds = chars.map((c) => c.id);
  const { data: refs } =
    charIds.length > 0
      ? await supabase
          .from("character_references")
          .select("character_id, storage_bucket, storage_path, is_primary, is_approved, created_at")
          .in("character_id", charIds)
          .order("created_at", { ascending: false })
      : { data: [] };

  const results: MascotWithReference[] = [];

  for (const spec of OFFICIAL_MASCOTS) {
    const dbChar = chars.find((c) => c.slug === spec.slug);
    const primaryRef = (refs ?? []).find(
      (r) => r.character_id === dbChar?.id && (r.is_primary || r.is_approved)
    );

    let signedUrl: string | null = null;
    if (primaryRef?.storage_path) {
      const { data: signed } = await supabase.storage
        .from(primaryRef.storage_bucket || "mascots")
        .createSignedUrl(primaryRef.storage_path, 3600);
      signedUrl = signed?.signedUrl ?? null;
    }

    results.push({
      slug: spec.slug,
      characterId: dbChar?.id ?? null,
      identityLocked: Boolean(dbChar?.identity_locked && primaryRef),
      referenceSignedUrl: signedUrl,
      referencePath: primaryRef?.storage_path ?? null,
      referenceUpdatedAt: primaryRef?.created_at ?? dbChar?.locked_at ?? null,
    });
  }

  return results;
}

export async function getStudioDashboardSummary(
  ownerId: string
): Promise<StudioDashboardSummary> {
  const infra = await checkSupabaseInfrastructure();
  if (!infra.schemaMigrated) {
    return {
      activeSeriesTitle: null,
      activeSeriesPlatform: null,
      activeSeriesProgress: null,
      activeProjectsCount: 0,
      lockedMascotsCount: 0,
      totalSpentUsd: 0,
      infra,
    };
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return {
      activeSeriesTitle: null,
      activeSeriesPlatform: null,
      activeSeriesProgress: null,
      activeProjectsCount: 0,
      lockedMascotsCount: 0,
      totalSpentUsd: 0,
      infra,
    };
  }

  const [seriesRes, projectsRes, mascotsRes, costRes] = await Promise.all([
    supabase
      .from("series")
      .select("title, platform, completed_episodes, target_episodes")
      .eq("user_id", ownerId)
      .eq("status", "active")
      .maybeSingle(),
    supabase
      .from("projects")
      .select("id", { head: true, count: "exact" })
      .eq("user_id", ownerId)
      .not("stage", "in", '("completed","failed")'),
    supabase
      .from("characters")
      .select("id", { head: true, count: "exact" })
      .eq("user_id", ownerId)
      .eq("is_official_mascot", true)
      .eq("identity_locked", true),
    supabase
      .from("cost_records")
      .select("total_cost_usd, record_type")
      .eq("user_id", ownerId)
      .in("record_type", ["actual", "refund"]),
  ]);

  const activeSeries = seriesRes.data;
  const totalSpentUsd = (costRes.data ?? []).reduce((sum, row) => {
    const val = Number(row.total_cost_usd ?? 0);
    return row.record_type === "refund" ? sum - val : sum + val;
  }, 0);

  return {
    activeSeriesTitle: activeSeries?.title ?? null,
    activeSeriesPlatform: activeSeries?.platform ?? null,
    activeSeriesProgress: activeSeries
      ? `${activeSeries.completed_episodes}/${activeSeries.target_episodes}`
      : null,
    activeProjectsCount: projectsRes.count ?? 0,
    lockedMascotsCount: mascotsRes.count ?? 0,
    totalSpentUsd: Math.max(0, totalSpentUsd),
    infra,
  };
}
