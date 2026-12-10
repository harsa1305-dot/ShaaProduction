-- =============================================================================
-- SHAA Productions — Optional Phase 4 Performance Indexes (Additive Only)
-- Migration: 20261206000009_phase4_performance_indexes.sql
--
-- STATUS: OPTIONAL — NOT YET EXECUTED AUTOMATICALLY.
-- Review and run manually in Supabase SQL Editor after owner approval.
--
-- PREREQUISITES (already applied — DO NOT re-run):
--   - 20261206000001_phase1_foundation.sql
--     (`public.projects`, `public.series`, `public.storyboards`,
--      `public.approvals`, `public.environments`)
--   * ZERO dependency on 000002–000008 or 000010.
--
-- SAFETY GUARANTEES:
--   * Strictly additive (`CREATE INDEX IF NOT EXISTS`) — safe to re-run.
--   * Zero table/column mutations, zero constraint changes, zero RLS/privilege changes.
--   * Zero destructive DDL (no DROP, no TRUNCATE, no DELETE).
--   * Preserves all previous migrations (000001 through 000008) untouched.
--
-- LOCK SAFETY & CONCURRENTLY GUIDANCE:
--   * Each index is isolated in its own short transaction with explicit
--     `SET LOCAL lock_timeout = '5s'` and `SET LOCAL statement_timeout = '15s'`
--     so AT MOST ONE table holds a brief `SHARE` lock at a time (milliseconds at
--     current single-owner scale), with zero multi-table lock accumulation and
--     fail-fast protection against lock-queue pileups.
--   * ZERO `INVALID` index residue risk (each index commit is atomic).
--   * HIGH-VOLUME / ZERO-WRITE-BLOCKING ALTERNATIVE:
--     If these tables ever grow large or have continuous heavy writes, do NOT
--     wrap `CONCURRENTLY` in a transaction block (`ERROR 25001`). Instead, run
--     each statement below INDIVIDUALLY (one per SQL Editor execution), then
--     verify `SELECT indexrelid::regclass, indisvalid FROM pg_index WHERE NOT indisvalid;`:
--       CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_projects_user_updated ON public.projects (user_id, updated_at desc);
--       CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_series_user_updated ON public.series (user_id, updated_at desc);
--       CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_storyboards_user_project_panel ON public.storyboards (user_id, project_id, panel_order asc);
--       CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_approvals_user_project_created ON public.approvals (user_id, project_id, created_at desc);
--       CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_environments_user_project ON public.environments (user_id, project_id);
-- =============================================================================

-- Preflight Guard (read-only metadata check; fails fast before locking any table)
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';

do $$
declare
  v_tbl text;
begin
  foreach v_tbl in array array[
    'projects',
    'series',
    'storyboards',
    'approvals',
    'environments'
  ]
  loop
    if to_regclass(format('public.%I', v_tbl)) is null then
      raise exception 'Prerequisite missing: public.% does not exist (apply 000001 first).', v_tbl;
    end if;
  end loop;
end $$;

commit;

-- 1. `/create`, `/review`, `/production`: recent owner projects ordered by updated_at desc
--    (Existing `idx_projects_user_stage` leads with `(user_id, stage, updated_at desc)`.)
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';
create index if not exists idx_projects_user_updated
  on public.projects (user_id, updated_at desc);
commit;

-- 2. `/create`, `/review`: recent owner series ordered by updated_at desc
--    (Existing `idx_series_user_status` covers `(user_id, status)` only.)
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';
create index if not exists idx_series_user_updated
  on public.series (user_id, updated_at desc);
commit;

-- 3. `/review`, `/production`: project storyboards sorted by panel_order asc
--    (Existing `idx_storyboards_scene_id` covers `(scene_id)` only.)
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';
create index if not exists idx_storyboards_user_project_panel
  on public.storyboards (user_id, project_id, panel_order asc);
commit;

-- 4. `/review`, `/production`: project approval history sorted by created_at desc
--    (Existing `idx_approvals_project_type` covers `(project_id, approval_type, status)`.)
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';
create index if not exists idx_approvals_user_project_created
  on public.approvals (user_id, project_id, created_at desc);
commit;

-- 5. `/review`, `/production`: project environments lookup
--    (Existing `idx_environments_series_project` leads with `series_id`, skipped by project_id queries.)
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';
create index if not exists idx_environments_user_project
  on public.environments (user_id, project_id);
commit;
