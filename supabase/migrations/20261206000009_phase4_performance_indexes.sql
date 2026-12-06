-- =============================================================================
-- SHAA Productions — Optional Phase 4 Performance Indexes (Additive Only)
-- Migration: 20261206000009_phase4_performance_indexes.sql
--
-- STATUS: OPTIONAL — NOT YET EXECUTED AUTOMATICALLY.
-- Review and run manually in Supabase SQL Editor after owner approval.
--
-- SAFETY GUARANTEES:
--   * Strictly additive (`CREATE INDEX IF NOT EXISTS`) — safe to re-run.
--   * Zero table/column mutations, zero constraint changes, zero RLS/privilege changes.
--   * Zero destructive DDL (no DROP, no TRUNCATE, no DELETE).
--   * Preserves all previous migrations (000001 through 000008) untouched.
--
-- NOTE ON LOCKING:
--   Wrapped in a single transaction for atomic execution in Supabase SQL Editor.
--   For current single-owner studio table sizes this completes in milliseconds.
--   If tables ever grow to millions of rows, run the five statements individually
--   outside a transaction using `CREATE INDEX CONCURRENTLY IF NOT EXISTS`.
-- =============================================================================

begin;

-- 1. `/create`, `/review`, `/production`: recent owner projects ordered by updated_at desc
--    (Existing `idx_projects_user_stage` leads with `(user_id, stage, updated_at desc)`.)
create index if not exists idx_projects_user_updated
  on public.projects (user_id, updated_at desc);

-- 2. `/create`, `/review`: recent owner series ordered by updated_at desc
--    (Existing `idx_series_user_status` covers `(user_id, status)` only.)
create index if not exists idx_series_user_updated
  on public.series (user_id, updated_at desc);

-- 3. `/review`, `/production`: project storyboards sorted by panel_order asc
--    (Existing `idx_storyboards_scene_id` covers `(scene_id)` only.)
create index if not exists idx_storyboards_user_project_panel
  on public.storyboards (user_id, project_id, panel_order asc);

-- 4. `/review`, `/production`: project approval history sorted by created_at desc
--    (Existing `idx_approvals_project_type` covers `(project_id, approval_type, status)`.)
create index if not exists idx_approvals_user_project_created
  on public.approvals (user_id, project_id, created_at desc);

-- 5. `/review`, `/production`: project environments lookup
--    (Existing `idx_environments_series_project` leads with `series_id`, skipped by project_id queries.)
create index if not exists idx_environments_user_project
  on public.environments (user_id, project_id);

commit;
