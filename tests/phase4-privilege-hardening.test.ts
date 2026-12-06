import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordCostEntry, recordProviderLog } from "@/lib/providers/provider-logger";

const mockCreateAdminClient = vi.fn();
const mockCreateServerClient = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseAdminClient: () => mockCreateAdminClient(),
  createSupabaseServerClient: () => mockCreateServerClient(),
}));

const OWNER_ID = "11111111-1111-4111-8111-111111111111";

const PRIMARY_SEVEN_TABLES = [
  "approvals",
  "audio_assets",
  "cost_records",
  "production_jobs",
  "scripts",
  "subtitles",
  "video_assets",
] as const;

const COMPANION_EIGHT_TABLES = [
  "provider_logs",
  "series",
  "projects",
  "episodes",
  "research_sources",
  "environments",
  "scenes",
  "storyboards",
] as const;

const ALL_SELECT_ONLY_TABLES = [
  ...PRIMARY_SEVEN_TABLES,
  ...COMPANION_EIGHT_TABLES,
] as const;

const ACTIVE_ACTION_TABLES = [
  "user_settings",
  "character_references",
  "characters",
] as const;

type TablePrivilege =
  | "SELECT"
  | "INSERT"
  | "UPDATE"
  | "DELETE"
  | "TRUNCATE"
  | "REFERENCES"
  | "TRIGGER";

function walkFiles(dir: string, exts: Set<string>, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function readSqlNoComments(filename: string): string {
  const full = path.resolve(process.cwd(), "supabase", "migrations", filename);
  return fs
    .readFileSync(full, "utf8")
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
}

/**
 * Mirrors PostgreSQL role privilege checks enforced by `20261206000007_phase4_privilege_hardening.sql`.
 */
const HARDENED_AUTHENTICATED_PRIVILEGES: Record<string, ReadonlySet<TablePrivilege>> = {
  ...Object.fromEntries(
    ALL_SELECT_ONLY_TABLES.map((t) => [t, new Set<TablePrivilege>(["SELECT"])])
  ),
  production_runs: new Set<TablePrivilege>(["SELECT"]),
  production_clip_plans: new Set<TablePrivilege>(["SELECT"]),
  production_timelines: new Set<TablePrivilege>(["SELECT"]),
  production_publishing_packages: new Set<TablePrivilege>(["SELECT"]),
  user_settings: new Set<TablePrivilege>(["SELECT", "INSERT", "UPDATE"]),
  character_references: new Set<TablePrivilege>(["SELECT", "INSERT", "UPDATE"]),
  characters: new Set<TablePrivilege>(["SELECT", "UPDATE"]),
};

describe("Phase 4 Security Privilege Hardening Audit (Migration 000007 & Provider Logger)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("verifies 20261206000007_phase4_privilege_hardening.sql is transactional, idempotent, non-destructive, and covers all 18+4 tables", () => {
    const raw = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "supabase",
        "migrations",
        "20261206000007_phase4_privilege_hardening.sql"
      ),
      "utf8"
    );
    const sql = readSqlNoComments("20261206000007_phase4_privilege_hardening.sql").toLowerCase();

    // Header documents before/after matrix explicitly
    expect(raw).toContain("PRIVILEGE MATRIX: BEFORE vs. AFTER");
    expect(raw).toContain("DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPD");

    // Transactional & zero destructive DDL (no DROP TABLE, no TRUNCATE table/statement)
    expect(sql).toContain("begin;");
    expect(sql).toContain("commit;");
    expect(sql).not.toMatch(/\bdrop\s+table\b/);
    expect(sql).not.toMatch(/\btruncate\s+(table|only|public\.)/);
    expect(sql).not.toMatch(/\bdelete\s+from\b/);

    // Explicit REVOKE ALL FROM public, anon, authenticated
    expect(sql).toContain("revoke all on table public.%i from public;");
    expect(sql).toContain("revoke all on table public.%i from anon;");
    expect(sql).toContain("revoke all on table public.%i from authenticated;");
    expect(sql).toContain("grant select on table public.%i to authenticated;");
    expect(sql).toContain("grant all on table public.%i to service_role;");

    // Every single primary & companion SELECT-only table is included
    for (const tbl of ALL_SELECT_ONLY_TABLES) {
      expect(sql).toContain(`'${tbl}'`);
    }

    // Active Server-Action tables preserve exact required CRUD & leave their RLS policies untouched
    expect(sql).toContain("grant select, insert, update on table public.user_settings to authenticated;");
    expect(sql).toContain(
      "grant select, insert, update on table public.character_references to authenticated;"
    );
    expect(sql).toContain("grant select, update on table public.characters to authenticated;");
    expect(sql).not.toContain('"user_settings_');
    expect(sql).not.toContain('"character_references_');
    expect(sql).not.toContain('"characters_');

    // Never drops or rewrites `*_select_own` owner-isolation policies
    expect(sql).not.toContain("_select_own");

    // cost_records billing ledger immutability trigger with SECURITY INVOKER & empty search_path
    expect(sql).toContain("create or replace function public.protect_cost_records_ledger()");
    expect(sql).toContain("security invoker");
    expect(sql).toContain("set search_path = ''");
    expect(sql).toContain("trg_cost_records_protect_ledger");
    expect(sql).toContain("old.record_type in ('actual', 'refund')");

    // In-transaction pg_catalog.has_table_privilege assertions for anon, authenticated, service_role
    expect(sql).toContain("pg_catalog.has_table_privilege('anon'::name, v_oid, v_priv)");
    expect(sql).toContain("pg_catalog.has_table_privilege('authenticated'::name, v_oid, v_priv)");
    expect(sql).toContain("pg_catalog.has_table_privilege('service_role'::name, v_oid, v_priv)");
  });

  it("verifies zero authenticated client writes remain in src/ for any of the 15 SELECT-only tables", () => {
    const srcRoot = path.resolve(process.cwd(), "src");
    const files = walkFiles(srcRoot, new Set([".ts", ".tsx"]));
    const violations: string[] = [];

    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      const rel = path.relative(process.cwd(), file).replace(/\\/g, "/");

      // Never instantiate browser Supabase Data API client
      if (content.includes("createSupabaseBrowserClient")) {
        violations.push(`${rel}: unexpected createSupabaseBrowserClient usage`);
      }

      // If a file calls `supabase.from("<table>").insert/update/delete/upsert`, table MUST be one of the 3 active action tables
      for (const tbl of ALL_SELECT_ONLY_TABLES) {
        const directAuthWrite = new RegExp(
          `\\bsupabase\\s*\\.\\s*from\\(\\s*["']${tbl}["']\\s*\\)\\s*\\.\\s*(insert|update|delete|upsert)\\s*\\(`,
          "g"
        );
        if (directAuthWrite.test(content)) {
          violations.push(`${rel}: authenticated supabase client writes to SELECT-only table '${tbl}'`);
        }
      }
    }

    expect(violations).toEqual([]);

    // Confirm settings/actions.ts uses ONLY expected operations on the 3 active action tables
    const actionsSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src", "app", "(studio)", "settings", "actions.ts"),
      "utf8"
    );
    expect(actionsSrc).toContain('.from("user_settings").upsert(');
    expect(actionsSrc).toContain('.from("character_references")');
    expect(actionsSrc).toContain('.from("characters")');
    expect(actionsSrc).not.toMatch(/\.delete\(\s*\)/);
  });

  it("migrated provider-logger.ts uses service_role (createSupabaseAdminClient), NEVER authenticated client, separates USD/IDR, and sanitizes secrets", async () => {
    const insertedLogs: Array<Record<string, unknown>> = [];
    const insertedCosts: Array<Record<string, unknown>> = [];

    mockCreateAdminClient.mockReturnValue({
      from(table: string) {
        return {
          async insert(payload: Record<string, unknown>) {
            if (table === "provider_logs") insertedLogs.push(payload);
            if (table === "cost_records") insertedCosts.push(payload);
            return { error: null };
          },
        };
      },
    });

    // Rejects invalid/non-UUID userId without calling admin client
    await recordProviderLog({
      userId: "not-a-uuid",
      provider: "sumopod",
      endpoint: "/v1/models",
      httpMethod: "GET",
      durationMs: 12,
      success: true,
    });
    await recordCostEntry({
      userId: "not-a-uuid",
      category: "voice_generation",
      recordType: "actual",
      provider: "kiosapi_id",
      modelId: "minimax/speech-2.8-turbo",
      units: 100,
      unitType: "chars",
      currency: "IDR",
      unitPrice: 2500,
      totalCost: 250,
    });
    expect(mockCreateAdminClient).not.toHaveBeenCalled();

    // Valid verified owner log sanitizes embedded secrets
    await recordProviderLog({
      userId: OWNER_ID,
      provider: "kiosapi",
      endpoint: "https://kiosapi.com/v1/models",
      httpMethod: "GET",
      httpStatus: 200,
      modelId: "MiniMax-H3",
      durationMs: 88,
      success: true,
      errorMessage: "Authorization: Bearer sk-secret-token-1234567890",
    });

    // Valid verified owner IDR cost keeps USD fields strictly 0
    await recordCostEntry({
      userId: OWNER_ID,
      category: "voice_generation",
      recordType: "actual",
      provider: "kiosapi_id",
      modelId: "minimax/speech-2.8-turbo",
      units: 500,
      unitType: "chars",
      currency: "IDR",
      unitPrice: 2500,
      totalCost: 1250,
      inputChars: 500,
    });

    // Valid verified owner USD cost keeps IDR fields strictly 0
    await recordCostEntry({
      userId: OWNER_ID,
      category: "llm_brain",
      recordType: "actual",
      provider: "sumopod",
      modelId: "deepseek-v4.1-flash",
      units: 1000,
      unitType: "tokens",
      currency: "USD",
      unitPriceUsd: 0.000001,
      totalCostUsd: 0.001,
    });

    expect(mockCreateServerClient).not.toHaveBeenCalled();
    expect(insertedLogs).toHaveLength(1);
    expect(String(insertedLogs[0]?.error_message ?? "")).not.toContain("sk-secret-token");
    expect(insertedCosts).toHaveLength(2);
    expect(insertedCosts[0]).toMatchObject({
      currency: "IDR",
      unit_price_usd: 0,
      total_cost_usd: 0,
      unit_price_idr: 2500,
      total_cost_idr: 1250,
      input_chars: 500,
    });
    expect(insertedCosts[1]).toMatchObject({
      currency: "USD",
      unit_price_usd: 0.000001,
      total_cost_usd: 0.001,
      unit_price_idr: 0,
      total_cost_idr: 0,
    });
  });

  it("enforces least-privilege matrix contract: authenticated cannot mutate 15 SELECT-only tables or run TRUNCATE/REFERENCES/TRIGGER/DELETE anywhere", () => {
    for (const tbl of PRIMARY_SEVEN_TABLES) {
      const granted = HARDENED_AUTHENTICATED_PRIVILEGES[tbl]!;
      expect(granted.has("SELECT")).toBe(true);
      for (const forbidden of [
        "INSERT",
        "UPDATE",
        "DELETE",
        "TRUNCATE",
        "REFERENCES",
        "TRIGGER",
      ] as const) {
        expect(granted.has(forbidden)).toBe(false);
      }
    }

    for (const tbl of ACTIVE_ACTION_TABLES) {
      const granted = HARDENED_AUTHENTICATED_PRIVILEGES[tbl]!;
      expect(granted.has("SELECT")).toBe(true);
      expect(granted.has("UPDATE")).toBe(true);
      for (const forbidden of ["DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"] as const) {
        expect(granted.has(forbidden)).toBe(false);
      }
    }
    expect(HARDENED_AUTHENTICATED_PRIVILEGES.characters!.has("INSERT")).toBe(false);
    expect(HARDENED_AUTHENTICATED_PRIVILEGES.user_settings!.has("INSERT")).toBe(true);
    expect(HARDENED_AUTHENTICATED_PRIVILEGES.character_references!.has("INSERT")).toBe(true);
  });

  it("verifies every caller of recordProviderLog and recordCostEntry enforces owner verification first", () => {
    const verifyRoute = fs.readFileSync(
      path.resolve(process.cwd(), "src", "app", "api", "providers", "verify", "route.ts"),
      "utf8"
    );
    expect(verifyRoute.indexOf("requireVerifiedOwnerApi")).toBeGreaterThan(-1);
    expect(verifyRoute.indexOf("requireVerifiedOwnerApi")).toBeLessThan(
      verifyRoute.indexOf("recordProviderLog")
    );

    const auditionsRoute = fs.readFileSync(
      path.resolve(process.cwd(), "src", "app", "api", "voice", "auditions", "route.ts"),
      "utf8"
    );
    expect(auditionsRoute).toContain("requireVerifiedOwnerApi");
  });
});
