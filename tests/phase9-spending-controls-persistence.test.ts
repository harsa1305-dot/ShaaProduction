import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SPENDING_CONTROLS,
  evaluateSpendingGuardrail,
  parseUserSettingsSpendingRow,
  SpendingControlsService,
  type SpendingControlsStore,
  type UserSettingsSpendingRow,
} from "@/lib/billing/spending-controls";
import { SupabaseSpendingControlsStore } from "@/lib/billing/spending-controls-repository";

const mockCreateAdminClient = vi.fn();
const mockCreateServerClient = vi.fn();
const mockRequireVerifiedOwnerApi = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseAdminClient: () => mockCreateAdminClient(),
  createSupabaseServerClient: () => mockCreateServerClient(),
}));

vi.mock("@/lib/supabase/owner-auth", () => ({
  requireVerifiedOwnerApi: (...args: unknown[]) => mockRequireVerifiedOwnerApi(...args),
}));

const OWNER_ID = "11111111-1111-4111-8111-111111111111";

/**
 * Simulates a persistent PostgreSQL `public.user_settings` table living outside
 * application process memory, so instantiating a brand-new `SpendingControlsService`
 * or reloading routes simulates a true serverless cold start / restart / redeploy.
 */
class MockPersistentUserSettingsDb implements SpendingControlsStore {
  public readonly rows = new Map<string, UserSettingsSpendingRow>();
  public schemaMigrated = true;
  public forceDbError: string | null = null;
  public loadCalls = 0;
  public saveCalls = 0;

  async loadForOwner(ownerId: string) {
    this.loadCalls += 1;
    if (this.forceDbError) {
      return {
        schemaReady: true,
        available: false,
        row: null,
        errorMessage: this.forceDbError,
      };
    }
    if (!this.schemaMigrated) {
      return {
        schemaReady: false,
        available: true,
        row: null,
        errorMessage: 'column user_settings.spending_per_job_cap_usd does not exist',
      };
    }
    const existing = this.rows.get(ownerId) ?? null;
    return {
      schemaReady: true,
      available: true,
      row: existing ? { ...existing } : null,
    };
  }

  async saveForOwner(
    ownerId: string,
    config: {
      perJobCapUsd: number | null;
      monthlyCapUsd: number | null;
      perJobCapIdr: number | null;
      monthlyCapIdr: number | null;
      warningThresholdPct: number | null;
      hardStopEnabled: boolean;
      updatedAt: string | null;
    }
  ) {
    this.saveCalls += 1;
    if (this.forceDbError) {
      return {
        persisted: false,
        schemaReady: true,
        row: null,
        errorMessage: this.forceDbError,
      };
    }
    if (!this.schemaMigrated) {
      return {
        persisted: false,
        schemaReady: false,
        row: null,
        errorMessage: 'column user_settings.spending_per_job_cap_usd does not exist',
      };
    }
    const persistedRow: UserSettingsSpendingRow = {
      spending_per_job_cap_usd: config.perJobCapUsd,
      spending_monthly_cap_usd: config.monthlyCapUsd,
      spending_per_job_cap_idr: config.perJobCapIdr,
      spending_monthly_cap_idr: config.monthlyCapIdr,
      spending_warning_threshold_pct: config.warningThresholdPct,
      spending_hard_stop_enabled: config.hardStopEnabled,
      spending_controls_updated_at: config.updatedAt ?? new Date().toISOString(),
    };
    this.rows.set(ownerId, persistedRow);
    return {
      persisted: true,
      schemaReady: true,
      row: { ...persistedRow },
    };
  }
}

/**
 * Builds a minimal mock Supabase client wired to a persistent in-test map representing
 * `public.user_settings`, to exercise `SupabaseSpendingControlsStore` AND the real
 * Next.js route handlers (`GET` & `POST /api/billing/spending-controls`) across cold starts.
 */
function buildMockSupabaseUserSettingsClient(state: {
  rows: Map<string, Record<string, unknown>>;
  schemaMigrated: boolean;
  dbOutage: boolean;
}) {
  return {
    from(table: string) {
      if (table !== "user_settings") {
        throw new Error(`Unexpected table queried: ${table}`);
      }
      return {
        select() {
          return {
            eq(_col: string, val: string) {
              return {
                async maybeSingle() {
                  if (state.dbOutage) {
                    return {
                      data: null,
                      error: { code: "08006", message: "connection failure" },
                    };
                  }
                  if (!state.schemaMigrated) {
                    return {
                      data: null,
                      error: {
                        code: "42703",
                        message: "column user_settings.spending_per_job_cap_usd does not exist",
                      },
                    };
                  }
                  const row = state.rows.get(val) ?? null;
                  return { data: row ? { ...row } : null, error: null };
                },
              };
            },
          };
        },
        upsert(payload: Record<string, unknown>) {
          return {
            select() {
              return {
                async single() {
                  if (state.dbOutage) {
                    return {
                      data: null,
                      error: { code: "08006", message: "connection failure" },
                    };
                  }
                  if (!state.schemaMigrated) {
                    return {
                      data: null,
                      error: {
                        code: "PGRST204",
                        message:
                          "Could not find the 'spending_per_job_cap_usd' column of 'user_settings' in the schema cache",
                      },
                    };
                  }
                  const userId = String(payload.user_id);
                  const merged = { ...(state.rows.get(userId) ?? {}), ...payload };
                  state.rows.set(userId, merged);
                  return { data: { ...merged }, error: null };
                },
              };
            },
          };
        },
      };
    },
  };
}

describe("Prioritas 1 — Persistent Owner Spending Controls (Zero In-Memory Truth, Cold-Start Safe)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireVerifiedOwnerApi.mockResolvedValue({
      ok: true,
      ownerId: OWNER_ID,
      email: "owner@shaa.local",
    });
  });

  it("removes ownerControlsCache / in-memory Map as source of truth from spending-controls modules", () => {
    const domainSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/billing/spending-controls.ts"),
      "utf8"
    );
    const repoSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/billing/spending-controls-repository.ts"),
      "utf8"
    );
    expect(domainSrc).not.toContain("ownerControlsCache");
    expect(domainSrc).not.toMatch(/new\s+Map\s*</);
    expect(repoSrc).not.toContain("ownerControlsCache");
    expect(repoSrc).not.toMatch(/new\s+Map\s*</);
  });

  it("enforces unlimited owner spending policy across restarts with zero hidden fallback caps", async () => {
    const persistentDb = new MockPersistentUserSettingsDb();
    const prodEnv = { VERCEL: "1", VERCEL_ENV: "production", NODE_ENV: "production" };

    // Process boot #1: unlimited policy with zero hidden $10/$100/Rp250k fallback caps
    const boot1Service = new SpendingControlsService({
      store: persistentDb,
      envSource: prodEnv,
      now: () => new Date("2026-12-11T10:00:00.000Z"),
    });
    const initial = await boot1Service.load(OWNER_ID);
    expect(initial).toEqual({
      ...DEFAULT_SPENDING_CONTROLS,
      mode: "unlimited",
      capsEnforced: false,
      perJobCapUsd: null,
      monthlyCapUsd: null,
      perJobCapIdr: null,
      monthlyCapIdr: null,
      warningThresholdPct: null,
      hardStopEnabled: false,
      persistenceStatus: "unlimited",
    });

    // Save call never re-imposes legacy caps
    const saveRes = await boot1Service.save(OWNER_ID, {
      perJobCapUsd: 3.5,
      monthlyCapUsd: 25,
      perJobCapIdr: 80_000,
      monthlyCapIdr: 400_000,
      warningThresholdPct: 75,
      hardStopEnabled: true,
    });
    expect(saveRes.saved).toBe(true);
    expect(saveRes.code).toBe("UNLIMITED_POLICY_ACTIVE");
    expect(saveRes.controls.capsEnforced).toBe(false);
    expect(saveRes.controls.perJobCapUsd).toBeNull();
    expect(saveRes.controls.hardStopEnabled).toBe(false);

    // Process boot #2: still unlimited with zero caps enforced
    const boot2Service = new SpendingControlsService({
      store: persistentDb,
      envSource: prodEnv,
      now: () => new Date("2026-12-12T08:00:00.000Z"),
    });
    const reloaded = await boot2Service.load(OWNER_ID);
    expect(reloaded.perJobCapUsd).toBeNull();
    expect(reloaded.monthlyCapUsd).toBeNull();
    expect(reloaded.perJobCapIdr).toBeNull();
    expect(reloaded.monthlyCapIdr).toBeNull();
    expect(reloaded.hardStopEnabled).toBe(false);
    expect(reloaded.source).toBe("unlimited_owner");
    expect(reloaded.persistenceStatus).toBe("unlimited");

    // High USD and IDR spend is always allowed and accurately tracked without caps
    const usdCheck = evaluateSpendingGuardrail({
      config: reloaded,
      currency: "USD",
      projectedJobCost: 500,
      currentMonthSpend: 5_000,
    });
    expect(usdCheck.decision).toBe("allow");
    expect(usdCheck.reasonCode).toBe("UNLIMITED_OWNER_SPENDING");
    expect(usdCheck.projectedMonthlySpend).toBe(5_500);

    const idrCheck = evaluateSpendingGuardrail({
      config: reloaded,
      currency: "IDR",
      projectedJobCost: 10_000_000,
      currentMonthSpend: 25_000_000,
    });
    expect(idrCheck.decision).toBe("allow");
    expect(idrCheck.reasonCode).toBe("UNLIMITED_OWNER_SPENDING");
    expect(idrCheck.projectedMonthlySpend).toBe(35_000_000);
  });

  it("ignores legacy DB spending rows and never blocks owner spending due to migration/DB cap state", async () => {
    const db = new MockPersistentUserSettingsDb();
    const prodEnv = { VERCEL: "1", VERCEL_ENV: "production", NODE_ENV: "production" };

    db.schemaMigrated = false;
    const preMigService = new SpendingControlsService({ store: db, envSource: prodEnv });
    const preMigLoad = await preMigService.load(OWNER_ID);
    expect(preMigLoad.persistenceStatus).toBe("unlimited");
    expect(preMigLoad.hardStopEnabled).toBe(false);
    expect(preMigLoad.perJobCapUsd).toBeNull();
    expect(preMigLoad.perJobCapIdr).toBeNull();

    // Historical row with legacy cap values still resolves to unlimited policy
    const legacyParse = parseUserSettingsSpendingRow({
      spending_per_job_cap_usd: 10,
      spending_monthly_cap_usd: 100,
      spending_per_job_cap_idr: 250_000,
      spending_monthly_cap_idr: 2_500_000,
      spending_warning_threshold_pct: 80,
      spending_hard_stop_enabled: true,
      spending_controls_updated_at: "2026-12-11T10:00:00.000Z",
    });
    expect(legacyParse.kind).toBe("unlimited");
    expect(legacyParse.config.capsEnforced).toBe(false);
    expect(legacyParse.config.perJobCapUsd).toBeNull();
    expect(legacyParse.config.hardStopEnabled).toBe(false);
  });

  it("exercises GET/POST /api/billing/spending-controls with owner-only auth and unlimited owner response", async () => {
    const dbState = {
      rows: new Map<string, Record<string, unknown>>(),
      schemaMigrated: true,
      dbOutage: false,
    };
    const mockClient = buildMockSupabaseUserSettingsClient(dbState);
    mockCreateAdminClient.mockReturnValue(mockClient);
    mockCreateServerClient.mockResolvedValue(mockClient);

    const store1 = new SupabaseSpendingControlsStore();
    const svc1 = new SpendingControlsService({
      store: store1,
      envSource: { NODE_ENV: "development" },
    });
    const saved = await svc1.save(OWNER_ID, {
      perJobCapUsd: null,
      monthlyCapUsd: null,
      perJobCapIdr: null,
      monthlyCapIdr: null,
      warningThresholdPct: null,
      hardStopEnabled: false,
    });
    expect(saved.saved).toBe(true);
    expect(saved.controls.capsEnforced).toBe(false);

    const route = await import("@/app/api/billing/spending-controls/route");
    const getRes = await route.GET();
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      capsEnforced: boolean;
      controls: {
        mode: string;
        perJobCapUsd: number | null;
        monthlyCapIdr: number | null;
        hardStopEnabled: boolean;
        source: string;
        persistenceStatus: string;
      };
    };
    expect(getBody.capsEnforced).toBe(false);
    expect(getBody.controls.mode).toBe("unlimited");
    expect(getBody.controls.perJobCapUsd).toBeNull();
    expect(getBody.controls.monthlyCapIdr).toBeNull();
    expect(getBody.controls.hardStopEnabled).toBe(false);
    expect(getBody.controls.source).toBe("unlimited_owner");
    expect(getBody.controls.persistenceStatus).toBe("unlimited");

    const postRes = await route.POST(
      new NextRequest("http://localhost/api/billing/spending-controls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    expect(postRes.status).toBe(200);
    const postBody = (await postRes.json()) as {
      ok: boolean;
      capsEnforced: boolean;
      code: string;
    };
    expect(postBody.ok).toBe(true);
    expect(postBody.capsEnforced).toBe(false);
    expect(postBody.code).toBe("UNLIMITED_POLICY_ACTIVE");
  });

  it("audits migration 20261206000011_owner_spending_controls.sql as strictly additive, non-destructive, table-free, and Postgres best-practice compliant", () => {
    const rawSql = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "supabase/migrations/20261206000011_owner_spending_controls.sql"
      ),
      "utf8"
    );
    const sqlNoComments = rawSql
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .toLowerCase();

    expect(rawSql).toContain("DO NOT EXECUTE WITHOUT OWNER REVIEW");
    expect(sqlNoComments).toContain("begin;");
    expect(sqlNoComments).toContain("commit;");
    // ZERO new tables, ZERO destructive operations
    expect(sqlNoComments).not.toMatch(/\bcreate\s+table\b/);
    expect(sqlNoComments).not.toMatch(/\bdrop\s+table\b/);
    expect(sqlNoComments).not.toMatch(/\btruncate\b/);
    expect(sqlNoComments).not.toMatch(/\bdelete\s+from\b/);
    // Alters ONLY existing public.user_settings with exact Postgres types
    expect(sqlNoComments).toContain("alter table public.user_settings");
    expect(sqlNoComments).toContain("spending_per_job_cap_usd numeric(12, 4)");
    expect(sqlNoComments).toContain("spending_monthly_cap_usd numeric(14, 4)");
    expect(sqlNoComments).toContain("spending_per_job_cap_idr numeric(16, 2)");
    expect(sqlNoComments).toContain("spending_monthly_cap_idr numeric(16, 2)");
    expect(sqlNoComments).toContain("spending_warning_threshold_pct smallint");
    expect(sqlNoComments).toContain("spending_hard_stop_enabled boolean");
    expect(sqlNoComments).toContain("spending_controls_updated_at timestamptz");
    // Idempotent pg_constraint guards for all 4 CHECK constraints
    expect(sqlNoComments).toContain("chk_user_settings_spending_all_or_none");
    expect(sqlNoComments).toContain("chk_user_settings_spending_usd_bounds");
    expect(sqlNoComments).toContain("chk_user_settings_spending_idr_bounds");
    expect(sqlNoComments).toContain("chk_user_settings_spending_warning_pct");
    expect(sqlNoComments).toContain("pg_catalog.pg_constraint");
    // Hardening trigger protecting spending_* from direct authenticated/anon writes
    expect(sqlNoComments).toContain("create or replace function public.protect_user_settings_spending_controls()");
    expect(sqlNoComments).toContain("security invoker");
    expect(sqlNoComments).toContain("set search_path = ''");
    expect(sqlNoComments).toContain("current_user in ('authenticated', 'anon')");
    expect(sqlNoComments).toContain("using errcode = '42501'");
    expect(sqlNoComments).toContain("drop trigger if exists trg_user_settings_protect_spending on public.user_settings;");
    expect(sqlNoComments).toContain("create trigger trg_user_settings_protect_spending");
    expect(sqlNoComments).toContain("before insert or update or delete on public.user_settings");
    expect(sqlNoComments).toContain("elsif tg_op = 'delete' then");
    expect(sqlNoComments).toContain("if tg_op = 'delete' then");
    expect(sqlNoComments).toContain("return old;");
    // Compatible with deferred 000007 (does NOT revoke table-level grants on user_settings)
    expect(sqlNoComments).not.toMatch(/\brevoke\b/);
    // Zero backup tables & zero destructive DROP COLUMN statements in migration
    expect(sqlNoComments).not.toMatch(/\bdrop\s+column\b/);
  });

  it("enforces protect_user_settings_spending_controls() across authenticated, anon, service_role, and FK cascade for INSERT, UPDATE, DELETE, and ON CONFLICT DO UPDATE", () => {
    type DbRole = "authenticated" | "anon" | "service_role" | "postgres";
    interface SimulatedUserSettingsRow {
      user_id: string;
      ui_language: string;
      default_video_language: string;
      default_resolution: string;
      default_aspect_ratio: string;
      default_presenter_slug: string;
      render_worker_mode: string;
      spending_per_job_cap_usd: number | null;
      spending_monthly_cap_usd: number | null;
      spending_per_job_cap_idr: number | null;
      spending_monthly_cap_idr: number | null;
      spending_warning_threshold_pct: number | null;
      spending_hard_stop_enabled: boolean | null;
      spending_controls_updated_at: string | null;
    }

    const SPENDING_KEYS = [
      "spending_per_job_cap_usd",
      "spending_monthly_cap_usd",
      "spending_per_job_cap_idr",
      "spending_monthly_cap_idr",
      "spending_warning_threshold_pct",
      "spending_hard_stop_enabled",
      "spending_controls_updated_at",
    ] as const;

    const defaultsRow = (userId: string): SimulatedUserSettingsRow => ({
      user_id: userId,
      ui_language: "id",
      default_video_language: "id",
      default_resolution: "1080p",
      default_aspect_ratio: "16:9",
      default_presenter_slug: "neoz",
      render_worker_mode: "local",
      spending_per_job_cap_usd: null,
      spending_monthly_cap_usd: null,
      spending_per_job_cap_idr: null,
      spending_monthly_cap_idr: null,
      spending_warning_threshold_pct: null,
      spending_hard_stop_enabled: null,
      spending_controls_updated_at: null,
    });

    const enforceTriggerAndChecks = (
      role: DbRole,
      op: "INSERT" | "UPDATE" | "DELETE",
      oldRow: SimulatedUserSettingsRow | null,
      newRow: SimulatedUserSettingsRow | null
    ): SimulatedUserSettingsRow | null => {
      // Mirrors `public.protect_user_settings_spending_controls()` exactly
      if (role === "authenticated" || role === "anon") {
        if (op === "INSERT" && newRow) {
          for (const key of SPENDING_KEYS) {
            if (newRow[key] !== null) {
              const err = new Error(`42501: ${role} cannot INSERT ${key}`);
              (err as Error & { code: string }).code = "42501";
              throw err;
            }
          }
        } else if (op === "UPDATE" && oldRow && newRow) {
          for (const key of SPENDING_KEYS) {
            if (newRow[key] !== oldRow[key]) {
              const err = new Error(`42501: ${role} cannot UPDATE ${key}`);
              (err as Error & { code: string }).code = "42501";
              throw err;
            }
          }
        } else if (op === "DELETE") {
          const err = new Error(
            `42501: Direct DELETE on public.user_settings is prohibited for ${role}`
          );
          (err as Error & { code: string }).code = "42501";
          throw err;
        }
      }

      if (op === "DELETE") {
        // Mirrors `IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;`
        return oldRow;
      }

      if (!newRow) return null;

      // Mirrors the 4 CHECK constraints in 000011
      const allNull = SPENDING_KEYS.every((k) => newRow[k] === null);
      const allNonNull = SPENDING_KEYS.every((k) => newRow[k] !== null);
      if (!allNull && !allNonNull) {
        throw new Error("23514: chk_user_settings_spending_all_or_none");
      }
      if (allNonNull) {
        if (
          newRow.spending_per_job_cap_usd! < 0.1 ||
          newRow.spending_per_job_cap_usd! > 10000 ||
          newRow.spending_monthly_cap_usd! < 0.5 ||
          newRow.spending_monthly_cap_usd! > 100000 ||
          newRow.spending_monthly_cap_usd! < newRow.spending_per_job_cap_usd!
        ) {
          throw new Error("23514: chk_user_settings_spending_usd_bounds");
        }
        if (
          newRow.spending_per_job_cap_idr! < 1000 ||
          newRow.spending_per_job_cap_idr! > 100000000 ||
          newRow.spending_monthly_cap_idr! < 5000 ||
          newRow.spending_monthly_cap_idr! > 500000000 ||
          newRow.spending_monthly_cap_idr! < newRow.spending_per_job_cap_idr!
        ) {
          throw new Error("23514: chk_user_settings_spending_idr_bounds");
        }
        if (
          newRow.spending_warning_threshold_pct! < 50 ||
          newRow.spending_warning_threshold_pct! > 99
        ) {
          throw new Error("23514: chk_user_settings_spending_warning_pct");
        }
      }
      return newRow;
    };

    const table = new Map<string, SimulatedUserSettingsRow>();

    const execDelete = (role: DbRole, userId: string) => {
      const existing = table.get(userId);
      if (!existing) return null;
      const deleted = enforceTriggerAndChecks(role, "DELETE", existing, null);
      if (!deleted) return null; // PostgreSQL cancels BEFORE DELETE if trigger returns NULL!
      table.delete(userId);
      return { ...deleted };
    };

    const execInsert = (role: DbRole, patch: Partial<SimulatedUserSettingsRow> & { user_id: string }) => {
      if (table.has(patch.user_id)) throw new Error("23505: duplicate user_id");
      const candidate: SimulatedUserSettingsRow = { ...defaultsRow(patch.user_id), ...patch };
      enforceTriggerAndChecks(role, "INSERT", null, candidate);
      table.set(patch.user_id, candidate);
      return { ...candidate };
    };

    const execUpdate = (role: DbRole, userId: string, patch: Partial<SimulatedUserSettingsRow>) => {
      const existing = table.get(userId);
      if (!existing) throw new Error("Row not found");
      const candidate: SimulatedUserSettingsRow = { ...existing, ...patch };
      enforceTriggerAndChecks(role, "UPDATE", existing, candidate);
      table.set(userId, candidate);
      return { ...candidate };
    };

    // Mirrors PostgreSQL exact ON CONFLICT (user_id) DO UPDATE trigger order:
    // 1) BEFORE INSERT fires on proposed inserted tuple
    // 2) On conflict, BEFORE UPDATE fires on (OLD, OLD + updateSet)
    const execUpsertOnConflictUserId = (
      role: DbRole,
      insertValues: Partial<SimulatedUserSettingsRow> & { user_id: string },
      conflictUpdateSet: Partial<SimulatedUserSettingsRow>
    ) => {
      const proposedInsert: SimulatedUserSettingsRow = {
        ...defaultsRow(insertValues.user_id),
        ...insertValues,
      };
      enforceTriggerAndChecks(role, "INSERT", null, proposedInsert);
      const existing = table.get(insertValues.user_id);
      if (!existing) {
        table.set(insertValues.user_id, proposedInsert);
        return { ...proposedInsert };
      }
      const updated: SimulatedUserSettingsRow = { ...existing, ...conflictUpdateSet };
      enforceTriggerAndChecks(role, "UPDATE", existing, updated);
      table.set(insertValues.user_id, updated);
      return { ...updated };
    };

    // 1) `authenticated` INSERT via settings/actions.ts (6 studio preferences, spending_* NULL) -> ALLOWED
    const row1 = execInsert("authenticated", {
      user_id: OWNER_ID,
      ui_language: "id",
      default_video_language: "id",
      default_resolution: "1080p",
      default_aspect_ratio: "16:9",
      default_presenter_slug: "neoz",
      render_worker_mode: "local",
    });
    expect(row1.spending_per_job_cap_usd).toBeNull();

    // 2) `authenticated` direct INSERT on another row with spending_* populated -> REJECTED (42501)
    expect(() =>
      execInsert("authenticated", {
        user_id: "22222222-2222-4222-8222-222222222222",
        spending_per_job_cap_usd: 99,
        spending_monthly_cap_usd: 999,
        spending_per_job_cap_idr: 500_000,
        spending_monthly_cap_idr: 5_000_000,
        spending_warning_threshold_pct: 80,
        spending_hard_stop_enabled: false,
        spending_controls_updated_at: "2026-12-12T00:00:00.000Z",
      })
    ).toThrow(/42501/);

    // 3) `service_role` ON CONFLICT DO UPDATE (SupabaseSpendingControlsStore.saveForOwner) -> ALLOWED
    const afterServiceUpsert = execUpsertOnConflictUserId(
      "service_role",
      {
        user_id: OWNER_ID,
        spending_per_job_cap_usd: 4.5,
        spending_monthly_cap_usd: 45,
        spending_per_job_cap_idr: 120_000,
        spending_monthly_cap_idr: 1_200_000,
        spending_warning_threshold_pct: 85,
        spending_hard_stop_enabled: true,
        spending_controls_updated_at: "2026-12-12T00:00:00.000Z",
      },
      {
        spending_per_job_cap_usd: 4.5,
        spending_monthly_cap_usd: 45,
        spending_per_job_cap_idr: 120_000,
        spending_monthly_cap_idr: 1_200_000,
        spending_warning_threshold_pct: 85,
        spending_hard_stop_enabled: true,
        spending_controls_updated_at: "2026-12-12T00:00:00.000Z",
      }
    );
    expect(afterServiceUpsert.spending_per_job_cap_usd).toBe(4.5);
    expect(afterServiceUpsert.ui_language).toBe("id");

    // 4) `authenticated` settings/actions.ts ON CONFLICT DO UPDATE (6 prefs only) -> ALLOWED & preserves spending_*!
    const afterSettingsUpsert = execUpsertOnConflictUserId(
      "authenticated",
      {
        user_id: OWNER_ID,
        ui_language: "en",
        default_video_language: "id",
        default_resolution: "1080p",
        default_aspect_ratio: "9:16",
        default_presenter_slug: "vara",
        render_worker_mode: "local",
      },
      {
        ui_language: "en",
        default_video_language: "id",
        default_resolution: "1080p",
        default_aspect_ratio: "9:16",
        default_presenter_slug: "vara",
        render_worker_mode: "local",
      }
    );
    expect(afterSettingsUpsert.ui_language).toBe("en");
    expect(afterSettingsUpsert.default_presenter_slug).toBe("vara");
    // Saved spending controls remain completely untouched!
    expect(afterSettingsUpsert.spending_per_job_cap_usd).toBe(4.5);
    expect(afterSettingsUpsert.spending_hard_stop_enabled).toBe(true);

    // 5) `authenticated` direct UPDATE of general prefs -> ALLOWED
    const afterAuthPrefUpdate = execUpdate("authenticated", OWNER_ID, {
      default_presenter_slug: "yuji",
    });
    expect(afterAuthPrefUpdate.default_presenter_slug).toBe("yuji");
    expect(afterAuthPrefUpdate.spending_monthly_cap_idr).toBe(1_200_000);

    // 6) `authenticated` direct UPDATE trying to disable hardStop or raise cap -> REJECTED (42501)
    expect(() =>
      execUpdate("authenticated", OWNER_ID, { spending_hard_stop_enabled: false })
    ).toThrow(/42501/);
    expect(() =>
      execUpdate("authenticated", OWNER_ID, { spending_per_job_cap_usd: 500 })
    ).toThrow(/42501/);

    // 7) `authenticated` ON CONFLICT DO UPDATE sneaking spending_* into DO UPDATE -> REJECTED (42501)
    expect(() =>
      execUpsertOnConflictUserId(
        "authenticated",
        { user_id: OWNER_ID, ui_language: "id" },
        { ui_language: "id", spending_hard_stop_enabled: false }
      )
    ).toThrow(/42501/);

    // 8) `service_role` direct UPDATE with valid bounds -> ALLOWED; invalid bounds -> REJECTED (23514)
    const afterServiceUpdate = execUpdate("service_role", OWNER_ID, {
      spending_per_job_cap_usd: 8,
      spending_monthly_cap_usd: 80,
    });
    expect(afterServiceUpdate.spending_per_job_cap_usd).toBe(8);
    expect(() =>
      execUpdate("service_role", OWNER_ID, {
        spending_per_job_cap_usd: 90,
        spending_monthly_cap_usd: 80, // monthly < per_job
      })
    ).toThrow(/23514/);

    // 9) `authenticated` & `anon` direct DELETE attempt to wipe spending controls -> REJECTED (42501)!
    expect(() => execDelete("authenticated", OWNER_ID)).toThrow(/42501/);
    expect(() => execDelete("anon", OWNER_ID)).toThrow(/42501/);
    // Row and tightened spending caps remain completely intact!
    expect(table.get(OWNER_ID)?.spending_per_job_cap_usd).toBe(8);
    expect(table.get(OWNER_ID)?.spending_hard_stop_enabled).toBe(true);

    // 10) `service_role` administrative DELETE -> ALLOWED (`RETURN OLD` works properly)
    const deletedByAdmin = execDelete("service_role", OWNER_ID);
    expect(deletedByAdmin?.user_id).toBe(OWNER_ID);
    expect(table.has(OWNER_ID)).toBe(false);

    // 11) Legitimate owner account removal via FK `ON DELETE CASCADE` (RI trigger runs as `postgres` table owner) -> ALLOWED!
    execInsert("authenticated", { user_id: OWNER_ID, ui_language: "id" });
    execUpdate("service_role", OWNER_ID, {
      spending_per_job_cap_usd: 5,
      spending_monthly_cap_usd: 50,
      spending_per_job_cap_idr: 100_000,
      spending_monthly_cap_idr: 1_000_000,
      spending_warning_threshold_pct: 80,
      spending_hard_stop_enabled: true,
      spending_controls_updated_at: "2026-12-12T00:00:00.000Z",
    });
    const deletedByFkCascade = execDelete("postgres", OWNER_ID);
    expect(deletedByFkCascade?.user_id).toBe(OWNER_ID);
    expect(table.has(OWNER_ID)).toBe(false);
  });
});
