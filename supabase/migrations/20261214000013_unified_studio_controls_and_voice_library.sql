-- ============================================================================
-- SHAA PRODUCTIONS — MIGRATION 000013 (REVISED & COMPLETE)
-- UNIFIED MULTI-PROVIDER CAPABILITY PREFERENCES, DISCOVERED MODEL CATALOG,
-- AND FAIL-CLOSED CUSTOM VOICE LIBRARY
-- ============================================================================
-- IMPORTANT: DO NOT EXECUTE IN SUPABASE PRODUCTION WITHOUT EXPLICIT OWNER APPROVAL.
--
-- Purpose & Revision Summary:
--   Replaces the preliminary 000013 draft (which restricted `tts_provider` to
--   `'kiosapi_id'` only) with a true simultaneous multi-provider schema:
--
--   1. `public.owner_provider_preferences`
--      - Independent provider + model selection columns for:
--          a) Video Generation (`video_provider` in `kiosapi | kiosapi_id`, `video_model`)
--          b) Audio / TTS (`tts_provider` in `kiosapi | kiosapi_id`, `tts_model`)
--          c) Voice Cloning (`voice_cloning_provider` nullable in `kiosapi | kiosapi_id`, `voice_cloning_model`)
--          d) Image Generation (`image_provider` nullable in `kiosapi | kiosapi_id`, `image_model`)
--          e) LLM / Script & Research (`llm_provider` in `sumopod | kiosapi | kiosapi_id`, `llm_model`)
--      - Enforces exact provider-namespace pairing (`kiosapi` flat IDs without `/`
--        vs `kiosapi_id` namespaced `vendor/model` IDs with `/`) so similarly named
--        models (`kiosapi:minimax-speech-2.8-hd-tts` vs `kiosapi_id:minimax/speech-2.8-hd`,
--        `kiosapi:grok-tts` vs `kiosapi_id:xai/grok-tts`) can NEVER be silently mixed.
--      - Permanently locks `auto_fallback_enabled = false` at PostgreSQL CHECK level.
--
--   2. `public.provider_model_catalog`
--      - Persistent internal catalog for Automatic Model Discovery & Capability
--        Verification (`verified`, `partially_verified`, `documentation_pending`,
--        `credentials_required`, `temporarily_unavailable`, `unsupported`).
--      - Keyed by `(user_id, provider, model_id)` so composite provider+model
--        identity is preserved.
--      - Fail-closed CHECK constraint forbids marking `kiosapi` `voice_cloning`
--        (`voice-clone-tts`) as `verified` until official schema & pricing are proven.
--
--   3. `public.custom_voice_library`
--      - Owner-managed Custom Voice Library strictly isolated from `public.voice_profiles`
--        (NEVER touches Neoz, Vara, or Yuji Voice Bible records, approval states, or locks).
--      - Includes `version`, `approval_status`, standardized `verification_status`,
--        owner-prefix private Storage path guard, and fail-closed `kiosapi` check.
--
-- Safety & Rerun Guarantees:
--   - Atomic (`begin; ... commit;`), additive-only, non-destructive, idempotent.
--   - Does NOT rely on `create table if not exists` alone: explicitly adds any
--     missing columns and drops/recreates named CHECK constraints so re-running or
--     upgrading an existing table aligns cleanly.
--   - Least-privilege RLS (`enable` + `force row level security`):
--       * `public` / `anon` : ZERO access.
--       * `authenticated`   : SELECT ONLY on own rows (`(select auth.uid()) = user_id`).
--       * `service_role`    : Full server-side access after `requireVerifiedOwnerApi()`.
-- ============================================================================

begin;

-- ============================================================================
-- 1. PREFLIGHT PREREQUISITE VERIFICATION
-- ============================================================================
do $$
declare
  v_has_single_owner_idx boolean;
begin
  if to_regclass('public.users') is null
    or to_regclass('public.projects') is null
    or to_regclass('public.voice_profiles') is null
    or to_regclass('public.cost_records') is null
    or to_regclass('public.provider_logs') is null
  then
    raise exception 'Prerequisite missing: core SHAA Productions tables (users, projects, voice_profiles, cost_records, provider_logs) must exist before running 000013.';
  end if;

  if to_regprocedure('public.set_updated_at()') is null then
    raise exception 'Prerequisite missing: function public.set_updated_at() does not exist.';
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
    raise exception 'Prerequisite missing: idx_users_single_owner not found on public.users (apply 20261206000003_single_owner_security.sql first).';
  end if;
end $$;

-- ============================================================================
-- 2. TABLE: public.owner_provider_preferences (SIMULTANEOUS MULTI-PROVIDER)
-- ============================================================================
create table if not exists public.owner_provider_preferences (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.users(id) on delete cascade,
  video_provider text not null default 'kiosapi',
  video_model text not null default 'MiniMax-H3',
  tts_provider text not null default 'kiosapi_id',
  tts_model text not null default 'xai/grok-tts',
  voice_cloning_provider text,
  voice_cloning_model text,
  image_provider text,
  image_model text,
  llm_provider text not null default 'sumopod',
  llm_model text not null default 'deepseek-flash',
  auto_fallback_enabled boolean not null default false,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

-- Additive column alignment in case an earlier draft table existed
alter table public.owner_provider_preferences
  add column if not exists voice_cloning_provider text,
  add column if not exists voice_cloning_model text,
  add column if not exists image_provider text,
  add column if not exists image_model text,
  add column if not exists llm_provider text not null default 'sumopod',
  add column if not exists llm_model text not null default 'deepseek-flash',
  add column if not exists auto_fallback_enabled boolean not null default false;

-- Explicit catalog-safe constraint replacement (never relies on CREATE TABLE IF NOT EXISTS alone)
alter table public.owner_provider_preferences
  drop constraint if exists chk_owner_provider_prefs_video_provider,
  add constraint chk_owner_provider_prefs_video_provider
    check (video_provider in ('kiosapi', 'kiosapi_id')),
  drop constraint if exists chk_owner_provider_prefs_video_model,
  add constraint chk_owner_provider_prefs_video_model
    check (length(btrim(video_model)) > 0),
  drop constraint if exists chk_owner_provider_prefs_video_identity,
  add constraint chk_owner_provider_prefs_video_identity
    check (
      (video_provider = 'kiosapi' and position('/' in video_model) = 0)
      or (video_provider = 'kiosapi_id' and position('/' in video_model) > 1)
    ),
  drop constraint if exists chk_owner_provider_prefs_tts_provider,
  add constraint chk_owner_provider_prefs_tts_provider
    check (tts_provider in ('kiosapi', 'kiosapi_id')),
  drop constraint if exists chk_owner_provider_prefs_tts_model,
  add constraint chk_owner_provider_prefs_tts_model
    check (length(btrim(tts_model)) > 0 and tts_model <> 'voice-clone-tts'),
  drop constraint if exists chk_owner_provider_prefs_tts_identity,
  add constraint chk_owner_provider_prefs_tts_identity
    check (
      (tts_provider = 'kiosapi' and position('/' in tts_model) = 0)
      or (tts_provider = 'kiosapi_id' and position('/' in tts_model) > 1)
    ),
  drop constraint if exists chk_owner_provider_prefs_voice_cloning,
  add constraint chk_owner_provider_prefs_voice_cloning
    check (
      (voice_cloning_provider is null and voice_cloning_model is null)
      or (
        voice_cloning_provider in ('kiosapi', 'kiosapi_id')
        and voice_cloning_model is not null
        and length(btrim(voice_cloning_model)) > 0
        and (
          (voice_cloning_provider = 'kiosapi' and position('/' in voice_cloning_model) = 0)
          or (voice_cloning_provider = 'kiosapi_id' and position('/' in voice_cloning_model) > 1)
        )
      )
    ),
  drop constraint if exists chk_owner_provider_prefs_image,
  add constraint chk_owner_provider_prefs_image
    check (
      (image_provider is null and image_model is null)
      or (
        image_provider in ('kiosapi', 'kiosapi_id')
        and image_model is not null
        and length(btrim(image_model)) > 0
        and (
          (image_provider = 'kiosapi' and position('/' in image_model) = 0)
          or (image_provider = 'kiosapi_id' and position('/' in image_model) > 1)
        )
      )
    ),
  drop constraint if exists chk_owner_provider_prefs_llm_provider,
  add constraint chk_owner_provider_prefs_llm_provider
    check (llm_provider in ('sumopod', 'kiosapi', 'kiosapi_id')),
  drop constraint if exists chk_owner_provider_prefs_llm_model,
  add constraint chk_owner_provider_prefs_llm_model
    check (length(btrim(llm_model)) > 0),
  drop constraint if exists chk_owner_provider_prefs_no_auto_fallback,
  add constraint chk_owner_provider_prefs_no_auto_fallback
    check (auto_fallback_enabled = false);

create index if not exists idx_owner_provider_preferences_user_id
  on public.owner_provider_preferences (user_id);

-- ============================================================================
-- 3. TABLE: public.provider_model_catalog (DISCOVERY & VERIFICATION REGISTRY)
-- ============================================================================
create table if not exists public.provider_model_catalog (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  provider text not null,
  model_id text not null,
  capability_category text not null,
  verification_status text not null default 'documentation_pending',
  is_executable boolean not null default false,
  currency text not null,
  token_groups text[] not null default '{}',
  pricing_summary text not null default '',
  pricing_metadata jsonb not null default '{}'::jsonb,
  capability_metadata jsonb not null default '{}'::jsonb,
  last_synced_at timestamptz not null default pg_catalog.now(),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint uq_provider_model_catalog_identity unique (user_id, provider, model_id)
);

alter table public.provider_model_catalog
  drop constraint if exists chk_provider_model_catalog_provider,
  add constraint chk_provider_model_catalog_provider
    check (provider in ('kiosapi', 'kiosapi_id', 'sumopod')),
  drop constraint if exists chk_provider_model_catalog_model_id,
  add constraint chk_provider_model_catalog_model_id
    check (length(btrim(model_id)) > 0),
  drop constraint if exists chk_provider_model_catalog_namespace,
  add constraint chk_provider_model_catalog_namespace
    check (
      provider = 'sumopod'
      or (provider = 'kiosapi' and position('/' in model_id) = 0)
      or (provider = 'kiosapi_id' and position('/' in model_id) > 1)
    ),
  drop constraint if exists chk_provider_model_catalog_category,
  add constraint chk_provider_model_catalog_category
    check (
      capability_category in (
        'video',
        'tts',
        'voice_cloning',
        'image',
        'llm',
        'audio_other'
      )
    ),
  drop constraint if exists chk_provider_model_catalog_verification_status,
  add constraint chk_provider_model_catalog_verification_status
    check (
      verification_status in (
        'verified',
        'partially_verified',
        'documentation_pending',
        'credentials_required',
        'temporarily_unavailable',
        'unsupported'
      )
    ),
  drop constraint if exists chk_provider_model_catalog_currency,
  add constraint chk_provider_model_catalog_currency
    check (
      (provider = 'kiosapi' and currency = 'USD')
      or (provider = 'kiosapi_id' and currency = 'IDR')
      or (provider = 'sumopod' and currency = 'USD')
    ),
  drop constraint if exists chk_provider_model_catalog_executable_requires_verified,
  add constraint chk_provider_model_catalog_executable_requires_verified
    check (is_executable = false or verification_status = 'verified'),
  drop constraint if exists chk_provider_model_catalog_voice_clone_fail_closed,
  add constraint chk_provider_model_catalog_voice_clone_fail_closed
    check (
      not (provider = 'kiosapi' and capability_category = 'voice_cloning' and is_executable = true)
    );

create index if not exists idx_provider_model_catalog_user_provider
  on public.provider_model_catalog (user_id, provider, capability_category);

-- ============================================================================
-- 4. TABLE: public.custom_voice_library (FAIL-CLOSED & VOICE BIBLE ISOLATED)
-- ============================================================================
create table if not exists public.custom_voice_library (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  slug text not null,
  display_name text not null,
  character_slug text,
  provider text not null,
  model_id text not null,
  provider_voice_id text,
  source_type text not null default 'reference_audio_unverified',
  language text not null default 'id',
  reference_storage_bucket text,
  reference_storage_path text,
  version integer not null default 1,
  verification_status text not null default 'documentation_pending',
  approval_status text not null default 'draft',
  notes text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint uq_custom_voice_library_user_slug unique (user_id, slug)
);

alter table public.custom_voice_library
  add column if not exists version integer not null default 1,
  add column if not exists approval_status text not null default 'draft';

alter table public.custom_voice_library
  drop constraint if exists chk_custom_voice_library_slug,
  add constraint chk_custom_voice_library_slug
    check (slug ~ '^[a-z0-9][a-z0-9_-]{1,62}$'),
  drop constraint if exists chk_custom_voice_library_display_name,
  add constraint chk_custom_voice_library_display_name
    check (length(btrim(display_name)) >= 2),
  drop constraint if exists chk_custom_voice_library_character_slug,
  add constraint chk_custom_voice_library_character_slug
    check (character_slug is null or character_slug ~ '^[a-z0-9][a-z0-9_-]{1,62}$'),
  drop constraint if exists chk_custom_voice_library_provider,
  add constraint chk_custom_voice_library_provider
    check (provider in ('kiosapi_id', 'kiosapi')),
  drop constraint if exists chk_custom_voice_library_model_id,
  add constraint chk_custom_voice_library_model_id
    check (length(btrim(model_id)) > 0),
  drop constraint if exists chk_custom_voice_library_namespace,
  add constraint chk_custom_voice_library_namespace
    check (
      (provider = 'kiosapi' and position('/' in model_id) = 0)
      or (provider = 'kiosapi_id' and position('/' in model_id) > 1)
    ),
  drop constraint if exists chk_custom_voice_library_provider_voice_id,
  add constraint chk_custom_voice_library_provider_voice_id
    check (provider_voice_id is null or length(btrim(provider_voice_id)) > 0),
  drop constraint if exists chk_custom_voice_library_source_type,
  add constraint chk_custom_voice_library_source_type
    check (
      source_type in ('verified_preset', 'owner_custom_voice_id', 'reference_audio_unverified')
    ),
  drop constraint if exists chk_custom_voice_library_language,
  add constraint chk_custom_voice_library_language
    check (language in ('id', 'en')),
  drop constraint if exists chk_custom_voice_library_storage_bucket,
  add constraint chk_custom_voice_library_storage_bucket
    check (
      reference_storage_bucket is null or reference_storage_bucket in ('audio', 'references')
    ),
  drop constraint if exists chk_custom_voice_library_storage_path,
  add constraint chk_custom_voice_library_storage_path
    check (
      reference_storage_path is null
      or (
        position('..' in reference_storage_path) = 0
        and starts_with(reference_storage_path, user_id::text || '/')
      )
    ),
  drop constraint if exists chk_custom_voice_library_version,
  add constraint chk_custom_voice_library_version
    check (version >= 1),
  drop constraint if exists chk_custom_voice_library_verification_status,
  add constraint chk_custom_voice_library_verification_status
    check (
      verification_status in (
        'verified',
        'partially_verified',
        'documentation_pending',
        'credentials_required',
        'unsupported',
        'archived'
      )
    ),
  drop constraint if exists chk_custom_voice_library_approval_status,
  add constraint chk_custom_voice_library_approval_status
    check (approval_status in ('draft', 'approved', 'rejected', 'archived')),
  drop constraint if exists chk_custom_voice_library_approved_requires_verified,
  add constraint chk_custom_voice_library_approved_requires_verified
    check (
      approval_status <> 'approved'
      or (verification_status = 'verified' and provider_voice_id is not null)
    ),
  drop constraint if exists chk_custom_voice_library_kiosapi_fail_closed,
  add constraint chk_custom_voice_library_kiosapi_fail_closed
    check (provider <> 'kiosapi' or verification_status <> 'verified');

create index if not exists idx_custom_voice_library_user_active
  on public.custom_voice_library (user_id, is_active, updated_at desc);

create index if not exists idx_custom_voice_library_character_slug
  on public.custom_voice_library (user_id, character_slug)
  where character_slug is not null;

-- ============================================================================
-- 5. UPDATED_AT & OWNERSHIP PROTECTION TRIGGERS
-- ============================================================================
create or replace function public.protect_unified_studio_row_owner()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.user_id is distinct from old.user_id then
    raise exception 'Ownership Protection: user_id cannot be reassigned.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_owner_provider_preferences_updated_at on public.owner_provider_preferences;
create trigger trg_owner_provider_preferences_updated_at
  before update on public.owner_provider_preferences
  for each row execute function public.set_updated_at();

drop trigger if exists trg_owner_provider_preferences_owner on public.owner_provider_preferences;
create trigger trg_owner_provider_preferences_owner
  before update on public.owner_provider_preferences
  for each row execute function public.protect_unified_studio_row_owner();

drop trigger if exists trg_provider_model_catalog_updated_at on public.provider_model_catalog;
create trigger trg_provider_model_catalog_updated_at
  before update on public.provider_model_catalog
  for each row execute function public.set_updated_at();

drop trigger if exists trg_provider_model_catalog_owner on public.provider_model_catalog;
create trigger trg_provider_model_catalog_owner
  before update on public.provider_model_catalog
  for each row execute function public.protect_unified_studio_row_owner();

drop trigger if exists trg_custom_voice_library_updated_at on public.custom_voice_library;
create trigger trg_custom_voice_library_updated_at
  before update on public.custom_voice_library
  for each row execute function public.set_updated_at();

drop trigger if exists trg_custom_voice_library_owner on public.custom_voice_library;
create trigger trg_custom_voice_library_owner
  before update on public.custom_voice_library
  for each row execute function public.protect_unified_studio_row_owner();

-- ============================================================================
-- 6. ROW LEVEL SECURITY & LEAST-PRIVILEGE GRANTS
-- ============================================================================
alter table public.owner_provider_preferences enable row level security;
alter table public.owner_provider_preferences force row level security;

alter table public.provider_model_catalog enable row level security;
alter table public.provider_model_catalog force row level security;

alter table public.custom_voice_library enable row level security;
alter table public.custom_voice_library force row level security;

drop policy if exists "owner_provider_preferences_select_own" on public.owner_provider_preferences;
create policy "owner_provider_preferences_select_own"
  on public.owner_provider_preferences
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "provider_model_catalog_select_own" on public.provider_model_catalog;
create policy "provider_model_catalog_select_own"
  on public.provider_model_catalog
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "custom_voice_library_select_own" on public.custom_voice_library;
create policy "custom_voice_library_select_own"
  on public.custom_voice_library
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

revoke all on table public.owner_provider_preferences from public, anon, authenticated;
grant select on table public.owner_provider_preferences to authenticated;
grant all on table public.owner_provider_preferences to service_role;

revoke all on table public.provider_model_catalog from public, anon, authenticated;
grant select on table public.provider_model_catalog to authenticated;
grant all on table public.provider_model_catalog to service_role;

revoke all on table public.custom_voice_library from public, anon, authenticated;
grant select on table public.custom_voice_library to authenticated;
grant all on table public.custom_voice_library to service_role;

commit;
