import { cache } from "react";
import { redirect } from "next/navigation";
import { OFFICIAL_MASCOTS, type MascotSlug } from "@/lib/mascots/official-mascots";
import { sanitizeSecrets } from "@/lib/env";
import { createSupabaseAdminClient, createSupabaseServerClient } from "./server";
import {
  evaluateProjectLifecycle,
  type LifecycleEpisodeInput,
  type LifecycleRunInput,
} from "@/lib/studio/project-lifecycle";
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
  completedProjectsCount: number;
  finalVideosCount: number;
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

export const COST_LEDGER_DEFAULT_PAGE_SIZE = 1000;
export const COST_LEDGER_DEFAULT_MAX_PAGES = 100;

export interface OwnerCostRecordRow {
  id?: string;
  provider: string;
  category: string;
  record_type: string;
  currency: string;
  total_cost_usd: number | string | null;
  total_cost_idr: number | string | null;
  units: number | string | null;
  created_at?: string;
}

export interface OwnerCostLedgerFilter {
  provider?: string;
  category?: string;
  recordTypes?: readonly ("estimate" | "actual" | "refund")[];
  currency?: "USD" | "IDR";
}

export interface OwnerCostRecordsPaginationOptions {
  filter?: OwnerCostLedgerFilter;
  pageSize?: number;
  maxPages?: number;
}

export interface OwnerCostRecordsPageResult {
  rows: OwnerCostRecordRow[];
  loadedRowCount: number;
  totalRowCount: number | null;
  isTruncated: boolean;
  isComplete: boolean;
  pagesFetched: number;
  deduplicatedCount: number;
  queryError: string | null;
}

export interface OwnerCostLedgerBucket {
  provider: string;
  category: string;
  recordType: "estimate" | "actual" | "refund";
  currency: "USD" | "IDR";
  rowCount: number;
  validUsdRowCount: number;
  totalCostUsd: number;
  totalCostIdr: number;
  totalUnits: number;
  totalRoundedPositiveUnits: number;
}

export type CostLedgerDataSource = "rpc_aggregate" | "paginated_scan" | "unavailable";

export interface CostLedgerCompletenessMeta {
  loadedRowCount: number;
  totalRowCount: number | null;
  isTruncated: boolean;
  isComplete: boolean;
  source: CostLedgerDataSource;
}

export interface OwnerCostLedgerSummary extends CostLedgerCompletenessMeta {
  buckets: OwnerCostLedgerBucket[];
  pagesFetched: number;
  deduplicatedCount: number;
  queryError: string | null;
}

export interface UsdActualCategoryTotals extends CostLedgerCompletenessMeta {
  video: number;
  voice: number;
  music: number;
  sfx: number;
  processing: number;
  total: number;
}

const USD_SCALE = 1_000_000;
const IDR_SCALE = 100;
const UNITS_SCALE = 10_000;

function toFiniteNumber(val: unknown, fallback = 0): number {
  if (val === null || val === undefined || val === "") return fallback;
  const n = typeof val === "number" ? val : Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function toMicroUsd(val: unknown): number {
  return Math.round(toFiniteNumber(val, 0) * USD_SCALE);
}

function toIdrCents(val: unknown): number {
  return Math.round(toFiniteNumber(val, 0) * IDR_SCALE);
}

function fromMicroUsd(micro: number): number {
  return Math.round(micro) / USD_SCALE;
}

function fromIdrCents(cents: number): number {
  return Math.round(cents) / IDR_SCALE;
}

function isMissingRpcError(err: { code?: unknown; message?: unknown } | null): boolean {
  if (!err) return false;
  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  return (
    code === "42883" ||
    code === "PGRST202" ||
    /could not find the function|function .* does not exist/i.test(msg)
  );
}

/**
 * Pure aggregator converting raw `cost_records` rows into exact grouped buckets
 * using integer-scaled micro-USD (`1e6`) and IDR cents (`1e2`) arithmetic so summing
 * thousands of rows never introduces floating-point drift.
 */
export function aggregateCostRecordRowsToBuckets(
  rows: readonly OwnerCostRecordRow[]
): OwnerCostLedgerBucket[] {
  const map = new Map<
    string,
    {
      provider: string;
      category: string;
      recordType: "estimate" | "actual" | "refund";
      currency: "USD" | "IDR";
      rowCount: number;
      validUsdRowCount: number;
      usdMicro: number;
      idrCents: number;
      unitsScaled: number;
      roundedPositiveUnits: number;
    }
  >();

  for (const row of rows) {
    const provider = String(row.provider ?? "").trim() || "unknown";
    const category = String(row.category ?? "").trim() || "processing";
    const recordType: "estimate" | "actual" | "refund" =
      row.record_type === "estimate" || row.record_type === "refund"
        ? row.record_type
        : "actual";
    const currency: "USD" | "IDR" = row.currency === "IDR" ? "IDR" : "USD";
    const key = `${provider}|${category}|${recordType}|${currency}`;

    let acc = map.get(key);
    if (!acc) {
      acc = {
        provider,
        category,
        recordType,
        currency,
        rowCount: 0,
        validUsdRowCount: 0,
        usdMicro: 0,
        idrCents: 0,
        unitsScaled: 0,
        roundedPositiveUnits: 0,
      };
      map.set(key, acc);
    }

    acc.rowCount += 1;
    const rawUsd = toFiniteNumber(row.total_cost_usd, Number.NaN);
    if (Number.isFinite(rawUsd) && rawUsd >= 0) {
      acc.validUsdRowCount += 1;
      acc.usdMicro += Math.round(rawUsd * USD_SCALE);
    }

    const rawIdr = toFiniteNumber(row.total_cost_idr, Number.NaN);
    if (Number.isFinite(rawIdr) && rawIdr >= 0) {
      acc.idrCents += Math.round(rawIdr * IDR_SCALE);
    }

    const rawUnits = toFiniteNumber(row.units, 0);
    acc.unitsScaled += Math.round(rawUnits * UNITS_SCALE);
    if (rawUnits > 0) {
      acc.roundedPositiveUnits += Math.round(rawUnits);
    }
  }

  return Array.from(map.values()).map((acc) => ({
    provider: acc.provider,
    category: acc.category,
    recordType: acc.recordType,
    currency: acc.currency,
    rowCount: acc.rowCount,
    validUsdRowCount: acc.validUsdRowCount,
    totalCostUsd: fromMicroUsd(acc.usdMicro),
    totalCostIdr: fromIdrCents(acc.idrCents),
    totalUnits: Math.round(acc.unitsScaled) / UNITS_SCALE,
    totalRoundedPositiveUnits: acc.roundedPositiveUnits,
  }));
}

/**
 * Computes exact USD `actual` (minus `refund`) totals by category from an
 * `OwnerCostLedgerSummary` while propagating `loadedRowCount`, `totalRowCount`,
 * `isTruncated`, and `isComplete` so UI never presents partial sums as lifetime totals.
 */
export function summarizeUsdActualCostsByCategory(
  summary: OwnerCostLedgerSummary
): UsdActualCategoryTotals {
  let videoMicro = 0;
  let voiceMicro = 0;
  let musicMicro = 0;
  let sfxMicro = 0;
  let processingMicro = 0;
  let totalMicro = 0;

  for (const bucket of summary.buckets) {
    if (bucket.currency !== "USD") continue;
    if (bucket.recordType !== "actual" && bucket.recordType !== "refund") continue;
    const sign = bucket.recordType === "refund" ? -1 : 1;
    const delta = toMicroUsd(bucket.totalCostUsd) * sign;

    switch (bucket.category) {
      case "video_generation":
        videoMicro += delta;
        break;
      case "voice_generation":
        voiceMicro += delta;
        break;
      case "music":
        musicMicro += delta;
        break;
      case "sfx":
        sfxMicro += delta;
        break;
      default:
        processingMicro += delta;
        break;
    }
    totalMicro += delta;
  }

  return {
    video: Math.max(0, fromMicroUsd(videoMicro)),
    voice: Math.max(0, fromMicroUsd(voiceMicro)),
    music: Math.max(0, fromMicroUsd(musicMicro)),
    sfx: Math.max(0, fromMicroUsd(sfxMicro)),
    processing: Math.max(0, fromMicroUsd(processingMicro)),
    total: Math.max(0, fromMicroUsd(totalMicro)),
    loadedRowCount: summary.loadedRowCount,
    totalRowCount: summary.totalRowCount,
    isTruncated: summary.isTruncated,
    isComplete: summary.isComplete,
    source: summary.source,
  };
}

/**
 * Deterministic, DB-filtered, deduplicated paginator for `public.cost_records`.
 * - Applies `user_id` and all optional predicates (`provider`, `category`, `record_type`,
 *   `currency`) directly in PostgreSQL BEFORE `.order()` and `.range()`.
 * - Orders deterministically by `(created_at ASC, id ASC)` so concurrent appends to the
 *   immutable ledger never shift earlier page offsets.
 * - Deduplicates every row strictly by `id` (zero double counting).
 * - Uses `{ count: "exact" }` on page 0 and advances by `batch.length` so hosted PostgREST
 *   `max_rows` caps (commonly 1,000) never silently truncate totals.
 */
export async function fetchPaginatedCostRecords(
  supabase: NonNullable<Awaited<ReturnType<typeof createSupabaseServerClient>>>,
  ownerId: string,
  options: OwnerCostRecordsPaginationOptions = {}
): Promise<OwnerCostRecordsPageResult> {
  const pageSize = Math.max(
    1,
    Math.min(5000, Math.round(options.pageSize ?? COST_LEDGER_DEFAULT_PAGE_SIZE))
  );
  const maxPages = Math.max(
    1,
    Math.min(1000, Math.round(options.maxPages ?? COST_LEDGER_DEFAULT_MAX_PAGES))
  );
  const filter = options.filter;

  const rows: OwnerCostRecordRow[] = [];
  const seenIds = new Set<string>();
  let totalRowCount: number | null = null;
  let offset = 0;
  let pagesFetched = 0;
  let deduplicatedCount = 0;
  let queryError: string | null = null;
  let hitMaxPages = false;
  let stoppedEarly = false;

  const columns =
    "id, provider, category, record_type, currency, total_cost_usd, total_cost_idr, units, created_at";

  while (pagesFetched < maxPages) {
    let query =
      pagesFetched === 0
        ? supabase.from("cost_records").select(columns, { count: "exact" })
        : supabase.from("cost_records").select(columns);

    query = query.eq("user_id", ownerId);
    if (filter?.provider) {
      query = query.eq("provider", filter.provider);
    }
    if (filter?.category) {
      query = query.eq("category", filter.category);
    }
    if (filter?.currency) {
      query = query.eq("currency", filter.currency);
    }
    if (filter?.recordTypes && filter.recordTypes.length === 1) {
      query = query.eq("record_type", filter.recordTypes[0]);
    } else if (filter?.recordTypes && filter.recordTypes.length > 1) {
      query = query.in("record_type", [...filter.recordTypes]);
    }

    const { data, error, count } = await query
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (error || !Array.isArray(data)) {
      queryError = sanitizeSecrets(
        error?.message ?? "Unexpected non-array response from public.cost_records."
      );
      break;
    }

    if (pagesFetched === 0 && typeof count === "number" && Number.isFinite(count) && count >= 0) {
      totalRowCount = Math.round(count);
    }

    pagesFetched += 1;

    if (data.length === 0) {
      if (totalRowCount !== null && rows.length < totalRowCount) {
        stoppedEarly = true;
      }
      break;
    }

    for (const raw of data as OwnerCostRecordRow[]) {
      if (typeof raw.id === "string" && raw.id.length > 0) {
        if (seenIds.has(raw.id)) {
          deduplicatedCount += 1;
          continue;
        }
        seenIds.add(raw.id);
      }
      rows.push(raw);
    }

    offset += data.length;

    if (totalRowCount !== null) {
      if (offset >= totalRowCount) {
        break;
      }
    } else if (data.length < pageSize) {
      break;
    }

    if (pagesFetched >= maxPages) {
      hitMaxPages = true;
      break;
    }
  }

  const shortfall =
    totalRowCount !== null &&
    rows.length < totalRowCount &&
    offset < totalRowCount;
  const isTruncated = Boolean(queryError || hitMaxPages || stoppedEarly || shortfall);
  const isComplete = !isTruncated;

  return {
    rows,
    loadedRowCount: rows.length,
    totalRowCount: totalRowCount ?? (isComplete ? rows.length : null),
    isTruncated,
    isComplete,
    pagesFetched,
    deduplicatedCount,
    queryError,
  };
}

/**
 * Attempts database-side exact lifetime aggregation via `public.get_owner_cost_ledger_summary()`
 * (`SECURITY INVOKER` + RLS, scoped strictly to `auth.uid()`).
 * Deduplicated per SSR request via `React.cache()`. Returns `null` when optional
 * migration `20261206000010_phase4_cost_ledger_summary_rpc.sql` has not yet been applied.
 */
export const tryLoadOwnerCostLedgerRpc = cache(
  async (ownerId: string): Promise<OwnerCostLedgerSummary | null> => {
    // Scoped strictly to `(select auth.uid())` + RLS inside PostgreSQL; `ownerId` keys React.cache().
    if (!ownerId) return null;
    const supabase = await createSupabaseServerClient();
    if (!supabase || typeof supabase.rpc !== "function") return null;

    const { data, error } = await supabase.rpc("get_owner_cost_ledger_summary");
    if (error) {
      if (isMissingRpcError(error)) {
        return null;
      }
      return null;
    }
    if (!Array.isArray(data)) return null;

    let totalRows = 0;
    const buckets: OwnerCostLedgerBucket[] = [];

    for (const raw of data as Array<Record<string, unknown>>) {
      const rowCount = Math.max(0, Math.round(toFiniteNumber(raw.row_count, 0)));
      const validUsdRowCount = Math.max(
        0,
        Math.round(toFiniteNumber(raw.valid_usd_row_count, rowCount))
      );
      totalRows += rowCount;
      buckets.push({
        provider: String(raw.provider ?? "").trim() || "unknown",
        category: String(raw.category ?? "").trim() || "processing",
        recordType:
          raw.record_type === "estimate" || raw.record_type === "refund"
            ? raw.record_type
            : "actual",
        currency: raw.currency === "IDR" ? "IDR" : "USD",
        rowCount,
        validUsdRowCount,
        totalCostUsd: fromMicroUsd(toMicroUsd(raw.total_cost_usd)),
        totalCostIdr: fromIdrCents(toIdrCents(raw.total_cost_idr)),
        totalUnits:
          Math.round(toFiniteNumber(raw.total_units, 0) * UNITS_SCALE) / UNITS_SCALE,
        totalRoundedPositiveUnits: Math.max(
          0,
          Math.round(
            toFiniteNumber(
              raw.total_rounded_positive_units,
              toFiniteNumber(raw.total_units, 0)
            )
          )
        ),
      });
    }

    return {
      source: "rpc_aggregate",
      buckets,
      loadedRowCount: totalRows,
      totalRowCount: totalRows,
      isTruncated: false,
      isComplete: true,
      pagesFetched: 1,
      deduplicatedCount: 0,
      queryError: null,
    };
  }
);

/**
 * Per-request deduplicated loader for ALL owner `cost_records` rows using deterministic
 * `(created_at ASC, id ASC)` pagination, exact row count, and `id` deduplication.
 * Strictly single-request via `React.cache()` (zero cross-request sharing, RLS preserved).
 */
export const loadOwnerCostRecords = cache(
  async (ownerId: string): Promise<OwnerCostRecordsPageResult> => {
    const supabase = await createSupabaseServerClient();
    if (!supabase) {
      return {
        rows: [],
        loadedRowCount: 0,
        totalRowCount: null,
        isTruncated: false,
        isComplete: false,
        pagesFetched: 0,
        deduplicatedCount: 0,
        queryError: "Supabase server client is not configured.",
      };
    }

    return fetchPaginatedCostRecords(supabase, ownerId);
  }
);

/**
 * Per-request deduplicated exact lifetime summary of `public.cost_records`.
 * Uses database-side RPC `get_owner_cost_ledger_summary()` when available (1 tiny round-trip),
 * falling back seamlessly to deterministic paginated scan (`loadOwnerCostRecords`).
 * Shared across `/usage`, `video-repository.ts`, and `getStudioDashboardSummary` in 1 request.
 */
export const loadOwnerCostLedgerSummary = cache(
  async (ownerId: string): Promise<OwnerCostLedgerSummary> => {
    const rpcSummary = await tryLoadOwnerCostLedgerRpc(ownerId);
    if (rpcSummary) {
      return rpcSummary;
    }

    const pageResult = await loadOwnerCostRecords(ownerId);
    if (!pageResult.isComplete && pageResult.loadedRowCount === 0 && !pageResult.isTruncated) {
      return {
        source: "unavailable",
        buckets: [],
        loadedRowCount: 0,
        totalRowCount: null,
        isTruncated: false,
        isComplete: false,
        pagesFetched: 0,
        deduplicatedCount: 0,
        queryError: pageResult.queryError,
      };
    }

    return {
      source: "paginated_scan",
      buckets: aggregateCostRecordRowsToBuckets(pageResult.rows),
      loadedRowCount: pageResult.loadedRowCount,
      totalRowCount: pageResult.totalRowCount,
      isTruncated: pageResult.isTruncated,
      isComplete: pageResult.isComplete,
      pagesFetched: pageResult.pagesFetched,
      deduplicatedCount: pageResult.deduplicatedCount,
      queryError: pageResult.queryError,
    };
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
      completedProjectsCount: 0,
      finalVideosCount: 0,
      lockedMascotsCount: 0,
      totalSpentUsd: 0,
      infra,
    };
  }

  const [infra, seriesRes, projectsRes, episodesRes, runsRes, assetsRes, mascotsRes, costSummary] =
    await Promise.all([
      checkSupabaseInfrastructure(),
      supabase
        .from("series")
        .select("id, title, platform, status, completed_episodes, target_episodes")
        .eq("user_id", ownerId),
      supabase
        .from("projects")
        .select("id, series_id, stage, packaging")
        .eq("user_id", ownerId)
        .limit(200),
      supabase
        .from("episodes")
        .select("id, series_id, project_id, episode_number, status")
        .eq("user_id", ownerId)
        .limit(300),
      supabase
        .from("production_runs")
        .select("id, project_id, episode_id, status, error_code, final_video_asset_id, teaser_video_asset_id, completed_at, created_at")
        .eq("user_id", ownerId)
        .order("created_at", { ascending: false })
        .limit(300),
      supabase
        .from("video_assets")
        .select("id, asset_type, storage_bucket, storage_path, file_size_bytes")
        .eq("user_id", ownerId)
        .eq("storage_bucket", "exports")
        .in("asset_type", ["assembled_episode", "teaser_clip", "short_export"])
        .limit(300),
      supabase
        .from("characters")
        .select("id", { head: true, count: "exact" })
        .eq("user_id", ownerId)
        .eq("is_official_mascot", true)
        .eq("identity_locked", true),
      includeCostTotal ? loadOwnerCostLedgerSummary(ownerId) : Promise.resolve(null),
    ]);

  if (!infra.schemaMigrated) {
    return {
      activeSeriesTitle: null,
      activeSeriesPlatform: null,
      activeSeriesProgress: null,
      activeProjectsCount: 0,
      completedProjectsCount: 0,
      finalVideosCount: 0,
      lockedMascotsCount: 0,
      totalSpentUsd: 0,
      infra,
    };
  }

  const allSeries = (Array.isArray(seriesRes.data) ? seriesRes.data : []) as Array<
    Record<string, unknown>
  >;
  const seriesTargetById = new Map<string, number>();
  for (const s of allSeries) {
    seriesTargetById.set(String(s.id), Math.max(1, Number(s.target_episodes ?? 1)));
  }

  const episodesByProject = new Map<string, LifecycleEpisodeInput[]>();
  const episodesBySeries = new Map<string, LifecycleEpisodeInput[]>();
  for (const raw of (Array.isArray(episodesRes.data) ? episodesRes.data : []) as Array<
    Record<string, unknown>
  >) {
    const ep: LifecycleEpisodeInput = {
      id: String(raw.id ?? ""),
      projectId: typeof raw.project_id === "string" ? raw.project_id : null,
      seriesId: typeof raw.series_id === "string" ? raw.series_id : null,
      episodeNumber: Number(raw.episode_number ?? 1),
      status: String(raw.status ?? "planned"),
    };
    if (ep.projectId) {
      const list = episodesByProject.get(ep.projectId) ?? [];
      list.push(ep);
      episodesByProject.set(ep.projectId, list);
    }
    if (ep.seriesId) {
      const list = episodesBySeries.get(ep.seriesId) ?? [];
      list.push(ep);
      episodesBySeries.set(ep.seriesId, list);
    }
  }

  const validFinalEpisodeAssetIds = new Set<string>();
  const validAllFinalExportIds = new Set<string>();
  for (const raw of (Array.isArray(assetsRes.data) ? assetsRes.data : []) as Array<
    Record<string, unknown>
  >) {
    const id = typeof raw.id === "string" ? raw.id : "";
    const sp = typeof raw.storage_path === "string" ? raw.storage_path.trim() : "";
    const bytes = Number(raw.file_size_bytes ?? 0);
    if (id && sp.length > 0 && bytes > 0 && raw.storage_bucket === "exports") {
      validAllFinalExportIds.add(id);
      if (raw.asset_type === "assembled_episode" || raw.asset_type === "short_export") {
        validFinalEpisodeAssetIds.add(id);
      }
    }
  }

  const runsByProject = new Map<string, LifecycleRunInput[]>();
  const completedLibraryAssetIds = new Set<string>();
  for (const raw of (Array.isArray(runsRes.data) ? runsRes.data : []) as Array<
    Record<string, unknown>
  >) {
    const pid = typeof raw.project_id === "string" ? raw.project_id : "";
    if (!pid) continue;
    const status = String(raw.status ?? "");
    const finalId =
      typeof raw.final_video_asset_id === "string" ? raw.final_video_asset_id : null;
    const teaserId =
      typeof raw.teaser_video_asset_id === "string" ? raw.teaser_video_asset_id : null;
    if (status === "completed") {
      if (finalId && validAllFinalExportIds.has(finalId)) completedLibraryAssetIds.add(finalId);
      if (teaserId && validAllFinalExportIds.has(teaserId)) completedLibraryAssetIds.add(teaserId);
    }
    const list = runsByProject.get(pid) ?? [];
    list.push({
      id: String(raw.id ?? ""),
      projectId: pid,
      episodeId: typeof raw.episode_id === "string" ? raw.episode_id : null,
      status,
      errorCode: typeof raw.error_code === "string" ? raw.error_code : null,
      finalVideoAssetId: finalId,
      completedAt: typeof raw.completed_at === "string" ? raw.completed_at : null,
      createdAt: String(raw.created_at ?? ""),
    });
    runsByProject.set(pid, list);
  }

  // Compute Dashboard counts via single-source-of-truth `evaluateProjectLifecycle()`
  // matching Project Management Center categories 100%!
  let activeProjectsCount = 0;
  let completedProjectsCount = 0;
  for (const raw of (Array.isArray(projectsRes.data) ? projectsRes.data : []) as Array<
    Record<string, unknown>
  >) {
    const pid = String(raw.id ?? "");
    const seriesId = typeof raw.series_id === "string" ? raw.series_id : null;
    const projEps = episodesByProject.get(pid) ?? [];
    const seriesEps = seriesId ? episodesBySeries.get(seriesId) ?? [] : [];
    const seriesTarget = seriesId ? seriesTargetById.get(seriesId) ?? null : null;
    const projectScopedTarget =
      seriesTarget !== null && seriesEps.length <= projEps.length
        ? seriesTarget
        : projEps.length > 0
          ? projEps.length
          : 1;
    const pkg =
      raw.packaging && typeof raw.packaging === "object"
        ? (raw.packaging as Record<string, unknown>)
        : {};
    const evalRes = evaluateProjectLifecycle({
      projectId: pid,
      stage: String(raw.stage ?? "create"),
      draftArchived: Boolean(pkg.draftArchived),
      trashedAt: typeof pkg.trashedAt === "string" && pkg.trashedAt.trim() ? pkg.trashedAt : null,
      episodes: projEps,
      seriesTargetEpisodes: projectScopedTarget,
      runs: runsByProject.get(pid) ?? [],
      validFinalAssetIds: validFinalEpisodeAssetIds,
    });
    if (evalRes.countsAsActiveInProgress) activeProjectsCount += 1;
    if (evalRes.isFullyCompleted) completedProjectsCount += 1;
  }

  // Only treat a series as active if its status is `active` AND it still has unfinished episodes
  const activeSeries =
    allSeries.find((s) => {
      if (String(s.status ?? "") !== "active") return false;
      const sid = String(s.id);
      const target = Math.max(1, Number(s.target_episodes ?? 1));
      const eps = episodesBySeries.get(sid) ?? [];
      const doneEps = Math.max(
        Number(s.completed_episodes ?? 0),
        eps.filter((e) => e.status === "completed").length
      );
      return doneEps < target;
    }) ?? null;

  const totalSpentUsd = costSummary
    ? summarizeUsdActualCostsByCategory(costSummary).total
    : 0;

  return {
    activeSeriesTitle: activeSeries ? String(activeSeries.title ?? "") : null,
    activeSeriesPlatform: activeSeries ? String(activeSeries.platform ?? "") : null,
    activeSeriesProgress: activeSeries
      ? `${activeSeries.completed_episodes}/${activeSeries.target_episodes}`
      : null,
    activeProjectsCount,
    completedProjectsCount,
    finalVideosCount: completedLibraryAssetIds.size,
    lockedMascotsCount: mascotsRes.count ?? 0,
    totalSpentUsd: Math.max(0, totalSpentUsd),
    infra,
  };
}
