-- ============================================================================
-- SHAA PRODUCTIONS — UNIFIED STUDIO PROVIDER SELECTION & CUSTOM VOICE LIBRARY
-- ============================================================================
-- IMPORTANT: DO NOT EXECUTE WITHOUT EXPLICIT OWNER REVIEW & APPROVAL.
-- Strictly additive, atomic, idempotent, non-destructive migration.
--
-- Scope:
--   1. `public.owner_provider_preferences` — Independent owner-controlled
--      provider & model selections across Video, TTS, and LLM modalities.
--      Enforces `auto_fallback_enabled = false` at the PostgreSQL level so
--      automatic provider switching / primary-backup fallback can NEVER activate.
--   2. `public.custom_voice_library` — Owner-managed Custom Voice Library
--      storing verified presets, future verified custom Voice IDs, and private
--      reference audio metadata (strictly separate from `public.voice_profiles`
--      so Neoz/Vara/Yuji Voice Bible approvals are never altered).
--
-- Security Model (Least-Privilege Defense-in-Depth):
--   - `public` / `anon` : ZERO access.
--   - `authenticated`   : SELECT ONLY on own rows (`(select auth.uid()) = user_id`).
--                         Direct INSERT/UPDATE/DELETE revoked.
--   - `service_role`    : Full server-side access strictly after route-level
--                         `requireVerifiedOwnerApi()` validation.
-- ============================================================================

begin;

-- 1. Preflight prerequisite verification
do $$
begin
  if to_regclass('public.users') is null then
    raise exception 'Prerequisite missing: public.users does not exist.';
  end if;
  if to_regprocedure('public.set_updated_at()') is null then
    raise exception 'Prerequisite missing: function public.set_updated_at() does not exist.';
  end if;
end $$;

-- ============================================================================
-- 2. TABLE: public.owner_provider_preferences
-- ============================================================================
create table if not exists public.owner_provider_preferences (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.users(id) on delete cascade,
  video_provider text not null default 'kiosapi'
    constraint chk_owner_provider_prefs_video_provider check (video_provider in ('kiosapi', 'kiosapi_id')),
  video_model text not null default 'MiniMax-H3'
    constraint chk_owner_provider_prefs_video_model check (length(btrim(video_model)) > 0),
  tts_provider text not null default 'kiosapi_id'
    constraint chk_owner_provider_prefs_tts_provider check (tts_provider in ('kiosapi_id')),
  tts_model text not null default 'xai/grok-tts'
    constraint chk_owner_provider_prefs_tts_model check (
      tts_model in ('xai/grok-tts', 'minimax/speech-2.8-turbo', 'minimax/speech-2.8-hd')
    ),
  llm_provider text not null default 'sumopod'
    constraint chk_owner_provider_prefs_llm_provider check (llm_provider in ('sumopod')),
  llm_model text not null default 'deepseek-flash'
    constraint chk_owner_provider_prefs_llm_model check (length(btrim(llm_model)) > 0),
  auto_fallback_enabled boolean not null default false
    constraint chk_owner_provider_prefs_no_auto_fallback check (auto_fallback_enabled = false),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

create index if not exists idx_owner_provider_preferences_user_id
  on public.owner_provider_preferences (user_id);

-- ============================================================================
-- 3. TABLE: public.custom_voice_library
-- ============================================================================
create table if not exists public.custom_voice_library (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  slug text not null
    constraint chk_custom_voice_library_slug check (slug ~ '^[a-z0-9][a-z0-9_-]{1,62}$'),
  display_name text not null
    constraint chk_custom_voice_library_display_name check (length(btrim(display_name)) >= 2),
  character_slug text
    constraint chk_custom_voice_library_character_slug check (
      character_slug is null or character_slug ~ '^[a-z0-9][a-z0-9_-]{1,62}$'
    ),
  provider text not null
    constraint chk_custom_voice_library_provider check (provider in ('kiosapi_id', 'kiosapi')),
  model_id text not null
    constraint chk_custom_voice_library_model_id check (length(btrim(model_id)) > 0),
  provider_voice_id text
    constraint chk_custom_voice_library_provider_voice_id check (
      provider_voice_id is null or length(btrim(provider_voice_id)) > 0
    ),
  source_type text not null default 'reference_audio_unverified'
    constraint chk_custom_voice_library_source_type check (
      source_type in ('verified_preset', 'owner_custom_voice_id', 'reference_audio_unverified')
    ),
  language text not null default 'id'
    constraint chk_custom_voice_library_language check (language in ('id', 'en')),
  reference_storage_bucket text
    constraint chk_custom_voice_library_storage_bucket check (
      reference_storage_bucket is null or reference_storage_bucket in ('audio', 'references')
    ),
  reference_storage_path text
    constraint chk_custom_voice_library_storage_path check (
      reference_storage_path is null
      or (
        position('..' in reference_storage_path) = 0
        and starts_with(reference_storage_path, user_id::text || '/')
      )
    ),
  verification_status text not null default 'pending_provider_docs_verification'
    constraint chk_custom_voice_library_verification_status check (
      verification_status in (
        'verified_executable',
        'pending_provider_docs_verification',
        'archived'
      )
    ),
  notes text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint uq_custom_voice_library_user_slug unique (user_id, slug),
  -- Fail-closed invariant: KiosAPI.com Audio entries cannot claim verified_executable
  -- until official provider endpoint docs & schema are verified.
  constraint chk_custom_voice_library_kiosapi_fail_closed check (
    provider <> 'kiosapi' or verification_status <> 'verified_executable'
  )
);

create index if not exists idx_custom_voice_library_user_active
  on public.custom_voice_library (user_id, is_active, updated_at desc);

create index if not exists idx_custom_voice_library_character_slug
  on public.custom_voice_library (user_id, character_slug)
  where character_slug is not null;

-- ============================================================================
-- 4. UPDATED_AT & OWNERSHIP PROTECTION TRIGGERS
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

drop trigger if exists trg_custom_voice_library_updated_at on public.custom_voice_library;
create trigger trg_custom_voice_library_updated_at
  before update on public.custom_voice_library
  for each row execute function public.set_updated_at();

drop trigger if exists trg_custom_voice_library_owner on public.custom_voice_library;
create trigger trg_custom_voice_library_owner
  before update on public.custom_voice_library
  for each row execute function public.protect_unified_studio_row_owner();

-- ============================================================================
-- 5. ROW LEVEL SECURITY & LEAST-PRIVILEGE GRANTS
-- ============================================================================
alter table public.owner_provider_preferences enable row level security;
alter table public.owner_provider_preferences force row level security;

alter table public.custom_voice_library enable row level security;
alter table public.custom_voice_library force row level security;

drop policy if exists "owner_provider_preferences_select_own" on public.owner_provider_preferences;
create policy "owner_provider_preferences_select_own"
  on public.owner_provider_preferences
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

revoke all on table public.custom_voice_library from public, anon, authenticated;
grant select on table public.custom_voice_library to authenticated;
grant all on table public.custom_voice_library to service_role;

commit;
