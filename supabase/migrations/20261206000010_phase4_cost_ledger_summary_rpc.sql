-- =============================================================================
-- SHAA Productions — Optional Exact Lifetime Cost Ledger Summary RPC (Additive)
-- Migration: 20261206000010_phase4_cost_ledger_summary_rpc.sql
--
-- STATUS: OPTIONAL — NOT YET EXECUTED AUTOMATICALLY.
-- Review and run manually in Supabase SQL Editor after owner approval.
--
-- PREREQUISITES (already applied — DO NOT re-run 000001–000006):
--   - 20261206000001_phase1_foundation.sql (`public.users`, `public.cost_records`)
--   - 20261206000002_phase2_voice_engine.sql (`cost_records.total_cost_idr`)
--   - 20261206000003_single_owner_security.sql (`users_select_own` SELECT grant)
--   - 20261206000005_phase3_video_provider_router.sql (`public.video_provider_jobs`, optional)
--   * ZERO dependency on 000007, 000008, or 000009.
--
-- PURPOSE:
--   Replaces multi-page row transfers on `/usage` and `/settings` with a single
--   database-side `GROUP BY` aggregate returning exact lifetime totals regardless
--   of how many `cost_records` rows exist (10 or 1,000,000+), while strictly
--   preserving single-owner RLS isolation (`SECURITY INVOKER` + `auth.uid()` +
--   active owner check on `public.users`).
--   Application code works identically pre-migration via deterministic paginated
--   fallback (`created_at ASC, id ASC` + `id` deduplication + `count: "exact"`).
--   Return schema (10 columns) is 100% compatible with current Production.
--
-- SAFETY GUARANTEES:
--   - Separated short transactions (`lock_timeout = '5s'`, `statement_timeout = '15s'`)
--     so table `SHARE` locks never accumulate across tables or during RPC DDL.
--   - Idempotent (`create or replace function`, `create index if not exists`).
--   - ZERO table/column alterations, ZERO policy deletions, ZERO destructive DDL.
--   - `SECURITY INVOKER` + `set search_path = ''` + `STABLE` (never bypasses RLS!).
--   - Enforces active owner verification (`public.users.role = 'owner'` & `is_active = true`).
--   - `public`, `anon`, AND `service_role` receive ZERO execute privileges
--     (prevents silent 0-row results if called via `service_role` without a JWT);
--     ONLY `authenticated` receives `EXECUTE` (verified by in-transaction assertion).
--   - HIGH-VOLUME / ZERO-WRITE-BLOCKING INDEX ALTERNATIVE:
--     If `cost_records` or `video_provider_jobs` grows large under heavy writes,
--     run the two index statements INDIVIDUALLY outside any transaction first,
--     then verify `pg_index.indisvalid = true`, before running Section 3:
--       CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cost_records_user_created_id ON public.cost_records (user_id, created_at asc, id asc);
--       CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_video_provider_jobs_user_currency ON public.video_provider_jobs (user_id, currency);
-- =============================================================================

-- 1. Preflight & supporting index on public.cost_records (isolated short transaction)
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';

do $$
begin
  if to_regclass('public.users') is null then
    raise exception 'Prerequisite missing: public.users does not exist (apply 000001 first).';
  end if;

  if to_regclass('public.cost_records') is null then
    raise exception 'Prerequisite missing: public.cost_records does not exist.';
  end if;

  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'cost_records'
      and column_name = 'total_cost_idr'
  ) then
    raise exception 'Prerequisite missing: public.cost_records.total_cost_idr does not exist (apply 000002 first).';
  end if;
end $$;

create index if not exists idx_cost_records_user_created_id
  on public.cost_records (user_id, created_at asc, id asc);

commit;

-- 2. Conditional supporting index on public.video_provider_jobs (isolated short transaction)
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';

do $$
begin
  if to_regclass('public.video_provider_jobs') is not null then
    create index if not exists idx_video_provider_jobs_user_currency
      on public.video_provider_jobs (user_id, currency);
  end if;
end $$;

commit;

-- 3. Active-owner-scoped exact lifetime cost aggregation RPC (RLS enforced via SECURITY INVOKER)
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';

create or replace function public.get_owner_cost_ledger_summary()
returns table (
  provider text,
  category text,
  record_type text,
  currency text,
  row_count bigint,
  valid_usd_row_count bigint,
  total_cost_usd numeric(18, 6),
  total_cost_idr numeric(20, 2),
  total_units numeric(20, 4),
  total_rounded_positive_units bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    coalesce(nullif(btrim(c.provider), ''), 'unknown') as provider,
    coalesce(nullif(btrim(c.category), ''), 'processing') as category,
    case
      when c.record_type in ('estimate', 'refund') then c.record_type
      else 'actual'
    end as record_type,
    case
      when c.currency = 'IDR' then 'IDR'
      else 'USD'
    end as currency,
    count(*)::bigint as row_count,
    count(*) filter (where c.total_cost_usd is not null and c.total_cost_usd >= 0)::bigint as valid_usd_row_count,
    coalesce(
      sum(c.total_cost_usd) filter (where c.total_cost_usd is not null and c.total_cost_usd >= 0),
      0
    )::numeric(18, 6) as total_cost_usd,
    coalesce(
      sum(c.total_cost_idr) filter (where c.total_cost_idr is not null and c.total_cost_idr >= 0),
      0
    )::numeric(20, 2) as total_cost_idr,
    coalesce(sum(c.units), 0)::numeric(20, 4) as total_units,
    coalesce(sum(case when c.units > 0 then round(c.units) else 0 end), 0)::bigint as total_rounded_positive_units
  from public.cost_records c
  where c.user_id = (select auth.uid())
    and exists (
      select 1
      from public.users u
      where u.id = (select auth.uid())
        and u.role = 'owner'
        and u.is_active = true
    )
  group by 1, 2, 3, 4;
$$;

revoke all on function public.get_owner_cost_ledger_summary() from public, anon, authenticated, service_role;
grant execute on function public.get_owner_cost_ledger_summary() to authenticated;

-- Fail-closed in-transaction privilege assertion
do $$
declare
  v_fn regprocedure := 'public.get_owner_cost_ledger_summary()'::regprocedure;
begin
  if pg_catalog.has_function_privilege('anon'::name, v_fn, 'EXECUTE') then
    raise exception 'Privilege Hardening Failed: anon must not have EXECUTE on public.get_owner_cost_ledger_summary().';
  end if;

  if pg_catalog.has_function_privilege('service_role'::name, v_fn, 'EXECUTE') then
    raise exception 'Privilege Hardening Failed: service_role must not have EXECUTE on public.get_owner_cost_ledger_summary().';
  end if;

  if not pg_catalog.has_function_privilege('authenticated'::name, v_fn, 'EXECUTE') then
    raise exception 'Privilege Hardening Failed: authenticated missing EXECUTE on public.get_owner_cost_ledger_summary().';
  end if;
end $$;

notify pgrst, 'reload schema';

commit;
