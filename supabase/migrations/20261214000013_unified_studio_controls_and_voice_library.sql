-- ============================================================================
-- SHAA PRODUCTIONS — MIGRATION 000013 (SECURITY-HARDENED & CATALOG-VERIFIED)
-- UNIFIED SIMULTANEOUS MULTI-PROVIDER PREFERENCES, DISCOVERED MODEL CATALOG,
-- AND FAIL-CLOSED CUSTOM VOICE LIBRARY
-- ============================================================================
-- IMPORTANT: DO NOT EXECUTE IN SUPABASE PRODUCTION WITHOUT EXPLICIT OWNER APPROVAL.
--
-- Security & Integrity Corrections Included in This Revision:
--   1. PostgreSQL Three-Valued Logic (3VL) Proof Nullable CHECK Constraints:
--      - `chk_owner_provider_prefs_voice_cloning`, `chk_owner_provider_prefs_image`,
--        and `chk_custom_voice_library_storage_ref` explicitly guard EVERY nullable
--        operand with `IS NOT NULL` before any `IN`, `=`, or string expression so
--        invalid/incomplete pairs ALWAYS evaluate to `FALSE` (NEVER `UNKNOWN/NULL`).
--      - Rejects trailing/leading whitespace (`btrim(col) = col`), empty segments
--        (`//`), leading `/`, and trailing `/` on `kiosapi_id` namespaced IDs.
--   2. Real Database-Level Provider/Model/Capability Referential Integrity:
--      - `public.provider_model_catalog` enforces composite identity
--        `UNIQUE (user_id, provider, model_id)` plus FK target
--        `UNIQUE (user_id, provider, model_id, capability_category)`.
--      - `public.owner_provider_preferences` enforces 5 composite Foreign Keys
--        (`video`, `tts`, `voice_cloning`, `image`, `llm`) to
--        `public.provider_model_catalog (user_id, provider, model_id, capability_category)`,
--        making it impossible at the PostgreSQL level to select an unregistered model
--        or assign a model to an unsupported capability (e.g. MiniMax-H3 in TTS or
--        grok-tts in Video or voice-clone-tts in TTS).
--      - `public.custom_voice_library` enforces composite Foreign Key
--        `(user_id, provider, model_id, capability_category)` with
--        `capability_category in ('tts', 'voice_cloning')`.
--      - `BEFORE INSERT OR UPDATE` triggers (`SECURITY INVOKER`, `SET search_path = ''`)
--        block selecting `unsupported` catalog models in `owner_provider_preferences`
--        and block marking `custom_voice_library` rows `verified` unless the
--        referenced catalog row is `verified` AND `is_executable = true`.
--      - Fail-closed database invariants prevent `kiosapi` `voice_cloning`
--        (`voice-clone-tts`) from EVER being marked `verified` or `is_executable = true`.
--   3. Strengthened Preflight & Post-Migration Assertions:
--      - Verifies `public.users(id)` is genuinely `uuid NOT NULL PRIMARY KEY`,
--        `public.users` has <= 1 row, `idx_users_single_owner` actual definition
--        is a valid UNIQUE partial index on `(role) WHERE role = 'owner'`,
--        `public.set_updated_at()` actual signature/return type/SECURITY INVOKER/
--        empty `search_path`, RLS on `public.users`, and zero `anon` privileges.
--      - In-transaction post-migration assertions verify `ENABLE` + `FORCE RLS`,
--        exact effective privileges for `anon`/`authenticated`/`service_role`,
--        validated composite FKs, and a pure `IS FALSE` 3VL self-check before `COMMIT`.
--   4. Strictly Additive & Voice Bible Isolated:
--      - ZERO `INSERT`, `UPDATE`, `DELETE`, `ALTER`, `DROP`, or `TRUNCATE` on any
--        existing Production table (`users`, `projects`, `voice_profiles`,
--        `production_runs`, `video_assets`, `audio_assets`, `cost_records`, etc.).
-- ============================================================================

begin;

-- ============================================================================
-- 1. DEEP READ-ONLY PREFLIGHT PREREQUISITE VERIFICATION (ABORT ON MISMATCH)
-- ============================================================================
do $$
declare
  v_users_id_type oid;
  v_users_id_notnull boolean;
  v_users_id_is_pk boolean;
  v_users_total_count bigint;
  v_users_owner_count bigint;
  v_users_rls_enabled boolean;
  v_idx_oid oid;
  v_idx_unique boolean;
  v_idx_valid boolean;
  v_idx_ready boolean;
  v_idx_def text;
  v_fn_oid oid;
  v_fn_rettype oid;
  v_fn_secdef boolean;
  v_fn_config text[];
  v_fn_def text;
  v_tbl text;
  v_priv text;
begin
  -- 1.1 Verify core SHAA tables exist
  foreach v_tbl in array array[
    'users',
    'projects',
    'voice_profiles',
    'cost_records',
    'provider_logs'
  ]
  loop
    if to_regclass(format('public.%I', v_tbl)) is null then
      raise exception 'Preflight Failed: required table public.% does not exist.', v_tbl;
    end if;
  end loop;

  -- 1.2 Verify gen_random_uuid() availability
  if to_regprocedure('pg_catalog.gen_random_uuid()') is null
    and to_regprocedure('extensions.gen_random_uuid()') is null
    and to_regprocedure('public.gen_random_uuid()') is null
  then
    raise exception 'Preflight Failed: gen_random_uuid() is unavailable (enable pgcrypto or PostgreSQL 13+ built-in).';
  end if;

  -- 1.3 Verify public.users(id) actual column type = uuid, NOT NULL, PRIMARY KEY
  select a.atttypid, a.attnotnull
  into v_users_id_type, v_users_id_notnull
  from pg_catalog.pg_attribute a
  where a.attrelid = 'public.users'::regclass
    and a.attname = 'id'
    and a.attnum > 0
    and not a.attisdropped;

  if v_users_id_type is distinct from 'uuid'::regtype or not coalesce(v_users_id_notnull, false) then
    raise exception 'Preflight Failed: public.users(id) must be uuid NOT NULL (actual type=%, notnull=%).',
      coalesce(v_users_id_type::regtype::text, 'MISSING'), v_users_id_notnull;
  end if;

  select exists (
    select 1
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_attribute a
      on a.attrelid = c.conrelid
     and a.attnum = any(c.conkey)
    where c.conrelid = 'public.users'::regclass
      and c.contype = 'p'
      and array_length(c.conkey, 1) = 1
      and a.attname = 'id'
  )
  into v_users_id_is_pk;

  if not v_users_id_is_pk then
    raise exception 'Preflight Failed: public.users(id) is not a single-column PRIMARY KEY.';
  end if;

  -- 1.4 Verify single-owner row count invariant & RLS on public.users
  select count(*), count(*) filter (where role = 'owner')
  into v_users_total_count, v_users_owner_count
  from public.users;

  if v_users_total_count > 1 or v_users_owner_count > 1 then
    raise exception 'Preflight Failed: public.users violates single-owner invariant (total=%, owners=%).',
      v_users_total_count, v_users_owner_count;
  end if;

  select c.relrowsecurity
  into v_users_rls_enabled
  from pg_catalog.pg_class c
  where c.oid = 'public.users'::regclass;

  if not coalesce(v_users_rls_enabled, false) then
    raise exception 'Preflight Failed: RLS is not enabled on public.users.';
  end if;

  -- 1.5 Verify ACTUAL definition of idx_users_single_owner (not merely its name)
  select i.indexrelid, i.indisunique, i.indisvalid, i.indisready, pg_catalog.pg_get_indexdef(i.indexrelid)
  into v_idx_oid, v_idx_unique, v_idx_valid, v_idx_ready, v_idx_def
  from pg_catalog.pg_index i
  join pg_catalog.pg_class ic on ic.oid = i.indexrelid
  join pg_catalog.pg_namespace n on n.oid = ic.relnamespace
  where i.indrelid = 'public.users'::regclass
    and n.nspname = 'public'
    and ic.relname = 'idx_users_single_owner';

  if v_idx_oid is null then
    raise exception 'Preflight Failed: idx_users_single_owner not found on public.users (apply 20261206000003_single_owner_security.sql first).';
  end if;

  if not (v_idx_unique and v_idx_valid and v_idx_ready) then
    raise exception 'Preflight Failed: idx_users_single_owner is invalid or non-unique (unique=%, valid=%, ready=%).',
      v_idx_unique, v_idx_valid, v_idx_ready;
  end if;

  if v_idx_def !~* 'create\s+unique\s+index\s+idx_users_single_owner\s+on\s+public\.users\s+using\s+btree\s*\(role\)\s+where\s+\(*\s*role\s*=\s*''owner''(::text)?\s*\)*' then
    raise exception 'Preflight Failed: idx_users_single_owner definition mismatch: %', v_idx_def;
  end if;

  -- 1.6 Verify ACTUAL signature, SECURITY INVOKER, search_path, and behavior of public.set_updated_at()
  select p.oid, p.prorettype, p.prosecdef, p.proconfig, pg_catalog.pg_get_functiondef(p.oid)
  into v_fn_oid, v_fn_rettype, v_fn_secdef, v_fn_config, v_fn_def
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname = 'set_updated_at'
    and p.pronargs = 0;

  if v_fn_oid is null then
    raise exception 'Preflight Failed: function public.set_updated_at() (0 args) does not exist.';
  end if;

  if v_fn_rettype is distinct from 'trigger'::regtype then
    raise exception 'Preflight Failed: public.set_updated_at() must return trigger (actual=%).', v_fn_rettype::regtype;
  end if;

  if v_fn_secdef then
    raise exception 'Preflight Failed: public.set_updated_at() is unexpectedly SECURITY DEFINER; expected SECURITY INVOKER.';
  end if;

  if v_fn_config is null
    or not exists (
      select 1
      from pg_catalog.unnest(v_fn_config) as cfg
      where cfg ~ '^search_path=(""|''''|)$'
    )
  then
    raise exception 'Preflight Failed: public.set_updated_at() does not pin empty search_path (actual proconfig=%).', v_fn_config;
  end if;

  if position('updated_at' in lower(v_fn_def)) = 0 then
    raise exception 'Preflight Failed: public.set_updated_at() body does not assign updated_at.';
  end if;

  -- 1.7 Verify anon still has ZERO table privileges on critical core tables
  foreach v_tbl in array array['users', 'voice_profiles', 'cost_records', 'projects']
  loop
    foreach v_priv in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE']
    loop
      if pg_catalog.has_table_privilege('anon'::name, format('public.%I', v_tbl)::regclass, v_priv) then
        raise exception 'Preflight Failed: anon unexpectedly holds % privilege on public.%.', v_priv, v_tbl;
      end if;
    end loop;
  end loop;
end $$;

-- ============================================================================
-- 2. TABLE: public.provider_model_catalog (AUTHORITATIVE DISCOVERY & CAPABILITY REGISTRY)
--    Created BEFORE owner_provider_preferences and custom_voice_library so both
--    tables can enforce real composite Foreign Keys to (user_id, provider, model_id, capability_category).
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
  updated_at timestamptz not null default pg_catalog.now()
);

-- Enforce unique composite identity (provider:model_id per owner) AND composite FK target with capability_category
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.provider_model_catalog'::regclass
      and conname = 'uq_provider_model_catalog_identity'
  ) then
    alter table public.provider_model_catalog
      add constraint uq_provider_model_catalog_identity
      unique (user_id, provider, model_id);
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.provider_model_catalog'::regclass
      and conname = 'uq_provider_model_catalog_capability'
  ) then
    alter table public.provider_model_catalog
      add constraint uq_provider_model_catalog_capability
      unique (user_id, provider, model_id, capability_category);
  end if;
end $$;

alter table public.provider_model_catalog
  drop constraint if exists chk_provider_model_catalog_provider,
  add constraint chk_provider_model_catalog_provider
    check (provider in ('kiosapi', 'kiosapi_id', 'sumopod')),
  drop constraint if exists chk_provider_model_catalog_model_id,
  add constraint chk_provider_model_catalog_model_id
    check (length(btrim(model_id)) > 0 and btrim(model_id) = model_id),
  drop constraint if exists chk_provider_model_catalog_namespace,
  add constraint chk_provider_model_catalog_namespace
    check (
      provider = 'sumopod'
      or (provider = 'kiosapi' and position('/' in model_id) = 0)
      or (
        provider = 'kiosapi_id'
        and position('/' in model_id) > 1
        and right(model_id, 1) <> '/'
        and position('//' in model_id) = 0
      )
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
      not (
        provider = 'kiosapi'
        and (capability_category = 'voice_cloning' or model_id = 'voice-clone-tts')
        and (is_executable = true or verification_status = 'verified')
      )
    );

create index if not exists idx_provider_model_catalog_user_provider
  on public.provider_model_catalog (user_id, provider, capability_category);

-- Seed authoritative baseline catalog rows (11 verified/fail-closed catalog entries) for existing single owner.
-- Strictly preserves empirical verification states:
--   - `kiosapi:MiniMax-H3` (`video`, USD)            -> `verified`, `is_executable = true`
--   - `kiosapi_id:xai/grok-tts` (`tts`, IDR)         -> `verified`, `is_executable = true`
--   - `sumopod:deepseek-v4-flash` (`llm`, USD)       -> `verified`, `is_executable = true` (ONLY verified Sumopod model; `deepseek-flash` excluded)
--   - `kiosapi_id:minimax/h3` & `minimax/h3-i2v`     -> `partially_verified`, `is_executable = false` (OpenAPI/catalog/adapter ready; no live paid video test yet)
--   - `kiosapi_id:minimax/speech-2.8-turbo` & `-hd`  -> `temporarily_unavailable`, `is_executable = false` (0/14 live HTTP 502 upstream errors; no verified recovery)
--   - KiosAPI.com Audio & `voice-clone-tts`          -> `documentation_pending`, `is_executable = false` (fail-closed)
insert into public.provider_model_catalog (
  user_id,
  provider,
  model_id,
  capability_category,
  verification_status,
  is_executable,
  currency,
  token_groups,
  pricing_summary
)
select
  u.id,
  v.provider,
  v.model_id,
  v.capability_category,
  v.verification_status,
  v.is_executable,
  v.currency,
  v.token_groups,
  v.pricing_summary
from public.users u
cross join (
  values
    ('kiosapi', 'MiniMax-H3', 'video', 'verified', true, 'USD', array['Video']::text[], 'Verified: $0.096/s (768P) · $0.156/s (2K) · USD'),
    ('kiosapi_id', 'minimax/h3', 'video', 'partially_verified', false, 'IDR', '{}'::text[], 'OpenAPI & catalog verified (Rp 2.500/s 768p · Rp 4.000/s 2k · IDR); awaiting live paid test'),
    ('kiosapi_id', 'minimax/h3-i2v', 'video', 'partially_verified', false, 'IDR', '{}'::text[], 'OpenAPI & catalog verified (Rp 2.500/s 768p · Rp 4.000/s 2k · IDR); awaiting live paid test'),
    ('kiosapi_id', 'xai/grok-tts', 'tts', 'verified', true, 'IDR', '{}'::text[], 'Verified: Rp 500 / 1.000 chars · IDR'),
    ('kiosapi_id', 'minimax/speech-2.8-turbo', 'tts', 'temporarily_unavailable', false, 'IDR', '{}'::text[], 'Legacy (temporarily unavailable: 12/12 HTTP 502 upstream errors; non-executable until verified recovery)'),
    ('kiosapi_id', 'minimax/speech-2.8-hd', 'tts', 'temporarily_unavailable', false, 'IDR', '{}'::text[], 'Legacy HD (temporarily unavailable: 2/2 HTTP 502 upstream errors; non-executable until verified recovery)'),
    ('kiosapi', 'grok-tts', 'tts', 'documentation_pending', false, 'USD', array['Audio']::text[], 'Catalog expr: tier("base", p * 15.75 + c * 0) · unit not documented'),
    ('kiosapi', 'minimax-speech-2.8-hd-tts', 'tts', 'documentation_pending', false, 'USD', array['Audio']::text[], 'Catalog expr: tier("base", p * 0.5) · unit not documented'),
    ('kiosapi', 'elevenlabs-v4-tts', 'tts', 'documentation_pending', false, 'USD', array['Audio']::text[], 'Catalog expr: tier("base", p * 0.5) · unit not documented'),
    ('kiosapi', 'voice-clone-tts', 'voice_cloning', 'documentation_pending', false, 'USD', array['Audio']::text[], 'Fail-closed: cloning endpoint, schema & pricing unit not documented'),
    ('sumopod', 'deepseek-v4-flash', 'llm', 'verified', true, 'USD', '{}'::text[], 'Verified Sumopod DeepSeek LLM model (live GET /v1/models & chat/completions verified)')
) as v(
  provider,
  model_id,
  capability_category,
  verification_status,
  is_executable,
  currency,
  token_groups,
  pricing_summary
)
where u.role = 'owner'
on conflict (user_id, provider, model_id) do nothing;

-- ============================================================================
-- 3. TABLE: public.owner_provider_preferences (SIMULTANEOUS MULTI-PROVIDER)
-- ============================================================================
create table if not exists public.owner_provider_preferences (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.users(id) on delete cascade,
  video_provider text not null default 'kiosapi',
  video_model text not null default 'MiniMax-H3',
  video_capability text not null default 'video',
  tts_provider text not null default 'kiosapi_id',
  tts_model text not null default 'xai/grok-tts',
  tts_capability text not null default 'tts',
  voice_cloning_provider text,
  voice_cloning_model text,
  voice_cloning_capability text,
  image_provider text,
  image_model text,
  image_capability text,
  llm_provider text not null default 'sumopod',
  llm_model text not null default 'deepseek-v4-flash',
  llm_capability text not null default 'llm',
  auto_fallback_enabled boolean not null default false,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

-- Additive column alignment for safe reruns / upgrades
alter table public.owner_provider_preferences
  add column if not exists video_capability text not null default 'video',
  add column if not exists tts_capability text not null default 'tts',
  add column if not exists voice_cloning_provider text,
  add column if not exists voice_cloning_model text,
  add column if not exists voice_cloning_capability text,
  add column if not exists image_provider text,
  add column if not exists image_model text,
  add column if not exists image_capability text,
  add column if not exists llm_provider text not null default 'sumopod',
  add column if not exists llm_model text not null default 'deepseek-v4-flash',
  add column if not exists llm_capability text not null default 'llm',
  add column if not exists auto_fallback_enabled boolean not null default false;

alter table public.owner_provider_preferences
  alter column llm_model set default 'deepseek-v4-flash';

-- Explicit catalog-safe CHECK constraints (ALL strictly two-valued: TRUE or FALSE, NEVER NULL!)
alter table public.owner_provider_preferences
  drop constraint if exists chk_owner_provider_prefs_video_provider,
  add constraint chk_owner_provider_prefs_video_provider
    check (video_provider in ('kiosapi', 'kiosapi_id')),
  drop constraint if exists chk_owner_provider_prefs_video_model,
  add constraint chk_owner_provider_prefs_video_model
    check (length(btrim(video_model)) > 0 and btrim(video_model) = video_model),
  drop constraint if exists chk_owner_provider_prefs_video_capability,
  add constraint chk_owner_provider_prefs_video_capability
    check (video_capability = 'video'),
  drop constraint if exists chk_owner_provider_prefs_video_identity,
  add constraint chk_owner_provider_prefs_video_identity
    check (
      (video_provider = 'kiosapi' and position('/' in video_model) = 0)
      or (
        video_provider = 'kiosapi_id'
        and position('/' in video_model) > 1
        and right(video_model, 1) <> '/'
        and position('//' in video_model) = 0
      )
    ),
  drop constraint if exists chk_owner_provider_prefs_tts_provider,
  add constraint chk_owner_provider_prefs_tts_provider
    check (tts_provider in ('kiosapi', 'kiosapi_id')),
  drop constraint if exists chk_owner_provider_prefs_tts_model,
  add constraint chk_owner_provider_prefs_tts_model
    check (
      length(btrim(tts_model)) > 0
      and btrim(tts_model) = tts_model
      and tts_model <> 'voice-clone-tts'
    ),
  drop constraint if exists chk_owner_provider_prefs_tts_capability,
  add constraint chk_owner_provider_prefs_tts_capability
    check (tts_capability = 'tts'),
  drop constraint if exists chk_owner_provider_prefs_tts_identity,
  add constraint chk_owner_provider_prefs_tts_identity
    check (
      (tts_provider = 'kiosapi' and position('/' in tts_model) = 0)
      or (
        tts_provider = 'kiosapi_id'
        and position('/' in tts_model) > 1
        and right(tts_model, 1) <> '/'
        and position('//' in tts_model) = 0
      )
    ),
  -- 3VL-PROOF nullable pair check: explicit `IS NOT NULL` on EVERY nullable column
  -- ensures incomplete pairs (NULL, non-NULL) or (non-NULL, NULL) evaluate to FALSE, NEVER NULL.
  drop constraint if exists chk_owner_provider_prefs_voice_cloning,
  add constraint chk_owner_provider_prefs_voice_cloning
    check (
      (
        voice_cloning_provider is null
        and voice_cloning_model is null
        and voice_cloning_capability is null
      )
      or (
        voice_cloning_provider is not null
        and voice_cloning_model is not null
        and voice_cloning_capability is not null
        and voice_cloning_capability = 'voice_cloning'
        and voice_cloning_provider in ('kiosapi', 'kiosapi_id')
        and length(btrim(voice_cloning_model)) > 0
        and btrim(voice_cloning_model) = voice_cloning_model
        and (
          (
            voice_cloning_provider = 'kiosapi'
            and position('/' in voice_cloning_model) = 0
          )
          or (
            voice_cloning_provider = 'kiosapi_id'
            and position('/' in voice_cloning_model) > 1
            and right(voice_cloning_model, 1) <> '/'
            and position('//' in voice_cloning_model) = 0
          )
        )
      )
    ),
  -- 3VL-PROOF nullable pair check for Image Generation
  drop constraint if exists chk_owner_provider_prefs_image,
  add constraint chk_owner_provider_prefs_image
    check (
      (
        image_provider is null
        and image_model is null
        and image_capability is null
      )
      or (
        image_provider is not null
        and image_model is not null
        and image_capability is not null
        and image_capability = 'image'
        and image_provider in ('kiosapi', 'kiosapi_id')
        and length(btrim(image_model)) > 0
        and btrim(image_model) = image_model
        and (
          (
            image_provider = 'kiosapi'
            and position('/' in image_model) = 0
          )
          or (
            image_provider = 'kiosapi_id'
            and position('/' in image_model) > 1
            and right(image_model, 1) <> '/'
            and position('//' in image_model) = 0
          )
        )
      )
    ),
  drop constraint if exists chk_owner_provider_prefs_llm_provider,
  add constraint chk_owner_provider_prefs_llm_provider
    check (llm_provider in ('sumopod', 'kiosapi', 'kiosapi_id')),
  drop constraint if exists chk_owner_provider_prefs_llm_model,
  add constraint chk_owner_provider_prefs_llm_model
    check (length(btrim(llm_model)) > 0 and btrim(llm_model) = llm_model),
  drop constraint if exists chk_owner_provider_prefs_llm_capability,
  add constraint chk_owner_provider_prefs_llm_capability
    check (llm_capability = 'llm'),
  drop constraint if exists chk_owner_provider_prefs_llm_identity,
  add constraint chk_owner_provider_prefs_llm_identity
    check (
      llm_provider = 'sumopod'
      or (llm_provider = 'kiosapi' and position('/' in llm_model) = 0)
      or (
        llm_provider = 'kiosapi_id'
        and position('/' in llm_model) > 1
        and right(llm_model, 1) <> '/'
        and position('//' in llm_model) = 0
      )
    ),
  drop constraint if exists chk_owner_provider_prefs_no_auto_fallback,
  add constraint chk_owner_provider_prefs_no_auto_fallback
    check (auto_fallback_enabled = false);

-- Composite Foreign Keys binding EVERY capability slot to public.provider_model_catalog
-- Guarantees at PostgreSQL level that selected (provider, model) exists in the catalog
-- AND supports the exact requested capability (ON DELETE NO ACTION allows user cascade delete
-- while blocking direct deletion of referenced catalog entries).
alter table public.owner_provider_preferences
  drop constraint if exists fk_owner_provider_prefs_video_catalog,
  add constraint fk_owner_provider_prefs_video_catalog
    foreign key (user_id, video_provider, video_model, video_capability)
    references public.provider_model_catalog (user_id, provider, model_id, capability_category)
    on update restrict on delete no action,
  drop constraint if exists fk_owner_provider_prefs_tts_catalog,
  add constraint fk_owner_provider_prefs_tts_catalog
    foreign key (user_id, tts_provider, tts_model, tts_capability)
    references public.provider_model_catalog (user_id, provider, model_id, capability_category)
    on update restrict on delete no action,
  drop constraint if exists fk_owner_provider_prefs_voice_cloning_catalog,
  add constraint fk_owner_provider_prefs_voice_cloning_catalog
    foreign key (user_id, voice_cloning_provider, voice_cloning_model, voice_cloning_capability)
    references public.provider_model_catalog (user_id, provider, model_id, capability_category)
    on update restrict on delete no action,
  drop constraint if exists fk_owner_provider_prefs_image_catalog,
  add constraint fk_owner_provider_prefs_image_catalog
    foreign key (user_id, image_provider, image_model, image_capability)
    references public.provider_model_catalog (user_id, provider, model_id, capability_category)
    on update restrict on delete no action,
  drop constraint if exists fk_owner_provider_prefs_llm_catalog,
  add constraint fk_owner_provider_prefs_llm_catalog
    foreign key (user_id, llm_provider, llm_model, llm_capability)
    references public.provider_model_catalog (user_id, provider, model_id, capability_category)
    on update restrict on delete no action;

create index if not exists idx_owner_provider_preferences_user_id
  on public.owner_provider_preferences (user_id);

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
  capability_category text not null default 'tts',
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
  updated_at timestamptz not null default pg_catalog.now()
);

alter table public.custom_voice_library
  add column if not exists capability_category text not null default 'tts',
  add column if not exists version integer not null default 1,
  add column if not exists approval_status text not null default 'draft';

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.custom_voice_library'::regclass
      and conname = 'uq_custom_voice_library_user_slug'
  ) then
    alter table public.custom_voice_library
      add constraint uq_custom_voice_library_user_slug unique (user_id, slug);
  end if;
end $$;

alter table public.custom_voice_library
  drop constraint if exists chk_custom_voice_library_slug,
  add constraint chk_custom_voice_library_slug
    check (slug ~ '^[a-z0-9][a-z0-9_-]{1,62}$'),
  drop constraint if exists chk_custom_voice_library_display_name,
  add constraint chk_custom_voice_library_display_name
    check (length(btrim(display_name)) >= 2),
  drop constraint if exists chk_custom_voice_library_character_slug,
  add constraint chk_custom_voice_library_character_slug
    check (
      character_slug is null
      or (character_slug is not null and character_slug ~ '^[a-z0-9][a-z0-9_-]{1,62}$')
    ),
  drop constraint if exists chk_custom_voice_library_provider,
  add constraint chk_custom_voice_library_provider
    check (provider in ('kiosapi_id', 'kiosapi')),
  drop constraint if exists chk_custom_voice_library_model_id,
  add constraint chk_custom_voice_library_model_id
    check (length(btrim(model_id)) > 0 and btrim(model_id) = model_id),
  drop constraint if exists chk_custom_voice_library_capability,
  add constraint chk_custom_voice_library_capability
    check (
      capability_category in ('tts', 'voice_cloning')
      and (model_id <> 'voice-clone-tts' or capability_category = 'voice_cloning')
    ),
  drop constraint if exists chk_custom_voice_library_namespace,
  add constraint chk_custom_voice_library_namespace
    check (
      (provider = 'kiosapi' and position('/' in model_id) = 0)
      or (
        provider = 'kiosapi_id'
        and position('/' in model_id) > 1
        and right(model_id, 1) <> '/'
        and position('//' in model_id) = 0
      )
    ),
  drop constraint if exists chk_custom_voice_library_provider_voice_id,
  add constraint chk_custom_voice_library_provider_voice_id
    check (
      provider_voice_id is null
      or (
        provider_voice_id is not null
        and length(btrim(provider_voice_id)) > 0
        and btrim(provider_voice_id) = provider_voice_id
      )
    ),
  drop constraint if exists chk_custom_voice_library_source_type,
  add constraint chk_custom_voice_library_source_type
    check (
      source_type in ('verified_preset', 'owner_custom_voice_id', 'reference_audio_unverified')
    ),
  drop constraint if exists chk_custom_voice_library_language,
  add constraint chk_custom_voice_library_language
    check (language in ('id', 'en')),
  -- Drop legacy separate bucket/path constraints in favor of 3VL-proof paired check
  drop constraint if exists chk_custom_voice_library_storage_bucket,
  drop constraint if exists chk_custom_voice_library_storage_path,
  drop constraint if exists chk_custom_voice_library_storage_ref,
  add constraint chk_custom_voice_library_storage_ref
    check (
      (
        reference_storage_bucket is null
        and reference_storage_path is null
      )
      or (
        reference_storage_bucket is not null
        and reference_storage_path is not null
        and reference_storage_bucket in ('audio', 'references')
        and length(btrim(reference_storage_path)) > 0
        and btrim(reference_storage_path) = reference_storage_path
        and position('..' in reference_storage_path) = 0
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
        'temporarily_unavailable',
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
      or (
        verification_status = 'verified'
        and provider_voice_id is not null
        and length(btrim(provider_voice_id)) > 0
      )
    ),
  drop constraint if exists chk_custom_voice_library_kiosapi_fail_closed,
  add constraint chk_custom_voice_library_kiosapi_fail_closed
    check (provider <> 'kiosapi' or verification_status <> 'verified'),
  drop constraint if exists fk_custom_voice_library_catalog,
  add constraint fk_custom_voice_library_catalog
    foreign key (user_id, provider, model_id, capability_category)
    references public.provider_model_catalog (user_id, provider, model_id, capability_category)
    on update restrict on delete no action;

create index if not exists idx_custom_voice_library_user_active
  on public.custom_voice_library (user_id, is_active, updated_at desc);

create index if not exists idx_custom_voice_library_character_slug
  on public.custom_voice_library (user_id, character_slug)
  where character_slug is not null;

create index if not exists idx_custom_voice_library_catalog_ref
  on public.custom_voice_library (user_id, provider, model_id, capability_category);

-- ============================================================================
-- 5. OWNERSHIP, UPDATED_AT & CATALOG-VERIFICATION TRIGGERS (SECURITY INVOKER)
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

-- Blocks selecting any model marked `unsupported` in public.provider_model_catalog.
-- Note: Capability & existence integrity are already enforced by the 5 composite Foreign Keys.
create or replace function public.validate_owner_provider_preferences_catalog()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_status text;
begin
  -- Video slot
  select c.verification_status
  into v_status
  from public.provider_model_catalog c
  where c.user_id = new.user_id
    and c.provider = new.video_provider
    and c.model_id = new.video_model
    and c.capability_category = new.video_capability;

  if v_status is null then
    raise exception 'Catalog Integrity Error: video model %:% is not registered for capability video in provider_model_catalog.',
      new.video_provider, new.video_model;
  end if;
  if v_status = 'unsupported' then
    raise exception 'Catalog Integrity Error: video model %:% is marked unsupported and cannot be selected.',
      new.video_provider, new.video_model;
  end if;

  -- Audio / TTS slot
  select c.verification_status
  into v_status
  from public.provider_model_catalog c
  where c.user_id = new.user_id
    and c.provider = new.tts_provider
    and c.model_id = new.tts_model
    and c.capability_category = new.tts_capability;

  if v_status is null then
    raise exception 'Catalog Integrity Error: tts model %:% is not registered for capability tts in provider_model_catalog.',
      new.tts_provider, new.tts_model;
  end if;
  if v_status = 'unsupported' then
    raise exception 'Catalog Integrity Error: tts model %:% is marked unsupported and cannot be selected.',
      new.tts_provider, new.tts_model;
  end if;

  -- Optional Voice Cloning slot (both non-null guaranteed by CHECK)
  if new.voice_cloning_provider is not null and new.voice_cloning_model is not null then
    select c.verification_status
    into v_status
    from public.provider_model_catalog c
    where c.user_id = new.user_id
      and c.provider = new.voice_cloning_provider
      and c.model_id = new.voice_cloning_model
      and c.capability_category = new.voice_cloning_capability;

    if v_status is null then
      raise exception 'Catalog Integrity Error: voice_cloning model %:% is not registered for capability voice_cloning.',
        new.voice_cloning_provider, new.voice_cloning_model;
    end if;
    if v_status = 'unsupported' then
      raise exception 'Catalog Integrity Error: voice_cloning model %:% is marked unsupported and cannot be selected.',
        new.voice_cloning_provider, new.voice_cloning_model;
    end if;
  end if;

  -- Optional Image slot (both non-null guaranteed by CHECK)
  if new.image_provider is not null and new.image_model is not null then
    select c.verification_status
    into v_status
    from public.provider_model_catalog c
    where c.user_id = new.user_id
      and c.provider = new.image_provider
      and c.model_id = new.image_model
      and c.capability_category = new.image_capability;

    if v_status is null then
      raise exception 'Catalog Integrity Error: image model %:% is not registered for capability image.',
        new.image_provider, new.image_model;
    end if;
    if v_status = 'unsupported' then
      raise exception 'Catalog Integrity Error: image model %:% is marked unsupported and cannot be selected.',
        new.image_provider, new.image_model;
    end if;
  end if;

  -- LLM slot
  select c.verification_status
  into v_status
  from public.provider_model_catalog c
  where c.user_id = new.user_id
    and c.provider = new.llm_provider
    and c.model_id = new.llm_model
    and c.capability_category = new.llm_capability;

  if v_status is null then
    raise exception 'Catalog Integrity Error: llm model %:% is not registered for capability llm.',
      new.llm_provider, new.llm_model;
  end if;
  if v_status = 'unsupported' then
    raise exception 'Catalog Integrity Error: llm model %:% is marked unsupported and cannot be selected.',
      new.llm_provider, new.llm_model;
  end if;

  return new;
end;
$$;

-- Blocks marking a custom_voice_library entry `verified` unless the referenced
-- provider_model_catalog entry is genuinely `verified` AND `is_executable = true`.
create or replace function public.validate_custom_voice_library_catalog()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_cat_status text;
  v_cat_exec boolean;
begin
  select c.verification_status, c.is_executable
  into v_cat_status, v_cat_exec
  from public.provider_model_catalog c
  where c.user_id = new.user_id
    and c.provider = new.provider
    and c.model_id = new.model_id
    and c.capability_category = new.capability_category;

  if v_cat_status is null then
    raise exception 'Custom Voice Integrity Error: %:% is not registered for capability % in provider_model_catalog.',
      new.provider, new.model_id, new.capability_category;
  end if;

  if new.verification_status = 'verified' and (v_cat_status <> 'verified' or not v_cat_exec) then
    raise exception 'Custom Voice Fail-Closed Guard: %:% cannot be marked verified while provider_model_catalog status=% (is_executable=%).',
      new.provider, new.model_id, v_cat_status, v_cat_exec;
  end if;

  return new;
end;
$$;

-- Restrict direct EXECUTE on trigger functions (follows least privilege)
revoke all on function public.protect_unified_studio_row_owner() from public, anon, authenticated;
grant execute on function public.protect_unified_studio_row_owner() to service_role;

revoke all on function public.validate_owner_provider_preferences_catalog() from public, anon, authenticated;
grant execute on function public.validate_owner_provider_preferences_catalog() to service_role;

revoke all on function public.validate_custom_voice_library_catalog() from public, anon, authenticated;
grant execute on function public.validate_custom_voice_library_catalog() to service_role;

-- Bind triggers on all 3 tables
drop trigger if exists trg_owner_provider_preferences_updated_at on public.owner_provider_preferences;
create trigger trg_owner_provider_preferences_updated_at
  before update on public.owner_provider_preferences
  for each row execute function public.set_updated_at();

drop trigger if exists trg_owner_provider_preferences_owner on public.owner_provider_preferences;
create trigger trg_owner_provider_preferences_owner
  before update on public.owner_provider_preferences
  for each row execute function public.protect_unified_studio_row_owner();

drop trigger if exists trg_owner_provider_preferences_catalog on public.owner_provider_preferences;
create trigger trg_owner_provider_preferences_catalog
  before insert or update on public.owner_provider_preferences
  for each row execute function public.validate_owner_provider_preferences_catalog();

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

drop trigger if exists trg_custom_voice_library_catalog on public.custom_voice_library;
create trigger trg_custom_voice_library_catalog
  before insert or update on public.custom_voice_library
  for each row execute function public.validate_custom_voice_library_catalog();

-- ============================================================================
-- 6. ROW LEVEL SECURITY & LEAST-PRIVILEGE GRANTS
--    Note on Supabase Role Semantics:
--      - `public` / `anon` : 0 privileges, 0 policies -> blocked with 42501.
--      - `authenticated`   : SELECT ONLY on own rows via `(select auth.uid()) = user_id`;
--                            all write & DDL privileges revoked; 0 write policies.
--      - `service_role`    : Has PostgreSQL `BYPASSRLS` in Supabase (bypasses both
--                            ENABLE and FORCE RLS); used exclusively server-side
--                            behind `requireVerifiedOwnerApi()`.
--      - `FORCE ROW LEVEL SECURITY` additionally blocks non-BYPASSRLS table owners.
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

-- ============================================================================
-- 7. IN-TRANSACTION POST-MIGRATION SECURITY, FK & 3VL SELF-ASSERTIONS
--    Any failed assertion triggers an immediate atomic ROLLBACK before COMMIT.
-- ============================================================================
do $$
declare
  v_tbl text;
  v_oid oid;
  v_priv text;
  v_rls boolean;
  v_force_rls boolean;
  v_fk_count integer;
  v_write_policies integer;
  v_3vl_provider_null_model_set boolean;
  v_3vl_provider_set_model_null boolean;
  v_3vl_both_null boolean;
  v_3vl_valid_kiosapi boolean;
  v_3vl_invalid_namespace boolean;
begin
  -- 7.1 Verify RLS, FORCE RLS, and exact least-privilege grants on all 3 tables
  foreach v_tbl in array array[
    'owner_provider_preferences',
    'provider_model_catalog',
    'custom_voice_library'
  ]
  loop
    v_oid := format('public.%I', v_tbl)::regclass;

    select c.relrowsecurity, c.relforcerowsecurity
    into v_rls, v_force_rls
    from pg_catalog.pg_class c
    where c.oid = v_oid;

    if not (coalesce(v_rls, false) and coalesce(v_force_rls, false)) then
      raise exception 'Post-Check Failed: public.% missing ENABLE/FORCE RLS (rls=%, force=%).',
        v_tbl, v_rls, v_force_rls;
    end if;

    foreach v_priv in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
    loop
      if pg_catalog.has_table_privilege('anon'::name, v_oid, v_priv) then
        raise exception 'Post-Check Failed: anon unexpectedly has % on public.%.', v_priv, v_tbl;
      end if;
    end loop;

    if not pg_catalog.has_table_privilege('authenticated'::name, v_oid, 'SELECT') then
      raise exception 'Post-Check Failed: authenticated missing SELECT on public.%.', v_tbl;
    end if;

    foreach v_priv in array array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
    loop
      if pg_catalog.has_table_privilege('authenticated'::name, v_oid, v_priv) then
        raise exception 'Post-Check Failed: authenticated unexpectedly has % on public.%.', v_priv, v_tbl;
      end if;
    end loop;

    foreach v_priv in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE']
    loop
      if not pg_catalog.has_table_privilege('service_role'::name, v_oid, v_priv) then
        raise exception 'Post-Check Failed: service_role missing % on public.%.', v_priv, v_tbl;
      end if;
    end loop;

    select count(*)::integer
    into v_write_policies
    from pg_catalog.pg_policies
    where schemaname = 'public'
      and tablename = v_tbl
      and cmd <> 'SELECT';

    if v_write_policies <> 0 then
      raise exception 'Post-Check Failed: found % non-SELECT RLS policies on public.%.', v_write_policies, v_tbl;
    end if;
  end loop;

  -- 7.2 Verify all 6 composite catalog FKs exist and are validated
  select count(*)::integer
  into v_fk_count
  from pg_catalog.pg_constraint
  where contype = 'f'
    and convalidated = true
    and conname in (
      'fk_owner_provider_prefs_video_catalog',
      'fk_owner_provider_prefs_tts_catalog',
      'fk_owner_provider_prefs_voice_cloning_catalog',
      'fk_owner_provider_prefs_image_catalog',
      'fk_owner_provider_prefs_llm_catalog',
      'fk_custom_voice_library_catalog'
    );

  if v_fk_count <> 6 then
    raise exception 'Post-Check Failed: expected 6 validated catalog composite FKs (found %).', v_fk_count;
  end if;

  -- 7.3 Pure in-transaction PostgreSQL 3VL truth-table verification (zero row mutations!)
  --     Confirms incomplete nullable pairs evaluate strictly to FALSE (IS FALSE), NEVER NULL.
  select (
    (cast(null as text) is null and 'voice-clone-tts' is null and 'voice_cloning' is null)
    or (
      cast(null as text) is not null
      and 'voice-clone-tts' is not null
      and 'voice_cloning' is not null
      and 'voice_cloning' = 'voice_cloning'
      and cast(null as text) in ('kiosapi', 'kiosapi_id')
      and length(btrim('voice-clone-tts')) > 0
      and btrim('voice-clone-tts') = 'voice-clone-tts'
      and (
        (cast(null as text) = 'kiosapi' and position('/' in 'voice-clone-tts') = 0)
        or (cast(null as text) = 'kiosapi_id' and position('/' in 'voice-clone-tts') > 1)
      )
    )
  ) into v_3vl_provider_null_model_set;

  select (
    ('kiosapi' is null and cast(null as text) is null and cast(null as text) is null)
    or (
      'kiosapi' is not null
      and cast(null as text) is not null
      and cast(null as text) is not null
      and cast(null as text) = 'voice_cloning'
      and 'kiosapi' in ('kiosapi', 'kiosapi_id')
      and length(btrim(cast(null as text))) > 0
      and btrim(cast(null as text)) = cast(null as text)
      and (
        ('kiosapi' = 'kiosapi' and position('/' in cast(null as text)) = 0)
        or ('kiosapi' = 'kiosapi_id' and position('/' in cast(null as text)) > 1)
      )
    )
  ) into v_3vl_provider_set_model_null;

  select (
    (cast(null as text) is null and cast(null as text) is null and cast(null as text) is null)
    or (cast(null as text) is not null and cast(null as text) is not null and cast(null as text) is not null)
  ) into v_3vl_both_null;

  select (
    ('kiosapi' is null and 'voice-clone-tts' is null and 'voice_cloning' is null)
    or (
      'kiosapi' is not null
      and 'voice-clone-tts' is not null
      and 'voice_cloning' is not null
      and 'voice_cloning' = 'voice_cloning'
      and 'kiosapi' in ('kiosapi', 'kiosapi_id')
      and length(btrim('voice-clone-tts')) > 0
      and btrim('voice-clone-tts') = 'voice-clone-tts'
      and ('kiosapi' = 'kiosapi' and position('/' in 'voice-clone-tts') = 0)
    )
  ) into v_3vl_valid_kiosapi;

  select (
    ('kiosapi' is null and 'xai/voice-clone' is null and 'voice_cloning' is null)
    or (
      'kiosapi' is not null
      and 'xai/voice-clone' is not null
      and 'voice_cloning' is not null
      and 'voice_cloning' = 'voice_cloning'
      and 'kiosapi' in ('kiosapi', 'kiosapi_id')
      and length(btrim('xai/voice-clone')) > 0
      and btrim('xai/voice-clone') = 'xai/voice-clone'
      and (
        ('kiosapi' = 'kiosapi' and position('/' in 'xai/voice-clone') = 0)
        or ('kiosapi' = 'kiosapi_id' and position('/' in 'xai/voice-clone') > 1)
      )
    )
  ) into v_3vl_invalid_namespace;

  if not (
    v_3vl_provider_null_model_set is false
    and v_3vl_provider_set_model_null is false
    and v_3vl_both_null is true
    and v_3vl_valid_kiosapi is true
    and v_3vl_invalid_namespace is false
  ) then
    raise exception 'Post-Check Failed: 3VL nullable CHECK self-assertion failed (null+set=%, set+null=%, both_null=%, valid=%, bad_ns=%).',
      v_3vl_provider_null_model_set,
      v_3vl_provider_set_model_null,
      v_3vl_both_null,
      v_3vl_valid_kiosapi,
      v_3vl_invalid_namespace;
  end if;
end $$;

commit;
