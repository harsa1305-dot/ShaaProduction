import {
  isOfficialMascotSlug,
  resolveCharacterActingDirection,
} from "@/lib/mascots/character-identity-bible";
import {
  calculateDeepSeekTokenCostUsd,
  calculateKiosApiIdTtsCostIdr,
  calculateKiosApiIdVideoCostIdr,
  calculateMiniMaxClipCostUsd,
  CENTRALIZED_VIDEO_PRICING,
  COST_SCENARIOS_SEPARATION_NOTE_ID,
  defaultGenerationResolutionForExport,
  KIOSAPI_ID_TTS_IDR_PER_1K_CHARS,
  normalizeKiosApiIdTtsModelId,
  PRIMARY_TTS_MODEL_ID,
  resolveVideoResolutionPlan,
  roundIdr,
  roundUsd,
  type KiosApiIdTtsModelId,
  type TargetExportResolution,
  type VideoConversionMethod,
  type VideoConversionType,
  type VideoGenerationResolution,
} from "@/lib/providers/cost-calculator";
import { ProviderError } from "@/lib/providers/errors";
import {
  buildMotionFirstSceneArc,
  selectDynamicShotForClip,
  selectPurposefulCinematographyShot,
} from "./cinematography-pacing";
import {
  PHASE4_MAX_CLIP_SECONDS,
  PHASE4_MIN_CLIP_SECONDS,
  type ClipContinuityMode,
  type CreativeSceneInput,
  type DialogueCueInput,
  type DualCurrencyProductionEstimate,
  type PlannedClipSpec,
  type ProductionApprovalGateInput,
  type ProductionAspectRatio,
  type ProductionAudioMode,
} from "./types";

/**
 * Splits a scene duration (in whole seconds, >= 4) into integer clip durations strictly
 * inside `[4, 12]` seconds so EVERY clip is compatible with both:
 *   - PRIMARY   KiosAPI.com MiniMax-H3 (4..15s)
 *   - SECONDARY Kiosapi.id  MiniMax H3 (4..12s)
 *
 * Guarantees `sum(chunks) === totalSeconds` whenever `totalSeconds >= 4`.
 */
export function splitDurationIntoDualProviderClips(
  totalSeconds: number,
  preferredClipSeconds = 6
): number[] {
  if (!Number.isInteger(totalSeconds) || totalSeconds < PHASE4_MIN_CLIP_SECONDS) {
    throw new ProviderError({
      provider: "kiosapi",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Scene/video duration must be an integer >= ${PHASE4_MIN_CLIP_SECONDS} seconds (received ${totalSeconds}).`,
    });
  }

  const targetLen = Math.max(
    PHASE4_MIN_CLIP_SECONDS,
    Math.min(PHASE4_MAX_CLIP_SECONDS, Math.round(preferredClipSeconds))
  );

  if (totalSeconds <= PHASE4_MAX_CLIP_SECONDS) {
    return [totalSeconds];
  }

  // Choose clip count n such that 4 * n <= totalSeconds <= 12 * n
  const minCount = Math.ceil(totalSeconds / PHASE4_MAX_CLIP_SECONDS);
  const maxCount = Math.floor(totalSeconds / PHASE4_MIN_CLIP_SECONDS);
  const idealCount = Math.round(totalSeconds / targetLen);
  const clipCount = Math.max(minCount, Math.min(maxCount, idealCount));

  const base = Math.floor(totalSeconds / clipCount);
  const remainder = totalSeconds % clipCount;

  const chunks: number[] = [];
  for (let i = 0; i < clipCount; i += 1) {
    const dur = base + (i < remainder ? 1 : 0);
    if (dur < PHASE4_MIN_CLIP_SECONDS || dur > PHASE4_MAX_CLIP_SECONDS) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Unable to split ${totalSeconds}s into dual-provider 4–12s clips cleanly.`,
      });
    }
    chunks.push(dur);
  }

  return chunks;
}

export function buildClipIdempotencyKey(params: {
  runKey: string;
  sceneNumber: number;
  clipOrder: number;
}): string {
  const cleanRun = params.runKey
    .trim()
    .replace(/[^A-Za-z0-9._:-]/g, "-")
    .slice(0, 80);
  const s = String(params.sceneNumber).padStart(2, "0");
  const c = String(params.clipOrder).padStart(3, "0");
  return `shaa-run:${cleanRun}:s${s}:c${c}`;
}

export interface PlanEpisodeClipsInput {
  runKey: string;
  targetDurationSeconds: number;
  exportResolution: TargetExportResolution;
  /**
   * Explicit AI generation resolution (`768P` | `2K`), strictly decoupled from `exportResolution`.
   * If omitted (legacy callers), defaults to `768P` for `720p` export or `2K` for `1080p` export.
   */
  generationResolution?: VideoGenerationResolution;
  aspectRatio?: ProductionAspectRatio;
  preferredClipSeconds?: number;
  scenes: CreativeSceneInput[];
}

export interface PlanEpisodeClipsResult {
  clips: PlannedClipSpec[];
  plannedDurationSeconds: number;
  targetDurationSeconds: number;
  durationDeltaSeconds: number;
  matchesTargetDuration: boolean;
  generationResolution: VideoGenerationResolution;
  nativeResolution: "768P" | "2K";
  exportResolution: TargetExportResolution;
  kiosApiIdOption: "768p" | "2k";
  conversionType: VideoConversionType;
  conversionMethod: VideoConversionMethod;
  conversionLabel: string;
  isUpscaled: boolean;
  scalingMethod: "lanczos";
  resolutionDisclosure: string;
}

/**
 * Generates an ordered, deterministic 4–12s dual-provider clip breakdown across scenes.
 * Reuses existing verified KiosAPI.com (USD) & Kiosapi.id (IDR) per-second tariffs.
 */
export function planEpisodeClips(input: PlanEpisodeClipsInput): PlanEpisodeClipsResult {
  if (!input.scenes || input.scenes.length === 0) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "At least one Creative Flow scene is required to build a production clip plan.",
    });
  }

  const sortedScenes = [...input.scenes].sort((a, b) => a.sceneNumber - b.sceneNumber);
  const generationResolution: VideoGenerationResolution =
    input.generationResolution ??
    defaultGenerationResolutionForExport(input.exportResolution);
  const resPlan = resolveVideoResolutionPlan(
    generationResolution,
    input.exportResolution
  );
  const nativeResolution: "768P" | "2K" = resPlan.generationResolution;

  const clips: PlannedClipSpec[] = [];
  let runningOffset = 0;
  let clipOrder = 0;
  let previousShotLabel: string | null = null;

  for (const scene of sortedScenes) {
    const chunks = splitDurationIntoDualProviderClips(
      scene.durationSeconds,
      input.preferredClipSeconds ?? 6
    );
    let sceneLocalOffset = 0;

    for (let idx = 0; idx < chunks.length; idx += 1) {
      const durationSeconds = chunks[idx]!;
      clipOrder += 1;

      const chunkStart = sceneLocalOffset;
      const chunkEnd = sceneLocalOffset + durationSeconds;

      // Assign dialogue cues whose midpoint (or start) falls within this clip slice
      const clipCues: DialogueCueInput[] = (scene.dialogueCues ?? [])
        .filter((cue) => cue.startSec >= chunkStart && cue.startSec < chunkEnd)
        .map((cue) => ({
          ...cue,
          startSec: Math.max(0, Math.round((cue.startSec - chunkStart) * 100) / 100),
          endSec: Math.min(
            durationSeconds,
            Math.max(0.2, Math.round((cue.endSec - chunkStart) * 100) / 100)
          ),
        }));

      const isContinuationSlice = idx > 0 || Boolean(scene.continueFromPreviousFrame);
      const hasRefImages = Boolean(
        scene.referenceImagePaths && scene.referenceImagePaths.length > 0
      );

      let continuityMode: ClipContinuityMode = "text_only";
      let continuityFromClipOrder: number | null = null;
      if (isContinuationSlice && clipOrder > 1) {
        continuityMode = "last_frame_i2v";
        continuityFromClipOrder = clipOrder - 1;
      } else if (hasRefImages) {
        continuityMode = "reference_images";
      }

      const estimatedCostUsd = calculateMiniMaxClipCostUsd(durationSeconds, nativeResolution);
      const estimatedCostIdr = calculateKiosApiIdVideoCostIdr({
        durationSeconds,
        option: resPlan.kiosApiIdOption,
      }).netIdr;

      const partSuffix =
        chunks.length > 1 ? ` [Beat ${idx + 1}/${chunks.length}]` : "";

      // Wire storyboard panels & purposeful cinematography into clip direction
      const matchingPanel =
        scene.storyboards && scene.storyboards.length > 0
          ? scene.storyboards[Math.min(idx, scene.storyboards.length - 1)]
          : undefined;
      const sceneTitleLower = scene.title.toLowerCase();
      const inferredBeatRole =
        sceneTitleLower.includes("climax") || sceneTitleLower.includes("twist")
          ? "climax"
          : sceneTitleLower.includes("cliffhanger")
            ? "cliffhanger"
            : sceneTitleLower.includes("resolution")
              ? "resolution"
              : scene.sceneNumber === 1 && idx === 0
                ? "hook"
                : "development";
      const normalizedSceneSlugs = [
        ...new Set(scene.characterSlugs.map((rawSlug) => rawSlug.trim().toLowerCase()).filter(Boolean)),
      ];
      const purposefulShot = selectPurposefulCinematographyShot({
        beatRole: inferredBeatRole,
        characterCount: normalizedSceneSlugs.length || 1,
        aspectRatio: input.aspectRatio ?? "16:9",
      });
      const dynamicShot = selectDynamicShotForClip({
        clipOrder,
        beatRole: inferredBeatRole,
        characterCount: normalizedSceneSlugs.length || 1,
        previousShotLabel,
      });
      const prevLabel: string | null = previousShotLabel;
      const panelShotNormalized: string = matchingPanel?.shotType?.trim() || "";
      const isPanelRepeatingPrev: boolean =
        Boolean(panelShotNormalized) &&
        Boolean(prevLabel) &&
        panelShotNormalized.toLowerCase() === (prevLabel ?? "").toLowerCase();
      const effectiveShotLabel: string =
        panelShotNormalized && !isPanelRepeatingPrev
          ? panelShotNormalized
          : dynamicShot.shotLabel;
      previousShotLabel = effectiveShotLabel;

      const panelFramingHint =
        matchingPanel && !isPanelRepeatingPrev
          ? `Storyboard (${effectiveShotLabel}): ${matchingPanel.framingNotes} — ${matchingPanel.actionDescription} | Motion Blocking: ${dynamicShot.angleAndBlockingDirective}`
          : `Cinematography (${effectiveShotLabel}, ${dynamicShot.cameraMovement}): ${dynamicShot.angleAndBlockingDirective} ${purposefulShot.framingRule}`;
      const actingCues = normalizedSceneSlugs
        .filter(isOfficialMascotSlug)
        .map((slug) => {
          const matchingCue = clipCues.find(
            (c) => c.speakerSlug.trim().toLowerCase() === slug
          );
          const partnerSlugs = normalizedSceneSlugs.filter((other) => other !== slug);
          return resolveCharacterActingDirection(slug, {
            beatRole: inferredBeatRole,
            emotion: matchingCue?.emotion,
            hasPartner: partnerSlugs.length > 0,
            partnerSlugs,
            durationSeconds,
          }).promptCue;
        });

      const motionArc = buildMotionFirstSceneArc({
        durationSeconds,
        characterSlugs: normalizedSceneSlugs,
        primarySpeakerSlug: clipCues[0]?.speakerSlug ?? normalizedSceneSlugs[0] ?? null,
        primaryEmotion: clipCues[0]?.emotion ?? null,
        beatRole: inferredBeatRole,
        hasSpokenDialogue: clipCues.length > 0,
      });

      const basePrompt = scene.promptVisual.trim();
      const promptParts = [basePrompt];
      if (!basePrompt.includes("Storyboard (") && !basePrompt.includes("Cinematography (")) {
        promptParts.push(panelFramingHint);
      }
      if (!basePrompt.includes("Motion Arc (")) {
        promptParts.push(motionArc.compiledDirective);
      }
      if (actingCues.length > 0 && !basePrompt.includes("Acting:")) {
        promptParts.push(`Acting: ${actingCues.join("; ")}`);
      }
      if (scene.continuityNotes.trim()) {
        promptParts.push(`Continuity: ${scene.continuityNotes.trim()}`);
      }

      const baseCam = scene.cameraDirection.trim();
      const effectiveCamera = baseCam
        ? `${baseCam} [${effectiveShotLabel}]`
        : `${dynamicShot.shotType} (${dynamicShot.cameraMovement}) [${effectiveShotLabel}]`;

      clips.push({
        clipOrder,
        sceneId: scene.sceneId,
        sceneNumber: scene.sceneNumber,
        sceneTitle: `${scene.title}${partSuffix}`,
        idempotencyKey: buildClipIdempotencyKey({
          runKey: input.runKey,
          sceneNumber: scene.sceneNumber,
          clipOrder,
        }),
        durationSeconds,
        startOffsetSeconds: runningOffset,
        endOffsetSeconds: runningOffset + durationSeconds,
        promptVisual: promptParts.join(" | "),
        cameraDirection: effectiveCamera,
        environmentLock: scene.environmentLock.trim(),
        continuityMode,
        continuityFromClipOrder,
        characterSlugs: [...scene.characterSlugs],
        referenceImagePaths: [...(scene.referenceImagePaths ?? [])],
        dialogueCues: clipCues,
        audioDirection: scene.audioDirection,
        subtitleDirection: {
          ...scene.subtitleDirection,
          enabled: scene.subtitleDirection?.enabled === true,
        },
        estimatedCostUsd,
        estimatedCostIdr,
      });

      runningOffset += durationSeconds;
      sceneLocalOffset = chunkEnd;
    }
  }

  const plannedDurationSeconds = runningOffset;
  const durationDeltaSeconds = plannedDurationSeconds - input.targetDurationSeconds;

  return {
    clips,
    plannedDurationSeconds,
    targetDurationSeconds: input.targetDurationSeconds,
    durationDeltaSeconds,
    matchesTargetDuration: durationDeltaSeconds === 0,
    generationResolution: resPlan.generationResolution,
    nativeResolution,
    exportResolution: input.exportResolution,
    kiosApiIdOption: resPlan.kiosApiIdOption,
    conversionType: resPlan.conversionType,
    conversionMethod: resPlan.conversionMethod,
    conversionLabel: resPlan.conversionLabel,
    isUpscaled: resPlan.isUpscaled,
    scalingMethod: resPlan.scalingMethod,
    resolutionDisclosure: resPlan.honestDisclosure,
  };
}

/**
 * Computes itemized pre-production cost estimate with STRICT USD vs IDR separation
 * and explicit `generationResolution` decoupling from `exportResolution`.
 * Uses ONLY centralized verified tariff constants — NEVER invents prices or FX rates.
 */
export function estimatePhase4ProductionCosts(params: {
  clips: PlannedClipSpec[];
  exportResolution: TargetExportResolution;
  generationResolution?: VideoGenerationResolution;
  audioMode: ProductionAudioMode;
  ttsModelId?: KiosApiIdTtsModelId;
  estimatedPromptTokens?: number;
  estimatedCompletionTokens?: number;
  kiosApiIdDiscountPct?: number;
}): DualCurrencyProductionEstimate {
  const ttsModelId: KiosApiIdTtsModelId = normalizeKiosApiIdTtsModelId(
    params.ttsModelId,
    PRIMARY_TTS_MODEL_ID
  );

  const generationResolution: VideoGenerationResolution =
    params.generationResolution ??
    defaultGenerationResolutionForExport(params.exportResolution);
  const resPlan = resolveVideoResolutionPlan(
    generationResolution,
    params.exportResolution
  );
  const nativeResolution: "768P" | "2K" = resPlan.generationResolution;

  let totalDurationSeconds = 0;
  let totalDialogueChars = 0;
  let videoPrimaryUsd = 0;
  let videoFallbackIdr = 0;

  for (const clip of params.clips) {
    if (
      !Number.isInteger(clip.durationSeconds) ||
      clip.durationSeconds < PHASE4_MIN_CLIP_SECONDS ||
      clip.durationSeconds > PHASE4_MAX_CLIP_SECONDS
    ) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Clip #${clip.clipOrder} duration ${clip.durationSeconds}s violates dual-provider 4–12s rule.`,
      });
    }
    totalDurationSeconds += clip.durationSeconds;
    videoPrimaryUsd += calculateMiniMaxClipCostUsd(clip.durationSeconds, nativeResolution);
    videoFallbackIdr += calculateKiosApiIdVideoCostIdr({
      durationSeconds: clip.durationSeconds,
      option: resPlan.kiosApiIdOption,
      discountPct: params.kiosApiIdDiscountPct,
    }).netIdr;

    for (const cue of clip.dialogueCues) {
      totalDialogueChars += cue.text.trim().length;
    }
  }

  videoPrimaryUsd = roundUsd(videoPrimaryUsd);
  videoFallbackIdr = roundIdr(videoFallbackIdr);

  const processingLlmUsd = calculateDeepSeekTokenCostUsd({
    promptTokens: params.estimatedPromptTokens ?? 0,
    completionTokens: params.estimatedCompletionTokens ?? 0,
  });

  // No paid image generation in Phase 4 publishing/thumbnails by policy
  const processingImageUsd = 0;
  const subtotalUsd = roundUsd(videoPrimaryUsd + processingLlmUsd + processingImageUsd);

  const voiceTtsIdr =
    params.audioMode === "voice_bible_tts_mix" && totalDialogueChars > 0
      ? calculateKiosApiIdTtsCostIdr({
          inputChars: totalDialogueChars,
          modelId: ttsModelId,
          discountPct: params.kiosApiIdDiscountPct,
        }).netIdr
      : 0;

  const subtotalWhenPrimaryActiveIdr = roundIdr(voiceTtsIdr);
  const subtotalWhenFallbackActiveIdr = roundIdr(videoFallbackIdr + voiceTtsIdr);
  const teaserChunks = splitDurationIntoDualProviderClips(30, 10);
  const teaserStandaloneRefUsd = roundUsd(
    teaserChunks.reduce(
      (sum, dur) => sum + calculateMiniMaxClipCostUsd(dur, nativeResolution),
      0
    )
  );
  const teaserStandaloneRefIdr = roundIdr(
    teaserChunks.reduce(
      (sum, dur) =>
        sum +
        calculateKiosApiIdVideoCostIdr({
          durationSeconds: dur,
          option: resPlan.kiosApiIdOption,
          discountPct: params.kiosApiIdDiscountPct,
        }).netIdr,
      0
    )
  );

  return {
    exportResolution: params.exportResolution,
    generationResolution: resPlan.generationResolution,
    nativeResolution,
    kiosApiIdOption: resPlan.kiosApiIdOption,
    conversionType: resPlan.conversionType,
    conversionMethod: resPlan.conversionMethod,
    conversionLabel: resPlan.conversionLabel,
    isUpscaled: resPlan.isUpscaled,
    scalingMethod: resPlan.scalingMethod,
    resolutionDisclosure: resPlan.honestDisclosure,
    totalDurationSeconds,
    clipCount: params.clips.length,
    ttsModelId,
    totalDialogueChars,
    usd: {
      videoPrimaryUsd,
      videoRatePerSecUsd: CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond[nativeResolution],
      voiceUsd: 0,
      processingLlmUsd,
      processingImageUsd,
      localFfmpegUsd: 0,
      subtotalUsd,
      currency: "USD",
    },
    idr: {
      videoFallbackIdr,
      videoRatePerSecIdr: CENTRALIZED_VIDEO_PRICING.kiosapi_id.perSecond[nativeResolution],
      voiceTtsIdr,
      voiceRatePer1kCharsIdr: KIOSAPI_ID_TTS_IDR_PER_1K_CHARS[ttsModelId],
      localFfmpegIdr: 0,
      subtotalWhenPrimaryActiveIdr,
      subtotalWhenFallbackActiveIdr,
      currency: "IDR",
    },
    scenariosSummed: false,
    itemizedOperations: {
      videoPrimary: {
        provider: "kiosapi",
        model: "MiniMax-H3",
        currency: "USD",
        estimatedCostUsd: videoPrimaryUsd,
        rateNote: `${totalDurationSeconds}s @ $${CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond[nativeResolution].toFixed(3)}/s (${nativeResolution})`,
      },
      videoFallback: {
        provider: "kiosapi_id",
        model: "minimax/h3",
        currency: "IDR",
        estimatedCostIdr: videoFallbackIdr,
        rateNote: `${totalDurationSeconds}s @ Rp ${CENTRALIZED_VIDEO_PRICING.kiosapi_id.perSecond[nativeResolution].toLocaleString("id-ID")}/s (${resPlan.kiosApiIdOption})`,
      },
      voiceTts: {
        provider: "kiosapi_id",
        model: ttsModelId,
        currency: "IDR",
        estimatedCostIdr: voiceTtsIdr,
        dialogueChars: totalDialogueChars,
        rateNote: `${totalDialogueChars} chars @ Rp ${KIOSAPI_ID_TTS_IDR_PER_1K_CHARS[ttsModelId].toLocaleString("id-ID")}/1k chars`,
      },
      audioMixingAndSfx: {
        provider: "local_ffmpeg",
        currency: "NONE",
        estimatedCostUsd: 0,
        estimatedCostIdr: 0,
        notes: "Voice + BGM + SFX mixing, ducking, -14 LUFS loudnorm, subtitle .ass, dan compositing berjalan lokal di FFmpeg Worker ($0.00 / Rp 0).",
      },
      llmBrain: {
        provider: "sumopod",
        model: "DeepSeek V4.1 Flash",
        currency: "USD",
        estimatedCostUsd: processingLlmUsd,
      },
      teaser30s: {
        reuseMode: "reused_from_episode_clips",
        extraProviderCostUsd: 0,
        extraProviderCostIdr: 0,
        standalone30sReferenceUsd: teaserStandaloneRefUsd,
        standalone30sReferenceIdr: teaserStandaloneRefIdr,
        notes: `Teaser TikTok 30s 9:16 merangkai ulang klip episode yang sudah dirender via FFmpeg lokal ($0.00 / Rp 0 biaya provider tambahan). Referensi jika membuat klip baru 30s terpisah: $${teaserStandaloneRefUsd.toFixed(4)} USD (Primary) atau Rp ${teaserStandaloneRefIdr.toLocaleString("id-ID")} (Fallback).`,
      },
    },
    costScenariosNote: COST_SCENARIOS_SEPARATION_NOTE_ID,
    exchangeRateNote:
      "USD (KiosAPI.com / Sumopod) and IDR (Kiosapi.id) are strictly separated alternative routing scenarios with ZERO invented exchange rate conversion.",
  };
}

export interface ApprovalGateValidationResult {
  approved: boolean;
  missingGates: string[];
}

/**
 * Server-side Production Approval Gate verification (all 5 checkpoints required).
 * Note: Passing this approval gate NEVER enables `PAID_VIDEO_GENERATION_ENABLED` or
 * `PAID_VOICE_GENERATION_ENABLED`.
 */
export function validateProductionApprovalGate(
  input: Pick<
    ProductionApprovalGateInput,
    | "creativeApproved"
    | "characterDesignApproved"
    | "voiceAssignmentApproved"
    | "productionPlanApproved"
    | "costEstimateApproved"
  >,
  voiceReadiness?: { ready: boolean; missingSpeakers: string[] }
): ApprovalGateValidationResult {
  const missingGates: string[] = [];

  if (!input.creativeApproved) missingGates.push("creative_approval");
  if (!input.characterDesignApproved) missingGates.push("character_design_approval");
  if (!input.voiceAssignmentApproved) missingGates.push("voice_assignment_approval");
  if (!input.productionPlanApproved) missingGates.push("production_plan_approval");
  if (!input.costEstimateApproved) missingGates.push("cost_estimate_approval");

  if (voiceReadiness && !voiceReadiness.ready) {
    missingGates.push(
      `unapproved_voices:${voiceReadiness.missingSpeakers.join(",") || "unknown"}`
    );
  }

  return {
    approved: missingGates.length === 0,
    missingGates,
  };
}
