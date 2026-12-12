-- ============================================================================
-- SHAA PRODUCTIONS — PERSISTENT OWNER SPENDING CONTROLS MIGRATION (ADDITIVE)
-- ============================================================================
-- File: supabase/migrations/20261206000011_owner_spending_controls.sql
-- IMPORTANT: DO NOT EXECUTE WITHOUT OWNER REVIEW AND EXPLICIT APPROVAL.
--
-- Purpose:
--   Eliminate in-memory-only spending controls (`ownerControlsCache`) by adding
--   strongly-typed, owner-scoped spending guardrail columns to the existing
--   `public.user_settings` table (1:1 per verified studio owner, RLS active).
--
-- Prerequisites (already applied — DO NOT modify or re-run 000001–000010):
--   - public.user_settings (created in 20261206000001_phase1_foundation.sql)
--   - Existing owner RLS policies and updated_at trigger on public.user_settings
--
-- Safety guarantees:
--   - ZERO new tables or backup tables created (reuses existing owner-only `public.user_settings`).
--   - Atomic single transaction (`begin; ... commit;`).
--   - 100% additive & idempotent / rerun-safe (`add column if not exists`,
--     `pg_catalog.pg_constraint` guards, `create or replace function`,
--     `drop trigger if exists` + `create trigger`).
--   - ZERO destructive statements (no DROP TABLE, no DROP COLUMN, no TRUNCATE, no DELETE).
--   - ZERO privilege escalation & 100% compatible with deferred `000007`:
--       * Preserves existing RLS & table-level grants on `public.user_settings`
--         (`anon` = NONE, `authenticated` = SELECT/INSERT/UPDATE for `settings/actions.ts`,
--         `service_role` = ALL).
--       * Adds BEFORE INSERT OR UPDATE OR DELETE guard trigger `trg_user_settings_protect_spending`
--         blocking `authenticated` / `anon` from inserting, modifying, or deleting ANY
--         `spending_*` / `user_settings` row directly (including via `ON CONFLICT DO UPDATE`),
--         while keeping `settings/actions.ts` preference upserts AND legitimate `service_role` /
--         `postgres` FK `ON DELETE CASCADE` owner cleanup 100% intact.
--   - All columns default to NULL so existing owner rows cleanly inherit strict
--     application defaults (`$10/job`, `$100/mo`, `Rp 250.000/job`,
--     `Rp 2.500.000/mo`, `80%`, `hardStopEnabled = true`) until customized.
--   - Strictly separates USD and IDR caps with ZERO exchange rate conversion.
--   - Rollback strategy (ZERO DATA LOSS): Code-first rollback via Vercel Instant
--     Rollback WITHOUT dropping `spending_*` columns, because old Production ignores
--     nullable `spending_*` columns and preserves saved owner caps intact.
-- ============================================================================

begin;

-- 1. Preflight guard: verify prerequisite table exists
do $$
begin
  if to_regclass('public.user_settings') is null then
    raise exception
      'Prerequisite missing: public.user_settings does not exist. Apply 20261206000001_phase1_foundation.sql first.';
  end if;
end $$;

-- 2. Add strongly-typed owner spending control columns (PostgreSQL exact numeric / smallint / boolean / timestamptz)
alter table public.user_settings
  add column if not exists spending_per_job_cap_usd numeric(12, 4),
  add column if not exists spending_monthly_cap_usd numeric(14, 4),
  add column if not exists spending_per_job_cap_idr numeric(16, 2),
  add column if not exists spending_monthly_cap_idr numeric(16, 2),
  add column if not exists spending_warning_threshold_pct smallint,
  add column if not exists spending_hard_stop_enabled boolean,
  add column if not exists spending_controls_updated_at timestamptz;

-- 3. Idempotent CHECK constraints enforcing atomic all-or-none configuration & valid USD/IDR bounds
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'chk_user_settings_spending_all_or_none'
  ) then
    alter table public.user_settings
      add constraint chk_user_settings_spending_all_or_none
      check (
        (
          spending_per_job_cap_usd is null
          and spending_monthly_cap_usd is null
          and spending_per_job_cap_idr is null
          and spending_monthly_cap_idr is null
          and spending_warning_threshold_pct is null
          and spending_hard_stop_enabled is null
          and spending_controls_updated_at is null
        )
        or (
          spending_per_job_cap_usd is not null
          and spending_monthly_cap_usd is not null
          and spending_per_job_cap_idr is not null
          and spending_monthly_cap_idr is not null
          and spending_warning_threshold_pct is not null
          and spending_hard_stop_enabled is not null
          and spending_controls_updated_at is not null
        )
      );
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'chk_user_settings_spending_usd_bounds'
  ) then
    alter table public.user_settings
      add constraint chk_user_settings_spending_usd_bounds
      check (
        spending_per_job_cap_usd is null
        or (
          spending_per_job_cap_usd >= 0.1
          and spending_per_job_cap_usd <= 10000
          and spending_monthly_cap_usd >= 0.5
          and spending_monthly_cap_usd <= 100000
          and spending_monthly_cap_usd >= spending_per_job_cap_usd
        )
      );
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'chk_user_settings_spending_idr_bounds'
  ) then
    alter table public.user_settings
      add constraint chk_user_settings_spending_idr_bounds
      check (
        spending_per_job_cap_idr is null
        or (
          spending_per_job_cap_idr >= 1000
          and spending_per_job_cap_idr <= 100000000
          and spending_monthly_cap_idr >= 5000
          and spending_monthly_cap_idr <= 500000000
          and spending_monthly_cap_idr >= spending_per_job_cap_idr
        )
      );
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'chk_user_settings_spending_warning_pct'
  ) then
    alter table public.user_settings
      add constraint chk_user_settings_spending_warning_pct
      check (
        spending_warning_threshold_pct is null
        or (
          spending_warning_threshold_pct >= 50
          and spending_warning_threshold_pct <= 99
        )
      );
  end if;
end $$;

-- 4. Server-boundary write & delete guard trigger for `spending_*` columns
--    Blocks direct `authenticated` (and `anon`) writes to `spending_*` across INSERT,
--    UPDATE, and `ON CONFLICT (user_id) DO UPDATE`, AND blocks direct `authenticated` / `anon`
--    DELETE on `public.user_settings` (closing the pre-`000007` DELETE reset bypass), while
--    keeping `settings/actions.ts` (6 studio preference columns), deferred `000007` table-level
--    grants, `service_role` API writes, and parent FK `ON DELETE CASCADE` (which runs as table
--    owner `postgres`, never `authenticated`) 100% compatible.
create or replace function public.protect_user_settings_spending_controls()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      if new.spending_per_job_cap_usd is not null
        or new.spending_monthly_cap_usd is not null
        or new.spending_per_job_cap_idr is not null
        or new.spending_monthly_cap_idr is not null
        or new.spending_warning_threshold_pct is not null
        or new.spending_hard_stop_enabled is not null
        or new.spending_controls_updated_at is not null
      then
        raise exception
          'Spending controls on public.user_settings may only be written via server-verified API (service_role).'
          using errcode = '42501';
      end if;
    elsif tg_op = 'UPDATE' then
      if new.spending_per_job_cap_usd is distinct from old.spending_per_job_cap_usd
        or new.spending_monthly_cap_usd is distinct from old.spending_monthly_cap_usd
        or new.spending_per_job_cap_idr is distinct from old.spending_per_job_cap_idr
        or new.spending_monthly_cap_idr is distinct from old.spending_monthly_cap_idr
        or new.spending_warning_threshold_pct is distinct from old.spending_warning_threshold_pct
        or new.spending_hard_stop_enabled is distinct from old.spending_hard_stop_enabled
        or new.spending_controls_updated_at is distinct from old.spending_controls_updated_at
      then
        raise exception
          'Spending controls on public.user_settings may only be modified via server-verified API (service_role).'
          using errcode = '42501';
      end if;
    elsif tg_op = 'DELETE' then
      raise exception
        'Direct deletion of public.user_settings is blocked for authenticated/anon roles; legitimate owner cleanup must run via service_role or FK ON DELETE CASCADE.'
        using errcode = '42501';
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_user_settings_protect_spending on public.user_settings;
create trigger trg_user_settings_protect_spending
  before insert or update or delete on public.user_settings
  for each row execute function public.protect_user_settings_spending_controls();

commit;
