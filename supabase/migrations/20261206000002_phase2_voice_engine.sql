-- ============================================================================
-- SHAA PRODUCTIONS — PHASE 2 VOICE ENGINE MIGRATION (ADDITIVE-ONLY)
-- ============================================================================
-- IMPORTANT: DO NOT EXECUTE WITHOUT OWNER REVIEW.
-- Strictly additive & idempotent migration built on top of:
--   supabase/migrations/20261206000001_phase1_foundation.sql
--
-- Audit of existing Phase 1 objects (NO DUPLICATION):
--   - public.voice_profiles   : EXISTS -> extended additively with model_id,
--                               character_name, approved_status, personality_profile,
--                               is_recurring_npc, series_id, and 'kiosapi_id' provider.
--   - public.cost_records     : EXISTS -> extended additively to support 'IDR'
--                               currency alongside 'USD' and optional input_chars.
--   - public.provider_logs    : EXISTS -> extended additively to allow 'kiosapi_id'.
--   - public.production_jobs  : EXISTS -> extended additively to allow 'kiosapi_id'
--                               provider and 'voice_tts' / 'voice_audition' job types.
--   - storage.buckets('audio'): EXISTS (private, audio/mpeg + audio/wav, 100MB,
--                               full owner RLS policies already active) -> REUSED AS-IS.
--   - public.voice_auditions  : NEW -> stores MP3 audition samples, 7-criteria
--                               ratings, actual IDR costs, and owner approval state.
--   - public.npc_voice_assignments : NEW -> cross-episode consistent voice mapping
--                               for recurring and episodic NPCs without polluting
--                               official mascot identities.
-- ============================================================================

-- 1. Extend public.voice_profiles (Additive Columns + Safe Constraint Expansion)
alter table public.voice_profiles
  add column if not exists character_name text not null default '',
  add column if not exists model_id text not null default 'minimax/speech-2.8-turbo',
  add column if not exists approved_status text not null default 'draft',
  add column if not exists personality_profile jsonb not null default '{}'::jsonb,
  add column if not exists is_recurring_npc boolean not null default false,
  add column if not exists series_id uuid references public.series(id) on delete set null;

do $$
declare
  c record;
begin
  -- Replace inline check constraint on voice_profiles.provider safely
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.voice_profiles'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%provider%'
      and pg_get_constraintdef(oid) not ilike '%provider_voice_id%'
  loop
    execute format('alter table public.voice_profiles drop constraint if exists %I;', c.conname);
  end loop;

  alter table public.voice_profiles
    add constraint chk_voice_profiles_provider
    check (provider in ('minimax_native', 'minimax_speech', 'kiosapi_id', 'custom'));

  -- Ensure named check constraint on approved_status
  alter table public.voice_profiles drop constraint if exists chk_voice_profiles_approved_status;
  alter table public.voice_profiles
    add constraint chk_voice_profiles_approved_status
    check (approved_status in ('draft', 'auditioning', 'approved', 'rejected'));
end $$;

create index if not exists idx_voice_profiles_user_approved
  on public.voice_profiles (user_id, approved_status, is_locked);

create index if not exists idx_voice_profiles_series_id
  on public.voice_profiles (series_id);

-- 2. Extend public.cost_records (Additive IDR Support + Input Length Tracking)
alter table public.cost_records
  add column if not exists input_chars integer check (input_chars is null or input_chars >= 0),
  add column if not exists unit_price_idr numeric(14, 2) not null default 0 check (unit_price_idr >= 0),
  add column if not exists total_cost_idr numeric(14, 2) not null default 0 check (total_cost_idr >= 0);

do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.cost_records'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%currency%'
  loop
    execute format('alter table public.cost_records drop constraint if exists %I;', c.conname);
  end loop;

  alter table public.cost_records
    add constraint chk_cost_records_currency
    check (currency in ('USD', 'IDR'));
end $$;

-- 3. Extend public.provider_logs & public.production_jobs for 'kiosapi_id' & Voice Jobs
do $$
declare
  c record;
begin
  -- provider_logs.provider
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.provider_logs'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%provider%'
  loop
    execute format('alter table public.provider_logs drop constraint if exists %I;', c.conname);
  end loop;

  alter table public.provider_logs
    add constraint chk_provider_logs_provider
    check (provider in ('sumopod', 'kiosapi', 'kiosapi_id', 'supabase', 'ffmpeg'));

  -- production_jobs.provider
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.production_jobs'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%provider%'
      and pg_get_constraintdef(oid) not ilike '%provider_task_id%'
  loop
    execute format('alter table public.production_jobs drop constraint if exists %I;', c.conname);
  end loop;

  alter table public.production_jobs
    add constraint chk_production_jobs_provider
    check (provider in ('sumopod', 'kiosapi', 'kiosapi_id', 'local_ffmpeg', 'cloud_ffmpeg'));

  -- production_jobs.job_type
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.production_jobs'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%job_type%'
  loop
    execute format('alter table public.production_jobs drop constraint if exists %I;', c.conname);
  end loop;

  alter table public.production_jobs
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
end $$;

-- 4. NEW Table: public.voice_auditions (MP3 Samples, 7-Criteria Scoring & Owner Approval)
create table if not exists public.voice_auditions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  character_id uuid references public.characters(id) on delete set null,
  character_slug text not null,
  character_name text not null,
  provider text not null default 'kiosapi_id' check (provider in ('kiosapi_id', 'mock_preview')),
  model_id text not null default 'minimax/speech-2.8-turbo' check (
    model_id in ('minimax/speech-2.8-turbo', 'minimax/speech-2.8-hd')
  ),
  voice_id text not null,
  language text not null default 'id' check (language in ('id', 'en')),
  sample_type text not null default 'shared_script' check (
    sample_type in ('shared_script', 'character_script', 'custom')
  ),
  script_text text not null,
  input_chars integer not null default 0 check (input_chars >= 0),
  speed numeric(4, 2) not null default 1.00 check (speed between 0.25 and 4.00),
  storage_bucket text not null default 'audio',
  storage_path text,
  duration_seconds numeric(10, 2),
  estimated_cost_idr numeric(12, 2) not null default 0 check (estimated_cost_idr >= 0),
  actual_cost_idr numeric(12, 2) not null default 0 check (actual_cost_idr >= 0),
  is_mock_preview boolean not null default false,
  evaluation_scores jsonb not null default '{}'::jsonb,
  overall_score numeric(3, 2) check (overall_score is null or (overall_score >= 1 and overall_score <= 5)),
  evaluation_notes text not null default '',
  listened_at timestamptz,
  owner_decision text not null default 'pending' check (
    owner_decision in ('pending', 'shortlisted', 'approved', 'rejected')
  ),
  decided_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_voice_auditions_user_char
  on public.voice_auditions (user_id, character_slug, created_at desc);

create index if not exists idx_voice_auditions_character_id
  on public.voice_auditions (character_id);

-- 5. NEW Table: public.npc_voice_assignments (Cross-Episode Consistent NPC Voices)
create table if not exists public.npc_voice_assignments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  series_id uuid references public.series(id) on delete cascade,
  character_id uuid references public.characters(id) on delete set null,
  npc_name text not null,
  npc_role text not null default 'supporting',
  is_recurring boolean not null default true,
  provider text not null default 'kiosapi_id' check (provider in ('kiosapi_id', 'custom')),
  model_id text not null default 'minimax/speech-2.8-turbo' check (
    model_id in ('minimax/speech-2.8-turbo', 'minimax/speech-2.8-hd')
  ),
  voice_id text not null,
  language text not null default 'id' check (language in ('id', 'en')),
  emotion_notes text not null default '',
  first_episode_number integer not null default 1 check (first_episode_number >= 1),
  last_episode_number integer check (last_episode_number is null or last_episode_number >= first_episode_number),
  is_active boolean not null default true,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_npc_voice_assignments_user_series
  on public.npc_voice_assignments (user_id, series_id, is_active);

create index if not exists idx_npc_voice_assignments_character_id
  on public.npc_voice_assignments (character_id);

-- 6. Updated-at Triggers for New Tables (Reusing existing public.set_updated_at())
drop trigger if exists trg_voice_auditions_updated_at on public.voice_auditions;
create trigger trg_voice_auditions_updated_at
  before update on public.voice_auditions
  for each row execute function public.set_updated_at();

drop trigger if exists trg_npc_voice_assignments_updated_at on public.npc_voice_assignments;
create trigger trg_npc_voice_assignments_updated_at
  before update on public.npc_voice_assignments
  for each row execute function public.set_updated_at();

-- 7. Strict Single-Owner RLS Policies for New Tables (Zero Anonymous Access)
do $$
declare
  tbl text;
begin
  foreach tbl in array array['voice_auditions', 'npc_voice_assignments']
  loop
    execute format('alter table public.%I enable row level security;', tbl);
    execute format('revoke all on table public.%I from anon;', tbl);
    execute format('grant select, insert, update, delete on table public.%I to authenticated;', tbl);

    execute format('drop policy if exists "%s_select_own" on public.%I;', tbl, tbl);
    execute format(
      'create policy "%s_select_own" on public.%I for select to authenticated using ((select auth.uid()) = user_id);',
      tbl, tbl
    );

    execute format('drop policy if exists "%s_insert_own" on public.%I;', tbl, tbl);
    execute format(
      'create policy "%s_insert_own" on public.%I for insert to authenticated with check ((select auth.uid()) = user_id);',
      tbl, tbl
    );

    execute format('drop policy if exists "%s_update_own" on public.%I;', tbl, tbl);
    execute format(
      'create policy "%s_update_own" on public.%I for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);',
      tbl, tbl
    );

    execute format('drop policy if exists "%s_delete_own" on public.%I;', tbl, tbl);
    execute format(
      'create policy "%s_delete_own" on public.%I for delete to authenticated using ((select auth.uid()) = user_id);',
      tbl, tbl
    );
  end loop;
end $$;
