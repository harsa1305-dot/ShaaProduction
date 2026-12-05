-- ============================================================================
-- SHAA PRODUCTIONS — PHASE 2 VOICE ENGINE MIGRATION (ADDITIVE-ONLY & HARDENED)
-- ============================================================================
-- IMPORTANT: DO NOT EXECUTE WITHOUT OWNER REVIEW.
-- Prerequisite: supabase/migrations/20261206000001_phase1_foundation.sql
--
-- Strictly additive, atomic, and rerunnable (idempotent) PostgreSQL migration.
-- Non-destructive (no table removal or truncation), no duplicate tables or storage buckets.
--
-- Security Hardening Model (Defense-in-Depth):
--   - public.voice_profiles                  : `authenticated` = SELECT ONLY (strict owner RLS).
--                                              INSERT/UPDATE/DELETE strictly via server-side `service_role`.
--                                              Trigger enforces FULL-ROW Voice Version Protection: once
--                                              `is_locked = true` or `approved_status = 'approved'`,
--                                              NO column (all 27 data/identity columns + any future column)
--                                              may be altered and rows cannot be deleted; only technical
--                                              `updated_at` may change. Updates MUST create a new version.
--   - public.voice_auditions                 : `authenticated` = SELECT ONLY (strict owner RLS).
--                                              INSERT/UPDATE/DELETE strictly via server-side `service_role`.
--                                              Distinguishes `audio_accessed_at` (streamed) vs
--                                              `playback_completed_at` / `listened_at` (server-verified
--                                              playback session completion).
--   - public.voice_audition_playback_sessions: Server-managed playback attestation table (`service_role` ONLY;
--                                              ZERO direct public/anon/authenticated Data API access).
--   - public.npc_voice_assignments           : `authenticated` = SELECT ONLY (strict owner RLS).
--                                              INSERT/UPDATE/DELETE strictly via server-side `service_role`.
--   - storage.buckets('audio')               : EXISTS from Phase 1 (private, owner-only RLS) -> REUSED AS-IS.
-- ============================================================================

begin;

-- 0. Preflight Guard: Ensure Phase 1 Foundation Migration Exists First
do $$
begin
  if to_regclass('public.users') is null
    or to_regclass('public.series') is null
    or to_regclass('public.characters') is null
    or to_regclass('public.voice_profiles') is null
    or to_regclass('public.cost_records') is null
    or to_regclass('public.provider_logs') is null
    or to_regclass('public.production_jobs') is null
  then
    raise exception 'Prerequisite missing: apply 20261206000001_phase1_foundation.sql before running 20261206000002_phase2_voice_engine.sql.';
  end if;
end $$;

-- 0.1 Harden public.set_updated_at() to use session-timezone-safe pg_catalog.now()
create or replace function public.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at = pg_catalog.now();
  return new;
end;
$$;

-- 1. Extend public.voice_profiles (Additive Columns + Precise Constraints)
alter table public.voice_profiles
  add column if not exists character_name text not null default '',
  add column if not exists model_id text not null default 'minimax/speech-2.8-turbo',
  add column if not exists approved_status text not null default 'draft',
  add column if not exists personality_profile jsonb not null default '{}'::jsonb,
  add column if not exists is_recurring_npc boolean not null default false,
  add column if not exists series_id uuid references public.series(id) on delete set null;

alter table public.voice_profiles
  drop constraint if exists voice_profiles_provider_check,
  drop constraint if exists chk_voice_profiles_provider,
  add constraint chk_voice_profiles_provider
    check (provider in ('minimax_native', 'minimax_speech', 'kiosapi_id', 'custom')),
  drop constraint if exists chk_voice_profiles_approved_status,
  add constraint chk_voice_profiles_approved_status
    check (approved_status in ('draft', 'auditioning', 'approved', 'rejected')),
  drop constraint if exists chk_voice_profiles_model_id,
  add constraint chk_voice_profiles_model_id
    check (length(trim(model_id)) > 0),
  drop constraint if exists chk_voice_profiles_approved_requires_voice,
  add constraint chk_voice_profiles_approved_requires_voice
    check (
      approved_status <> 'approved'
      or (
        is_locked = true
        and provider = 'kiosapi_id'
        and provider_voice_id is not null
        and length(trim(provider_voice_id)) > 0
        and approved_at is not null
      )
    );

create index if not exists idx_voice_profiles_user_approved
  on public.voice_profiles (user_id, approved_status, is_locked);

create index if not exists idx_voice_profiles_series_id
  on public.voice_profiles (series_id);

-- 2. Extend public.cost_records (Additive IDR Support + Input Length Tracking)
alter table public.cost_records
  add column if not exists input_chars integer,
  add column if not exists unit_price_idr numeric(14, 2) not null default 0,
  add column if not exists total_cost_idr numeric(14, 2) not null default 0;

alter table public.cost_records
  drop constraint if exists cost_records_currency_check,
  drop constraint if exists chk_cost_records_currency,
  add constraint chk_cost_records_currency
    check (currency in ('USD', 'IDR')),
  drop constraint if exists cost_records_input_chars_check,
  drop constraint if exists chk_cost_records_input_chars,
  add constraint chk_cost_records_input_chars
    check (input_chars is null or input_chars >= 0),
  drop constraint if exists cost_records_unit_price_idr_check,
  drop constraint if exists chk_cost_records_unit_price_idr,
  add constraint chk_cost_records_unit_price_idr
    check (unit_price_idr >= 0),
  drop constraint if exists cost_records_total_cost_idr_check,
  drop constraint if exists chk_cost_records_total_cost_idr,
  add constraint chk_cost_records_total_cost_idr
    check (total_cost_idr >= 0);

create index if not exists idx_cost_records_user_currency
  on public.cost_records (user_id, currency, created_at desc);

-- 3. Extend public.provider_logs & public.production_jobs (Precise Constraint Replacement)
alter table public.provider_logs
  drop constraint if exists provider_logs_provider_check,
  drop constraint if exists chk_provider_logs_provider,
  add constraint chk_provider_logs_provider
    check (provider in ('sumopod', 'kiosapi', 'kiosapi_id', 'supabase', 'ffmpeg'));

alter table public.production_jobs
  drop constraint if exists production_jobs_provider_check,
  drop constraint if exists chk_production_jobs_provider,
  add constraint chk_production_jobs_provider
    check (provider in ('sumopod', 'kiosapi', 'kiosapi_id', 'local_ffmpeg', 'cloud_ffmpeg')),
  drop constraint if exists production_jobs_job_type_check,
  drop constraint if exists chk_production_jobs_job_type,
  add constraint chk_production_jobs_job_type
    check (
      job_type in (
        'clip_video',
        'character_image',
        'thumbnail_image',
        'voice_tts',
        'voice_audition',
        'audio_process',
        'subtitle_generate',
        'video_assembly',
        'teaser_assembly'
      )
    );

-- 4. NEW Table: public.voice_auditions (MP3 Samples, 7-Criteria Scoring & Playback Verification)
create table if not exists public.voice_auditions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  character_id uuid references public.characters(id) on delete set null,
  character_slug text not null constraint chk_voice_auditions_character_slug check (length(trim(character_slug)) > 0),
  character_name text not null constraint chk_voice_auditions_character_name check (length(trim(character_name)) > 0),
  provider text not null default 'kiosapi_id' constraint chk_voice_auditions_provider check (
    provider in ('kiosapi_id', 'mock_preview')
  ),
  model_id text not null default 'minimax/speech-2.8-turbo' constraint chk_voice_auditions_model_id check (
    model_id in ('minimax/speech-2.8-turbo', 'minimax/speech-2.8-hd')
  ),
  voice_id text not null constraint chk_voice_auditions_voice_id check (length(trim(voice_id)) > 0),
  language text not null default 'id' constraint chk_voice_auditions_language check (language in ('id', 'en')),
  sample_type text not null default 'shared_script' constraint chk_voice_auditions_sample_type check (
    sample_type in ('shared_script', 'character_script', 'custom')
  ),
  script_text text not null constraint chk_voice_auditions_script_text check (length(trim(script_text)) > 0),
  input_chars integer not null default 0 constraint chk_voice_auditions_input_chars check (input_chars >= 0),
  speed numeric(4, 2) not null default 1.00 constraint chk_voice_auditions_speed check (speed between 0.25 and 4.00),
  storage_bucket text not null default 'audio' constraint chk_voice_auditions_storage_bucket check (storage_bucket = 'audio'),
  storage_path text,
  duration_seconds numeric(10, 2) constraint chk_voice_auditions_duration check (
    duration_seconds is null or duration_seconds >= 0
  ),
  estimated_cost_idr numeric(12, 2) not null default 0 constraint chk_voice_auditions_estimated_cost check (estimated_cost_idr >= 0),
  actual_cost_idr numeric(12, 2) not null default 0 constraint chk_voice_auditions_actual_cost check (actual_cost_idr >= 0),
  is_mock_preview boolean not null default false,
  evaluation_scores jsonb not null default '{}'::jsonb,
  overall_score numeric(3, 2) constraint chk_voice_auditions_overall_score check (
    overall_score is null or (overall_score >= 1 and overall_score <= 5)
  ),
  evaluation_notes text not null default '',
  audio_accessed_at timestamptz,
  playback_completed_at timestamptz,
  listened_at timestamptz,
  owner_decision text not null default 'pending' constraint chk_voice_auditions_owner_decision check (
    owner_decision in ('pending', 'shortlisted', 'approved', 'rejected')
  ),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_voice_auditions_storage_path check (
    storage_path is null
    or (position('..' in storage_path) = 0 and starts_with(storage_path, user_id::text || '/'))
  ),
  constraint chk_voice_auditions_completion_requires_access check (
    playback_completed_at is null
    or (audio_accessed_at is not null and playback_completed_at >= audio_accessed_at)
  ),
  constraint chk_voice_auditions_listened_requires_completion check (
    listened_at is null
    or (audio_accessed_at is not null and playback_completed_at is not null)
  ),
  constraint chk_voice_auditions_no_mock_approval check (
    owner_decision <> 'approved'
    or (
      is_mock_preview = false
      and provider = 'kiosapi_id'
      and model_id in ('minimax/speech-2.8-turbo', 'minimax/speech-2.8-hd')
      and storage_bucket = 'audio'
      and storage_path is not null
      and audio_accessed_at is not null
      and playback_completed_at is not null
      and listened_at is not null
    )
  )
);

-- Additive column safety for reruns if table pre-existed
alter table public.voice_auditions
  add column if not exists audio_accessed_at timestamptz,
  add column if not exists playback_completed_at timestamptz;

create index if not exists idx_voice_auditions_user_created
  on public.voice_auditions (user_id, created_at desc);

create index if not exists idx_voice_auditions_user_char
  on public.voice_auditions (user_id, character_slug, created_at desc);

create index if not exists idx_voice_auditions_character_id
  on public.voice_auditions (character_id);

-- 4.1 NEW Table: public.voice_audition_playback_sessions (Server-Issued Playback Attestation)
--     Strictly server-managed via `service_role` ONLY (zero public/anon/authenticated Data API access).
create table if not exists public.voice_audition_playback_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  audition_id uuid not null references public.voice_auditions(id) on delete cascade,
  session_token_hash text not null constraint chk_voice_playback_token_hash check (length(trim(session_token_hash)) = 64),
  status text not null default 'issued' constraint chk_voice_playback_status check (
    status in ('issued', 'audio_accessed', 'completed', 'expired')
  ),
  min_playback_ms integer not null default 500 constraint chk_voice_playback_min_ms check (min_playback_ms >= 0),
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  audio_accessed_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_voice_playback_expiry check (expires_at > issued_at),
  constraint chk_voice_playback_accessed_state check (
    status <> 'audio_accessed' or audio_accessed_at is not null
  ),
  constraint chk_voice_playback_completed_state check (
    status <> 'completed'
    or (audio_accessed_at is not null and completed_at is not null and completed_at >= audio_accessed_at)
  )
);

create index if not exists idx_voice_playback_sessions_user_audition
  on public.voice_audition_playback_sessions (user_id, audition_id, created_at desc);

create index if not exists idx_voice_playback_sessions_audition_id
  on public.voice_audition_playback_sessions (audition_id);

-- 5. NEW Table: public.npc_voice_assignments (Cross-Episode Consistent NPC Voices)
create table if not exists public.npc_voice_assignments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  series_id uuid references public.series(id) on delete cascade,
  character_id uuid references public.characters(id) on delete set null,
  npc_name text not null constraint chk_npc_voice_assignments_name check (length(trim(npc_name)) > 0),
  npc_role text not null default 'supporting' constraint chk_npc_voice_assignments_role check (length(trim(npc_role)) > 0),
  is_recurring boolean not null default true,
  provider text not null default 'kiosapi_id' constraint chk_npc_voice_assignments_provider check (
    provider in ('kiosapi_id', 'custom')
  ),
  model_id text not null default 'minimax/speech-2.8-turbo' constraint chk_npc_voice_assignments_model_id check (
    model_id in ('minimax/speech-2.8-turbo', 'minimax/speech-2.8-hd')
  ),
  voice_id text not null constraint chk_npc_voice_assignments_voice_id check (length(trim(voice_id)) > 0),
  language text not null default 'id' constraint chk_npc_voice_assignments_language check (language in ('id', 'en')),
  emotion_notes text not null default '',
  first_episode_number integer not null default 1 constraint chk_npc_voice_assignments_first_ep check (first_episode_number >= 1),
  last_episode_number integer constraint chk_npc_voice_assignments_last_ep check (
    last_episode_number is null or last_episode_number >= first_episode_number
  ),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_npc_voice_assignments_user_created
  on public.npc_voice_assignments (user_id, created_at desc);

create index if not exists idx_npc_voice_assignments_user_series
  on public.npc_voice_assignments (user_id, series_id, is_active);

create index if not exists idx_npc_voice_assignments_series_id
  on public.npc_voice_assignments (series_id);

create index if not exists idx_npc_voice_assignments_character_id
  on public.npc_voice_assignments (character_id);

-- 6. Integrity & Full-Row Voice Version Protection Triggers

-- 6.1 FULL-ROW Voice Version Protection on public.voice_profiles:
--     Audited 28 columns (22 Phase 1 + 6 Phase 2):
--       id, user_id, character_id, version, is_locked, provider, provider_voice_id,
--       language, pitch, timbre, resonance, articulation, tempo, intonation,
--       characteristics, laugh_style, cry_style, shout_style, whisper_style,
--       approved_at, created_at, updated_at, character_name, model_id,
--       approved_status, personality_profile, is_recurring_npc, series_id.
--     When OLD.is_locked = true OR OLD.approved_status = 'approved':
--       - DELETE is ALWAYS denied.
--       - UPDATE is denied if ANY column other than technical `updated_at` changes
--         (using full-row JSONB comparison so all 27 current columns AND any future column
--         are automatically protected). Updates MUST insert a new version row.
create or replace function public.protect_locked_voice_profiles()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.is_locked = true or old.approved_status = 'approved' then
      raise exception 'Voice Version Protection: locked or approved voice_profiles row (id=%, version=%) cannot be deleted.', old.id, old.version;
    end if;
    return old;
  end if;

  if new.user_id is distinct from old.user_id then
    raise exception 'Ownership Protection: user_id on voice_profiles cannot be changed.';
  end if;

  if old.is_locked = true or old.approved_status = 'approved' then
    if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) 'updated_at')
      is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) 'updated_at')
    then
      raise exception 'Voice Version Protection: locked or approved voice_profiles row (id=%, version=%) is fully immutable except technical updated_at. Create a new version instead.', old.id, old.version;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_voice_profiles_protect_locked on public.voice_profiles;
create trigger trg_voice_profiles_protect_locked
  before update or delete on public.voice_profiles
  for each row execute function public.protect_locked_voice_profiles();

-- 6.2 Protect voice_auditions provenance fields, owner user_id, and playback timestamps
create or replace function public.protect_voice_auditions_integrity()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.user_id is distinct from old.user_id then
    raise exception 'Ownership Protection: user_id on voice_auditions cannot be changed.';
  end if;

  if new.is_mock_preview is distinct from old.is_mock_preview
    or new.provider is distinct from old.provider
    or new.model_id is distinct from old.model_id
    or new.voice_id is distinct from old.voice_id
    or new.character_slug is distinct from old.character_slug
    or new.script_text is distinct from old.script_text
    or new.input_chars is distinct from old.input_chars
    or new.storage_bucket is distinct from old.storage_bucket
    or new.storage_path is distinct from old.storage_path
  then
    raise exception 'Audition Integrity Protection: immutable provenance fields on voice_auditions (id=%) cannot be altered after creation.', old.id;
  end if;

  if old.audio_accessed_at is not null and new.audio_accessed_at is distinct from old.audio_accessed_at then
    raise exception 'Audition Integrity Protection: verified audio_accessed_at on voice_auditions (id=%) cannot be overwritten.', old.id;
  end if;

  if old.playback_completed_at is not null and new.playback_completed_at is distinct from old.playback_completed_at then
    raise exception 'Audition Integrity Protection: verified playback_completed_at on voice_auditions (id=%) cannot be overwritten.', old.id;
  end if;

  if old.listened_at is not null and new.listened_at is distinct from old.listened_at then
    raise exception 'Audition Integrity Protection: verified listened_at on voice_auditions (id=%) cannot be overwritten.', old.id;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_voice_auditions_protect_integrity on public.voice_auditions;
create trigger trg_voice_auditions_protect_integrity
  before update on public.voice_auditions
  for each row execute function public.protect_voice_auditions_integrity();

-- 6.3 Protect voice_audition_playback_sessions immutability & ownership
create or replace function public.protect_voice_playback_sessions_integrity()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.user_id is distinct from old.user_id
    or new.audition_id is distinct from old.audition_id
    or new.session_token_hash is distinct from old.session_token_hash
    or new.min_playback_ms is distinct from old.min_playback_ms
    or new.issued_at is distinct from old.issued_at
    or new.expires_at is distinct from old.expires_at
  then
    raise exception 'Playback Session Integrity: immutable session attributes (id=%) cannot be altered.', old.id;
  end if;

  if old.status = 'completed' and new.status is distinct from 'completed' then
    raise exception 'Playback Session Integrity: completed playback session (id=%) cannot revert status.', old.id;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_voice_playback_sessions_protect_integrity on public.voice_audition_playback_sessions;
create trigger trg_voice_playback_sessions_protect_integrity
  before update on public.voice_audition_playback_sessions
  for each row execute function public.protect_voice_playback_sessions_integrity();

-- 6.4 Protect npc_voice_assignments user_id from reassignment
create or replace function public.protect_npc_voice_assignments_owner()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.user_id is distinct from old.user_id then
    raise exception 'Ownership Protection: user_id on npc_voice_assignments cannot be changed.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_npc_voice_assignments_protect_owner on public.npc_voice_assignments;
create trigger trg_npc_voice_assignments_protect_owner
  before update on public.npc_voice_assignments
  for each row execute function public.protect_npc_voice_assignments_owner();

-- 6.5 Updated-at Triggers for New Tables (Reusing hardened public.set_updated_at())
drop trigger if exists trg_voice_auditions_updated_at on public.voice_auditions;
create trigger trg_voice_auditions_updated_at
  before update on public.voice_auditions
  for each row execute function public.set_updated_at();

drop trigger if exists trg_voice_playback_sessions_updated_at on public.voice_audition_playback_sessions;
create trigger trg_voice_playback_sessions_updated_at
  before update on public.voice_audition_playback_sessions
  for each row execute function public.set_updated_at();

drop trigger if exists trg_npc_voice_assignments_updated_at on public.npc_voice_assignments;
create trigger trg_npc_voice_assignments_updated_at
  before update on public.npc_voice_assignments
  for each row execute function public.set_updated_at();

-- 7. Hardened Least-Privilege Grants & RLS Policies
--    7.1 `authenticated` has SELECT ONLY (strict single-owner RLS) on:
--        - public.voice_auditions
--        - public.voice_profiles
--        - public.npc_voice_assignments
--    7.2 `public.voice_audition_playback_sessions` is strictly SERVER-ONLY (`service_role` ONLY;
--        ZERO public/anon/authenticated Data API access so session token hashes are never readable).
do $$
declare
  tbl text;
begin
  foreach tbl in array array['voice_auditions', 'voice_profiles', 'npc_voice_assignments']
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

alter table public.voice_audition_playback_sessions enable row level security;
revoke all on table public.voice_audition_playback_sessions from public;
revoke all on table public.voice_audition_playback_sessions from anon;
revoke all on table public.voice_audition_playback_sessions from authenticated;
grant all on table public.voice_audition_playback_sessions to service_role;

drop policy if exists "voice_audition_playback_sessions_select_own" on public.voice_audition_playback_sessions;
drop policy if exists "voice_audition_playback_sessions_insert_own" on public.voice_audition_playback_sessions;
drop policy if exists "voice_audition_playback_sessions_update_own" on public.voice_audition_playback_sessions;
drop policy if exists "voice_audition_playback_sessions_delete_own" on public.voice_audition_playback_sessions;

commit;
