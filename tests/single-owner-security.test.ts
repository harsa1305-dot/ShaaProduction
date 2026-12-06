import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const OWNER_1_UUID = "11111111-1111-4111-8111-111111111111";
const OWNER_2_UUID = "99999999-9999-4999-8999-999999999999";
const AUDITION_UUID = "22222222-2222-4222-8222-222222222222";

type DbError = { code?: string; message: string } | null;
type QueryResult = { data: unknown; error: DbError };

interface MockUserRow {
  id: string;
  email: string;
  display_name: string;
  role: string;
  is_active: boolean;
}

interface MockSingleOwnerState {
  sessionUser: { id: string; email: string; displayName?: string } | null;
  signInResponseUser: { id: string; email: string; displayName?: string } | null;
  authUsersById: Map<string, { id: string; email: string }>;
  adminConfigured: boolean;
  users: MockUserRow[];
  ownerLoginAliases: Array<{
    id: string;
    auth_user_id: string;
    username: string;
    username_normalized: string;
    is_single_owner: boolean;
    is_active: boolean;
  }>;
  userSettings: Array<Record<string, unknown>>;
  characters: Array<Record<string, unknown>>;
  voiceProfiles: Array<Record<string, unknown>>;
  auditions: Array<Record<string, unknown>>;
  npcAssignments: Array<Record<string, unknown>>;
  signOutCalls: number;
  cookieSets: Array<{ name: string; value: string }>;
  redirectTargets: string[];
  storageUploads: string[];
  authenticatedWriteDenials: Array<{ table: string; op: string }>;
  authenticatedUserWrites: Array<{ op: string }>;
  serviceRoleUserWrites: Array<{ op: string; id?: string }>;
  dbErrorOn: {
    table: string;
    op: "select" | "insert" | "update" | "upsert" | "delete";
    error: { code?: string; message: string };
  } | null;
  yieldBeforeUsersInsert: boolean;
}

const state: MockSingleOwnerState = {
  sessionUser: null,
  signInResponseUser: null,
  authUsersById: new Map(),
  adminConfigured: true,
  users: [],
  ownerLoginAliases: [],
  userSettings: [],
  characters: [],
  voiceProfiles: [],
  auditions: [],
  npcAssignments: [],
  signOutCalls: 0,
  cookieSets: [],
  redirectTargets: [],
  storageUploads: [],
  authenticatedWriteDenials: [],
  authenticatedUserWrites: [],
  serviceRoleUserWrites: [],
  dbErrorOn: null,
  yieldBeforeUsersInsert: false,
};

class RedirectInterrupt extends Error {
  readonly destination: string;
  constructor(destination: string) {
    super(`NEXT_REDIRECT:${destination}`);
    this.destination = destination;
  }
}

function makeQueryBuilder(table: string, role: "authenticated" | "service_role") {
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];
  let limitCount: number | null = null;
  let pendingOp: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  let pendingPayload: unknown = null;
  let upsertIgnoreDuplicates = false;
  let upsertConflictKey = "";

  const getTableArray = (): Array<Record<string, unknown>> => {
    if (table === "users") return state.users as unknown as Array<Record<string, unknown>>;
    if (table === "owner_login_aliases") {
      return state.ownerLoginAliases as unknown as Array<Record<string, unknown>>;
    }
    if (table === "user_settings") return state.userSettings;
    if (table === "characters") return state.characters;
    if (table === "voice_profiles") return state.voiceProfiles;
    if (table === "voice_auditions") return state.auditions;
    if (table === "npc_voice_assignments") return state.npcAssignments;
    return [];
  };

  const applySelect = () => {
    let rows = getTableArray().filter((row) => filters.every((fn) => fn(row)));
    if (role === "authenticated" && table === "users") {
      rows = rows.filter((row) => row.id === state.sessionUser?.id);
    }
    if (limitCount !== null) {
      rows = rows.slice(0, limitCount);
    }
    return rows;
  };

  const finalize = async (
    mode: "many" | "single" | "maybeSingle" = "many"
  ): Promise<QueryResult> => {
    if (
      state.dbErrorOn &&
      state.dbErrorOn.table === table &&
      state.dbErrorOn.op === pendingOp
    ) {
      return { data: null, error: state.dbErrorOn.error };
    }

    // Mirror 20261206000004_owner_login_identity.sql:
    // owner_login_aliases is strictly service_role ONLY (zero authenticated access)
    if (role === "authenticated" && table === "owner_login_aliases") {
      state.authenticatedWriteDenials.push({ table, op: pendingOp });
      return {
        data: null,
        error: {
          code: "42501",
          message: "permission denied for table owner_login_aliases",
        },
      };
    }

    // Mirror 20261206000003_single_owner_security.sql:
    // authenticated has SELECT ONLY on public.users (INSERT, UPDATE, DELETE revoked)
    if (role === "authenticated" && table === "users" && pendingOp !== "select") {
      state.authenticatedWriteDenials.push({ table, op: pendingOp });
      state.authenticatedUserWrites.push({ op: pendingOp });
      return {
        data: null,
        error: {
          code: "42501",
          message: "permission denied for table users",
        },
      };
    }

    if (pendingOp === "select") {
      const rows = applySelect();
      if (mode === "single") {
        return rows[0]
          ? { data: rows[0], error: null }
          : { data: null, error: { code: "PGRST116", message: "Row not found" } };
      }
      if (mode === "maybeSingle") {
        return { data: rows[0] ?? null, error: null };
      }
      return { data: rows, error: null };
    }

    if (pendingOp === "insert") {
      if (table === "users" && state.yieldBeforeUsersInsert) {
        // Yield microtask so two concurrent bootstrap calls both pass the initial SELECT
        // and race directly at the PostgreSQL partial unique index `idx_users_single_owner`.
        await Promise.resolve();
      }

      const payload = pendingPayload as Record<string, unknown>;
      if (table === "users") {
        const nextRow: MockUserRow = {
          id: String(payload.id),
          email: String(payload.email),
          display_name: String(payload.display_name ?? "SHAA Studio Owner"),
          role: String(payload.role ?? "owner"),
          is_active: payload.is_active !== false,
        };

        // Mirror PostgreSQL partial unique index `idx_users_single_owner` (role = 'owner')
        if (
          nextRow.role === "owner" &&
          state.users.some((u) => u.role === "owner")
        ) {
          return {
            data: null,
            error: {
              code: "23505",
              message:
                'duplicate key value violates unique constraint "idx_users_single_owner"',
            },
          };
        }

        state.users.push(nextRow);
        state.serviceRoleUserWrites.push({ op: "insert", id: nextRow.id });
        return { data: mode === "many" ? [nextRow] : nextRow, error: null };
      }

      if (table === "characters") {
        const duplicate = state.characters.some(
          (c) =>
            c.user_id === payload.user_id &&
            c.slug === payload.slug &&
            c.is_official_mascot === true
        );
        if (duplicate) {
          return {
            data: null,
            error: {
              code: "23505",
              message:
                'duplicate key value violates unique constraint "idx_characters_official_mascot_unique"',
            },
          };
        }
        const row = { id: crypto.randomUUID(), ...payload };
        state.characters.push(row);
        return { data: mode === "many" ? [row] : row, error: null };
      }

      const row = { id: crypto.randomUUID(), ...payload };
      getTableArray().push(row);
      return { data: mode === "many" ? [row] : row, error: null };
    }

    if (pendingOp === "update") {
      const payload = pendingPayload as Record<string, unknown>;
      const targets = applySelect();

      if (table === "users") {
        for (const row of targets) {
          if (payload.id !== undefined && payload.id !== row.id) {
            return {
              data: null,
              error: { message: "Ownership Protection: id on public.users cannot be changed." },
            };
          }
          if (payload.role !== undefined && payload.role !== row.role) {
            return {
              data: null,
              error: {
                message: "Ownership Protection: role on public.users cannot be changed.",
              },
            };
          }
          Object.assign(row, payload);
          state.serviceRoleUserWrites.push({ op: "update", id: String(row.id) });
        }
      } else {
        for (const row of targets) {
          Object.assign(row, payload);
        }
      }

      if (mode === "single") {
        return targets[0]
          ? { data: targets[0], error: null }
          : { data: null, error: { code: "PGRST116", message: "Row not found" } };
      }
      return { data: targets, error: null };
    }

    if (pendingOp === "upsert") {
      const rowsToInsert = Array.isArray(pendingPayload)
        ? (pendingPayload as Array<Record<string, unknown>>)
        : [pendingPayload as Record<string, unknown>];
      const targetTable = getTableArray();

      for (const item of rowsToInsert) {
        if (table === "user_settings") {
          const existing = targetTable.find((r) => r.user_id === item.user_id);
          if (existing) {
            if (!upsertIgnoreDuplicates) {
              Object.assign(existing, item);
            }
          } else {
            targetTable.push({ id: crypto.randomUUID(), ...item });
          }
        } else if (table === "voice_profiles") {
          const existing = targetTable.find(
            (r) =>
              r.character_id === item.character_id &&
              r.version === item.version &&
              r.language === item.language
          );
          if (!existing) {
            targetTable.push({ id: crypto.randomUUID(), ...item });
          } else if (!upsertIgnoreDuplicates) {
            Object.assign(existing, item);
          }
        } else {
          void upsertConflictKey;
          targetTable.push({ id: crypto.randomUUID(), ...item });
        }
      }

      return { data: rowsToInsert, error: null };
    }

    if (pendingOp === "delete") {
      const targets = applySelect();
      const ids = new Set(targets.map((r) => r.id));
      if (table === "npc_voice_assignments") {
        state.npcAssignments = state.npcAssignments.filter((r) => !ids.has(r.id));
      }
      return { data: targets, error: null };
    }

    return { data: null, error: null };
  };

  const builder = {
    select: (_cols?: string) => {
      void _cols;
      return builder;
    },
    insert: (payload: unknown) => {
      pendingOp = "insert";
      pendingPayload = payload;
      return builder;
    },
    update: (payload: unknown) => {
      pendingOp = "update";
      pendingPayload = payload;
      return builder;
    },
    upsert: (
      payload: unknown,
      opts?: { onConflict?: string; ignoreDuplicates?: boolean }
    ) => {
      pendingOp = "upsert";
      pendingPayload = payload;
      upsertConflictKey = opts?.onConflict ?? "";
      upsertIgnoreDuplicates = Boolean(opts?.ignoreDuplicates);
      return builder;
    },
    delete: () => {
      pendingOp = "delete";
      return builder;
    },
    eq: (col: string, val: unknown) => {
      filters.push((row) => row[col] === val);
      return builder;
    },
    in: (col: string, vals: unknown[]) => {
      filters.push((row) => vals.includes(row[col]));
      return builder;
    },
    is: (col: string, val: unknown) => {
      filters.push((row) =>
        val === null ? row[col] === null || row[col] === undefined : row[col] === val
      );
      return builder;
    },
    order: () => builder,
    limit: (n: number) => {
      limitCount = n;
      return builder;
    },
    single: () => finalize("single"),
    maybeSingle: () => finalize("maybeSingle"),
    then: <TResult1 = QueryResult, TResult2 = never>(
      onFulfilled?: ((v: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
      onRejected?: ((e: unknown) => TResult2 | PromiseLike<TResult2>) | null
    ) => finalize("many").then(onFulfilled, onRejected),
  };

  return builder;
}

function makeMockClient(role: "authenticated" | "service_role") {
  return {
    auth: {
      admin: {
        getUserById: async (uid: string) => {
          const found = state.authUsersById.get(uid);
          if (!found) {
            return { data: { user: null }, error: { message: "User not found" } };
          }
          return { data: { user: found }, error: null };
        },
      },
      getUser: async () =>
        state.sessionUser
          ? {
              data: {
                user: {
                  id: state.sessionUser.id,
                  email: state.sessionUser.email,
                  user_metadata: state.sessionUser.displayName
                    ? { display_name: state.sessionUser.displayName }
                    : {},
                },
              },
              error: null,
            }
          : { data: { user: null }, error: { message: "Not authenticated" } },
      signInWithPassword: async ({ email }: { email: string; password: string }) => {
        if (!state.signInResponseUser || state.signInResponseUser.email !== email) {
          return { data: { user: null }, error: { message: "Invalid login credentials" } };
        }
        state.sessionUser = state.signInResponseUser;
        return {
          data: {
            user: {
              id: state.signInResponseUser.id,
              email: state.signInResponseUser.email,
              user_metadata: state.signInResponseUser.displayName
                ? { display_name: state.signInResponseUser.displayName }
                : {},
            },
          },
          error: null,
        };
      },
      signOut: async () => {
        state.signOutCalls += 1;
        state.sessionUser = null;
        return { error: null };
      },
    },
    from: (table: string) => makeQueryBuilder(table, role),
    storage: {
      listBuckets: async () => ({
        data: [
          { id: "mascots", public: false },
          { id: "references", public: false },
          { id: "clips", public: false },
          { id: "audio", public: false },
          { id: "subtitles", public: false },
          { id: "exports", public: false },
        ],
        error: null,
      }),
      from: (bucket: string) => ({
        upload: async (objectPath: string) => {
          state.storageUploads.push(`${bucket}/${objectPath}`);
          return { data: { path: objectPath }, error: null };
        },
        list: async () => ({ data: [], error: null }),
      }),
    },
  };
}

vi.mock("next/navigation", () => ({
  redirect: vi.fn((destination: string) => {
    state.redirectTargets.push(destination);
    throw new RedirectInterrupt(destination);
  }),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: () => undefined,
    getAll: () => [],
    set: (name: string, value: string) => {
      state.cookieSets.push({ name, value });
    },
  })),
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => makeMockClient("authenticated")),
  createSupabaseAdminClient: vi.fn(() =>
    state.adminConfigured ? makeMockClient("service_role") : null
  ),
}));

import {
  bootstrapOwnerStudioData,
  verifyRegisteredOwnerOrBootstrap,
} from "@/lib/supabase/studio-service";
import {
  requireVerifiedOwnerApi,
  resolveOwnerLoginEmail,
} from "@/lib/supabase/owner-auth";
import { signInOwnerAction } from "@/app/login/actions";
import {
  updateStudioSettingsAction,
  uploadMascotReferenceAction,
} from "@/app/(studio)/settings/actions";
import {
  GET as getAuditions,
  POST as postAuditions,
} from "@/app/api/voice/auditions/route";
import { PATCH as patchEvaluate } from "@/app/api/voice/auditions/[id]/evaluate/route";
import { POST as postPlayback } from "@/app/api/voice/auditions/[id]/playback/route";
import { GET as getAudio } from "@/app/api/voice/auditions/[id]/audio/route";
import { POST as postCompletePlayback } from "@/app/api/voice/auditions/[id]/playback/complete/route";
import { POST as postApproveBible } from "@/app/api/voice/bible/approve/route";
import {
  DELETE as deleteNpc,
  GET as getNpcs,
  POST as postNpc,
} from "@/app/api/voice/npcs/route";
import { POST as postVerifyProviders } from "@/app/api/providers/verify/route";

describe("Single-Owner Security Hardening — SQL Migration Verification", () => {
  const migrationPath = path.resolve(
    process.cwd(),
    "supabase/migrations/20261206000003_single_owner_security.sql"
  );
  const sql = fs.readFileSync(migrationPath, "utf8");

  it("enforces preflight check, partial unique index, least-privilege grants, and identity protection trigger on public.users ONLY", () => {
    expect(sql).toMatch(/begin;/i);
    expect(sql).toMatch(/commit;/i);
    expect(sql).toContain("to_regclass('public.users') is null");
    expect(sql).toContain("owner_count > 1");
    expect(sql).toMatch(
      /create unique index if not exists idx_users_single_owner\s+on public\.users \(role\)\s+where role = 'owner';/i
    );
    expect(sql).toContain("revoke all on table public.users from public;");
    expect(sql).toContain("revoke all on table public.users from anon;");
    expect(sql).toContain("revoke all on table public.users from authenticated;");
    expect(sql).toContain("grant select on table public.users to authenticated;");
    expect(sql).toContain("grant all on table public.users to service_role;");
    expect(sql).toContain('drop policy if exists "users_insert_own" on public.users;');
    expect(sql).toContain('drop policy if exists "users_update_own" on public.users;');
    expect(sql).toContain('drop policy if exists "users_delete_own" on public.users;');
    expect(sql).toContain('create policy "users_select_own" on public.users');
    expect(sql).toContain("create or replace function public.protect_users_identity()");
    expect(sql).toContain("trg_users_protect_identity");

    // Must NOT modify any of the other 19 Phase 1 tables or Phase 2 Voice Engine tables
    for (const untouchedTable of [
      "user_settings",
      "series",
      "projects",
      "characters",
      "voice_profiles",
      "voice_auditions",
      "voice_audition_playback_sessions",
      "npc_voice_assignments",
      "cost_records",
      "provider_logs",
    ]) {
      expect(sql).not.toContain(`public.${untouchedTable}`);
    }
  });
});

describe("Single-Owner Security Hardening — Bootstrap, Login, Data API & API Enforcement", () => {
  beforeEach(() => {
    state.sessionUser = null;
    state.signInResponseUser = null;
    state.authUsersById = new Map([
      [OWNER_1_UUID, { id: OWNER_1_UUID, email: "owner@shaaproductions.studio" }],
      [OWNER_2_UUID, { id: OWNER_2_UUID, email: "intruder@example.com" }],
    ]);
    state.adminConfigured = true;
    state.users = [];
    state.ownerLoginAliases = [];
    state.userSettings = [];
    state.characters = [];
    state.voiceProfiles = [];
    state.auditions = [];
    state.npcAssignments = [];
    state.signOutCalls = 0;
    state.cookieSets = [];
    state.redirectTargets = [];
    state.storageUploads = [];
    state.authenticatedWriteDenials = [];
    state.authenticatedUserWrites = [];
    state.serviceRoleUserWrites = [];
    state.dbErrorOn = null;
    state.yieldBeforeUsersInsert = false;
  });

  it("allows the first owner to bootstrap via service_role and re-login cleanly without duplicate rows", async () => {
    const owner1 = {
      id: OWNER_1_UUID,
      email: "owner@shaa.studio",
      displayName: "SHAA Studio Owner",
    };

    // 1. First-ever bootstrap
    const first = await bootstrapOwnerStudioData(owner1);
    expect(first).toEqual({
      migrated: true,
      ownerAllowed: true,
      errorCode: null,
    });
    expect(state.users).toHaveLength(1);
    expect(state.users[0]).toMatchObject({
      id: OWNER_1_UUID,
      email: "owner@shaa.studio",
      role: "owner",
      is_active: true,
    });
    expect(state.userSettings).toHaveLength(1);
    expect(state.characters).toHaveLength(3);
    expect(state.voiceProfiles).toHaveLength(6);
    expect(state.voiceProfiles.every((vp) => vp.is_locked === false)).toBe(true);
    // Strict verification: ZERO authenticated writes to public.users; written solely via service_role
    expect(state.authenticatedUserWrites).toHaveLength(0);
    expect(state.serviceRoleUserWrites).toEqual([
      { op: "insert", id: OWNER_1_UUID },
    ]);

    // 2. Owner 1 re-login through login Server Action succeeds and redirects to "/"
    state.signInResponseUser = {
      id: OWNER_1_UUID,
      email: "owner@shaa.studio",
      displayName: "SHAA Founder",
    };
    const loginForm = new FormData();
    loginForm.set("email", "owner@shaa.studio");
    loginForm.set("password", "super-secret-password");

    await expect(signInOwnerAction({ error: null }, loginForm)).rejects.toThrow(
      "NEXT_REDIRECT:/"
    );
    expect(state.redirectTargets).toEqual(["/"]);
    expect(state.signOutCalls).toBe(0);
    expect(state.users).toHaveLength(1);
    expect(state.users[0]?.display_name).toBe("SHAA Founder");
    expect(state.characters).toHaveLength(3);
    expect(state.authenticatedUserWrites).toHaveLength(0);
    expect(state.serviceRoleUserWrites).toEqual([
      { op: "insert", id: OWNER_1_UUID },
      { op: "update", id: OWNER_1_UUID },
    ]);
  });

  it("rejects a second user at login UI with signOut and owner_mismatch, leaving owner profile intact", async () => {
    await bootstrapOwnerStudioData({
      id: OWNER_1_UUID,
      email: "owner@shaa.studio",
      displayName: "Owner 1",
    });

    state.signInResponseUser = {
      id: OWNER_2_UUID,
      email: "intruder@example.com",
      displayName: "Second Account",
    };
    const formData = new FormData();
    formData.set("email", "intruder@example.com");
    formData.set("password", "valid-second-password");

    const result = await signInOwnerAction({ error: null }, formData);
    expect(result).toEqual({ error: "owner_mismatch" });
    expect(state.signOutCalls).toBe(1);
    expect(state.sessionUser).toBeNull();
    expect(state.redirectTargets).toHaveLength(0);
    expect(state.users).toHaveLength(1);
    expect(state.users[0]?.id).toBe(OWNER_1_UUID);
  });

  it("rejects settings and mascot upload server actions when bootstrap.ownerAllowed is false with zero mutations", async () => {
    await bootstrapOwnerStudioData({
      id: OWNER_1_UUID,
      email: "owner@shaa.studio",
      displayName: "Owner 1",
    });

    // Simulate second authenticated user invoking Server Actions directly
    state.sessionUser = {
      id: OWNER_2_UUID,
      email: "intruder@example.com",
    };

    const settingsForm = new FormData();
    settingsForm.set("uiLanguage", "en");
    settingsForm.set("defaultVideoLanguage", "en");
    settingsForm.set("defaultResolution", "720p");
    settingsForm.set("defaultAspectRatio", "9:16");
    settingsForm.set("defaultPresenterSlug", "vara");
    settingsForm.set("renderWorkerMode", "cloud");

    const settingsRes = await updateStudioSettingsAction(null, settingsForm);
    expect(settingsRes.ok).toBe(false);
    expect(settingsRes.message).toMatch(/not the registered studio owner/i);
    expect(state.cookieSets).toHaveLength(0);
    expect(state.userSettings).toHaveLength(1);
    expect(state.signOutCalls).toBe(1);

    // Re-attach second user session for uploadMascotReferenceAction check
    state.sessionUser = {
      id: OWNER_2_UUID,
      email: "intruder@example.com",
    };
    const uploadForm = new FormData();
    uploadForm.set("slug", "neoz");
    uploadForm.set(
      "file",
      new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "neoz.png", {
        type: "image/png",
      })
    );

    const uploadRes = await uploadMascotReferenceAction(null, uploadForm);
    expect(uploadRes.ok).toBe(false);
    expect(uploadRes.message).toMatch(/not the registered studio owner/i);
    expect(state.storageUploads).toHaveLength(0);
    expect(state.signOutCalls).toBe(2);
  });

  it("rejects a second user across ALL /api/voice/* and /api/providers/verify endpoints with HTTP 403 and zero mutations", async () => {
    await bootstrapOwnerStudioData({
      id: OWNER_1_UUID,
      email: "owner@shaa.studio",
      displayName: "Owner 1",
    });

    // Authenticated as User 2 (not the registered single owner)
    state.sessionUser = {
      id: OWNER_2_UUID,
      email: "intruder@example.com",
    };

    const responses = await Promise.all([
      getAuditions(),
      postAuditions(
        new NextRequest("http://localhost/api/voice/auditions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            characterSlug: "neoz",
            characterName: "Neoz",
            voiceId: "Indonesian_ReservedYoungMan",
            scriptText: "Unauthorized audition attempt.",
            executionMode: "mock_preview",
          }),
        })
      ),
      patchEvaluate(
        new NextRequest(`http://localhost/api/voice/auditions/${AUDITION_UUID}/evaluate`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scores: { clarity: 5 } }),
        }),
        { params: Promise.resolve({ id: AUDITION_UUID }) }
      ),
      postPlayback(
        new NextRequest(`http://localhost/api/voice/auditions/${AUDITION_UUID}/playback`, {
          method: "POST",
        }),
        { params: Promise.resolve({ id: AUDITION_UUID }) }
      ),
      getAudio(
        new NextRequest(`http://localhost/api/voice/auditions/${AUDITION_UUID}/audio`, {
          headers: {
            "X-SHAA-Playback-Session": "11111111-1111-4111-8111-111111111111",
            "X-SHAA-Playback-Token": "a".repeat(64),
          },
        }),
        { params: Promise.resolve({ id: AUDITION_UUID }) }
      ),
      postCompletePlayback(
        new NextRequest(
          `http://localhost/api/voice/auditions/${AUDITION_UUID}/playback/complete`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              playbackSessionId: "11111111-1111-4111-8111-111111111111",
              playbackToken: "a".repeat(64),
            }),
          }
        ),
        { params: Promise.resolve({ id: AUDITION_UUID }) }
      ),
      postApproveBible(
        new NextRequest("http://localhost/api/voice/bible/approve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            targetMascot: "neoz",
            auditionId: AUDITION_UUID,
            candidateVoiceId: "Indonesian_ReservedYoungMan",
            candidateModelId: "minimax/speech-2.8-turbo",
            ownerExplicitlyApproved: true,
          }),
        })
      ),
      getNpcs(),
      postNpc(
        new NextRequest("http://localhost/api/voice/npcs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            npcName: "Unauthorized NPC",
            voiceId: "Indonesian_CaringMan",
          }),
        })
      ),
      deleteNpc(
        new NextRequest("http://localhost/api/voice/npcs?id=npc-1234", {
          method: "DELETE",
        })
      ),
      postVerifyProviders(),
    ]);

    for (const res of responses) {
      expect(res.status).toBe(403);
      const body = (await res.json()) as { code?: string };
      expect(body.code).toBe("OWNER_FORBIDDEN");
    }

    // Security headers must still be attached on playback/audio 403 responses
    expect(responses[3]?.headers.get("Cache-Control")).toBe("private, no-store");
    expect(responses[4]?.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(responses[5]?.headers.get("Cache-Control")).toBe("private, no-store");

    // Zero mutations occurred before verification rejected the second user
    expect(state.auditions).toHaveLength(0);
    expect(state.npcAssignments).toHaveLength(0);
    expect(state.storageUploads).toHaveLength(0);
  });

  it("denies direct authenticated INSERT, UPDATE, and DELETE on public.users while allowing service_role provisioning and authenticated own SELECT", async () => {
    const authClient = makeMockClient("authenticated");
    const serviceClient = makeMockClient("service_role");

    state.sessionUser = { id: OWNER_1_UUID, email: "owner@shaa.studio" };

    // Authenticated direct INSERT -> 42501 permission denied
    const directInsert = await authClient.from("users").insert({
      id: OWNER_1_UUID,
      email: "owner@shaa.studio",
      role: "owner",
    });
    expect(directInsert.error?.code).toBe("42501");

    // service_role CAN create the owner profile
    const serviceInsert = await serviceClient
      .from("users")
      .insert({
        id: OWNER_1_UUID,
        email: "owner@shaa.studio",
        display_name: "Owner 1",
        role: "owner",
        is_active: true,
      })
      .select("id, role")
      .single();
    expect(serviceInsert.error).toBeNull();
    expect(state.users).toHaveLength(1);

    // Authenticated SELECT own row succeeds
    const ownSelect = await authClient
      .from("users")
      .select("id, role")
      .eq("id", OWNER_1_UUID)
      .maybeSingle();
    expect(ownSelect.error).toBeNull();
    expect((ownSelect.data as { id?: string })?.id).toBe(OWNER_1_UUID);

    // Authenticated direct UPDATE & DELETE -> 42501 permission denied
    const directUpdate = await authClient
      .from("users")
      .update({ display_name: "Tampered" })
      .eq("id", OWNER_1_UUID);
    expect(directUpdate.error?.code).toBe("42501");

    const directDelete = await authClient
      .from("users")
      .delete()
      .eq("id", OWNER_1_UUID);
    expect(directDelete.error?.code).toBe("42501");
    expect(state.users).toHaveLength(1);
    expect(state.authenticatedWriteDenials).toHaveLength(3);
  });

  it("serializes two concurrent bootstraps via idx_users_single_owner (23505) so strictly ONE owner is created", async () => {
    state.yieldBeforeUsersInsert = true;

    const [resA, resB] = await Promise.all([
      bootstrapOwnerStudioData({
        id: OWNER_1_UUID,
        email: "owner1@shaa.studio",
        displayName: "Owner 1",
      }),
      bootstrapOwnerStudioData({
        id: OWNER_2_UUID,
        email: "owner2@shaa.studio",
        displayName: "Owner 2",
      }),
    ]);

    const allowedCount = [resA, resB].filter((r) => r.ownerAllowed).length;
    const conflictCount = [resA, resB].filter(
      (r) => !r.ownerAllowed && r.errorCode === "owner_conflict"
    ).length;

    expect(allowedCount).toBe(1);
    expect(conflictCount).toBe(1);
    expect(state.users).toHaveLength(1);
  });

  it("treats explicit PostgreSQL 23505 unique_violation strictly as owner_conflict, never success", async () => {
    state.dbErrorOn = {
      table: "users",
      op: "insert",
      error: {
        code: "23505",
        message: 'duplicate key value violates unique constraint "idx_users_single_owner"',
      },
    };

    const res = await bootstrapOwnerStudioData({
      id: OWNER_2_UUID,
      email: "race-loser@example.com",
      displayName: "Race Loser",
    });

    expect(res.ownerAllowed).toBe(false);
    expect(res.errorCode).toBe("owner_conflict");
    expect(state.users).toHaveLength(0);
  });

  it("never fails open on database errors or missing admin client during bootstrap, login, or API verification", async () => {
    // 1. DB error reading public.users in bootstrapOwnerStudioData -> ownerAllowed: false
    state.dbErrorOn = {
      table: "users",
      op: "select",
      error: { code: "08006", message: "connection failure" },
    };

    const dbErrBootstrap = await bootstrapOwnerStudioData({
      id: OWNER_1_UUID,
      email: "owner@shaa.studio",
      displayName: "Owner 1",
    });
    expect(dbErrBootstrap.ownerAllowed).toBe(false);
    expect(dbErrBootstrap.errorCode).toBe("database_error");

    // 2. Login UI on DB error -> signs out and returns bootstrap_failed (NEVER redirects in!)
    state.signInResponseUser = {
      id: OWNER_1_UUID,
      email: "owner@shaa.studio",
      displayName: "Owner 1",
    };
    const formData = new FormData();
    formData.set("email", "owner@shaa.studio");
    formData.set("password", "secret12345");
    const loginRes = await signInOwnerAction({ error: null }, formData);
    expect(loginRes).toEqual({ error: "bootstrap_failed" });
    expect(state.signOutCalls).toBe(1);
    expect(state.redirectTargets).toHaveLength(0);

    // 3. API verification on DB error -> HTTP 503 fail-closed
    state.sessionUser = { id: OWNER_1_UUID, email: "owner@shaa.studio" };
    const apiDbErr = await requireVerifiedOwnerApi();
    expect(apiDbErr.ok).toBe(false);
    if (!apiDbErr.ok) {
      expect(apiDbErr.response.status).toBe(503);
    }

    // 4. Unbootstrapped authenticated user (0 rows in public.users) -> HTTP 403
    state.dbErrorOn = null;
    const unbootstrappedApi = await requireVerifiedOwnerApi();
    expect(unbootstrappedApi.ok).toBe(false);
    if (!unbootstrappedApi.ok) {
      expect(unbootstrappedApi.response.status).toBe(403);
    }

    // 5. Missing admin client -> fail-closed on both bootstrap and API
    state.adminConfigured = false;
    const unconfiguredBootstrap = await bootstrapOwnerStudioData({
      id: OWNER_1_UUID,
      email: "owner@shaa.studio",
      displayName: "Owner 1",
    });
    expect(unconfiguredBootstrap.ownerAllowed).toBe(false);
    expect(unconfiguredBootstrap.errorCode).toBe("supabase_unconfigured");

    const unconfiguredApi = await requireVerifiedOwnerApi();
    expect(unconfiguredApi.ok).toBe(false);
    if (!unconfiguredApi.ok) {
      expect(unconfiguredApi.response.status).toBe(503);
    }

    // 6. Explicit error check on downstream bootstrap tables (user_settings, characters, voice_profiles)
    state.adminConfigured = true;
    state.users = [];
    state.dbErrorOn = {
      table: "user_settings",
      op: "upsert",
      error: { code: "42P01", message: "relation public.user_settings failed" },
    };
    const settingsErrRes = await bootstrapOwnerStudioData({
      id: OWNER_1_UUID,
      email: "owner@shaa.studio",
      displayName: "Owner 1",
    });
    expect(settingsErrRes.ownerAllowed).toBe(false);
    expect(settingsErrRes.errorCode).toBe("database_error");

    state.dbErrorOn = {
      table: "voice_profiles",
      op: "upsert",
      error: { code: "23503", message: "voice_profiles write error" },
    };
    const voiceProfileErrRes = await bootstrapOwnerStudioData({
      id: OWNER_1_UUID,
      email: "owner@shaa.studio",
      displayName: "Owner 1",
    });
    expect(voiceProfileErrRes.ownerAllowed).toBe(false);
    expect(voiceProfileErrRes.errorCode).toBe("database_error");

    // 7. Unauthenticated API request -> HTTP 401
    state.dbErrorOn = null;
    state.sessionUser = null;
    const unauthApi = await requireVerifiedOwnerApi();
    expect(unauthApi.ok).toBe(false);
    if (!unauthApi.ok) {
      expect(unauthApi.response.status).toBe(401);
    }
  });

  it("allows verified single owner to access Voice Engine APIs normally after bootstrap", async () => {
    await bootstrapOwnerStudioData({
      id: OWNER_1_UUID,
      email: "owner@shaa.studio",
      displayName: "Owner 1",
    });

    state.sessionUser = { id: OWNER_1_UUID, email: "owner@shaa.studio" };

    const getRes = await getAuditions();
    expect(getRes.status).toBe(200);
    const snapshot = (await getRes.json()) as {
      paidVoiceGenerationEnabled: boolean;
      mascotBible: Array<{ characterSlug: string; isLocked: boolean }>;
    };
    expect(snapshot.paidVoiceGenerationEnabled).toBe(false);
    expect(snapshot.mascotBible.map((m) => m.characterSlug)).toEqual([
      "neoz",
      "vara",
      "yuji",
    ]);
    expect(snapshot.mascotBible.every((m) => m.isLocked === false)).toBe(true);
  });

  it("verifies 20261206000004_owner_login_identity.sql enforces server-only single-owner alias mapping with zero password storage", () => {
    const aliasMigrationPath = path.resolve(
      process.cwd(),
      "supabase/migrations/20261206000004_owner_login_identity.sql"
    );
    const aliasSql = fs.readFileSync(aliasMigrationPath, "utf8");

    expect(aliasSql).toContain("create table if not exists public.owner_login_aliases");
    expect(aliasSql).toContain("references auth.users(id) on delete cascade");
    expect(aliasSql).toContain("idx_owner_login_aliases_username_unique");
    expect(aliasSql).toContain("idx_owner_login_aliases_single_owner");
    expect(aliasSql).toContain("alter table public.owner_login_aliases enable row level security;");
    expect(aliasSql).toContain("revoke all on table public.owner_login_aliases from public;");
    expect(aliasSql).toContain("revoke all on table public.owner_login_aliases from anon;");
    expect(aliasSql).toContain("revoke all on table public.owner_login_aliases from authenticated;");
    expect(aliasSql).toContain("grant all on table public.owner_login_aliases to service_role;");
    expect(aliasSql).toContain("v_owner_username text := 'ShaaProduction'");
    expect(aliasSql).not.toMatch(/insert\s+into\s+auth\.users/i);
    expect(aliasSql).not.toMatch(/encrypted_password/i);
  });

  it("supports logging in with username alias ShaaProduction (case-insensitive) via service_role while rejecting unknown, inactive, or mismatched aliases", async () => {
    state.ownerLoginAliases.push({
      id: crypto.randomUUID(),
      auth_user_id: OWNER_1_UUID,
      username: "ShaaProduction",
      username_normalized: "shaaproduction",
      is_single_owner: true,
      is_active: true,
    });

    // Authenticated direct SELECT on owner_login_aliases is strictly denied (42501)
    const authClient = makeMockClient("authenticated");
    const directAliasRead = await authClient.from("owner_login_aliases").select("*");
    expect(directAliasRead.error?.code).toBe("42501");

    // Server-side alias resolution succeeds for exact & case-insensitive username
    const resolvedExact = await resolveOwnerLoginEmail("ShaaProduction");
    expect(resolvedExact).toEqual({
      ok: true,
      email: "owner@shaaproductions.studio",
      resolvedFromAlias: true,
      expectedAuthUserId: OWNER_1_UUID,
    });

    const resolvedLower = await resolveOwnerLoginEmail("shaaproduction");
    expect(resolvedLower.ok).toBe(true);

    // Unknown username is rejected without leaking info
    const unknownRes = await resolveOwnerLoginEmail("UnknownUser");
    expect(unknownRes).toEqual({ ok: false, reason: "invalid_credentials" });

    // Full login Server Action succeeds using username `ShaaProduction`
    state.signInResponseUser = {
      id: OWNER_1_UUID,
      email: "owner@shaaproductions.studio",
      displayName: "SHAA Studio Owner",
    };
    const usernameForm = new FormData();
    usernameForm.set("identifier", "ShaaProduction");
    usernameForm.set("password", "owner-auth-password");

    await expect(signInOwnerAction({ error: null }, usernameForm)).rejects.toThrow(
      "NEXT_REDIRECT:/"
    );
    expect(state.users).toHaveLength(1);
    expect(state.users[0]?.id).toBe(OWNER_1_UUID);

    // Mismatched alias pointing to a second Auth account when Owner 1 is already in public.users -> owner_conflict
    state.ownerLoginAliases[0]!.auth_user_id = OWNER_2_UUID;
    const mismatchRes = await resolveOwnerLoginEmail("ShaaProduction");
    expect(mismatchRes).toEqual({ ok: false, reason: "owner_conflict" });
  });

  it("verifies verifyRegisteredOwnerOrBootstrap uses fast zero-write path for registered owner and stays fail-closed for second user or DB errors", async () => {
    // 1. When public.users is empty -> runs full bootstrap once
    const first = await verifyRegisteredOwnerOrBootstrap({
      id: OWNER_1_UUID,
      email: "owner@shaaproductions.studio",
      displayName: "SHAA Studio Owner",
    });
    expect(first).toEqual({ migrated: true, ownerAllowed: true, errorCode: null });
    expect(state.serviceRoleUserWrites).toHaveLength(1);

    // 2. Subsequent page navigations -> ZERO writes to public.users
    const second = await verifyRegisteredOwnerOrBootstrap({
      id: OWNER_1_UUID,
      email: "owner@shaaproductions.studio",
      displayName: "SHAA Studio Owner",
    });
    expect(second).toEqual({ migrated: true, ownerAllowed: true, errorCode: null });
    expect(state.serviceRoleUserWrites).toHaveLength(1);

    // 3. Second user -> rejected fail-closed with owner_conflict
    const intruder = await verifyRegisteredOwnerOrBootstrap({
      id: OWNER_2_UUID,
      email: "intruder@example.com",
      displayName: "Intruder",
    });
    expect(intruder.ownerAllowed).toBe(false);
    expect(intruder.errorCode).toBe("owner_conflict");

    // 4. DB error -> fail-closed with database_error
    state.dbErrorOn = {
      table: "users",
      op: "select",
      error: { code: "08006", message: "db unreachable" },
    };
    const dbErr = await verifyRegisteredOwnerOrBootstrap({
      id: OWNER_1_UUID,
      email: "owner@shaaproductions.studio",
      displayName: "SHAA Studio Owner",
    });
    expect(dbErr.ownerAllowed).toBe(false);
    expect(dbErr.errorCode).toBe("database_error");
  });
});
