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

export interface OwnerRegistrationStatus {
  registrationOpen: boolean;
  ownerExists: boolean;
  reason:
    | "open_no_owner"
    | "locked_owner_exists"
    | "supabase_unconfigured"
    | "database_error";
}

/**
 * Checks whether first-time single-owner registration is open (Addendum #1).
 *
 * Security Guarantees:
 *   - Fails CLOSED (`registrationOpen: false`) whenever Supabase admin is unconfigured,
 *     any DB query fails, OR at least one row already exists in `public.users` (or Auth).
 *   - Persists strictly across page refreshes, server restarts, and deployments because
 *     state lives in PostgreSQL (`public.users` + `idx_users_single_owner`).
 *   - NEVER resets or modifies an existing owner account.
 */
export async function checkOwnerRegistrationStatus(deps?: {
  adminClient?: ReturnType<typeof createSupabaseAdminClient>;
}): Promise<OwnerRegistrationStatus> {
  const admin =
    deps?.adminClient !== undefined ? deps.adminClient : createSupabaseAdminClient();
  if (!admin) {
    return {
      registrationOpen: false,
      ownerExists: false,
      reason: "supabase_unconfigured",
    };
  }

  const { data: userRows, error: userErr } = await admin
    .from("users")
    .select("id")
    .limit(1);

  if (userErr) {
    return {
      registrationOpen: false,
      ownerExists: false,
      reason: "database_error",
    };
  }

  if (Array.isArray(userRows) && userRows.length > 0) {
    return {
      registrationOpen: false,
      ownerExists: true,
      reason: "locked_owner_exists",
    };
  }

  // Secondary check against Supabase Auth users if listUsers is available
  if (typeof admin.auth?.admin?.listUsers === "function") {
    try {
      const { data: authList, error: authErr } = await admin.auth.admin.listUsers({
        page: 1,
        perPage: 1,
      });
      if (authErr) {
        return {
          registrationOpen: false,
          ownerExists: false,
          reason: "database_error",
        };
      }
      if (Array.isArray(authList?.users) && authList.users.length > 0) {
        return {
          registrationOpen: false,
          ownerExists: true,
          reason: "locked_owner_exists",
        };
      }
    } catch {
      return {
        registrationOpen: false,
        ownerExists: false,
        reason: "database_error",
      };
    }
  }

  return {
    registrationOpen: true,
    ownerExists: false,
    reason: "open_no_owner",
  };
}

export type RegisterInitialOwnerResult =
  | {
      ok: true;
      ownerId: string;
      email: string;
      displayName: string;
      usernameAlias: string | null;
      registrationLockedAfterCreate: true;
    }
  | {
      ok: false;
      status: 400 | 403 | 503;
      code:
        | "VALIDATION_ERROR"
        | "OWNER_REGISTRATION_LOCKED"
        | "SUPABASE_UNCONFIGURED"
        | "DATABASE_ERROR";
      message: string;
    };

/**
 * Creates the SOLE initial studio owner account ONLY while zero owners exist.
 *
 * Concurrency & Race-Condition Protection (Addendum #1):
 *   1. Re-checks `checkOwnerRegistrationStatus()` strictly on the server (never trusts client).
 *   2. Inserts the owner into `public.users` guarded by PostgreSQL unique partial index
 *      `idx_users_single_owner` (`WHERE role = 'owner'`).
 *   3. If two simultaneous registration requests race, PostgreSQL rejects the loser with
 *      `23505` (unique_violation), and this function immediately deletes the orphaned Auth
 *      user via `admin.auth.admin.deleteUser()` and returns HTTP 403 `OWNER_REGISTRATION_LOCKED`.
 */
export async function registerInitialOwnerAccount(
  input: {
    email: string;
    password: string;
    displayName?: string;
    usernameAlias?: string;
  },
  deps?: {
    adminClient?: ReturnType<typeof createSupabaseAdminClient>;
  }
): Promise<RegisterInitialOwnerResult> {
  const email = (input.email ?? "").trim().toLowerCase();
  const password = input.password ?? "";
  const displayName = (input.displayName ?? "").trim() || "SHAA Studio Owner";
  const rawAlias = (input.usernameAlias ?? "").trim();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_ERROR",
      message: "Email owner tidak valid.",
    };
  }
  if (password.length < 10) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_ERROR",
      message: "Password owner minimal 10 karakter.",
    };
  }
  if (rawAlias && !OWNER_USERNAME_REGEX.test(rawAlias)) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_ERROR",
      message: "Username alias hanya boleh huruf, angka, titik, underscore, atau tanda hubung (3–64 karakter).",
    };
  }

  const admin =
    deps?.adminClient !== undefined ? deps.adminClient : createSupabaseAdminClient();
  if (!admin) {
    return {
      ok: false,
      status: 503,
      code: "SUPABASE_UNCONFIGURED",
      message: "Konfigurasi Supabase server belum lengkap.",
    };
  }

  // Server-side registration lock check (fail-closed)
  const regStatus = await checkOwnerRegistrationStatus({ adminClient: admin });
  if (!regStatus.registrationOpen) {
    if (regStatus.reason === "locked_owner_exists") {
      return {
        ok: false,
        status: 403,
        code: "OWNER_REGISTRATION_LOCKED",
        message:
          "Registrasi owner terkunci permanen: SHAA Productions hanya mengizinkan satu akun owner dan akun owner sudah terdaftar.",
      };
    }
    return {
      ok: false,
      status: 503,
      code: regStatus.reason === "supabase_unconfigured" ? "SUPABASE_UNCONFIGURED" : "DATABASE_ERROR",
      message: "Status registrasi owner tidak dapat diverifikasi (fail-closed).",
    };
  }

  const { data: createdAuth, error: createAuthErr } =
    await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        display_name: displayName,
        role: "owner",
      },
    });

  if (createAuthErr || !createdAuth?.user?.id) {
    return {
      ok: false,
      status: 403,
      code: "OWNER_REGISTRATION_LOCKED",
      message: "Gagal membuat akun owner awal pada Supabase Auth.",
    };
  }

  const newOwnerId = String(createdAuth.user.id);

  // Atomic insert guarded by PostgreSQL unique partial index `idx_users_single_owner`
  const { error: insertOwnerErr } = await admin.from("users").insert({
    id: newOwnerId,
    email,
    display_name: displayName,
    role: "owner",
    is_active: true,
  });

  if (insertOwnerErr) {
    // Clean up orphaned Auth account immediately if concurrent race lost on `23505` or any DB error
    if (typeof admin.auth?.admin?.deleteUser === "function") {
      await admin.auth.admin.deleteUser(newOwnerId).catch(() => {});
    }
    const isRaceConflict =
      insertOwnerErr.code === "23505" ||
      /duplicate key|unique|single_owner/i.test(insertOwnerErr.message ?? "");
    return {
      ok: false,
      status: isRaceConflict ? 403 : 503,
      code: isRaceConflict ? "OWNER_REGISTRATION_LOCKED" : "DATABASE_ERROR",
      message: isRaceConflict
        ? "Registrasi ditolak: akun owner pertama baru saja terdaftar oleh permintaan lain (single-owner lock aktif)."
        : "Gagal menyimpan profil owner ke database (akun Auth dibatalkan).",
    };
  }

  let savedAlias: string | null = null;
  if (rawAlias) {
    const { error: aliasErr } = await admin.from("owner_login_aliases").insert({
      auth_user_id: newOwnerId,
      username: rawAlias,
      username_normalized: rawAlias.toLowerCase(),
      is_single_owner: true,
      is_active: true,
    });
    if (!aliasErr) {
      savedAlias = rawAlias;
    }
  }

  return {
    ok: true,
    ownerId: newOwnerId,
    email,
    displayName,
    usernameAlias: savedAlias,
    registrationLockedAfterCreate: true,
  };
}
