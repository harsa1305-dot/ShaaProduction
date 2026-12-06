-- ============================================================================
-- SHAA PRODUCTIONS — PHASE 4 SECURITY PRIVILEGE HARDENING MIGRATION
-- ============================================================================
-- IMPORTANT: DO NOT EXECUTE WITHOUT OWNER REVIEW.
-- Prerequisites (already applied — DO NOT re-run 000001–000006):
--   1. supabase/migrations/20261206000001_phase1_foundation.sql
--   2. supabase/migrations/20261206000002_phase2_voice_engine.sql
--   3. supabase/migrations/20261206000003_single_owner_security.sql
--   4. supabase/migrations/20261206000004_owner_login_identity.sql
--   5. supabase/migrations/20261206000005_phase3_video_provider_router.sql
--   6. supabase/migrations/20261206000006_phase4_anime_production.sql
--
-- Root Cause Addressed:
--   Supabase default privileges grant ALL table privileges
--   (SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER) on new
--   tables in schema `public` to `authenticated`. Phase 1 (`000001`) revoked
--   ALL from `public` and `anon`, but omitted `REVOKE ALL ... FROM authenticated`
--   prior to granting DML. As a result, dangerous non-CRUD privileges
--   (`TRUNCATE`, `REFERENCES`, `TRIGGER`) and unused write privileges remained
--   granted to `authenticated` on legacy Phase 1 tables.
--
-- Properties:
--   - Strictly additive & transactional (`begin; ... commit;`).
--   - Idempotent (safe to rerun without side effects).
--   - ZERO `DROP TABLE`, ZERO `TRUNCATE`, ZERO row mutations / data loss.
--   - Does NOT modify migrations 000001–000006.
--   - Preserves existing `*_select_own` owner-isolation RLS policies untouched.
--
-- ============================================================================
-- PRIVILEGE MATRIX: BEFORE vs. AFTER (`authenticated` role)
-- ============================================================================
-- 1) 7 Primary Live-Audited Tables (all server-written via `service_role`
--    once `src/lib/providers/provider-logger.ts` uses `createSupabaseAdminClient()`):
--      Table            | BEFORE (authenticated)                              | AFTER (authenticated)
--      -----------------+-----------------------------------------------------+----------------------
--      approvals        | DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPD| SELECT
--      audio_assets     | DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPD| SELECT
--      cost_records     | DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPD| SELECT (+ ledger trigger)
--      production_jobs  | DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPD| SELECT
--      scripts          | DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPD| SELECT
--      subtitles        | DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPD| SELECT
--      video_assets     | DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPD| SELECT
--
-- 2) 8 Companion Phase 1 Server-Written Tables (same root cause; zero writes
--    via `authenticated` — all writes execute server-side via `service_role`):
--      provider_logs, series, projects, episodes, research_sources,
--      environments, scenes, storyboards
--      BEFORE: DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
--      AFTER : SELECT
--
-- 3) 3 Active Server-Action Tables (written via authenticated server client
--    in `src/app/(studio)/settings/actions.ts`, protected by owner RLS):
--      Table                | BEFORE                                         | AFTER (authenticated)
--      ---------------------+------------------------------------------------+----------------------
--      user_settings        | DEL,INS,REF,SEL,TRG,TRUNC,UPD                  | SELECT, INSERT, UPDATE
--      character_references | DEL,INS,REF,SEL,TRG,TRUNC,UPD                  | SELECT, INSERT, UPDATE
--      characters           | DEL,INS,REF,SEL,TRG,TRUNC,UPD                  | SELECT, UPDATE
--
-- 4) `public` / `anon`: ZERO privileges on ALL tables above.
-- 5) `service_role`   : ALL privileges retained for backend APIs & FFmpeg worker.
--
-- Technical Justification for RLS Policy Changes:
--   - On the 15 `SELECT`-only tables, obsolete Phase 1 write policies
--     (`*_insert_own`, `*_update_own`, `*_delete_own`) are dropped strictly
--     for defense-in-depth (consistent with 000002, 000003, 000005, 000006),
--     so an accidental future `GRANT` cannot re-open direct client tampering
--     with billing (`cost_records`), approval gates, jobs, or media assets.
--   - Existing `*_select_own` policies are NOT modified.
--   - Existing RLS policies on `user_settings`, `character_references`, and
--     `characters` are NOT modified (`settings/actions.ts` remains intact).
-- ============================================================================

begin;

-- ============================================================================
-- 1. PREFLIGHT GUARD (VERIFY EXPECTED TABLES & PHASE 1–4 BILLING COLUMNS)
-- ============================================================================
do $$
declare
  v_tbl text;
  v_cost_cols integer;
begin
  foreach v_tbl in array array[
    'approvals',
    'audio_assets',
    'cost_records',
    'production_jobs',
    'scripts',
    'subtitles',
    'video_assets',
    'provider_logs',
    'series',
    'projects',
    'episodes',
    'research_sources',
    'environments',
    'scenes',
    'storyboards',
    'user_settings',
    'character_references',
    'characters'
  ]
  loop
    if to_regclass(format('public.%I', v_tbl)) is null then
      raise exception 'Prerequisite missing: table public.% does not exist. Verify Phase 1–4 migrations before running 20261206000007_phase4_privilege_hardening.sql.', v_tbl;
    end if;
  end loop;

  select count(*)::integer
  into v_cost_cols
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'cost_records'
    and column_name in (
      'input_chars',
      'unit_price_idr',
      'total_cost_idr',
      'video_provider_job_id',
      'billing_idempotency_key',
      'production_run_id'
    );

  if v_cost_cols <> 6 then
    raise exception 'Prerequisite missing: expected 6 Phase 2–4 columns on public.cost_records (found %). Verify migrations 000002, 000005, and 000006 first.', v_cost_cols;
  end if;
end $$;

-- ============================================================================
-- 2. LOCK 7 PRIMARY AUDITED TABLES + 8 COMPANION SERVER-WRITTEN TABLES TO SELECT ONLY
-- ============================================================================
-- Notice: `REVOKE ALL ... FROM authenticated` explicitly strips Supabase default
-- `TRUNCATE`, `REFERENCES`, `TRIGGER`, `INSERT`, `UPDATE`, and `DELETE` grants.
do $$
declare
  v_tbl text;
begin
  foreach v_tbl in array array[
    -- 7 primary tables reported in live Supabase privilege audit
    'approvals',
    'audio_assets',
    'cost_records',
    'production_jobs',
    'scripts',
    'subtitles',
    'video_assets',
    -- 8 companion Phase 1 server-written tables (all writes use service_role)
    'provider_logs',
    'series',
    'projects',
    'episodes',
    'research_sources',
    'environments',
    'scenes',
    'storyboards'
  ]
  loop
    execute format('alter table public.%I enable row level security;', v_tbl);
    execute format('revoke all on table public.%I from public;', v_tbl);
    execute format('revoke all on table public.%I from anon;', v_tbl);
    execute format('revoke all on table public.%I from authenticated;', v_tbl);
    execute format('grant select on table public.%I to authenticated;', v_tbl);
    execute format('grant all on table public.%I to service_role;', v_tbl);

    -- Defense-in-depth: drop stale write policies on SELECT-only tables (leaves `*_select_own` untouched)
    execute format('drop policy if exists "%s_insert_own" on public.%I;', v_tbl, v_tbl);
    execute format('drop policy if exists "%s_update_own" on public.%I;', v_tbl, v_tbl);
    execute format('drop policy if exists "%s_delete_own" on public.%I;', v_tbl, v_tbl);
  end loop;
end $$;

-- ============================================================================
-- 3. STRIP EXCESS PRIVILEGES ON 3 ACTIVE SERVER-ACTION TABLES (NO POLICY CHANGES)
-- ============================================================================
-- Keeps ONLY the exact DML used by `src/app/(studio)/settings/actions.ts`:
--   - `user_settings`       : SELECT, INSERT, UPDATE (for `.upsert()` on `user_id`)
--   - `character_references`: SELECT, INSERT, UPDATE (demote old primary + insert new sheet)
--   - `characters`          : SELECT, UPDATE (read mascot row + set `identity_locked = true`)
-- Revokes `DELETE`, `TRUNCATE`, `REFERENCES`, and `TRIGGER` from `authenticated` (and `INSERT` on `characters`).
-- Existing owner-scoped RLS policies remain completely untouched.

alter table public.user_settings enable row level security;
revoke all on table public.user_settings from public;
revoke all on table public.user_settings from anon;
revoke all on table public.user_settings from authenticated;
grant select, insert, update on table public.user_settings to authenticated;
grant all on table public.user_settings to service_role;

alter table public.character_references enable row level security;
revoke all on table public.character_references from public;
revoke all on table public.character_references from anon;
revoke all on table public.character_references from authenticated;
grant select, insert, update on table public.character_references to authenticated;
grant all on table public.character_references to service_role;

alter table public.characters enable row level security;
revoke all on table public.characters from public;
revoke all on table public.characters from anon;
revoke all on table public.characters from authenticated;
grant select, update on table public.characters to authenticated;
grant all on table public.characters to service_role;

-- ============================================================================
-- 4. DEFENSIVE RE-CHECK ON 4 PHASE 4 TABLES (IF PRESENT — NO POLICY REWRITE)
-- ============================================================================
do $$
declare
  v_tbl text;
begin
  foreach v_tbl in array array[
    'production_runs',
    'production_clip_plans',
    'production_timelines',
    'production_publishing_packages'
  ]
  loop
    if to_regclass(format('public.%I', v_tbl)) is not null then
      execute format('alter table public.%I enable row level security;', v_tbl);
      execute format('revoke all on table public.%I from public;', v_tbl);
      execute format('revoke all on table public.%I from anon;', v_tbl);
      execute format('revoke all on table public.%I from authenticated;', v_tbl);
      execute format('grant select on table public.%I to authenticated;', v_tbl);
      execute format('grant all on table public.%I to service_role;', v_tbl);
    end if;
  end loop;
end $$;

-- ============================================================================
-- 5. BILLING LEDGER IMMUTABILITY TRIGGER ON public.cost_records
-- ============================================================================
-- Protects financial & provenance columns on `actual` and `refund` ledger rows
-- against tampering or accidental `UPDATE` (even from server code).
-- Deliberately permits PostgreSQL `ON DELETE SET NULL` cascading (`non-null -> NULL`)
-- on nullable FK reference columns (`project_id`, `episode_id`, `production_job_id`,
-- `video_provider_job_id`, `production_run_id`) so deleting a parent project never breaks.
create or replace function public.protect_cost_records_ledger()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.id is distinct from old.id
    or new.user_id is distinct from old.user_id
    or new.created_at is distinct from old.created_at
  then
    raise exception 'Billing Ledger Protection: id, user_id, and created_at on public.cost_records (id=%) are immutable.', old.id;
  end if;

  if old.record_type in ('actual', 'refund') then
    if new.record_type is distinct from old.record_type
      or new.category is distinct from old.category
      or new.provider is distinct from old.provider
      or new.model_id is distinct from old.model_id
      or new.units is distinct from old.units
      or new.unit_type is distinct from old.unit_type
      or new.unit_price_usd is distinct from old.unit_price_usd
      or new.total_cost_usd is distinct from old.total_cost_usd
      or new.unit_price_idr is distinct from old.unit_price_idr
      or new.total_cost_idr is distinct from old.total_cost_idr
      or new.currency is distinct from old.currency
      or new.input_chars is distinct from old.input_chars
      or new.billing_idempotency_key is distinct from old.billing_idempotency_key
      or new.metadata is distinct from old.metadata
    then
      raise exception 'Billing Ledger Protection: actual/refund cost record (id=%, type=%) is immutable and cannot be modified. Record a compensating refund row instead.', old.id, old.record_type;
    end if;

    -- Allow FK cleanup only when cascading to NULL (`ON DELETE SET NULL`), never reassignment
    if (new.project_id is not null and new.project_id is distinct from old.project_id)
      or (new.episode_id is not null and new.episode_id is distinct from old.episode_id)
      or (new.production_job_id is not null and new.production_job_id is distinct from old.production_job_id)
      or (new.video_provider_job_id is not null and new.video_provider_job_id is distinct from old.video_provider_job_id)
      or (new.production_run_id is not null and new.production_run_id is distinct from old.production_run_id)
    then
      raise exception 'Billing Ledger Protection: foreign keys on actual/refund cost record (id=%) cannot be reassigned (only ON DELETE SET NULL is permitted).', old.id;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_cost_records_protect_ledger on public.cost_records;
create trigger trg_cost_records_protect_ledger
  before update on public.cost_records
  for each row execute function public.protect_cost_records_ledger();

-- ============================================================================
-- 6. IN-TRANSACTION POST-HARDENING PRIVILEGE ASSERTION
-- ============================================================================
-- Verifies exact effective privileges for `anon`, `authenticated`, and `service_role`.
-- Any unexpected privilege causes immediate atomic ROLLBACK.
do $$
declare
  v_tbl text;
  v_oid oid;
  v_priv text;
begin
  -- 6.1 Verify 15 SELECT-only tables
  foreach v_tbl in array array[
    'approvals',
    'audio_assets',
    'cost_records',
    'production_jobs',
    'scripts',
    'subtitles',
    'video_assets',
    'provider_logs',
    'series',
    'projects',
    'episodes',
    'research_sources',
    'environments',
    'scenes',
    'storyboards'
  ]
  loop
    v_oid := to_regclass(format('public.%I', v_tbl));

    foreach v_priv in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
    loop
      if pg_catalog.has_table_privilege('anon'::name, v_oid, v_priv) then
        raise exception 'Privilege Hardening Failed: anon still has % on public.%', v_priv, v_tbl;
      end if;
    end loop;

    if not pg_catalog.has_table_privilege('authenticated'::name, v_oid, 'SELECT') then
      raise exception 'Privilege Hardening Failed: authenticated missing SELECT on public.%', v_tbl;
    end if;

    foreach v_priv in array array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
    loop
      if pg_catalog.has_table_privilege('authenticated'::name, v_oid, v_priv) then
        raise exception 'Privilege Hardening Failed: authenticated still has % on public.%', v_priv, v_tbl;
      end if;
    end loop;

    foreach v_priv in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE']
    loop
      if not pg_catalog.has_table_privilege('service_role'::name, v_oid, v_priv) then
        raise exception 'Privilege Hardening Failed: service_role missing % on public.%', v_priv, v_tbl;
      end if;
    end loop;
  end loop;

  -- 6.2 Verify 3 active Server-Action tables have NO dangerous/unused privileges
  foreach v_tbl in array array['user_settings', 'character_references', 'characters']
  loop
    v_oid := to_regclass(format('public.%I', v_tbl));

    foreach v_priv in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
    loop
      if pg_catalog.has_table_privilege('anon'::name, v_oid, v_priv) then
        raise exception 'Privilege Hardening Failed: anon still has % on public.%', v_priv, v_tbl;
      end if;
    end loop;

    foreach v_priv in array array['DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
    loop
      if pg_catalog.has_table_privilege('authenticated'::name, v_oid, v_priv) then
        raise exception 'Privilege Hardening Failed: authenticated still has % on public.%', v_priv, v_tbl;
      end if;
    end loop;

    if not pg_catalog.has_table_privilege('authenticated'::name, v_oid, 'SELECT')
      or not pg_catalog.has_table_privilege('authenticated'::name, v_oid, 'UPDATE')
    then
      raise exception 'Privilege Hardening Failed: authenticated missing required SELECT/UPDATE on public.%', v_tbl;
    end if;

    if v_tbl in ('user_settings', 'character_references')
      and not pg_catalog.has_table_privilege('authenticated'::name, v_oid, 'INSERT')
    then
      raise exception 'Privilege Hardening Failed: authenticated missing required INSERT on public.%', v_tbl;
    end if;

    if v_tbl = 'characters'
      and pg_catalog.has_table_privilege('authenticated'::name, v_oid, 'INSERT')
    then
      raise exception 'Privilege Hardening Failed: authenticated should not have INSERT on public.characters';
    end if;
  end loop;

  -- 6.3 Verify 4 Phase 4 tables (if present) remain strictly SELECT-only for authenticated
  foreach v_tbl in array array[
    'production_runs',
    'production_clip_plans',
    'production_timelines',
    'production_publishing_packages'
  ]
  loop
    v_oid := to_regclass(format('public.%I', v_tbl));
    if v_oid is not null then
      foreach v_priv in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
      loop
        if pg_catalog.has_table_privilege('anon'::name, v_oid, v_priv) then
          raise exception 'Privilege Hardening Failed: anon still has % on public.%', v_priv, v_tbl;
        end if;
      end loop;
      if not pg_catalog.has_table_privilege('authenticated'::name, v_oid, 'SELECT') then
        raise exception 'Privilege Hardening Failed: authenticated missing SELECT on public.%', v_tbl;
      end if;
      foreach v_priv in array array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
      loop
        if pg_catalog.has_table_privilege('authenticated'::name, v_oid, v_priv) then
          raise exception 'Privilege Hardening Failed: authenticated still has % on public.%', v_priv, v_tbl;
        end if;
      end loop;
    end if;
  end loop;
end $$;

commit;
