import { cache } from "react";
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
 * Deduplicated per-request with React.cache() so layout + page share a single Auth round-trip.
 * Redirects to /login if unauthenticated.
 */
export const requireOwnerSession = cache(async (): Promise<OwnerProfile> => {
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
});

/**
 * Checks whether the current Supabase project has the Phase 1 tables and private Storage buckets.
 * Runs bucket & schema probes in parallel and deduplicates per-request via React.cache().
 * Uses server-only admin client purely for metadata health check (never leaks secrets).
 */
export const checkSupabaseInfrastructure = cache(
  async (): Promise<SupabaseInfraHealth> => {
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

    const [bucketOutcome, tableOutcome] = await Promise.all([
      Promise.resolve(admin.storage.listBuckets())
        .then((res) => ({ ok: true as const, res }))
        .catch((err: unknown) => ({ ok: false as const, err })),
      Promise.resolve(
        admin.from("user_settings").select("id", { head: true, count: "exact" })
      )
        .then((res) => ({ ok: true as const, res }))
        .catch((err: unknown) => ({ ok: false as const, err })),
    ]);

    let connected = false;
    let schemaMigrated = false;
    let existingBuckets: string[] = [];
    let diagnosticMessage: string | null = null;

    if (bucketOutcome.ok) {
      const { data: buckets, error: bucketError } = bucketOutcome.res;
      if (!bucketError && Array.isArray(buckets)) {
        connected = true;
        existingBuckets = buckets.map((b) => b.id);
      } else if (bucketError) {
        diagnosticMessage = sanitizeSecrets(bucketError.message);
      }
    } else {
      diagnosticMessage = sanitizeSecrets(
        bucketOutcome.err instanceof Error
          ? bucketOutcome.err.message
          : "Unable to reach Supabase Storage"
      );
    }

    if (tableOutcome.ok) {
      const { error: tableError } = tableOutcome.res;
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
    } else if (!diagnosticMessage) {
      diagnosticMessage = sanitizeSecrets(
        tableOutcome.err instanceof Error
          ? tableOutcome.err.message
          : "Unable to query Supabase database"
      );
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
);

export { requireVerifiedOwnerApi, type VerifiedOwnerApiResult } from "./owner-auth";

export interface OwnerBootstrapResult {
  migrated: boolean;
  ownerAllowed: boolean;
  errorCode: "supabase_unconfigured" | "owner_conflict" | "database_error" | null;
  errorMessage?: string;
}

function isPostgresUniqueViolation(err: { code?: unknown; message?: unknown }): boolean {
  const pgCode = typeof err.code === "string" ? err.code : "";
  const message = typeof err.message === "string" ? err.message : "";
  return (
    pgCode === "23505" ||
    /duplicate key|unique constraint|idx_users_single_owner/i.test(message)
  );
}

/**
 * Ensures the single studio owner exists in `public.users`, has `user_settings`,
 * and has the 3 official mascots (Neoz, Vara, Yuji) + baseline voice_profiles seeded.
 *
 * Security Guarantees:
 *   - Uses server-only admin client (`service_role`) exclusively for `public.users` writes
 *     (never uses the `authenticated` client to INSERT/UPSERT `public.users`).
 *   - Enforces single-owner isolation both in application logic and via PostgreSQL partial
 *     unique index `idx_users_single_owner` (treats PostgreSQL error `23505` strictly as
 *     `owner_conflict`, never as success).
 *   - Fails CLOSED on any database or configuration error (`ownerAllowed: false`).
 *   - Explicitly verifies every database operation result.
 */
export async function bootstrapOwnerStudioData(
  owner: OwnerProfile
): Promise<OwnerBootstrapResult> {
  const admin = createSupabaseAdminClient();
  if (!admin) {
    return {
      migrated: false,
      ownerAllowed: false,
      errorCode: "supabase_unconfigured",
      errorMessage: "Supabase server admin client is not configured.",
    };
  }

  // 1. Check registered owner state via server-only admin client (fail-closed on any DB error)
  const { data: existingOwners, error: ownerCheckError } = await admin
    .from("users")
    .select("id, role, is_active")
    .limit(5);

  if (ownerCheckError) {
    return {
      migrated: false,
      ownerAllowed: false,
      errorCode: "database_error",
      errorMessage: sanitizeSecrets(ownerCheckError.message),
    };
  }

  const registeredRows = existingOwners ?? [];

  if (registeredRows.length > 1) {
    return {
      migrated: true,
      ownerAllowed: false,
      errorCode: "owner_conflict",
      errorMessage: "Multiple owner rows detected in public.users.",
    };
  }

  if (registeredRows.length === 1) {
    const registered = registeredRows[0];
    if (
      registered.id !== owner.id ||
      registered.role !== "owner" ||
      registered.is_active === false
    ) {
      return {
        migrated: true,
        ownerAllowed: false,
        errorCode: "owner_conflict",
        errorMessage: "Authenticated account does not match the registered single owner.",
      };
    }

    // Verified owner re-login: update profile display fields strictly via service_role
    const { data: updatedOwner, error: updateOwnerError } = await admin
      .from("users")
      .update({
        email: owner.email,
        display_name: owner.displayName,
        is_active: true,
      })
      .eq("id", owner.id)
      .eq("role", "owner")
      .select("id, role")
      .single();

    if (
      updateOwnerError ||
      !updatedOwner ||
      updatedOwner.id !== owner.id ||
      updatedOwner.role !== "owner"
    ) {
      return {
        migrated: true,
        ownerAllowed: false,
        errorCode: "database_error",
        errorMessage: sanitizeSecrets(
          updateOwnerError?.message ?? "Failed to update registered owner profile."
        ),
      };
    }
  } else {
    // First-ever owner bootstrap: atomic INSERT via service_role guarded by idx_users_single_owner
    const { data: insertedOwner, error: insertOwnerError } = await admin
      .from("users")
      .insert({
        id: owner.id,
        email: owner.email,
        display_name: owner.displayName,
        role: "owner",
        is_active: true,
      })
      .select("id, role")
      .single();

    if (insertOwnerError) {
      if (isPostgresUniqueViolation(insertOwnerError)) {
        return {
          migrated: true,
          ownerAllowed: false,
          errorCode: "owner_conflict",
          errorMessage:
            "Single-owner constraint violation (PostgreSQL 23505): another owner was registered.",
        };
      }

      return {
        migrated: true,
        ownerAllowed: false,
        errorCode: "database_error",
        errorMessage: sanitizeSecrets(insertOwnerError.message),
      };
    }

    if (
      !insertedOwner ||
      insertedOwner.id !== owner.id ||
      insertedOwner.role !== "owner"
    ) {
      return {
        migrated: true,
        ownerAllowed: false,
        errorCode: "database_error",
        errorMessage: "Failed to verify newly provisioned owner profile.",
      };
    }
  }

  // 2. Ensure default user_settings row via service_role
  const { error: settingsError } = await admin
    .from("user_settings")
    .upsert(
      {
        user_id: owner.id,
      },
      { onConflict: "user_id", ignoreDuplicates: true }
    );

  if (settingsError) {
    return {
      migrated: true,
      ownerAllowed: false,
      errorCode: "database_error",
      errorMessage: sanitizeSecrets(settingsError.message),
    };
  }

  // 3. Seed canonical official mascots (Neoz, Vara, Yuji) if missing
  const { data: existingMascots, error: mascotsFetchError } = await admin
    .from("characters")
    .select("id, slug")
    .eq("user_id", owner.id)
    .eq("is_official_mascot", true);

  if (mascotsFetchError) {
    return {
      migrated: true,
      ownerAllowed: false,
      errorCode: "database_error",
      errorMessage: sanitizeSecrets(mascotsFetchError.message),
    };
  }

  const existingSlugs = new Set((existingMascots ?? []).map((m) => m.slug));

  for (const mascot of OFFICIAL_MASCOTS) {
    if (existingSlugs.has(mascot.slug)) continue;

    const { data: insertedChar, error: insertCharError } = await admin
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

    let mascotCharId: string | null = insertedChar?.id ?? null;

    if (insertCharError) {
      if (isPostgresUniqueViolation(insertCharError)) {
        const { data: existingChar, error: refetchCharError } = await admin
          .from("characters")
          .select("id")
          .eq("user_id", owner.id)
          .eq("slug", mascot.slug)
          .eq("is_official_mascot", true)
          .maybeSingle();

        if (refetchCharError || !existingChar?.id) {
          return {
            migrated: true,
            ownerAllowed: false,
            errorCode: "database_error",
            errorMessage: sanitizeSecrets(
              refetchCharError?.message ?? `Failed to load mascot '${mascot.slug}'.`
            ),
          };
        }
        mascotCharId = existingChar.id;
      } else {
        return {
          migrated: true,
          ownerAllowed: false,
          errorCode: "database_error",
          errorMessage: sanitizeSecrets(insertCharError.message),
        };
      }
    }

    if (!mascotCharId) {
      return {
        migrated: true,
        ownerAllowed: false,
        errorCode: "database_error",
        errorMessage: `Missing character ID after seeding mascot '${mascot.slug}'.`,
      };
    }

    // Seed baseline Voice Identity Bible in both ID and EN as DRAFT/UNLOCKED.
    // Phase 2 Rule: NEVER auto-lock or auto-approve main mascot Voice IDs;
    // the owner locks the final Kiosapi.id preset only after listening to live samples.
    const voiceRows = (["id", "en"] as const).map((language) => ({
      user_id: owner.id,
      character_id: mascotCharId,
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
    const { error: voiceProfileError } = await admin
      .from("voice_profiles")
      .upsert(voiceRows, {
        onConflict: "character_id,version,language",
        ignoreDuplicates: true,
      });

    if (voiceProfileError) {
      return {
        migrated: true,
        ownerAllowed: false,
        errorCode: "database_error",
        errorMessage: sanitizeSecrets(voiceProfileError.message),
      };
    }
  }

  return { migrated: true, ownerAllowed: true, errorCode: null };
}

/**
 * Fast per-request single-owner verification for StudioProtectedLayout.
 * Avoids running redundant UPDATE/UPSERT/seeding queries on every page navigation:
 *   - If the sole active owner already exists and matches `owner.id` -> 1 fast SELECT only.
 *   - If a different/multiple/inactive owner exists -> fail-closed `owner_conflict`.
 *   - If `public.users` is still empty -> delegates to full `bootstrapOwnerStudioData()`.
 */
export const verifyRegisteredOwnerOrBootstrap = cache(
  async (owner: OwnerProfile): Promise<OwnerBootstrapResult> => {
    const admin = createSupabaseAdminClient();
    if (!admin) {
      return {
        migrated: false,
        ownerAllowed: false,
        errorCode: "supabase_unconfigured",
        errorMessage: "Supabase server admin client is not configured.",
      };
    }

    const { data: existingOwners, error: ownerCheckError } = await admin
      .from("users")
      .select("id, role, is_active")
      .limit(2);

    if (ownerCheckError) {
      return {
        migrated: false,
        ownerAllowed: false,
        errorCode: "database_error",
        errorMessage: sanitizeSecrets(ownerCheckError.message),
      };
    }

    const rows = existingOwners ?? [];
    if (rows.length === 0) {
      return bootstrapOwnerStudioData(owner);
    }

    if (
      rows.length > 1 ||
      rows[0].id !== owner.id ||
      rows[0].role !== "owner" ||
      rows[0].is_active === false
    ) {
      return {
        migrated: true,
        ownerAllowed: false,
        errorCode: "owner_conflict",
        errorMessage: "Authenticated account does not match the registered single owner.",
      };
    }

    return { migrated: true, ownerAllowed: true, errorCode: null };
  }
);

export const getOwnerStudioSettings = cache(
  async (ownerId: string): Promise<StudioSettingsRecord> => {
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
);

export interface OwnerCostRecordRow {
  provider: string;
  category: string;
  record_type: string;
  currency: string;
  total_cost_usd: number | string | null;
  total_cost_idr: number | string | null;
  units: number | string | null;
}

/**
 * Per-request deduplicated loader for the owner's `cost_records` ledger using the
 * authenticated RLS client (`React.cache()` — strictly single-request, zero cross-request sharing).
 * Prevents `/usage` (3× → 1×) and `/settings` (2× → 1×) from querying `cost_records` repeatedly.
 */
export const loadOwnerCostRecords = cache(
  async (ownerId: string): Promise<OwnerCostRecordRow[]> => {
    const supabase = await createSupabaseServerClient();
    if (!supabase) return [];

    const { data, error } = await supabase
      .from("cost_records")
      .select(
        "provider, category, record_type, currency, total_cost_usd, total_cost_idr, units"
      )
      .eq("user_id", ownerId)
      .limit(2000);

    if (error || !Array.isArray(data)) return [];
    return data as OwnerCostRecordRow[];
  }
);

export const getOfficialMascotsWithReferences = cache(
  async (ownerId: string): Promise<MascotWithReference[]> => {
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
            .select(
              "character_id, storage_bucket, storage_path, is_primary, is_approved, created_at"
            )
            .in("character_id", charIds)
            .order("created_at", { ascending: false })
        : { data: [] };

    const primaryRefBySlug = new Map<
      MascotSlug,
      {
        dbChar: (typeof chars)[number] | undefined;
        primaryRef: NonNullable<typeof refs>[number] | undefined;
      }
    >();
    const pathsByBucket = new Map<string, string[]>();

    for (const spec of OFFICIAL_MASCOTS) {
      const dbChar = chars.find((c) => c.slug === spec.slug);
      const primaryRef = (refs ?? []).find(
        (r) => r.character_id === dbChar?.id && (r.is_primary || r.is_approved)
      );
      primaryRefBySlug.set(spec.slug, { dbChar, primaryRef });

      if (primaryRef?.storage_path) {
        const bucket = primaryRef.storage_bucket || "mascots";
        const list = pathsByBucket.get(bucket) ?? [];
        if (!list.includes(primaryRef.storage_path)) {
          list.push(primaryRef.storage_path);
        }
        pathsByBucket.set(bucket, list);
      }
    }

    // Batch signed URL generation (1 HTTP call per bucket instead of N serial/separate calls)
    const signedUrlByKey = new Map<string, string | null>();
    await Promise.all(
      Array.from(pathsByBucket.entries()).map(async ([bucket, paths]) => {
        const bucketClient = supabase.storage.from(bucket);
        if (typeof bucketClient.createSignedUrls === "function" && paths.length > 1) {
          const { data: signedBatch } = await bucketClient.createSignedUrls(paths, 3600);
          if (Array.isArray(signedBatch)) {
            for (const entry of signedBatch) {
              if (entry?.path) {
                signedUrlByKey.set(`${bucket}:${entry.path}`, entry.signedUrl ?? null);
              }
            }
            return;
          }
        }

        await Promise.all(
          paths.map(async (storagePath) => {
            const { data: signed } = await bucketClient.createSignedUrl(storagePath, 3600);
            signedUrlByKey.set(`${bucket}:${storagePath}`, signed?.signedUrl ?? null);
          })
        );
      })
    );

    return OFFICIAL_MASCOTS.map((spec) => {
      const pair = primaryRefBySlug.get(spec.slug);
      const dbChar = pair?.dbChar;
      const primaryRef = pair?.primaryRef;
      const bucket = primaryRef?.storage_bucket || "mascots";
      const signedUrl = primaryRef?.storage_path
        ? (signedUrlByKey.get(`${bucket}:${primaryRef.storage_path}`) ?? null)
        : null;

      return {
        slug: spec.slug,
        characterId: dbChar?.id ?? null,
        identityLocked: Boolean(dbChar?.identity_locked && primaryRef),
        referenceSignedUrl: signedUrl,
        referencePath: primaryRef?.storage_path ?? null,
        referenceUpdatedAt: primaryRef?.created_at ?? dbChar?.locked_at ?? null,
      };
    });
  }
);

export async function getStudioDashboardSummary(
  ownerId: string,
  options?: { includeCostTotal?: boolean }
): Promise<StudioDashboardSummary> {
  const includeCostTotal = options?.includeCostTotal !== false;
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    const infra = await checkSupabaseInfrastructure();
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

  const [infra, seriesRes, projectsRes, mascotsRes, costRows] = await Promise.all([
    checkSupabaseInfrastructure(),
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
    includeCostTotal ? loadOwnerCostRecords(ownerId) : Promise.resolve([]),
  ]);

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

  const activeSeries = seriesRes.data;
  const totalSpentUsd = costRows.reduce((sum, row) => {
    if (row.record_type !== "actual" && row.record_type !== "refund") return sum;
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
