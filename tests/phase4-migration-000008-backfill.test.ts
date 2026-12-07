import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

interface MockProjectRow {
  id: string;
  user_id: string;
  presenter_slug: string | null;
}

interface MockProjectCastMemberRow {
  user_id: string;
  project_id: string;
  character_slug: string;
  role: string;
  is_presenter: boolean;
  identity_locked: boolean;
  locked_at: string | null;
  approved_at: string | null;
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\r\n]*/g, "");
}

/**
 * Mirrors PostgreSQL unique constraints on `public.project_cast_members`:
 *  1. `uq_project_cast_project_slug` -> UNIQUE (project_id, character_slug)
 *  2. `idx_project_cast_one_presenter_per_project` -> UNIQUE (project_id) WHERE is_presenter = true
 */
function insertWithPgConstraints(
  table: MockProjectCastMemberRow[],
  candidate: MockProjectCastMemberRow,
  conflictMode: "slug_only" | "any"
): "inserted" | "skipped" {
  const slugConflict = table.some(
    (r) =>
      r.project_id === candidate.project_id &&
      r.character_slug === candidate.character_slug
  );
  if (slugConflict) {
    return "skipped";
  }

  const presenterConflict =
    candidate.is_presenter &&
    table.some((r) => r.project_id === candidate.project_id && r.is_presenter);
  if (presenterConflict) {
    if (conflictMode === "any") {
      return "skipped";
    }
    const err = new Error(
      'duplicate key value violates unique constraint "idx_project_cast_one_presenter_per_project"'
    ) as Error & { code: string };
    err.code = "23505";
    throw err;
  }

  table.push({ ...candidate });
  return "inserted";
}

/**
 * Simulates the patched Section 3 backfill in `20261206000008_phase4_master_enhancements.sql`:
 *   WHERE p.presenter_slug IS NOT NULL
 *     AND trim(p.presenter_slug) <> ''
 *     AND NOT EXISTS (SELECT 1 FROM public.project_cast_members pcm WHERE pcm.project_id = p.id)
 *   ON CONFLICT DO NOTHING;
 */
function runPatchedProjectCastBackfill(
  projects: readonly MockProjectRow[],
  castTable: MockProjectCastMemberRow[],
  options?: { simulateConcurrentPresenterInsertForProjectId?: string }
): { inserted: number; skipped: number } {
  let inserted = 0;
  let skipped = 0;

  for (const p of projects) {
    if (p.presenter_slug === null || p.presenter_slug.trim() === "") {
      continue;
    }

    const hasAnyCastRow = castTable.some((pcm) => pcm.project_id === p.id);
    if (hasAnyCastRow) {
      continue;
    }

    // Optional concurrency simulation: another session inserted a presenter between NOT EXISTS and INSERT
    if (options?.simulateConcurrentPresenterInsertForProjectId === p.id) {
      castTable.push({
        user_id: p.user_id,
        project_id: p.id,
        character_slug: "vara",
        role: "lead",
        is_presenter: true,
        identity_locked: true,
        locked_at: "2026-12-08T00:00:00.000Z",
        approved_at: "2026-12-08T00:00:00.000Z",
      });
    }

    const outcome = insertWithPgConstraints(
      castTable,
      {
        user_id: p.user_id,
        project_id: p.id,
        character_slug: p.presenter_slug.trim().toLowerCase(),
        role: "lead",
        is_presenter: true,
        identity_locked: false,
        locked_at: null,
        approved_at: null,
      },
      "any"
    );

    if (outcome === "inserted") inserted += 1;
    else skipped += 1;
  }

  return { inserted, skipped };
}

const OWNER_ID = "11111111-1111-4111-8111-111111111111";

describe("Migration 000008 — project_cast_members Backfill Rerun Safety", () => {
  const migrationPath = path.resolve(
    process.cwd(),
    "supabase/migrations/20261206000008_phase4_master_enhancements.sql"
  );
  const rawSql = fs.readFileSync(migrationPath, "utf8");
  const sqlNoComments = stripSqlComments(rawSql).toLowerCase();

  it("uses NOT EXISTS (project_id) and generic ON CONFLICT DO NOTHING (without narrow slug-only target)", () => {
    const backfillMatch = sqlNoComments.match(
      /insert into public\.project_cast_members[\s\S]*?;/
    );
    expect(backfillMatch).not.toBeNull();
    const stmt = backfillMatch![0];

    expect(stmt).toContain("where p.presenter_slug is not null");
    expect(stmt).toContain("and trim(p.presenter_slug) <> ''");
    expect(stmt).toMatch(
      /and\s+not\s+exists\s*\(\s*select\s+1\s+from\s+public\.project_cast_members\s+pcm\s+where\s+pcm\.project_id\s*=\s*p\.id\s*\)/
    );
    expect(stmt).toMatch(/on\s+conflict\s+do\s+nothing\s*;/);
    expect(stmt).not.toMatch(/on\s+conflict\s*\(\s*project_id\s*,\s*character_slug\s*\)/);
  });

  it("1. first-run legacy presenter: backfills single lead presenter row with identity_locked=false", () => {
    const projects: MockProjectRow[] = [
      { id: "proj-legacy-1", user_id: OWNER_ID, presenter_slug: "neoz" },
      { id: "proj-legacy-2", user_id: OWNER_ID, presenter_slug: "Vara" },
    ];
    const castTable: MockProjectCastMemberRow[] = [];

    const res = runPatchedProjectCastBackfill(projects, castTable);
    expect(res).toEqual({ inserted: 2, skipped: 0 });
    expect(castTable).toEqual([
      {
        user_id: OWNER_ID,
        project_id: "proj-legacy-1",
        character_slug: "neoz",
        role: "lead",
        is_presenter: true,
        identity_locked: false,
        locked_at: null,
        approved_at: null,
      },
      {
        user_id: OWNER_ID,
        project_id: "proj-legacy-2",
        character_slug: "vara",
        role: "lead",
        is_presenter: true,
        identity_locked: false,
        locked_at: null,
        approved_at: null,
      },
    ]);
  });

  it("2. rerun with unchanged presenter: inserts nothing and preserves existing lock/approval metadata", () => {
    const projects: MockProjectRow[] = [
      { id: "proj-unchanged", user_id: OWNER_ID, presenter_slug: "neoz" },
    ];
    const castTable: MockProjectCastMemberRow[] = [
      {
        user_id: OWNER_ID,
        project_id: "proj-unchanged",
        character_slug: "neoz",
        role: "presenter",
        is_presenter: true,
        identity_locked: true,
        locked_at: "2026-12-07T10:00:00.000Z",
        approved_at: "2026-12-07T10:05:00.000Z",
      },
    ];
    const snapshotBefore = structuredClone(castTable);

    const res = runPatchedProjectCastBackfill(projects, castTable);
    expect(res).toEqual({ inserted: 0, skipped: 0 });
    expect(castTable).toEqual(snapshotBefore);
  });

  it("3. rerun after presenter changed (including drifted projects.presenter_slug): avoids 23505 and preserves app-managed presenter", () => {
    const projects: MockProjectRow[] = [
      // Legacy column still shows 'neoz', while app-managed project_cast_members already switched presenter to 'vara'
      { id: "proj-changed-drift", user_id: OWNER_ID, presenter_slug: "neoz" },
      // Both column and table switched to 'yuji'
      { id: "proj-changed-synced", user_id: OWNER_ID, presenter_slug: "yuji" },
    ];
    const castTable: MockProjectCastMemberRow[] = [
      {
        user_id: OWNER_ID,
        project_id: "proj-changed-drift",
        character_slug: "vara",
        role: "lead",
        is_presenter: true,
        identity_locked: true,
        locked_at: "2026-12-07T12:00:00.000Z",
        approved_at: null,
      },
      {
        user_id: OWNER_ID,
        project_id: "proj-changed-synced",
        character_slug: "yuji",
        role: "lead",
        is_presenter: true,
        identity_locked: false,
        locked_at: null,
        approved_at: null,
      },
    ];
    const snapshotBefore = structuredClone(castTable);

    // Confirm legacy slug-only ON CONFLICT without NOT EXISTS WOULD have thrown 23505
    expect(() =>
      insertWithPgConstraints(
        structuredClone(castTable),
        {
          user_id: OWNER_ID,
          project_id: "proj-changed-drift",
          character_slug: "neoz",
          role: "lead",
          is_presenter: true,
          identity_locked: false,
          locked_at: null,
          approved_at: null,
        },
        "slug_only"
      )
    ).toThrow(/idx_project_cast_one_presenter_per_project/);

    // Patched backfill succeeds with ZERO 23505 and ZERO mutations
    const res = runPatchedProjectCastBackfill(projects, castTable);
    expect(res).toEqual({ inserted: 0, skipped: 0 });
    expect(castTable).toEqual(snapshotBefore);

    // Even under a concurrent presenter insert race, ON CONFLICT DO NOTHING prevents 23505
    const raceTable: MockProjectCastMemberRow[] = [];
    const raceRes = runPatchedProjectCastBackfill(
      [{ id: "proj-race", user_id: OWNER_ID, presenter_slug: "neoz" }],
      raceTable,
      { simulateConcurrentPresenterInsertForProjectId: "proj-race" }
    );
    expect(raceRes).toEqual({ inserted: 0, skipped: 1 });
    expect(raceTable).toHaveLength(1);
    expect(raceTable[0].character_slug).toBe("vara");
    expect(raceTable[0].identity_locked).toBe(true);
  });

  it("4. project with multiple existing cast members (even when presenter_slug is outside cast): leaves all rows & locks untouched", () => {
    const projects: MockProjectRow[] = [
      { id: "proj-ensemble", user_id: OWNER_ID, presenter_slug: "neoz" },
    ];
    const castTable: MockProjectCastMemberRow[] = [
      {
        user_id: OWNER_ID,
        project_id: "proj-ensemble",
        character_slug: "vara",
        role: "lead",
        is_presenter: false,
        identity_locked: true,
        locked_at: "2026-12-07T08:00:00.000Z",
        approved_at: "2026-12-07T08:00:00.000Z",
      },
      {
        user_id: OWNER_ID,
        project_id: "proj-ensemble",
        character_slug: "yuji",
        role: "supporting",
        is_presenter: false,
        identity_locked: false,
        locked_at: null,
        approved_at: null,
      },
    ];
    const snapshotBefore = structuredClone(castTable);

    const res = runPatchedProjectCastBackfill(projects, castTable);
    expect(res).toEqual({ inserted: 0, skipped: 0 });
    expect(castTable).toEqual(snapshotBefore);
  });

  it("5. project without presenter (null or blank): inserts zero rows", () => {
    const projects: MockProjectRow[] = [
      { id: "proj-no-presenter-null", user_id: OWNER_ID, presenter_slug: null },
      { id: "proj-no-presenter-empty", user_id: OWNER_ID, presenter_slug: "" },
      { id: "proj-no-presenter-ws", user_id: OWNER_ID, presenter_slug: "   " },
    ];
    const castTable: MockProjectCastMemberRow[] = [];

    const res = runPatchedProjectCastBackfill(projects, castTable);
    expect(res).toEqual({ inserted: 0, skipped: 0 });
    expect(castTable).toHaveLength(0);
  });
});
