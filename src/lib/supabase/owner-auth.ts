import { NextResponse } from "next/server";
import { createSupabaseAdminClient, createSupabaseServerClient } from "./server";

export const OWNER_USERNAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;

export type ResolvedOwnerLoginResult =
  | {
      ok: true;
      email: string;
      resolvedFromAlias: boolean;
      expectedAuthUserId?: string;
    }
  | {
      ok: false;
      reason:
        | "supabase_unconfigured"
        | "invalid_credentials"
        | "owner_conflict"
        | "database_error";
    };

/**
 * Resolves a studio owner login identifier (username alias such as `ShaaProduction`
 * OR direct Supabase Auth email) into the canonical Supabase Auth email server-side.
 *
 * Security Guarantees:
 *   - NEVER reads or stores passwords; password verification remains 100% in Supabase Auth.
 *   - Queries `public.owner_login_aliases` strictly via server-only `service_role`.
 *   - Verifies single-owner consistency against `public.users` when bootstrapped.
 *   - Resolves the live email via `admin.auth.admin.getUserById(auth_user_id)` so alias
 *     resolution never depends on a duplicated/stale email column.
 *   - Fails CLOSED on any database/configuration error.
 */
export async function resolveOwnerLoginEmail(
  rawIdentifier: string
): Promise<ResolvedOwnerLoginResult> {
  const identifier = rawIdentifier.trim();
  if (!identifier) {
    return { ok: false, reason: "invalid_credentials" };
  }

  // Direct email login path
  if (identifier.includes("@")) {
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailPattern.test(identifier)) {
      return { ok: false, reason: "invalid_credentials" };
    }
    return {
      ok: true,
      email: identifier,
      resolvedFromAlias: false,
    };
  }

  // Username alias path (e.g. `ShaaProduction`)
  if (!OWNER_USERNAME_REGEX.test(identifier)) {
    return { ok: false, reason: "invalid_credentials" };
  }

  const admin = createSupabaseAdminClient();
  if (!admin) {
    return { ok: false, reason: "supabase_unconfigured" };
  }

  const normalized = identifier.toLowerCase();
  const { data: aliasRows, error: aliasErr } = await admin
    .from("owner_login_aliases")
    .select("auth_user_id, username, is_active")
    .eq("username_normalized", normalized)
    .limit(2);

  if (aliasErr) {
    return { ok: false, reason: "database_error" };
  }

  const matches = aliasRows ?? [];
  if (matches.length === 0) {
    return { ok: false, reason: "invalid_credentials" };
  }

  if (matches.length > 1) {
    return { ok: false, reason: "owner_conflict" };
  }

  const alias = matches[0];
  if (!alias.auth_user_id || alias.is_active === false) {
    return { ok: false, reason: "invalid_credentials" };
  }

  // Verify single-owner consistency against public.users when already bootstrapped
  const { data: ownerRows, error: ownerErr } = await admin
    .from("users")
    .select("id, role, is_active")
    .limit(2);

  if (ownerErr) {
    return { ok: false, reason: "database_error" };
  }

  const registeredOwners = ownerRows ?? [];
  if (registeredOwners.length > 1) {
    return { ok: false, reason: "owner_conflict" };
  }

  if (registeredOwners.length === 1) {
    const registered = registeredOwners[0];
    if (
      registered.id !== alias.auth_user_id ||
      registered.role !== "owner" ||
      registered.is_active === false
    ) {
      return { ok: false, reason: "owner_conflict" };
    }
  }

  // Resolve canonical live email from Supabase Auth Admin API
  const { data: authLookup, error: authLookupErr } =
    await admin.auth.admin.getUserById(String(alias.auth_user_id));

  if (authLookupErr || !authLookup?.user?.email) {
    return { ok: false, reason: "invalid_credentials" };
  }

  return {
    ok: true,
    email: authLookup.user.email,
    resolvedFromAlias: true,
    expectedAuthUserId: String(alias.auth_user_id),
  };
}

export type VerifiedOwnerApiResult =
  | {
      ok: true;
      ownerId: string;
      ownerEmail: string;
    }
  | {
      ok: false;
      response: NextResponse;
    };

/**
 * Server-only single-owner verification guard for all protected API routes.
 *
 * Verification order (strictly before any read or write mutation):
 *   1. Requires both Supabase SSR client and server-only admin (`service_role`) client.
 *   2. Verifies caller session cryptographically via `supabase.auth.getUser()`.
 *   3. Verifies via `service_role` that `public.users` contains strictly ONE active
 *      owner row with `id === user.id` and `role === 'owner'`.
 *   4. Fails CLOSED on any database/config error (HTTP 503) and rejects any non-owner
 *      or unbootstrapped authenticated user with HTTP 403.
 */
export async function requireVerifiedOwnerApi(options?: {
  headers?: HeadersInit;
}): Promise<VerifiedOwnerApiResult> {
  const headers = options?.headers;
  const supabase = await createSupabaseServerClient();
  const admin = createSupabaseAdminClient();

  if (!supabase || !admin) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Supabase configuration is incomplete.",
          code: "CONFIG_ERROR",
        },
        { status: 503, headers }
      ),
    };
  }

  const { data: userData, error: userErr } = await supabase.auth.getUser();
  if (userErr || !userData.user) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Unauthorized — studio owner session required.",
          code: "UNAUTHORIZED",
        },
        { status: 401, headers }
      ),
    };
  }

  const { data: userRows, error: ownerErr } = await admin
    .from("users")
    .select("id, role, is_active")
    .limit(2);

  // Fail-closed: never allow API access if owner verification query fails
  if (ownerErr) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Unable to verify studio owner profile. Access denied.",
          code: "OWNER_VERIFICATION_FAILED",
        },
        { status: 503, headers }
      ),
    };
  }

  const rows = userRows ?? [];
  const singleRegisteredOwner =
    rows.length === 1 &&
    rows[0].id === userData.user.id &&
    rows[0].role === "owner" &&
    rows[0].is_active !== false;

  if (!singleRegisteredOwner) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error:
            "Forbidden — authenticated account is not the verified single owner of SHAA Productions.",
          code: "OWNER_FORBIDDEN",
        },
        { status: 403, headers }
      ),
    };
  }

  return {
    ok: true,
    ownerId: userData.user.id,
    ownerEmail: userData.user.email ?? "",
  };
}
