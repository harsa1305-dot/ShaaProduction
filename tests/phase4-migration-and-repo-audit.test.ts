import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildZeroCostDraftStoryTemplate,
  createProjectInputSchema,
  loadCreativeReviewSnapshot,
  SupabaseCreativeStore,
  type ProjectSummaryRecord,
} from "@/lib/creative";

const mockCreateAdminClient = vi.fn();
const mockCreateServerClient = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseAdminClient: () => mockCreateAdminClient(),
  createSupabaseServerClient: () => mockCreateServerClient(),
}));

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const SERIES_A_ID = "33333333-3333-4333-8333-333333333301";
const SERIES_B_ID = "33333333-3333-4333-8333-333333333302";
const PROJ_A_ID = "22222222-2222-4222-8222-222222222201";
const PROJ_B_ID = "22222222-2222-4222-8222-222222222202";
const EP_A_ID = "55555555-5555-4555-8555-555555555501";
const CHAR_A_ID = "44444444-4444-4444-8444-444444444401";
const CHAR_B_ID = "44444444-4444-4444-8444-444444444402";
const MASCOT_NEOZ_ID = "44444444-4444-4444-8444-444444444499";

type RecordedOp = {
  table: string;
  action: "select" | "insert" | "update" | "delete";
  payload?: unknown;
  filters: Array<[string, string, unknown]>;
};

/**
 * Stateful mock Supabase PostgREST client that executes real `.from().select/insert/update/delete().eq()...`
 * chains so `SupabaseCreativeStore` and `loadCreativeReviewSnapshot` are tested without touching live DB.
 */
function createMockSupabaseDb(options?: {
  simulateMissingGenerationSourceCol?: boolean;
  failOn?: { table: string; action: RecordedOp["action"]; message: string };
}) {
  const ops: RecordedOp[] = [];
  let idSeq = 1;
  let missingColTriggered = false;

  const tables: Record<string, Array<Record<string, unknown>>> = {
    series: [
      {
        id: SERIES_A_ID,
        user_id: OWNER_ID,
        title: "Science Lab Series",
        content_type: "informational",
        platform: "youtube",
        genres: ["Science"],
        target_episodes: 3,
        completed_episodes: 0,
        status: "active",
        presenter_slug: "vara",
        dialogue_language: "id",
        aspect_ratio: "16:9",
        target_resolution: "1080p",
        ending_type: "complete",
        updated_at: "2026-12-06T12:00:00.000Z",
      },
    ],
    projects: [],
    episodes: [],
    scripts: [],
    research_sources: [],
    environments: [],
    characters: [
      {
        id: MASCOT_NEOZ_ID,
        user_id: OWNER_ID,
        series_id: null,
        slug: "neoz",
        name: "Neoz",
        is_official_mascot: true,
        role: "mascot",
        design_status: "approved",
        identity_locked: true,
        locked_at: "2026-12-06T00:00:00.000Z",
        accent_color: "#7C3AED",
      },
      {
        id: CHAR_B_ID,
        user_id: OWNER_ID,
        series_id: SERIES_B_ID,
        slug: "other_series_char",
        name: "Rival Series B",
        is_official_mascot: false,
        role: "supporting",
        design_status: "pending_approval",
        identity_locked: false,
        locked_at: null,
        accent_color: "#38BDF8",
      },
    ],
    scenes: [],
    storyboards: [],
    approvals: [],
    cost_records: [],
    provider_logs: [],
  };

  function matchesFilters(
    row: Record<string, unknown>,
    filters: Array<[string, string, unknown]>
  ): boolean {
    return filters.every(([op, col, val]) => {
      if (op === "eq") return row[col] === val;
      if (op === "or" && typeof val === "string") {
        // Supports `is_official_mascot.eq.true,series_id.eq.<uuid>`
        return val.split(",").some((part) => {
          const [fCol, fOp, fVal] = part.split(".");
          if (fOp !== "eq" || !fCol) return false;
          if (fVal === "true") return row[fCol] === true;
          if (fVal === "false") return row[fCol] === false;
          return String(row[fCol] ?? "") === fVal;
        });
      }
      return true;
    });
  }

  function makeBuilder(table: string) {
    const state: {
      action: RecordedOp["action"];
      payload?: unknown;
      filters: Array<[string, string, unknown]>;
      orderBy?: { col: string; ascending: boolean };
      limitN?: number;
      mode: "many" | "single" | "maybeSingle";
    } = {
      action: "select",
      filters: [],
      mode: "many",
    };

    function execute(): { data: unknown; error: { code?: string; message: string } | null } {
      ops.push({
        table,
        action: state.action,
        payload: state.payload,
        filters: [...state.filters],
      });

      if (
        options?.failOn &&
        options.failOn.table === table &&
        options.failOn.action === state.action
      ) {
        return { data: null, error: { code: "XX000", message: options.failOn.message } };
      }

      const rows = tables[table] ?? (tables[table] = []);

      if (state.action === "insert") {
        const items = Array.isArray(state.payload) ? state.payload : [state.payload];
        if (
          table === "scripts" &&
          options?.simulateMissingGenerationSourceCol &&
          items.some(
            (it) =>
              it &&
              typeof it === "object" &&
              "generation_source" in (it as Record<string, unknown>)
          )
        ) {
          missingColTriggered = true;
          return {
            data: null,
            error: {
              code: "PGRST204",
              message: "Could not find the 'generation_source' column of 'scripts' in the schema cache",
            },
          };
        }

        const inserted = items.map((raw) => {
          const obj = { ...(raw as Record<string, unknown>) };
          if (!obj.id) {
            if (table === "projects") {
              obj.id = rows.length === 0 ? PROJ_A_ID : PROJ_B_ID;
            } else if (table === "episodes" && rows.length === 0) {
              obj.id = EP_A_ID;
            } else if (table === "characters") {
              obj.id = CHAR_A_ID;
            } else {
              obj.id = `${table}-${idSeq++}`;
            }
          }
          if (!obj.created_at) obj.created_at = "2026-12-06T12:00:00.000Z";
          if (!obj.updated_at) obj.updated_at = "2026-12-06T12:00:00.000Z";
          rows.push(obj);
          return obj;
        });

        if (state.mode === "single" || state.mode === "maybeSingle") {
          return { data: inserted[0] ?? null, error: null };
        }
        return { data: inserted, error: null };
      }

      if (state.action === "update") {
        const patch = state.payload as Record<string, unknown>;
        const updated: Array<Record<string, unknown>> = [];
        for (let i = 0; i < rows.length; i += 1) {
          if (matchesFilters(rows[i]!, state.filters)) {
            rows[i] = { ...rows[i]!, ...patch };
            updated.push(rows[i]!);
          }
        }
        if (state.mode === "single" || state.mode === "maybeSingle") {
          return { data: updated[0] ?? null, error: null };
        }
        return { data: updated, error: null };
      }

      if (state.action === "delete") {
        tables[table] = rows.filter((r) => !matchesFilters(r, state.filters));
        return { data: null, error: null };
      }

      // select
      let result = rows.filter((r) => matchesFilters(r, state.filters));
      if (state.orderBy) {
        const { col, ascending } = state.orderBy;
        result = [...result].sort((a, b) => {
          const av = a[col];
          const bv = b[col];
          if (typeof av === "number" && typeof bv === "number") {
            return ascending ? av - bv : bv - av;
          }
          const as = String(av ?? "");
          const bs = String(bv ?? "");
          return ascending ? as.localeCompare(bs) : bs.localeCompare(as);
        });
      }
      if (typeof state.limitN === "number") {
        result = result.slice(0, state.limitN);
      }
      if (state.mode === "single") {
        return result[0]
          ? { data: result[0], error: null }
          : { data: null, error: { code: "PGRST116", message: "No row found" } };
      }
      if (state.mode === "maybeSingle") {
        return { data: result[0] ?? null, error: null };
      }
      return { data: result, error: null };
    }

    const builder: Record<string, unknown> = {
      select() {
        return builder;
      },
      insert(payload: unknown) {
        state.action = "insert";
        state.payload = payload;
        return builder;
      },
      update(payload: unknown) {
        state.action = "update";
        state.payload = payload;
        return builder;
      },
      delete() {
        state.action = "delete";
        return builder;
      },
      eq(col: string, val: unknown) {
        state.filters.push(["eq", col, val]);
        return builder;
      },
      or(expr: string) {
        state.filters.push(["or", "or", expr]);
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        state.orderBy = { col, ascending: opts?.ascending !== false };
        return builder;
      },
      limit(n: number) {
        state.limitN = n;
        return builder;
      },
      single() {
        state.mode = "single";
        return Promise.resolve(execute());
      },
      maybeSingle() {
        state.mode = "maybeSingle";
        return Promise.resolve(execute());
      },
      then(resolve: (val: unknown) => unknown, reject?: (err: unknown) => unknown) {
        return Promise.resolve(execute()).then(resolve, reject);
      },
    };
    return builder;
  }

  return {
    client: { from: (table: string) => makeBuilder(table) },
    tables,
    ops,
    wasMissingColTriggered: () => missingColTriggered,
  };
}

function readSqlNoComments(filename: string): string {
  const full = path.resolve(process.cwd(), "supabase", "migrations", filename);
  return fs
    .readFileSync(full, "utf8")
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");
}

describe("Phase 4 Final Database Migration Audit (000001–000006 Static SQL Verification)", () => {
  it("verifies Phase 1–3 migrations remain untouched & confirms exact production_jobs.provider lineage", () => {
    const m1 = readSqlNoComments("20261206000001_phase1_foundation.sql").toLowerCase();
    const m2 = readSqlNoComments("20261206000002_phase2_voice_engine.sql").toLowerCase();
    const m5 = readSqlNoComments("20261206000005_phase3_video_provider_router.sql").toLowerCase();

    // Phase 1 unnamed inline CHECK without kiosapi_id
    expect(m1).toContain("provider in ('sumopod', 'kiosapi', 'local_ffmpeg', 'cloud_ffmpeg')");
    // Phase 2 already attempted literal-name drop + widened CHECK with kiosapi_id
    expect(m2).toContain("drop constraint if exists production_jobs_provider_check");
    expect(m2).toContain(
      "provider in ('sumopod', 'kiosapi', 'kiosapi_id', 'local_ffmpeg', 'cloud_ffmpeg')"
    );
    // Phase 3 billing idempotency unique index preserved
    expect(m5).toContain("idx_cost_records_one_actual_per_video_job");
  });

  it("verifies 000006 replaces ALL single-column CHECK constraints via pg_catalog.pg_constraint and asserts count=1", () => {
    const sql = readSqlNoComments("20261206000006_phase4_anime_production.sql").toLowerCase();

    // Atomic & strictly non-destructive
    expect(sql).toContain("begin;");
    expect(sql).toContain("commit;");
    expect(sql).not.toMatch(/\bdrop\s+table\b/);
    expect(sql).not.toMatch(/\btruncate\b/);

    // Dynamic pg_constraint lookup strictly scoped to single-column CHECK (contype = 'c')
    expect(sql).toContain("from pg_catalog.pg_constraint c");
    expect(sql).toContain("c.contype = 'c'");
    expect(sql).toContain("c.conkey = array[a.attnum]::pg_catalog.int2[]");
    expect(sql).toContain("('approvals', 'approval_type')");
    expect(sql).toContain("('production_jobs', 'status')");
    expect(sql).toContain("('production_jobs', 'job_type')");
    expect(sql).toContain("('production_jobs', 'provider')");

    // In-transaction post-replacement invariant asserting exactly 1 canonical constraint per column
    expect(sql).toContain("('approvals', 'approval_type', 'chk_approvals_approval_type')");
    expect(sql).toContain("('production_jobs', 'status', 'chk_production_jobs_status')");
    expect(sql).toContain("('production_jobs', 'job_type', 'chk_production_jobs_job_type')");
    expect(sql).toContain("('production_jobs', 'provider', 'chk_production_jobs_provider')");
    expect(sql).toContain("('scripts', 'generation_source', 'chk_scripts_generation_source')");
    expect(sql).toContain("if v_count <> 1 or v_names <> v_expect.expected_name then");

    // Preserves ALL Phase 1 + Phase 2 enum values
    for (const provider of ["sumopod", "kiosapi", "kiosapi_id", "local_ffmpeg", "cloud_ffmpeg"]) {
      expect(sql).toContain(`'${provider}'`);
    }
    for (const status of [
      "queued",
      "processing",
      "retrying",
      "completed",
      "failed",
      "needs_reconciliation",
      "cancelled",
    ]) {
      expect(sql).toContain(`'${status}'`);
    }
    for (const jobType of [
      "parent_production",
      "clip_video",
      "clip_archive",
      "character_image",
      "thumbnail_image",
      "voice_tts",
      "voice_audition",
      "audio_process",
      "audio_sync",
      "subtitle_generate",
      "video_assembly",
      "teaser_assembly",
      "publishing_package",
    ]) {
      expect(sql).toContain(`'${jobType}'`);
    }
    for (const approvalType of [
      "stage3_creative",
      "stage4_character_design",
      "stage5_voice_assignment",
      "stage5_production_plan",
      "stage5_production_start",
    ]) {
      expect(sql).toContain(`'${approvalType}'`);
    }

    // scripts.generation_source NEVER defaults to 'deepseek'
    expect(sql).toContain("add column if not exists generation_source text not null default 'manual'");
    expect(sql).toContain("alter column generation_source set default 'manual'");

    // Strengthened checks, triggers, and FK/RLS indexes
    expect(sql).toContain("chk_production_runs_clip_counts_sum");
    expect(sql).toContain("chk_production_clip_plans_provider_currency");
    expect(sql).toContain("create or replace function public.protect_production_jobs_integrity()");
    expect(sql).toContain("trg_production_jobs_protect");
    expect(sql).toContain("idx_production_clip_plans_project_id");
    expect(sql).toContain("idx_production_timelines_project_id");
    expect(sql).toContain("idx_publishing_packages_user_id");
    expect(sql).toContain("idx_publishing_packages_project_id");
    expect(sql).toContain("idx_production_jobs_video_provider_job_id");

    // Every trigger function uses SECURITY INVOKER + empty search_path
    const fnCount = (sql.match(/create or replace function /g) ?? []).length;
    const invokerCount = (sql.match(/security invoker/g) ?? []).length;
    const searchPathCount = (sql.match(/set search_path = ''/g) ?? []).length;
    expect(fnCount).toBe(4);
    expect(invokerCount).toBe(4);
    expect(searchPathCount).toBe(4);
  });
});

describe("SupabaseCreativeStore Repository Mock Tests (AC-05 & AC-06 — Zero Live DB Calls)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("AC-05 (repo mock): isolates research_sources strictly by (user_id, project_id) and propagates insert errors", async () => {
    const db = createMockSupabaseDb();
    mockCreateAdminClient.mockReturnValue(db.client);
    mockCreateServerClient.mockResolvedValue(db.client);

    const store = new SupabaseCreativeStore();
    const resA = await store.createProjectWithSeriesAndEpisode(
      OWNER_ID,
      createProjectInputSchema.parse({
        title: "Fakta Lubang Hitam",
        ideaPrompt: "Penjelasan ilmiah lubang hitam oleh Vara berdasarkan sumber NASA.",
        contentType: "informational",
        genres: ["Science"],
        platform: "youtube",
        existingSeriesId: SERIES_A_ID,
        episodeNumber: 1,
        presenterSlug: "vara",
        informationalSources: [
          {
            title: "NASA Black Holes",
            sourceUrl: "https://science.nasa.gov/universe/black-holes/",
            publisher: "NASA",
            summary: "NASA reference",
            keyFacts: ["Horizon peristiwa"],
            verified: true,
          },
        ],
      })
    );

    const resB = await store.createProjectWithSeriesAndEpisode(
      OWNER_ID,
      createProjectInputSchema.parse({
        title: "Komedi Ramen Yuji",
        ideaPrompt: "Yuji memasak ramen super pedas untuk Neoz di dapur studio.",
        contentType: "entertainment",
        genres: ["Comedy"],
        platform: "short",
        existingSeriesId: SERIES_A_ID,
        episodeNumber: 2,
        presenterSlug: "yuji",
      })
    );

    const snapA = await loadCreativeReviewSnapshot(OWNER_ID, resA.project.id);
    const snapB = await loadCreativeReviewSnapshot(OWNER_ID, resB.project.id);
    expect(snapA.researchSources).toHaveLength(1);
    expect(snapA.researchSources[0]?.projectId).toBe(resA.project.id);
    expect(snapB.researchSources).toHaveLength(0);

    // Ensure DB query filtered explicitly by both user_id and project_id
    const researchReads = db.ops.filter(
      (o) => o.table === "research_sources" && o.action === "select"
    );
    expect(researchReads.length).toBeGreaterThanOrEqual(2);
    for (const q of researchReads) {
      expect(q.filters).toContainEqual(["eq", "user_id", OWNER_ID]);
      expect(q.filters.some(([op, col]) => op === "eq" && col === "project_id")).toBe(true);
    }

    // Verify research_sources insert errors are NOT swallowed silently
    const failingDb = createMockSupabaseDb({
      failOn: {
        table: "research_sources",
        action: "insert",
        message: "simulated constraint error",
      },
    });
    mockCreateAdminClient.mockReturnValue(failingDb.client);
    await expect(
      store.createProjectWithSeriesAndEpisode(
        OWNER_ID,
        createProjectInputSchema.parse({
          title: "Fakta Gagal Simpan",
          ideaPrompt: "Memastikan error insert research_sources dilempar secara eksplisit.",
          contentType: "informational",
          genres: ["Science"],
          platform: "youtube",
          existingSeriesId: SERIES_A_ID,
          episodeNumber: 3,
          presenterSlug: "vara",
          informationalSources: [
            {
              title: "Source Fail",
              sourceUrl: "https://example.org/fail",
              verified: true,
            },
          ],
        })
      )
    ).rejects.toThrow(/Failed to persist isolated research sources/);
  });

  it("AC-06 (repo mock): handles script versioning, generation_source + pre-migration fallback, revision transitions, cross-series block & mascot protection", async () => {
    const db = createMockSupabaseDb();
    mockCreateAdminClient.mockReturnValue(db.client);
    mockCreateServerClient.mockResolvedValue(db.client);

    const store = new SupabaseCreativeStore();
    const { project } = await store.createProjectWithSeriesAndEpisode(
      OWNER_ID,
      createProjectInputSchema.parse({
        title: "Gerbang Cahaya",
        ideaPrompt: "Investigasi anomali ungu di stasiun Neo-Jakarta bersama Neoz.",
        contentType: "entertainment",
        genres: ["Action", "Mystery"],
        platform: "youtube",
        existingSeriesId: SERIES_A_ID,
        episodeNumber: 1,
        presenterSlug: "neoz",
      })
    );

    const v1Story = buildZeroCostDraftStoryTemplate({ project });
    v1Story.newCharacters = [
      {
        slug: "neoz", // official mascot — MUST be skipped by repository!
        name: "Fake Neoz",
        role: "antagonist",
        description: "Must not insert",
        faceSpec: "x",
        hairSpec: "x",
        eyeSpec: "x",
        bodyProportions: "x",
        outfitSpec: "x",
        accessoriesSpec: "",
        personalitySpec: "x",
        accentColor: "#000000",
      },
      {
        slug: "kael",
        name: "Kael",
        role: "supporting",
        description: "Kepala stasiun Neo-Jakarta",
        faceSpec: "Sharp",
        hairSpec: "Grey",
        eyeSpec: "Blue",
        bodyProportions: "Tall",
        outfitSpec: "Navy coat",
        accessoriesSpec: "Pocket watch",
        personalitySpec: "Tegas",
        accentColor: "#38BDF8",
      },
    ];

    const savedV1 = await store.persistGeneratedStoryBundle({
      ownerId: OWNER_ID,
      project,
      story: v1Story,
      generationSource: "draft_template",
      deepseekMeta: null,
    });
    expect(savedV1.scriptVersion).toBe(1);
    expect(savedV1.newCharactersSaved).toBe(1);
    expect(db.tables.scripts[0]?.generation_source).toBe("draft_template");
    expect(db.tables.cost_records).toHaveLength(0);

    // Stage 3 revision_requested transitions stage -> creative_dev
    await store.recordCreativeApproval({
      ownerId: OWNER_ID,
      projectId: project.id,
      decision: "revision_requested",
      feedbackNotes: "Perkuat hook pembuka",
    });
    expect(db.tables.projects[0]?.stage).toBe("creative_dev");

    // Version 2 clears is_current on v1 and increments version -> 2
    const v2Story = buildZeroCostDraftStoryTemplate({
      project,
      revisionFeedback: "Perkuat hook pembuka",
    });
    const savedV2 = await store.persistGeneratedStoryBundle({
      ownerId: OWNER_ID,
      project,
      story: v2Story,
      generationSource: "draft_template",
      deepseekMeta: null,
    });
    expect(savedV2.scriptVersion).toBe(2);
    expect(db.tables.scripts[0]?.is_current).toBe(false);
    expect(db.tables.scripts[1]?.is_current).toBe(true);
    expect(db.tables.scripts[1]?.generation_source).toBe("draft_template");

    // Stage 3 approved transitions stage -> production_plan
    await store.recordCreativeApproval({
      ownerId: OWNER_ID,
      projectId: project.id,
      decision: "approved",
      feedbackNotes: "Final OK",
    });
    expect(db.tables.projects[0]?.stage).toBe("production_plan");

    // Stage 4 blocks cross-series character approval (CHAR_B belongs to SERIES_B_ID!)
    await expect(
      store.recordCharacterDesignApproval({
        ownerId: OWNER_ID,
        projectId: project.id,
        characterId: CHAR_B_ID,
        decision: "approved",
        feedbackNotes: "Should fail cross-series",
      })
    ).rejects.toThrow(/does not belong to the selected project's series/);

    // Stage 4 blocks revision_requested downgrade on official mascot Neoz!
    await expect(
      store.recordCharacterDesignApproval({
        ownerId: OWNER_ID,
        projectId: project.id,
        characterId: MASCOT_NEOZ_ID,
        decision: "revision_requested",
        feedbackNotes: "Must never unlock Neoz",
      })
    ).rejects.toThrow(/immutable canonical identity/);

    // Stage 4 approves & locks Kael (same series)
    const charApproved = await store.recordCharacterDesignApproval({
      ownerId: OWNER_ID,
      projectId: project.id,
      characterId: CHAR_A_ID,
      decision: "approved",
      feedbackNotes: "Desain Kael disetujui",
    });
    expect(charApproved.characterLocked).toBe(true);
    const kaelRow = db.tables.characters.find((c) => c.id === CHAR_A_ID);
    expect(kaelRow?.design_status).toBe("approved");
    expect(kaelRow?.identity_locked).toBe(true);

    // Pre-migration compatibility test: PGRST204 missing `generation_source` column retries cleanly
    const preMigDb = createMockSupabaseDb({ simulateMissingGenerationSourceCol: true });
    mockCreateAdminClient.mockReturnValue(preMigDb.client);
    mockCreateServerClient.mockResolvedValue(preMigDb.client);
    const preProj: ProjectSummaryRecord = {
      ...project,
      id: PROJ_A_ID,
      episodeId: EP_A_ID,
    };
    preMigDb.tables.projects.push({
      id: PROJ_A_ID,
      user_id: OWNER_ID,
      series_id: SERIES_A_ID,
      title: project.title,
      idea_prompt: project.ideaPrompt,
      content_type: "entertainment",
      genres: ["Action"],
      platform: "youtube",
      presenter_slug: "neoz",
      dialogue_language: "id",
      aspect_ratio: "16:9",
      target_resolution: "1080p",
      target_duration_seconds: 24,
      ending_type: "complete",
      stage: "create",
      updated_at: "2026-12-06T12:00:00.000Z",
    });

    const preSaved = await store.persistGeneratedStoryBundle({
      ownerId: OWNER_ID,
      project: preProj,
      story: v2Story,
      generationSource: "draft_template",
      deepseekMeta: null,
    });
    expect(preSaved.scriptVersion).toBe(1);
    expect(preMigDb.wasMissingColTriggered()).toBe(true);
    const preSnap = await loadCreativeReviewSnapshot(OWNER_ID, PROJ_A_ID);
    expect(preSnap.currentScript?.generationSource).toBe("draft_template");
  });
});
