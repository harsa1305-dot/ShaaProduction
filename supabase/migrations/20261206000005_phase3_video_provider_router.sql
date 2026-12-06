-- ============================================================================
-- SHAA PRODUCTIONS — PHASE 3 VIDEO PROVIDER ROUTER MIGRATION (ADDITIVE-ONLY & HARDENED)
-- ============================================================================
-- IMPORTANT: DO NOT EXECUTE WITHOUT OWNER REVIEW.
-- Prerequisites (must be applied in order):
--   1. supabase/migrations/20261206000001_phase1_foundation.sql
--   2. supabase/migrations/20261206000002_phase2_voice_engine.sql
--   3. supabase/migrations/20261206000003_single_owner_security.sql
--
-- Scope:
--   Strictly additive persistent storage and billing integrity guards for Phase 3:
--     1. `public.media_provider_state` — Persistent active/primary/fallback video provider state
--        surviving refreshes, server restarts, and redeployments.
--     2. `public.video_provider_jobs`  — Immutable provider-bound video job ledger where
--        `provider`, `model_id`, `currency`, `user_id`, and `idempotency_key` are locked from
--        row creation; `provider_task_id` is write-once (NULL -> valid non-empty value);
--        `billing_recorded = true` requires non-null immutable `actual_cost`.
--     3. Additive idempotency columns & unique indexes on `public.cost_records` so actual
--        video billing deduplication is enforced at the PostgreSQL level, not only via a boolean.
--
--   - Non-destructive: preserves all Phase 1, Phase 2, and Auth tables and data.
--   - Atomic (`begin; ... commit;`) and idempotent (safe to rerun).
--
-- Security Model (Least-Privilege Defense-in-Depth):
--   - `public` / `anon` : ZERO access.
--   - `authenticated`   : SELECT ONLY on own rows (`(select auth.uid()) = user_id`).
--                         Direct INSERT/UPDATE/DELETE revoked.
--   - `service_role`    : Full server-side access for `VideoProviderRouter` after
--                         route-level `requireVerifiedOwnerApi()` validation.
-- ============================================================================

begin;

-- 1. Preflight Guard: Verify prerequisite tables, single-owner index, IDR cost columns, and set_updated_at()
do $$
declare
  v_has_single_owner_idx boolean;
  v_has_cost_idr_cols boolean;
begin
  if to_regclass('public.users') is null
    or to_regclass('public.projects') is null
    or to_regclass('public.production_jobs') is null
    or to_regclass('public.scenes') is null
    or to_regclass('public.cost_records') is null
    or to_regclass('public.provider_logs') is null
  then
    raise exception 'Prerequisite missing: apply Phase 1 & Phase 2 migrations before running 20261206000005_phase3_video_provider_router.sql.';
  end if;

  if to_regprocedure('public.set_updated_at()') is null then
    raise exception 'Prerequisite missing: function public.set_updated_at() does not exist. Apply Phase 1 & Phase 2 migrations first.';
  end if;

  select exists (
    select 1
    from pg_catalog.pg_indexes
    where schemaname = 'public'
      and tablename = 'users'
      and indexname = 'idx_users_single_owner'
  )
  into v_has_single_owner_idx;

  if not v_has_single_owner_idx then
    raise exception 'Prerequisite missing: apply 20261206000003_single_owner_security.sql (idx_users_single_owner) before running 20261206000005_phase3_video_provider_router.sql.';
  end if;

  select (
    count(*) = 2
  )
  into v_has_cost_idr_cols
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'cost_records'
    and column_name in ('unit_price_idr', 'total_cost_idr');

  if not v_has_cost_idr_cols then
    raise exception 'Prerequisite missing: apply 20261206000002_phase2_voice_engine.sql (IDR columns on public.cost_records) before running 20261206000005_phase3_video_provider_router.sql.';
  end if;
end $$;

-- ============================================================================
-- 2. TABLE: public.media_provider_state (PERSISTENT VIDEO ROUTER STATE)
-- ============================================================================
create table if not exists public.media_provider_state (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  domain text not null default 'video'
    constraint chk_media_provider_state_domain check (domain in ('video')),
  active_provider text not null default 'kiosapi'
    constraint chk_media_provider_state_active_provider check (active_provider in ('kiosapi', 'kiosapi_id')),
  primary_provider text not null default 'kiosapi'
    constraint chk_media_provider_state_primary_provider check (primary_provider = 'kiosapi'),
  fallback_provider text not null default 'kiosapi_id'
    constraint chk_media_provider_state_fallback_provider check (fallback_provider = 'kiosapi_id'),
  fallback_reason text,
  activated_at timestamptz,
  last_verified_at timestamptz,
  manual_reactivated_at timestamptz,
  status text not null default 'primary_active'
    constraint chk_media_provider_state_status check (status in ('primary_active', 'fallback_active', 'degraded')),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint uq_media_provider_state_user_domain unique (user_id, domain),
  constraint chk_media_provider_state_alignment check (
    (status = 'primary_active' and active_provider = primary_provider)
    or (
      status = 'fallback_active'
      and active_provider = fallback_provider
      and activated_at is not null
      and fallback_reason is not null
      and length(btrim(fallback_reason)) > 0
    )
    or (status = 'degraded')
  )
);

create index if not exists idx_media_provider_state_user_domain
  on public.media_provider_state (user_id, domain);

-- ============================================================================
-- 3. TABLE: public.video_provider_jobs (IMMUTABLE PROVIDER-BOUND VIDEO LEDGER)
-- ============================================================================
create table if not exists public.video_provider_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  production_job_id uuid references public.production_jobs(id) on delete set null,
  scene_id uuid references public.scenes(id) on delete set null,
  idempotency_key text not null
    constraint chk_video_provider_jobs_idempotency_key check (length(btrim(idempotency_key)) >= 8),
  provider text not null
    constraint chk_video_provider_jobs_provider check (provider in ('kiosapi', 'kiosapi_id')),
  model_id text not null
    constraint chk_video_provider_jobs_model_id check (length(btrim(model_id)) > 0),
  provider_task_id text,
  status text not null default 'submitting'
    constraint chk_video_provider_jobs_status check (
      status in ('submitting', 'queued', 'in_progress', 'completed', 'failed', 'reconciling')
    ),
  currency text not null
    constraint chk_video_provider_jobs_currency check (currency in ('USD', 'IDR')),
  estimated_cost numeric(14, 6) not null default 0
    constraint chk_video_provider_jobs_estimated_cost check (estimated_cost >= 0),
  actual_cost numeric(14, 6)
    constraint chk_video_provider_jobs_actual_cost check (actual_cost is null or actual_cost >= 0),
  output_url text,
  storage_bucket text default 'clips'
    constraint chk_video_provider_jobs_storage_bucket check (storage_bucket is null or storage_bucket = 'clips'),
  storage_path text,
  error_code text,
  error_message text,
  request_payload jsonb not null default '{}'::jsonb,
  billing_recorded boolean not null default false,
  attempt_count integer not null default 1
    constraint chk_video_provider_jobs_attempt_count check (attempt_count >= 1),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  completed_at timestamptz,
  constraint chk_video_provider_jobs_provider_currency check (
    (provider = 'kiosapi' and currency = 'USD')
    or (provider = 'kiosapi_id' and currency = 'IDR')
  ),
  constraint chk_video_provider_jobs_provider_task_nonempty check (
    provider_task_id is null or length(btrim(provider_task_id)) > 0
  ),
  constraint chk_video_provider_jobs_billing_requires_actual_cost check (
    billing_recorded = false or actual_cost is not null
  ),
  constraint chk_video_provider_jobs_storage_path check (
    storage_path is null
    or (position('..' in storage_path) = 0 and starts_with(storage_path, user_id::text || '/'))
  ),
  constraint chk_video_provider_jobs_completed_timestamp check (
    status <> 'completed' or completed_at is not null
  )
);

-- Safe rerun alignment if public.video_provider_jobs already existed from an earlier draft
alter table public.video_provider_jobs
  drop constraint if exists uq_video_provider_jobs_user_idempotency,
  drop constraint if exists uq_video_provider_jobs_user_idempotency_provider,
  drop constraint if exists chk_video_provider_jobs_provider_task_nonempty,
  add constraint chk_video_provider_jobs_provider_task_nonempty
    check (provider_task_id is null or length(btrim(provider_task_id)) > 0),
  drop constraint if exists chk_video_provider_jobs_billing_requires_actual_cost,
  add constraint chk_video_provider_jobs_billing_requires_actual_cost
    check (billing_recorded = false or actual_cost is not null);

create unique index if not exists idx_video_provider_jobs_user_idem_provider
  on public.video_provider_jobs (user_id, idempotency_key, provider);

-- Atomically allows at most ONE non-failed (active, reconciling, or completed) row per idempotency key.
-- Guarantees a job in `submitting`, `reconciling`, `queued`, `in_progress`, or `completed` can NEVER
-- be duplicated onto another provider, while allowing a fresh immutable fallback row ONLY after the
-- primary row cleanly failed with verified `INSUFFICIENT_BALANCE` (provider_task_id IS NULL).
create unique index if not exists idx_video_provider_jobs_one_active_per_idempotency
  on public.video_provider_jobs (user_id, idempotency_key)
  where status in ('submitting', 'queued', 'in_progress', 'completed', 'reconciling');

-- Guarantee each upstream provider task ID maps to at most one local video job
create unique index if not exists idx_video_provider_jobs_provider_task_unique
  on public.video_provider_jobs (provider, provider_task_id)
  where provider_task_id is not null;

create index if not exists idx_video_provider_jobs_user_created
  on public.video_provider_jobs (user_id, created_at desc);

create index if not exists idx_video_provider_jobs_user_status
  on public.video_provider_jobs (user_id, status, created_at desc);

create index if not exists idx_video_provider_jobs_project_id
  on public.video_provider_jobs (project_id);

create index if not exists idx_video_provider_jobs_production_job_id
  on public.video_provider_jobs (production_job_id);

create index if not exists idx_video_provider_jobs_scene_id
  on public.video_provider_jobs (scene_id);

-- ============================================================================
-- 3.1 ADDITIVE BILLING IDEMPOTENCY ON public.cost_records
-- ============================================================================
-- Ensures video billing deduplication is enforced at PostgreSQL unique-index level
-- in addition to `video_provider_jobs.billing_recorded`, and enforces USD/IDR consistency.
alter table public.cost_records
  add column if not exists video_provider_job_id uuid references public.video_provider_jobs(id) on delete set null,
  add column if not exists billing_idempotency_key text;

alter table public.cost_records
  drop constraint if exists chk_cost_records_billing_key_nonempty,
  add constraint chk_cost_records_billing_key_nonempty
    check (billing_idempotency_key is null or length(btrim(billing_idempotency_key)) >= 8),
  drop constraint if exists chk_cost_records_video_provider_currency,
  add constraint chk_cost_records_video_provider_currency
    check (
      video_provider_job_id is null
      or (provider = 'kiosapi' and currency = 'USD' and total_cost_idr = 0 and unit_price_idr = 0)
      or (provider = 'kiosapi_id' and currency = 'IDR' and total_cost_usd = 0 and unit_price_usd = 0)
    );

create unique index if not exists idx_cost_records_billing_idempotency_unique
  on public.cost_records (user_id, billing_idempotency_key)
  where billing_idempotency_key is not null;

create unique index if not exists idx_cost_records_one_actual_per_video_job
  on public.cost_records (video_provider_job_id)
  where video_provider_job_id is not null and record_type = 'actual';

create index if not exists idx_cost_records_video_provider_job_id
  on public.cost_records (video_provider_job_id);

-- ============================================================================
-- 4. INTEGRITY, STRICT IMMUTABLE PROVIDER BINDING & BILLING TRIGGERS
-- ============================================================================

-- 4.1 Protect ownership & domain on media_provider_state
create or replace function public.protect_media_provider_state_owner()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.user_id is distinct from old.user_id then
    raise exception 'Ownership Protection: user_id on media_provider_state cannot be changed.';
  end if;

  if new.domain is distinct from old.domain then
    raise exception 'State Integrity Protection: domain on media_provider_state cannot be changed.';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_media_provider_state_protect_owner on public.media_provider_state;
create trigger trg_media_provider_state_protect_owner
  before update on public.media_provider_state
  for each row execute function public.protect_media_provider_state_owner();

drop trigger if exists trg_media_provider_state_updated_at on public.media_provider_state;
create trigger trg_media_provider_state_updated_at
  before update on public.media_provider_state
  for each row execute function public.set_updated_at();

-- 4.2 Strict Job Provider Binding, Write-Once Task ID, Completed Job & Billing Protection
create or replace function public.protect_video_provider_jobs_binding()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- 1. Ownership & idempotency key are immutable from creation
  if new.user_id is distinct from old.user_id then
    raise exception 'Ownership Protection: user_id on video_provider_jobs cannot be changed.';
  end if;

  if new.idempotency_key is distinct from old.idempotency_key then
    raise exception 'Idempotency Protection: idempotency_key on video_provider_jobs (id=%) cannot be changed.', old.id;
  end if;

  -- 2. Provider, model_id, and currency are PERMANENTLY IMMUTABLE from row creation,
  --    including when provider_task_id is still NULL (submitting / reconciling / failed).
  if new.provider is distinct from old.provider
    or new.model_id is distinct from old.model_id
    or new.currency is distinct from old.currency
  then
    raise exception 'Job Provider Binding Protection: provider, model_id, and currency on video_provider_jobs (id=%, status=%) are immutable from creation.', old.id, old.status;
  end if;

  -- 3. provider_task_id is strictly WRITE-ONCE: NULL -> valid non-empty value only.
  --    Once populated, it can never be changed or cleared back to NULL.
  if old.provider_task_id is not null and new.provider_task_id is distinct from old.provider_task_id then
    raise exception 'Task ID Immutability Protection: provider_task_id on video_provider_jobs (id=%, task=%) cannot be modified or cleared.', old.id, old.provider_task_id;
  end if;

  if new.provider_task_id is not null and length(btrim(new.provider_task_id)) = 0 then
    raise exception 'Task ID Validation Protection: provider_task_id on video_provider_jobs (id=%) must be a non-empty string.', old.id;
  end if;

  -- 4. Completed jobs are terminal and cannot revert status or alter completion timestamp.
  if old.status = 'completed' then
    if new.status is distinct from 'completed'
      or new.completed_at is distinct from old.completed_at
    then
      raise exception 'Completed Job Protection: completed video job (id=%) cannot revert status or alter completed_at.', old.id;
    end if;
  end if;

  -- 5. Billing integrity:
  --    - Once billing_recorded = true, neither billing_recorded nor actual_cost may be modified or cleared.
  --    - billing_recorded = true requires actual_cost IS NOT NULL.
  if old.billing_recorded = true then
    if new.billing_recorded is distinct from true then
      raise exception 'Billing Protection: billing_recorded on video_provider_jobs (id=%) cannot be reverted to false.', old.id;
    end if;

    if new.actual_cost is distinct from old.actual_cost then
      raise exception 'Billing Protection: actual_cost on video_provider_jobs (id=%) cannot be changed or cleared after billing_recorded is true.', old.id;
    end if;
  end if;

  if new.billing_recorded = true and new.actual_cost is null then
    raise exception 'Billing Protection: billing_recorded cannot be set to true while actual_cost is NULL on video_provider_jobs (id=%).', old.id;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_video_provider_jobs_protect_binding on public.video_provider_jobs;
create trigger trg_video_provider_jobs_protect_binding
  before update on public.video_provider_jobs
  for each row execute function public.protect_video_provider_jobs_binding();

drop trigger if exists trg_video_provider_jobs_updated_at on public.video_provider_jobs;
create trigger trg_video_provider_jobs_updated_at
  before update on public.video_provider_jobs
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 5. LEAST-PRIVILEGE GRANTS & STRICT SINGLE-OWNER RLS POLICIES
-- ============================================================================
do $$
declare
  tbl text;
begin
  foreach tbl in array array['media_provider_state', 'video_provider_jobs']
  loop
    execute format('alter table public.%I enable row level security;', tbl);
    execute format('revoke all on table public.%I from public;', tbl);
    execute format('revoke all on table public.%I from anon;', tbl);
    execute format('revoke all on table public.%I from authenticated;', tbl);
    execute format('grant select on table public.%I to authenticated;', tbl);
    execute format('grant all on table public.%I to service_role;', tbl);

    execute format('drop policy if exists "%s_insert_own" on public.%I;', tbl, tbl);
    execute format('drop policy if exists "%s_update_own" on public.%I;', tbl, tbl);
    execute format('drop policy if exists "%s_delete_own" on public.%I;', tbl, tbl);

    execute format('drop policy if exists "%s_select_own" on public.%I;', tbl, tbl);
    execute format(
      'create policy "%s_select_own" on public.%I for select to authenticated using ((select auth.uid()) = user_id);',
      tbl, tbl
    );
  end loop;
end $$;

commit;
