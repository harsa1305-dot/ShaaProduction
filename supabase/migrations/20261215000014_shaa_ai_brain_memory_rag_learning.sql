-- ============================================================================
-- SHAA PRODUCTIONS — MIGRATION 000014 (ADDITIVE, IDEMPOTENT, RLS-HARDENED)
-- SHAA AI BRAIN: ADAPTIVE PERSISTENT MEMORY, KNOWLEDGE ENGINE / RAG,
-- CONTINUOUS SELF-IMPROVEMENT AUDIT LOG & MULTI-LAYER QUALITY EVALUATIONS
-- ============================================================================
-- IMPORTANT: DO NOT EXECUTE IN SUPABASE PRODUCTION WITHOUT EXPLICIT OWNER APPROVAL.
--
-- Scope (Strictly additive, atomic, non-destructive, rerun-safe):
--   1. `public.brain_memories`              — 4-category Adaptive Persistent Memory
--      (`owner_preference`, `knowledge`, `production`, `learning`) with metadata,
--      versioning, revision history, and database-level unverified-knowledge guard.
--   2. `public.brain_knowledge_entries`     — Structured Knowledge Engine & RAG records
--      with provenance, claim_kind separation, verification_status, confidence, and
--      anti-fabrication CHECK constraint.
--   3. `public.brain_learning_experiments`  — Continuous Self-Improvement sandboxed
--      experiment log, benchmark results, promotion version, and rollback pointer.
--      CHECK strictly forbids protected owner surfaces at PostgreSQL level.
--   4. `public.brain_evaluations`           — Multi-Layer Evaluation (Layers 1–4)
--      and rendered media probe evaluation ledger.
--
-- Zero Impact on Existing Tables:
--   - ZERO INSERT, UPDATE, DELETE, ALTER, DROP, or TRUNCATE on any existing table
--     (`users`, `projects`, `voice_profiles`, `production_runs`, `video_assets`,
--     `audio_assets`, `cost_records`, `user_settings`, etc.).
--   - Security Model: `public`/`anon` ZERO privileges; `authenticated` SELECT ONLY
--     on own rows (`(select auth.uid()) = user_id`); `service_role` full server-side
--     access gated by `requireVerifiedOwnerApi()`.
-- ============================================================================

begin;

-- ============================================================================
-- 1. PREFLIGHT PREREQUISITE CHECKS (FAIL-CLOSED)
-- ============================================================================
do $$
declare
  v_tbl text;
begin
  foreach v_tbl in array array['users', 'projects', 'production_runs', 'cost_records']
  loop
    if to_regclass(format('public.%I', v_tbl)) is null then
      raise exception 'Preflight Failed: required table public.% does not exist.', v_tbl;
    end if;
  end loop;

  if to_regprocedure('public.set_updated_at()') is null then
    raise exception 'Preflight Failed: function public.set_updated_at() does not exist.';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_indexes
    where schemaname = 'public'
      and tablename = 'users'
      and indexname = 'idx_users_single_owner'
  ) then
    raise exception 'Preflight Failed: idx_users_single_owner not found on public.users.';
  end if;
end $$;

-- ============================================================================
-- 2. TABLE: public.brain_memories (ADAPTIVE PERSISTENT MEMORY — 4 CATEGORIES)
-- ============================================================================
create table if not exists public.brain_memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  category text not null,
  memory_key text not null,
  title text not null,
  content text not null,
  source text not null,
  confidence numeric(4, 3) not null default 0.800,
  verification_status text not null default 'supported',
  version integer not null default 1,
  related_project_id uuid references public.projects(id) on delete set null,
  related_entity_slug text,
  tags text[] not null default '{}',
  revision_history jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.brain_memories'::regclass
      and conname = 'uq_brain_memories_owner_cat_key'
  ) then
    alter table public.brain_memories
      add constraint uq_brain_memories_owner_cat_key
      unique (user_id, category, memory_key);
  end if;
end $$;

alter table public.brain_memories
  drop constraint if exists chk_brain_memories_category,
  add constraint chk_brain_memories_category
    check (category in ('owner_preference', 'knowledge', 'production', 'learning')),
  drop constraint if exists chk_brain_memories_source,
  add constraint chk_brain_memories_source
    check (source in ('owner_explicit', 'autonomous_research', 'production_pipeline', 'evaluation_learning')),
  drop constraint if exists chk_brain_memories_verification_status,
  add constraint chk_brain_memories_verification_status
    check (verification_status in ('owner_confirmed', 'verified', 'supported', 'disputed', 'unverified')),
  drop constraint if exists chk_brain_memories_confidence,
  add constraint chk_brain_memories_confidence
    check (confidence >= 0 and confidence <= 1),
  drop constraint if exists chk_brain_memories_version,
  add constraint chk_brain_memories_version
    check (version >= 1),
  drop constraint if exists chk_brain_memories_owner_pref_source,
  add constraint chk_brain_memories_owner_pref_source
    check (category <> 'owner_preference' or source = 'owner_explicit'),
  drop constraint if exists chk_brain_memories_knowledge_verified_guard,
  add constraint chk_brain_memories_knowledge_verified_guard
    check (
      category <> 'knowledge'
      or verification_status not in ('verified', 'owner_confirmed')
      or source = 'owner_explicit'
      or confidence >= 0.700
    ),
  drop constraint if exists chk_brain_memories_non_empty,
  add constraint chk_brain_memories_non_empty
    check (length(btrim(memory_key)) >= 1 and length(btrim(title)) >= 2 and length(btrim(content)) >= 6);

create index if not exists idx_brain_memories_user_category_updated
  on public.brain_memories (user_id, category, updated_at desc);

create index if not exists idx_brain_memories_user_project
  on public.brain_memories (user_id, related_project_id)
  where related_project_id is not null;

-- ============================================================================
-- 3. TABLE: public.brain_knowledge_entries (KNOWLEDGE ENGINE & RAG CORPUS)
-- ============================================================================
create table if not exists public.brain_knowledge_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  topic text not null,
  claim text not null,
  claim_kind text not null default 'fact',
  verification_status text not null default 'supported',
  confidence numeric(4, 3) not null default 0.750,
  sources jsonb not null default '[]'::jsonb,
  provenance jsonb not null default '{}'::jsonb,
  quality_score integer not null default 70,
  rag_indexed boolean not null default false,
  rag_category text not null default 'verified_knowledge',
  content_type text not null default 'shared',
  tags text[] not null default '{}',
  content_hash text not null,
  version integer not null default 1,
  related_project_id uuid references public.projects(id) on delete set null,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.brain_knowledge_entries'::regclass
      and conname = 'uq_brain_knowledge_owner_hash'
  ) then
    alter table public.brain_knowledge_entries
      add constraint uq_brain_knowledge_owner_hash
      unique (user_id, content_hash);
  end if;
end $$;

alter table public.brain_knowledge_entries
  drop constraint if exists chk_brain_knowledge_claim_kind,
  add constraint chk_brain_knowledge_claim_kind
    check (claim_kind in ('fact', 'interpretation', 'hypothesis', 'unverified')),
  drop constraint if exists chk_brain_knowledge_verification_status,
  add constraint chk_brain_knowledge_verification_status
    check (verification_status in ('verified', 'supported', 'disputed', 'unverified')),
  drop constraint if exists chk_brain_knowledge_confidence,
  add constraint chk_brain_knowledge_confidence
    check (confidence >= 0 and confidence <= 1),
  drop constraint if exists chk_brain_knowledge_quality_score,
  add constraint chk_brain_knowledge_quality_score
    check (quality_score between 0 and 100),
  drop constraint if exists chk_brain_knowledge_content_type,
  add constraint chk_brain_knowledge_content_type
    check (content_type in ('entertainment', 'informational', 'shared')),
  drop constraint if exists chk_brain_knowledge_unverified_separation,
  add constraint chk_brain_knowledge_unverified_separation
    check (verification_status <> 'unverified' or claim_kind <> 'fact'),
  drop constraint if exists chk_brain_knowledge_non_empty,
  add constraint chk_brain_knowledge_non_empty
    check (length(btrim(topic)) >= 2 and length(btrim(claim)) >= 8 and length(btrim(content_hash)) >= 8);

create index if not exists idx_brain_knowledge_user_status_updated
  on public.brain_knowledge_entries (user_id, verification_status, updated_at desc);

create index if not exists idx_brain_knowledge_user_rag_indexed
  on public.brain_knowledge_entries (user_id, rag_indexed, content_type)
  where rag_indexed = true;

-- ============================================================================
-- 4. TABLE: public.brain_learning_experiments (CONTINUOUS SELF-IMPROVEMENT)
-- ============================================================================
create table if not exists public.brain_learning_experiments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  experiment_id text not null,
  title text not null,
  target_surface text not null,
  status text not null,
  baseline_version integer not null default 1,
  promoted_version integer,
  rollback_target_version integer not null default 1,
  baseline_benchmark jsonb,
  candidate_benchmark jsonb,
  regression_passed boolean not null default false,
  reason text not null default '',
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.brain_learning_experiments'::regclass
      and conname = 'uq_brain_learning_experiments_owner_exp_id'
  ) then
    alter table public.brain_learning_experiments
      add constraint uq_brain_learning_experiments_owner_exp_id
      unique (user_id, experiment_id);
  end if;
end $$;

alter table public.brain_learning_experiments
  drop constraint if exists chk_brain_learning_target_surface,
  add constraint chk_brain_learning_target_surface
    check (target_surface in ('rag_knowledge', 'learning_memory', 'workflow_prompt_proposal')),
  drop constraint if exists chk_brain_learning_status,
  add constraint chk_brain_learning_status
    check (
      status in (
        'promoted',
        'rejected_protected_surface',
        'rejected_benchmark_or_regression',
        'rejected_no_valid_data',
        'rolled_back'
      )
    ),
  drop constraint if exists chk_brain_learning_versions,
  add constraint chk_brain_learning_versions
    check (
      baseline_version >= 1
      and rollback_target_version >= 1
      and (promoted_version is null or promoted_version >= baseline_version)
    );

create index if not exists idx_brain_learning_experiments_user_created
  on public.brain_learning_experiments (user_id, created_at desc);

-- ============================================================================
-- 5. TABLE: public.brain_evaluations (MULTI-LAYER QUALITY & MEDIA QC LEDGER)
-- ============================================================================
create table if not exists public.brain_evaluations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  production_run_id uuid references public.production_runs(id) on delete set null,
  brain_version text not null default 'shaa-ai-brain.v2',
  fixed_model_id text not null default 'deepseek-v4-flash',
  overall_passed boolean not null default false,
  composite_score integer not null default 0,
  layer1_deterministic jsonb not null default '{}'::jsonb,
  layer2_reasoning jsonb not null default '{}'::jsonb,
  layer3_creative jsonb not null default '{}'::jsonb,
  layer4_owner_feedback jsonb not null default '{}'::jsonb,
  final_media_evaluation jsonb,
  resource_summary jsonb,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

alter table public.brain_evaluations
  drop constraint if exists chk_brain_evaluations_score,
  add constraint chk_brain_evaluations_score
    check (composite_score between 0 and 100);

create index if not exists idx_brain_evaluations_user_project_created
  on public.brain_evaluations (user_id, project_id, created_at desc);

create index if not exists idx_brain_evaluations_user_run
  on public.brain_evaluations (user_id, production_run_id)
  where production_run_id is not null;

-- ============================================================================
-- 6. UPDATED_AT TRIGGERS
-- ============================================================================
drop trigger if exists trg_brain_memories_updated_at on public.brain_memories;
create trigger trg_brain_memories_updated_at
  before update on public.brain_memories
  for each row execute function public.set_updated_at();

drop trigger if exists trg_brain_knowledge_entries_updated_at on public.brain_knowledge_entries;
create trigger trg_brain_knowledge_entries_updated_at
  before update on public.brain_knowledge_entries
  for each row execute function public.set_updated_at();

drop trigger if exists trg_brain_learning_experiments_updated_at on public.brain_learning_experiments;
create trigger trg_brain_learning_experiments_updated_at
  before update on public.brain_learning_experiments
  for each row execute function public.set_updated_at();

drop trigger if exists trg_brain_evaluations_updated_at on public.brain_evaluations;
create trigger trg_brain_evaluations_updated_at
  before update on public.brain_evaluations
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 7. ROW-LEVEL SECURITY (ENABLE + FORCE RLS) & STRICT PRIVILEGE MODEL
-- ============================================================================
do $$
declare
  v_t text;
begin
  foreach v_t in array array[
    'brain_memories',
    'brain_knowledge_entries',
    'brain_learning_experiments',
    'brain_evaluations'
  ]
  loop
    execute format('alter table public.%I enable row level security', v_t);
    execute format('alter table public.%I force row level security', v_t);
    execute format('revoke all on table public.%I from public, anon, authenticated', v_t);
    execute format('grant select on table public.%I to authenticated', v_t);
    execute format('grant all on table public.%I to service_role', v_t);

    execute format('drop policy if exists %I on public.%I', v_t || '_owner_select', v_t);
    execute format(
      'create policy %I on public.%I for select to authenticated using ((select auth.uid()) = user_id)',
      v_t || '_owner_select',
      v_t
    );
  end loop;
end $$;

commit;
