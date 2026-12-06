-- ============================================================================
-- SHAA PRODUCTIONS — OWNER LOGIN IDENTITY ALIAS MIGRATION (ADDITIVE-ONLY)
-- ============================================================================
-- IMPORTANT: DO NOT EXECUTE WITHOUT OWNER REVIEW AND EDITING SECTION 5 BELOW.
--
-- Prerequisites (must be applied in order):
--   1. supabase/migrations/20261206000001_phase1_foundation.sql
--   2. supabase/migrations/20261206000002_phase2_voice_engine.sql
--   3. supabase/migrations/20261206000003_single_owner_security.sql
--
-- Purpose:
--   Maps a single studio owner login username alias (default: `ShaaProduction`)
--   to the existing owner UUID in `auth.users(id)` so the Next.js login flow can
--   resolve `username -> auth_user_id -> Supabase Auth email` server-side while
--   keeping password verification 100% inside Supabase Auth.
--
-- Security Guarantees:
--   - NEVER stores passwords, password hashes, or credentials in any table,
--     column, metadata, or SQL statement.
--   - NEVER performs INSERT/UPDATE/DELETE against `auth.users`.
--   - Strictly single-owner enforced via DB partial unique index
--     `idx_owner_login_aliases_single_owner` and integrity trigger.
--   - Case-insensitive unique username via generated column `username_normalized`.
--   - RLS enabled; ALL access revoked from `public`, `anon`, and `authenticated`.
--   - Strictly `service_role` ONLY (server-side backend login resolution only).
--   - Atomic (`begin; ... commit;`) and idempotent (rerunnable for the same owner).
-- ============================================================================

begin;

-- ============================================================================
-- 1. PREFLIGHT GUARD (PREREQUISITES & EXISTING TABLE SANITY)
-- ============================================================================
do $$
declare
  v_has_single_owner_idx boolean;
  v_public_user_count bigint;
  v_existing_alias_count bigint;
  v_dup_username_groups bigint;
begin
  if to_regclass('public.users') is null then
    raise exception 'Prerequisite missing: apply 20261206000001_phase1_foundation.sql before running 20261206000004_owner_login_identity.sql.';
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
    raise exception 'Prerequisite missing: apply 20261206000003_single_owner_security.sql (idx_users_single_owner) before running 20261206000004_owner_login_identity.sql.';
  end if;

  select count(*) into v_public_user_count
  from public.users;

  if v_public_user_count > 1 then
    raise exception 'Owner Identity Preflight Failed: found % rows in public.users (maximum allowed is 1 single owner).', v_public_user_count;
  end if;

  if to_regclass('public.owner_login_aliases') is not null then
    select count(*) into v_existing_alias_count
    from public.owner_login_aliases;

    if v_existing_alias_count > 1 then
      raise exception 'Owner Identity Preflight Failed: found % existing rows in public.owner_login_aliases (maximum allowed is 1).', v_existing_alias_count;
    end if;

    select count(*) into v_dup_username_groups
    from (
      select lower(btrim(username)) as norm_name
      from public.owner_login_aliases
      group by lower(btrim(username))
      having count(*) > 1
    ) dup;

    if v_dup_username_groups > 0 then
      raise exception 'Owner Identity Preflight Failed: duplicate username detected in public.owner_login_aliases.';
    end if;
  end if;
end $$;

-- ============================================================================
-- 2. TABLE: public.owner_login_aliases (SERVER-ONLY USERNAME -> AUTH UUID MAP)
-- ============================================================================
-- Compatible with:
--   - `20261206000001_phase1_foundation.sql` (`public.users`, `public.set_updated_at()`)
--   - `20261206000002_phase2_voice_engine.sql` (does not alter any voice tables)
--   - `20261206000003_single_owner_security.sql` (`idx_users_single_owner`)
--   - `bootstrapOwnerStudioData()` & `requireVerifiedOwnerApi()`
create table if not exists public.owner_login_aliases (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid not null unique references auth.users(id) on delete cascade,
  username text not null,
  username_normalized text generated always as (lower(btrim(username))) stored,
  is_single_owner boolean not null default true
    constraint chk_owner_login_aliases_single_owner check (is_single_owner = true),
  is_active boolean not null default true,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint chk_owner_login_aliases_username_format check (
    btrim(username) = username
    and length(username) between 3 and 64
    and username ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$'
  )
);

-- Enforce case-insensitive unique username globally
create unique index if not exists idx_owner_login_aliases_username_unique
  on public.owner_login_aliases (username_normalized);

-- Enforce strict single-owner mapping atomically at PostgreSQL index level (max 1 row)
create unique index if not exists idx_owner_login_aliases_single_owner
  on public.owner_login_aliases (is_single_owner)
  where is_single_owner = true;

-- ============================================================================
-- 3. INTEGRITY & UPDATED_AT TRIGGERS
-- ============================================================================
-- Prevents reassigning `auth_user_id` on UPDATE and enforces consistency with
-- `public.users` whenever the single owner profile has already been bootstrapped.
create or replace function public.enforce_owner_login_alias_integrity()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_registered_owner_count bigint;
  v_registered_owner_id uuid;
  v_registered_owner_active boolean;
begin
  if tg_op = 'UPDATE' then
    if new.auth_user_id is distinct from old.auth_user_id then
      raise exception 'Ownership Protection: auth_user_id on public.owner_login_aliases cannot be changed.';
    end if;
  end if;

  select count(*) into v_registered_owner_count
  from public.users;

  if v_registered_owner_count > 1 then
    raise exception 'Single-Owner Integrity Error: public.users contains % rows (maximum 1 allowed).', v_registered_owner_count;
  end if;

  if v_registered_owner_count = 1 then
    select id, is_active
    into v_registered_owner_id, v_registered_owner_active
    from public.users
    where role = 'owner'
    limit 1;

    if v_registered_owner_id is null or v_registered_owner_id <> new.auth_user_id then
      raise exception 'Single-Owner Integrity Error: owner_login_aliases.auth_user_id (%) does not match registered single owner in public.users (%).', new.auth_user_id, v_registered_owner_id;
    end if;

    if v_registered_owner_active = false then
      raise exception 'Single-Owner Integrity Error: registered owner in public.users (%) is inactive.', v_registered_owner_id;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_owner_login_aliases_integrity on public.owner_login_aliases;
create trigger trg_owner_login_aliases_integrity
  before insert or update on public.owner_login_aliases
  for each row execute function public.enforce_owner_login_alias_integrity();

drop trigger if exists trg_owner_login_aliases_updated_at on public.owner_login_aliases;
create trigger trg_owner_login_aliases_updated_at
  before update on public.owner_login_aliases
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 4. STRICT SERVER-ONLY SECURITY (RLS ON; ZERO PUBLIC / ANON / AUTHENTICATED)
-- ============================================================================
alter table public.owner_login_aliases enable row level security;

revoke all on table public.owner_login_aliases from public;
revoke all on table public.owner_login_aliases from anon;
revoke all on table public.owner_login_aliases from authenticated;

grant all on table public.owner_login_aliases to service_role;

drop policy if exists "owner_login_aliases_select_own" on public.owner_login_aliases;
drop policy if exists "owner_login_aliases_insert_own" on public.owner_login_aliases;
drop policy if exists "owner_login_aliases_update_own" on public.owner_login_aliases;
drop policy if exists "owner_login_aliases_delete_own" on public.owner_login_aliases;

-- ============================================================================
-- 5. OWNER CONFIGURATION BLOCK — EDIT BAGIAN INI SEBELUM MENJALANKAN SQL
-- ============================================================================
-- Petunjuk:
--   1. Buat akun owner terlebih dahulu di Supabase Dashboard:
--      Authentication -> Users -> Add user -> Create new user
--      (isi Email + Password pilihan Anda, centang "Auto Confirm User").
--   2. Salin UUID akun dari kolom "User UID" pada daftar Users.
--   3. Tempel UUID tersebut ke `v_owner_auth_user_id_text` di bawah ini.
--   4. Pastikan `v_owner_username` sesuai keinginan (default: `ShaaProduction`).
--   5. JANGAN menulis password di file SQL ini. Password dikelola 100% oleh
--      Supabase Auth (`auth.users`).
-- ============================================================================
do $$
declare
  -- >>> KONFIGURASI OWNER SHAA PRODUCTIONS (SUDAH TERISI UUID ASLI) <<<
  v_owner_username text := 'ShaaProduction';
  v_owner_auth_user_id_text text := '2cb06485-e872-43fb-8c9e-e282fe1b01f3';
  -- >>> AKHIR BAGIAN KONFIGURASI <<<

  v_username_trimmed text;
  v_username_normalized text;
  v_owner_auth_user_id uuid;
  v_auth_user_found boolean := false;
  v_auth_email text;
  v_auth_confirmed_at timestamptz;
  v_auth_deleted_at timestamptz;
  v_auth_banned_until timestamptz;
  v_active_auth_users_count bigint;
  v_public_owner_count bigint;
  v_public_owner_id uuid;
  v_public_owner_active boolean;
  v_existing_alias_count bigint;
  v_existing_alias_auth_id uuid;
  v_duplicate_username_count bigint;
begin
  -- 5.1 Validasi format username (3-64 karakter, tanpa spasi, tanpa "@")
  v_username_trimmed := btrim(coalesce(v_owner_username, ''));
  v_username_normalized := lower(v_username_trimmed);

  if v_username_trimmed = ''
    or length(v_username_trimmed) < 3
    or length(v_username_trimmed) > 64
    or v_username_trimmed !~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$'
  then
    raise exception 'Owner Identity Preflight Failed: username "%" tidak valid. Gunakan 3-64 karakter alfanumerik (boleh ".", "_", "-"; tanpa spasi dan tanpa "@").', v_owner_username;
  end if;

  -- 5.2 Validasi UUID sudah diisi oleh pemilik (bukan placeholder)
  if v_owner_auth_user_id_text is null
    or btrim(v_owner_auth_user_id_text) = ''
    or btrim(v_owner_auth_user_id_text) = 'REPLACE_WITH_YOUR_AUTH_USER_UUID'
    or btrim(v_owner_auth_user_id_text) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  then
    raise exception 'Owner Identity Preflight Failed: ganti placeholder v_owner_auth_user_id_text dengan UUID akun Supabase Auth milik Anda (Authentication -> Users -> User UID) sebelum menjalankan migrasi.';
  end if;

  v_owner_auth_user_id := btrim(v_owner_auth_user_id_text)::uuid;

  -- 5.3 Preflight: Pastikan UUID benar-benar ada di auth.users & aktif
  select
    true,
    u.email,
    u.email_confirmed_at,
    u.deleted_at,
    u.banned_until
  into
    v_auth_user_found,
    v_auth_email,
    v_auth_confirmed_at,
    v_auth_deleted_at,
    v_auth_banned_until
  from auth.users u
  where u.id = v_owner_auth_user_id;

  if not coalesce(v_auth_user_found, false) then
    raise exception 'Owner Identity Preflight Failed: UUID "%" tidak ditemukan di auth.users. Buat akun owner melalui Supabase Dashboard terlebih dahulu.', v_owner_auth_user_id;
  end if;

  if v_auth_deleted_at is not null then
    raise exception 'Owner Identity Preflight Failed: akun auth.users dengan UUID "%" sudah dihapus (deleted_at terisi).', v_owner_auth_user_id;
  end if;

  if v_auth_banned_until is not null and v_auth_banned_until > pg_catalog.now() then
    raise exception 'Owner Identity Preflight Failed: akun auth.users dengan UUID "%" sedang diblokir (banned_until aktif).', v_owner_auth_user_id;
  end if;

  if v_auth_email is null or length(btrim(v_auth_email)) = 0 then
    raise exception 'Owner Identity Preflight Failed: akun auth.users "%" tidak memiliki email aktif untuk autentikasi password Supabase Auth.', v_owner_auth_user_id;
  end if;

  if v_auth_confirmed_at is null then
    raise exception 'Owner Identity Preflight Failed: email akun auth.users "%" belum terkonfirmasi. Aktifkan "Auto Confirm User" saat membuat akun atau konfirmasi email terlebih dahulu di Supabase Dashboard.', v_owner_auth_user_id;
  end if;

  -- 5.4 Preflight: Pastikan auth.users mematuhi kebijakan single-owner (maksimal 1 akun aktif)
  select count(*) into v_active_auth_users_count
  from auth.users
  where deleted_at is null;

  if v_active_auth_users_count > 1 then
    raise exception 'Owner Identity Preflight Failed: ditemukan % akun aktif di auth.users. Proyek SHAA Productions mewajibkan single-owner (1 akun Auth aktif). Hapus akun tambahan sebelum memetakan alias owner.', v_active_auth_users_count;
  end if;

  -- 5.5 Preflight: Pastikan UUID cocok dengan public.users jika profil owner sudah dibootstrap
  select count(*) into v_public_owner_count
  from public.users;

  if v_public_owner_count > 1 then
    raise exception 'Owner Identity Preflight Failed: public.users memiliki % baris (melanggar single-owner).', v_public_owner_count;
  end if;

  if v_public_owner_count = 1 then
    select id, is_active
    into v_public_owner_id, v_public_owner_active
    from public.users
    where role = 'owner'
    limit 1;

    if v_public_owner_id is null or v_public_owner_id <> v_owner_auth_user_id then
      raise exception 'Owner Identity Preflight Failed: UUID Auth "%" tidak cocok dengan owner terdaftar di public.users ("%").', v_owner_auth_user_id, v_public_owner_id;
    end if;

    if v_public_owner_active = false then
      raise exception 'Owner Identity Preflight Failed: akun owner pada public.users ("%") berstatus nonaktif.', v_public_owner_id;
    end if;
  end if;

  -- 5.6 Preflight: Tolak lebih dari satu pemetaan owner atau pergantian ke akun kedua
  select count(*) into v_existing_alias_count
  from public.owner_login_aliases;

  if v_existing_alias_count > 1 then
    raise exception 'Owner Identity Preflight Failed: ditemukan % baris di public.owner_login_aliases (maksimal 1 pemetaan owner).', v_existing_alias_count;
  end if;

  if v_existing_alias_count = 1 then
    select auth_user_id into v_existing_alias_auth_id
    from public.owner_login_aliases
    limit 1;

    if v_existing_alias_auth_id <> v_owner_auth_user_id then
      raise exception 'Owner Identity Preflight Failed: alias owner sudah terikat pada UUID "%". Penambahan atau pengalihan ke UUID kedua ("%") ditolak.', v_existing_alias_auth_id, v_owner_auth_user_id;
    end if;
  end if;

  -- 5.7 Preflight: Tolak username duplikat (case-insensitive)
  select count(*) into v_duplicate_username_count
  from public.owner_login_aliases
  where username_normalized = v_username_normalized
    and auth_user_id <> v_owner_auth_user_id;

  if v_duplicate_username_count > 0 then
    raise exception 'Owner Identity Preflight Failed: username "%" sudah digunakan oleh akun lain.', v_username_trimmed;
  end if;

  -- 5.8 Simpan atau perbarui (idempotent untuk owner yang sama)
  if v_existing_alias_count = 0 then
    insert into public.owner_login_aliases (
      auth_user_id,
      username,
      is_single_owner,
      is_active
    )
    values (
      v_owner_auth_user_id,
      v_username_trimmed,
      true,
      true
    );
  else
    update public.owner_login_aliases
    set
      username = v_username_trimmed,
      is_active = true
    where auth_user_id = v_owner_auth_user_id;
  end if;
end $$;

commit;
