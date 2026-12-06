-- ============================================================================
-- SHAA PRODUCTIONS — PHASE 4 ANIME PRODUCTION PIPELINE MIGRATION (ADDITIVE-ONLY)
-- ============================================================================
-- IMPORTANT: DO NOT EXECUTE WITHOUT OWNER REVIEW.
-- Prerequisites (must be applied in order):
--   1. supabase/migrations/20261206000001_phase1_foundation.sql
--   2. supabase/migrations/20261206000002_phase2_voice_engine.sql
--   3. supabase/migrations/20261206000003_single_owner_security.sql
--   4. supabase/migrations/20261206000004_owner_login_identity.sql
--   5. supabase/migrations/20261206000005_phase3_video_provider_router.sql
--
-- Scope (Strictly additive, atomic, non-destructive, rerun-safe):
--   1. New table `public.production_runs` — Persistent parent production orchestrator state.
--   2. New table `public.production_clip_plans` — Per-clip 4-12s breakdown, continuity lock,
--      immutable `bound_provider` trigger, and Kiosapi.id Storage archival tracking.
--   3. New table `public.production_timelines` — Persistent 6-track Timeline Editor state.
--   4. New table `public.production_publishing_packages` — Derived Creative Flow metadata &
--      30-second TikTok teaser spec.
--   5. Additive columns/constraints on `public.approvals`, `public.production_jobs`
--      (parent/child hierarchy + worker lease/locking + `needs_reconciliation` + `kiosapi_id`),
--      `public.video_assets`, `public.audio_assets`, `public.subtitles`, `public.cost_records`,
--      and `public.scripts` (`generation_source`).
--
--   - Does NOT touch existing data or previous migrations.
--   - Reuses existing private Storage buckets: `clips`, `audio`, `subtitles`, `exports`,
--     `mascots`, and `references`.
--   - Security Model: `public`/`anon` ZERO access; `authenticated` SELECT ONLY on own rows
--     (`(select auth.uid()) = user_id`); `service_role` full server-side access after
--     route-level `requireVerifiedOwnerApi()` validation.
-- ============================================================================

begin;

-- ============================================================================
-- 1. PREFLIGHT GUARD (VERIFY PHASE 1–3 PREREQUISITES)
-- ============================================================================
do $$
declare
  v_has_single_owner_idx boolean;
  v_has_actual_video_cost_idx boolean;
begin
  if to_regclass('public.users') is null
    or to_regclass('public.projects') is null
    or to_regclass('public.episodes') is null
    or to_regclass('public.scripts') is null
    or to_regclass('public.scenes') is null
    or to_regclass('public.characters') is null
    or to_regclass('public.voice_profiles') is null
    or to_regclass('public.approvals') is null
    or to_regclass('public.production_jobs') is null
    or to_regclass('public.video_assets') is null
    or to_regclass('public.audio_assets') is null
    or to_regclass('public.subtitles') is null
    or to_regclass('public.cost_records') is null
    or to_regclass('public.provider_logs') is null
    or to_regclass('public.media_provider_state') is null
    or to_regclass('public.video_provider_jobs') is null
  then
    raise exception 'Prerequisite missing: apply Phase 1, Phase 2, Single-Owner, and Phase 3 migrations before running 20261206000006_phase4_anime_production.sql.';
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
    raise exception 'Prerequisite missing: idx_users_single_owner not found (apply 20261206000003_single_owner_security.sql first).';
  end if;

  select exists (
    select 1
    from pg_catalog.pg_indexes
    where schemaname = 'public'
      and tablename = 'cost_records'
      and indexname = 'idx_cost_records_one_actual_per_video_job'
  )
  into v_has_actual_video_cost_idx;

  if not v_has_actual_video_cost_idx then
    raise exception 'Prerequisite missing: idx_cost_records_one_actual_per_video_job not found (apply 20261206000005_phase3_video_provider_router.sql first).';
  end if;
end $$;

-- ============================================================================
-- 2. NEW TABLE: public.production_runs (PARENT ORCHESTRATOR STATE)
-- ============================================================================
create table if not exists public.production_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  episode_id uuid references public.episodes(id) on delete set null,
  approval_id uuid references public.approvals(id) on delete set null,
  parent_job_id uuid references public.production_jobs(id) on delete set null,
  idempotency_key text not null
    constraint chk_production_runs_idempotency_key check (length(btrim(idempotency_key)) >= 8),
  title text not null
    constraint chk_production_runs_title check (length(btrim(title)) > 0),
  story_summary text not null default '',
  status text not null default 'queued'
    constraint chk_production_runs_status check (
      status in ('queued', 'processing', 'retrying', 'completed', 'failed', 'needs_reconciliation')
    ),
  stage text not null default 'planning'
    constraint chk_production_runs_stage check (
      stage in (
        'planning',
        'approved',
        'generating_clips',
        'syncing_audio',
        'generating_subtitles',
        'assembling',
        'completed',
        'failed',
        'needs_reconciliation'
      )
    ),
  target_duration_seconds integer not null
    constraint chk_production_runs_target_duration check (target_duration_seconds >= 4),
  planned_duration_seconds integer not null
    constraint chk_production_runs_planned_duration check (planned_duration_seconds >= 4),
  export_resolution text not null default '1080p'
    constraint chk_production_runs_export_resolution check (export_resolution in ('720p', '1080p')),
  native_resolution text not null default '2K'
    constraint chk_production_runs_native_resolution check (native_resolution in ('768P', '2K')),
  resolution_disclosure text not null default '',
  aspect_ratio text not null default '16:9'
    constraint chk_production_runs_aspect_ratio check (aspect_ratio in ('16:9', '9:16')),
  fps numeric(5, 2) not null default 24.00
    constraint chk_production_runs_fps check (fps > 0 and fps <= 60),
  dialogue_language text not null default 'id'
    constraint chk_production_runs_dialogue_language check (dialogue_language in ('id', 'en')),
  audio_mode text not null default 'minimax_h3_native'
    constraint chk_production_runs_audio_mode check (audio_mode in ('minimax_h3_native', 'voice_bible_tts_mix')),
  estimated_cost_usd numeric(14, 6) not null default 0
    constraint chk_production_runs_est_usd check (estimated_cost_usd >= 0),
  estimated_cost_idr numeric(14, 2) not null default 0
    constraint chk_production_runs_est_idr check (estimated_cost_idr >= 0),
  actual_cost_usd numeric(14, 6) not null default 0
    constraint chk_production_runs_act_usd check (actual_cost_usd >= 0),
  actual_cost_idr numeric(14, 2) not null default 0
    constraint chk_production_runs_act_idr check (actual_cost_idr >= 0),
  total_clips integer not null default 0
    constraint chk_production_runs_total_clips check (total_clips >= 0),
  completed_clips integer not null default 0
    constraint chk_production_runs_completed_clips check (completed_clips >= 0 and completed_clips <= total_clips),
  failed_clips integer not null default 0
    constraint chk_production_runs_failed_clips check (failed_clips >= 0 and failed_clips <= total_clips),
  reconciling_clips integer not null default 0
    constraint chk_production_runs_reconciling_clips check (reconciling_clips >= 0 and reconciling_clips <= total_clips),
  progress integer not null default 0
    constraint chk_production_runs_progress check (progress between 0 and 100),
  final_video_asset_id uuid references public.video_assets(id) on delete set null,
  teaser_video_asset_id uuid references public.video_assets(id) on delete set null,
  subtitle_id uuid references public.subtitles(id) on delete set null,
  is_mock_run boolean not null default false,
  diagnostics jsonb not null default '{}'::jsonb,
  error_code text,
  error_message text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint chk_production_runs_clip_counts_sum check (
    completed_clips + failed_clips + reconciling_clips <= total_clips
  ),
  constraint chk_production_runs_completed_timestamp check (
    status <> 'completed' or completed_at is not null
  )
);

create unique index if not exists idx_production_runs_user_idempotency
  on public.production_runs (user_id, idempotency_key);

create index if not exists idx_production_runs_user_created
  on public.production_runs (user_id, created_at desc);

create index if not exists idx_production_runs_project_id
  on public.production_runs (project_id);

create index if not exists idx_production_runs_status
  on public.production_runs (user_id, status, updated_at desc);

-- ============================================================================
-- 3. NEW TABLE: public.production_clip_plans (4–12s DUAL-PROVIDER CLIP LEDGER)
-- ============================================================================
create table if not exists public.production_clip_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  production_run_id uuid not null references public.production_runs(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  scene_id uuid references public.scenes(id) on delete set null,
  clip_order integer not null
    constraint chk_production_clip_plans_order check (clip_order >= 1),
  idempotency_key text not null
    constraint chk_production_clip_plans_idempotency check (length(btrim(idempotency_key)) >= 8),
  scene_title text not null default '',
  prompt_visual text not null
    constraint chk_production_clip_plans_prompt check (length(btrim(prompt_visual)) >= 5),
  camera_direction text not null default '',
  environment_lock text not null default '',
  -- Dual-provider compatibility window: strictly 4..12 seconds (KiosAPI.com 4..15s, Kiosapi.id 4..12s)
  duration_seconds integer not null
    constraint chk_production_clip_plans_duration check (duration_seconds between 4 and 12),
  continuity_mode text not null default 'reference_images'
    constraint chk_production_clip_plans_continuity_mode check (
      continuity_mode in ('reference_images', 'last_frame_i2v', 'text_only')
    ),
  continuity_from_clip_id uuid references public.production_clip_plans(id) on delete set null,
  last_frame_storage_path text,
  character_slugs text[] not null default '{}',
  reference_image_paths text[] not null default '{}',
  dialogue_cues jsonb not null default '[]'::jsonb,
  audio_direction jsonb not null default '{}'::jsonb,
  subtitle_direction jsonb not null default '{}'::jsonb,
  status text not null default 'queued'
    constraint chk_production_clip_plans_status check (
      status in ('queued', 'processing', 'retrying', 'completed', 'failed', 'needs_reconciliation')
    ),
  bound_provider text
    constraint chk_production_clip_plans_bound_provider check (
      bound_provider is null or bound_provider in ('kiosapi', 'kiosapi_id')
    ),
  video_provider_job_id uuid references public.video_provider_jobs(id) on delete set null,
  child_job_id uuid references public.production_jobs(id) on delete set null,
  video_asset_id uuid references public.video_assets(id) on delete set null,
  storage_bucket text not null default 'clips'
    constraint chk_production_clip_plans_bucket check (storage_bucket = 'clips'),
  storage_path text,
  archived_from_secondary boolean not null default false,
  estimated_cost_usd numeric(14, 6) not null default 0
    constraint chk_production_clip_plans_est_usd check (estimated_cost_usd >= 0),
  estimated_cost_idr numeric(14, 2) not null default 0
    constraint chk_production_clip_plans_est_idr check (estimated_cost_idr >= 0),
  actual_cost_usd numeric(14, 6)
    constraint chk_production_clip_plans_act_usd check (actual_cost_usd is null or actual_cost_usd >= 0),
  actual_cost_idr numeric(14, 2)
    constraint chk_production_clip_plans_act_idr check (actual_cost_idr is null or actual_cost_idr >= 0),
  attempt_count integer not null default 0
    constraint chk_production_clip_plans_attempts check (attempt_count >= 0),
  error_code text,
  error_message text,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  completed_at timestamptz,
  constraint chk_production_clip_plans_storage_path_safe check (
    storage_path is null
    or (position('..' in storage_path) = 0 and starts_with(storage_path, user_id::text || '/'))
  ),
  constraint chk_production_clip_plans_last_frame_path_safe check (
    last_frame_storage_path is null
    or (position('..' in last_frame_storage_path) = 0 and starts_with(last_frame_storage_path, user_id::text || '/'))
  ),
  constraint chk_production_clip_plans_provider_currency check (
    (bound_provider is null and actual_cost_usd is null and actual_cost_idr is null)
    or (bound_provider = 'kiosapi' and coalesce(actual_cost_idr, 0) = 0)
    or (bound_provider = 'kiosapi_id' and coalesce(actual_cost_usd, 0) = 0)
  ),
  constraint chk_production_clip_plans_completed_timestamp check (
    status <> 'completed' or completed_at is not null
  )
);

create unique index if not exists idx_production_clip_plans_run_order
  on public.production_clip_plans (production_run_id, clip_order);

create unique index if not exists idx_production_clip_plans_user_idempotency
  on public.production_clip_plans (user_id, idempotency_key);

create index if not exists idx_production_clip_plans_project_id
  on public.production_clip_plans (project_id);

create index if not exists idx_production_clip_plans_run_status
  on public.production_clip_plans (production_run_id, status, clip_order);

create index if not exists idx_production_clip_plans_video_provider_job
  on public.production_clip_plans (video_provider_job_id);

-- ============================================================================
-- 4. NEW TABLE: public.production_timelines (PERSISTENT TIMELINE EDITOR STATE)
-- ============================================================================
create table if not exists public.production_timelines (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  production_run_id uuid not null references public.production_runs(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  version integer not null default 1
    constraint chk_production_timelines_version check (version >= 1),
  fps numeric(5, 2) not null default 24.00
    constraint chk_production_timelines_fps check (fps > 0 and fps <= 60),
  total_duration_ms integer not null default 0
    constraint chk_production_timelines_duration_ms check (total_duration_ms >= 0),
  tracks_json jsonb not null default '[]'::jsonb
    constraint chk_production_timelines_tracks_array check (jsonb_typeof(tracks_json) = 'array'),
  inspector_notes text not null default '',
  updated_by_user_id uuid references public.users(id) on delete set null,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

create unique index if not exists idx_production_timelines_run_unique
  on public.production_timelines (production_run_id);

create index if not exists idx_production_timelines_project_id
  on public.production_timelines (project_id);

create index if not exists idx_production_timelines_user_updated
  on public.production_timelines (user_id, updated_at desc);

-- ============================================================================
-- 5. NEW TABLE: public.production_publishing_packages (DERIVED METADATA)
-- ============================================================================
create table if not exists public.production_publishing_packages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  production_run_id uuid not null references public.production_runs(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  language text not null default 'id'
    constraint chk_publishing_packages_language check (language in ('id', 'en')),
  video_title text not null
    constraint chk_publishing_packages_title check (length(btrim(video_title)) > 0),
  description text not null default '',
  caption text not null default '',
  hashtags text[] not null default '{}',
  thumbnail_frame_bucket text default 'clips'
    constraint chk_publishing_packages_thumb_bucket check (
      thumbnail_frame_bucket is null or thumbnail_frame_bucket in ('clips', 'exports', 'references')
    ),
  thumbnail_frame_path text,
  thumbnail_typography_json jsonb not null default '{}'::jsonb,
  tiktok_teaser_spec jsonb not null default '{}'::jsonb,
  short_form_bundle jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint chk_publishing_packages_thumb_path_safe check (
    thumbnail_frame_path is null
    or (position('..' in thumbnail_frame_path) = 0 and starts_with(thumbnail_frame_path, user_id::text || '/'))
  )
);

create unique index if not exists idx_publishing_packages_run_unique
  on public.production_publishing_packages (production_run_id);

create index if not exists idx_publishing_packages_user_id
  on public.production_publishing_packages (user_id);

create index if not exists idx_publishing_packages_project_id
  on public.production_publishing_packages (project_id);

-- ============================================================================
-- 6. ADDITIVE EXTENSIONS ON EXISTING PHASE 1–3 TABLES (ZERO DATA LOSS)
-- ============================================================================

-- 6.0 Transactional catalog-backed replacement of legacy single-column CHECK constraints.
--     In PostgreSQL, multiple CHECK constraints on the same column are evaluated with logical AND.
--     Dropping only by a hardcoded literal name (`*_check`) can miss auto-numbered (`*_check1`) or
--     renamed legacy constraints created in earlier runs, which would silently block valid new
--     values such as `kiosapi_id` or `needs_reconciliation`.
--     This block inspects `pg_catalog.pg_constraint` directly (strictly single-column `contype = 'c'`
--     matching `conkey = array[a.attnum]`) on the exact widened columns ONLY, drops them by exact
--     catalog name with an audit `RAISE NOTICE`, and leaves all unrelated & multi-column constraints
--     completely untouched. Any validation failure on the recreated constraints rolls back the
--     entire `BEGIN ... COMMIT` transaction atomically (preserving the original constraints).
do $$
declare
  v_target record;
  v_con record;
begin
  for v_target in
    select * from (
      values
        ('approvals', 'approval_type'),
        ('production_jobs', 'status'),
        ('production_jobs', 'job_type'),
        ('production_jobs', 'provider')
    ) as t(tbl_name, col_name)
  loop
    for v_con in
      select
        c.conname,
        pg_catalog.pg_get_constraintdef(c.oid) as condef
      from pg_catalog.pg_constraint c
      join pg_catalog.pg_class tbl on tbl.oid = c.conrelid
      join pg_catalog.pg_namespace ns on ns.oid = tbl.relnamespace
      join pg_catalog.pg_attribute a
        on a.attrelid = tbl.oid
       and not a.attisdropped
      where ns.nspname = 'public'
        and tbl.relname = v_target.tbl_name
        and a.attname = v_target.col_name
        and c.contype = 'c'
        and c.conkey = array[a.attnum]::pg_catalog.int2[]
    loop
      raise notice 'Phase 4 migration replacing single-column CHECK on public.%.%: % [%]',
        v_target.tbl_name, v_target.col_name, v_con.conname, v_con.condef;
      execute format(
        'alter table public.%I drop constraint %I;',
        v_target.tbl_name,
        v_con.conname
      );
    end loop;
  end loop;
end $$;

-- 6.1 public.approvals: Persistent 5-gate Stage 5 Production Approval + IDR estimate
--     Note: preserves all 3 Phase 1 `approval_type` values and does NOT modify `approvals.status`.
alter table public.approvals
  add column if not exists estimated_cost_idr numeric(14, 2),
  add column if not exists creative_approved boolean not null default false,
  add column if not exists character_design_approved boolean not null default false,
  add column if not exists voice_assignment_approved boolean not null default false,
  add column if not exists production_plan_approved boolean not null default false,
  add column if not exists cost_estimate_approved boolean not null default false,
  add column if not exists approved_by_user_id uuid references public.users(id) on delete set null;

alter table public.approvals
  drop constraint if exists approvals_approval_type_check,
  drop constraint if exists chk_approvals_approval_type,
  add constraint chk_approvals_approval_type check (
    approval_type in (
      'stage3_creative',
      'stage4_character_design',
      'stage5_voice_assignment',
      'stage5_production_plan',
      'stage5_production_start'
    )
  ),
  drop constraint if exists chk_approvals_estimated_cost_idr,
  add constraint chk_approvals_estimated_cost_idr check (
    estimated_cost_idr is null or estimated_cost_idr >= 0
  ),
  drop constraint if exists chk_approvals_stage5_all_gates,
  add constraint chk_approvals_stage5_all_gates check (
    approval_type <> 'stage5_production_start'
    or status <> 'approved'
    or (
      creative_approved = true
      and character_design_approved = true
      and voice_assignment_approved = true
      and production_plan_approved = true
      and cost_estimate_approved = true
      and decided_at is not null
    )
  );

-- 6.2 public.production_jobs: Parent/child hierarchy, worker leases, needs_reconciliation, kiosapi_id
--     Preserves ALL Phase 1 & Phase 2 values on `status`, `job_type`, and `provider`.
alter table public.production_jobs
  add column if not exists parent_job_id uuid references public.production_jobs(id) on delete set null,
  add column if not exists production_run_id uuid references public.production_runs(id) on delete set null,
  add column if not exists video_provider_job_id uuid references public.video_provider_jobs(id) on delete set null,
  add column if not exists clip_index integer,
  add column if not exists worker_id text,
  add column if not exists lease_token uuid,
  add column if not exists lease_expires_at timestamptz,
  add column if not exists heartbeat_at timestamptz;

alter table public.production_jobs
  drop constraint if exists production_jobs_status_check,
  drop constraint if exists chk_production_jobs_status,
  add constraint chk_production_jobs_status check (
    status in (
      'queued',
      'processing',
      'retrying',
      'completed',
      'failed',
      'needs_reconciliation',
      'cancelled'
    )
  ),
  drop constraint if exists production_jobs_job_type_check,
  drop constraint if exists chk_production_jobs_job_type,
  add constraint chk_production_jobs_job_type check (
    job_type in (
      'parent_production',
      'clip_video',
      'clip_archive',
      'character_image',
      'thumbnail_image',
      'voice_tts',
      'voice_audition',
      'audio_process',
      'audio_sync',
      'subtitle_generate',
      'video_assembly',
      'teaser_assembly',
      'publishing_package'
    )
  ),
  drop constraint if exists production_jobs_provider_check,
  drop constraint if exists chk_production_jobs_provider,
  add constraint chk_production_jobs_provider check (
    provider in ('sumopod', 'kiosapi', 'kiosapi_id', 'local_ffmpeg', 'cloud_ffmpeg')
  ),
  drop constraint if exists chk_production_jobs_clip_index,
  add constraint chk_production_jobs_clip_index check (
    clip_index is null or clip_index >= 1
  );

create index if not exists idx_production_jobs_parent_job_id
  on public.production_jobs (parent_job_id);

create index if not exists idx_production_jobs_run_id
  on public.production_jobs (production_run_id, clip_index);

create index if not exists idx_production_jobs_video_provider_job_id
  on public.production_jobs (video_provider_job_id);

create index if not exists idx_production_jobs_worker_queue
  on public.production_jobs (status, next_retry_at, lease_expires_at, created_at);

-- 6.3 public.video_assets: Provider source attribution, expiry archival, checksum & safe path
alter table public.video_assets
  add column if not exists source_provider text,
  add column if not exists video_provider_job_id uuid references public.video_provider_jobs(id) on delete set null,
  add column if not exists source_expires_at timestamptz,
  add column if not exists archived_at timestamptz,
  add column if not exists resolution_disclosure text not null default '',
  add column if not exists sha256_checksum text;

alter table public.video_assets
  drop constraint if exists chk_video_assets_source_provider,
  add constraint chk_video_assets_source_provider check (
    source_provider is null
    or source_provider in ('kiosapi', 'kiosapi_id', 'local_ffmpeg', 'cloud_ffmpeg')
  ),
  drop constraint if exists chk_video_assets_storage_path_safe,
  add constraint chk_video_assets_storage_path_safe check (
    position('..' in storage_path) = 0
    and starts_with(storage_path, user_id::text || '/')
  );

create index if not exists idx_video_assets_provider_job_id
  on public.video_assets (video_provider_job_id);

-- 6.4 public.audio_assets: Voice Identity Bible linkage & audio sync parameters (-14 LUFS)
alter table public.audio_assets
  add column if not exists voice_profile_id uuid references public.voice_profiles(id) on delete set null,
  add column if not exists speaker_slug text,
  add column if not exists dialogue_line_id text,
  add column if not exists offset_ms integer not null default 0,
  add column if not exists volume_gain numeric(5, 3) not null default 1.000,
  add column if not exists target_lufs numeric(5, 2) not null default -14.00;

alter table public.audio_assets
  drop constraint if exists chk_audio_assets_volume_gain,
  add constraint chk_audio_assets_volume_gain check (volume_gain >= 0 and volume_gain <= 2);

create index if not exists idx_audio_assets_voice_profile_id
  on public.audio_assets (voice_profile_id);

-- 6.5 public.subtitles: Link to production_run & ASS style metadata
alter table public.subtitles
  add column if not exists production_run_id uuid references public.production_runs(id) on delete set null,
  add column if not exists style_config jsonb not null default '{}'::jsonb,
  add column if not exists cue_count integer not null default 0;

alter table public.subtitles
  drop constraint if exists chk_subtitles_cue_count,
  add constraint chk_subtitles_cue_count check (cue_count >= 0);

create index if not exists idx_subtitles_production_run_id
  on public.subtitles (production_run_id);

-- 6.6 public.cost_records: Additive production_run_id link (preserves Phase 1–3 constraints)
alter table public.cost_records
  add column if not exists production_run_id uuid references public.production_runs(id) on delete set null;

create index if not exists idx_cost_records_production_run_id
  on public.cost_records (production_run_id);

-- 6.7 public.scripts: Explicit generation source provenance
--     IMPORTANT: Default is 'manual' (NEVER 'deepseek') so unpopulated or legacy rows are never
--     falsely labeled as live Sumopod DeepSeek AI output.
alter table public.scripts
  add column if not exists generation_source text not null default 'manual';

alter table public.scripts
  alter column generation_source set default 'manual';

do $$
declare
  v_con record;
begin
  for v_con in
    select c.conname
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_class tbl on tbl.oid = c.conrelid
    join pg_catalog.pg_namespace ns on ns.oid = tbl.relnamespace
    join pg_catalog.pg_attribute a
      on a.attrelid = tbl.oid
     and not a.attisdropped
    where ns.nspname = 'public'
      and tbl.relname = 'scripts'
      and a.attname = 'generation_source'
      and c.contype = 'c'
      and c.conkey = array[a.attnum]::pg_catalog.int2[]
  loop
    execute format('alter table public.scripts drop constraint %I;', v_con.conname);
  end loop;
end $$;

alter table public.scripts
  add constraint chk_scripts_generation_source check (
    generation_source in ('deepseek', 'draft_template', 'manual')
  );

-- 6.8 In-transaction post-replacement invariant check:
--     Guarantees ZERO duplicate/conflicting single-column CHECK constraints remain on any widened column.
do $$
declare
  v_expect record;
  v_count integer;
  v_names text;
begin
  for v_expect in
    select * from (
      values
        ('approvals', 'approval_type', 'chk_approvals_approval_type'),
        ('production_jobs', 'status', 'chk_production_jobs_status'),
        ('production_jobs', 'job_type', 'chk_production_jobs_job_type'),
        ('production_jobs', 'provider', 'chk_production_jobs_provider'),
        ('scripts', 'generation_source', 'chk_scripts_generation_source')
    ) as e(tbl_name, col_name, expected_name)
  loop
    select
      count(*)::integer,
      coalesce(string_agg(c.conname, ', ' order by c.conname), '')
    into v_count, v_names
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_class tbl on tbl.oid = c.conrelid
    join pg_catalog.pg_namespace ns on ns.oid = tbl.relnamespace
    join pg_catalog.pg_attribute a
      on a.attrelid = tbl.oid
     and not a.attisdropped
    where ns.nspname = 'public'
      and tbl.relname = v_expect.tbl_name
      and a.attname = v_expect.col_name
      and c.contype = 'c'
      and c.conkey = array[a.attnum]::pg_catalog.int2[];

    if v_count <> 1 or v_names <> v_expect.expected_name then
      raise exception 'Constraint Replacement Verification Failed on public.%.%: expected exactly [%] (count=1), found [%] (count=%).',
        v_expect.tbl_name, v_expect.col_name, v_expect.expected_name, v_names, v_count;
    end if;
  end loop;
end $$;

-- 6.9 Rerun alignment for newly strengthened constraints on Phase 4 tables
alter table public.production_runs
  drop constraint if exists chk_production_runs_clip_counts_sum,
  add constraint chk_production_runs_clip_counts_sum check (
    completed_clips + failed_clips + reconciling_clips <= total_clips
  );

alter table public.production_clip_plans
  drop constraint if exists chk_production_clip_plans_provider_currency,
  add constraint chk_production_clip_plans_provider_currency check (
    (bound_provider is null and actual_cost_usd is null and actual_cost_idr is null)
    or (bound_provider = 'kiosapi' and coalesce(actual_cost_idr, 0) = 0)
    or (bound_provider = 'kiosapi_id' and coalesce(actual_cost_usd, 0) = 0)
  );

-- ============================================================================
-- 7. INTEGRITY & UPDATED_AT TRIGGERS (SECURITY INVOKER, EMPTY search_path)
-- ============================================================================

-- 7.1 Protect ownership, idempotency, and terminal completion on production_runs
create or replace function public.protect_production_runs_integrity()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.user_id is distinct from old.user_id then
    raise exception 'Ownership Protection: user_id on production_runs cannot be changed.';
  end if;

  if new.project_id is distinct from old.project_id then
    raise exception 'Run Integrity Protection: project_id on production_runs cannot be changed.';
  end if;

  if new.idempotency_key is distinct from old.idempotency_key then
    raise exception 'Idempotency Protection: idempotency_key on production_runs cannot be changed.';
  end if;

  -- Completed runs cannot revert status/completed_at or swap an already-published final asset.
  -- (Attaching `teaser_video_asset_id` asynchronously after final video completes remains allowed.)
  if old.status = 'completed' then
    if new.status is distinct from 'completed'
      or new.completed_at is distinct from old.completed_at
    then
      raise exception 'Completed Run Protection: completed production_runs row (id=%) cannot revert status or alter completed_at.', old.id;
    end if;
    if old.final_video_asset_id is not null and new.final_video_asset_id is distinct from old.final_video_asset_id then
      raise exception 'Completed Run Protection: final_video_asset_id on completed production_runs row (id=%) cannot be altered.', old.id;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_production_runs_protect on public.production_runs;
create trigger trg_production_runs_protect
  before update on public.production_runs
  for each row execute function public.protect_production_runs_integrity();

drop trigger if exists trg_production_runs_updated_at on public.production_runs;
create trigger trg_production_runs_updated_at
  before update on public.production_runs
  for each row execute function public.set_updated_at();

-- 7.2 Protect parent-run consistency, provider binding, idempotency, and completed clip immutability
create or replace function public.protect_production_clip_plans_binding()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_run_user_id uuid;
  v_run_project_id uuid;
begin
  if tg_op = 'INSERT' then
    select r.user_id, r.project_id
    into v_run_user_id, v_run_project_id
    from public.production_runs r
    where r.id = new.production_run_id;

    if v_run_user_id is null or v_run_user_id <> new.user_id or v_run_project_id <> new.project_id then
      raise exception 'Clip Integrity Protection: production_clip_plans (run=%) must match parent production_runs user_id and project_id.', new.production_run_id;
    end if;
    return new;
  end if;

  if new.user_id is distinct from old.user_id then
    raise exception 'Ownership Protection: user_id on production_clip_plans cannot be changed.';
  end if;

  if new.production_run_id is distinct from old.production_run_id then
    raise exception 'Clip Integrity Protection: production_run_id on production_clip_plans cannot be changed.';
  end if;

  if new.project_id is distinct from old.project_id then
    raise exception 'Clip Integrity Protection: project_id on production_clip_plans cannot be changed.';
  end if;

  if new.idempotency_key is distinct from old.idempotency_key then
    raise exception 'Idempotency Protection: idempotency_key on production_clip_plans cannot be changed.';
  end if;

  -- Write-once provider binding on active clip plan (NULL -> kiosapi | kiosapi_id).
  if old.bound_provider is not null and new.bound_provider is distinct from old.bound_provider then
    raise exception 'Clip Provider Binding Protection: bound_provider on production_clip_plans (id=%) is immutable once bound (%).', old.id, old.bound_provider;
  end if;

  -- Completed clips with archived storage cannot revert status, swap assets, or rewrite actual cost.
  if old.status = 'completed' then
    if new.status is distinct from 'completed'
      or new.completed_at is distinct from old.completed_at
    then
      raise exception 'Completed Clip Protection: completed clip plan (id=%) cannot revert status or alter completed_at.', old.id;
    end if;
    if old.storage_path is not null and new.storage_path is distinct from old.storage_path then
      raise exception 'Completed Clip Protection: storage_path on completed clip plan (id=%) cannot be altered.', old.id;
    end if;
    if old.video_asset_id is not null and new.video_asset_id is distinct from old.video_asset_id then
      raise exception 'Completed Clip Protection: video_asset_id on completed clip plan (id=%) cannot be altered.', old.id;
    end if;
    if old.video_provider_job_id is not null and new.video_provider_job_id is distinct from old.video_provider_job_id then
      raise exception 'Completed Clip Protection: video_provider_job_id on completed clip plan (id=%) cannot be altered.', old.id;
    end if;
    if new.actual_cost_usd is distinct from old.actual_cost_usd
      or new.actual_cost_idr is distinct from old.actual_cost_idr
    then
      raise exception 'Completed Clip Protection: actual costs on completed clip plan (id=%) cannot be altered.', old.id;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_production_clip_plans_protect on public.production_clip_plans;
create trigger trg_production_clip_plans_protect
  before insert or update on public.production_clip_plans
  for each row execute function public.protect_production_clip_plans_binding();

drop trigger if exists trg_production_clip_plans_updated_at on public.production_clip_plans;
create trigger trg_production_clip_plans_updated_at
  before update on public.production_clip_plans
  for each row execute function public.set_updated_at();

-- 7.3 Protect ownership & parent-run project match on production_timelines & production_publishing_packages
create or replace function public.protect_phase4_child_owner()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_run_user_id uuid;
  v_run_project_id uuid;
begin
  if tg_op = 'INSERT' then
    select r.user_id, r.project_id
    into v_run_user_id, v_run_project_id
    from public.production_runs r
    where r.id = new.production_run_id;

    if v_run_user_id is null or v_run_user_id <> new.user_id or v_run_project_id <> new.project_id then
      raise exception 'Integrity Protection: child row (run=%) must match parent production_runs user_id and project_id.', new.production_run_id;
    end if;
    return new;
  end if;

  if new.user_id is distinct from old.user_id then
    raise exception 'Ownership Protection: user_id cannot be changed.';
  end if;

  if new.production_run_id is distinct from old.production_run_id then
    raise exception 'Integrity Protection: production_run_id cannot be changed.';
  end if;

  if new.project_id is distinct from old.project_id then
    raise exception 'Integrity Protection: project_id cannot be changed.';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_production_timelines_protect on public.production_timelines;
create trigger trg_production_timelines_protect
  before insert or update on public.production_timelines
  for each row execute function public.protect_phase4_child_owner();

drop trigger if exists trg_production_timelines_updated_at on public.production_timelines;
create trigger trg_production_timelines_updated_at
  before update on public.production_timelines
  for each row execute function public.set_updated_at();

drop trigger if exists trg_publishing_packages_protect on public.production_publishing_packages;
create trigger trg_publishing_packages_protect
  before insert or update on public.production_publishing_packages
  for each row execute function public.protect_phase4_child_owner();

drop trigger if exists trg_publishing_packages_updated_at on public.production_publishing_packages;
create trigger trg_publishing_packages_updated_at
  before update on public.production_publishing_packages
  for each row execute function public.set_updated_at();

-- 7.4 Protect immutable provider binding, write-once task ID, and completed-job immutability on production_jobs
create or replace function public.protect_production_jobs_integrity()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_run_user_id uuid;
  v_run_project_id uuid;
begin
  if new.production_run_id is not null and (tg_op = 'INSERT' or new.production_run_id is distinct from old.production_run_id) then
    select r.user_id, r.project_id
    into v_run_user_id, v_run_project_id
    from public.production_runs r
    where r.id = new.production_run_id;

    if v_run_user_id is null or v_run_user_id <> new.user_id or v_run_project_id <> new.project_id then
      raise exception 'Job Integrity Protection: production_jobs (run=%) must match parent production_runs user_id and project_id.', new.production_run_id;
    end if;
  end if;

  if tg_op = 'INSERT' then
    return new;
  end if;

  if new.user_id is distinct from old.user_id
    or new.project_id is distinct from old.project_id
    or new.idempotency_key is distinct from old.idempotency_key
    or new.job_type is distinct from old.job_type
    or new.provider is distinct from old.provider
  then
    raise exception 'Job Provider Binding Protection: user_id, project_id, idempotency_key, job_type, and provider on production_jobs (id=%) are immutable from creation.', old.id;
  end if;

  if old.provider_task_id is not null and new.provider_task_id is distinct from old.provider_task_id then
    raise exception 'Task ID Protection: provider_task_id on production_jobs (id=%) cannot be altered or cleared.', old.id;
  end if;

  if old.status = 'completed' then
    if new.status is distinct from 'completed'
      or new.completed_at is distinct from old.completed_at
    then
      raise exception 'Completed Job Protection: completed production_jobs row (id=%) cannot revert status or alter completed_at.', old.id;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_production_jobs_protect on public.production_jobs;
create trigger trg_production_jobs_protect
  before insert or update on public.production_jobs
  for each row execute function public.protect_production_jobs_integrity();

-- ============================================================================
-- 8. LEAST-PRIVILEGE GRANTS & STRICT SINGLE-OWNER RLS POLICIES
-- ============================================================================
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'production_runs',
    'production_clip_plans',
    'production_timelines',
    'production_publishing_packages'
  ]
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
