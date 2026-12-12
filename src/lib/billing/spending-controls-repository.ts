import { cache } from "react";
import { sanitizeSecrets } from "@/lib/env";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import {
  SpendingControlsService,
  type SaveSpendingControlsResult,
  type SpendingControlConfig,
  type SpendingControlsStore,
  type SpendingControlUpdateInput,
  type UserSettingsSpendingRow,
} from "./spending-controls";

const SPENDING_COLUMNS = [
  "spending_per_job_cap_usd",
  "spending_monthly_cap_usd",
  "spending_per_job_cap_idr",
  "spending_monthly_cap_idr",
  "spending_warning_threshold_pct",
  "spending_hard_stop_enabled",
  "spending_controls_updated_at",
].join(", ");

function isMissingSpendingColumnError(
  err: { code?: unknown; message?: unknown } | null
): boolean {
  if (!err) return false;
  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  const missingCode = code === "42703" || code === "PGRST204";
  return missingCode && /spending_/i.test(msg);
}

/**
 * Server-only persistent Supabase store backed strictly by `public.user_settings`
 * (added by `20261206000011_owner_spending_controls.sql`).
 * ZERO in-memory cache as source of truth; degrades fail-closed pre-migration or on DB outage.
 */
export class SupabaseSpendingControlsStore implements SpendingControlsStore {
  async loadForOwner(ownerId: string): Promise<{
    schemaReady: boolean;
    available: boolean;
    row: UserSettingsSpendingRow | null;
    errorMessage?: string | null;
  }> {
    const client =
      createSupabaseAdminClient() ?? (await createSupabaseServerClient());
    if (!client) {
      return {
        schemaReady: true,
        available: false,
        row: null,
        errorMessage: "Supabase client is not configured.",
      };
    }

    const { data, error } = await client
      .from("user_settings")
      .select(SPENDING_COLUMNS)
      .eq("user_id", ownerId)
      .maybeSingle();

    if (error) {
      if (isMissingSpendingColumnError(error)) {
        return {
          schemaReady: false,
          available: true,
          row: null,
          errorMessage: sanitizeSecrets(error.message),
        };
      }
      return {
        schemaReady: true,
        available: false,
        row: null,
        errorMessage: sanitizeSecrets(error.message),
      };
    }

    return {
      schemaReady: true,
      available: true,
      row: (data as UserSettingsSpendingRow | null) ?? null,
    };
  }

  async saveForOwner(
    ownerId: string,
    config: SpendingControlConfig
  ): Promise<{
    persisted: boolean;
    schemaReady: boolean;
    row: UserSettingsSpendingRow | null;
    errorMessage?: string | null;
  }> {
    const admin = createSupabaseAdminClient();
    if (!admin) {
      return {
        persisted: false,
        schemaReady: true,
        row: null,
        errorMessage: "Supabase server admin client is not configured.",
      };
    }

    const payload = {
      user_id: ownerId,
      spending_per_job_cap_usd: config.perJobCapUsd,
      spending_monthly_cap_usd: config.monthlyCapUsd,
      spending_per_job_cap_idr: config.perJobCapIdr,
      spending_monthly_cap_idr: config.monthlyCapIdr,
      spending_warning_threshold_pct: config.warningThresholdPct,
      spending_hard_stop_enabled: config.hardStopEnabled,
      spending_controls_updated_at: config.updatedAt ?? new Date().toISOString(),
    };

    const { data, error } = await admin
      .from("user_settings")
      .upsert(payload, { onConflict: "user_id" })
      .select(SPENDING_COLUMNS)
      .single();

    if (error) {
      if (isMissingSpendingColumnError(error)) {
        return {
          persisted: false,
          schemaReady: false,
          row: null,
          errorMessage: sanitizeSecrets(error.message),
        };
      }
      return {
        persisted: false,
        schemaReady: true,
        row: null,
        errorMessage: sanitizeSecrets(error.message),
      };
    }

    return {
      persisted: Boolean(data),
      schemaReady: true,
      row: (data as UserSettingsSpendingRow | null) ?? null,
    };
  }
}

export function createServerSpendingControlsService(
  envSource?: Record<string, string | undefined>
): SpendingControlsService {
  return new SpendingControlsService({
    store: new SupabaseSpendingControlsStore(),
    envSource,
  });
}

/**
 * Per-request React.cache() deduplicated read directly from Supabase `public.user_settings`.
 * Strictly scoped to a single HTTP request (never survives across requests or replaces DB truth).
 */
export const loadOwnerSpendingControls = cache(
  async (ownerId: string): Promise<SpendingControlConfig> => {
    const service = createServerSpendingControlsService();
    return service.load(ownerId);
  }
);

/**
 * Server-verified persistent write to `public.user_settings` (never falls back to in-memory cache).
 */
export async function saveOwnerSpendingControls(
  ownerId: string,
  input: SpendingControlUpdateInput
): Promise<SaveSpendingControlsResult> {
  const service = createServerSpendingControlsService();
  return service.save(ownerId, input);
}
