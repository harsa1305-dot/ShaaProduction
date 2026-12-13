import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  computeSumopodUsageEstimate,
  computeVideoBudgetForecast,
  MANUAL_SNAPSHOT_STALE_MS,
  ProviderBalanceMonitorService,
  UNAVAILABLE_PUBLIC_BALANCE_MESSAGE_ID,
  type KiosApiIdBalanceClient,
  type ProviderBalanceSnapshotStore,
  type StoredBalanceSnapshotRow,
  type SumopodCostHistoryStats,
} from "@/lib/billing/balance-monitor";
import {
  buildCreativeStoryMessages,
  buildZeroCostDraftStoryTemplate,
  filterProtectedNewCharacters,
} from "@/lib/creative/creative-service";
import {
  createProjectInputSchema,
  resolveEffectiveCastSelection,
  type ProjectSummaryRecord,
} from "@/lib/creative/types";
import {
  classifyProviderConnectionStatus,
  detectRuntimeEnvironment,
  diagnoseKiosApiIdEnvKey,
  getKiosApiIdConfig,
  sanitizeSecrets,
} from "@/lib/env";
import {
  estimatePhase4ProductionCosts,
  planEpisodeClips,
} from "@/lib/production/clip-planner";
import { buildPublishingPackage } from "@/lib/production/publishing-package";
import {
  PAID_VIDEO_GENERATION_ENABLED,
  PAID_VOICE_GENERATION_ENABLED,
  type CreativeSceneInput,
} from "@/lib/production/types";
import { buildSceneVoiceTimeline } from "@/lib/production/voice-integration";
import {
  calculateAlternativeVideoScenarioCosts,
  CENTRALIZED_VIDEO_PRICING,
  resolveVideoResolutionPlan,
} from "@/lib/providers/cost-calculator";
import { ProviderError } from "@/lib/providers/errors";
import { KiosApiIdAdapter } from "@/lib/providers/kiosapi-id";
import { shouldTriggerVideoProviderFallback } from "@/lib/video/provider-capabilities";
import {
  PROVIDER_COST_SEPARATION_EXPLANATION_ID,
  PROVIDER_ROUTING_EXPLANATION_ID,
  resolveVideoProviderLabels,
} from "@/lib/video/provider-labels";
import { buildHonestResolutionDisclosure } from "@/lib/worker/ffmpeg-assembler";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";

function makeSampleProject(
  overrides: Partial<ProjectSummaryRecord> = {}
): ProjectSummaryRecord {
  const now = "2026-12-07T00:00:00.000Z";
  return {
    id: PROJECT_ID,
    seriesId: "33333333-3333-4333-8333-333333333333",
    seriesTitle: "Neo-Jakarta Chronicles",
    episodeId: "44444444-4444-4444-8444-444444444444",
    episodeNumber: 1,
    episodeTitle: "Gerbang Cahaya",
    title: "Gerbang Cahaya",
    ideaPrompt: "Misteri sinyal cahaya di atas atap Neo-Jakarta tengah malam.",
    contentType: "entertainment",
    genres: ["Action", "Mystery"],
    platform: "youtube",
    presenterSlug: "neoz",
    mainCastSlugs: ["neoz"],
    lockedCharacterSlugs: [],
    dialogueLanguage: "id",
    aspectRatio: "16:9",
    generationResolution: "768P",
    targetResolution: "1080p",
    targetDurationSeconds: 30,
    endingType: "complete",
    stage: "create",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeSampleScenes(totalSeconds = 30): CreativeSceneInput[] {
  const count = Math.max(1, Math.round(totalSeconds / 6));
  return Array.from({ length: count }, (_, idx) => ({
    sceneId: `scene-${idx + 1}`,
    sceneNumber: idx + 1,
    title: `Scene ${idx + 1}`,
    durationSeconds: 6,
    promptVisual: `Cinematic anime rooftop shot #${idx + 1}`,
    cameraDirection: "Slow push-in",
    environmentLock: "Neon Rooftop Overlook",
    continuityNotes: "Keep dark key lighting",
    characterSlugs: ["neoz"],
    dialogueCues: [
      {
        id: `cue-${idx + 1}`,
        speakerSlug: "neoz",
        speakerName: "Neoz",
        text: "Perhatikan sinyal di cakrawala.",
        language: "id",
        startSec: 0.5,
        endSec: 3.5,
      },
    ],
    audioDirection: {
      mood: "mystery",
      bgmCue: "Dark synth",
      sfxCues: [],
      ambientCue: "Wind",
      targetLufs: -14,
      nativeAudioEnabled: true,
    },
    subtitleDirection: {
      enabled: true,
      language: "id",
      position: "bottom_safe",
      speakerStyled: true,
      notes: "",
    },
  }));
}

function makeMemoryBalanceStore(
  initial: StoredBalanceSnapshotRow[] = [],
  sumopodHistory: SumopodCostHistoryStats = {
    actualCallCount: 0,
    totalHistoricalSpendUsd: 0,
    totalHistoricalTokens: 0,
    averageCostPerCallUsd: null,
  },
  tableReady = true
): ProviderBalanceSnapshotStore & { rows: StoredBalanceSnapshotRow[] } {
  const rows = [...initial];
  return {
    rows,
    async loadLatestSnapshots() {
      return { tableReady, snapshots: [...rows] };
    },
    async upsertSnapshot(_ownerId, row) {
      if (!tableReady) return { persisted: false, tableReady: false };
      const idx = rows.findIndex(
        (r) => r.provider === row.provider && r.sourceType === row.sourceType
      );
      if (idx >= 0) rows[idx] = row;
      else rows.unshift(row);
      return { persisted: true, tableReady: true };
    },
    async loadSumopodCostHistory() {
      return sumopodHistory;
    },
  };
}

function stripSqlComments(sql: string): string {
  return sql
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");
}

// ============================================================================
// SECTION I — 40 COMPREHENSIVE MOCK TESTS (T-01 .. T-40, $0.00 / Rp 0)
// ============================================================================

describe("Master Completion & System Enhancement — 40 Mock Tests (T-01..T-40)", () => {
  // --------------------------------------------------------------------------
  // A. RESOLUTION DECOUPLING & CENTRALIZED PRICING (T-01 .. T-06)
  // --------------------------------------------------------------------------
  describe("A. Resolution Decoupling & Pricing (T-01..T-06)", () => {
    it("T-01: maps 768P -> 720p as downscale with exact 30s rates ($2.88 / Rp 75.000)", () => {
      const plan = resolveVideoResolutionPlan("768P", "720p");
      expect(plan.conversionType).toBe("downscale");
      expect(plan.isUpscaled).toBe(false);
      expect(plan.conversionLabel).toBe("Downscaled 720P — Native Source 768P");

      const cost = calculateAlternativeVideoScenarioCosts({
        durationSeconds: 30,
        generationResolution: "768P",
        exportResolution: "720p",
      });
      expect(cost.primaryScenarioUsd.totalUsd).toBe(2.88);
      expect(cost.fallbackScenarioIdr.totalIdr).toBe(75_000);
      expect(cost.summed).toBe(false);
    });

    it("T-02: maps 2K -> 1080p as downscale with exact 30s rates ($4.68 / Rp 120.000)", () => {
      const plan = resolveVideoResolutionPlan("2K", "1080p");
      expect(plan.conversionType).toBe("downscale");
      expect(plan.isUpscaled).toBe(false);
      expect(plan.conversionLabel).toBe("Downscaled 1080P — Native Source 2K");

      const cost = calculateAlternativeVideoScenarioCosts({
        durationSeconds: 30,
        generationResolution: "2K",
        exportResolution: "1080p",
      });
      expect(cost.primaryScenarioUsd.totalUsd).toBe(4.68);
      expect(cost.fallbackScenarioIdr.totalIdr).toBe(120_000);
    });

    it("T-03: maps 768P -> 1080p as upscale with exact label 'Upscaled 1080P — Native Source 768P' at 768P rate", () => {
      const plan = resolveVideoResolutionPlan("768P", "1080p");
      expect(plan.conversionType).toBe("upscale");
      expect(plan.isUpscaled).toBe(true);
      expect(plan.conversionLabel).toBe("Upscaled 1080P — Native Source 768P");
      expect(plan.honestDisclosure).toContain("Upscaled 1080P — Native Source 768P");
      expect(plan.honestDisclosure).toContain("NOT native 1080P");

      const cost = calculateAlternativeVideoScenarioCosts({
        durationSeconds: 30,
        generationResolution: "768P",
        exportResolution: "1080p",
      });
      expect(cost.primaryScenarioUsd.totalUsd).toBe(2.88);
      expect(cost.fallbackScenarioIdr.totalIdr).toBe(75_000);
    });

    it("T-04: maps 2K -> 720p cleanly as downscale and bills strictly at 2K rate", () => {
      const plan = resolveVideoResolutionPlan("2K", "720p");
      expect(plan.conversionType).toBe("downscale");
      expect(plan.conversionMethod).toBe("downscale_2k_to_720p");
      expect(plan.conversionLabel).toBe("Downscaled 720P — Native Source 2K");

      const cost = calculateAlternativeVideoScenarioCosts({
        durationSeconds: 30,
        generationResolution: "2K",
        exportResolution: "720p",
      });
      expect(cost.primaryScenarioUsd.totalUsd).toBe(4.68);
      expect(cost.fallbackScenarioIdr.totalIdr).toBe(120_000);
    });

    it("T-05: changing Final Export Resolution (720p <-> 1080p) NEVER changes generation rate", () => {
      const scenes = makeSampleScenes(30);
      const plan720 = planEpisodeClips({
        runKey: "r1",
        targetDurationSeconds: 30,
        generationResolution: "768P",
        exportResolution: "720p",
        scenes,
      });
      const plan1080 = planEpisodeClips({
        runKey: "r1",
        targetDurationSeconds: 30,
        generationResolution: "768P",
        exportResolution: "1080p",
        scenes,
      });

      const est720 = estimatePhase4ProductionCosts({
        clips: plan720.clips,
        generationResolution: "768P",
        exportResolution: "720p",
        audioMode: "minimax_h3_native",
      });
      const est1080 = estimatePhase4ProductionCosts({
        clips: plan1080.clips,
        generationResolution: "768P",
        exportResolution: "1080p",
        audioMode: "minimax_h3_native",
      });

      expect(est720.usd.videoPrimaryUsd).toBe(2.88);
      expect(est1080.usd.videoPrimaryUsd).toBe(2.88);
      expect(est720.idr.videoFallbackIdr).toBe(75_000);
      expect(est1080.idr.videoFallbackIdr).toBe(75_000);
      expect(est1080.isUpscaled).toBe(true);
      expect(est1080.conversionLabel).toBe("Upscaled 1080P — Native Source 768P");
    });

    it("T-06: centralized pricing, FFmpeg disclosure, and non-summing invariants stay unified", () => {
      expect(CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond["768P"]).toBe(0.096);
      expect(CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond["2K"]).toBe(0.156);
      expect(CENTRALIZED_VIDEO_PRICING.kiosapi_id.perSecond["768P"]).toBe(2500);
      expect(CENTRALIZED_VIDEO_PRICING.kiosapi_id.perSecond["2K"]).toBe(4000);

      const ffmpegDisclosure = buildHonestResolutionDisclosure("768P", "1080p", 24);
      expect(ffmpegDisclosure).toContain("Upscaled 1080P — Native Source 768P");
      expect(ffmpegDisclosure).toContain("24 FPS");

      const est = estimatePhase4ProductionCosts({
        clips: planEpisodeClips({
          runKey: "u1",
          targetDurationSeconds: 30,
          generationResolution: "2K",
          exportResolution: "1080p",
          scenes: makeSampleScenes(30),
        }).clips,
        generationResolution: "2K",
        exportResolution: "1080p",
        audioMode: "minimax_h3_native",
      });
      expect(est.scenariosSummed).toBe(false);
      expect(est.costScenariosNote).toBe(PROVIDER_COST_SEPARATION_EXPLANATION_ID);
    });
  });

  // --------------------------------------------------------------------------
  // B. PROVIDER LABELS & DYNAMIC ROUTING CLARITY (T-07 .. T-11)
  // --------------------------------------------------------------------------
  describe("B. Provider Labels & Owner-Controlled Selection Clarity (T-07..T-11)", () => {
    it("T-07: owner-selected KiosAPI.com renders neutral owner-selectable labels with autoFallbackEnabled=false", () => {
      const labels = resolveVideoProviderLabels(
        { activeProvider: "kiosapi", status: "primary_active" },
        "id"
      );
      expect(labels.autoFallbackEnabled).toBe(false);
      expect(labels.isFallbackActive).toBe(false);
      expect(labels.activeHeading).toBe("Provider Video Pilihan Owner");
      expect(labels.activeDisplayName).toBe("KiosAPI.com");
      expect(labels.primaryRoleLabel).toBe("Opsi Provider (USD)");
      expect(labels.primaryStatusBadge).toBe("Aktif Dipilih Owner");
      expect(labels.secondaryRoleLabel).toBe("Opsi Provider (IDR)");
      expect(labels.secondaryStatusBadge).toBe("Tersedia untuk Dipilih");
    });

    it("T-08: owner-selected Kiosapi.id dynamically renders Kiosapi.id as Aktif Dipilih Owner without primary/backup hierarchy", () => {
      const labels = resolveVideoProviderLabels(
        { activeProvider: "kiosapi_id", status: "fallback_active" },
        "id"
      );
      expect(labels.autoFallbackEnabled).toBe(false);
      expect(labels.isFallbackActive).toBe(true);
      expect(labels.activeDisplayName).toBe("Kiosapi.id");
      expect(labels.secondaryStatusBadge).toBe("Aktif Dipilih Owner");
      expect(labels.primaryStatusBadge).toBe("Tersedia untuk Dipilih");
    });

    it("T-09: includes exact standardized owner-controlled selection & non-summing explanations verbatim", () => {
      const labels = resolveVideoProviderLabels(
        { activeProvider: "kiosapi", status: "primary_active" },
        "id"
      );
      expect(labels.routingExplanation).toBe(PROVIDER_ROUTING_EXPLANATION_ID);
      expect(labels.costSeparationExplanation).toBe(
        PROVIDER_COST_SEPARATION_EXPLANATION_ID
      );
      expect(labels.routingExplanation).toContain("tidak ada automatic fallback");
      expect(labels.costSeparationExplanation).toContain("tidak dijumlahkan");
    });

    it("T-10: strict error classifier blocks fallback on 401/403, 429, timeout, 502/504, and validation errors", () => {
      const nonFallbackErrors = [
        new ProviderError({
          provider: "kiosapi",
          code: "AUTH_ERROR",
          httpStatus: 401,
          message: "Invalid API key",
        }),
        new ProviderError({
          provider: "kiosapi",
          code: "AUTH_ERROR",
          httpStatus: 403,
          message: "Forbidden token group",
        }),
        new ProviderError({
          provider: "kiosapi",
          code: "RATE_LIMITED",
          httpStatus: 429,
          message: "Too many requests",
        }),
        new ProviderError({
          provider: "kiosapi",
          code: "TIMEOUT",
          message: "Request timed out",
        }),
        new ProviderError({
          provider: "kiosapi",
          code: "UPSTREAM_UNAVAILABLE",
          httpStatus: 502,
          message: "Bad gateway",
        }),
        new ProviderError({
          provider: "kiosapi",
          code: "UPSTREAM_UNAVAILABLE",
          httpStatus: 504,
          message: "Gateway timeout",
        }),
        new ProviderError({
          provider: "kiosapi",
          code: "VALIDATION_ERROR",
          httpStatus: 400,
          message: "Invalid aspect ratio",
        }),
      ];

      for (const err of nonFallbackErrors) {
        expect(shouldTriggerVideoProviderFallback(err)).toBe(false);
      }
    });

    it("T-11: automatic fallback classifier returns false even on official insufficient balance (owner-controlled selection only)", () => {
      const balanceErr = new ProviderError({
        provider: "kiosapi",
        code: "INSUFFICIENT_BALANCE",
        httpStatus: 402,
        message: "insufficient_balance: account quota exhausted",
      });
      expect(shouldTriggerVideoProviderFallback(balanceErr)).toBe(false);
    });
  });

  // --------------------------------------------------------------------------
  // C. MULTI-CHARACTER CAST SYSTEM (T-12 .. T-20)
  // --------------------------------------------------------------------------
  describe("C. Multi-Character Cast System (T-12..T-20)", () => {
    it("T-12: solo mascot (neoz only) never injects unselected vara or yuji into scenes", () => {
      const proj = makeSampleProject({
        presenterSlug: "neoz",
        mainCastSlugs: ["neoz"],
        targetDurationSeconds: 24,
      });
      const story = buildZeroCostDraftStoryTemplate({ project: proj });
      for (const scene of story.scenes) {
        expect(scene.characterSlugs).toEqual(["neoz"]);
        expect(scene.characterSlugs).not.toContain("vara");
        expect(scene.characterSlugs).not.toContain("yuji");
        for (const line of scene.dialogueLines) {
          expect(line.speakerSlug).toBe("neoz");
        }
      }
    });

    it("T-13: duo cast combos (neoz+vara, neoz+yuji, vara+yuji) produce multi-speaker dialogue & exact cast", () => {
      const combos: Array<[string, string, string]> = [
        ["neoz", "vara", "yuji"],
        ["neoz", "yuji", "vara"],
        ["vara", "yuji", "neoz"],
      ];
      for (const [a, b, excluded] of combos) {
        const proj = makeSampleProject({
          presenterSlug: null,
          mainCastSlugs: [a, b],
          targetDurationSeconds: 24,
        });
        const story = buildZeroCostDraftStoryTemplate({ project: proj });
        const allSlugs = new Set(story.scenes.flatMap((s) => s.characterSlugs));
        expect(allSlugs.has(a)).toBe(true);
        expect(allSlugs.has(b)).toBe(true);
        expect(allSlugs.has(excluded)).toBe(false);
        expect(story.scenes.some((s) => s.dialogueLines.length >= 2)).toBe(true);
      }
    });

    it("T-14: full trio (neoz+vara+yuji) assigns selective 1..3 characters per scene with assignments", () => {
      const proj = makeSampleProject({
        presenterSlug: "neoz",
        mainCastSlugs: ["neoz", "vara", "yuji"],
        targetDurationSeconds: 30,
      });
      const story = buildZeroCostDraftStoryTemplate({ project: proj });
      expect(story.scenes[0]?.characterSlugs.length).toBeLessThan(3);
      expect(story.scenes.some((s) => s.characterSlugs.length === 3)).toBe(true);
      for (const scene of story.scenes) {
        expect(scene.characterAssignments.length).toBe(scene.characterSlugs.length);
      }
    });

    it("T-15: optional presenter=null ('Tanpa Presenter') works across schema, story, and publishing", () => {
      const parsed = createProjectInputSchema.parse({
        title: "Ensemble Tanpa Presenter",
        ideaPrompt: "Dua detektif anime memecahkan sinyal misterius bersama.",
        contentType: "entertainment",
        genres: ["Mystery"],
        platform: "youtube",
        presenterSlug: null,
        mainCastSlugs: ["vara", "yuji"],
        generationResolution: "768P",
        targetResolution: "1080p",
      });
      expect(parsed.presenterSlug).toBeNull();
      expect(parsed.mainCastSlugs).toEqual(["vara", "yuji"]);

      const proj = makeSampleProject({
        presenterSlug: null,
        mainCastSlugs: ["vara", "yuji"],
      });
      const story = buildZeroCostDraftStoryTemplate({ project: proj });
      expect(story.hook.toLowerCase()).toContain("tanpa presenter");

      const pkg = buildPublishingPackage({
        productionRunId: "run-1",
        projectId: proj.id,
        projectTitle: proj.title,
        storySummary: proj.ideaPrompt,
        genres: proj.genres,
        presenterSlug: null,
        language: "id",
        clips: [
          {
            clipOrder: 1,
            sceneTitle: "Opening",
            durationSeconds: 6,
            characterSlugs: ["vara", "yuji"],
          },
        ],
      });
      expect(pkg.thumbnail.accentHex).toBe("#E11D48");
      expect(pkg.thumbnail.paidImageGenerationUsed).toBe(false);
    });

    it("T-16: rejects empty mainCastSlugs and presenterSlug=null without mainCastSlugs", () => {
      const emptyCast = createProjectInputSchema.safeParse({
        title: "Invalid Empty Cast",
        ideaPrompt: "Ide cerita panjang lebih dari sepuluh karakter.",
        contentType: "entertainment",
        genres: ["Action"],
        platform: "youtube",
        mainCastSlugs: [],
      });
      expect(emptyCast.success).toBe(false);

      const noPresenterNoCast = createProjectInputSchema.safeParse({
        title: "Invalid No Cast",
        ideaPrompt: "Ide cerita panjang lebih dari sepuluh karakter.",
        contentType: "entertainment",
        genres: ["Action"],
        platform: "youtube",
        presenterSlug: null,
      });
      expect(noPresenterNoCast.success).toBe(false);
    });

    it("T-17: accepts custom original/NPC cast slugs while protecting neoz/vara/yuji from AI overwrite", () => {
      const parsed = createProjectInputSchema.parse({
        title: "Tim Plus Detektif Baru",
        ideaPrompt: "Neoz bekerja sama dengan Kairo menyelidiki stasiun tua.",
        contentType: "entertainment",
        genres: ["Mystery"],
        platform: "youtube",
        presenterSlug: "neoz",
        mainCastSlugs: ["neoz", "kairo_detektif"],
      });
      expect(parsed.mainCastSlugs).toContain("kairo_detektif");

      const filtered = filterProtectedNewCharacters([
        {
          slug: "neoz",
          name: "Fake Neoz",
          role: "protagonist",
          description: "Attempted overwrite",
          faceSpec: "bad",
          hairSpec: "blonde",
          eyeSpec: "green",
          bodyProportions: "tall",
          outfitSpec: "white suit",
          accessoriesSpec: "none",
          personalitySpec: "goofy",
          accentColor: "#FFFFFF",
        },
        {
          slug: "kairo_detektif",
          name: "Kairo",
          role: "supporting",
          description: "Detektif cybernetic veteran",
          faceSpec: "Sharp jaw",
          hairSpec: "Short dark slate",
          eyeSpec: "Amber cyber lens",
          bodyProportions: "Athletic adult",
          outfitSpec: "Charcoal trench coat",
          accessoriesSpec: "Pocket scanner",
          personalitySpec: "Dry humor and observant",
          accentColor: "#38BDF8",
        },
      ]);
      expect(filtered.strippedOfficialSlugs).toEqual(["neoz"]);
      expect(filtered.allowed.map((c) => c.slug)).toEqual(["kairo_detektif"]);
    });

    it("T-18: DeepSeek prompt injects rich canonical traits & relationship dynamics (not flat names)", () => {
      const proj = makeSampleProject({
        presenterSlug: null,
        mainCastSlugs: ["neoz", "vara", "yuji"],
        generationResolution: "768P",
        targetResolution: "1080p",
      });
      const msgs = buildCreativeStoryMessages({ project: proj });
      const sys = msgs[0]?.content ?? "";
      const usr = msgs[1]?.content ?? "";

      expect(sys).toContain("MULTI-CHARACTER DIRECTION");
      expect(sys).toContain("NO-PRESENTER MODE");
      expect(usr).toContain("Generation Resolution: 768P");
      expect(usr).toContain("Character Relationship & Interaction Dynamics:");
      expect(usr).toContain("Neoz & Vara");
      expect(usr).toContain("Neoz & Yuji");
      expect(usr).toContain("Full Trio (Neoz + Vara + Yuji)");
      expect(usr).toContain("characterAssignments");
    });

    it("T-19: independent per-character lock tracks only explicitly selected & locked characters", () => {
      const parsed = createProjectInputSchema.parse({
        title: "Lock Parsial",
        ideaPrompt: "Neoz dan Vara tampil, hanya Neoz yang dikunci dulu.",
        contentType: "entertainment",
        genres: ["Drama"],
        platform: "youtube",
        presenterSlug: "neoz",
        mainCastSlugs: ["neoz", "vara"],
        lockedCharacterSlugs: ["neoz"],
      });
      expect(parsed.lockedCharacterSlugs).toEqual(["neoz"]);
      expect(parsed.lockedCharacterSlugs).not.toContain("vara");
      expect(parsed.lockedCharacterSlugs).not.toContain("yuji");
    });

    it("T-20: legacy single-character fallback + per-character Voice Bible without auto-select", () => {
      const legacy = resolveEffectiveCastSelection({ presenterSlug: "vara" });
      expect(legacy.presenterSlug).toBe("vara");
      expect(legacy.mainCastSlugs).toEqual(["vara"]);

      const voicePlan = buildSceneVoiceTimeline({
        audioMode: "voice_bible_tts_mix",
        mascotBible: [
          {
            characterSlug: "neoz",
            characterName: "Neoz",
            approvedStatus: "approved",
            isLocked: true,
            approvedVoiceId: "Indonesian_CaringMan",
            modelId: "minimax/speech-2.8-turbo",
            voiceVersion: 1,
            approvedAt: "2026-12-06T00:00:00Z",
            identitySummary: "Cool voice",
          } as never,
          {
            characterSlug: "vara",
            characterName: "Vara",
            approvedStatus: "unapproved",
            isLocked: false,
            approvedVoiceId: null,
            modelId: "minimax/speech-2.8-turbo",
            voiceVersion: 0,
            approvedAt: null,
            identitySummary: "Warm voice",
          } as never,
        ],
        npcAssignments: [],
        scenes: [
          {
            ...makeSampleScenes(6)[0]!,
            characterSlugs: ["neoz", "vara"],
            dialogueCues: [
              {
                id: "c1",
                speakerSlug: "neoz",
                speakerName: "Neoz",
                text: "Kita mulai.",
                language: "id",
                startSec: 0.2,
                endSec: 2.0,
              },
              {
                id: "c2",
                speakerSlug: "vara",
                speakerName: "Vara",
                text: "Siap, Neoz.",
                language: "id",
                startSec: 2.2,
                endSec: 4.5,
              },
            ],
          },
        ],
      });

      expect(voicePlan.ready).toBe(false);
      expect(voicePlan.status).toBe("voice_approval_required");
      expect(voicePlan.missingSpeakers).toEqual(["Vara"]);
      expect(voicePlan.timeline[0]?.voiceStatus).toBe("locked_approved");
      expect(voicePlan.timeline[1]?.providerVoiceId).toBeNull(); // ZERO auto-select!
    });
  });

  // --------------------------------------------------------------------------
  // D. PROVIDER BALANCE & BUDGET MONITOR (T-21 .. T-30)
  // --------------------------------------------------------------------------
  describe("D. Provider Balance & Budget Monitor (T-21..T-30)", () => {
    it("T-21: Kiosapi.id live read-only fetch returns truthStatus='live', verified status, and Rp 0 cost", async () => {
      const store = makeMemoryBalanceStore();
      const mockClient: KiosApiIdBalanceClient = {
        getBalance: vi.fn().mockResolvedValue({
          balanceRupiah: 250_000,
          bonusTokens: 500,
          monthlyCapRupiah: 1_000_000,
          monthSpendRupiah: 45_000,
          durationMs: 42,
        }),
        getTier: vi.fn().mockResolvedValue({
          tier: "Silver",
          discountPct: 5,
          effectiveDiscountPct: 5,
          monthSpendRupiah: 45_000,
          prevMonthSpendRupiah: 120_000,
          nextTier: null,
          durationMs: 30,
        }),
        getUsageHistory: vi.fn().mockResolvedValue({
          days: 7,
          totalRupiah: 15_000,
          totalRequests: 6,
          entries: [
            { date: "2026-12-06", model: "minimax/speech-2.8-turbo", requests: 6, costRupiah: 15_000, tokens: 0 },
          ],
          durationMs: 55,
        }),
      };

      const svc = new ProviderBalanceMonitorService({
        store,
        createKiosApiIdClient: () => mockClient,
        envSource: { KIOS_ID_API_KEY: "kios_live_mock_key_123456" },
        cache: new Map(),
      });

      const snap = await svc.getSnapshot(OWNER_ID, { forceRefresh: true, days: 7 });
      expect(snap.kiosapiId.truthStatus).toBe("live");
      expect(snap.kiosapiId.connectionStatus).toBe("verified");
      expect(snap.kiosapiId.balanceRupiah).toBe(250_000);
      expect(snap.kiosapiId.tier?.name).toBe("Silver");
      expect(snap.kiosapiId.tier?.effectiveDiscountPct).toBe(5);
      expect(snap.kiosapiId.usageHistory?.totalRequests).toBe(6);
      expect(snap.billedCostUsd).toBe(0);
      expect(snap.billedCostIdr).toBe(0);
    });

    it("T-22: KiosApiIdAdapter.getUsageHistory calls GET /v1/pemakaian?hari=14 and parses entries", async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              { tanggal: "2026-12-05", model: "minimax/h3", requests: 2, biaya_rupiah: 30_000 },
              { tanggal: "2026-12-06", model: "minimax/speech-2.8-turbo", requests: 4, biaya_rupiah: 5_000 },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );
      const adapter = new KiosApiIdAdapter({
        apiKey: "kios_live_unit_test_key_999",
        fetchImpl: fetchSpy as unknown as typeof fetch,
      });

      const res = await adapter.getUsageHistory(14);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [calledUrl, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(calledUrl).toBe("https://api.kiosapi.id/v1/pemakaian?hari=14");
      expect(init.method).toBe("GET");
      expect(res.totalRupiah).toBe(35_000);
      expect(res.totalRequests).toBe(6);
      expect(res.entries).toHaveLength(2);
    });

    it("T-23: timeout / 503 preserves last known Kiosapi.id balance (NEVER resets to 0!) and marks 'stale'", async () => {
      const store = makeMemoryBalanceStore([
        {
          provider: "kiosapi_id",
          sourceType: "live_cache",
          currency: "IDR",
          balanceUsd: null,
          balanceIdr: 185_000,
          aiBalanceUsd: null,
          mainBillingCreditUsd: null,
          apiKeySpendingLimitUsd: null,
          tierName: "Reguler",
          discountPct: 0,
          monthSpendIdr: 20_000,
          bonusTokens: 0,
          monthlyCapIdr: null,
          notes: "",
          lastError: null,
          capturedAt: "2026-12-07T00:00:00.000Z",
          metadata: {},
        },
      ]);

      const failingClient: KiosApiIdBalanceClient = {
        getBalance: vi.fn().mockRejectedValue(
          new ProviderError({
            provider: "kiosapi_id",
            code: "TIMEOUT",
            message: "Upstream timeout",
          })
        ),
        getTier: vi.fn().mockRejectedValue(new Error("timeout")),
        getUsageHistory: vi.fn().mockRejectedValue(new Error("timeout")),
      };

      const svc = new ProviderBalanceMonitorService({
        store,
        createKiosApiIdClient: () => failingClient,
        envSource: { KIOS_ID_API_KEY: "kios_live_mock_key_123456" },
        cache: new Map(),
      });

      const snap = await svc.getSnapshot(OWNER_ID, { forceRefresh: true });
      expect(snap.kiosapiId.balanceRupiah).toBe(185_000); // NOT 0!
      expect(snap.kiosapiId.truthStatus).toBe("stale");
      expect(snap.kiosapiId.connectionStatus).toBe("provider_unavailable");
      expect(snap.kiosapiId.lastError).toContain("timeout");
    });

    it("T-24: HTTP 401 from Kiosapi.id marks connectionStatus='unauthorized' while preserving last balance", async () => {
      const store = makeMemoryBalanceStore([
        {
          provider: "kiosapi_id",
          sourceType: "live_cache",
          currency: "IDR",
          balanceUsd: null,
          balanceIdr: 92_500,
          aiBalanceUsd: null,
          mainBillingCreditUsd: null,
          apiKeySpendingLimitUsd: null,
          tierName: null,
          discountPct: null,
          monthSpendIdr: null,
          bonusTokens: null,
          monthlyCapIdr: null,
          notes: "",
          lastError: null,
          capturedAt: "2026-12-06T23:00:00.000Z",
          metadata: {},
        },
      ]);
      const unauthClient: KiosApiIdBalanceClient = {
        getBalance: vi.fn().mockRejectedValue(
          new ProviderError({
            provider: "kiosapi_id",
            code: "AUTH_ERROR",
            httpStatus: 401,
            message: "Unauthorized Bearer kios_live_secretvalue1234",
          })
        ),
        getTier: vi.fn().mockRejectedValue(new Error("401")),
        getUsageHistory: vi.fn().mockRejectedValue(new Error("401")),
      };

      const svc = new ProviderBalanceMonitorService({
        store,
        createKiosApiIdClient: () => unauthClient,
        envSource: { KIOS_ID_API_KEY: "kios_live_mock_key_123456" },
        cache: new Map(),
      });

      const snap = await svc.getSnapshot(OWNER_ID, { forceRefresh: true });
      expect(snap.kiosapiId.connectionStatus).toBe("unauthorized");
      expect(snap.kiosapiId.balanceRupiah).toBe(92_500);
      expect(snap.kiosapiId.lastError).not.toContain("kios_live_secretvalue1234");
    });

    it("T-25: balance refresh never mutates media_provider_state", async () => {
      const store = makeMemoryBalanceStore();
      const svc = new ProviderBalanceMonitorService({
        store,
        createKiosApiIdClient: () => ({
          getBalance: vi.fn().mockResolvedValue({
            balanceRupiah: 0,
            bonusTokens: 0,
            monthlyCapRupiah: null,
            monthSpendRupiah: 0,
            durationMs: 10,
          }),
          getTier: vi.fn().mockResolvedValue({
            tier: "Reguler",
            discountPct: 0,
            effectiveDiscountPct: 0,
            monthSpendRupiah: 0,
            prevMonthSpendRupiah: 0,
            nextTier: null,
            durationMs: 10,
          }),
          getUsageHistory: vi.fn().mockResolvedValue({
            days: 7,
            totalRupiah: 0,
            totalRequests: 0,
            entries: [],
            durationMs: 10,
          }),
        }),
        envSource: { KIOS_ID_API_KEY: "kios_live_mock_key_123456" },
        cache: new Map(),
      });

      const snap = await svc.getSnapshot(OWNER_ID, { forceRefresh: true });
      expect(snap.providerStateMutated).toBe(false);
    });

    it("T-26: 60s server cache deduplicates calls until forceRefresh=true bypasses it", async () => {
      const store = makeMemoryBalanceStore();
      const getBalance = vi.fn().mockResolvedValue({
        balanceRupiah: 300_000,
        bonusTokens: 0,
        monthlyCapRupiah: null,
        monthSpendRupiah: 0,
        durationMs: 12,
      });
      const nowMs = { val: Date.parse("2026-12-07T01:00:00.000Z") };
      const svc = new ProviderBalanceMonitorService({
        store,
        createKiosApiIdClient: () => ({
          getBalance,
          getTier: vi.fn().mockResolvedValue({
            tier: "Reguler",
            discountPct: 0,
            effectiveDiscountPct: 0,
            monthSpendRupiah: 0,
            prevMonthSpendRupiah: 0,
            nextTier: null,
            durationMs: 5,
          }),
          getUsageHistory: vi.fn().mockResolvedValue({
            days: 7,
            totalRupiah: 0,
            totalRequests: 0,
            entries: [],
            durationMs: 5,
          }),
        }),
        envSource: { KIOS_ID_API_KEY: "kios_live_mock_key_123456" },
        cache: new Map(),
        cacheTtlMs: 60_000,
        now: () => new Date(nowMs.val),
      });

      const first = await svc.getSnapshot(OWNER_ID);
      expect(first.cached).toBe(false);
      expect(getBalance).toHaveBeenCalledTimes(1);

      nowMs.val += 15_000;
      const second = await svc.getSnapshot(OWNER_ID);
      expect(second.cached).toBe(true);
      expect(getBalance).toHaveBeenCalledTimes(1);

      const third = await svc.getSnapshot(OWNER_ID, { forceRefresh: true });
      expect(third.cached).toBe(false);
      expect(getBalance).toHaveBeenCalledTimes(2);
    });

    it("T-27: KiosAPI.com displays honest no-public-API notice, saves manual USD snapshot, and marks stale > 7d", async () => {
      const store = makeMemoryBalanceStore();
      const clock = { val: Date.parse("2026-12-07T00:00:00.000Z") };
      const svc = new ProviderBalanceMonitorService({
        store,
        envSource: { MINIMAX_API_KEY: "sk-minimax-mock-123456" },
        cache: new Map(),
        now: () => new Date(clock.val),
      });

      const emptySnap = await svc.getSnapshot(OWNER_ID, { skipLiveFetch: true });
      expect(emptySnap.kiosapi.publicBalanceApiSupported).toBe(false);
      expect(emptySnap.kiosapi.publicApiNotice).toBe(
        UNAVAILABLE_PUBLIC_BALANCE_MESSAGE_ID
      );
      expect(emptySnap.kiosapi.dashboardUrl).toBe("https://kiosapi.com");
      expect(emptySnap.kiosapi.truthStatus).toBe("unavailable");

      await svc.saveManualSnapshot(OWNER_ID, {
        provider: "kiosapi",
        balanceUsd: 15.5,
        notes: "Top up manual",
      });
      const freshSnap = await svc.getSnapshot(OWNER_ID, { skipLiveFetch: true });
      expect(freshSnap.kiosapi.truthStatus).toBe("manual_snapshot");
      expect(freshSnap.kiosapi.manualBalanceUsd).toBe(15.5);

      clock.val += MANUAL_SNAPSHOT_STALE_MS + 1_000;
      const staleSnap = await svc.getSnapshot(OWNER_ID, { skipLiveFetch: true });
      expect(staleSnap.kiosapi.truthStatus).toBe("stale");
      expect(staleSnap.kiosapi.manualBalanceUsd).toBe(15.5);
    });

    it("T-28: Sumopod strictly separates AI Balance, Main Billing Credit, and API Key Spending Limit", async () => {
      const store = makeMemoryBalanceStore();
      const svc = new ProviderBalanceMonitorService({
        store,
        envSource: { DEEPSEEK_API_KEY: "sk-sumopod-mock-123456" },
        cache: new Map(),
      });

      await svc.saveManualSnapshot(OWNER_ID, {
        provider: "sumopod",
        aiBalanceUsd: 12.25,
        mainBillingCreditUsd: 50.0,
        apiKeySpendingLimitUsd: 20.0,
        notes: "Separated buckets",
      });

      const snap = await svc.getSnapshot(OWNER_ID, { skipLiveFetch: true });
      expect(snap.sumopod.publicBalanceApiSupported).toBe(false);
      expect(snap.sumopod.aiBalanceUsd).toBe(12.25);
      expect(snap.sumopod.mainBillingCreditUsd).toBe(50.0);
      expect(snap.sumopod.apiKeySpendingLimitUsd).toBe(20.0);
      expect(snap.sumopod.truthStatus).toBe("manual_snapshot");
    });

    it("T-29: Sumopod estimator returns 'Insufficient usage history' when empty, else uses actual cost_records", () => {
      const emptyEst = computeSumopodUsageEstimate({
        aiBalanceUsd: 10,
        history: {
          actualCallCount: 0,
          totalHistoricalSpendUsd: 0,
          totalHistoricalTokens: 0,
          averageCostPerCallUsd: null,
        },
      });
      expect(emptyEst.sufficientHistory).toBe(false);
      expect(emptyEst.statusText).toBe("Insufficient usage history");
      expect(emptyEst.estimatedRemainingCallsFromAiBalance).toBeNull();

      const realEst = computeSumopodUsageEstimate({
        aiBalanceUsd: 1.0,
        history: {
          actualCallCount: 5,
          totalHistoricalSpendUsd: 0.05,
          totalHistoricalTokens: 100_000,
          averageCostPerCallUsd: 0.01,
        },
      });
      expect(realEst.sufficientHistory).toBe(true);
      expect(realEst.estimatedRemainingCallsFromAiBalance).toBe(100);
    });

    it("T-30: computeVideoBudgetForecast computes 30s/1m/3m/5m/10m across 768P & 2K without summing currencies", () => {
      const usdFc = computeVideoBudgetForecast({
        provider: "kiosapi",
        balanceAmount: 9.6,
        sourceStatus: "manual_snapshot",
      });
      expect(usdFc.currency).toBe("USD");
      expect(usdFc.byResolution["768P"].maxGenerationSeconds).toBe(100);
      expect(usdFc.byResolution["768P"].scenarios.map((s) => s.label)).toEqual([
        "30s",
        "1m",
        "3m",
        "5m",
        "10m",
      ]);
      expect(usdFc.byResolution["768P"].scenarios[0]?.estimatedCost).toBe(2.88);
      expect(usdFc.byResolution["768P"].scenarios[0]?.affordable).toBe(true);
      expect(usdFc.byResolution["768P"].scenarios[2]?.affordable).toBe(false);
      expect(usdFc.byResolution["2K"].scenarios[0]?.estimatedCost).toBe(4.68);

      const idrFc = computeVideoBudgetForecast({
        provider: "kiosapi_id",
        balanceAmount: 250_000,
        sourceStatus: "live",
        discountPct: 0,
      });
      expect(idrFc.currency).toBe("IDR");
      expect(idrFc.byResolution["768P"].maxGenerationSeconds).toBe(100);
      expect(idrFc.byResolution["768P"].scenarios[0]?.estimatedCost).toBe(75_000);
      expect(idrFc.byResolution["2K"].scenarios[0]?.estimatedCost).toBe(120_000);
      expect(idrFc.disclaimer).toContain("retry");
    });
  });

  // --------------------------------------------------------------------------
  // E. KIOS_ID_API_KEY ENVIRONMENT & SECURITY DIAGNOSTICS (T-31 .. T-35)
  // --------------------------------------------------------------------------
  describe("E. Environment & Security Diagnostics (T-31..T-35)", () => {
    it("T-31: preserves canonical KIOS_ID_API_KEY and NEVER falls back to wrong aliases", () => {
      const cfgFromWrongAlias = getKiosApiIdConfig({
        KIOSAPI_API_KEY: "kios_live_wrong_name_should_not_load",
        KIOSAPI_ID_API_KEY: "kios_live_wrong_name_2_should_not_load",
      });
      expect(cfgFromWrongAlias).toBeNull();

      const cfgCanonical = getKiosApiIdConfig({
        KIOS_ID_API_KEY: "kios_live_canonical_123456",
      });
      expect(cfgCanonical?.apiKey).toBe("kios_live_canonical_123456");
    });

    it("T-32: detects wrong alias names (KIOSAPI_API_KEY / KIOSAPI_ID_API_KEY) without ever printing values", () => {
      const secretVal = "kios_live_TOPSECRET_DO_NOT_LEAK_987654";
      const diag = diagnoseKiosApiIdEnvKey({
        VERCEL_ENV: "preview",
        KIOSAPI_API_KEY: secretVal,
      });
      expect(diag.configured).toBe(false);
      expect(diag.connectionStatus).toBe("not_configured");
      expect(diag.wrongAliasesDetected).toContain("KIOSAPI_API_KEY");
      expect(JSON.stringify(diag)).not.toContain(secretVal);
    });

    it("T-33: distinguishes local, vercel_preview, and vercel_production with Preview redeploy guidance", () => {
      expect(detectRuntimeEnvironment({})).toBe("local");
      expect(detectRuntimeEnvironment({ VERCEL_ENV: "preview" })).toBe("vercel_preview");
      expect(detectRuntimeEnvironment({ VERCEL_ENV: "production" })).toBe(
        "vercel_production"
      );

      const previewDiag = diagnoseKiosApiIdEnvKey({ VERCEL_ENV: "preview" });
      expect(previewDiag.environment).toBe("vercel_preview");
      expect(previewDiag.ownerActionHint).toContain("Preview");
      expect(previewDiag.ownerActionHint).toContain("KIOS_ID_API_KEY");
      expect(previewDiag.ownerActionHint).toContain("Redeploy");
    });

    it("T-34: classifyProviderConnectionStatus covers all 5 exact statuses", () => {
      expect(classifyProviderConnectionStatus({ configured: false })).toBe(
        "not_configured"
      );
      expect(
        classifyProviderConnectionStatus({ configured: true, verifiedAttempted: false })
      ).toBe("configured_not_verified");
      expect(
        classifyProviderConnectionStatus({
          configured: true,
          verifiedAttempted: true,
          ok: true,
        })
      ).toBe("verified");
      expect(
        classifyProviderConnectionStatus({
          configured: true,
          verifiedAttempted: true,
          ok: false,
          httpStatus: 401,
        })
      ).toBe("unauthorized");
      expect(
        classifyProviderConnectionStatus({
          configured: true,
          verifiedAttempted: true,
          ok: false,
          httpStatus: 503,
        })
      ).toBe("provider_unavailable");
    });

    it("T-35: hard paid execution flags stay OFF and sanitizeSecrets redacts all key patterns", () => {
      expect(PAID_VIDEO_GENERATION_ENABLED).toBe(false);
      expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);

      const redacted = sanitizeSecrets(
        "Authorization: Bearer abc.def.ghi sk-1234567890abcd kios_live_1234567890 sb_secret_abcdefgh1234"
      );
      expect(redacted).not.toContain("abc.def.ghi");
      expect(redacted).not.toContain("sk-1234567890abcd");
      expect(redacted).not.toContain("kios_live_1234567890");
      expect(redacted).not.toContain("sb_secret_abcdefgh1234");
    });
  });

  // --------------------------------------------------------------------------
  // F. DATABASE MIGRATION 000008 & OWNER-ONLY API INTEGRITY (T-36 .. T-40)
  // --------------------------------------------------------------------------
  describe("F. Database Migration 000008 & Security Audit (T-36..T-40)", () => {
    const migrationPath = path.resolve(
      process.cwd(),
      "supabase/migrations/20261206000008_phase4_master_enhancements.sql"
    );
    const rawSql = fs.readFileSync(migrationPath, "utf8");
    const sqlNoComments = stripSqlComments(rawSql).toLowerCase();

    it("T-36: migration 000008 is atomic (begin/commit), idempotent, and has ZERO DROP TABLE or TRUNCATE", () => {
      expect(sqlNoComments).toContain("begin;");
      expect(sqlNoComments).toContain("commit;");
      expect(sqlNoComments).not.toMatch(/\bdrop\s+table\b/);
      expect(sqlNoComments).not.toMatch(/\btruncate\s+(table|only|public\.)/);
      expect(sqlNoComments).toContain("create table if not exists public.project_cast_members");
      expect(sqlNoComments).toContain("create table if not exists public.scene_character_assignments");
      expect(sqlNoComments).toContain("create table if not exists public.provider_balance_snapshots");
    });

    it("T-37: adds generation_resolution, main_cast_slugs, and nullable presenter_slug with single-column CHECK invariant", () => {
      expect(sqlNoComments).toContain("add column generation_resolution text not null default '2k'");
      expect(sqlNoComments).toContain("check (generation_resolution in ('768p', '2k'))");
      expect(sqlNoComments).toContain("add column main_cast_slugs text[] not null default '{}'::text[]");
      expect(sqlNoComments).toContain("alter column presenter_slug drop not null");
      expect(sqlNoComments).toContain("chk_projects_presenter_slug_optional");
      expect(sqlNoComments).toContain("chk_series_presenter_slug_optional");
      expect(sqlNoComments).toContain("if v_proj_con_count <> 1 then");
      expect(sqlNoComments).toContain("if v_series_con_count <> 1 then");
    });

    it("T-38: defines strict provider-currency-source binding & partial unique index for optional single presenter", () => {
      expect(sqlNoComments).toContain("idx_project_cast_one_presenter_per_project");
      expect(sqlNoComments).toContain("where is_presenter = true");
      expect(sqlNoComments).toContain("chk_balance_snapshot_provider_binding");
      expect(sqlNoComments).toContain(
        "(provider = 'kiosapi' and currency = 'usd' and source_type = 'manual_snapshot')"
      );
      expect(sqlNoComments).toContain(
        "(provider = 'sumopod' and currency = 'usd' and source_type = 'manual_snapshot')"
      );
      expect(sqlNoComments).toContain(
        "(provider = 'kiosapi_id' and currency = 'idr' and source_type = 'live_cache')"
      );
    });

    it("T-39: enforces RLS, authenticated=SELECT ONLY, SECURITY INVOKER + empty search_path, and privilege self-check", () => {
      for (const tbl of [
        "project_cast_members",
        "scene_character_assignments",
        "provider_balance_snapshots",
      ]) {
        expect(sqlNoComments).toContain(`alter table public.${tbl} enable row level security`);
        expect(sqlNoComments).toContain(
          `revoke all on table public.${tbl} from public, anon, authenticated`
        );
        expect(sqlNoComments).toContain(`grant select on table public.${tbl} to authenticated`);
        expect(sqlNoComments).toContain(`grant all on table public.${tbl} to service_role`);
      }
      expect(sqlNoComments).toContain("using ((select auth.uid()) = user_id)");
      expect(sqlNoComments).toContain("security invoker");
      expect(sqlNoComments).toContain("set search_path = ''");
      expect(sqlNoComments).toContain("has_table_privilege");
    });

    it("T-40: all 4 new API routes enforce requireVerifiedOwnerApi, no-store headers, and anti-spoofing on POST", () => {
      const routeChecks = [
        { file: "src/app/api/creative/cast/route.ts", isPost: true },
        { file: "src/app/api/creative/scenes/assign/route.ts", isPost: true },
        { file: "src/app/api/billing/balances/route.ts", isPost: false },
        { file: "src/app/api/billing/snapshots/route.ts", isPost: true },
      ];
      for (const rc of routeChecks) {
        const content = fs.readFileSync(path.resolve(process.cwd(), rc.file), "utf8");
        expect(content).toContain("requireVerifiedOwnerApi");
        expect(content).toContain("private, no-store");
        if (rc.isPost) {
          expect(content).toContain("assertNoClientUserIdOverride");
        }
      }
    });
  });
});
