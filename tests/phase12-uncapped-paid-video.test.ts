import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SPENDING_CONTROLS,
  evaluateSpendingGuardrail,
  UNLIMITED_OWNER_SPENDING_CONTROLS,
} from "@/lib/billing/spending-controls";
import {
  isPaidVideoGenerationEnabled,
  isPaidVoiceGenerationEnabled,
} from "@/lib/production/types";
import {
  VideoProviderRouter,
  type PrimaryVideoAdapter,
  type SecondaryVideoAdapter,
  type VideoRouterCostLedgerEntry,
  type VideoRouterStore,
} from "@/lib/video/video-router";
import {
  buildDefaultMediaProviderState,
  type MediaProviderStateRecord,
  type VideoJobRecord,
} from "@/lib/video/types";
import { handleProductionVoiceSynthesize } from "@/lib/voice/production-tts-handler";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const RUN_ID = "33333333-3333-4333-8333-333333333333";

const mockRequireVerifiedOwnerApi = vi.fn();
const mockAssertServerApprovalGate = vi.fn();
const mockDispatchClips = vi.fn();
const mockLoadProductionRoomSnapshot = vi.fn();

vi.mock("@/lib/supabase/owner-auth", () => ({
  requireVerifiedOwnerApi: (...args: unknown[]) => mockRequireVerifiedOwnerApi(...args),
}));

vi.mock("@/lib/production/production-repository", () => ({
  createServerProductionOrchestrator: () => ({
    assertServerApprovalGate: (...args: unknown[]) => mockAssertServerApprovalGate(...args),
    dispatchClips: (...args: unknown[]) => mockDispatchClips(...args),
    createPlannedRun: vi.fn(),
  }),
  loadProductionRoomSnapshot: (...args: unknown[]) => mockLoadProductionRoomSnapshot(...args),
}));

vi.mock("@/lib/production/storage-service", () => ({
  SupabaseProductionStorage: class MockStorage {},
}));

vi.mock("@/lib/production/character-continuity", () => ({
  buildClipReferenceResolver: () => vi.fn().mockResolvedValue({}),
}));

function buildInMemoryRouterStore() {
  let state: MediaProviderStateRecord = buildDefaultMediaProviderState(OWNER_ID);
  const jobs = new Map<string, VideoJobRecord>();
  const costs: VideoRouterCostLedgerEntry[] = [];
  const billingKeys = new Set<string>();
  let seq = 0;

  const store: VideoRouterStore = {
    async getOrInitProviderState() {
      return { ...state };
    },
    async saveProviderState(_userId, patch) {
      state = {
        ...state,
        activeProvider: patch.activeProvider,
        status: patch.status,
        fallbackReason: patch.fallbackReason,
        activatedAt: patch.activatedAt,
      };
      return { ...state };
    },
    async getJobById(_userId, jobId) {
      const found = jobs.get(jobId);
      return found ? { ...found } : null;
    },
    async getJobByIdempotencyKey(_userId, idempotencyKey) {
      for (const j of jobs.values()) {
        if (j.idempotencyKey === idempotencyKey && j.status !== "failed") {
          return { ...j };
        }
      }
      return null;
    },
    async reserveJob(input) {
      for (const j of jobs.values()) {
        if (j.idempotencyKey === input.idempotencyKey) {
          return { job: { ...j }, created: false };
        }
      }
      seq += 1;
      const nowIso = new Date().toISOString();
      const job: VideoJobRecord = {
        id: `vjob-${seq}`,
        userId: input.userId,
        projectId: input.projectId,
        productionJobId: input.productionJobId,
        sceneId: input.sceneId,
        idempotencyKey: input.idempotencyKey,
        provider: input.provider,
        modelId: input.modelId,
        providerTaskId: null,
        status: "submitting",
        currency: input.currency,
        estimatedCost: input.estimatedCost,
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
      };
      jobs.set(job.id, job);
      return { job: { ...job }, created: true };
    },
    async updateJob(_userId, jobId, patch) {
      const prev = jobs.get(jobId)!;
      const next: VideoJobRecord = {
        ...prev,
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      jobs.set(jobId, next);
      return { ...next };
    },
    async recordCost(entry) {
      if (billingKeys.has(entry.billingIdempotencyKey)) return;
      billingKeys.add(entry.billingIdempotencyKey);
      costs.push(entry);
    },
    async recordLog() {},
  };

  return { store, jobs, costs };
}

describe("Phase 12 — Uncapped Owner Paid Video Generation & Production Safeguards", () => {
  const originalPaidVideo = process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION;
  const originalPaidVoice = process.env.SHAA_ENABLE_PAID_VOICE_GENERATION;

  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireVerifiedOwnerApi.mockResolvedValue({ ok: true, ownerId: OWNER_ID });
    mockAssertServerApprovalGate.mockResolvedValue({ id: "appr-1", status: "approved" });
    mockDispatchClips.mockResolvedValue({
      run: { id: RUN_ID, status: "processing", stage: "generating_clips" },
      outcomes: [{ clipId: "c1", clipOrder: 1, action: "submitted", provider: "kiosapi" }],
    });
    mockLoadProductionRoomSnapshot.mockResolvedValue({
      activeVideoProvider: "kiosapi",
      project: {
        id: PROJECT_ID,
        title: "SHAA Uncapped Pilot",
        storySummary: "Test episode",
        targetDurationSeconds: 600,
        targetResolution: "1080p",
        generationResolution: "2K",
        aspectRatio: "16:9",
        dialogueLanguage: "id",
      },
      scenes: [{ sceneId: "s1", sceneNumber: 1, title: "Scene 1", durationSeconds: 10 }],
      characters: [],
      estimate: {
        usd: { subtotalUsd: 93.6 }, // Far above legacy $10/job cap!
        idr: { subtotalWhenFallbackActiveIdr: 2_400_000 }, // Far above legacy Rp250k cap!
      },
    });
  });

  afterEach(() => {
    if (originalPaidVideo === undefined) delete process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION;
    else process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION = originalPaidVideo;

    if (originalPaidVoice === undefined) delete process.env.SHAA_ENABLE_PAID_VOICE_GENERATION;
    else process.env.SHAA_ENABLE_PAID_VOICE_GENERATION = originalPaidVoice;
  });

  it("1. reports paid video gate ENABLED, paid voice gate OFF, and spending caps REMOVED in Production config & /api/health", async () => {
    process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION = "true";
    delete process.env.SHAA_ENABLE_PAID_VOICE_GENERATION;

    expect(isPaidVideoGenerationEnabled(process.env)).toBe(true);
    expect(isPaidVoiceGenerationEnabled(process.env)).toBe(false);
    expect(DEFAULT_SPENDING_CONTROLS).toEqual(UNLIMITED_OWNER_SPENDING_CONTROLS);
    expect(DEFAULT_SPENDING_CONTROLS.capsEnforced).toBe(false);
    expect(DEFAULT_SPENDING_CONTROLS.perJobCapUsd).toBeNull();
    expect(DEFAULT_SPENDING_CONTROLS.monthlyCapUsd).toBeNull();
    expect(DEFAULT_SPENDING_CONTROLS.perJobCapIdr).toBeNull();
    expect(DEFAULT_SPENDING_CONTROLS.monthlyCapIdr).toBeNull();
    expect(DEFAULT_SPENDING_CONTROLS.hardStopEnabled).toBe(false);

    const healthRoute = await import("@/app/api/health/route");
    const res = await healthRoute.GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      config: {
        paidVideoGenerationEnabled: boolean;
        paidVoiceGenerationEnabled: boolean;
        spendingPolicy: string;
        spendingCapsEnforced: boolean;
        primaryVideoProvider: string;
      };
    };
    expect(body.config.paidVideoGenerationEnabled).toBe(true);
    expect(body.config.paidVoiceGenerationEnabled).toBe(false);
    expect(body.config.spendingPolicy).toBe("unlimited_owner");
    expect(body.config.spendingCapsEnforced).toBe(false);
    expect(body.config.primaryVideoProvider).toBe("kiosapi");
  });

  it("2. allows owner to start a high-cost ($93.60) paid video job via POST /api/production/start with ZERO spending-cap rejection", async () => {
    process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION = "true";
    delete process.env.SHAA_ENABLE_PAID_VOICE_GENERATION;

    const startRoute = await import("@/app/api/production/start/route");
    const req = new NextRequest("http://localhost/api/production/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        productionRunId: RUN_ID,
        mode: "dispatch_live",
        audioMode: "minimax_h3_native",
      }),
    });

    const res = await startRoute.POST(req);
    expect(res.status).toBe(200);
    expect(mockAssertServerApprovalGate).toHaveBeenCalledWith(OWNER_ID, PROJECT_ID);
    expect(mockDispatchClips).toHaveBeenCalledTimes(1);
  });

  it("3. keeps paid VOICE generation strictly disabled (409 on /api/production/start voice_bible_tts_mix, 403 on /api/production/voice/synthesize)", async () => {
    process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION = "true";
    delete process.env.SHAA_ENABLE_PAID_VOICE_GENERATION;

    const startRoute = await import("@/app/api/production/start/route");
    const voiceStartRes = await startRoute.POST(
      new NextRequest("http://localhost/api/production/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          productionRunId: RUN_ID,
          mode: "dispatch_live",
          audioMode: "voice_bible_tts_mix",
        }),
      })
    );
    expect(voiceStartRes.status).toBe(409);
    const voiceStartBody = (await voiceStartRes.json()) as {
      code: string;
      paidVideoGenerationEnabled: boolean;
      paidVoiceGenerationEnabled: boolean;
    };
    expect(voiceStartBody.code).toBe("PAID_GENERATION_DISABLED");
    expect(voiceStartBody.paidVideoGenerationEnabled).toBe(true);
    expect(voiceStartBody.paidVoiceGenerationEnabled).toBe(false);

    const ttsRes = await handleProductionVoiceSynthesize(
      new NextRequest("http://localhost/api/production/voice/synthesize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          dialogueLineId: "line-1",
          characterSlug: "neoz",
          text: "Halo dunia anime.",
          language: "id",
        }),
      }),
      {
        requireOwner: async () => ({
          ok: true,
          ownerId: OWNER_ID,
          ownerEmail: "owner@shaa.local",
        }),
      }
    );
    expect(ttsRes.status).toBe(403);
    expect(mockDispatchClips).not.toHaveBeenCalled();
  });

  it("4. prevents duplicate provider charges on duplicate submits & retries while recording actual cost cleanly without caps", async () => {
    const { store, costs } = buildInMemoryRouterStore();
    const createVideoTask = vi.fn().mockResolvedValue({
      task: {
        id: "task-h3-001",
        model: "MiniMax-H3",
        status: "queued",
        progress: 0,
        seconds: 10,
        resolution: "2K",
        size: "1920x1080",
      },
      reservedCostUsd: 1.56,
      durationMs: 120,
    });
    const getVideoTaskStatus = vi.fn().mockResolvedValue({
      id: "task-h3-001",
      model: "MiniMax-H3",
      status: "completed",
      progress: 100,
      seconds: 10,
      resolution: "2K",
    });

    const primaryAdapter: PrimaryVideoAdapter = {
      verifyConnection: vi.fn(),
      createVideoTask,
      getVideoTaskStatus,
      downloadVideoContent: vi.fn(),
    };
    const secondaryAdapter: SecondaryVideoAdapter = {
      createVideoJob: vi.fn(),
      getVideoJobStatus: vi.fn(),
      downloadVideo: vi.fn(),
    };

    const router = new VideoProviderRouter({
      store,
      primaryAdapter,
      secondaryAdapter,
      allowPaidVideoGeneration: true,
    });

    const jobInput = {
      idempotencyKey: "uncapped-episode-clip-01",
      prompt: "2D Japanese TV anime rooftop scene at sunset with Neoz.",
      seconds: 10,
      resolution: "2K" as const,
      aspectRatio: "16:9" as const,
      generateAudio: true,
      projectId: PROJECT_ID,
    };

    // First submit dispatches once
    const first = await router.submitVideoJob(OWNER_ID, jobInput);
    expect(first.deduplicated).toBe(false);
    expect(createVideoTask).toHaveBeenCalledTimes(1);

    // Duplicate submit with same idempotencyKey MUST NOT call provider again
    const dup = await router.submitVideoJob(OWNER_ID, jobInput);
    expect(dup.deduplicated).toBe(true);
    expect(dup.job.id).toBe(first.job.id);
    expect(createVideoTask).toHaveBeenCalledTimes(1);

    // Poll completion records actual cost ONCE with billingIdempotencyKey
    const polled1 = await router.pollVideoJob(OWNER_ID, first.job.id);
    expect(polled1.job.status).toBe("completed");
    expect(polled1.billingRecordedNow).toBe(true);

    // Repeated poll / retry on completed job MUST NOT create duplicate billing or upstream call
    const polled2 = await router.pollVideoJob(OWNER_ID, first.job.id);
    expect(polled2.skippedUpstreamPoll).toBe(true);
    expect(polled2.billingRecordedNow).toBe(false);

    const dupAfterComplete = await router.submitVideoJob(OWNER_ID, jobInput);
    expect(dupAfterComplete.deduplicated).toBe(true);
    expect(createVideoTask).toHaveBeenCalledTimes(1);

    const actualCosts = costs.filter((c) => c.recordType === "actual");
    expect(actualCosts).toHaveLength(1);
    expect(actualCosts[0]?.currency).toBe("USD");
    expect(actualCosts[0]?.totalCost).toBeCloseTo(1.56, 4);

    // Cost evaluation tracks totals cleanly without enforcing any cap
    const tracked = evaluateSpendingGuardrail({
      currency: "USD",
      projectedJobCost: 150,
      currentMonthSpend: 800,
    });
    expect(tracked.decision).toBe("allow");
    expect(tracked.projectedMonthlySpend).toBe(950);
  });

  it("5. rejects non-owner / unauthenticated requests with 401 across production & billing routes", async () => {
    process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION = "true";
    mockRequireVerifiedOwnerApi.mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { error: "Unauthorized — studio owner session required." },
        { status: 401 }
      ),
    });

    const startRoute = await import("@/app/api/production/start/route");
    const spendingRoute = await import("@/app/api/billing/spending-controls/route");

    const startRes = await startRoute.POST(
      new NextRequest("http://localhost/api/production/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          productionRunId: RUN_ID,
          mode: "dispatch_live",
        }),
      })
    );
    expect(startRes.status).toBe(401);

    const spendingGet = await spendingRoute.GET();
    expect(spendingGet.status).toBe(401);

    const spendingPost = await spendingRoute.POST(
      new NextRequest("http://localhost/api/billing/spending-controls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    expect(spendingPost.status).toBe(401);
    expect(mockDispatchClips).not.toHaveBeenCalled();
  });

  it("6. unlocks paid voice generation cleanly when SHAA_ENABLE_PAID_VOICE_GENERATION=true (no 403 for owner, /api/health reports true, non-owner stays 401)", async () => {
    process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION = "true";
    process.env.SHAA_ENABLE_PAID_VOICE_GENERATION = "true";

    expect(isPaidVideoGenerationEnabled(process.env)).toBe(true);
    expect(isPaidVoiceGenerationEnabled(process.env)).toBe(true);

    // /api/health reports both paidVideoGenerationEnabled=true, paidVoiceGenerationEnabled=true, spendingCapsEnforced=false
    const healthRoute = await import("@/app/api/health/route");
    const healthRes = await healthRoute.GET();
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as {
      config: {
        paidVideoGenerationEnabled: boolean;
        paidVoiceGenerationEnabled: boolean;
        spendingCapsEnforced: boolean;
      };
    };
    expect(healthBody.config.paidVideoGenerationEnabled).toBe(true);
    expect(healthBody.config.paidVoiceGenerationEnabled).toBe(true);
    expect(healthBody.config.spendingCapsEnforced).toBe(false);

    // Authenticated owner passes voice gate on POST /api/production/start with voice_bible_tts_mix (no 409)
    const startRoute = await import("@/app/api/production/start/route");
    const voiceStartRes = await startRoute.POST(
      new NextRequest("http://localhost/api/production/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          productionRunId: RUN_ID,
          mode: "dispatch_live",
          audioMode: "voice_bible_tts_mix",
        }),
      })
    );
    expect(voiceStartRes.status).toBe(200);

    // Authenticated owner passes voice gate on POST /api/production/voice/synthesize (no 403; proceeds to synthesis with mocked adapter)
    const { InMemoryAudioTakeStore } = await import("@/lib/voice/audio-take-service");
    const memStore = new InMemoryAudioTakeStore();
    const frameLen = 417;
    const frameCount = 40;
    const fakeMp3 = new Uint8Array(frameLen * frameCount);
    for (let f = 0; f < frameCount; f += 1) {
      const base = f * frameLen;
      fakeMp3[base] = 0xff;
      fakeMp3[base + 1] = 0xfb;
      fakeMp3[base + 2] = 0x90;
      fakeMp3[base + 3] = 0xc4;
    }
    const synthesizeSpeech = vi.fn().mockResolvedValue({
      bytes: fakeMp3,
      contentType: "audio/mpeg",
      model: "minimax/speech-2.8-turbo",
      voice: "Indonesian_BossyLeader",
      inputChars: 17,
      estimatedCostIdr: 43,
      costIdr: 43,
      remainingBalanceIdr: 100000,
      durationMs: 120,
    });
    const mockAdapter = { synthesizeSpeech } as unknown as import("@/lib/providers").KiosApiIdAdapter;
    const approvedNeozVoice = async () => ({
      speakerSlug: "neoz",
      speakerName: "Neoz",
      isOfficialMascot: true,
      isNpc: false,
      voiceProfileId: "vp-neoz-1",
      voiceProfileVersion: 1,
      voiceId: "Indonesian_BossyLeader" as const,
      modelId: "minimax/speech-2.8-turbo" as const,
      approvedSpeed: 0.96,
      baselineSpeed: 0.96,
      approvedAt: "2026-12-13T00:00:00.000Z",
    });

    const synthReq = () =>
      new NextRequest("http://localhost/api/production/voice/synthesize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          dialogueLineId: "line-voice-enabled-1",
          characterSlug: "neoz",
          text: "Halo dunia anime.",
          language: "id",
        }),
      });

    const synthRes1 = await handleProductionVoiceSynthesize(synthReq(), {
      requireOwner: async () => ({
        ok: true,
        ownerId: OWNER_ID,
        ownerEmail: "owner@shaa.local",
      }),
      resolveApprovedVoice: approvedNeozVoice,
      createStore: () => memStore,
      createAdapter: () => mockAdapter,
      shouldPersistLogs: () => false,
    });
    expect(synthRes1.status).toBe(201);
    expect(synthesizeSpeech).toHaveBeenCalledTimes(1);

    // Duplicate voice request reuses idempotent take with ZERO second provider call (Rp 0)
    const synthRes2 = await handleProductionVoiceSynthesize(synthReq(), {
      requireOwner: async () => ({
        ok: true,
        ownerId: OWNER_ID,
        ownerEmail: "owner@shaa.local",
      }),
      resolveApprovedVoice: approvedNeozVoice,
      createStore: () => memStore,
      createAdapter: () => mockAdapter,
      shouldPersistLogs: () => false,
    });
    expect(synthRes2.status).toBe(200);
    const body2 = (await synthRes2.json()) as { deduplicated: boolean; billedCostIdr: number };
    expect(body2.deduplicated).toBe(true);
    expect(body2.billedCostIdr).toBe(0);
    expect(synthesizeSpeech).toHaveBeenCalledTimes(1);

    // Non-owner remains strictly unauthorized (401) even with paid voice gate ON
    const unauthVoiceRes = await handleProductionVoiceSynthesize(synthReq(), {
      requireOwner: async () => ({
        ok: false,
        response: NextResponse.json(
          { error: "Unauthorized — studio owner session required." },
          { status: 401 }
        ),
      }),
    });
    expect(unauthVoiceRes.status).toBe(401);
  });
});
