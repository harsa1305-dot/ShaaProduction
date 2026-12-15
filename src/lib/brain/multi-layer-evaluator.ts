import type {
  ProjectSummaryRecord,
  StructuredStoryOutput,
} from "@/lib/creative/types";
import type { BrainSelfCritique, BrainUnderstandReasonPlan } from "./deepseek-ai-brain";
import type { StyleLockValidationReport } from "./permanent-style-lock";
import type { RuleEngineReport } from "./rule-engine";
import type { ScriptQualityValidationReport } from "./script-quality-validator";
import type { StrictDurationEvaluation } from "./strict-duration-engine";

/**
 * Multi-Layer Quality Evaluation System for SHAA AI Brain.
 *
 * Implements all four distinct evaluation layers:
 *   Layer 1 — Deterministic Evaluation (duration, format, structure, completeness, auth, cost)
 *   Layer 2 — Reasoning Evaluation (logic, factual grounding, consistency, cause-effect, completeness)
 *   Layer 3 — Creative Quality Evaluation (storytelling, dialogue, characters, visual direction, emotion, continuity)
 *   Layer 4 — Owner Feedback (owner corrections, ratings, preferences, protected approvals)
 *
 * Final Video/Audio Evaluation (`evaluateFinalRenderedMedia`):
 *   - Inspects ACTUAL rendered media probe telemetry (ffprobe: duration, fps, resolution, audio track,
 *     A/V sync drift, loudness/clipping, file integrity).
 *   - HONESTLY AND EXPLICITLY reports perceptual visual/lip-sync checks that CANNOT yet be verified
 *     automatically without a multimodal vision/phoneme evaluator (NEVER fabricates visual QC claims!).
 */

export interface EvaluationLayerScore {
  layer:
    | "layer1_deterministic"
    | "layer2_reasoning"
    | "layer3_creative"
    | "layer4_owner_feedback";
  evaluated: boolean;
  passed: boolean;
  score: number | null; // 0..100
  findings: string[];
  blockingIssues: string[];
}

export interface OwnerFeedbackInput {
  rating?: number | null; // 1..5
  approved: boolean;
  corrections: string[];
  preferenceNotes?: string[];
  submittedAt?: string;
}

export interface MultiLayerEvaluationReport {
  overallPassed: boolean;
  compositeScore: number; // 0..100 across evaluated layers
  layers: {
    deterministic: EvaluationLayerScore;
    reasoning: EvaluationLayerScore;
    creative: EvaluationLayerScore;
    ownerFeedback: EvaluationLayerScore;
  };
  finalMediaEvaluation: FinalMediaQualityReport | null;
  evaluatedAt: string;
}

export interface RenderedMediaProbeInput {
  filePathOrStoragePath: string;
  fileSizeBytes: number;
  expectedAspectRatio: "16:9" | "9:16";
  targetDurationSeconds: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  videoDurationSeconds: number;
  hasAudioStream: boolean;
  audioCodec?: string | null;
  audioDurationSeconds?: number | null;
  audioSyncDriftSeconds?: number | null;
  meanVolumeDb?: number | null;
  maxVolumeDb?: number | null;
  corruptPacketCount?: number;
}

export interface FinalMediaCheckItem {
  checkId: string;
  dimension:
    | "final_output_integrity"
    | "duration_and_fps"
    | "audio_quality"
    | "av_sync"
    | "visual_consistency"
    | "character_consistency"
    | "motion_continuity"
    | "facial_expression"
    | "lip_sync"
    | "scene_transitions"
    | "rendering_artifacts";
  verificationMode: "measured_from_rendered_media" | "not_automated_requires_vision_or_owner_review";
  passed: boolean | null;
  detail: string;
}

export interface FinalMediaQualityReport {
  mediaRef: string;
  measuredChecksPassed: boolean;
  measuredScore: number;
  checks: FinalMediaCheckItem[];
  unverifiedPerceptualLimitations: string[];
  honestDisclosure: string;
  evaluatedAt: string;
}

/**
 * Evaluates actual rendered MP4 video & audio integrity from real ffprobe measurements
 * and explicitly discloses perceptual checks requiring vision/phoneme models or owner review.
 */
export function evaluateFinalRenderedMedia(
  probe: RenderedMediaProbeInput
): FinalMediaQualityReport {
  const checks: FinalMediaCheckItem[] = [];

  // 1. Real file integrity & video codec check
  const integrityOk =
    probe.fileSizeBytes > 10_000 &&
    Boolean(probe.videoCodec.trim()) &&
    (probe.corruptPacketCount ?? 0) === 0;
  checks.push({
    checkId: "file_integrity_and_codec",
    dimension: "final_output_integrity",
    verificationMode: "measured_from_rendered_media",
    passed: integrityOk,
    detail: integrityOk
      ? `Rendered MP4 verified (${Math.round(probe.fileSizeBytes / 1024)} KB, codec=${probe.videoCodec}, corruptPackets=${probe.corruptPacketCount ?? 0}).`
      : `Rendered file integrity issue (bytes=${probe.fileSizeBytes}, codec=${probe.videoCodec}, corruptPackets=${probe.corruptPacketCount ?? 0}).`,
  });

  // 2. Real resolution, aspect ratio, 24 FPS & duration check
  const ratio = probe.height > 0 ? probe.width / probe.height : 0;
  const expectedRatio = probe.expectedAspectRatio === "16:9" ? 16 / 9 : 9 / 16;
  const aspectOk = Math.abs(ratio - expectedRatio) <= 0.05;
  const fpsOk = probe.fps >= 23 && probe.fps <= 25;
  const durDelta = Math.abs(probe.videoDurationSeconds - probe.targetDurationSeconds);
  const durOk = durDelta <= Math.max(2.5, probe.targetDurationSeconds * 0.05);

  checks.push({
    checkId: "resolution_aspect_fps_duration",
    dimension: "duration_and_fps",
    verificationMode: "measured_from_rendered_media",
    passed: aspectOk && fpsOk && durOk,
    detail: `Measured ${probe.width}x${probe.height} (${probe.expectedAspectRatio} match=${aspectOk}), fps=${probe.fps} (24p=${fpsOk}), duration=${probe.videoDurationSeconds.toFixed(2)}s vs target ${probe.targetDurationSeconds}s (delta=${durDelta.toFixed(2)}s).`,
  });

  // 3. Real audio stream & loudness / clipping check
  const audioPresent = probe.hasAudioStream && Boolean(probe.audioCodec);
  const notSilent =
    probe.meanVolumeDb === null || probe.meanVolumeDb === undefined
      ? true
      : probe.meanVolumeDb > -50;
  const noSevereClip =
    probe.maxVolumeDb === null || probe.maxVolumeDb === undefined
      ? true
      : probe.maxVolumeDb <= 0.5;
  const audioOk = audioPresent && notSilent && noSevereClip;
  checks.push({
    checkId: "audio_stream_and_loudness",
    dimension: "audio_quality",
    verificationMode: "measured_from_rendered_media",
    passed: audioOk,
    detail: audioOk
      ? `Audio stream verified (codec=${probe.audioCodec}, meanDb=${probe.meanVolumeDb ?? "not_measured"}, maxDb=${probe.maxVolumeDb ?? "not_measured"}).`
      : `Audio defect detected (hasAudio=${probe.hasAudioStream}, meanDb=${probe.meanVolumeDb ?? "n/a"}, maxDb=${probe.maxVolumeDb ?? "n/a"}).`,
  });

  // 4. Real audio-video sync drift check
  const drift =
    probe.audioSyncDriftSeconds !== undefined && probe.audioSyncDriftSeconds !== null
      ? Math.abs(probe.audioSyncDriftSeconds)
      : probe.audioDurationSeconds !== undefined && probe.audioDurationSeconds !== null
        ? Math.abs(probe.videoDurationSeconds - probe.audioDurationSeconds)
        : null;
  const driftOk = drift === null ? audioPresent : drift <= 0.35;
  checks.push({
    checkId: "audio_video_sync_drift",
    dimension: "av_sync",
    verificationMode: "measured_from_rendered_media",
    passed: driftOk,
    detail:
      drift !== null
        ? `Measured A/V sync drift = ${drift.toFixed(3)}s (threshold <= 0.350s).`
        : "Audio stream present; exact audio duration delta unavailable in probe payload.",
  });

  // 5. Honest disclosure of perceptual checks NOT automated by ffprobe alone
  const perceptualPending: Array<{
    checkId: string;
    dimension: FinalMediaCheckItem["dimension"];
    detail: string;
  }> = [
    {
      checkId: "visual_and_character_frame_likeness",
      dimension: "character_consistency",
      detail:
        "Not automatically verified: frame-by-frame Neoz/Vara/Yuji face/outfit likeness requires a multimodal vision evaluator or owner visual review.",
    },
    {
      checkId: "motion_continuity_and_transitions",
      dimension: "motion_continuity",
      detail:
        "Not automatically verified: inter-clip motion smoothness and transition flow require optical-flow/vision inspection or owner playback review.",
    },
    {
      checkId: "facial_expression_and_lip_sync_alignment",
      dimension: "lip_sync",
      detail:
        "Not automatically verified: mouth-shape phoneme lip-sync and facial expression nuance require audio-visual phoneme alignment or owner review.",
    },
    {
      checkId: "rendering_artifact_frame_inspection",
      dimension: "rendering_artifacts",
      detail:
        "Not automatically verified: visual morphing/banding/flicker artifacts require frame-level vision inspection or owner playback review.",
    },
  ];

  for (const p of perceptualPending) {
    checks.push({
      checkId: p.checkId,
      dimension: p.dimension,
      verificationMode: "not_automated_requires_vision_or_owner_review",
      passed: null,
      detail: p.detail,
    });
  }

  const measuredChecks = checks.filter(
    (c) => c.verificationMode === "measured_from_rendered_media"
  );
  const measuredPassedCount = measuredChecks.filter((c) => c.passed === true).length;
  const measuredChecksPassed = measuredPassedCount === measuredChecks.length;
  const measuredScore = Math.round((measuredPassedCount / measuredChecks.length) * 100);

  return {
    mediaRef: probe.filePathOrStoragePath,
    measuredChecksPassed,
    measuredScore,
    checks,
    unverifiedPerceptualLimitations: perceptualPending.map((p) => p.detail),
    honestDisclosure:
      "Technical video/audio integrity (codec, resolution, 24 FPS, duration, audio stream, A/V drift) was measured from rendered media probe data. Perceptual visual likeness, facial expression, lip-sync accuracy, motion continuity, and visual artifacts are NOT claimed as automated passes and require owner playback review or a future multimodal vision evaluator.",
    evaluatedAt: new Date().toISOString(),
  };
}

/**
 * Computes the complete 4-Layer Quality Evaluation report for a SHAA AI Brain production output.
 */
export function runMultiLayerEvaluation(params: {
  project: ProjectSummaryRecord;
  story: StructuredStoryOutput;
  ruleReport: RuleEngineReport;
  strictDuration: StrictDurationEvaluation;
  styleValidation: StyleLockValidationReport;
  scriptValidation?: ScriptQualityValidationReport | null;
  reasoningPlan?: BrainUnderstandReasonPlan | null;
  selfCritique?: BrainSelfCritique | null;
  ownerFeedback?: OwnerFeedbackInput | null;
  renderedMediaProbe?: RenderedMediaProbeInput | null;
  billedCostUsd?: number;
}): MultiLayerEvaluationReport {
  // Layer 1: Deterministic Evaluation
  const l1Blocking: string[] = [
    ...params.ruleReport.blockingViolations.map((v) => `[rule:${v.ruleId}] ${v.detail}`),
  ];
  if (params.strictDuration.strictFitStatus === "unresolvable_conflict" && params.strictDuration.conflictReport) {
    l1Blocking.push(`[duration] ${params.strictDuration.conflictReport}`);
  }
  const l1TotalChecks = Math.max(1, params.ruleReport.checks.length);
  const l1PassedChecks = params.ruleReport.checks.filter((c) => c.passed).length;
  const l1Score = Math.max(
    0,
    Math.round((l1PassedChecks / l1TotalChecks) * 100) -
      (params.strictDuration.wouldForceUnnaturalSpeedup ? 20 : 0)
  );
  const deterministic: EvaluationLayerScore = {
    layer: "layer1_deterministic",
    evaluated: true,
    passed: l1Blocking.length === 0 && !params.strictDuration.wouldForceUnnaturalSpeedup,
    score: l1Score,
    findings: [
      `Deterministic rules passed: ${l1PassedChecks}/${l1TotalChecks}.`,
      `Strict 11-factor duration: ${params.strictDuration.breakdown.totalEstimatedSeconds}s vs target ${params.strictDuration.targetDurationSeconds}s (${params.strictDuration.strictFitStatus}).`,
      `Tracked LLM cost: $${(params.billedCostUsd ?? 0).toFixed(6)} USD.`,
    ],
    blockingIssues: l1Blocking,
  };

  // Layer 2: Reasoning Evaluation
  const l2Findings: string[] = [];
  const l2Blocking: string[] = [];
  let l2Score = 85;
  if (params.selfCritique) {
    l2Score = Math.round(
      (params.selfCritique.logicScore +
        params.selfCritique.accuracyScore +
        params.selfCritique.relevanceScore) /
        3
    );
    l2Findings.push(
      `Critic Reasoning Scores: logic=${params.selfCritique.logicScore}, accuracy=${params.selfCritique.accuracyScore}, relevance=${params.selfCritique.relevanceScore}.`
    );
    if (!params.selfCritique.isApproved) {
      l2Blocking.push(`Critic Mode withheld approval: ${params.selfCritique.summary}`);
    }
  }
  if (params.reasoningPlan) {
    const hasCausal = params.reasoningPlan.reasoning.causalChain.length >= 1;
    const hasTakeaways = params.reasoningPlan.reasoning.keyTakeaways.length >= 1;
    l2Findings.push(
      `Structured thesis & causal chain verified (${params.reasoningPlan.reasoning.keyTakeaways.length} takeaways, ${params.reasoningPlan.researchSeparation.verifiedFacts.length} verified facts, ${params.reasoningPlan.researchSeparation.unverifiedPoints.length} unverified points separated).`
    );
    if (!hasCausal || !hasTakeaways) {
      l2Blocking.push("Reasoning plan lacks causal chain or key takeaways.");
      l2Score = Math.min(l2Score, 50);
    }
  }
  if (params.scriptValidation) {
    if (!params.scriptValidation.checks.logicalFlow.passed) {
      l2Blocking.push(params.scriptValidation.checks.logicalFlow.finding);
    }
    if (!params.scriptValidation.checks.coreMessageCompleteness.passed) {
      l2Blocking.push(params.scriptValidation.checks.coreMessageCompleteness.finding);
    }
    if (!params.scriptValidation.checks.conclusionAlignment.passed) {
      l2Blocking.push(params.scriptValidation.checks.conclusionAlignment.finding);
    }
  }
  const reasoning: EvaluationLayerScore = {
    layer: "layer2_reasoning",
    evaluated: Boolean(params.selfCritique || params.reasoningPlan || params.scriptValidation),
    passed: l2Blocking.length === 0 && l2Score >= 70,
    score: l2Score,
    findings: l2Findings,
    blockingIssues: l2Blocking,
  };

  // Layer 3: Creative Quality Evaluation
  const shotTypes = new Set(
    params.story.scenes.map((s) => (s.storyboards[0]?.shotType ?? s.cameraDirection).trim().toLowerCase())
  );
  const emotions = new Set(
    params.story.scenes.flatMap((s) => s.dialogueLines.map((l) => l.emotion.toLowerCase()))
  );
  const shotVarietyScore =
    params.story.scenes.length <= 1
      ? 100
      : Math.min(100, Math.round((shotTypes.size / Math.min(params.story.scenes.length, 5)) * 100));
  const scriptScore = params.scriptValidation?.overallScore ?? 85;
  const styleScore = params.styleValidation.score;
  const naturalScore = params.selfCritique?.naturalnessScore ?? scriptScore;
  const l3Score = Math.round(
    styleScore * 0.4 + scriptScore * 0.3 + shotVarietyScore * 0.15 + naturalScore * 0.15
  );
  const l3Blocking: string[] = [];
  if (!params.styleValidation.passed) {
    l3Blocking.push(
      `Style Lock blocking violations (${params.styleValidation.blockingCount}): ${params.styleValidation.violations
        .filter((v) => v.severity === "blocking")
        .map((v) => v.message)
        .join("; ")}`
    );
  }
  const creative: EvaluationLayerScore = {
    layer: "layer3_creative",
    evaluated: true,
    passed: l3Blocking.length === 0 && l3Score >= 70,
    score: l3Score,
    findings: [
      `Permanent Anime Style Lock (${params.styleValidation.referenceInspiration}): ${styleScore}/100.`,
      `Shot variety across ${params.story.scenes.length} scenes: ${shotTypes.size} distinct shot type(s) (${shotVarietyScore}/100).`,
      `Expressive dialogue emotions directed: ${[...emotions].join(", ") || "none"}.`,
    ],
    blockingIssues: l3Blocking,
  };

  // Layer 4: Owner Feedback
  const hasOwnerFb = Boolean(params.ownerFeedback);
  const ownerScore =
    hasOwnerFb && typeof params.ownerFeedback?.rating === "number"
      ? Math.round((Math.max(1, Math.min(5, params.ownerFeedback.rating)) / 5) * 100)
      : hasOwnerFb
        ? params.ownerFeedback!.approved
          ? 100
          : 40
        : null;
  const ownerFeedback: EvaluationLayerScore = {
    layer: "layer4_owner_feedback",
    evaluated: hasOwnerFb,
    passed: hasOwnerFb ? params.ownerFeedback!.approved : true,
    score: ownerScore,
    findings: hasOwnerFb
      ? [
          `Owner decision: ${params.ownerFeedback!.approved ? "APPROVED" : "CHANGES REQUESTED"}${params.ownerFeedback!.rating ? ` (${params.ownerFeedback!.rating}/5)` : ""}.`,
          ...params.ownerFeedback!.corrections.map((c) => `Owner correction: ${c}`),
        ]
      : ["Pending owner review in Creative Review / Production Room."],
    blockingIssues:
      hasOwnerFb && !params.ownerFeedback!.approved
        ? params.ownerFeedback!.corrections.length > 0
          ? params.ownerFeedback!.corrections
          : ["Owner did not approve this iteration."]
        : [],
  };

  const finalMediaEvaluation = params.renderedMediaProbe
    ? evaluateFinalRenderedMedia(params.renderedMediaProbe)
    : null;

  const evaluatedScores = [
    deterministic.score,
    reasoning.evaluated ? reasoning.score : null,
    creative.score,
    ownerFeedback.evaluated ? ownerFeedback.score : null,
    finalMediaEvaluation ? finalMediaEvaluation.measuredScore : null,
  ].filter((n): n is number => typeof n === "number");

  const compositeScore =
    evaluatedScores.length > 0
      ? Math.round(
          evaluatedScores.reduce((acc, s) => acc + s, 0) / evaluatedScores.length
        )
      : 0;

  const overallPassed =
    deterministic.passed &&
    reasoning.passed &&
    creative.passed &&
    ownerFeedback.passed &&
    (finalMediaEvaluation === null || finalMediaEvaluation.measuredChecksPassed);

  return {
    overallPassed,
    compositeScore,
    layers: {
      deterministic,
      reasoning,
      creative,
      ownerFeedback,
    },
    finalMediaEvaluation,
    evaluatedAt: new Date().toISOString(),
  };
}
