import {
  checkDistinctMascotVoiceIds,
  getCharacterPersonalityBible,
  isOfficialMascotSlug,
  type DistinctVoiceConflict,
  type SpokenLanguageCode,
} from "@/lib/mascots/character-identity-bible";
import type { MascotSlug } from "@/lib/mascots/official-mascots";
import {
  normalizeKiosApiIdTtsModelId,
  PRIMARY_TTS_MODEL_ID,
  type KiosApiIdTtsModelId,
} from "@/lib/providers/cost-calculator";
import { ProviderError } from "@/lib/providers/errors";
import { toBcp47SpokenLanguage } from "@/lib/voice/localization";
import { resolvePersonaVoiceForModel } from "@/lib/voice/manual-selection";
import { isVerifiedIndonesianVoiceId, PAID_VOICE_GENERATION_ENABLED } from "@/lib/voice/presets";
import type {
  NpcVoiceAssignmentRecord,
  VoiceIdentityBibleEntry,
} from "@/lib/voice/voice-service";
import type {
  CreativeSceneInput,
  ProductionAudioMode,
  ProductionLanguage,
} from "./types";

export interface LockedSpeakerVoiceBinding {
  speakerSlug: string;
  speakerName: string;
  isNpc: boolean;
  voiceProfileId: string | null;
  providerVoiceId: string;
  modelId: KiosApiIdTtsModelId;
  version: number;
  approvedAt: string | null;
}

export interface SceneVoiceTimelineEntry {
  cueId: string;
  sceneId: string;
  sceneNumber: number;
  speakerSlug: string;
  speakerName: string;
  text: string;
  charCount: number;
  language: ProductionLanguage;
  /** BCP-47 spoken language code (`id-ID` primary, `en-US` secondary). Changing language never changes Voice ID. */
  spokenLanguageCode?: SpokenLanguageCode;
  /** Optional delivery guidance anchored on the Character Personality Bible. */
  personalityDeliveryNote?: string | null;
  /** Lip-sync/visemes must ALWAYS derive from final synthesized localized audio, never source script or ref MP3. */
  lipSyncSourceRequirement?: "final_localized_audio_only";
  emotion?: string;
  speed?: number;
  pauseBeforeMs?: number;
  pauseAfterMs?: number;
  interruptionMode?: "none" | "tight_turn" | "overlap_interrupt";
  actualAudioDurationSec?: number | null;
  startSec: number;
  endSec: number;
  voiceStatus: "locked_approved" | "voice_approval_required";
  voiceProfileId: string | null;
  providerVoiceId: string | null;
  modelId: KiosApiIdTtsModelId | null;
  audioAssetId: string | null;
}

export interface VoiceIntegrationPlan {
  audioMode: ProductionAudioMode;
  paidVoiceGenerationEnabled: boolean;
  status: "ready" | "voice_approval_required";
  ready: boolean;
  missingSpeakers: string[];
  /** Flags any duplicate locked Voice ID accidentally shared between Neoz, Vara, and Yuji. */
  distinctVoiceConflicts?: DistinctVoiceConflict[];
  lockedBindings: Record<string, LockedSpeakerVoiceBinding>;
  timeline: SceneVoiceTimelineEntry[];
  totalDialogueChars: number;
  notes: string[];
}

/**
 * Integrates Phase 2 Voice Identity Bible & recurring NPC assignments into Phase 4 scenes.
 *
 * STRICT RULES (Section F):
 *   - Uses ONLY owner-approved & locked voice profiles (`approvedStatus === "approved"`, `isLocked === true`).
 *   - NEVER auto-selects a fallback voice if a speaking character has no approved profile!
 *   - Marks `status: "voice_approval_required"` with exact `missingSpeakers[]`.
 *   - NEVER triggers paid TTS synthesis.
 */
export function buildSceneVoiceTimeline(params: {
  scenes: CreativeSceneInput[];
  mascotBible: VoiceIdentityBibleEntry[];
  npcAssignments: NpcVoiceAssignmentRecord[];
  audioMode: ProductionAudioMode;
  allowPaidVoiceGeneration?: boolean;
}): VoiceIntegrationPlan {
  const paidEnabled = params.allowPaidVoiceGeneration ?? PAID_VOICE_GENERATION_ENABLED;
  const lockedBindings: Record<string, LockedSpeakerVoiceBinding> = {};

  for (const entry of params.mascotBible) {
    if (
      entry.approvedStatus === "approved" &&
      entry.isLocked &&
      entry.approvedVoiceId &&
      isVerifiedIndonesianVoiceId(entry.approvedVoiceId)
    ) {
      lockedBindings[entry.characterSlug.toLowerCase()] = {
        speakerSlug: entry.characterSlug.toLowerCase(),
        speakerName: entry.characterName,
        isNpc: false,
        voiceProfileId: `${entry.characterSlug}:v${entry.voiceVersion}`,
        providerVoiceId: entry.approvedVoiceId,
        modelId: normalizeKiosApiIdTtsModelId(entry.modelId, PRIMARY_TTS_MODEL_ID),
        version: entry.voiceVersion,
        approvedAt: entry.approvedAt,
      };
    }
  }

  for (const npc of params.npcAssignments) {
    if (
      npc.isActive &&
      npc.voiceId &&
      isVerifiedIndonesianVoiceId(npc.voiceId)
    ) {
      const slug = npc.npcName.trim().toLowerCase().replace(/\s+/g, "_");
      lockedBindings[slug] = {
        speakerSlug: slug,
        speakerName: npc.npcName,
        isNpc: true,
        voiceProfileId: npc.id,
        providerVoiceId: npc.voiceId,
        modelId: normalizeKiosApiIdTtsModelId(npc.modelId, PRIMARY_TTS_MODEL_ID),
        version: 1,
        approvedAt: null,
      };
    }
  }

  const missingSet = new Set<string>();
  const timeline: SceneVoiceTimelineEntry[] = [];
  let totalDialogueChars = 0;

  const sortedScenes = [...params.scenes].sort((a, b) => a.sceneNumber - b.sceneNumber);
  for (const scene of sortedScenes) {
    for (const cue of scene.dialogueCues) {
      const normalizedSlug = cue.speakerSlug.trim().toLowerCase();
      const binding = lockedBindings[normalizedSlug] ?? null;
      const charCount = cue.text.trim().length;
      const spokenLanguageCode = toBcp47SpokenLanguage(cue.language);
      const personalityDeliveryNote = isOfficialMascotSlug(normalizedSlug)
        ? cue.language === "id"
          ? getCharacterPersonalityBible(normalizedSlug).speakingStyle.id
          : getCharacterPersonalityBible(normalizedSlug).speakingStyle.en
        : null;
      totalDialogueChars += charCount;

      if (!binding) {
        missingSet.add(cue.speakerName || normalizedSlug);
        timeline.push({
          cueId: cue.id,
          sceneId: scene.sceneId,
          sceneNumber: scene.sceneNumber,
          speakerSlug: normalizedSlug,
          speakerName: cue.speakerName,
          text: cue.text,
          charCount,
          language: cue.language,
          spokenLanguageCode,
          personalityDeliveryNote,
          lipSyncSourceRequirement: "final_localized_audio_only",
          emotion: cue.emotion,
          speed: cue.speed,
          pauseBeforeMs: cue.pauseBeforeMs,
          pauseAfterMs: cue.pauseAfterMs,
          interruptionMode: cue.interruptionMode,
          actualAudioDurationSec: cue.actualAudioDurationSec ?? null,
          startSec: cue.startSec,
          endSec:
            typeof cue.actualAudioDurationSec === "number" && cue.actualAudioDurationSec > 0
              ? Math.round((cue.startSec + cue.actualAudioDurationSec) * 1000) / 1000
              : cue.endSec,
          voiceStatus: "voice_approval_required",
          voiceProfileId: null,
          providerVoiceId: null,
          modelId: null,
          audioAssetId: cue.audioAssetId ?? null,
        });
      } else {
        // Ensure cue did not attempt to override a locked voice ID silently
        // (permits provider-mapped Grok preset for locked MiniMax personas without unlocking Voice Bible)
        if (cue.providerVoiceId && cue.providerVoiceId !== binding.providerVoiceId) {
          const grokMapped = resolvePersonaVoiceForModel({
            characterSlug: binding.speakerSlug,
            characterName: binding.speakerName,
            lockedVoiceId: binding.providerVoiceId,
            selectedProvider: "kiosapi_id",
            selectedModelId: PRIMARY_TTS_MODEL_ID,
          });
          const isValidMappedGrokVoice =
            grokMapped.compatible &&
            grokMapped.mappingMode === "provider_mapped_grok" &&
            grokMapped.effectiveVoiceId === cue.providerVoiceId;
          if (!isValidMappedGrokVoice) {
            throw new ProviderError({
              provider: "kiosapi_id",
              code: "VALIDATION_ERROR",
              retryable: false,
              message: `Voice ID Lock Violation for '${binding.speakerName}': locked voice is '${binding.providerVoiceId}', cannot silently change to '${cue.providerVoiceId}'.`,
            });
          }
        }

        timeline.push({
          cueId: cue.id,
          sceneId: scene.sceneId,
          sceneNumber: scene.sceneNumber,
          speakerSlug: normalizedSlug,
          speakerName: binding.speakerName,
          text: cue.text,
          charCount,
          language: cue.language,
          spokenLanguageCode,
          personalityDeliveryNote,
          lipSyncSourceRequirement: "final_localized_audio_only",
          emotion: cue.emotion,
          speed: cue.speed,
          pauseBeforeMs: cue.pauseBeforeMs,
          pauseAfterMs: cue.pauseAfterMs,
          interruptionMode: cue.interruptionMode,
          actualAudioDurationSec: cue.actualAudioDurationSec ?? null,
          startSec: cue.startSec,
          endSec:
            typeof cue.actualAudioDurationSec === "number" && cue.actualAudioDurationSec > 0
              ? Math.round((cue.startSec + cue.actualAudioDurationSec) * 1000) / 1000
              : cue.endSec,
          voiceStatus: "locked_approved",
          voiceProfileId: binding.voiceProfileId,
          providerVoiceId: binding.providerVoiceId,
          modelId: binding.modelId,
          audioAssetId: cue.audioAssetId ?? null,
        });
      }
    }
  }

  const mascotVoiceAssignments: Partial<Record<MascotSlug, string | null>> = {};
  for (const slug of ["neoz", "vara", "yuji"] as const) {
    if (lockedBindings[slug]) {
      mascotVoiceAssignments[slug] = lockedBindings[slug]!.providerVoiceId;
    }
  }
  const distinctCheck = checkDistinctMascotVoiceIds(mascotVoiceAssignments);

  const missingSpeakers = [...missingSet];
  const ready = missingSpeakers.length === 0 && distinctCheck.conflicts.length === 0;
  const notes: string[] = [];

  if (distinctCheck.conflicts.length > 0) {
    const conflictSummary = distinctCheck.conflicts
      .map((c) => `${c.voiceId} (${c.characters.join(" & ")})`)
      .join(", ");
    notes.push(
      `Konflik Voice ID terdeteksi: maskot utama wajib memiliki Voice ID berbeda — ${conflictSummary}.`
    );
  }
  if (!ready && missingSpeakers.length > 0) {
    notes.push(
      `Voice approval masih diperlukan di Voice Audition Studio (/review) untuk: ${missingSpeakers.join(", ")}. Tidak ada voice yang dipilih otomatis.`
    );
  }
  if (params.audioMode === "minimax_h3_native") {
    notes.push(
      "Mode aktif: MiniMax-H3 Native Audio (generate_audio: true). Voice Identity Bible tetap menjadi acuan arahan suara dan siap dipakai pada mode dubbing Kiosapi.id TTS."
    );
  }
  if (!paidEnabled) {
    notes.push(
      "PAID_VOICE_GENERATION_ENABLED=false: sintesis TTS berbayar Kiosapi.id terkunci di server."
    );
  }

  return {
    audioMode: params.audioMode,
    paidVoiceGenerationEnabled: paidEnabled,
    status: ready ? "ready" : "voice_approval_required",
    ready,
    missingSpeakers,
    distinctVoiceConflicts: distinctCheck.conflicts,
    lockedBindings,
    timeline,
    totalDialogueChars,
    notes,
  };
}

/**
 * Guards against silent voice ID mutation once a character's voice profile is approved & locked.
 */
export function assertVoiceAssignmentUnchanged(params: {
  speakerName: string;
  lockedVoiceId: string;
  requestedVoiceId: string;
}): void {
  if (params.lockedVoiceId !== params.requestedVoiceId) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Voice ID for '${params.speakerName}' is locked to '${params.lockedVoiceId}' and cannot change silently to '${params.requestedVoiceId}'. Create a new approved Voice Bible version first.`,
    });
  }
}

/**
 * Server-side execution boundary guard blocking live paid TTS calls while flag is OFF.
 */
export function assertPaidVoiceExecutionAllowed(
  allowPaidVoiceGeneration = PAID_VOICE_GENERATION_ENABLED
): void {
  if (!allowPaidVoiceGeneration) {
    throw new ProviderError({
      provider: "kiosapi_id",
      code: "UNSUPPORTED_CAPABILITY",
      retryable: false,
      message:
        "Paid voice generation is disabled (PAID_VOICE_GENERATION_ENABLED=false). No Kiosapi.id TTS request was sent.",
    });
  }
}
