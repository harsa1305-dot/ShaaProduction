-- ============================================================================
-- SHAA PRODUCTIONS — GROK TTS (xai/grok-tts) VOICE MODEL SUPPORT MIGRATION
-- ============================================================================
-- Additive, atomic, idempotent, zero-downtime migration.
-- Prerequisite: 20261206000002_phase2_voice_engine.sql
--
-- Purpose:
--   Allow primary voice model `xai/grok-tts` alongside preserved legacy
--   MiniMax Speech 2.8 models (`minimax/speech-2.8-turbo`, `minimax/speech-2.8-hd`)
--   in `public.voice_auditions` and `public.npc_voice_assignments` CHECK constraints,
--   and update new-row defaults to `'xai/grok-tts'`.
--
-- Safety Guarantees:
--   - Does NOT modify, overwrite, or delete any existing rows in `voice_profiles`,
--     `voice_auditions`, `npc_voice_assignments`, `audio_assets`, or `cost_records`.
--   - Preserves all existing RLS policies, least-privilege grants, and full-row
--     immutability / playback integrity triggers from migrations 000002 & 000007.
--   - Keeps legacy MiniMax rows 100% valid and restorable.
-- ============================================================================

begin;

do $$
begin
  if to_regclass('public.voice_auditions') is null
    or to_regclass('public.voice_profiles') is null
    or to_regclass('public.npc_voice_assignments') is null
  then
    raise exception 'Prerequisite missing: apply 20261206000002_phase2_voice_engine.sql before running 20261213000012_grok_tts_voice_model_support.sql.';
  end if;
end $$;

-- 1. Update public.voice_auditions model constraints & default to support xai/grok-tts
alter table public.voice_auditions
  alter column model_id set default 'xai/grok-tts',
  drop constraint if exists chk_voice_auditions_model_id,
  add constraint chk_voice_auditions_model_id check (
    model_id in ('xai/grok-tts', 'minimax/speech-2.8-turbo', 'minimax/speech-2.8-hd')
  ),
  drop constraint if exists chk_voice_auditions_no_mock_approval,
  add constraint chk_voice_auditions_no_mock_approval check (
    owner_decision <> 'approved'
    or (
      is_mock_preview = false
      and provider = 'kiosapi_id'
      and model_id in ('xai/grok-tts', 'minimax/speech-2.8-turbo', 'minimax/speech-2.8-hd')
      and storage_bucket = 'audio'
      and storage_path is not null
      and audio_accessed_at is not null
      and playback_completed_at is not null
      and listened_at is not null
    )
  );

-- 2. Update public.npc_voice_assignments model constraint & default to support xai/grok-tts
alter table public.npc_voice_assignments
  alter column model_id set default 'xai/grok-tts',
  drop constraint if exists chk_npc_voice_assignments_model_id,
  add constraint chk_npc_voice_assignments_model_id check (
    model_id in ('xai/grok-tts', 'minimax/speech-2.8-turbo', 'minimax/speech-2.8-hd')
  );

-- 3. Update default for newly created public.voice_profiles rows (existing rows untouched)
alter table public.voice_profiles
  alter column model_id set default 'xai/grok-tts';

commit;
