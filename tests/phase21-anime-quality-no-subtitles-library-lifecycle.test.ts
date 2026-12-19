import { describe, expect, it, vi } from "vitest";
import { buildCreativeStoryMessages, buildZeroCostDraftStoryTemplate } from "@/lib/creative/creative-service";
import type { ProjectSummaryRecord } from "@/lib/creative/types";
import {
  compileAnimeStyleLockedVideoPrompt,
  evaluateSceneMotionAndContinuityPlan,
} from "@/lib/production/anime-style-bible";
import { buildProviderAwareVideoInput } from "@/lib/production/character-continuity";
import { planEpisodeClips } from "@/lib/production/clip-planner";
import { ProductionOrchestrator, type ProductionStore } from "@/lib/production/orchestrator";
import type { ProductionStoragePort } from "@/lib/production/storage-service";
import type {
  CharacterReferenceSummary,
  ProductionClipRecord,
  ProductionRunRecord,
} from "@/lib/production/types";
import {
  buildPipelineArtDirectionSpec,
  buildVisualProfilePromptDirective,
  resolveProjectVisualProfileConfig,
} from "@/lib/production/visual-profiles";
import {
  buildFinalVideoLibraryItems,
  reconcileExistingExportAssetIdempotent,
  type RawLibraryAssetRow,
  type RawLibraryEpisodeRow,
  type RawLibraryProjectRow,
  type RawLibraryRunRow,
  type RawLibrarySeriesRow,
} from "@/lib/studio/final-video-library";
import { evaluateProjectLifecycle } from "@/lib/studio/project-lifecycle";
import { buildFfmpegAssemblyArgs } from "@/lib/worker/ffmpeg-assembler";
import { ProductionWorkerRunner } from "@/lib/worker/worker-runner";
import type { ClaimedAssemblyJob, MediaAssembler, WorkerQueuePort } from "@/lib/worker/types";

function makeBaseProject(
  overrides: Partial<ProjectSummaryRecord> = {}
): ProjectSummaryRecord {
  return {
    id: "3d8d0ff7-6e41-4fdc-ae46-7cccd2d2a3fe",
    seriesId: "cf96667e-1f27-42fc-ab81-fb207ccb421b",
    seriesTitle: "Mitologi Yunani",
    episodeId: "acf42ee0-a4f6-4de6-9f4f-6f3d279d8d25",
    episodeNumber: 1,
    episodeTitle: "Episode 1: Mitologi Yunani",
    title: "Mitologi Yunani",
    ideaPrompt: "Menceritakan mitologi Yunani, Gunung Olympus, dan para dewa Olympus.",
    contentType: "informational",
    genres: ["History"],
    platform: "tiktok",
    presenterSlug: "neoz",
    presenterSlugs: ["neoz", "vara", "yuji"],
    mainCastSlugs: ["neoz", "vara", "yuji"],
    dialogueLanguage: "id",
    aspectRatio: "9:16",
    targetResolution: "720p",
    targetDurationSeconds: 30,
    endingType: "complete",
    stage: "story",
    createdAt: "2026-12-15T00:00:00Z",
    updatedAt: "2026-12-15T00:00:00Z",
    ...overrides,
  };
}

const OFFICIAL_REGISTRY: CharacterReferenceSummary[] = [
  {
    slug: "neoz",
    name: "Neoz",
    isOfficialMascot: true,
    identityLocked: true,
    referenceStoragePath: "owner/neoz/neoz-canonical.jpg",
    referenceSignedUrl: "https://example.supabase.co/storage/v1/object/sign/mascots/neoz.jpg",
    visualSummary: "Black spiky hair, red cropped jacket, red neck tattoo",
    accentHex: "#E11D48",
    voiceApproved: false,
    voiceProfileId: null,
    providerVoiceId: null,
    voiceModelId: null,
  },
  {
    slug: "vara",
    name: "Vara",
    isOfficialMascot: true,
    identityLocked: true,
    referenceStoragePath: "owner/vara/vara-canonical.png",
    referenceSignedUrl: "https://example.supabase.co/storage/v1/object/sign/mascots/vara.png",
    visualSummary: "Dark purple hair, purple flower hairpiece, white floral kimono-top",
    accentHex: "#A855F7",
    voiceApproved: false,
    voiceProfileId: null,
    providerVoiceId: null,
    voiceModelId: null,
  },
  {
    slug: "yuji",
    name: "Yuji",
    isOfficialMascot: true,
    identityLocked: true,
    referenceStoragePath: "owner/yuji/yuji-canonical.png",
    referenceSignedUrl: "https://example.supabase.co/storage/v1/object/sign/mascots/yuji.png",
    visualSummary: "Silver spiky hair, blue eyes, black T-shirt with white stripes",
    accentHex: "#38BDF8",
    voiceApproved: false,
    voiceProfileId: null,
    providerVoiceId: null,
    voiceModelId: null,
  },
];

describe("SHAA Productions — Phase 21: Anime Visual Direction, Subtitle-Off Default, Final Video Library & Project Lifecycle", () => {
  // =========================================================================
  // 1. DISTINCT CONTENT-TYPE ART DIRECTION (Violet Evergarden vs Attack on Titan)
  // =========================================================================
  describe("1. Distinct Artistic Direction (Violet Evergarden / Kyoto Animation vs Attack on Titan / Wit Studio)", () => {
    it("applies Violet Evergarden / Kyoto Animation painterly 2D anime art direction for Entertainment across storyboard, animation, camera, and prompt compilation", () => {
      const entProject = makeBaseProject({
        contentType: "entertainment",
        title: "Surat di Bawah Hujan Senja",
        ideaPrompt: "Vara dan Neoz mencari surat terakhir di kota pelabuhan berkabut.",
        genres: ["Drama", "Fantasy"],
        platform: "youtube",
        aspectRatio: "16:9",
      });
      const profile = resolveProjectVisualProfileConfig({
        contentType: "entertainment",
        genres: entProject.genres,
        ideaPrompt: entProject.ideaPrompt,
        aspectRatio: "16:9",
      });
      expect(profile.profile).toBe("entertainment_anime");

      const artSpec = buildPipelineArtDirectionSpec(profile);
      expect(artSpec.artisticReferenceLabel).toMatch(/Violet Evergarden/i);
      expect(artSpec.artisticReferenceLabel).toMatch(/Kyoto Animation/i);
      expect(artSpec.lightingAndBackgroundRule).toMatch(/watercolor/i);

      const messages = buildCreativeStoryMessages({ project: entProject });
      const systemPrompt = messages[0]!.content;
      expect(systemPrompt).toMatch(/Violet Evergarden/i);
      expect(systemPrompt).toMatch(/Kyoto Animation/i);
      expect(systemPrompt).toMatch(/NEVER ONE GENERIC STYLE/i);

      const compiled = compileAnimeStyleLockedVideoPrompt({
        sceneActionPrompt:
          "Vara steps beside the sunlit harbor railing, hair swaying in the evening breeze as she glances softly toward Neoz.",
        characterLockLines: ["Vara: dark purple hair, purple flower hairpiece"],
        environmentLock: "Painterly harbor town at golden sunset",
        cameraDirection: "gentle_pan [Side-Profile Reveal]",
        aspectRatio: "16:9",
        hasVisualReferenceAnchor: true,
        visualProfile: profile,
      });
      expect(compiled.slice(0, 450)).toMatch(/Violet Evergarden/i);
      expect(compiled.slice(0, 450)).toMatch(/Scene Action:/);
      expect(compiled).toMatch(/NO burned-in subtitles/i);
      expect(compiled).toMatch(/NO stiff shoulder-to-shoulder standing lineup/i);
    });

    it("applies Attack on Titan / Wit Studio dramatic 2D anime art direction for Informational and avoids generic dark observatory lock-in", () => {
      const infoProject = makeBaseProject({
        contentType: "informational",
        title: "Mitologi Yunani",
        ideaPrompt: "Menceritakan mitologi Yunani, Gunung Olympus, dan para dewa Olympus.",
        genres: ["History"],
      });
      const profile = resolveProjectVisualProfileConfig({
        contentType: "informational",
        genres: ["History"],
        informationalCategory: "History",
        presentationStyle: "documentary",
        ideaPrompt: infoProject.ideaPrompt,
        aspectRatio: "9:16",
      });
      expect(profile.profile).toBe("informational_anime");

      const directive = buildVisualProfilePromptDirective(profile);
      expect(directive).toMatch(/Attack on Titan/i);
      expect(directive).toMatch(/Wit Studio/i);

      const messages = buildCreativeStoryMessages({ project: infoProject });
      expect(messages[0]!.content).toMatch(/Attack on Titan/i);
      expect(messages[0]!.content).toMatch(/Wit Studio/i);
      expect(messages[0]!.content).not.toMatch(/Violet Evergarden/i);

      const draft = buildZeroCostDraftStoryTemplate({ project: infoProject });
      expect(draft.environments[0]!.name).not.toBe("SHAA Dark Observatory Studio");
      expect(draft.scenes.every((s) => /Attack on Titan|Wit Studio/i.test(s.promptVisual))).toBe(
        true
      );
    });

    it("enforces varied shot angles, active motion verbs, zero duplicate dialogue, and dialogue lip-sync prompt embedding", () => {
      const infoProject = makeBaseProject();
      const draft = buildZeroCostDraftStoryTemplate({ project: infoProject });
      const plan = planEpisodeClips({
        runKey: "test-motion-v1",
        targetDurationSeconds: 30,
        exportResolution: "720p",
        aspectRatio: "9:16",
        scenes: draft.scenes.map((s) => ({
          sceneId: `scene-${s.sceneNumber}`,
          sceneNumber: s.sceneNumber,
          title: s.title,
          durationSeconds: s.durationSeconds,
          promptVisual: s.promptVisual,
          cameraDirection: s.cameraDirection,
          environmentLock: s.environmentName,
          continuityNotes: s.continuityNotes,
          characterSlugs: s.characterSlugs,
          referenceImagePaths: [],
          storyboards: s.storyboards,
          dialogueCues: s.dialogueLines.map((l) => ({
            ...l,
            language: "id" as const,
          })),
          audioDirection: {
            ...s.audioDirection,
            targetLufs: -14,
          },
          subtitleDirection: {
            enabled: false,
            language: "id" as const,
            position: "bottom_safe" as const,
            speakerStyled: false,
            notes: s.subtitleDirection.notes,
          },
        })),
      });

      const report = evaluateSceneMotionAndContinuityPlan(plan.clips);
      expect(report.passed).toBe(true);
      expect(report.distinctCameraShotCount).toBeGreaterThanOrEqual(3);
      expect(report.consecutiveRepeatedCameraCount).toBe(0);
      expect(report.clipsWithPhysicalMotionVerbs).toBe(plan.clips.length);
      expect(report.duplicateDialogueLineCount).toBe(0);

      // Verify MiniMax-H3 video input explicitly embeds spoken Indonesian dialogue & lip-sync cues
      const firstClipInput = buildProviderAwareVideoInput({
        targetProvider: "kiosapi",
        clip: plan.clips[0]!,
        registry: OFFICIAL_REGISTRY,
        nativeResolution: "768P",
        aspectRatio: "9:16",
        generateAudio: true,
        projectId: infoProject.id,
        characterReferenceSignedUrls: OFFICIAL_REGISTRY.map((c) => c.referenceSignedUrl!),
      });
      expect(firstClipInput.prompt).toMatch(/Dialogue Acting & Mouth Sync:/);
      expect(firstClipInput.prompt).toMatch(/Indonesian \(Bahasa Indonesia\)/);
      expect(firstClipInput.prompt).toMatch(/NO gibberish/i);

      // Verify external Grok TTS mode (`generateAudio: false`) directs silent mouth articulation cleanly
      const externalTtsInput = buildProviderAwareVideoInput({
        targetProvider: "kiosapi",
        clip: plan.clips[0]!,
        registry: OFFICIAL_REGISTRY,
        nativeResolution: "768P",
        aspectRatio: "9:16",
        generateAudio: false,
        projectId: infoProject.id,
        characterReferenceSignedUrls: OFFICIAL_REGISTRY.map((c) => c.referenceSignedUrl!),
      });
      expect(externalTtsInput.prompt).toMatch(/External voice-over lip-sync timing/i);
      expect(externalTtsInput.prompt).toMatch(/Grok TTS/i);
    });
  });

  // =========================================================================
  // 2. SUBTITLES OFF BY DEFAULT PIPELINE-WIDE (AUDIO & BRANDING INTACT!)
  // =========================================================================
  describe("2. Subtitles Disabled by Default Across Orchestrator, Worker, and FFmpeg", () => {
    it("FFmpeg args omit ass/subtitles filter by default while keeping audio loudnorm and ShaaProduction branding on actual duration", () => {
      const built = buildFfmpegAssemblyArgs({
        concatListPath: "/tmp/concat-list.txt",
        outputPath: "/tmp/out.mp4",
        subtitlePath: null,
        exportResolution: "720p",
        aspectRatio: "9:16",
        fps: 24,
        totalDurationSeconds: 32.92,
        branding: {
          cornerWatermarkText: "ShaaProduction",
          endingCenterText: "ShaaProduction",
          endingWindowSeconds: 3.5,
          separateEndCard: false,
        },
        fontFile: null,
      });

      const joined = built.args.join(" ");
      expect(joined).not.toMatch(/\bass=|\bsubtitles=/i);
      expect(joined).toContain("loudnorm=");
      expect(joined).toContain("drawtext=text='ShaaProduction'");
      // End branding computed from ACTUAL 32.92s duration: 29.42..32.92 (NOT 26.5..30!)
      expect(joined).toContain("between(t,29.42,32.92)");
    });

    it("FFmpeg args refuse to burn subtitles when includeSubtitles is explicitly false even if a legacy path is passed", () => {
      const built = buildFfmpegAssemblyArgs({
        concatListPath: "/tmp/concat-list.txt",
        outputPath: "/tmp/out.mp4",
        includeSubtitles: false,
        subtitlePath: "/tmp/legacy.ass",
        exportResolution: "720p",
        aspectRatio: "9:16",
        fps: 24,
        totalDurationSeconds: 30,
        fontFile: null,
      });
      expect(built.args.join(" ")).not.toMatch(/\bass=|\bsubtitles=/i);
    });

    it("ProductionOrchestrator.prepareSubtitlesAndEnqueueAssembly skips .ass generation & upload by default while preserving audio tracks", async () => {
      const uploadSpy = vi.fn();
      const saveSubSpy = vi.fn();
      let capturedPayload: Record<string, unknown> = {};

      const mockRun: ProductionRunRecord = {
        id: "run-1",
        userId: "owner-1",
        projectId: "proj-1",
        episodeId: "ep-1",
        approvalId: "appr-1",
        parentJobId: "pjob-1",
        idempotencyKey: "prod-run:proj-1:v1",
        title: "Mitologi Yunani",
        storySummary: "Summary",
        targetDurationSeconds: 12,
        plannedDurationSeconds: 12,
        exportResolution: "720p",
        nativeResolution: "768P",
        resolutionDisclosure: "Downscaled",
        aspectRatio: "9:16",
        fps: 24,
        dialogueLanguage: "id",
        audioMode: "voice_bible_tts_mix",
        status: "processing",
        stage: "generating_clips",
        estimatedCostUsd: 1,
        actualCostUsd: 1,
        estimatedCostIdr: 0,
        actualCostIdr: 0,
        totalClips: 1,
        completedClips: 1,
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
        startedAt: null,
        completedAt: null,
        createdAt: "2026-12-15T00:00:00Z",
        updatedAt: "2026-12-15T00:00:00Z",
      };

      const mockClip: ProductionClipRecord = {
        id: "clip-1",
        userId: "owner-1",
        productionRunId: "run-1",
        projectId: "proj-1",
        sceneId: "scene-1",
        clipOrder: 1,
        idempotencyKey: "k1",
        sceneTitle: "Scene 1",
        promptVisual: "Action",
        cameraDirection: "Wide",
        environmentLock: "Olympus",
        durationSeconds: 6,
        continuityMode: "reference_images",
        continuityFromClipId: null,
        lastFrameStoragePath: null,
        characterSlugs: ["neoz"],
        referenceImagePaths: [],
        dialogueCues: [
          {
            id: "l1",
            speakerSlug: "neoz",
            speakerName: "Neoz",
            text: "Selamat datang di Olympus.",
            language: "id",
            startSec: 0.4,
            endSec: 3.5,
          },
        ],
        audioDirection: {
          mood: "history",
          bgmCue: "Epic",
          sfxCues: [],
          ambientCue: "Wind",
          targetLufs: -14,
          nativeAudioEnabled: true,
        },
        subtitleDirection: {
          enabled: false,
          language: "id",
          position: "bottom_safe",
          speakerStyled: false,
          notes: "",
        },
        status: "completed",
        boundProvider: "kiosapi",
        videoProviderJobId: "vp-1",
        childJobId: "cj-1",
        videoAssetId: "va-1",
        storageBucket: "clips",
        storagePath: "owner-1/runs/run-1/clip-001.mp4",
        archivedFromSecondary: false,
        estimatedCostUsd: 0.5,
        estimatedCostIdr: 15000,
        actualCostUsd: 0.5,
        actualCostIdr: null,
        attemptCount: 1,
        errorCode: null,
        errorMessage: null,
        createdAt: "2026-12-15T00:00:00Z",
        updatedAt: "2026-12-15T00:00:00Z",
        completedAt: "2026-12-15T00:01:00Z",
      };

      const store = {
        getRunById: vi.fn().mockResolvedValue(mockRun),
        listClipsForRun: vi.fn().mockResolvedValue([mockClip]),
        saveSubtitleMetadata: saveSubSpy,
        enqueueJob: vi.fn().mockImplementation(async (input) => {
          capturedPayload = input.requestPayload;
          return {
            created: true,
            job: {
              id: "asm-job-1",
              userId: input.userId,
              projectId: input.projectId,
              productionRunId: input.productionRunId ?? null,
              parentJobId: input.parentJobId ?? null,
              videoProviderJobId: null,
              clipIndex: null,
              jobType: input.jobType,
              idempotencyKey: input.idempotencyKey,
              provider: input.provider,
              status: "queued",
              progress: 0,
              attemptCount: 0,
              maxAttempts: 3,
              nextRetryAt: null,
              workerId: null,
              leaseToken: null,
              leaseExpiresAt: null,
              requestPayload: input.requestPayload,
              resultPayload: {},
              errorCode: null,
              errorMessage: null,
              createdAt: "2026-12-15T00:02:00Z",
              updatedAt: "2026-12-15T00:02:00Z",
              completedAt: null,
            },
          };
        }),
        updateRun: vi.fn().mockResolvedValue({ ...mockRun, stage: "assembling", progress: 85 }),
      } as unknown as ProductionStore;

      const storage = {
        upload: uploadSpy,
        download: vi.fn(),
        exists: vi.fn(),
        createSignedUrl: vi.fn(),
      } as unknown as ProductionStoragePort;

      const orchestrator = new ProductionOrchestrator({
        store,
        storage,
        videoRouter: {
          getProviderState: vi.fn(),
          submitVideoJob: vi.fn(),
          pollVideoJob: vi.fn(),
          downloadVideoJob: vi.fn(),
        },
      });

      const res = await orchestrator.prepareSubtitlesAndEnqueueAssembly("owner-1", "run-1", {
        audioPaths: [
          { kind: "voice", bucket: "audio", path: "owner-1/voice-1.mp3", startOffsetSeconds: 0.4 },
        ],
      });

      expect(res.subtitlesEnabled).toBe(false);
      expect(res.subtitleStoragePath).toBeNull();
      expect(res.subtitleCueCount).toBe(0);
      expect(uploadSpy).not.toHaveBeenCalled();
      expect(saveSubSpy).not.toHaveBeenCalled();
      expect(capturedPayload.includeSubtitles).toBe(false);
      expect(capturedPayload.subtitlePath).toBeNull();
      expect(capturedPayload.subtitleBucket).toBeNull();
      expect(Array.isArray(capturedPayload.audioPaths)).toBe(true);
      expect((capturedPayload.audioPaths as unknown[]).length).toBe(1);
    });

    it("ProductionWorkerRunner ignores legacy subtitlePath unless includeSubtitles === true", async () => {
      let receivedSubtitleLocalPath: string | null | undefined = "UNSET";
      let receivedIncludeSubtitles: boolean | undefined;
      const downloadSpy = vi.fn().mockResolvedValue({
        bytes: new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]),
        byteLength: 8,
      });

      const job: ClaimedAssemblyJob = {
        id: "job-legacy-sub",
        userId: "owner-1",
        projectId: "proj-1",
        episodeId: "ep-1",
        productionRunId: "run-1",
        jobType: "video_assembly",
        attemptCount: 1,
        maxAttempts: 3,
        workerId: "w1",
        leaseToken: "lease-1",
        leaseExpiresAt: "2026-12-15T01:00:00Z",
        payload: {
          runId: "run-1",
          title: "Legacy Job",
          clipPaths: [{ clipOrder: 1, bucket: "clips", path: "owner-1/clip1.mp4", durationSeconds: 6 }],
          subtitleBucket: "subtitles",
          subtitlePath: "owner-1/legacy.ass", // Legacy payload WITHOUT includeSubtitles: true!
          exportResolution: "720p",
          nativeResolution: "768P",
          aspectRatio: "9:16",
          fps: 24,
        },
      };

      const queue: WorkerQueuePort = {
        claimNextAssemblyJob: vi.fn().mockResolvedValueOnce(job).mockResolvedValue(null),
        renewLeaseAndProgress: vi.fn().mockResolvedValue(true),
        completeAssemblyJob: vi.fn().mockResolvedValue({ videoAssetId: "va-final" }),
        failAssemblyJob: vi.fn(),
      };
      const storage: ProductionStoragePort = {
        download: downloadSpy,
        upload: vi.fn().mockResolvedValue({
          path: "owner-1/exports/out.mp4",
          byteLength: 100,
          sha256Checksum: "abc",
        }),
        exists: vi.fn().mockResolvedValue(true),
        createSignedUrl: vi.fn(),
      };
      const assembler: MediaAssembler = {
        id: "mock_fixture",
        checkAvailability: vi.fn(),
        assemble: vi.fn().mockImplementation(async (req) => {
          receivedSubtitleLocalPath = req.subtitleLocalPath;
          receivedIncludeSubtitles = req.includeSubtitles;
          return {
            engine: "mock_fixture",
            realFfmpegExecuted: false,
            outputPath: req.outputPath,
            outputBytes: new Uint8Array([1, 2, 3, 4]),
            fileSizeBytes: 4,
            sha256Checksum: "deadbeef",
            nativeResolution: "768P",
            exportResolution: "720p",
            resolutionDisclosure: "ok",
            width: 720,
            height: 1280,
            aspectRatio: "9:16",
            fps: 24,
            totalDurationSeconds: 6,
            brandingApplied: true,
            ffmpegArgs: [],
            durationMs: 5,
          };
        }),
      };

      const runner = new ProductionWorkerRunner({
        queue,
        storage,
        assembler,
        resourcePreflightFn: vi.fn().mockResolvedValue({
          ok: true,
          isLongForm1080p: false,
          freeMemBytes: 8e9,
          totalMemBytes: 16e9,
          freeDiskBytes: 20e9,
          thresholds: {
            minFreeRamBytes: 5e8,
            warnFreeRamBytes: 1e9,
            minFreeDiskBytes: 1e9,
            warnFreeDiskBytes: 2e9,
          },
          warnings: [],
          blockers: [],
        }),
      });

      const tick = await runner.processNextJob();
      expect(tick.outcome).toBe("completed");
      expect(receivedIncludeSubtitles).toBe(false);
      expect(receivedSubtitleLocalPath).toBeNull();
      // Only clip was downloaded — legacy .ass subtitle was NOT downloaded!
      expect(downloadSpy).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // 3. FINAL VIDEO LIBRARY & IDEMPOTENT RECOVERY
  // =========================================================================
  describe("3. Final Video Library Filtering, Metadata Persistence & Idempotent Recovery", () => {
    const projects: RawLibraryProjectRow[] = [
      { id: "proj-1", series_id: "ser-1", title: "Mitologi Yunani" },
    ];
    const series: RawLibrarySeriesRow[] = [{ id: "ser-1", title: "Mitologi Yunani" }];
    const episodes: RawLibraryEpisodeRow[] = [
      {
        id: "ep-1",
        series_id: "ser-1",
        project_id: "proj-1",
        episode_number: 1,
        title: "Episode 1: Mitologi Yunani",
      },
    ];

    it("includes completed runs with persisted exports MP4, excludes failed/incomplete runs, and deduplicates cleanly", () => {
      const runs: RawLibraryRunRow[] = [
        {
          id: "run-ok",
          project_id: "proj-1",
          episode_id: null, // historical run with null episode_id still maps cleanly to project's single episode!
          title: "Mitologi Yunani",
          status: "completed",
          final_video_asset_id: "asset-ok",
          teaser_video_asset_id: null,
          completed_at: "2026-12-15T02:21:14Z",
          created_at: "2026-12-15T02:11:11Z",
        },
        {
          id: "run-failed",
          project_id: "proj-1",
          episode_id: "ep-1",
          title: "Failed Run",
          status: "failed",
          final_video_asset_id: "asset-failed",
          teaser_video_asset_id: null,
          completed_at: null,
          created_at: "2026-12-15T01:00:00Z",
        },
        {
          id: "run-processing",
          project_id: "proj-1",
          episode_id: "ep-1",
          title: "Active Run",
          status: "processing",
          final_video_asset_id: null,
          teaser_video_asset_id: null,
          completed_at: null,
          created_at: "2026-12-15T03:00:00Z",
        },
      ];
      const assets: RawLibraryAssetRow[] = [
        {
          id: "asset-ok",
          project_id: "proj-1",
          episode_id: null,
          asset_type: "assembled_episode",
          storage_bucket: "exports",
          storage_path: "owner/proj-1/run-ok/episode-final.mp4",
          native_resolution: "768P",
          export_resolution: "720p",
          resolution_disclosure: "Downscaled 720P",
          aspect_ratio: "9:16",
          fps: 24,
          duration_seconds: 32.96,
          file_size_bytes: 20184214,
          has_native_audio: true,
          branding_applied: true,
          archived_at: "2026-12-15T02:21:14Z",
          created_at: "2026-12-15T02:21:14Z",
        },
        {
          id: "asset-failed",
          project_id: "proj-1",
          episode_id: "ep-1",
          asset_type: "assembled_episode",
          storage_bucket: "exports",
          storage_path: "owner/proj-1/run-failed/episode-final.mp4",
          native_resolution: "768P",
          export_resolution: "720p",
          resolution_disclosure: "",
          aspect_ratio: "9:16",
          fps: 24,
          duration_seconds: 30,
          file_size_bytes: 1000,
          has_native_audio: true,
          branding_applied: true,
          archived_at: null,
          created_at: "2026-12-15T01:05:00Z",
        },
      ];

      const items = buildFinalVideoLibraryItems({
        runs,
        assets,
        projects,
        episodes,
        series,
      });

      expect(items).toHaveLength(1);
      expect(items[0]!.videoAssetId).toBe("asset-ok");
      expect(items[0]!.playbackUrl).toBe("/api/production/assets/asset-ok/url");
      expect(items[0]!.episodeId).toBe("ep-1");
      expect(items[0]!.episodeNumber).toBe(1);
      expect(items[0]!.durationSeconds).toBe(32.96);
      expect(items[0]!.exportResolution).toBe("720p");
      expect(items[0]!.aspectRatio).toBe("9:16");
    });

    it("reconcileExistingExportAssetIdempotent reuses existing video_assets without duplication and never mutates completed_at", async () => {
      const runUpdates: Array<Record<string, unknown>> = [];
      const inserts: Array<Record<string, unknown>> = [];

      const fakeAdmin = {
        from: (table: string) => {
          if (table === "video_assets") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: () => ({
                      limit: () => ({
                        maybeSingle: async () => ({
                          data: { id: "existing-asset-1" },
                          error: null,
                        }),
                      }),
                    }),
                  }),
                }),
              }),
              insert: (row: Record<string, unknown>) => {
                inserts.push(row);
                return {
                  select: () => ({ single: async () => ({ data: { id: "new-id" }, error: null }) }),
                };
              },
            };
          }
          if (table === "production_runs") {
            return {
              update: (patch: Record<string, unknown>) => {
                runUpdates.push(patch);
                return {
                  eq: () => ({
                    eq: () => ({
                      is: async () => ({ data: null, error: null }),
                    }),
                  }),
                };
              },
            };
          }
          throw new Error(`Unexpected table ${table}`);
        },
      };

      const res = await reconcileExistingExportAssetIdempotent(
        fakeAdmin as unknown as Parameters<typeof reconcileExistingExportAssetIdempotent>[0],
        {
          ownerId: "owner-1",
          projectId: "proj-1",
          episodeId: "ep-1",
          productionRunId: "run-ok",
          productionJobId: "job-1",
          storagePath: "owner-1/proj-1/run-ok/episode-final.mp4",
          fileSizeBytes: 20184214,
          durationSeconds: 32.96,
          exportResolution: "720p",
          nativeResolution: "768P",
          aspectRatio: "9:16",
          fps: 24,
        }
      );

      expect(res.action).toBe("already_registered");
      expect(res.videoAssetId).toBe("existing-asset-1");
      expect(res.duplicated).toBe(false);
      expect(res.mutatedCompletedAt).toBe(false);
      expect(inserts).toHaveLength(0);
      expect(runUpdates).toHaveLength(1);
      expect(runUpdates[0]).toEqual({ final_video_asset_id: "existing-asset-1" });
      expect("completed_at" in runUpdates[0]!).toBe(false);
      expect("status" in runUpdates[0]!).toBe(false);
    });
  });

  // =========================================================================
  // 4. PROJECT LIFECYCLE & DASHBOARD COUNTER ACCURACY
  // =========================================================================
  describe("4. Unified Project Lifecycle Rules & Dashboard Consistency", () => {
    const validAssets = new Set(["asset-ep1", "asset-ep2"]);

    it("marks project Completed (Proyek Berjalan = 0) when ALL planned episodes are completed and final asset is persisted", () => {
      const res = evaluateProjectLifecycle({
        projectId: "proj-1",
        stage: "production_plan", // even if stale stage in DB, lifecycle evaluates real state accurately!
        draftArchived: false,
        trashedAt: null,
        episodes: [
          { id: "ep-1", projectId: "proj-1", episodeNumber: 1, status: "scripting" },
        ],
        seriesTargetEpisodes: 1,
        runs: [
          {
            id: "run-1",
            projectId: "proj-1",
            episodeId: null,
            status: "completed",
            errorCode: null,
            finalVideoAssetId: "asset-ep1",
            completedAt: "2026-12-15T02:21:14Z",
            createdAt: "2026-12-15T02:11:11Z",
          },
        ],
        validFinalAssetIds: validAssets,
      });

      expect(res.lifecycleStatus).toBe("completed");
      expect(res.managementCategory).toBe("completed");
      expect(res.isFullyCompleted).toBe(true);
      expect(res.countsAsActiveInProgress).toBe(false);
      expect(res.recommendedProjectStage).toBe("completed");
    });

    it("keeps multi-episode project In Progress (Proyek Berjalan = 1) when Episode 1 completed but Episode 2 is still unfinished or running", () => {
      const res = evaluateProjectLifecycle({
        projectId: "proj-multi",
        stage: "producing",
        draftArchived: false,
        trashedAt: null,
        episodes: [
          { id: "ep-1", projectId: "proj-multi", episodeNumber: 1, status: "completed" },
          { id: "ep-2", projectId: "proj-multi", episodeNumber: 2, status: "producing" },
        ],
        seriesTargetEpisodes: 2,
        runs: [
          {
            id: "run-ep1",
            projectId: "proj-multi",
            episodeId: "ep-1",
            status: "completed",
            errorCode: null,
            finalVideoAssetId: "asset-ep1",
            completedAt: "2026-12-15T01:00:00Z",
            createdAt: "2026-12-15T00:30:00Z",
          },
          {
            id: "run-ep2",
            projectId: "proj-multi",
            episodeId: "ep-2",
            status: "processing",
            errorCode: null,
            finalVideoAssetId: null,
            completedAt: null,
            createdAt: "2026-12-15T02:00:00Z",
          },
        ],
        validFinalAssetIds: validAssets,
      });

      expect(res.lifecycleStatus).toBe("in_progress");
      expect(res.managementCategory).toBe("in_production");
      expect(res.isFullyCompleted).toBe(false);
      expect(res.countsAsActiveInProgress).toBe(true);
      expect(res.completedEpisodesCount).toBe(1);
      expect(res.plannedEpisodesCount).toBe(2);
    });

    it("marks failed production as failed / requiresAction and NEVER completed", () => {
      const res = evaluateProjectLifecycle({
        projectId: "proj-fail",
        stage: "producing",
        draftArchived: false,
        trashedAt: null,
        episodes: [
          { id: "ep-1", projectId: "proj-fail", episodeNumber: 1, status: "failed" },
        ],
        seriesTargetEpisodes: 1,
        runs: [
          {
            id: "run-fail",
            projectId: "proj-fail",
            episodeId: "ep-1",
            status: "failed",
            errorCode: "TASK_FAILED",
            finalVideoAssetId: null,
            completedAt: null,
            createdAt: "2026-12-15T02:00:00Z",
          },
        ],
        validFinalAssetIds: validAssets,
      });

      expect(res.lifecycleStatus).toBe("failed");
      expect(res.requiresAction).toBe(true);
      expect(res.isFullyCompleted).toBe(false);
      expect(res.countsAsActiveInProgress).toBe(false);
    });

    it("NEVER marks project completed if run says completed but final asset is missing from Storage/DB", () => {
      const res = evaluateProjectLifecycle({
        projectId: "proj-no-asset",
        stage: "producing",
        draftArchived: false,
        trashedAt: null,
        episodes: [
          { id: "ep-1", projectId: "proj-no-asset", episodeNumber: 1, status: "producing" },
        ],
        seriesTargetEpisodes: 1,
        runs: [
          {
            id: "run-missing-asset",
            projectId: "proj-no-asset",
            episodeId: "ep-1",
            status: "completed",
            errorCode: null,
            finalVideoAssetId: "non-existent-asset-id",
            completedAt: "2026-12-15T02:00:00Z",
            createdAt: "2026-12-15T01:50:00Z",
          },
        ],
        validFinalAssetIds: validAssets,
      });

      expect(res.isFullyCompleted).toBe(false);
      expect(res.lifecycleStatus).toBe("in_progress");
      expect(res.requiresAction).toBe(true);
      expect(res.countsAsActiveInProgress).toBe(true);
    });

    it("NEVER marks cancelled project as completed", () => {
      const res = evaluateProjectLifecycle({
        projectId: "proj-cancel",
        stage: "producing",
        draftArchived: false,
        trashedAt: null,
        episodes: [
          { id: "ep-1", projectId: "proj-cancel", episodeNumber: 1, status: "planned" },
        ],
        seriesTargetEpisodes: 1,
        runs: [
          {
            id: "run-cancel",
            projectId: "proj-cancel",
            episodeId: "ep-1",
            status: "failed",
            errorCode: "OWNER_CANCELLED",
            finalVideoAssetId: null,
            completedAt: null,
            createdAt: "2026-12-15T02:00:00Z",
          },
        ],
        validFinalAssetIds: validAssets,
      });

      expect(res.lifecycleStatus).toBe("cancelled_archive");
      expect(res.managementCategory).toBe("cancelled_archive");
      expect(res.isFullyCompleted).toBe(false);
      expect(res.countsAsActiveInProgress).toBe(false);
    });

    it("dashboard counts and project list categories match identically across mixed project portfolio and persist across repeated evaluations", () => {
      const portfolio = [
        evaluateProjectLifecycle({
          projectId: "p-completed",
          stage: "completed",
          draftArchived: false,
          trashedAt: null,
          episodes: [{ id: "e1", projectId: "p-completed", episodeNumber: 1, status: "completed" }],
          seriesTargetEpisodes: 1,
          runs: [
            {
              id: "r1",
              projectId: "p-completed",
              episodeId: "e1",
              status: "completed",
              errorCode: null,
              finalVideoAssetId: "asset-ep1",
              completedAt: "2026-12-15T02:00:00Z",
              createdAt: "2026-12-15T01:50:00Z",
            },
          ],
          validFinalAssetIds: validAssets,
        }),
        evaluateProjectLifecycle({
          projectId: "p-active",
          stage: "producing",
          draftArchived: false,
          trashedAt: null,
          episodes: [{ id: "e2", projectId: "p-active", episodeNumber: 1, status: "producing" }],
          seriesTargetEpisodes: 1,
          runs: [
            {
              id: "r2",
              projectId: "p-active",
              episodeId: "e2",
              status: "processing",
              errorCode: null,
              finalVideoAssetId: null,
              completedAt: null,
              createdAt: "2026-12-15T02:10:00Z",
            },
          ],
          validFinalAssetIds: validAssets,
        }),
        evaluateProjectLifecycle({
          projectId: "p-draft",
          stage: "create",
          draftArchived: false,
          trashedAt: null,
          episodes: [],
          seriesTargetEpisodes: 1,
          runs: [],
          validFinalAssetIds: validAssets,
        }),
      ];

      const dashboardActiveCount = portfolio.filter((p) => p.countsAsActiveInProgress).length;
      const listInProductionCount = portfolio.filter(
        (p) => p.managementCategory === "in_production" && p.lifecycleStatus !== "failed"
      ).length;
      const completedCount = portfolio.filter((p) => p.managementCategory === "completed").length;

      expect(dashboardActiveCount).toBe(1);
      expect(dashboardActiveCount).toBe(listInProductionCount);
      expect(completedCount).toBe(1);
    });
  });
});
