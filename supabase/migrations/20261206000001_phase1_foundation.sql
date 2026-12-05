-- ============================================================================
-- SHAA PRODUCTIONS — PHASE 1 FOUNDATION MIGRATION
-- Private AI Anime Production Studio ("Ideas into Extraordinary Stories.")
-- ============================================================================
-- Idempotent PostgreSQL migration for Supabase.
-- Covers all 20 domain tables (Bagian 27), strict single-owner RLS policies,
-- foreign-key indexes, constraints, triggers, and private Storage buckets.
-- ============================================================================

-- 1. Extensions
create extension if not exists pgcrypto;

-- 2. Utility Trigger Function (SECURITY INVOKER + fixed search_path)
create or replace function public.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$;

-- ============================================================================
-- 3. CORE TABLES (20 Normalized Tables per Bagian 27)
-- ============================================================================

-- 3.1 users (Studio Owner Profile linked 1:1 to auth.users)
create table if not exists public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  display_name text not null default 'SHAA Studio Owner',
  role text not null default 'owner' check (role in ('owner')),
  is_active boolean not null default true,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 3.2 user_settings (UI Language strictly decoupled from Video Dialogue Language)
create table if not exists public.user_settings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.users(id) on delete cascade,
  ui_language text not null default 'id' check (ui_language in ('id', 'en')),
  default_video_language text not null default 'id' check (default_video_language in ('id', 'en')),
  default_resolution text not null default '1080p' check (default_resolution in ('720p', '1080p')),
  default_aspect_ratio text not null default '16:9' check (default_aspect_ratio in ('16:9', '9:16')),
  default_presenter_slug text not null default 'neoz' check (default_presenter_slug in ('neoz', 'vara', 'yuji')),
  render_worker_mode text not null default 'local' check (render_worker_mode in ('local', 'cloud')),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 3.3 series (YouTube & TikTok Anime Series; max 1 active series at a time per user)
create table if not exists public.series (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  content_type text not null check (content_type in ('entertainment', 'informational')),
  platform text not null check (platform in ('youtube', 'tiktok', 'short')),
  genres text[] not null default '{}',
  target_episodes integer not null check (
    target_episodes >= 1
    and (platform <> 'tiktok' or target_episodes <= 5)
  ),
  completed_episodes integer not null default 0 check (completed_episodes >= 0),
  ending_type text not null check (ending_type in ('complete', 'open')),
  presenter_slug text not null check (presenter_slug in ('neoz', 'vara', 'yuji')),
  dialogue_language text not null default 'id' check (dialogue_language in ('id', 'en')),
  aspect_ratio text not null default '16:9' check (aspect_ratio in ('16:9', '9:16')),
  target_resolution text not null default '1080p' check (target_resolution in ('720p', '1080p')),
  continuity_bible jsonb not null default '{}'::jsonb,
  status text not null default 'draft' check (status in ('draft', 'active', 'completed', 'archived')),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- Enforce Bagian 11D: finish one active series before starting the next
create unique index if not exists idx_series_one_active_per_user
  on public.series (user_id)
  where status = 'active';

-- 3.4 projects (Individual production workspace / episode / teaser / short)
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  series_id uuid references public.series(id) on delete set null,
  title text not null,
  idea_prompt text not null,
  content_type text not null check (content_type in ('entertainment', 'informational')),
  genres text[] not null default '{}',
  platform text not null check (platform in ('youtube', 'tiktok', 'short', 'youtube_teaser')),
  presenter_slug text not null check (presenter_slug in ('neoz', 'vara', 'yuji')),
  dialogue_language text not null default 'id' check (dialogue_language in ('id', 'en')),
  aspect_ratio text not null default '16:9' check (aspect_ratio in ('16:9', '9:16')),
  target_resolution text not null default '1080p' check (target_resolution in ('720p', '1080p')),
  target_duration_seconds integer not null check (target_duration_seconds > 0),
  ending_type text not null check (ending_type in ('complete', 'open')),
  stage text not null default 'create' check (
    stage in (
      'create',
      'creative_dev',
      'approval_1',
      'production_plan',
      'approval_2',
      'producing',
      'completed',
      'failed'
    )
  ),
  packaging jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 3.5 episodes
create table if not exists public.episodes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  series_id uuid not null references public.series(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  episode_number integer not null check (episode_number >= 1),
  title text not null,
  synopsis text not null default '',
  target_duration_seconds integer not null check (target_duration_seconds > 0),
  continuity_summary text not null default '',
  status text not null default 'planned' check (
    status in ('planned', 'scripting', 'planning', 'ready', 'producing', 'completed', 'failed')
  ),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (series_id, episode_number)
);

-- 3.6 scripts
create table if not exists public.scripts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  episode_id uuid references public.episodes(id) on delete set null,
  version integer not null default 1 check (version >= 1),
  title text not null,
  hook text not null default '',
  story_outline text not null default '',
  conflict text not null default '',
  plot_twist text not null default '',
  climax text not null default '',
  ending text not null default '',
  dialogue_json jsonb not null default '[]'::jsonb,
  estimated_duration_seconds integer not null default 0 check (estimated_duration_seconds >= 0),
  is_current boolean not null default true,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 3.7 research_sources (Strict per-project isolation for Informational content per Bagian 9B)
create table if not exists public.research_sources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  title text not null,
  source_url text not null,
  publisher text not null default '',
  retrieved_at timestamptz not null default timezone('utc', now()),
  summary text not null default '',
  key_facts jsonb not null default '[]'::jsonb,
  verified boolean not null default false,
  created_at timestamptz not null default timezone('utc', now())
);

-- 3.8 characters (Official Mascots Neoz/Vara/Yuji + Series-Scoped AI Characters; NO global Character Library)
create table if not exists public.characters (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  series_id uuid references public.series(id) on delete cascade,
  slug text not null,
  name text not null,
  is_official_mascot boolean not null default false,
  role text not null default 'supporting' check (
    role in ('mascot', 'protagonist', 'supporting', 'antagonist', 'narrator')
  ),
  description text not null default '',
  face_spec text not null default '',
  hair_spec text not null default '',
  eye_spec text not null default '',
  body_proportions text not null default '',
  outfit_spec text not null default '',
  accessories_spec text not null default '',
  personality_spec text not null default '',
  accent_color text not null default '#E11D48',
  design_status text not null default 'draft' check (
    design_status in ('draft', 'pending_approval', 'approved', 'revision_requested')
  ),
  identity_locked boolean not null default false,
  locked_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  check (is_official_mascot = true or series_id is not null)
);

-- Guarantee unique official mascot slugs per user (neoz, vara, yuji)
create unique index if not exists idx_characters_official_mascot_unique
  on public.characters (user_id, slug)
  where is_official_mascot = true;

-- 3.9 character_references (Visual reference sheets in Supabase Storage for Character Identity Lock)
create table if not exists public.character_references (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  character_id uuid not null references public.characters(id) on delete cascade,
  reference_type text not null default 'canonical_sheet' check (
    reference_type in (
      'canonical_sheet',
      'face_closeup',
      'full_body',
      'expression_sheet',
      'outfit_ref'
    )
  ),
  storage_bucket text not null default 'references',
  storage_path text not null,
  public_note text not null default '',
  is_primary boolean not null default false,
  is_approved boolean not null default false,
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default timezone('utc', now())
);

-- 3.10 voice_profiles (Voice Identity Bible + Voice Version Protection per Bagian 17)
create table if not exists public.voice_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  character_id uuid not null references public.characters(id) on delete cascade,
  version integer not null default 1 check (version >= 1),
  is_locked boolean not null default false,
  provider text not null default 'minimax_native' check (
    provider in ('minimax_native', 'minimax_speech', 'custom')
  ),
  provider_voice_id text,
  language text not null default 'id' check (language in ('id', 'en')),
  pitch text not null default '',
  timbre text not null default '',
  resonance text not null default '',
  articulation text not null default '',
  tempo text not null default '',
  intonation text not null default '',
  characteristics text not null default '',
  laugh_style text not null default '',
  cry_style text not null default '',
  shout_style text not null default '',
  whisper_style text not null default '',
  approved_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (character_id, version, language)
);

-- 3.11 environments (Automatic Environment Continuity per Bagian 15)
create table if not exists public.environments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  series_id uuid references public.series(id) on delete cascade,
  project_id uuid references public.projects(id) on delete cascade,
  name text not null,
  architecture_spec text not null default '',
  layout_spec text not null default '',
  props_spec text not null default '',
  lighting_spec text not null default '',
  color_palette text not null default '',
  camera_orientation_rules text not null default '',
  reference_storage_path text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 3.12 scenes (Scene plan, acting direction, camera direction, clip breakdown)
create table if not exists public.scenes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  episode_id uuid references public.episodes(id) on delete set null,
  environment_id uuid references public.environments(id) on delete set null,
  scene_number integer not null check (scene_number >= 1),
  title text not null,
  duration_seconds integer not null check (duration_seconds between 4 and 15),
  prompt_visual text not null default '',
  camera_direction text not null default '',
  acting_direction jsonb not null default '{}'::jsonb,
  dialogue_lines jsonb not null default '[]'::jsonb,
  audio_direction jsonb not null default '{}'::jsonb,
  continuity_notes text not null default '',
  character_ids uuid[] not null default '{}',
  input_mode text not null default 'images' check (input_mode in ('images', 'input_reference', 'text')),
  status text not null default 'planned' check (
    status in ('planned', 'queued', 'processing', 'retrying', 'completed', 'failed')
  ),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (project_id, scene_number)
);

-- 3.13 storyboards (Auto-generated visual panels tied to scenes)
create table if not exists public.storyboards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  scene_id uuid not null references public.scenes(id) on delete cascade,
  panel_order integer not null check (panel_order >= 1),
  shot_type text not null default '',
  framing_notes text not null default '',
  action_description text not null default '',
  reference_storage_path text,
  created_at timestamptz not null default timezone('utc', now()),
  unique (scene_id, panel_order)
);

-- 3.14 approvals (Hard approval gates: Stage 3, Character Design, Stage 5 Approve & Start Production)
create table if not exists public.approvals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  character_id uuid references public.characters(id) on delete cascade,
  approval_type text not null check (
    approval_type in (
      'stage3_creative',
      'stage4_character_design',
      'stage5_production_start'
    )
  ),
  status text not null default 'pending' check (
    status in ('pending', 'approved', 'revision_requested', 'rejected')
  ),
  estimated_cost_usd numeric(12, 6),
  snapshot_json jsonb not null default '{}'::jsonb,
  feedback_notes text not null default '',
  decided_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 3.15 production_jobs (Persistent Async Job State + Idempotency + Bounded Retry per Bagian 26 & 28)
create table if not exists public.production_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  episode_id uuid references public.episodes(id) on delete set null,
  scene_id uuid references public.scenes(id) on delete set null,
  approval_id uuid references public.approvals(id) on delete set null,
  job_type text not null check (
    job_type in (
      'clip_video',
      'character_image',
      'thumbnail_image',
      'audio_process',
      'subtitle_generate',
      'video_assembly',
      'teaser_assembly'
    )
  ),
  idempotency_key text not null unique,
  provider text not null check (
    provider in ('sumopod', 'kiosapi', 'local_ffmpeg', 'cloud_ffmpeg')
  ),
  provider_task_id text,
  status text not null default 'queued' check (
    status in ('queued', 'processing', 'retrying', 'completed', 'failed', 'cancelled')
  ),
  progress integer not null default 0 check (progress between 0 and 100),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 3 check (max_attempts between 1 and 10),
  next_retry_at timestamptz,
  request_payload jsonb not null default '{}'::jsonb,
  result_payload jsonb not null default '{}'::jsonb,
  error_code text,
  error_message text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 3.16 video_assets (Metadata pointing to Supabase Storage; NEVER store large video binaries in Postgres)
create table if not exists public.video_assets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  episode_id uuid references public.episodes(id) on delete set null,
  scene_id uuid references public.scenes(id) on delete set null,
  production_job_id uuid references public.production_jobs(id) on delete set null,
  asset_type text not null check (
    asset_type in (
      'raw_clip',
      'continuity_frame',
      'assembled_episode',
      'teaser_clip',
      'short_export'
    )
  ),
  storage_bucket text not null default 'clips',
  storage_path text not null,
  native_resolution text not null default '768P',
  export_resolution text not null default '1080p',
  aspect_ratio text not null default '16:9' check (aspect_ratio in ('16:9', '9:16')),
  fps numeric(5, 2) not null default 24.00,
  duration_seconds numeric(10, 2) not null default 0,
  file_size_bytes bigint not null default 0,
  has_native_audio boolean not null default true,
  branding_applied boolean not null default false,
  created_at timestamptz not null default timezone('utc', now())
);

-- 3.17 audio_assets (Native H3 extracted audio + modular tracks in Supabase Storage)
create table if not exists public.audio_assets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  episode_id uuid references public.episodes(id) on delete set null,
  scene_id uuid references public.scenes(id) on delete set null,
  production_job_id uuid references public.production_jobs(id) on delete set null,
  asset_type text not null check (
    asset_type in (
      'native_extracted',
      'voice_track',
      'bgm_track',
      'sfx_track',
      'mixed_master'
    )
  ),
  storage_bucket text not null default 'audio',
  storage_path text not null,
  language text not null default 'id' check (language in ('id', 'en')),
  duration_seconds numeric(10, 2) not null default 0,
  sample_rate_hz integer not null default 48000,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now())
);

-- 3.18 subtitles (Anime-styled synchronized subtitles in ID / EN)
create table if not exists public.subtitles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  episode_id uuid references public.episodes(id) on delete set null,
  language text not null default 'id' check (language in ('id', 'en')),
  format text not null default 'ass' check (format in ('ass', 'srt', 'vtt')),
  style_preset text not null default 'shaa_anime_default',
  cues_json jsonb not null default '[]'::jsonb,
  storage_bucket text not null default 'subtitles',
  storage_path text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 3.19 cost_records (Transparent estimated & actual cost breakdown per Bagian 25)
create table if not exists public.cost_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  episode_id uuid references public.episodes(id) on delete set null,
  production_job_id uuid references public.production_jobs(id) on delete set null,
  category text not null check (
    category in (
      'llm_brain',
      'video_generation',
      'image_generation',
      'voice_generation',
      'music',
      'sfx',
      'processing'
    )
  ),
  record_type text not null check (record_type in ('estimate', 'actual', 'refund')),
  provider text not null,
  model_id text not null default '',
  units numeric(14, 4) not null default 0,
  unit_type text not null default 'count',
  unit_price_usd numeric(12, 6) not null default 0,
  total_cost_usd numeric(12, 6) not null default 0,
  currency text not null default 'USD' check (currency in ('USD')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now())
);

-- 3.20 provider_logs (Credential-sanitized provider diagnostics)
create table if not exists public.provider_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  production_job_id uuid references public.production_jobs(id) on delete set null,
  provider text not null check (provider in ('sumopod', 'kiosapi', 'supabase', 'ffmpeg')),
  endpoint text not null,
  http_method text not null default 'POST',
  http_status integer,
  model_id text,
  duration_ms integer,
  success boolean not null default false,
  error_message text,
  sanitized_metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now())
);

-- ============================================================================
-- 4. INDEXES (Foreign Keys + High-Frequency Queries)
-- ============================================================================

create index if not exists idx_user_settings_user_id on public.user_settings (user_id);
create index if not exists idx_series_user_status on public.series (user_id, status);
create index if not exists idx_projects_user_stage on public.projects (user_id, stage, updated_at desc);
create index if not exists idx_projects_series_id on public.projects (series_id);
create index if not exists idx_episodes_series_id on public.episodes (series_id);
create index if not exists idx_episodes_project_id on public.episodes (project_id);
create index if not exists idx_scripts_project_current on public.scripts (project_id, is_current);
create index if not exists idx_research_sources_project_id on public.research_sources (project_id);
create index if not exists idx_characters_user_series on public.characters (user_id, series_id);
create index if not exists idx_character_references_char_id on public.character_references (character_id);
create index if not exists idx_voice_profiles_char_id on public.voice_profiles (character_id);
create index if not exists idx_environments_series_project on public.environments (series_id, project_id);
create index if not exists idx_scenes_project_number on public.scenes (project_id, scene_number);
create index if not exists idx_scenes_episode_id on public.scenes (episode_id);
create index if not exists idx_storyboards_scene_id on public.storyboards (scene_id);
create index if not exists idx_approvals_project_type on public.approvals (project_id, approval_type, status);
create index if not exists idx_production_jobs_project_status on public.production_jobs (project_id, status);
create index if not exists idx_production_jobs_status_retry on public.production_jobs (status, next_retry_at) where status in ('queued', 'retrying', 'processing');
create index if not exists idx_production_jobs_scene_id on public.production_jobs (scene_id);
create index if not exists idx_video_assets_project_type on public.video_assets (project_id, asset_type);
create index if not exists idx_audio_assets_project_type on public.audio_assets (project_id, asset_type);
create index if not exists idx_subtitles_project_lang on public.subtitles (project_id, language);
create index if not exists idx_cost_records_user_created on public.cost_records (user_id, created_at desc);
create index if not exists idx_cost_records_project_type on public.cost_records (project_id, record_type);
create index if not exists idx_provider_logs_user_created on public.provider_logs (user_id, created_at desc);
create index if not exists idx_provider_logs_job_id on public.provider_logs (production_job_id);

-- ============================================================================
-- 5. UPDATED_AT TRIGGERS
-- ============================================================================

do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'users',
    'user_settings',
    'series',
    'projects',
    'episodes',
    'scripts',
    'characters',
    'voice_profiles',
    'environments',
    'scenes',
    'approvals',
    'production_jobs',
    'subtitles'
  ]
  loop
    execute format('drop trigger if exists trg_%I_updated_at on public.%I;', tbl, tbl);
    execute format(
      'create trigger trg_%I_updated_at before update on public.%I for each row execute function public.set_updated_at();',
      tbl,
      tbl
    );
  end loop;
end $$;

-- ============================================================================
-- 6. PERMISSIONS & STRICT SINGLE-OWNER ROW LEVEL SECURITY (RLS)
-- ============================================================================
-- Zero anonymous access on any studio table.
-- Every table uses explicit TO authenticated + (select auth.uid()) ownership
-- checks with both USING and WITH CHECK on UPDATE policies.

do $$
declare
  tbl text;
begin
  -- Revoke all access from public & anon across all 20 tables before granting to authenticated
  foreach tbl in array array[
    'users',
    'user_settings',
    'series',
    'projects',
    'episodes',
    'scripts',
    'research_sources',
    'characters',
    'character_references',
    'voice_profiles',
    'environments',
    'scenes',
    'storyboards',
    'approvals',
    'production_jobs',
    'video_assets',
    'audio_assets',
    'subtitles',
    'cost_records',
    'provider_logs'
  ]
  loop
    execute format('alter table public.%I enable row level security;', tbl);
    execute format('revoke all on table public.%I from public;', tbl);
    execute format('revoke all on table public.%I from anon;', tbl);
    execute format('grant select, insert, update, delete on table public.%I to authenticated;', tbl);
  end loop;
end $$;

-- Policies for public.users (ownership column is `id`)
drop policy if exists "users_select_own" on public.users;
create policy "users_select_own" on public.users
  for select to authenticated
  using ((select auth.uid()) = id);

drop policy if exists "users_insert_own" on public.users;
create policy "users_insert_own" on public.users
  for insert to authenticated
  with check ((select auth.uid()) = id);

drop policy if exists "users_update_own" on public.users;
create policy "users_update_own" on public.users
  for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

drop policy if exists "users_delete_own" on public.users;
create policy "users_delete_own" on public.users
  for delete to authenticated
  using ((select auth.uid()) = id);

-- Policies for the remaining 19 tables (ownership column is `user_id`)
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'user_settings',
    'series',
    'projects',
    'episodes',
    'scripts',
    'research_sources',
    'characters',
    'character_references',
    'voice_profiles',
    'environments',
    'scenes',
    'storyboards',
    'approvals',
    'production_jobs',
    'video_assets',
    'audio_assets',
    'subtitles',
    'cost_records',
    'provider_logs'
  ]
  loop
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

-- ============================================================================
-- 7. SUPABASE STORAGE BUCKETS & STRICT OWNER RLS POLICIES
-- ============================================================================
-- All studio buckets are PRIVATE (public = false). Files are stored under
-- `{auth.uid()}/...` and served via short-lived signed URLs.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('mascots', 'mascots', false, 10485760, array['image/png', 'image/jpeg', 'image/webp']),
  ('references', 'references', false, 10485760, array['image/png', 'image/jpeg', 'image/webp']),
  ('clips', 'clips', false, 262144000, array['video/mp4', 'image/png', 'image/jpeg', 'image/webp']),
  ('audio', 'audio', false, 104857600, array['audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/aac', 'audio/ogg']),
  ('subtitles', 'subtitles', false, 5242880, array['text/plain', 'text/vtt', 'application/octet-stream']),
  ('exports', 'exports', false, 1073741824, array['video/mp4', 'image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do nothing;

-- Storage RLS policies (SELECT + INSERT + UPDATE + DELETE for full upsert support)
drop policy if exists "shaa_storage_select_own" on storage.objects;
create policy "shaa_storage_select_own" on storage.objects
  for select to authenticated
  using (
    bucket_id in ('mascots', 'references', 'clips', 'audio', 'subtitles', 'exports')
    and (select auth.uid())::text = (storage.foldername(name))[1]
  );

drop policy if exists "shaa_storage_insert_own" on storage.objects;
create policy "shaa_storage_insert_own" on storage.objects
  for insert to authenticated
  with check (
    bucket_id in ('mascots', 'references', 'clips', 'audio', 'subtitles', 'exports')
    and (select auth.uid())::text = (storage.foldername(name))[1]
  );

drop policy if exists "shaa_storage_update_own" on storage.objects;
create policy "shaa_storage_update_own" on storage.objects
  for update to authenticated
  using (
    bucket_id in ('mascots', 'references', 'clips', 'audio', 'subtitles', 'exports')
    and (select auth.uid())::text = (storage.foldername(name))[1]
  )
  with check (
    bucket_id in ('mascots', 'references', 'clips', 'audio', 'subtitles', 'exports')
    and (select auth.uid())::text = (storage.foldername(name))[1]
  );

drop policy if exists "shaa_storage_delete_own" on storage.objects;
create policy "shaa_storage_delete_own" on storage.objects
  for delete to authenticated
  using (
    bucket_id in ('mascots', 'references', 'clips', 'audio', 'subtitles', 'exports')
    and (select auth.uid())::text = (storage.foldername(name))[1]
  );
