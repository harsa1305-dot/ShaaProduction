-- ============================================================================
-- SHAA PRODUCTIONS — PHASE 4 MASTER ENHANCEMENTS MIGRATION (ADDITIVE ONLY)
-- ============================================================================
-- File: supabase/migrations/20261206000008_phase4_master_enhancements.sql
-- IMPORTANT: DO NOT EXECUTE WITHOUT OWNER REVIEW.
--
-- Prerequisites (already applied — DO NOT modify or re-run 000001–000006):
--   1. 20261206000001_phase1_foundation.sql
--      (required: users, user_settings, series, projects, scenes, characters,
--       cost_records, public.set_updated_at())
--   2. 20261206000002_phase2_voice_engine.sql (hardens public.set_updated_at())
--   3. 20261206000003_single_owner_security.sql (baseline schema lineage)
--   4. 20261206000004_owner_login_identity.sql (baseline schema lineage)
--   5. 20261206000005_phase3_video_provider_router.sql
--      (required: public.media_provider_state)
--   6. 20261206000006_phase4_anime_production.sql
--      (optional at SQL level: conversion columns on public.production_runs are
--       added only when `to_regclass('public.production_runs')` is non-null)
--
-- Deferred Migration Note — 20261206000007_phase4_privilege_hardening.sql:
--   - `000007` is NOT a prerequisite for this migration (`000008`).
--   - Technically, `000008` has ZERO SQL dependency on `000007` (it does not
--     reference any function, trigger, or grant created by `000007`, and it
--     applies RLS + least-privilege `authenticated = SELECT ONLY` grants to its
--     3 new tables independently in Sections 7–8).
--   - `000007` remains intentionally DEFERRED until Production and any active
--     legacy Preview deployments sharing this Supabase project are upgraded to
--     use the `service_role` provider logger (`src/lib/providers/provider-logger.ts`),
--     so older deployments do not lose `provider_logs` / `cost_records` inserts.
--
-- Features enabled by this migration:
--   B. Decoupled `generation_resolution` (`768P` | `2K`) vs `target_resolution`
--      (`720p` | `1080p`) on `projects`, `series`, `user_settings` (+ optional
--      conversion metadata on `production_runs`).
--   D. Multi-Character Selection:
--      - Optional `presenter_slug` (nullable: allows "Tanpa Presenter")
--      - `projects.main_cast_slugs` text[]
--      - `public.project_cast_members` (with independent per-character identity lock)
--      - `public.scene_character_assignments` (1..N characters per scene)
--   E. Provider Balance & Budget Monitor:
--      - `public.provider_balance_snapshots` (strict currency & source_type CHECK:
--        manual USD snapshots for KiosAPI.com & Sumopod with separated credit
--        buckets, plus last-known IDR live_cache for Kiosapi.id).
--
-- Safety guarantees:
--   - Atomic single transaction (`begin; ... commit;`).
--   - Rerun-safe / idempotent.
--   - ZERO destructive statements (no removing tables, no clearing rows).
--   - Least-privilege grants: `public` / `anon` = NONE, `authenticated` = SELECT
--     ONLY on all new tables (owner RLS via `(select auth.uid()) = user_id`),
--     `service_role` = ALL.
--   - Triggers use `SECURITY INVOKER` + `set search_path = ''`.
-- ============================================================================

begin;

-- ============================================================================
-- 1. PREFLIGHT GUARD — VERIFY PREREQUISITE TABLES & HELPER FUNCTION
-- ============================================================================
do $$
declare
  v_tbl text;
begin
  foreach v_tbl in array array[
    'users',
    'user_settings',
    'series',
    'projects',
    'scenes',
    'characters',
    'cost_records',
    'media_provider_state'
  ]
  loop
    if to_regclass(format('public.%I', v_tbl)) is null then
      raise exception
        'Prerequisite missing: public.% does not exist. Apply prior migrations before running 20261206000008_phase4_master_enhancements.sql.',
        v_tbl;
    end if;
  end loop;

  if to_regprocedure('public.set_updated_at()') is null then
    raise exception
      'Prerequisite missing: function public.set_updated_at() does not exist.';
  end if;
end $$;

-- ============================================================================
-- 2. DECOUPLED GENERATION RESOLUTION + OPTIONAL PRESENTER ON EXISTING TABLES
-- ============================================================================
do $$
declare
  v_added_proj_gen boolean := false;
  v_added_series_gen boolean := false;
  v_added_settings_gen boolean := false;
  v_con record;
  v_proj_con_count integer;
  v_series_con_count integer;
begin
  -- 2a. public.projects.generation_resolution (`768P` | `2K`)
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'projects'
      and column_name = 'generation_resolution'
  ) then
    alter table public.projects
      add column generation_resolution text not null default '2K';
    v_added_proj_gen := true;
  end if;

  if v_added_proj_gen then
    -- Preserve legacy meaning ONLY on initial column creation (never overwrites intentional 2K->720p on reruns)
    update public.projects
      set generation_resolution = '768P'
      where target_resolution = '720p';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.projects'::regclass
      and conname = 'chk_projects_generation_resolution'
  ) then
    alter table public.projects
      add constraint chk_projects_generation_resolution
      check (generation_resolution in ('768P', '2K'));
  end if;

  -- 2b. public.projects.main_cast_slugs (text[])
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'projects'
      and column_name = 'main_cast_slugs'
  ) then
    alter table public.projects
      add column main_cast_slugs text[] not null default '{}'::text[];
  end if;

  -- Safe additive backfill for legacy single-character projects lacking main_cast_slugs
  update public.projects
    set main_cast_slugs = array[presenter_slug]
    where cardinality(main_cast_slugs) = 0
      and presenter_slug is not null;

  -- 2c. Make public.projects.presenter_slug nullable (optional presenter / "Tanpa Presenter")
  alter table public.projects
    alter column presenter_slug drop not null;

  -- Replace any existing single-column CHECK constraints on projects.presenter_slug dynamically
  for v_con in
    select c.conname
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_attribute a
      on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.conrelid = 'public.projects'::regclass
      and c.contype = 'c'
      and array_length(c.conkey, 1) = 1
      and a.attname = 'presenter_slug'
  loop
    execute format(
      'alter table public.projects drop constraint if exists %I',
      v_con.conname
    );
  end loop;

  alter table public.projects
    add constraint chk_projects_presenter_slug_optional
    check (presenter_slug is null or presenter_slug in ('neoz', 'vara', 'yuji'));

  select count(*)::integer
    into v_proj_con_count
  from pg_catalog.pg_constraint c
  join pg_catalog.pg_attribute a
    on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
  where c.conrelid = 'public.projects'::regclass
    and c.contype = 'c'
    and array_length(c.conkey, 1) = 1
    and a.attname = 'presenter_slug';

  if v_proj_con_count <> 1 then
    raise exception
      'Invariant failed: expected exactly 1 single-column CHECK on public.projects.presenter_slug, found %.',
      v_proj_con_count;
  end if;

  -- 2d. public.series.generation_resolution + nullable presenter_slug
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'series'
      and column_name = 'generation_resolution'
  ) then
    alter table public.series
      add column generation_resolution text not null default '2K';
    v_added_series_gen := true;
  end if;

  if v_added_series_gen then
    update public.series
      set generation_resolution = '768P'
      where target_resolution = '720p';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.series'::regclass
      and conname = 'chk_series_generation_resolution'
  ) then
    alter table public.series
      add constraint chk_series_generation_resolution
      check (generation_resolution in ('768P', '2K'));
  end if;

  alter table public.series
    alter column presenter_slug drop not null;

  for v_con in
    select c.conname
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_attribute a
      on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.conrelid = 'public.series'::regclass
      and c.contype = 'c'
      and array_length(c.conkey, 1) = 1
      and a.attname = 'presenter_slug'
  loop
    execute format(
      'alter table public.series drop constraint if exists %I',
      v_con.conname
    );
  end loop;

  alter table public.series
    add constraint chk_series_presenter_slug_optional
    check (presenter_slug is null or presenter_slug in ('neoz', 'vara', 'yuji'));

  select count(*)::integer
    into v_series_con_count
  from pg_catalog.pg_constraint c
  join pg_catalog.pg_attribute a
    on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
  where c.conrelid = 'public.series'::regclass
    and c.contype = 'c'
    and array_length(c.conkey, 1) = 1
    and a.attname = 'presenter_slug';

  if v_series_con_count <> 1 then
    raise exception
      'Invariant failed: expected exactly 1 single-column CHECK on public.series.presenter_slug, found %.',
      v_series_con_count;
  end if;

  -- 2e. public.user_settings.default_generation_resolution
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'user_settings'
      and column_name = 'default_generation_resolution'
  ) then
    alter table public.user_settings
      add column default_generation_resolution text not null default '2K';
    v_added_settings_gen := true;
  end if;

  if v_added_settings_gen then
    update public.user_settings
      set default_generation_resolution = '768P'
      where default_resolution = '720p';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'chk_user_settings_default_generation_resolution'
  ) then
    alter table public.user_settings
      add constraint chk_user_settings_default_generation_resolution
      check (default_generation_resolution in ('768P', '2K'));
  end if;

  -- 2f. Optional additive conversion metadata on public.production_runs (if table exists)
  if to_regclass('public.production_runs') is not null then
    if not exists (
      select 1 from information_schema.columns
      where table_schema = 'public'
        and table_name = 'production_runs'
        and column_name = 'conversion_type'
    ) then
      alter table public.production_runs
        add column conversion_type text not null default 'downscale';
    end if;

    if not exists (
      select 1 from pg_catalog.pg_constraint
      where conrelid = 'public.production_runs'::regclass
        and conname = 'chk_production_runs_conversion_type'
    ) then
      alter table public.production_runs
        add constraint chk_production_runs_conversion_type
        check (conversion_type in ('downscale', 'upscale'));
    end if;

    if not exists (
      select 1 from information_schema.columns
      where table_schema = 'public'
        and table_name = 'production_runs'
        and column_name = 'conversion_label'
    ) then
      alter table public.production_runs
        add column conversion_label text not null default '';
    end if;
  end if;
end $$;

-- ============================================================================
-- 3. NEW TABLE: public.project_cast_members (MULTI-CHARACTER + INDEPENDENT LOCK)
-- ============================================================================
create table if not exists public.project_cast_members (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  character_id uuid references public.characters(id) on delete set null,
  character_slug text not null,
  role text not null default 'supporting',
  is_presenter boolean not null default false,
  identity_locked boolean not null default false,
  locked_at timestamptz,
  approved_at timestamptz,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_project_cast_slug_format
    check (character_slug ~ '^[a-z0-9_-]{2,60}$'),
  constraint chk_project_cast_role
    check (role in ('lead', 'supporting', 'cameo', 'presenter', 'narrator', 'protagonist', 'antagonist')),
  constraint uq_project_cast_project_slug
    unique (project_id, character_slug)
);

create index if not exists idx_project_cast_members_user_id
  on public.project_cast_members (user_id);

create index if not exists idx_project_cast_members_project_id
  on public.project_cast_members (project_id);

create index if not exists idx_project_cast_members_character_id
  on public.project_cast_members (character_id)
  where character_id is not null;

-- At most one designated presenter per project (zero allowed = "Tanpa Presenter")
create unique index if not exists idx_project_cast_one_presenter_per_project
  on public.project_cast_members (project_id)
  where is_presenter = true;

-- Idempotent additive backfill for legacy single-character projects ONLY
-- (Skips any project that already has app-managed rows in project_cast_members,
--  protects idx_project_cast_one_presenter_per_project on reruns, and never
--  auto-locks or overwrites existing cast/presenter selections.)
insert into public.project_cast_members (
  user_id,
  project_id,
  character_slug,
  role,
  is_presenter,
  identity_locked
)
select
  p.user_id,
  p.id,
  lower(trim(p.presenter_slug)),
  'lead',
  true,
  false
from public.projects p
where p.presenter_slug is not null
  and trim(p.presenter_slug) <> ''
  and not exists (
    select 1
    from public.project_cast_members pcm
    where pcm.project_id = p.id
  )
on conflict do nothing;

-- ============================================================================
-- 4. NEW TABLE: public.scene_character_assignments (1..N PER SCENE)
-- ============================================================================
create table if not exists public.scene_character_assignments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  scene_id uuid not null references public.scenes(id) on delete cascade,
  character_id uuid references public.characters(id) on delete set null,
  character_slug text not null,
  scene_role text not null default 'supporting',
  acting_direction text not null default '',
  interaction_notes text not null default '',
  voice_profile_id text,
  reference_storage_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_scene_char_slug_format
    check (character_slug ~ '^[a-z0-9_-]{1,60}$'),
  constraint chk_scene_char_role
    check (scene_role in ('lead', 'supporting', 'cameo', 'presenter', 'narrator')),
  constraint uq_scene_char_scene_slug
    unique (scene_id, character_slug)
);

create index if not exists idx_scene_char_assign_user_id
  on public.scene_character_assignments (user_id);

create index if not exists idx_scene_char_assign_project_id
  on public.scene_character_assignments (project_id);

create index if not exists idx_scene_char_assign_scene_id
  on public.scene_character_assignments (scene_id);

-- ============================================================================
-- 5. NEW TABLE: public.provider_balance_snapshots (LIVE CACHE & MANUAL USD)
-- ============================================================================
create table if not exists public.provider_balance_snapshots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  provider text not null,
  source_type text not null,
  currency text not null,
  balance_usd numeric(14, 6),
  balance_idr numeric(16, 2),
  -- Strictly separated Sumopod credit buckets per official documentation
  ai_balance_usd numeric(14, 6),
  main_billing_credit_usd numeric(14, 6),
  api_key_spending_limit_usd numeric(14, 6),
  -- Kiosapi.id read-only metadata from GET /v1/saldo & GET /v1/tier
  tier_name text,
  discount_pct numeric(5, 2),
  month_spend_idr numeric(16, 2),
  bonus_tokens bigint,
  monthly_cap_idr numeric(16, 2),
  notes text not null default '',
  last_error text,
  captured_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_balance_snapshot_provider
    check (provider in ('kiosapi', 'kiosapi_id', 'sumopod')),
  constraint chk_balance_snapshot_source_type
    check (source_type in ('live_cache', 'manual_snapshot')),
  constraint chk_balance_snapshot_currency
    check (currency in ('USD', 'IDR')),
  constraint chk_balance_snapshot_provider_binding
    check (
      (provider = 'kiosapi' and currency = 'USD' and source_type = 'manual_snapshot')
      or (provider = 'sumopod' and currency = 'USD' and source_type = 'manual_snapshot')
      or (provider = 'kiosapi_id' and currency = 'IDR' and source_type = 'live_cache')
    ),
  constraint chk_balance_snapshot_non_negative_usd
    check (
      (balance_usd is null or balance_usd >= 0)
      and (ai_balance_usd is null or ai_balance_usd >= 0)
      and (main_billing_credit_usd is null or main_billing_credit_usd >= 0)
      and (api_key_spending_limit_usd is null or api_key_spending_limit_usd >= 0)
    ),
  constraint chk_balance_snapshot_non_negative_idr
    check (
      (balance_idr is null or balance_idr >= 0)
      and (month_spend_idr is null or month_spend_idr >= 0)
      and (bonus_tokens is null or bonus_tokens >= 0)
      and (monthly_cap_idr is null or monthly_cap_idr >= 0)
    ),
  constraint chk_balance_snapshot_discount_pct
    check (discount_pct is null or (discount_pct >= 0 and discount_pct <= 100)),
  constraint uq_provider_balance_snapshot_user_provider_source
    unique (user_id, provider, source_type)
);

create index if not exists idx_provider_balance_snapshots_user_captured
  on public.provider_balance_snapshots (user_id, captured_at desc);

-- ============================================================================
-- 6. INTEGRITY & UPDATED_AT TRIGGERS (SECURITY INVOKER, EMPTY search_path)
-- ============================================================================
create or replace function public.protect_project_cast_integrity()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_proj_owner uuid;
begin
  new.character_slug := lower(trim(new.character_slug));

  select p.user_id into v_proj_owner
  from public.projects p
  where p.id = new.project_id;

  if v_proj_owner is null or v_proj_owner <> new.user_id then
    raise exception 'Cross-owner or missing project reference on project_cast_members.';
  end if;

  if tg_op = 'UPDATE' and new.user_id <> old.user_id then
    raise exception 'user_id is immutable on project_cast_members.';
  end if;

  if tg_op = 'UPDATE' and new.project_id <> old.project_id then
    raise exception 'project_id is immutable on project_cast_members.';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_project_cast_members_integrity on public.project_cast_members;
create trigger trg_project_cast_members_integrity
  before insert or update on public.project_cast_members
  for each row execute function public.protect_project_cast_integrity();

drop trigger if exists trg_project_cast_members_updated_at on public.project_cast_members;
create trigger trg_project_cast_members_updated_at
  before update on public.project_cast_members
  for each row execute function public.set_updated_at();

create or replace function public.protect_scene_assignment_integrity()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_scene_owner uuid;
  v_scene_project uuid;
begin
  new.character_slug := lower(trim(new.character_slug));

  select s.user_id, s.project_id
    into v_scene_owner, v_scene_project
  from public.scenes s
  where s.id = new.scene_id;

  if v_scene_owner is null or v_scene_owner <> new.user_id or v_scene_project <> new.project_id then
    raise exception 'Scene ownership or project mismatch on scene_character_assignments.';
  end if;

  if tg_op = 'UPDATE' and (new.user_id <> old.user_id or new.project_id <> old.project_id or new.scene_id <> old.scene_id) then
    raise exception 'Ownership and scene bindings are immutable on scene_character_assignments.';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_scene_char_assign_integrity on public.scene_character_assignments;
create trigger trg_scene_char_assign_integrity
  before insert or update on public.scene_character_assignments
  for each row execute function public.protect_scene_assignment_integrity();

drop trigger if exists trg_scene_char_assign_updated_at on public.scene_character_assignments;
create trigger trg_scene_char_assign_updated_at
  before update on public.scene_character_assignments
  for each row execute function public.set_updated_at();

create or replace function public.protect_balance_snapshot_owner()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (new.user_id <> old.user_id or new.provider <> old.provider or new.source_type <> old.source_type) then
    raise exception 'user_id, provider, and source_type are immutable on provider_balance_snapshots.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_balance_snapshot_owner on public.provider_balance_snapshots;
create trigger trg_balance_snapshot_owner
  before update on public.provider_balance_snapshots
  for each row execute function public.protect_balance_snapshot_owner();

drop trigger if exists trg_balance_snapshot_updated_at on public.provider_balance_snapshots;
create trigger trg_balance_snapshot_updated_at
  before update on public.provider_balance_snapshots
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 7. STRICT RLS POLICIES & LEAST-PRIVILEGE GRANTS (authenticated = SELECT ONLY)
-- ============================================================================
alter table public.project_cast_members enable row level security;
alter table public.scene_character_assignments enable row level security;
alter table public.provider_balance_snapshots enable row level security;

drop policy if exists project_cast_members_select_own on public.project_cast_members;
create policy project_cast_members_select_own
  on public.project_cast_members
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists scene_character_assignments_select_own on public.scene_character_assignments;
create policy scene_character_assignments_select_own
  on public.scene_character_assignments
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists provider_balance_snapshots_select_own on public.provider_balance_snapshots;
create policy provider_balance_snapshots_select_own
  on public.provider_balance_snapshots
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- Revoke ALL default privileges from public, anon, and authenticated first
revoke all on table public.project_cast_members from public, anon, authenticated;
revoke all on table public.scene_character_assignments from public, anon, authenticated;
revoke all on table public.provider_balance_snapshots from public, anon, authenticated;

-- Grant strictly SELECT to authenticated (all writes run server-side via service_role)
grant select on table public.project_cast_members to authenticated;
grant select on table public.scene_character_assignments to authenticated;
grant select on table public.provider_balance_snapshots to authenticated;

-- Retain full server-side access for service_role
grant all on table public.project_cast_members to service_role;
grant all on table public.scene_character_assignments to service_role;
grant all on table public.provider_balance_snapshots to service_role;

-- ============================================================================
-- 8. IN-TRANSACTION SELF-VERIFICATION (FAIL-CLOSED ON PRIVILEGE / RLS DRIFT)
-- ============================================================================
do $$
declare
  v_tbl text;
  v_priv text;
  v_rls boolean;
begin
  foreach v_tbl in array array[
    'project_cast_members',
    'scene_character_assignments',
    'provider_balance_snapshots'
  ]
  loop
    select c.relrowsecurity
      into v_rls
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = v_tbl;

    if v_rls is not true then
      raise exception 'RLS verification failed: public.% does not have row level security enabled.', v_tbl;
    end if;

    if has_table_privilege('anon', format('public.%I', v_tbl), 'SELECT') then
      raise exception 'Privilege violation: anon must NOT have SELECT on public.%.', v_tbl;
    end if;

    if not has_table_privilege('authenticated', format('public.%I', v_tbl), 'SELECT') then
      raise exception 'Privilege violation: authenticated missing SELECT on public.%.', v_tbl;
    end if;

    foreach v_priv in array array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
    loop
      if has_table_privilege('authenticated', format('public.%I', v_tbl), v_priv) then
        raise exception 'Least-privilege violation: authenticated must NOT have % on public.%.', v_priv, v_tbl;
      end if;
    end loop;

    if not has_table_privilege('service_role', format('public.%I', v_tbl), 'INSERT') then
      raise exception 'Privilege violation: service_role missing INSERT on public.%.', v_tbl;
    end if;
  end loop;
end $$;

commit;
