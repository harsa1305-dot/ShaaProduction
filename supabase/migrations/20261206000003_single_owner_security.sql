-- ============================================================================
-- SHAA PRODUCTIONS — SINGLE-OWNER SECURITY HARDENING MIGRATION (ADDITIVE-ONLY)
-- ============================================================================
-- IMPORTANT: DO NOT EXECUTE WITHOUT OWNER REVIEW.
-- Prerequisite:
--   1. supabase/migrations/20261206000001_phase1_foundation.sql
--   2. supabase/migrations/20261206000002_phase2_voice_engine.sql
--
-- Scope: Strictly hardens `public.users` ONLY.
--   - Does NOT alter any of the other 19 Phase 1 tables.
--   - Does NOT alter any Phase 2 Voice Engine tables or storage buckets.
--   - Atomic, non-destructive, and idempotent (rerunnable).
--
-- Security Guarantees:
--   1. Preflight aborts migration if >1 owner row already exists in `public.users`.
--   2. Partial unique index `idx_users_single_owner` enforces at most ONE row
--      with `role = 'owner'` atomically at the PostgreSQL level (closes TOCTOU
--      race conditions and duplicate owner registration).
--   3. `authenticated` is strictly restricted to SELECT on its own row (`auth.uid() = id`);
--      direct INSERT, UPDATE, and DELETE privileges and write policies are revoked/dropped
--      so no authenticated client can self-register or delete owner rows via Supabase Data API.
--   4. `BEFORE UPDATE` trigger `trg_users_protect_identity` prevents changing `id` or `role`.
--   5. `service_role` retains full server-side provisioning privileges for `bootstrapOwnerStudioData()`.
-- ============================================================================

begin;

-- 1. Preflight Guard: Require Phase 1 `public.users` and reject if >1 owner exists
do $$
declare
  owner_count bigint;
  total_user_count bigint;
begin
  if to_regclass('public.users') is null then
    raise exception 'Prerequisite missing: apply 20261206000001_phase1_foundation.sql before running 20261206000003_single_owner_security.sql.';
  end if;

  select count(*) into owner_count
  from public.users
  where role = 'owner';

  if owner_count > 1 then
    raise exception 'Single-Owner Security Preflight Failed: found % rows with role = ''owner'' in public.users. Resolve duplicate owner accounts before applying this migration.', owner_count;
  end if;

  select count(*) into total_user_count
  from public.users;

  if total_user_count > 1 then
    raise exception 'Single-Owner Security Preflight Failed: found % total rows in public.users (maximum allowed is 1). Clean up extra rows before applying this migration.', total_user_count;
  end if;
end $$;

-- 2. Atomic Database-Level Single-Owner Uniqueness Constraint
--    Combined with Phase 1 `CHECK (role in ('owner'))`, guarantees at most 1 owner row globally.
create unique index if not exists idx_users_single_owner
  on public.users (role)
  where role = 'owner';

-- 3. Protect Ownership (`id`) & Role (`role`) Against Reassignment on UPDATE
create or replace function public.protect_users_identity()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.id is distinct from old.id then
    raise exception 'Ownership Protection: id on public.users cannot be changed.';
  end if;

  if new.role is distinct from old.role then
    raise exception 'Ownership Protection: role on public.users cannot be changed.';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_users_protect_identity on public.users;
create trigger trg_users_protect_identity
  before update on public.users
  for each row execute function public.protect_users_identity();

-- 4. Least-Privilege Grants & RLS Policies on `public.users`
--    - `public` / `anon` : ZERO access.
--    - `authenticated`   : SELECT ONLY on own row (`auth.uid() = id`).
--                          INSERT, DELETE, and UPDATE are revoked because no client-side
--                          mutation of `public.users` is required; owner provisioning runs
--                          strictly server-side via `service_role`.
--    - `service_role`    : Full server-side access for `bootstrapOwnerStudioData()` & owner checks.
alter table public.users enable row level security;

revoke all on table public.users from public;
revoke all on table public.users from anon;
revoke all on table public.users from authenticated;

grant select on table public.users to authenticated;
grant all on table public.users to service_role;

drop policy if exists "users_insert_own" on public.users;
drop policy if exists "users_update_own" on public.users;
drop policy if exists "users_delete_own" on public.users;

drop policy if exists "users_select_own" on public.users;
create policy "users_select_own" on public.users
  for select to authenticated
  using ((select auth.uid()) = id);

commit;
