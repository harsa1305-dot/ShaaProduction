import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  brainScriptDraftSchema,
  brainSelfCritiqueSchema,
  brainUnderstandReasonPlanSchema,
  resolvePermanentAnimeStyleLock,
  validatePermanentAnimeStyleLock,
} from "@/lib/brain";
import {
  normalizeAiInterruptionMode,
  normalizeAiSceneCharacterRole,
  sceneCharacterAssignmentSchema,
  structuredStoryOutputSchema,
} from "@/lib/creative/types";
import {
  buildEpisodeMotionPlan,
  classifyClipMotionCadence,
  DEFAULT_ANIME_MOTION_CONFIG,
} from "@/lib/production/anime-motion";
import {
  compileAnimeStyleLockedVideoPrompt,
  evaluateSceneMotionAndContinuityPlan,
} from "@/lib/production/anime-style-bible";
import {
  buildAudioSyncPlan,
  classifyAudioSilenceGaps,
  extractIntentionalPauseWindowsFromClips,
  parseFfmpegSilencedetectStderr,
} from "@/lib/production/audio-sync";
import { buildMotionFirstSceneArc } from "@/lib/production/cinematography-pacing";
import { planEpisodeClips } from "@/lib/production/clip-planner";
import {
  analyzeInterFrameMotionDeltas,
  buildVideoQualityGateReport,
  parseFfmpegFreezedetectStderr,
  parseTblendSignalstatsYavg,
} from "@/lib/production/video-quality-gate";
import {
  buildFfmpegAssemblyArgs,
  checkFfmpegAvailability,
  LocalFfmpegAssembler,
  normalizeBrandingSpec,
} from "@/lib/worker/ffmpeg-assembler";

const execFileAsync = promisify(execFile);

describe("Phase 30 — Anime Animation Quality, 24 FPS Default, Silence Gap Analyzer & Quality Gate", () => {
  it("1. defaults Anime Motion Engine to smooth_24fps while keeping 12-in-24 opt-in functional", () => {
    expect(DEFAULT_ANIME_MOTION_CONFIG.mode).toBe("smooth_24fps");
    expect(DEFAULT_ANIME_MOTION_CONFIG.characterCadenceFps).toBe(24);

    const defaultPlan = buildEpisodeMotionPlan([
      {
        clipOrder: 1,
        cameraDirection: "Medium shot on Vara",
        promptVisual: "Vara nods warmly and smiles",
        hasSpokenDialogue: true,
        dialogueWordCount: 6,
      },
      {
        clipOrder: 2,
        cameraDirection: "Over-the-shoulder shot on Neoz",
        promptVisual: "Neoz glances sideways and folds his arms",
        hasSpokenDialogue: true,
        dialogueWordCount: 5,
      },
    ]);
    expect(defaultPlan.config.mode).toBe("smooth_24fps");
    expect(defaultPlan.twosClipCount).toBe(0);
    expect(defaultPlan.smoothClipCount).toBe(2);
    expect(defaultPlan.clips.every((c) => c.ffmpegMotionFilters.join(",") === "fps=24")).toBe(
      true
    );

    // Explicit opt-in to auto_smart still applies selective 12-in-24 acting
    const optIn = classifyClipMotionCadence(
      {
        clipOrder: 1,
        cameraDirection: "Static medium framing",
        promptVisual: "Neoz lowers his gaze slowly",
        hasSpokenDialogue: false,
      },
      { mode: "auto_smart", targetOutputFps: 24 }
    );
    expect(optIn.treatment).toBe("character_acting_twos_12_in_24");
    expect(optIn.ffmpegMotionFilters).toEqual(["fps=12:round=near", "fps=24"]);
  });

  it("2. enforces Motion-First Active Scene Direction and blocks static zoom-only prompts", () => {
    const arc = buildMotionFirstSceneArc({
      durationSeconds: 6,
      characterSlugs: ["neoz", "vara", "yuji"],
      primarySpeakerSlug: "vara",
      primaryEmotion: "warm",
      beatRole: "development",
      hasSpokenDialogue: true,
    });
    expect(arc.compiledDirective).toMatch(/Motion Arc/);
    expect(arc.compiledDirective).toMatch(/Active Listener Reaction \(neoz, yuji\)/);
    expect(arc.compiledDirective).toMatch(/1–2 character focal framing/);

    const planned = planEpisodeClips({
      runKey: "phase30-motion-arc",
      targetDurationSeconds: 18,
      exportResolution: "1080p",
      aspectRatio: "9:16",
      scenes: [
        {
          sceneId: "s1",
          sceneNumber: 1,
          title: "Opening Hook",
          durationSeconds: 6,
          promptVisual:
            "Vara steps forward along the sunlit stone terrace and turns toward Neoz.",
          cameraDirection: "Slow push-in",
          environmentLock: "Sunlit classical stone terrace",
          continuityNotes: "Maintain warm afternoon rim light.",
          characterSlugs: ["vara", "neoz"],
          dialogueCues: [
            {
              id: "c1",
              speakerSlug: "vara",
              speakerName: "Vara",
              text: "Lihat puncak gunung di balik awan itu.",
              language: "id",
              startSec: 0.2,
              endSec: 5.2,
              emotion: "warm",
            },
          ],
          audioDirection: {
            mood: "wonder",
            bgmCue: "soft orchestral strings",
            sfxCues: ["gentle breeze"],
            ambientCue: "mountain wind",
            targetLufs: -14,
            nativeAudioEnabled: false,
          },
          subtitleDirection: {
            enabled: false,
            language: "id",
            position: "bottom_safe",
            speakerStyled: false,
            notes: "OFF by default",
          },
        },
        {
          sceneId: "s2",
          sceneNumber: 2,
          title: "Exchange",
          durationSeconds: 6,
          promptVisual:
            "Neoz narrows his eyes, shifts his shoulder, and gestures subtly with one hand.",
          cameraDirection: "Over-the-shoulder",
          environmentLock: "Sunlit classical stone terrace",
          continuityNotes: "Continue from previous gaze direction.",
          characterSlugs: ["neoz", "vara"],
          dialogueCues: [
            {
              id: "c2",
              speakerSlug: "neoz",
              speakerName: "Neoz",
              text: "Bukan cuma legenda, tempat itu punya sejarah panjang.",
              language: "id",
              startSec: 0.2,
              endSec: 5.4,
              emotion: "calm",
            },
          ],
          audioDirection: {
            mood: "focused",
            bgmCue: "low strings",
            sfxCues: [],
            ambientCue: "mountain wind",
            targetLufs: -14,
            nativeAudioEnabled: false,
          },
          subtitleDirection: {
            enabled: false,
            language: "id",
            position: "bottom_safe",
            speakerStyled: false,
            notes: "OFF by default",
          },
        },
        {
          sceneId: "s3",
          sceneNumber: 3,
          title: "Resolution",
          durationSeconds: 6,
          promptVisual:
            "Yuji leans into frame with an energetic grin, waving his hand as wind blows his silver hair.",
          cameraDirection: "Side profile pan",
          environmentLock: "Sunlit classical stone terrace",
          continuityNotes: "Closing energy.",
          characterSlugs: ["yuji", "vara"],
          dialogueCues: [
            {
              id: "c3",
              speakerSlug: "yuji",
              speakerName: "Yuji",
              text: "Ayo kita bedah kisahnya sampai tuntas sekarang!",
              language: "id",
              startSec: 0.2,
              endSec: 5.2,
              emotion: "excited",
            },
          ],
          audioDirection: {
            mood: "energetic",
            bgmCue: "uplifting resolve",
            sfxCues: [],
            ambientCue: "mountain wind",
            targetLufs: -14,
            nativeAudioEnabled: false,
          },
          subtitleDirection: {
            enabled: false,
            language: "id",
            position: "bottom_safe",
            speakerStyled: false,
            notes: "OFF by default",
          },
        },
      ],
    });

    expect(planned.clips.every((c) => c.promptVisual.includes("Motion Arc ("))).toBe(true);
    const report = evaluateSceneMotionAndContinuityPlan(planned.clips);
    expect(report.passed).toBe(true);
    expect(report.cameraZoomOnlyClipCount).toBe(0);

    // Reject a static zoom-only prompt with no physical character acting
    const badReport = evaluateSceneMotionAndContinuityPlan([
      {
        clipOrder: 1,
        promptVisual: "Static portrait of three heroes standing still with slow zoom.",
        cameraDirection: "Slow zoom",
        environmentLock: "Hall",
        characterSlugs: ["neoz", "vara", "yuji"],
      },
    ]);
    expect(badReport.passed).toBe(false);
    expect(badReport.cameraZoomOnlyClipCount).toBe(1);

    const compiled = compileAnimeStyleLockedVideoPrompt({
      sceneActionPrompt: planned.clips[0]!.promptVisual,
      characterLockLines: ["Vara: dark purple hair, purple flower"],
      environmentLock: "Sunlit terrace",
      cameraDirection: planned.clips[0]!.cameraDirection,
      aspectRatio: "9:16",
      hasVisualReferenceAnchor: true,
      motionMode: "smooth_24fps",
    });
    expect(compiled).toMatch(/Start -> Mid -> End/);
    expect(compiled).toMatch(/Smooth continuous 24 FPS/);
  });

  it("3. classifies 3-category silences accurately, trims technical trailing silence, and preserves intentional dramatic pauses", () => {
    // Reproduces real Dec 15 silencedetect pattern (1.38s dead air + 2.31s trailing EOF silence)
    const stderr = [
      "[silencedetect @ 0x1] silence_start: 5.09",
      "[silencedetect @ 0x1] silence_end: 6.47 | silence_duration: 1.38",
      "[silencedetect @ 0x1] silence_start: 30.57",
    ].join("\n");

    const parsed = parseFfmpegSilencedetectStderr(stderr, 32.88);
    expect(parsed).toHaveLength(2);
    expect(parsed[1]?.reachesEof).toBe(true);
    expect(parsed[1]?.durationSec).toBeCloseTo(2.31, 2);

    // Case A: No intentional pause marked -> trailing technical silence trimmed safely to 30.57 + 0.35 = 30.92s
    const withoutIntentional = classifyAudioSilenceGaps({
      silenceEvents: parsed,
      totalDurationSec: 32.88,
      intentionalPauseWindows: [],
    });
    expect(withoutIntentional.unintentionalSilenceCount).toBe(1);
    expect(withoutIntentional.technicalAudioGapCount).toBe(1);
    expect(withoutIntentional.intentionalPauseCount).toBe(0);
    expect(withoutIntentional.recommendedSafeTrimDurationSec).toBeCloseTo(30.92, 2);
    expect(withoutIntentional.trailingSilencePreservedAsIntentional).toBe(false);

    // Case B: AI Director marked ending dramatic pause -> PRESERVED (never trimmed!)
    const withIntentional = classifyAudioSilenceGaps({
      silenceEvents: parsed,
      totalDurationSec: 32.88,
      intentionalPauseWindows: [
        {
          startSec: 30.5,
          endSec: 32.88,
          reason: "Closing emotional dramatic pause",
          source: "director_cue_pause",
          clipOrder: 5,
        },
      ],
    });
    expect(withIntentional.intentionalPauseCount).toBe(1);
    expect(withIntentional.recommendedSafeTrimDurationSec).toBeNull();
    expect(withIntentional.trailingSilencePreservedAsIntentional).toBe(true);

    // Case C: Completely silent stream (0s..6s) is flagged as technical gap, NOT truncated
    const allSilent = classifyAudioSilenceGaps({
      silenceEvents: [{ startSec: 0, endSec: 6, durationSec: 6, reachesEof: true }],
      totalDurationSec: 6,
      intentionalPauseWindows: [],
    });
    expect(allSilent.technicalAudioGapCount).toBe(1);
    expect(allSilent.recommendedSafeTrimDurationSec).toBeNull();

    // Pause window extractor picks up visual-only scenes + cue pauseAfterMs >= 400ms
    const extracted = extractIntentionalPauseWindowsFromClips([
      {
        clipOrder: 1,
        startOffsetSeconds: 0,
        durationSeconds: 6,
        dialogueCues: [
          {
            id: "l1",
            speakerSlug: "neoz",
            speakerName: "Neoz",
            text: "Tunggu sebentar...",
            language: "id",
            startSec: 0.2,
            endSec: 2.5,
            pauseAfterMs: 1200,
          },
        ],
      },
      {
        clipOrder: 2,
        startOffsetSeconds: 6,
        durationSeconds: 5,
        dialogueCues: [],
      },
    ]);
    expect(extracted.some((w) => w.source === "director_cue_pause")).toBe(true);
    expect(extracted.some((w) => w.source === "visual_only_scene" && w.startSec === 6)).toBe(
      true
    );
  });

  it("4. reports honest lip-sync disclosure in audio-sync and detects twos stutter vs smooth 24 FPS in motion gate", () => {
    const syncPlan = buildAudioSyncPlan({
      audioMode: "voice_bible_tts_mix",
      clips: [
        {
          clipOrder: 1,
          sceneId: "s1",
          startOffsetSeconds: 0,
          durationSeconds: 6,
          dialogueCues: [
            {
              id: "c1",
              speakerSlug: "vara",
              speakerName: "Vara",
              text: "Halo singkat.",
              language: "id",
              startSec: 0.2,
              endSec: 2.0,
            },
          ],
        },
      ],
      segments: [],
    });
    expect(syncPlan.diagnostics.lipSyncStatus).toBe("data_unavailable");
    expect(syncPlan.diagnostics.lipSyncCapabilityMode).toBe("prompt_guided_non_phoneme");
    expect(syncPlan.diagnostics.lipSyncNote).toMatch(/MiniMax-H3 does not accept external MP3/i);
    expect(
      syncPlan.diagnostics.issues.some((i) => i.code === "UNINTENTIONAL_CLIP_TAIL_SILENCE")
    ).toBe(true);

    // Motion delta parser + alternating 12-in-24 stutter detector
    const twosPattern = [
      6.13, 0.66, 8.2, 0.52, 7.24, 0.48, 6.8, 0.55, 7.1, 0.42, 6.9, 0.5, 7.3, 0.44, 6.5, 0.49,
      7.0, 0.51,
    ];
    const twosMetrics = analyzeInterFrameMotionDeltas(twosPattern, {
      motionMode: "smooth_24fps",
    });
    expect(twosMetrics.unintendedTwosStutter).toBe(true);
    expect(twosMetrics.twosAlternationRatio).toBeGreaterThan(0.8);

    const smoothPattern = [
      3.8, 4.1, 3.9, 4.4, 4.0, 3.7, 4.2, 4.5, 3.9, 4.1, 4.3, 3.8, 4.0, 4.2, 4.1, 3.9, 4.3, 4.0,
    ];
    const smoothMetrics = analyzeInterFrameMotionDeltas(smoothPattern, {
      motionMode: "smooth_24fps",
    });
    expect(smoothMetrics.unintendedTwosStutter).toBe(false);
    expect(smoothMetrics.suspectedSlideshow).toBe(false);

    const parsedYavg = parseTblendSignalstatsYavg(
      "frame:0 pts:0\nlavfi.signalstats.YAVG=4.25\nlavfi.signalstats.YAVG=3.91\n"
    );
    expect(parsedYavg).toEqual([4.25, 3.91]);

    const freezes = parseFfmpegFreezedetectStderr(
      "[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 1.5\n[freezedetect @ 0x1] lavfi.freezedetect.freeze_duration: 2.2\n[freezedetect @ 0x1] lavfi.freezedetect.freeze_end: 3.7\n",
      10
    );
    expect(freezes).toHaveLength(1);
    expect(freezes[0]?.durationSec).toBe(2.2);

    const report = buildVideoQualityGateReport({
      width: 1080,
      height: 1920,
      fps: 24,
      videoDurationSeconds: 10,
      audioDurationSeconds: 10,
      avSyncDriftSeconds: 0.02,
      hasAudioStream: true,
      audioMode: "voice_bible_tts_mix",
      motionMode: "smooth_24fps",
      motionMetrics: smoothMetrics,
      freezeEvents: [],
      silenceAnalysis: null,
      trailingSilenceTrimmedSeconds: 1.8,
      probesExecuted: {
        ffprobe: true,
        motionDeltaTblend: true,
        freezeDetect: true,
        silenceDetect: true,
      },
    });
    expect(report.status).toBe("pass");
    expect(report.lipSyncAssessment.fabricatedScore).toBe(false);
    expect(report.manualOwnerReviewRequired).toBe(true);
    expect(report.trailingSilenceTrimmedSeconds).toBe(1.8);
  });

  it("5. keeps TS and standalone ESM worker 100% aligned on safe lower-third branding, -t duration cap, and quality gate helpers", async () => {
    const workerHref = pathToFileURL(
      path.resolve(process.cwd(), "scripts/ffmpeg-worker.mjs")
    ).href;
    const gateHref = pathToFileURL(
      path.resolve(process.cwd(), "scripts/lib/video-quality-gate.mjs")
    ).href;
    const worker = (await import(/* @vite-ignore */ workerHref)) as {
      buildFfmpegArgs: (params: Record<string, unknown>) => { args: string[] };
    };
    const gateEsm = (await import(/* @vite-ignore */ gateHref)) as {
      classifyAudioSilenceGaps: (params: Record<string, unknown>) => {
        recommendedSafeTrimDurationSec: number | null;
      };
    };

    const tsBuilt = buildFfmpegAssemblyArgs({
      concatListPath: "C:/tmp/concat.txt",
      outputPath: "C:/tmp/out.mp4",
      exportResolution: "720p",
      aspectRatio: "9:16",
      fps: 24,
      totalDurationSeconds: 32.88,
      effectiveDurationCapSeconds: 30.92,
      fontFile: null,
    });
    const mjsBuilt = worker.buildFfmpegArgs({
      concatListPath: "C:/tmp/concat.txt",
      outputPath: "C:/tmp/out.mp4",
      exportResolution: "720p",
      aspectRatio: "9:16",
      fps: 24,
      totalDurationSeconds: 32.88,
      effectiveDurationCapSeconds: 30.92,
      fontFile: null,
    });

    const tsVf = tsBuilt.args[tsBuilt.args.indexOf("-vf") + 1] ?? "";
    const mjsVf = mjsBuilt.args[mjsBuilt.args.indexOf("-vf") + 1] ?? "";

    // Ending branding stays horizontally centered in safe lower-third (h-text_h-128), NOT mid-torso (h-text_h)/2
    expect(tsVf).toContain("y=h-text_h-128");
    expect(mjsVf).toContain("y=h-text_h-128");
    expect(tsVf).not.toContain("y=(h-text_h)/2");
    expect(mjsVf).not.toContain("y=(h-text_h)/2");
    expect(tsVf).toContain("between(t,27.42,30.92)");
    expect(mjsVf).toContain("between(t,27.42,30.92)");

    // Safe duration cap passed via -t
    expect(tsBuilt.args).toContain("-t");
    expect(tsBuilt.args[tsBuilt.args.indexOf("-t") + 1]).toBe("30.920");
    expect(mjsBuilt.args).toContain("-t");
    expect(mjsBuilt.args[mjsBuilt.args.indexOf("-t") + 1]).toBe("30.920");

    // Parity check between TS and ESM silence classifier
    const esmSilence = gateEsm.classifyAudioSilenceGaps({
      silenceEvents: [{ startSec: 30.57, endSec: 32.88, durationSec: 2.31, reachesEof: true }],
      totalDurationSec: 32.88,
      intentionalPauseWindows: [],
    });
    expect(esmSilence.recommendedSafeTrimDurationSec).toBeCloseTo(30.92, 2);
  });

  it("6. executes real local synthetic FFmpeg trim & dramatic-pause preservation + measurable quality gate ($0.00)", async () => {
    const avail = await checkFfmpegAvailability();
    if (!avail.available) {
      return;
    }

    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "shaa-phase30-gate-"));
    try {
      const clipPath = path.join(tmpRoot, "clip-01.mp4");
      // 8s moving synthetic 24 FPS video + 5.2s tone followed by 2.8s trailing silence
      await execFileAsync(
        avail.binaryPath,
        [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-f",
          "lavfi",
          "-i",
          "testsrc2=size=640x360:rate=24:duration=8",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=440:sample_rate=48000:duration=5.2",
          "-filter_complex",
          "[1:a]apad=whole_dur=8.0,atrim=0:8.0,asetpts=N/SR/TB[a]",
          "-map",
          "0:v",
          "-map",
          "[a]",
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          "-b:a",
          "128k",
          clipPath,
        ],
        { shell: false, timeout: 30_000, windowsHide: true }
      );

      const assembler = new LocalFfmpegAssembler({ binaryPath: avail.binaryPath });

      // Run A: No intentional pause -> dead trailing silence (~2.8s) safely trimmed to ~5.55s
      const resTrimmed = await assembler.assemble({
        workDir: tmpRoot,
        outputPath: path.join(tmpRoot, "out-trimmed.mp4"),
        clips: [{ clipOrder: 1, localPath: clipPath, durationSeconds: 8 }],
        nativeResolution: "768P",
        exportResolution: "720p",
        aspectRatio: "16:9",
        fps: 24,
        targetLufs: -14,
        clipCrossfadeSeconds: 0,
        audioMode: "minimax_h3_native",
        motionConfig: { mode: "smooth_24fps", targetOutputFps: 24 },
        trimTechnicalTrailingSilence: true,
        intentionalPauseWindows: [],
        branding: normalizeBrandingSpec({ endingWindowSeconds: 2.5 }),
      });

      expect(resTrimmed.realFfmpegExecuted).toBe(true);
      expect(resTrimmed.trailingSilenceTrimmedSeconds).toBeGreaterThan(1.5);
      expect(resTrimmed.totalDurationSeconds).toBeLessThan(6.2);
      expect(resTrimmed.totalDurationSeconds).toBeGreaterThan(5.1);
      expect(resTrimmed.qualityGate?.probesExecuted.motionDeltaTblend).toBe(true);
      expect(resTrimmed.qualityGate?.probesExecuted.silenceDetect).toBe(true);
      expect(resTrimmed.qualityGate?.motionMetrics?.unintendedTwosStutter).toBe(false);
      expect(resTrimmed.qualityGate?.lipSyncAssessment.fabricatedScore).toBe(false);
      expect(resTrimmed.qualityGate?.manualOwnerReviewRequired).toBe(true);

      // Run B: Intentional dramatic pause at ending (5.0s..8.0s) -> PRESERVED intact (~8.0s)!
      const resPreserved = await assembler.assemble({
        workDir: tmpRoot,
        outputPath: path.join(tmpRoot, "out-preserved.mp4"),
        clips: [{ clipOrder: 1, localPath: clipPath, durationSeconds: 8 }],
        nativeResolution: "768P",
        exportResolution: "720p",
        aspectRatio: "16:9",
        fps: 24,
        targetLufs: -14,
        clipCrossfadeSeconds: 0,
        audioMode: "minimax_h3_native",
        motionConfig: { mode: "smooth_24fps", targetOutputFps: 24 },
        trimTechnicalTrailingSilence: true,
        intentionalPauseWindows: [
          {
            startSec: 5.0,
            endSec: 8.0,
            reason: "Intentional closing dramatic silence",
            source: "director_cue_pause",
            clipOrder: 1,
          },
        ],
        branding: normalizeBrandingSpec({ endingWindowSeconds: 2.5 }),
      });

      expect(resPreserved.trailingSilenceTrimmedSeconds).toBe(0);
      expect(resPreserved.totalDurationSeconds).toBeGreaterThan(7.5);
      expect(resPreserved.qualityGate?.silenceAnalysis?.trailingSilencePreservedAsIntentional).toBe(
        true
      );
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    }
  }, 60_000);

  it("7. normalizes DeepSeek AI enum synonyms (listener/reactor/co-host/etc.) cleanly while keeping strict validation for bad durations & API inputs", () => {
    // Reproduces exact reported failure: DeepSeek emitting "listener", "reactor", "co-host", "partner", "speaker"
    expect(normalizeAiSceneCharacterRole("listener")).toBe("supporting");
    expect(normalizeAiSceneCharacterRole("active_listener")).toBe("supporting");
    expect(normalizeAiSceneCharacterRole("reactor")).toBe("supporting");
    expect(normalizeAiSceneCharacterRole("partner")).toBe("supporting");
    expect(normalizeAiSceneCharacterRole("co-host")).toBe("presenter");
    expect(normalizeAiSceneCharacterRole("primary_speaker")).toBe("lead");
    expect(normalizeAiSceneCharacterRole("voiceover")).toBe("narrator");
    expect(normalizeAiSceneCharacterRole("extra")).toBe("cameo");
    expect(normalizeAiInterruptionMode("overlap")).toBe("overlap_interrupt");
    expect(normalizeAiInterruptionMode("quick_turn")).toBe("tight_turn");
    expect(normalizeAiInterruptionMode("normal")).toBe("none");

    // Full storyboard payload matching the real DeepSeek Stage 8 response pattern
    const parsedStory = structuredStoryOutputSchema.parse({
      title: "Misteri Puncak Olympus",
      synopsis: "Vara, Neoz, dan Yuji menelusuri jejak mitologi Yunani di reruntuhan batu kuno.",
      hook: "Angin pegunungan menyapu pilar marmer tinggi di balik awan.",
      storyOutline: "Pengenalan mitologi Yunani, peran dewa Olympus, dan maknanya bagi sejarah.",
      conflict: "Banyak versi legenda saling bertolak belakang antara mitos dan fakta arkeologi.",
      plotTwist: "Kuil tertua ternyata dibangun jauh sebelum kisah epik ditulis.",
      climax: "Cahaya senja membelah awan di puncak batu kuno.",
      ending: "Ketiganya merangkum warisan sejarah Yunani Kuno dengan jernih.",
      researchSources: [
        {
          title: "Invalid Local Citation",
          sourceUrl: "not-a-valid-url",
          summary: "Should be filtered cleanly without failing storyboard parse.",
        },
        {
          title: "Mount Olympus Archaeology",
          sourceUrl: "https://example.org/olympus",
          summary: "Overview of ancient Greek archaeological findings.",
          keyFacts: ["Gunung Olympus adalah puncak tertinggi di Yunani."],
          verified: true,
        },
      ],
      newCharacters: [
        {
          slug: "Greek Guide",
          name: "Pemandu Lokal",
          role: "npc_mentor",
          description: "Pemandu sejarah ramah di lereng Olympus.",
          faceSpec: "Wajah tegas ramah dengan garis senyum.",
          hairSpec: "Rambut cokelat tua bergelombang pendek.",
          eyeSpec: "Mata cokelat hangat.",
          bodyProportions: "Proporsi anime dewasa standar.",
          outfitSpec: "Rompi lapangan krem dan kemeja linen.",
          personalitySpec: "Tenang dan berpengetahuan luas.",
          accentColor: "amber",
        },
      ],
      environments: [
        {
          name: "Teras Pilar Olympus",
          architectureSpec: "Pilar marmer klasik retak di tepi tebing berkabut.",
          layoutSpec: "Jalan batu terbuka menghadap jurang awan.",
          lightingSpec: "Cahaya sore dramatis dengan rim light emas.",
          colorPalette: "Emas senja, batu abu hangat, langit biru tua.",
        },
      ],
      scenes: [
        {
          sceneNumber: 1,
          title: "Pembuka di Tebing Awan",
          durationSeconds: 6.4,
          environmentName: "Teras Pilar Olympus",
          promptVisual:
            "Vara melangkah ke tepi teras batu dan menoleh pada Neoz sambil angin menggerakkan rambutnya.",
          cameraDirection: "Over-the-shoulder push in",
          actingDirection: {
            expression: "Antusias lalu serius",
            posture: "Condong ke depan sambil menunjuk puncak",
            pacing: "Natural 24 FPS",
          },
          dialogueLines: [
            {
              id: 1,
              speakerSlug: "vara",
              speakerName: "Vara",
              text: "Di balik awan ini, kisah para dewa Olympus dimulai.",
              startSec: 0.2,
              endSec: 5.2,
              emotion: "",
              pauseBeforeMs: 150.4,
              pauseAfterMs: 300.2,
              interruptionMode: "quick",
              faceSafeZone: "bottom",
            },
            {
              id: "empty_silent",
              speakerSlug: "neoz",
              speakerName: "Neoz",
              text: "   ",
              startSec: 5.2,
              endSec: 5.8,
            },
          ],
          audioDirection: {
            mood: "epic",
            bgmCue: "dramatic strings",
            sfxCues: ["mountain wind"],
            ambientCue: "high altitude breeze",
            nativeAudioEnabled: false,
          },
          subtitleDirection: {
            position: "upper",
            speakerStyled: false,
            notes: "Subtitles disabled by default",
          },
          continuityNotes: "Jaga arah cahaya matahari sore.",
          characterSlugs: ["vara", "neoz"],
          characterAssignments: [
            {
              characterSlug: "Vara",
              characterId: "vara",
              role: "primary_speaker",
              actingNotes: "Berbicara hangat sambil menunjuk ke langit",
              interactionNotes: "Menatap Neoz",
            },
            {
              characterSlug: "Neoz",
              characterId: "not-a-uuid",
              role: "listener",
              actingNotes: "Mengangguk tipis dengan tatapan tajam",
              interactionNotes: "Merespons ucapan Vara secara platonik",
            },
          ],
          inputMode: "last_frame_i2v",
          storyboards: [
            {
              panelOrder: 1,
              shotType: "Over-the-shoulder",
              framingNotes: "Vara di kiri tengah, bahu Neoz di foreground kanan",
              actionDescription: "Vara berbalik dan menunjuk puncak gunung saat Neoz mengangguk.",
            },
          ],
        },
      ],
    });

    expect(parsedStory.scenes[0]?.durationSeconds).toBe(6);
    expect(parsedStory.scenes[0]?.characterAssignments[0]?.role).toBe("lead");
    expect(parsedStory.scenes[0]?.characterAssignments[1]?.role).toBe("supporting");
    expect(parsedStory.scenes[0]?.characterAssignments[1]?.characterId).toBeNull();
    expect(parsedStory.scenes[0]?.dialogueLines).toHaveLength(1);
    expect(parsedStory.scenes[0]?.dialogueLines[0]?.interruptionMode).toBe("tight_turn");
    expect(parsedStory.scenes[0]?.dialogueLines[0]?.emotion).toBe("neutral");
    expect(parsedStory.scenes[0]?.inputMode).toBe("input_reference");
    expect(parsedStory.scenes[0]?.subtitleDirection.position).toBe("top_safe");
    expect(parsedStory.newCharacters[0]?.role).toBe("supporting");
    expect(parsedStory.newCharacters[0]?.accentColor).toBe("#38BDF8");
    expect(parsedStory.researchSources).toHaveLength(1);

    // Intermediate AI Brain schemas normalize benign synonyms cleanly too
    const parsedPlan = brainUnderstandReasonPlanSchema.parse({
      understanding: {
        goal: "Menjelaskan mitologi Yunani secara dramatis",
        topic: "Mitologi Yunani",
        targetAudience: "Penonton YouTube & TikTok umum",
        contentType: "documentary",
        narrativeTone: "Dramatis dan informatif",
      },
      researchSeparation: {
        researchNeeded: true,
        verifiedFacts: ["Olympus terletak di Yunani utara.", ""],
        assumptions: [""],
        unverifiedPoints: [],
      },
      reasoning: {
        coreThesis: "Mitologi Yunani membentuk fondasi budaya Barat modern.",
        keyTakeaways: ["Mengenal dewa utama Olympus"],
        causalChain: ["Tradisi lisan melahirkan epos Yunani"],
        deliveryOrder: ["Hook", "Inti", "Penutup"],
        conclusionSummary: "Kisah Olympus terus relevan hingga kini.",
      },
      narrativePlan: {
        hookSummary: "Membuka di puncak gunung berkabut.",
        bodyChapters: ["Asal-usul 12 Dewa Olympus"],
        closingSummary: "Merangkum pengaruhnya di era modern.",
        sceneBlueprints: [
          {
            sceneNumber: 1,
            section: "intro",
            allocatedSeconds: 6,
            beatObjective: "Menarik perhatian penonton seketika.",
            keyPointDelivered: "Pengantar puncak Olympus.",
            environmentIdea: "Teras batu marmer di balik awan senja.",
          },
        ],
      },
    });
    expect(parsedPlan.understanding.contentType).toBe("informational");
    expect(parsedPlan.narrativePlan.sceneBlueprints[0]?.section).toBe("hook");
    expect(parsedPlan.researchSeparation.verifiedFacts).toHaveLength(1);

    const parsedDraft = brainScriptDraftSchema.parse({
      scenes: [
        {
          sceneNumber: 1,
          title: "Pembuka",
          section: "opening",
          allocatedSeconds: 6,
          beatObjective: "Memperkenalkan latar Olympus.",
          dialogueLines: [
            {
              id: 1,
              speakerSlug: "vara",
              speakerName: "Vara",
              text: "Tahukah kamu kisah puncak ini?",
              emotion: "",
              interruptionMode: "overlap",
            },
          ],
        },
      ],
    });
    expect(parsedDraft.scenes[0]?.section).toBe("hook");
    expect(parsedDraft.scenes[0]?.dialogueLines[0]?.interruptionMode).toBe("overlap_interrupt");

    const parsedCritique = brainSelfCritiqueSchema.parse({
      logicScore: 90,
      accuracyScore: 92,
      relevanceScore: 95,
      naturalnessScore: 88,
      isApproved: true,
      durationAssessment: "good",
      issuesFound: [
        {
          category: "pacing",
          severity: "minor",
          sceneNumber: 1,
          description: "Sedikit terlalu cepat di awal kalimat.",
          fixInstruction: "Tambahkan jeda napas tipis sebelum baris kedua.",
        },
      ],
      summary: "Naskah sudah solid dan natural.",
    });
    expect(parsedCritique.durationAssessment).toBe("optimal");
    expect(parsedCritique.issuesFound[0]?.category).toBe("duration");
    expect(parsedCritique.issuesFound[0]?.severity).toBe("warning");

    // Strict invariants remain ENFORCED: out-of-range duration (>12s) and direct API input invalid role still fail!
    expect(
      structuredStoryOutputSchema.safeParse({
        ...parsedStory,
        scenes: [{ ...parsedStory.scenes[0], durationSeconds: 25 }],
      }).success
    ).toBe(false);
    expect(
      sceneCharacterAssignmentSchema.safeParse({
        characterSlug: "neoz",
        role: "listener",
      }).success
    ).toBe(false);
  });

  it("8. eliminates platonic Neoz+Vara false positives on negative guardrails & benign phrases while still blocking genuine romance", () => {
    const lock = resolvePermanentAnimeStyleLock({
      contentType: "informational",
      genres: ["History"],
      ideaPrompt: "Mitologi Yunani kuno",
      aspectRatio: "9:16",
    });

    const makeStoryWithPrompt = (promptVisual: string) =>
      structuredStoryOutputSchema.parse({
        title: "Mitologi Yunani Kuno",
        synopsis: "Mengulas mitologi Yunani secara dramatis dan faktual.",
        hook: "Awan senja menyelimuti pilar marmer Olympus.",
        storyOutline: "Sejarah mitologi Yunani dan para dewa Olympus.",
        conflict: "Berbagai versi mitos sering membingungkan pembaca modern.",
        plotTwist: "Banyak simbol mitologi bertahan sampai budaya modern.",
        climax: "Cahaya emas membelah awan di puncak gunung.",
        ending: "Penutup yang jernih dan berkesan.",
        environments: [
          {
            name: "Teras Pilar Olympus",
            architectureSpec: "Pilar marmer klasik di tepi tebing berkabut.",
            layoutSpec: "Pelataran batu terbuka.",
            lightingSpec: "Cahaya dramatis dengan rim light emas.",
            colorPalette: "Emas senja, batu abu, biru tua.",
          },
        ],
        scenes: [
          {
            sceneNumber: 7,
            title: "Penjelasan Mitologi",
            durationSeconds: 6,
            environmentName: "Teras Pilar Olympus",
            promptVisual,
            cameraDirection: "Over-the-shoulder medium",
            actingDirection: {
              expression: "Fokus dan hangat",
              posture: "Berdiri tegak sambil menggerakkan tangan",
              pacing: "Natural 24 FPS",
            },
            dialogueLines: [
              {
                id: "s7_l1",
                speakerSlug: "vara",
                speakerName: "Vara",
                text: "Kisah ini tetap dikenang sepanjang sejarah.",
                startSec: 0.2,
                endSec: 5.0,
              },
            ],
            audioDirection: {
              mood: "dramatic",
              bgmCue: "orchestral strings",
              sfxCues: [],
              ambientCue: "wind",
              nativeAudioEnabled: false,
            },
            subtitleDirection: {
              position: "bottom_safe",
              speakerStyled: false,
              notes: "OFF by default",
            },
            continuityNotes: "Maintain consistent lighting.",
            characterSlugs: ["neoz", "vara"],
            characterAssignments: [
              { characterSlug: "vara", role: "presenter" },
              { characterSlug: "neoz", role: "supporting" },
            ],
            inputMode: "images",
            storyboards: [
              {
                panelOrder: 1,
                shotType: "Over-the-shoulder",
                framingNotes: "Vara di kiri, Neoz di kanan.",
                actionDescription: "Vara menjelaskan sementara Neoz mengangguk.",
              },
            ],
          },
        ],
      });

    // Benign / obedient prompts MUST NOT false-trigger platonic_canon_violation
    const benignPrompts = [
      "Neoz and Vara stand across the stone terrace (strictly platonic, no romance) while discussing history.",
      "Neoz dan Vara tetap platonik tanpa romansa saat menatap langit senja.",
      "Neoz takes a couple of steps behind Vara and gestures toward the marble columns.",
      "Vara explains the ancient Greek legend of Aphrodite, goddess of romance, with calm authority.",
    ];
    for (const p of benignPrompts) {
      const report = validatePermanentAnimeStyleLock(makeStoryWithPrompt(p), lock, {
        topicText: "Mitologi Yunani",
      });
      const hasPlatonicViolation = report.violations.some(
        (v) => v.category === "platonic_canon_violation"
      );
      expect(hasPlatonicViolation).toBe(false);
    }

    // Genuine romantic violations between Neoz & Vara MUST STILL BE BLOCKED
    const forbiddenPrompts = [
      "Neoz kisses Vara romantically under the sunset.",
      "Neoz dan Vara pacaran dan berjalan berpegangan tangan.",
      "Vara flirts with Neoz while blushing deeply.",
      "Neoz and Vara are portrayed as a romantic couple.",
    ];
    for (const p of forbiddenPrompts) {
      const report = validatePermanentAnimeStyleLock(makeStoryWithPrompt(p), lock, {
        topicText: "Mitologi Yunani",
      });
      const hasPlatonicViolation = report.violations.some(
        (v) => v.category === "platonic_canon_violation"
      );
      expect(hasPlatonicViolation).toBe(true);
    }
  });
});
