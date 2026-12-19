import path from "node:path";
import { pathToFileURL } from "node:url";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { compileAnimeStyleLockedVideoPrompt } from "@/lib/production/anime-style-bible";
import { buildSpokenDialogueCueSummary } from "@/lib/production/character-continuity";
import {
  ProductionOrchestrator,
  type EnqueueProductionJobInput,
  type PersistedProductionJobRecord,
  type ProductionStore,
} from "@/lib/production/orchestrator";
import type {
  ProductionClipRecord,
  ProductionRunRecord,
} from "@/lib/production/types";
import {
  buildFfmpegAssemblyArgs,
  computeNonOverlappingTrackStartSeconds,
} from "@/lib/worker/ffmpeg-assembler";

const mockRequireVerifiedOwnerApi = vi.fn();
const mockLoadProductionRoomSnapshot = vi.fn();
const mockCreatePlannedRun = vi.fn();
const mockAssertServerApprovalGate = vi.fn();
const mockDispatchClips = vi.fn();

vi.mock("@/lib/supabase/owner-auth", () => ({
  requireVerifiedOwnerApi: (...args: unknown[]) => mockRequireVerifiedOwnerApi(...args),
}));

vi.mock("@/lib/production/production-repository", () => ({
  createServerProductionOrchestrator: () => ({
    createPlannedRun: (...args: unknown[]) => mockCreatePlannedRun(...args),
    assertServerApprovalGate: (...args: unknown[]) => mockAssertServerApprovalGate(...args),
    dispatchClips: (...args: unknown[]) => mockDispatchClips(...args),
  }),
  loadProductionRoomSnapshot: (...args: unknown[]) => mockLoadProductionRoomSnapshot(...args),
}));

vi.mock("@/lib/providers/owner-selection-repository", () => ({
  loadOwnerProviderSelection: vi.fn().mockResolvedValue({
    videoProvider: "kiosapi",
    videoModel: "MiniMax-H3",
    ttsProvider: "kiosapi_id",
    ttsModel: "xai/grok-tts",
  }),
  saveOwnerProviderSelection: vi.fn().mockResolvedValue(undefined),
  buildClientSafeDefaultSelection: vi.fn().mockReturnValue({
    videoProvider: "kiosapi",
    videoModel: "MiniMax-H3",
    ttsProvider: "kiosapi_id",
    ttsModel: "xai/grok-tts",
  }),
}));

const OWNER_ID = "00000000-0000-4000-8000-000000000001";
const PROJECT_ID = "3d8d0ff7-6e41-4fdc-ae46-7cccd2d2a3fe";
const RUN_ID = "49fe059e-838f-4d37-a177-91513facfcd9";

function makeCompletedRun(audioMode: "minimax_h3_native" | "voice_bible_tts_mix"): ProductionRunRecord {
  return {
    id: RUN_ID,
    userId: OWNER_ID,
    projectId: PROJECT_ID,
    episodeId: null,
    approvalId: "00000000-0000-4000-8000-000000000050",
    parentJobId: "00000000-0000-4000-8000-000000000060",
    idempotencyKey: "prod-run:test:v1",
    title: "mitologi yunani",
    storySummary: "Ringkasan",
    status: "processing",
    stage: "generating_clips",
    targetDurationSeconds: 16,
    plannedDurationSeconds: 16,
    exportResolution: "1080p",
    nativeResolution: "768P",
    resolutionDisclosure: "768P -> 1080p",
    aspectRatio: "9:16",
    fps: 24,
    dialogueLanguage: "id",
    audioMode,
    estimatedCostUsd: 1.0,
    estimatedCostIdr: 0,
    actualCostUsd: 1.0,
    actualCostIdr: 0,
    totalClips: 2,
    completedClips: 2,
    failedClips: 0,
    reconcilingClips: 0,
    progress: 80,
    finalVideoAssetId: null,
    teaserVideoAssetId: null,
    subtitleId: null,
    isMockRun: false,
    diagnostics: {},
    errorCode: null,
    errorMessage: null,
    startedAt: "2026-12-19T14:00:00.000Z",
    completedAt: null,
    createdAt: "2026-12-19T14:00:00.000Z",
    updatedAt: "2026-12-19T14:05:00.000Z",
  };
}

function makeCompletedClips(): ProductionClipRecord[] {
  return [1, 2].map((order) => ({
    id: `clip-${order}`,
    userId: OWNER_ID,
    productionRunId: RUN_ID,
    projectId: PROJECT_ID,
    sceneId: `scene-${order}`,
    clipOrder: order,
    idempotencyKey: `clip-${order}`,
    sceneTitle: `Scene ${order}`,
    promptVisual: "Neoz speaks dramatically on cliff.",
    cameraDirection: "Wide establishing shot",
    environmentLock: "Aegean cliff",
    durationSeconds: 8,
    continuityMode: "reference_images",
    continuityFromClipId: null,
    lastFrameStoragePath: null,
    characterSlugs: ["neoz"],
    referenceImagePaths: [],
    dialogueCues: [
      {
        id: `d-${order}`,
        speakerSlug: "neoz",
        speakerName: "Neoz",
        text: "Dari mana asal semesta para dewa Yunani?",
        language: "id",
        startSec: 0.2,
        endSec: 4.0,
      },
    ],
    audioDirection: {
      mood: "dramatic",
      bgmCue: "Low orchestral strings",
      sfxCues: ["ocean waves", "thunder"],
      ambientCue: "Coastal wind",
      targetLufs: -14,
      nativeAudioEnabled: true,
    },
    subtitleDirection: {
      enabled: false,
      language: "id",
      stylePreset: "anime_yellow_outline",
      position: "bottom_safe",
      speakerStyled: true,
      notes: "",
    },
    status: "completed",
    boundProvider: "kiosapi",
    videoProviderJobId: `vp-${order}`,
    childJobId: `job-${order}`,
    videoAssetId: `asset-${order}`,
    storageBucket: "clips",
    storagePath: `${OWNER_ID}/runs/${RUN_ID}/clip-00${order}-kiosapi.mp4`,
    archivedFromSecondary: false,
    estimatedCostUsd: 0.5,
    estimatedCostIdr: 0,
    actualCostUsd: 0.5,
    actualCostIdr: 0,
    attemptCount: 1,
    errorCode: null,
    errorMessage: null,
    createdAt: "2026-12-19T14:00:00.000Z",
    updatedAt: "2026-12-19T14:05:00.000Z",
    completedAt: "2026-12-19T14:05:00.000Z",
  }));
}

describe("Phase 31 — Native Audio Default (21:18 Quality Lock), Voice Isolation & TTS Anti-Overlap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("1. defaults POST /api/production/start to minimax_h3_native even when paid voice generation is enabled", async () => {
    const prevVideo = process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION;
    const prevVoice = process.env.SHAA_ENABLE_PAID_VOICE_GENERATION;
    const prevKey = process.env.MINIMAX_API_KEY;
    try {
      process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION = "true";
      process.env.SHAA_ENABLE_PAID_VOICE_GENERATION = "true";
      process.env.MINIMAX_API_KEY = "test-minimax-key";

      mockRequireVerifiedOwnerApi.mockResolvedValue({
        ok: true,
        ownerId: OWNER_ID,
        email: "owner@shaaproduction.local",
      });
      mockLoadProductionRoomSnapshot.mockResolvedValue({
        project: {
          id: PROJECT_ID,
          title: "mitologi yunani",
          storySummary: "Ringkasan",
          targetDurationSeconds: 60,
          targetResolution: "1080p",
          generationResolution: "768P",
          aspectRatio: "9:16",
          dialogueLanguage: "id",
          informationalSelection: null,
          videoProvider: "kiosapi",
          videoModel: "MiniMax-H3",
          voiceProvider: "kiosapi_id",
          voiceModel: "xai/grok-tts",
        },
        scenes: [
          {
            sceneId: "scene-1",
            sceneNumber: 1,
            title: "Pembuka",
            summary: "Ringkasan",
            visualPrompt: "Neoz di tepi tebing",
            cameraDirection: "Wide shot",
            environmentLock: "Tebing",
            durationSeconds: 8,
            characterSlugs: ["neoz"],
            dialogueCues: [],
            audioDirection: {
              mood: "epic",
              bgmCue: "Strings",
              sfxCues: [],
              ambientCue: "Wind",
              targetLufs: -14,
              nativeAudioEnabled: true,
            },
            subtitleDirection: {
              enabled: false,
              stylePreset: "anime_yellow_outline",
              position: "bottom_safe",
              speakerStyled: true,
              notes: "",
            },
          },
        ],
        characters: [],
        clips: [],
        activeRun: null,
      });
      mockCreatePlannedRun.mockResolvedValue({
        run: makeCompletedRun("minimax_h3_native"),
        clips: [],
        timeline: null,
        estimate: null,
        created: true,
      });

      const { POST } = await import("@/app/api/production/start/route");
      const res = await POST(
        new NextRequest("http://localhost/api/production/start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: PROJECT_ID,
            mode: "plan_only",
          }),
        })
      );

      expect(res.status).toBe(200);
      expect(mockCreatePlannedRun).toHaveBeenCalledTimes(1);
      const passedInput = mockCreatePlannedRun.mock.calls[0]?.[1] as { audioMode?: string };
      expect(passedInput.audioMode).toBe("minimax_h3_native");
    } finally {
      if (prevVideo === undefined) delete process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION;
      else process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION = prevVideo;
      if (prevVoice === undefined) delete process.env.SHAA_ENABLE_PAID_VOICE_GENERATION;
      else process.env.SHAA_ENABLE_PAID_VOICE_GENERATION = prevVoice;
      if (prevKey === undefined) delete process.env.MINIMAX_API_KEY;
      else process.env.MINIMAX_API_KEY = prevKey;
    }
  });

  it("2. strictly excludes external Voice Studio voice tracks during minimax_h3_native assembly while keeping native clip audio ON", async () => {
    const enqueuedJobs: EnqueueProductionJobInput[] = [];
    const buildOrchestrator = (mode: "minimax_h3_native" | "voice_bible_tts_mix") => {
      const run = makeCompletedRun(mode);
      const clips = makeCompletedClips();
      const store = {
        getRunById: vi.fn().mockResolvedValue(run),
        listClipsForRun: vi.fn().mockResolvedValue(clips),
        enqueueJob: vi.fn().mockImplementation(async (input: EnqueueProductionJobInput) => {
          enqueuedJobs.push(input);
          const job: PersistedProductionJobRecord = {
            id: `asm-job-${enqueuedJobs.length}`,
            userId: input.userId,
            projectId: input.projectId,
            productionRunId: input.productionRunId ?? null,
            parentJobId: input.parentJobId ?? null,
            videoProviderJobId: input.videoProviderJobId ?? null,
            clipIndex: input.clipIndex ?? null,
            jobType: input.jobType,
            idempotencyKey: input.idempotencyKey,
            provider: input.provider ?? null,
            status: input.status ?? "queued",
            progress: input.progress ?? 0,
            attemptCount: 0,
            maxAttempts: input.maxAttempts ?? 3,
            nextRetryAt: null,
            workerId: null,
            leaseToken: null,
            leaseExpiresAt: null,
            requestPayload: input.requestPayload,
            resultPayload: {},
            errorCode: null,
            errorMessage: null,
            createdAt: "2026-12-19T14:10:00.000Z",
            updatedAt: "2026-12-19T14:10:00.000Z",
            completedAt: null,
          };
          return { job, created: true };
        }),
        updateRun: vi.fn().mockImplementation(async (_u: string, _id: string, patch: Partial<ProductionRunRecord>) => ({
          ...run,
          ...patch,
        })),
      } as unknown as ProductionStore;

      const storage = {
        upload: vi.fn(),
        download: vi.fn(),
        createSignedUrl: vi.fn(),
        exists: vi.fn(),
      };

      const router = {} as never;
      return new ProductionOrchestrator({
        store,
        storage,
        videoRouter: router,
        allowPaidVideoGeneration: false,
        allowPaidVoiceGeneration: false,
      });
    };

    const strayVoiceAndBgm = [
      {
        id: "vo-1",
        kind: "voice" as const,
        bucket: "audio" as const,
        path: `${OWNER_ID}/projects/${PROJECT_ID}/cues/s1_l1/neoz-take-v1.mp3`,
        startOffsetSeconds: 0.2,
        offsetMs: 200,
        durationSeconds: 3.17,
        volume: 1,
        muted: false,
      },
      {
        id: "bgm-1",
        kind: "bgm" as const,
        bucket: "audio" as const,
        path: `${OWNER_ID}/projects/${PROJECT_ID}/bgm/theme.mp3`,
        startOffsetSeconds: 0,
        offsetMs: 0,
        durationSeconds: 60,
        volume: 0.2,
        muted: false,
      },
    ];

    // Native mode: MUST strip stray Voice Studio `voice` track so it never collides with MiniMax-H3 audio!
    const nativeOrch = buildOrchestrator("minimax_h3_native");
    await nativeOrch.prepareSubtitlesAndEnqueueAssembly(OWNER_ID, RUN_ID, {
      audioPaths: strayVoiceAndBgm,
    });
    const nativePayload = enqueuedJobs[0]?.requestPayload as {
      audioPaths: Array<{ kind: string; path: string }>;
      includeNativeClipAudio: boolean;
      nativeAudioVolume: number;
    };
    expect(nativePayload.includeNativeClipAudio).toBe(true);
    expect(nativePayload.nativeAudioVolume).toBe(1);
    expect(nativePayload.audioPaths.some((a) => a.kind === "voice")).toBe(false);
    expect(nativePayload.audioPaths.map((a) => a.kind)).toEqual(["bgm"]);

    // Optional Voice Bible TTS mode: keeps external `voice` tracks and mutes native clip audio
    const ttsOrch = buildOrchestrator("voice_bible_tts_mix");
    await ttsOrch.prepareSubtitlesAndEnqueueAssembly(OWNER_ID, RUN_ID, {
      audioPaths: strayVoiceAndBgm,
    });
    const ttsPayload = enqueuedJobs[1]?.requestPayload as {
      audioPaths: Array<{ kind: string; path: string }>;
      includeNativeClipAudio: boolean;
      nativeAudioVolume: number;
    };
    expect(ttsPayload.includeNativeClipAudio).toBe(false);
    expect(ttsPayload.nativeAudioVolume).toBe(0);
    expect(ttsPayload.audioPaths.map((a) => a.kind)).toEqual(["voice", "bgm"]);
  });

  it("3. embeds clear Indonesian spoken dialogue + Native Cinematic Soundscape (BGM/SFX/Ambient) when generateAudio=true", () => {
    const summary = buildSpokenDialogueCueSummary({
      generateAudio: true,
      dialogueCues: [
        {
          id: "c1",
          speakerSlug: "neoz",
          speakerName: "Neoz",
          text: "Kekuasaan itu direbut lewat Titanomakhia.",
          language: "id",
          emotion: "dramatic",
          startSec: 0.2,
          endSec: 3.5,
        },
      ],
      audioDirection: {
        mood: "epic dramatic",
        bgmCue: "orchestral strings and war drums",
        sfxCues: ["thunder crack", "footsteps on stone"],
        ambientCue: "mountain wind",
        targetLufs: -14,
        nativeAudioEnabled: true,
      },
    });
    expect(summary).toContain("Indonesian (Bahasa Indonesia)");
    expect(summary).toContain("NO gibberish, mispronunciation");
    expect(summary).toContain("Native Cinematic Soundscape");
    expect(summary).toContain("BGM=orchestral strings and war drums");
    expect(summary).toContain("SFX=thunder crack, footsteps on stone");
  });

  it("4. prevents overlapping TTS voice tracks with 100% parity between TS assembler and standalone ESM worker", async () => {
    // Reproduces the exact Scene 4 triple-overlap observed in Run 22:06 (49fe059e)
    const tracks = [
      {
        id: "s4_l1",
        kind: "voice" as const,
        localPath: "C:/tmp/s4_l1.mp3",
        startOffsetSeconds: 24.2,
        offsetMs: 200, // raw 24.4s -> ends 29.94s
        durationSeconds: 5.54,
        volume: 0.944,
      },
      {
        id: "s4_l2",
        kind: "voice" as const,
        localPath: "C:/tmp/s4_l2.mp3",
        startOffsetSeconds: 27.0,
        offsetMs: 150, // raw 27.15s overlaps s4_l1 -> shifted to 30.02s -> ends 36.33s
        durationSeconds: 6.31,
        volume: 0.944,
      },
      {
        id: "s4_l3",
        kind: "voice" as const,
        localPath: "C:/tmp/s4_l3.mp3",
        startOffsetSeconds: 30.0,
        offsetMs: 150, // raw 30.15s overlaps s4_l2 -> shifted to 36.41s
        durationSeconds: 2.18,
        volume: 1.0,
      },
      {
        id: "bgm",
        kind: "bgm" as const,
        localPath: "C:/tmp/bgm.mp3",
        startOffsetSeconds: 0,
        offsetMs: 0, // non-voice keeps exact 0s offset
        durationSeconds: 60,
        volume: 0.25,
      },
    ];

    const scheduledTs = computeNonOverlappingTrackStartSeconds(tracks);
    expect(scheduledTs.get(0)).toBeCloseTo(24.4, 3);
    expect(scheduledTs.get(1)).toBeCloseTo(30.02, 3);
    expect(scheduledTs.get(2)).toBeCloseTo(36.41, 3);
    expect(scheduledTs.get(3)).toBe(0);

    const tsBuilt = buildFfmpegAssemblyArgs({
      concatListPath: "C:/tmp/concat.txt",
      outputPath: "C:/tmp/out.mp4",
      audioTracks: tracks,
      hasNativeClipAudio: false,
      includeNativeClipAudio: false,
      exportResolution: "1080p",
      aspectRatio: "9:16",
      fps: 24,
      totalDurationSeconds: 60,
      fontFile: null,
    });
    const tsFc = tsBuilt.args[tsBuilt.args.indexOf("-filter_complex") + 1] ?? "";
    expect(tsFc).toContain("adelay=24400|24400");
    expect(tsFc).toContain("adelay=30020|30020");
    expect(tsFc).toContain("adelay=36410|36410");

    const workerHref = pathToFileURL(
      path.resolve(process.cwd(), "scripts/ffmpeg-worker.mjs")
    ).href;
    const worker = (await import(/* @vite-ignore */ workerHref)) as {
      computeNonOverlappingTrackStartSeconds: typeof computeNonOverlappingTrackStartSeconds;
      buildFfmpegArgs: (params: Record<string, unknown>) => { args: string[] };
    };

    const scheduledEsm = worker.computeNonOverlappingTrackStartSeconds(tracks);
    expect(scheduledEsm.get(0)).toBeCloseTo(24.4, 3);
    expect(scheduledEsm.get(1)).toBeCloseTo(30.02, 3);
    expect(scheduledEsm.get(2)).toBeCloseTo(36.41, 3);
    expect(scheduledEsm.get(3)).toBe(0);

    const esmBuilt = worker.buildFfmpegArgs({
      concatListPath: "C:/tmp/concat.txt",
      outputPath: "C:/tmp/out.mp4",
      audioTracks: tracks,
      hasNativeClipAudio: false,
      includeNativeClipAudio: false,
      exportResolution: "1080p",
      aspectRatio: "9:16",
      fps: 24,
      totalDurationSeconds: 60,
      fontFile: null,
    });
    const esmFc = esmBuilt.args[esmBuilt.args.indexOf("-filter_complex") + 1] ?? "";
    expect(esmFc).toContain("adelay=24400|24400");
    expect(esmFc).toContain("adelay=30020|30020");
    expect(esmFc).toContain("adelay=36410|36410");
  });

  it("5. rejects deprecated voice_bible_tts_mix on POST /api/production/start with 410 TTS_REMOVED", async () => {
    mockRequireVerifiedOwnerApi.mockResolvedValue({
      ok: true,
      ownerId: OWNER_ID,
      email: "owner@shaaproduction.local",
    });

    const { POST } = await import("@/app/api/production/start/route");
    const res = await POST(
      new NextRequest("http://localhost/api/production/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          mode: "plan_only",
          audioMode: "voice_bible_tts_mix",
        }),
      })
    );
    expect(res.status).toBe(410);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("TTS_REMOVED");
  });

  it("6. guarantees Character Identity Lock & Strict Negative Constraints are NEVER truncated off at 6,900 chars", () => {
    const hugeSceneAction = Array.from(
      { length: 45 },
      (_, idx) =>
        `Shot beat ${idx + 1}: Neoz stands on the dramatic windswept Aegean cliff as crimson cloth ripples violently under golden-hour storm clouds while Vara gestures toward Mount Olympus.`
    ).join(" ");

    const compiled = compileAnimeStyleLockedVideoPrompt({
      sceneActionPrompt: hugeSceneAction,
      cameraDirection: "Dutch-angle low establishing push-in with storm lighting.",
      environmentLock: "Stormy Mount Olympus Cliffside",
      characterLockLines: [
        "Neoz: jet-black undercut hair, crimson cropped jacket, dark tactical trousers",
        "Vara: long dark violet hair with purple flowers, white kimono top, dark hakama",
      ],
      aspectRatio: "9:16",
      hasVisualReferenceAnchor: true,
      continuityFromClipOrder: 5,
      spokenDialogueCueSummary:
        'Spoken dialogue strictly in clear Indonesian (Bahasa Indonesia): Neoz (0.2s–3.5s): "Kekuasaan itu direbut lewat Titanomakhia." | Native Cinematic Soundscape (BGM=epic strings; SFX=thunder crack)',
      motionMode: "animate_on_twos_12_in_24",
      maxLength: 6900,
    });

    expect(compiled.length).toBeLessThanOrEqual(6900);
    expect(compiled).toContain("Character Identity Lock (DO NOT ALTER):");
    expect(compiled).toContain("Action Continuity:");
    expect(compiled).toContain("Strict Negative Constraints:");
    expect(compiled).toContain("NO stiff shoulder-to-shoulder standing lineup facing camera.");
    expect(compiled).toContain("NO burned-in subtitles or garbled on-screen text.");
  });
});
