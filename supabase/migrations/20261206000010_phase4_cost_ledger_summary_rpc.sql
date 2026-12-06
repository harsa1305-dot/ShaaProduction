-- =============================================================================
-- SHAA Productions — Optional Exact Lifetime Cost Ledger Summary RPC (Additive)
-- Migration: 20261206000010_phase4_cost_ledger_summary_rpc.sql
--
-- STATUS: OPTIONAL — NOT YET EXECUTED AUTOMATICALLY.
-- Review and run manually in Supabase SQL Editor after owner approval.
--
-- PREREQUISITES (already applied — DO NOT re-run 000001–000006):
--   - 20261206000001_phase1_foundation.sql (`public.cost_records`)
--   - 20261206000002_phase2_voice_engine.sql (`cost_records.total_cost_idr`)
--   - 20261206000005_phase3_video_provider_router.sql (`public.video_provider_jobs`)
--   * ZERO dependency on 000007, 000008, or 000009.
--
-- PURPOSE:
--   Replaces multi-page row transfers on `/usage` and `/settings` with a single
--   database-side `GROUP BY` aggregate returning exact lifetime totals regardless
--   of how many `cost_records` rows exist (10 or 1,000,000+), while strictly
--   preserving owner-only RLS isolation (`SECURITY INVOKER` + `auth.uid()`).
--   Application code works identically pre-migration via deterministic paginated
--   fallback (`created_at ASC, id ASC` + `id` deduplication + `count: "exact"`).
--
-- SAFETY GUARANTEES:
--   - Atomic single transaction (`begin; ... commit;`).
--   - Idempotent (`create or replace function`, `create index if not exists`).
--   - ZERO table/column alterations, ZERO policy deletions, ZERO destructive DDL.
--   - `SECURITY INVOKER` + `set search_path = ''` (never bypasses RLS!).
--   - `public` & `anon` receive ZERO execute privileges.
-- =============================================================================

begin;

do $$
begin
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

-- 1. Supporting additive indexes (idempotent)
create index if not exists idx_cost_records_user_created_id
  on public.cost_records (user_id, created_at asc, id asc);

do $$
begin
  if to_regclass('public.video_provider_jobs') is not null then
    create index if not exists idx_video_provider_jobs_user_currency
      on public.video_provider_jobs (user_id, currency);
  end if;
end $$;

-- 2. Owner-scoped exact lifetime cost aggregation RPC (RLS enforced via SECURITY INVOKER)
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
    c.provider,
    c.category,
    c.record_type,
    c.currency,
    count(*)::bigint as row_count,
    count(*) filter (where c.total_cost_usd is not null and c.total_cost_usd >= 0)::bigint as valid_usd_row_count,
    coalesce(sum(c.total_cost_usd), 0)::numeric(18, 6) as total_cost_usd,
    coalesce(sum(c.total_cost_idr), 0)::numeric(20, 2) as total_cost_idr,
    coalesce(sum(c.units), 0)::numeric(20, 4) as total_units,
    coalesce(sum(case when c.units > 0 then round(c.units) else 0 end), 0)::bigint as total_rounded_positive_units
  from public.cost_records c
  where c.user_id = (select auth.uid())
  group by c.provider, c.category, c.record_type, c.currency;
$$;

revoke all on function public.get_owner_cost_ledger_summary() from public, anon;
grant execute on function public.get_owner_cost_ledger_summary() to authenticated, service_role;

commit;
