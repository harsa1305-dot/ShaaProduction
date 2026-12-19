import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { nextConfig } from "../next.config";
import {
  DEFAULT_SPENDING_CONTROLS,
  evaluateSpendingGuardrail,
  getOwnerPaymentReadinessReport,
  normalizeSpendingControlUpdate,
  ProviderBalanceMonitorService,
  spendingControlInputSchema,
} from "@/lib/billing";
import { shouldPersistOperationalWrites } from "@/lib/env";
import { checkRateLimit, resetRateLimitStore } from "@/lib/security/rate-limit";
import {
  buildZeroCostDraftStoryTemplate,
  generateStructuredStoryBundle,
} from "@/lib/creative/creative-service";
import {
  buildDurationPacingProfile,
  buildInformationalFactCheckSummary,
  enforceProjectCastDiscipline,
} from "@/lib/production/cinematography-pacing";
import {
  estimatePhase4ProductionCosts,
  planEpisodeClips,
} from "@/lib/production/clip-planner";
import {
  ProductionOrchestrator,
  type CreateProductionRunStoreInput,
  type EnqueueProductionJobInput,
  type PersistedProductionJobRecord,
  type ProductionClipPatch,
  type ProductionRunPatch,
  type ProductionStore,
} from "@/lib/production/orchestrator";
import { buildPublishingPackage } from "@/lib/production/publishing-package";
import { computeSha256Hex, type ProductionStoragePort } from "@/lib/production/storage-service";
import {
  buildDefaultProductionTimeline,
  syncTimelineToActualAudioDurations,
} from "@/lib/production/timeline-service";
import {
  PAID_VIDEO_GENERATION_ENABLED,
  PAID_VOICE_GENERATION_ENABLED,
  type CharacterReferenceSummary,
  type CreativeSceneInput,
  type PlannedClipSpec,
  type ProductionApprovalGateInput,
  type ProductionApprovalRecord,
  type ProductionClipRecord,
  type ProductionRunRecord,
  type ProductionTimelineRecord,
  type PublishingPackageRecord,
  type VideoAssetRecord,
} from "@/lib/production/types";
import {
  assertNoClientUserIdOverride,
  extractVisemesFromLocalizedAudioBytes,
  InMemoryAudioTakeStore,
  synthesizeOrReuseAudioTake,
} from "@/lib/voice";
import { buildDefaultMediaProviderState } from "@/lib/video/types";
import { buildFfmpegAssemblyArgs } from "@/lib/worker/ffmpeg-assembler";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";

function buildPcm16MonoWav(durationSec: number, sampleRate = 16000): Uint8Array {
  const numSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const dataSize = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const envelope = Math.sin(Math.PI * ((t % 0.4) / 0.4));
    const sample = Math.round(Math.sin(2 * Math.PI * 220 * t) * 14000 * envelope);
    view.setInt16(44 + i * 2, sample, true);
  }
  return new Uint8Array(buf);
}

describe("Phase 7 — Security Hardening, Env Isolation, Spending Controls & Ops Readiness", () => {
  beforeEach(() => {
    resetRateLimitStore();
  });

  it("configures global HTTP security headers in next.config.ts", async () => {
    expect(typeof nextConfig.headers).toBe("function");
    const headerRules = await nextConfig.headers!();
    const globalRule = headerRules.find((r) => r.source === "/(.*)");
    expect(globalRule).toBeDefined();

    const byKey = new Map(globalRule!.headers.map((h) => [h.key, h.value]));
    expect(byKey.get("X-Frame-Options")).toBe("DENY");
    expect(byKey.get("X-Content-Type-Options")).toBe("nosniff");
    expect(byKey.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(byKey.get("Permissions-Policy")).toContain("camera=()");
    expect(byKey.get("Strict-Transport-Security")).toContain("max-age=");
    expect(byKey.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(byKey.get("Content-Security-Policy")).toContain("https://*.supabase.co");
  });

  it("enforces bounded sliding-window rate limiting and recovers after window expiry", () => {
    const t0 = 1_700_000_000_000;
    const policy = { limit: 3, windowMs: 10_000 };

    expect(checkRateLimit("owner:test", policy, t0).allowed).toBe(true);
    expect(checkRateLimit("owner:test", policy, t0 + 1000).allowed).toBe(true);
    expect(checkRateLimit("owner:test", policy, t0 + 2000).allowed).toBe(true);

    const blocked = checkRateLimit("owner:test", policy, t0 + 3000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);

    // After sliding window passes, requests succeed again
    const recovered = checkRateLimit("owner:test", policy, t0 + 11_000);
    expect(recovered.allowed).toBe(true);
  });

  it("isolates Preview operational DB writes fail-closed in env helper and ProviderBalanceMonitorService", async () => {
    expect(shouldPersistOperationalWrites({ VERCEL_ENV: "preview" })).toBe(false);
    expect(
      shouldPersistOperationalWrites({ VERCEL_ENV: "production", VERCEL_TARGET_ENV: "preview" })
    ).toBe(false);
    expect(shouldPersistOperationalWrites({ NODE_ENV: "production" })).toBe(false);
    expect(shouldPersistOperationalWrites({ VERCEL: "1" })).toBe(false);
    expect(shouldPersistOperationalWrites({ VERCEL_ENV: "staging" })).toBe(false);
    expect(shouldPersistOperationalWrites({ VERCEL_ENV: "production" })).toBe(true);
    expect(shouldPersistOperationalWrites({ NODE_ENV: "development" })).toBe(true);

    const upsertMock = vi.fn().mockResolvedValue({ persisted: true, tableReady: true });
    const service = new ProviderBalanceMonitorService({
      envSource: {
        VERCEL: "1",
        VERCEL_ENV: "preview",
        KIOS_ID_API_KEY: "kios_test_1234567890abcdef",
      },
      store: {
        loadLatestSnapshots: async () => ({ tableReady: true, snapshots: [] }),
        upsertSnapshot: upsertMock,
        loadSumopodCostHistory: async () => ({
          actualCallCount: 0,
          totalHistoricalSpendUsd: 0,
          totalHistoricalTokens: 0,
          averageCostPerCallUsd: null,
        }),
      },
      createKiosApiIdClient: () => ({
        getBalance: async () => ({
          balanceRupiah: 150_000,
          bonusTokens: 0,
          monthSpendRupiah: 0,
          monthlyCapRupiah: 2_000_000,
          durationMs: 12,
        }),
        getTier: async () => ({
          tier: "standard",
          discountPct: 0,
          effectiveDiscountPct: 0,
          monthSpendRupiah: 0,
          prevMonthSpendRupiah: 0,
          nextTier: null,
          durationMs: 12,
        }),
        getUsageHistory: async () => ({
          days: 7,
          totalRequests: 0,
          totalRupiah: 0,
          entries: [],
          durationMs: 12,
        }),
      }),
    });

    const snap = await service.getSnapshot(OWNER_ID, { forceRefresh: true });
    expect(snap.kiosapiId.balanceRupiah).toBe(150_000);
    expect(snap.kiosapiId.truthStatus).toBe("live");
    // CRITICAL: Preview MUST NOT mutate shared DB provider_balance_snapshots!
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it("enforces unlimited owner spending policy (zero hidden caps) while keeping separated USD & IDR tracking and single-owner readiness", () => {
    expect(DEFAULT_SPENDING_CONTROLS.mode).toBe("unlimited");
    expect(DEFAULT_SPENDING_CONTROLS.capsEnforced).toBe(false);
    expect(DEFAULT_SPENDING_CONTROLS.perJobCapUsd).toBeNull();
    expect(DEFAULT_SPENDING_CONTROLS.monthlyCapUsd).toBeNull();
    expect(DEFAULT_SPENDING_CONTROLS.perJobCapIdr).toBeNull();
    expect(DEFAULT_SPENDING_CONTROLS.monthlyCapIdr).toBeNull();
    expect(DEFAULT_SPENDING_CONTROLS.warningThresholdPct).toBeNull();
    expect(DEFAULT_SPENDING_CONTROLS.hardStopEnabled).toBe(false);

    const normalized = normalizeSpendingControlUpdate({
      perJobCapUsd: 5,
      monthlyCapUsd: 20,
      perJobCapIdr: 100_000,
      monthlyCapIdr: 500_000,
      warningThresholdPct: 80,
      hardStopEnabled: true,
    });
    expect(normalized.capsEnforced).toBe(false);
    expect(normalized.perJobCapUsd).toBeNull();
    expect(normalized.hardStopEnabled).toBe(false);

    // USD large job + large monthly spend -> ALWAYS allowed, accurately summed in USD
    const usdEval = evaluateSpendingGuardrail({
      config: normalized,
      currency: "USD",
      projectedJobCost: 250.5,
      currentMonthSpend: 1_200.25,
    });
    expect(usdEval.decision).toBe("allow");
    expect(usdEval.reasonCode).toBe("UNLIMITED_OWNER_SPENDING");
    expect(usdEval.projectedMonthlySpend).toBe(1_450.75);
    expect(usdEval.hardStopEnforced).toBe(false);

    // IDR large job + large monthly spend -> ALWAYS allowed, accurately summed in IDR
    const idrEval = evaluateSpendingGuardrail({
      config: normalized,
      currency: "IDR",
      projectedJobCost: 5_000_000,
      currentMonthSpend: 25_000_000,
    });
    expect(idrEval.decision).toBe("allow");
    expect(idrEval.reasonCode).toBe("UNLIMITED_OWNER_SPENDING");
    expect(idrEval.projectedMonthlySpend).toBe(30_000_000);
    expect(idrEval.hardStopEnforced).toBe(false);

    // Unknown extra fields remain strictly rejected by schema
    expect(
      spendingControlInputSchema.safeParse({
        perJobCapUsd: null,
        unknownInjectedField: true,
      }).success
    ).toBe(false);

    // Honest single-owner provider billing boundary (NO multi-user SaaS, NO payment gateway)
    const readiness = getOwnerPaymentReadinessReport();
    expect(readiness.architectureModel).toBe("private_single_owner_studio");
    expect(readiness.multiUserSaasCheckoutEnabled).toBe(false);
    expect(readiness.automatedPaymentGatewayActive).toBe(false);
    expect(readiness.billingBoundaryChecks.length).toBeGreaterThanOrEqual(3);
    expect(readiness.providerTopUpChannels.map((c) => c.providerId)).toEqual([
      "kiosapi_id",
      "kiosapi",
      "sumopod",
    ]);
  });

  it("verifies operational runbooks, dark error/404 boundaries, and no-store API headers exist", () => {
    const root = process.cwd();
    const requiredFiles = [
      "docs/BACKUP_AND_RECOVERY.md",
      "docs/PHASE7_RELEASE_CHECKLIST.md",
      "src/app/error.tsx",
      "src/app/(studio)/error.tsx",
      "src/app/not-found.tsx",
      "src/app/api/ops/diagnostics/route.ts",
      "src/app/api/billing/spending-controls/route.ts",
      "src/app/api/production/publishing/route.ts",
    ];
    for (const rel of requiredFiles) {
      expect(fs.existsSync(path.join(root, rel)), `Missing ${rel}`).toBe(true);
    }

    const errorSrc = fs.readFileSync(path.join(root, "src/app/error.tsx"), "utf8");
    expect(errorSrc).toContain("#090A0F");
    expect(errorSrc).toContain("#E11D48");

    const apiNoStoreFiles = [
      "src/app/api/health/route.ts",
      "src/app/api/providers/verify/route.ts",
      "src/app/api/voice/auditions/route.ts",
      "src/app/api/voice/auditions/[id]/evaluate/route.ts",
      "src/app/api/voice/bible/approve/route.ts",
      "src/app/api/voice/npcs/route.ts",
      "src/app/api/ops/diagnostics/route.ts",
      "src/app/api/billing/spending-controls/route.ts",
    ];
    for (const rel of apiNoStoreFiles) {
      const src = fs.readFileSync(path.join(root, rel), "utf8");
      expect(src, `${rel} missing private, no-store`).toContain("private, no-store");
      expect(src, `${rel} missing no-referrer`).toContain("no-referrer");
    }
  });
});

// ============================================================================
// MASTER DIRECTIVE STEP 5 — COMPLETE 16-STEP MOCK END-TO-END WORKFLOW ($0.00)
// ============================================================================
describe("Master Directive Step 5 — Full 16-Step Mock End-to-End Anime Production Workflow ($0.00 / Rp 0)", () => {
  it("runs Entertainment & Informational workflows from owner boundary to grounded publishing, teaser, audio sync & asset reuse", async () => {
    // Step 1: Single-owner client user_id tampering rejected
    expect(() =>
      assertNoClientUserIdOverride({ projectId: PROJECT_ID, user_id: "attacker-uuid" })
    ).toThrow();
    expect(PAID_VIDEO_GENERATION_ENABLED).toBe(false);
    expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);

    // Step 2: Entertainment (YouTube 5m 16:9) & Informational (verified sources) pacing & fact-check
    const entPacing = buildDurationPacingProfile({
      contentType: "entertainment",
      platform: "youtube",
      aspectRatio: "16:9",
      targetDurationSeconds: 300,
    });
    expect(entPacing.actStructure).toBe("three_act_5m");
    expect(entPacing.requires30sTikTokTeaser).toBe(true);

    const infoSummary = buildInformationalFactCheckSummary({
      contentType: "informational",
      sources: [
        {
          title: "ESA Astronomy Reference",
          sourceUrl: "https://www.esa.int/",
          verified: true,
          keyFacts: ["The universe has been expanding for ~13.8 billion years."],
        },
      ],
    });
    expect(infoSummary.hasVerifiedSources).toBe(true);
    expect(infoSummary.distinguishesFactsFromNarration).toBe(true);

    // Step 3–5: Draft story generation ($0.00) + strict cast discipline (owner picks Vara + Yuji; Neoz NEVER injected)
    const nowIso = new Date().toISOString();
    const projectBrief = {
      id: PROJECT_ID,
      seriesId: null,
      seriesTitle: null,
      episodeId: null,
      episodeNumber: 1,
      episodeTitle: "Episode 1 — Rahasia Langit Malam",
      title: "SHAA Anime Showcase",
      ideaPrompt: "Vara menjelaskan misteri bintang sementara Yuji bikin alat peraga berantakan.",
      contentType: "entertainment" as const,
      genres: ["anime", "comedy"],
      platform: "youtube" as const,
      presenterSlug: "vara" as const,
      mainCastSlugs: ["vara", "yuji"],
      dialogueLanguage: "id" as const,
      aspectRatio: "16:9" as const,
      generationResolution: "768P" as const,
      targetResolution: "1080p" as const,
      targetDurationSeconds: 30,
      endingType: "complete" as const,
      stage: "creative_review",
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const generated = await generateStructuredStoryBundle({
      project: projectBrief,
      executionMode: "draft_template",
    });
    expect(generated.billedCostUsd).toBe(0);
    expect(generated.generationSource).toBe("draft_template");

    const castChecked = enforceProjectCastDiscipline(generated.story, {
      presenterSlug: "vara",
      mainCastSlugs: ["vara", "yuji"],
    });
    for (const sc of castChecked.story.scenes) {
      expect(sc.characterSlugs).not.toContain("neoz");
    }

    // Step 6–8: Storyboard & 4–12s Clip Planning + Separated USD/IDR Cost Estimation (Zero Invented FX)
    const creativeScenes: CreativeSceneInput[] = castChecked.story.scenes.map((sc) => ({
      sceneId: `sc-${sc.sceneNumber}`,
      sceneNumber: sc.sceneNumber,
      title: sc.title,
      durationSeconds: sc.durationSeconds,
      promptVisual: sc.promptVisual,
      cameraDirection: sc.cameraDirection,
      environmentLock: sc.environmentName,
      continuityNotes: sc.continuityNotes,
      characterSlugs: sc.characterSlugs,
      storyboards: sc.storyboards,
      dialogueCues: sc.dialogueLines.map((d) => ({
        id: d.id,
        speakerSlug: d.speakerSlug,
        speakerName: d.speakerName,
        text: d.text,
        language: "id",
        startSec: d.startSec,
        endSec: d.endSec,
        emotion: d.emotion,
      })),
      audioDirection: {
        ...sc.audioDirection,
        targetLufs: -14,
      },
      subtitleDirection: {
        ...sc.subtitleDirection,
        enabled: true,
        language: "id" as const,
      },
    }));

    const clipPlan = planEpisodeClips({
      runKey: "e2e-full-run-1",
      targetDurationSeconds: 30,
      exportResolution: "1080p",
      generationResolution: "768P",
      aspectRatio: "16:9",
      preferredClipSeconds: 10,
      scenes: creativeScenes,
    });
    expect(clipPlan.clips.length).toBeGreaterThanOrEqual(2);
    expect(clipPlan.clips.every((c) => c.durationSeconds >= 4 && c.durationSeconds <= 12)).toBe(true);
    expect(clipPlan.isUpscaled).toBe(true);
    expect(clipPlan.conversionLabel).toContain("Upscaled 1080P");

    const costEstimate = estimatePhase4ProductionCosts({
      clips: clipPlan.clips,
      exportResolution: "1080p",
      generationResolution: "768P",
      audioMode: "voice_bible_tts_mix",
    });
    expect(costEstimate.scenariosSummed).toBe(false);
    expect(costEstimate.usd.subtotalUsd).toBeGreaterThan(0);
    expect(costEstimate.idr.videoFallbackIdr).toBeGreaterThan(0);

    // Step 9–10: Mock Idempotent Voice Synthesis + Audio-Derived Viseme Extraction (WAV PCM, Rp 0)
    const takeStore = new InMemoryAudioTakeStore();
    const takeInput = {
      userId: OWNER_ID,
      projectId: PROJECT_ID,
      sceneId: creativeScenes[0]!.sceneId,
      dialogueLineId: creativeScenes[0]!.dialogueCues[0]!.id,
      characterSlug: "vara",
      voiceId: "Indonesian_CalmWoman",
      modelId: "minimax/speech-2.8-turbo" as const,
      language: "id" as const,
      text: creativeScenes[0]!.dialogueCues[0]!.text,
      expressive: {
        emotion: "calm" as const,
        speed: 1.0,
        pauseBeforeMs: 120,
        pauseAfterMs: 180,
      },
      responseFormat: "wav" as const,
      executionMode: "mock_preview" as const,
    };

    const firstTake = await synthesizeOrReuseAudioTake(takeInput, { store: takeStore });
    expect(firstTake.deduplicated).toBe(false);
    expect(firstTake.billedCostIdr).toBe(0);
    expect(firstTake.take.durationSeconds).toBeGreaterThan(0);

    // Calling again with identical parameters REUSES cached take (0 extra synth calls!)
    const reusedTake = await synthesizeOrReuseAudioTake(takeInput, { store: takeStore });
    expect(reusedTake.deduplicated).toBe(true);
    expect(reusedTake.take.id).toBe(firstTake.take.id);

    // Audio-derived visemes extracted strictly from real localized WAV bytes (NOT script/reference!)
    const localizedWav = buildPcm16MonoWav(2.4);
    const visemes = extractVisemesFromLocalizedAudioBytes({
      sourceType: "final_localized_audio",
      audioAssetId: firstTake.take.id,
      audioLanguage: "id-ID",
      targetLanguage: "id-ID",
      isMockPreview: false,
      bytes: localizedWav,
      contentType: "audio/wav",
    });
    expect(visemes.status).toBe("audio_derived_ready");
    expect(visemes.derivedFromOriginalScript).toBe(false);
    expect(visemes.derivedFromReferenceSample).toBe(false);
    expect(visemes.visemeTimestamps.length).toBeGreaterThan(0);

    // Step 11: Timeline synchronization with actual measured audio duration
    const baseTimeline = buildDefaultProductionTimeline({
      ownerId: OWNER_ID,
      productionRunId: "run-e2e-1",
      projectId: PROJECT_ID,
      clips: clipPlan.clips,
      fps: 24,
    });
    const voiceTrack = baseTimeline.tracks.find((t) => t.kind === "voice");
    expect(voiceTrack?.items.length).toBeGreaterThan(0);
    const firstVoiceItem = voiceTrack!.items[0]!;
    const synced = syncTimelineToActualAudioDurations(baseTimeline, {
      [firstVoiceItem.id]: {
        actualDurationMs: 2400,
        takeVersion: firstTake.take.takeVersion,
        lipSyncStatus: "audio_derived_ready",
        visemeCount: visemes.visemeTimestamps.length,
      },
    });
    const syncedVoiceItem = synced.timeline.tracks
      .find((t) => t.kind === "voice")!
      .items.find((i) => i.id === firstVoiceItem.id)!;
    expect(syncedVoiceItem.durationMs).toBe(2400);

    // Step 12–16: Orchestrator Mock Dispatch → Poll & Archive → Assembly + 30s Teaser → Grounded Publishing → Asset Reuse
    const storeMap = {
      approvals: [] as ProductionApprovalRecord[],
      runs: new Map<string, ProductionRunRecord>(),
      clips: new Map<string, ProductionClipRecord[]>(),
      jobs: new Map<string, PersistedProductionJobRecord>(),
      assets: new Map<string, VideoAssetRecord>(),
      timelines: new Map<string, ProductionTimelineRecord>(),
      packages: new Map<string, PublishingPackageRecord>(),
      seq: 1,
    };

    const store: ProductionStore = {
      async getLatestStage5Approval(u, p) {
        const hit = storeMap.approvals.filter((a) => a.userId === u && a.projectId === p);
        return hit[hit.length - 1] ?? null;
      },
      async saveStage5Approval(u, input: ProductionApprovalGateInput, now) {
        const rec: ProductionApprovalRecord = {
          id: `ap-${storeMap.seq++}`,
          userId: u,
          projectId: input.projectId,
          approvalType: "stage5_production_start",
          status: "approved",
          creativeApproved: input.creativeApproved,
          characterDesignApproved: input.characterDesignApproved,
          voiceAssignmentApproved: input.voiceAssignmentApproved,
          productionPlanApproved: input.productionPlanApproved,
          costEstimateApproved: input.costEstimateApproved,
          estimatedCostUsd: input.estimatedCostUsd,
          estimatedCostIdr: input.estimatedCostIdr,
          approvedByUserId: u,
          feedbackNotes: input.feedbackNotes ?? "",
          decidedAt: now,
          createdAt: now,
          updatedAt: now,
        };
        storeMap.approvals.push(rec);
        return rec;
      },
      async getRunById(u, id) {
        const r = storeMap.runs.get(id);
        return r && r.userId === u ? { ...r } : null;
      },
      async getRunByIdempotencyKey(u, key) {
        for (const r of storeMap.runs.values()) {
          if (r.userId === u && r.idempotencyKey === key) return { ...r };
        }
        return null;
      },
      async createRunWithClips(runIn: CreateProductionRunStoreInput, clipsIn: PlannedClipSpec[]) {
        const id = `run-${storeMap.seq++}`;
        const now = new Date().toISOString();
        const run: ProductionRunRecord = {
          id,
          ...runIn,
          parentJobId: null,
          status: "queued",
          stage: "planning",
          actualCostUsd: 0,
          actualCostIdr: 0,
          completedClips: 0,
          failedClips: 0,
          reconcilingClips: 0,
          progress: 0,
          finalVideoAssetId: null,
          teaserVideoAssetId: null,
          subtitleId: null,
          diagnostics: {},
          errorCode: null,
          errorMessage: null,
          startedAt: null,
          completedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        const clipRows: ProductionClipRecord[] = clipsIn.map((c) => ({
          id: `clip-${storeMap.seq++}`,
          userId: run.userId,
          productionRunId: id,
          projectId: run.projectId,
          sceneId: c.sceneId,
          clipOrder: c.clipOrder,
          idempotencyKey: c.idempotencyKey,
          sceneTitle: c.sceneTitle,
          promptVisual: c.promptVisual,
          cameraDirection: c.cameraDirection,
          environmentLock: c.environmentLock,
          durationSeconds: c.durationSeconds,
          continuityMode: c.continuityMode,
          continuityFromClipId: null,
          lastFrameStoragePath: null,
          characterSlugs: c.characterSlugs,
          referenceImagePaths: c.referenceImagePaths,
          dialogueCues: c.dialogueCues,
          audioDirection: c.audioDirection,
          subtitleDirection: c.subtitleDirection,
          status: "queued",
          boundProvider: null,
          videoProviderJobId: null,
          childJobId: null,
          videoAssetId: null,
          storageBucket: "clips",
          storagePath: null,
          archivedFromSecondary: false,
          estimatedCostUsd: c.estimatedCostUsd,
          estimatedCostIdr: c.estimatedCostIdr,
          actualCostUsd: null,
          actualCostIdr: null,
          attemptCount: 0,
          errorCode: null,
          errorMessage: null,
          createdAt: now,
          updatedAt: now,
          completedAt: null,
        }));
        storeMap.runs.set(id, run);
        storeMap.clips.set(id, clipRows);
        return { run: { ...run }, clips: clipRows.map((c) => ({ ...c })), created: true };
      },
      async updateRun(u, id, patch: ProductionRunPatch) {
        const cur = storeMap.runs.get(id)!;
        const next = { ...cur, ...patch, updatedAt: new Date().toISOString() };
        storeMap.runs.set(id, next);
        return { ...next };
      },
      async listClipsForRun(_u, id) {
        return (storeMap.clips.get(id) ?? []).map((c) => ({ ...c }));
      },
      async updateClip(_u, clipId, patch: ProductionClipPatch) {
        for (const [rid, list] of storeMap.clips.entries()) {
          const i = list.findIndex((c) => c.id === clipId);
          if (i >= 0) {
            list[i] = { ...list[i]!, ...patch };
            storeMap.clips.set(rid, list);
            return { ...list[i]! };
          }
        }
        throw new Error("clip not found");
      },
      async enqueueJob(input: EnqueueProductionJobInput) {
        for (const j of storeMap.jobs.values()) {
          if (j.userId === input.userId && j.idempotencyKey === input.idempotencyKey) {
            return { job: { ...j }, created: false };
          }
        }
        const now = new Date().toISOString();
        const job: PersistedProductionJobRecord = {
          id: `job-${storeMap.seq++}`,
          userId: input.userId,
          projectId: input.projectId,
          productionRunId: input.productionRunId ?? null,
          parentJobId: input.parentJobId ?? null,
          videoProviderJobId: input.videoProviderJobId ?? null,
          clipIndex: input.clipIndex ?? null,
          jobType: input.jobType,
          idempotencyKey: input.idempotencyKey,
          provider: input.provider,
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
          createdAt: now,
          updatedAt: now,
          completedAt: null,
        };
        storeMap.jobs.set(job.id, job);
        return { job: { ...job }, created: true };
      },
      async updateJob(_u, jid, patch) {
        const next = { ...storeMap.jobs.get(jid)!, ...patch } as PersistedProductionJobRecord;
        storeMap.jobs.set(jid, next);
        return { ...next };
      },
      async recordVideoAsset(a) {
        const rec: VideoAssetRecord = { ...a, id: `va-${storeMap.seq++}`, createdAt: nowIso };
        storeMap.assets.set(rec.id, rec);
        return rec;
      },
      async getVideoAssetById(_u, id) {
        return storeMap.assets.get(id) ?? null;
      },
      async saveSubtitleMetadata() {
        return { id: `sub-${storeMap.seq++}` };
      },
      async saveTimeline(t) {
        const rec: ProductionTimelineRecord = { ...t, id: `tl-${storeMap.seq++}`, version: 1, updatedAt: nowIso };
        storeMap.timelines.set(t.productionRunId, rec);
        return rec;
      },
      async getTimelineByRunId(_u, id) {
        return storeMap.timelines.get(id) ?? null;
      },
      async savePublishingPackage(_u, pkg) {
        storeMap.packages.set(pkg.productionRunId, pkg);
        return pkg;
      },
    };

    const storageFiles = new Map<string, Uint8Array>();
    const storage: ProductionStoragePort = {
      async upload({ bucket, path: p, bytes, contentType }) {
        storageFiles.set(`${bucket}:${p}`, new Uint8Array(bytes));
        return {
          bucket,
          path: p,
          byteLength: bytes.byteLength,
          contentType,
          sha256Checksum: computeSha256Hex(bytes),
        };
      },
      async download({ bucket, path: p }) {
        const b = storageFiles.get(`${bucket}:${p}`)!;
        return { bytes: new Uint8Array(b), byteLength: b.byteLength };
      },
      async createSignedUrl({ bucket, path: p, expiresInSeconds = 300 }) {
        return {
          bucket,
          path: p,
          signedUrl: `https://mock.supabase.local/${bucket}/${p}`,
          expiresInSeconds,
          expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString(),
        };
      },
      async exists({ bucket, path: p }) {
        return storageFiles.has(`${bucket}:${p}`);
      },
    };

    const submitSpy = vi.fn().mockImplementation(async (_u, input) => ({
      job: {
        id: `vpj-${input.idempotencyKey}`,
        userId: OWNER_ID,
        projectId: PROJECT_ID,
        productionJobId: null,
        sceneId: null,
        idempotencyKey: input.idempotencyKey,
        provider: "kiosapi" as const,
        modelId: "minimax/hailuo-2.3",
        providerTaskId: `t-${input.idempotencyKey}`,
        status: "in_progress" as const,
        currency: "USD" as const,
        estimatedCost: 0.96,
        actualCost: null,
        outputUrl: null,
        storageBucket: null,
        storagePath: null,
        errorCode: null,
        errorMessage: null,
        billingRecorded: false,
        attemptCount: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
      },
      providerState: buildDefaultMediaProviderState(OWNER_ID),
      deduplicated: false,
      fallbackTriggered: false,
      reconciliationRequired: false,
      providerUsed: "kiosapi" as const,
      fallbackReason: null,
    }));

    const orchestrator = new ProductionOrchestrator({
      store,
      storage,
      allowPaidVideoGeneration: true, // mock router only ($0.00)
      allowPaidVoiceGeneration: false,
      videoRouter: {
        getProviderState: async (u) => buildDefaultMediaProviderState(u),
        submitVideoJob: submitSpy,
        pollVideoJob: async (_u, id) => ({
          job: {
            id,
            userId: OWNER_ID,
            projectId: PROJECT_ID,
            productionJobId: null,
            sceneId: null,
            idempotencyKey: id,
            provider: "kiosapi" as const,
            modelId: "minimax/hailuo-2.3",
            providerTaskId: id,
            status: "completed" as const,
            currency: "USD" as const,
            estimatedCost: 0.96,
            actualCost: 0.96,
            outputUrl: null,
            storageBucket: null,
            storagePath: null,
            errorCode: null,
            errorMessage: null,
            billingRecorded: true,
            attemptCount: 1,
            createdAt: nowIso,
            updatedAt: nowIso,
            completedAt: nowIso,
          },
          providerUsed: "kiosapi" as const,
          upstreamStatus: "completed",
          billingRecordedNow: false,
          skippedUpstreamPoll: false,
        }),
        downloadVideoJob: async (_u, id) => ({
          job: {
            id,
            userId: OWNER_ID,
            projectId: PROJECT_ID,
            productionJobId: null,
            sceneId: null,
            idempotencyKey: id,
            provider: "kiosapi" as const,
            modelId: "minimax/hailuo-2.3",
            providerTaskId: id,
            status: "completed" as const,
            currency: "USD" as const,
            estimatedCost: 0.96,
            actualCost: 0.96,
            outputUrl: null,
            storageBucket: null,
            storagePath: null,
            errorCode: null,
            errorMessage: null,
            billingRecorded: true,
            attemptCount: 1,
            createdAt: nowIso,
            updatedAt: nowIso,
            completedAt: nowIso,
          },
          bytes: new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]),
          contentType: "video/mp4",
          contentLength: 8,
          durationMs: 10,
          providerUsed: "kiosapi" as const,
        }),
      },
    });

    await orchestrator.recordStage5Approval(OWNER_ID, {
      projectId: PROJECT_ID,
      creativeApproved: true,
      characterDesignApproved: true,
      voiceAssignmentApproved: true,
      productionPlanApproved: true,
      costEstimateApproved: true,
      estimatedCostUsd: costEstimate.usd.subtotalUsd,
      estimatedCostIdr: costEstimate.idr.videoFallbackIdr,
      feedbackNotes: "Mock E2E sign-off",
    });

    const created = await orchestrator.createPlannedRun(OWNER_ID, {
      projectId: PROJECT_ID,
      runKey: "e2e-full-run-1",
      title: projectBrief.title,
      storySummary: projectBrief.ideaPrompt,
      targetDurationSeconds: 30,
      exportResolution: "1080p",
      generationResolution: "768P",
      aspectRatio: "16:9",
      dialogueLanguage: "id",
      audioMode: "minimax_h3_native",
      preferredClipSeconds: 10,
      scenes: creativeScenes,
      isMockRun: true,
    });

    const registry: CharacterReferenceSummary[] = [
      {
        slug: "vara",
        name: "Vara",
        isOfficialMascot: true,
        officialMascotSlug: "vara",
        identityLocked: true,
        visualSummary: "Official v1 Vara",
        accentHex: "#EC4899",
        referenceStoragePath: `${OWNER_ID}/mascots/vara.png`,
        referenceSignedUrl: "https://mock.storage/vara.png",
        voiceApproved: true,
        voiceProfileId: "vp-vara",
        providerVoiceId: "Indonesian_CalmWoman",
        voiceModelId: "minimax/speech-2.8-turbo",
      },
      {
        slug: "yuji",
        name: "Yuji",
        isOfficialMascot: true,
        officialMascotSlug: "yuji",
        identityLocked: true,
        visualSummary: "Official v1 Yuji",
        accentHex: "#F59E0B",
        referenceStoragePath: `${OWNER_ID}/mascots/yuji.png`,
        referenceSignedUrl: "https://mock.storage/yuji.png",
        voiceApproved: true,
        voiceProfileId: "vp-yuji",
        providerVoiceId: "Indonesian_FriendlyYouth",
        voiceModelId: "minimax/speech-2.8-turbo",
      },
    ];

    await orchestrator.dispatchClips(OWNER_ID, created.run.id, { characterRegistry: registry });
    const dispatchedClips = await store.listClipsForRun(OWNER_ID, created.run.id);
    for (const c of dispatchedClips) {
      await orchestrator.pollAndArchiveClip(OWNER_ID, created.run.id, c.id);
    }

    // Re-running dispatch after all clips completed MUST reuse every completed asset (0 new submissions!)
    const callsAfterComplete = submitSpy.mock.calls.length;
    const reuseRun = await orchestrator.dispatchClips(OWNER_ID, created.run.id, {
      characterRegistry: registry,
    });
    expect(submitSpy.mock.calls.length).toBe(callsAfterComplete);
    expect(reuseRun.outcomes.every((o) => o.action === "skipped_completed")).toBe(true);

    // Enqueue main 16:9 episode assembly + separate 30s 9:16 TikTok teaser assembly
    const assembly = await orchestrator.prepareSubtitlesAndEnqueueAssembly(OWNER_ID, created.run.id);
    expect(assembly.assemblyJob.jobType).toBe("video_assembly");
    expect(assembly.assemblyJob.requestPayload.branding).toMatchObject({
      cornerWatermarkText: "ShaaProduction",
      endingCenterText: "ShaaProduction",
      separateEndCard: false,
    });

    const teaser = await orchestrator.enqueueTikTokTeaserAssembly(OWNER_ID, created.run.id, {
      genres: projectBrief.genres,
    });
    expect(teaser.teaserJob.jobType).toBe("teaser_assembly");
    expect(teaser.teaserJob.requestPayload.aspectRatio).toBe("9:16");
    expect(teaser.teaserJob.requestPayload.framingMode).toBe("crop_fill");

    // Verify FFmpeg assembly command honors 24 FPS, ShaaProduction watermark, and no separate end card
    const ffArgs = buildFfmpegAssemblyArgs({
      concatListPath: "/tmp/list.txt",
      outputPath: "/tmp/out.mp4",
      subtitlePath: "/tmp/sub.ass",
      exportResolution: "1080p",
      aspectRatio: "16:9",
      fps: 24,
      totalDurationSeconds: 30,
    });
    expect(ffArgs.branding.separateEndCard).toBe(false);
    expect(ffArgs.args.join(" ")).toContain("ShaaProduction");

    // Grounded Publishing Package (draft before final MP4, grounded once final MP4 exists)
    const completedClips = await store.listClipsForRun(OWNER_ID, created.run.id);
    const draftPkg = buildPublishingPackage({
      productionRunId: created.run.id,
      projectId: PROJECT_ID,
      projectTitle: projectBrief.title,
      episodeTitle: projectBrief.episodeTitle,
      episodeNumber: 1,
      storySummary: projectBrief.ideaPrompt,
      genres: projectBrief.genres,
      presenterSlug: "vara",
      language: "id",
      clips: completedClips,
    });
    expect(draftPkg.groundingStatus).toBe("draft_from_plan");
    expect(draftPkg.autoPublishEnabled).toBe(false);

    const groundedPkg = buildPublishingPackage({
      productionRunId: created.run.id,
      projectId: PROJECT_ID,
      projectTitle: projectBrief.title,
      episodeTitle: projectBrief.episodeTitle,
      episodeNumber: 1,
      storySummary: projectBrief.ideaPrompt,
      genres: projectBrief.genres,
      presenterSlug: "vara",
      language: "id",
      clips: completedClips,
      finalExportStoragePath: `${OWNER_ID}/${PROJECT_ID}/${created.run.id}/episode-final.mp4`,
      teaserExportStoragePath: `${OWNER_ID}/${PROJECT_ID}/${created.run.id}/teaser-30s.mp4`,
    });
    expect(groundedPkg.groundingStatus).toBe("grounded_to_final_video");
    expect(groundedPkg.thumbnail.paidImageGenerationUsed).toBe(false);
    expect(groundedPkg.finalVideoStoragePath).toContain("episode-final.mp4");
    expect(groundedPkg.teaserVideoStoragePath).toContain("teaser-30s.mp4");

    // Also verify draft template helper remains pure $0.00
    const pureDraft = buildZeroCostDraftStoryTemplate({ project: projectBrief });
    expect(pureDraft.scenes.length).toBeGreaterThan(0);
  });
});
