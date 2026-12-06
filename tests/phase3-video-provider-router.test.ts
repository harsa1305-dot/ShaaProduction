import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  mapHttpErrorToProviderError,
  ProviderError,
  type CreateKiosApiIdVideoInput,
  type CreateMiniMaxVideoInput,
  type CreateMiniMaxVideoResult,
  type DownloadedVideoResult,
  type KiosApiIdDownloadedVideo,
  type KiosApiIdJobStatusResult,
  type KiosApiIdVideoJobAccepted,
  type KiosApiVerificationResult,
  type KiosApiVideoTask,
} from "@/lib/providers";
import {
  buildDefaultMediaProviderState,
  mapUnifiedInputToKiosApiIdRequest,
  PAID_VIDEO_GENERATION_ENABLED,
  shouldTriggerVideoProviderFallback,
  VideoProviderRouter,
  type MediaProviderStateRecord,
  type PrimaryVideoAdapter,
  type ReserveVideoJobInput,
  type SecondaryVideoAdapter,
  type UnifiedVideoJobInput,
  type UpdateVideoJobPatch,
  type UpsertProviderStatePatch,
  type VideoJobRecord,
  type VideoRouterCostLedgerEntry,
  type VideoRouterProviderLogEntry,
  type VideoRouterStore,
} from "@/lib/video";

const OWNER_UUID = "11111111-1111-4111-8111-111111111111";
const INTRUDER_UUID = "99999999-9999-4999-8999-999999999999";

// ============================================================================
// Persistent In-Memory Backing Store (Survives Router Restarts & Mirrors DB)
// ============================================================================
class PersistentMockVideoStore implements VideoRouterStore {
  public providerStates = new Map<string, MediaProviderStateRecord>();
  public jobsById = new Map<string, VideoJobRecord>();
  public idempotencyIndex = new Map<string, string>();
  public costRecords: VideoRouterCostLedgerEntry[] = [];
  public providerLogs: VideoRouterProviderLogEntry[] = [];

  async getOrInitProviderState(userId: string): Promise<MediaProviderStateRecord> {
    const existing = this.providerStates.get(userId);
    if (existing) return { ...existing };
    const created = buildDefaultMediaProviderState(userId);
    this.providerStates.set(userId, created);
    return { ...created };
  }

  async saveProviderState(
    userId: string,
    patch: UpsertProviderStatePatch
  ): Promise<MediaProviderStateRecord> {
    const current = await this.getOrInitProviderState(userId);
    const updated: MediaProviderStateRecord = {
      ...current,
      activeProvider: patch.activeProvider,
      status: patch.status,
      fallbackReason: patch.fallbackReason,
      activatedAt: patch.activatedAt,
      lastVerifiedAt:
        patch.lastVerifiedAt !== undefined ? patch.lastVerifiedAt : current.lastVerifiedAt,
      manualReactivatedAt:
        patch.manualReactivatedAt !== undefined
          ? patch.manualReactivatedAt
          : current.manualReactivatedAt,
      updatedAt: new Date().toISOString(),
    };
    this.providerStates.set(userId, updated);
    return { ...updated };
  }

  async getJobById(userId: string, jobId: string): Promise<VideoJobRecord | null> {
    const job = this.jobsById.get(jobId);
    if (!job || job.userId !== userId) return null;
    return { ...job };
  }

  async getJobByIdempotencyKey(
    userId: string,
    idempotencyKey: string
  ): Promise<VideoJobRecord | null> {
    const id = this.idempotencyIndex.get(`${userId}::${idempotencyKey}`);
    if (!id) return null;
    return this.getJobById(userId, id);
  }

  async reserveJob(
    input: ReserveVideoJobInput
  ): Promise<{ job: VideoJobRecord; created: boolean }> {
    const composite = `${input.userId}::${input.idempotencyKey}`;
    const existingId = this.idempotencyIndex.get(composite);
    if (existingId) {
      return { job: { ...this.jobsById.get(existingId)! }, created: false };
    }
    const nowIso = new Date().toISOString();
    const id = crypto.randomUUID();
    const record: VideoJobRecord = {
      id,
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
      storageBucket: "clips",
      storagePath: null,
      errorCode: null,
      errorMessage: null,
      billingRecorded: false,
      attemptCount: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
    };
    this.jobsById.set(id, record);
    this.idempotencyIndex.set(composite, id);
    return { job: { ...record }, created: true };
  }

  async updateJob(
    userId: string,
    jobId: string,
    patch: UpdateVideoJobPatch
  ): Promise<VideoJobRecord> {
    const existing = this.jobsById.get(jobId);
    if (!existing || existing.userId !== userId) {
      throw new Error(`Job not found: ${jobId}`);
    }

    // Mirror PostgreSQL trigger `protect_video_provider_jobs_binding()`
    if (existing.providerTaskId !== null) {
      if (
        (patch.provider && patch.provider !== existing.provider) ||
        (patch.currency && patch.currency !== existing.currency) ||
        (patch.providerTaskId && patch.providerTaskId !== existing.providerTaskId)
      ) {
        throw new Error("Job Provider Binding Protection violated");
      }
    }
    if (existing.status === "completed" && patch.status && patch.status !== "completed") {
      throw new Error("Completed Job Protection violated");
    }
    if (existing.billingRecorded && patch.billingRecorded === false) {
      throw new Error("Billing Protection violated");
    }

    const updated: VideoJobRecord = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.jobsById.set(jobId, updated);
    return { ...updated };
  }

  async recordCost(entry: VideoRouterCostLedgerEntry): Promise<void> {
    this.costRecords.push({ ...entry });
  }

  async recordLog(entry: VideoRouterProviderLogEntry): Promise<void> {
    this.providerLogs.push({ ...entry });
  }
}

function makeBaseInput(overrides: Partial<UnifiedVideoJobInput> = {}): UnifiedVideoJobInput {
  return {
    idempotencyKey: `scene-01-clip-${crypto.randomUUID().slice(0, 8)}`,
    prompt: "Cinematic anime scene of Neoz standing atop a neon Tokyo rooftop at dusk.",
    seconds: 6,
    resolution: "2K",
    aspectRatio: "16:9",
    generateAudio: true,
    ...overrides,
  };
}

function makeMockAdapters() {
  const calls = {
    primaryVerify: 0,
    primaryCreate: [] as CreateMiniMaxVideoInput[],
    primaryPoll: [] as string[],
    primaryDownload: [] as string[],
    secondaryCreate: [] as CreateKiosApiIdVideoInput[],
    secondaryPoll: [] as string[],
    secondaryDownload: [] as string[],
  };

  let primaryVerifyResult: KiosApiVerificationResult = {
    ok: true,
    provider: "kiosapi",
    baseUrl: "https://kiosapi.com/v1",
    configuredModel: "MiniMax-H3",
    configuredModelFound: true,
    totalModelsAvailable: 12,
    availableVideoModels: ["MiniMax-H3"],
    availableImageModels: ["gpt-image-2"],
    autoGroupImageCapable: true,
    tokenGroupHint: null,
    durationMs: 42,
  };

  let primaryCreateImpl: (
    input: CreateMiniMaxVideoInput
  ) => Promise<CreateMiniMaxVideoResult> = async (input) => ({
    task: {
      id: `kiosapi-task-${calls.primaryCreate.length}`,
      object: "video",
      model: "MiniMax-H3",
      status: "queued",
      progress: 0,
      createdAt: Math.floor(Date.now() / 1000),
      completedAt: null,
      errorMessage: null,
      quotaRefunded: false,
    },
    reservedCostUsd: 0.936,
    nativeResolution: input.resolution ?? "2K",
    seconds: input.seconds ?? 6,
    inputMode: "text",
    durationMs: 110,
  });

  let primaryPollImpl: (taskId: string) => Promise<KiosApiVideoTask> = async (taskId) => ({
    id: taskId,
    object: "video",
    model: "MiniMax-H3",
    status: "completed",
    progress: 100,
    createdAt: Math.floor(Date.now() / 1000),
    completedAt: Math.floor(Date.now() / 1000),
    errorMessage: null,
    quotaRefunded: false,
  });

  let primaryDownloadImpl: (taskId: string) => Promise<DownloadedVideoResult> = async (
    taskId
  ) => ({
    taskId,
    contentType: "video/mp4",
    contentLength: 4,
    bytes: new Uint8Array([0x00, 0x00, 0x00, 0x20]),
    durationMs: 55,
  });

  let secondaryCreateImpl: (
    input: CreateKiosApiIdVideoInput
  ) => Promise<KiosApiIdVideoJobAccepted> = async (input) => ({
    jobId: `kiosapi-id-job-${calls.secondaryCreate.length}`,
    model: input.mode === "i2v" ? "minimax/h3-i2v" : "minimax/h3",
    mode: input.mode,
    status: "running",
    pollUrl: `https://api.kiosapi.id/v1/jobs/kiosapi-id-job-${calls.secondaryCreate.length}`,
    estimateRupiah: (input.durationSeconds ?? 6) * ((input.option ?? "2k") === "2k" ? 4000 : 2500),
    option: input.option ?? "2k",
    durationSeconds: input.durationSeconds ?? 6,
    durationMs: 95,
  });

  let secondaryPollImpl: (jobId: string) => Promise<KiosApiIdJobStatusResult> = async (
    jobId
  ) => ({
    jobId,
    status: "succeeded",
    videoUrl: `https://api.kiosapi.id/v1/jobs/${jobId}/video`,
    audioUrl: null,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    costRupiah: 24000,
    errorMessage: null,
    durationMs: 40,
  });

  let secondaryDownloadImpl: (jobId: string) => Promise<KiosApiIdDownloadedVideo> = async (
    jobId
  ) => ({
    jobId,
    contentType: "video/mp4",
    contentLength: 6,
    bytes: new Uint8Array([0x66, 0x74, 0x79, 0x70, 0x6d, 0x70]),
    durationMs: 65,
  });

  const primaryAdapter: PrimaryVideoAdapter = {
    verifyConnection: async () => {
      calls.primaryVerify += 1;
      return primaryVerifyResult;
    },
    createVideoTask: async (input) => {
      calls.primaryCreate.push(input);
      return primaryCreateImpl(input);
    },
    getVideoTaskStatus: async (taskId) => {
      calls.primaryPoll.push(taskId);
      return primaryPollImpl(taskId);
    },
    downloadVideoContent: async (taskId) => {
      calls.primaryDownload.push(taskId);
      return primaryDownloadImpl(taskId);
    },
  };

  const secondaryAdapter: SecondaryVideoAdapter = {
    createVideoJob: async (input) => {
      calls.secondaryCreate.push(input);
      return secondaryCreateImpl(input);
    },
    getVideoJobStatus: async (jobId) => {
      calls.secondaryPoll.push(jobId);
      return secondaryPollImpl(jobId);
    },
    downloadVideo: async (jobId) => {
      calls.secondaryDownload.push(jobId);
      return secondaryDownloadImpl(jobId);
    },
  };

  return {
    calls,
    primaryAdapter,
    secondaryAdapter,
    setPrimaryVerifyResult: (r: KiosApiVerificationResult) => {
      primaryVerifyResult = r;
    },
    setPrimaryCreateImpl: (fn: typeof primaryCreateImpl) => {
      primaryCreateImpl = fn;
    },
    setPrimaryPollImpl: (fn: typeof primaryPollImpl) => {
      primaryPollImpl = fn;
    },
    setPrimaryDownloadImpl: (fn: typeof primaryDownloadImpl) => {
      primaryDownloadImpl = fn;
    },
    setSecondaryCreateImpl: (fn: typeof secondaryCreateImpl) => {
      secondaryCreateImpl = fn;
    },
    setSecondaryPollImpl: (fn: typeof secondaryPollImpl) => {
      secondaryPollImpl = fn;
    },
    setSecondaryDownloadImpl: (fn: typeof secondaryDownloadImpl) => {
      secondaryDownloadImpl = fn;
    },
  };
}

// ============================================================================
// Mock Supabase + Provider Setup for Owner-Only API Route Tests
// ============================================================================
const apiMockState = {
  sessionUserId: OWNER_UUID as string | null,
  users: [
    {
      id: OWNER_UUID,
      email: "owner@shaaproductions.studio",
      role: "owner",
      is_active: true,
    },
  ] as Array<Record<string, unknown>>,
  providerStateRow: {
    id: "state-video-1",
    user_id: OWNER_UUID,
    domain: "video",
    active_provider: "kiosapi_id",
    primary_provider: "kiosapi",
    fallback_provider: "kiosapi_id",
    fallback_reason: "kiosapi balance or quota exhausted (402): insufficient_balance",
    activated_at: "2026-12-06T01:00:00.000Z",
    last_verified_at: "2026-12-06T01:00:00.000Z",
    manual_reactivated_at: null,
    status: "fallback_active",
    created_at: "2026-12-06T00:00:00.000Z",
    updated_at: "2026-12-06T01:00:00.000Z",
  } as Record<string, unknown>,
  videoJobs: [] as Array<Record<string, unknown>>,
  costRecords: [] as Array<Record<string, unknown>>,
  providerLogs: [] as Array<Record<string, unknown>>,
  authenticatedWriteDenials: [] as Array<{ table: string; op: string }>,
  kiosApiVerifyOk: true,
  kiosApiCreateCalls: 0,
};

function makeApiQueryBuilder(table: string, role: "authenticated" | "service_role") {
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];
  let pendingOp: "select" | "insert" | "update" = "select";
  let pendingPayload: Record<string, unknown> | null = null;

  const getRows = (): Array<Record<string, unknown>> => {
    if (table === "users") return apiMockState.users;
    if (table === "media_provider_state") return [apiMockState.providerStateRow];
    if (table === "video_provider_jobs") return apiMockState.videoJobs;
    if (table === "cost_records") return apiMockState.costRecords;
    if (table === "provider_logs") return apiMockState.providerLogs;
    return [];
  };

  const finalize = async (mode: "many" | "single" | "maybeSingle" = "many") => {
    if (
      role === "authenticated" &&
      pendingOp !== "select" &&
      (table === "media_provider_state" || table === "video_provider_jobs")
    ) {
      apiMockState.authenticatedWriteDenials.push({ table, op: pendingOp });
      return {
        data: null,
        error: { code: "42501", message: `permission denied for table ${table}` },
      };
    }

    if (pendingOp === "select") {
      const rows = getRows().filter((r) => filters.every((fn) => fn(r)));
      if (mode === "single") {
        return rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: "Not found" } };
      }
      if (mode === "maybeSingle") {
        return { data: rows[0] ?? null, error: null };
      }
      return { data: rows, error: null };
    }

    if (pendingOp === "insert" && pendingPayload) {
      const row = { id: crypto.randomUUID(), ...pendingPayload };
      if (table === "provider_logs") apiMockState.providerLogs.push(row);
      if (table === "cost_records") apiMockState.costRecords.push(row);
      return { data: mode === "many" ? [row] : row, error: null };
    }

    if (pendingOp === "update" && pendingPayload) {
      const rows = getRows().filter((r) => filters.every((fn) => fn(r)));
      for (const row of rows) {
        Object.assign(row, pendingPayload);
      }
      return {
        data: mode === "single" ? rows[0] ?? null : rows,
        error: null,
      };
    }

    return { data: null, error: null };
  };

  const builder = {
    select: (_cols?: string) => {
      void _cols;
      return builder;
    },
    insert: (payload: Record<string, unknown>) => {
      pendingOp = "insert";
      pendingPayload = payload;
      return builder;
    },
    update: (payload: Record<string, unknown>) => {
      pendingOp = "update";
      pendingPayload = payload;
      return builder;
    },
    eq: (col: string, val: unknown) => {
      filters.push((r) => r[col] === val);
      return builder;
    },
    order: () => builder,
    limit: () => builder,
    single: () => finalize("single"),
    maybeSingle: () => finalize("maybeSingle"),
    then: (
      onFulfilled?: ((v: unknown) => unknown) | null,
      onRejected?: ((e: unknown) => unknown) | null
    ) => finalize("many").then(onFulfilled, onRejected),
  };

  return builder;
}

function makeApiSupabaseClient(role: "authenticated" | "service_role") {
  return {
    auth: {
      getUser: async () =>
        apiMockState.sessionUserId
          ? {
              data: {
                user: {
                  id: apiMockState.sessionUserId,
                  email: "owner@shaaproductions.studio",
                },
              },
              error: null,
            }
          : { data: { user: null }, error: { message: "Not authenticated" } },
    },
    from: (table: string) => makeApiQueryBuilder(table, role),
  };
}

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => makeApiSupabaseClient("authenticated")),
  createSupabaseAdminClient: vi.fn(() => makeApiSupabaseClient("service_role")),
}));

vi.mock("@/lib/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/providers")>();
  return {
    ...actual,
    createKiosApiAdapter: vi.fn(() => ({
      verifyConnection: async () => ({
        ok: apiMockState.kiosApiVerifyOk,
        provider: "kiosapi" as const,
        baseUrl: "https://kiosapi.com/v1",
        configuredModel: "MiniMax-H3",
        configuredModelFound: apiMockState.kiosApiVerifyOk,
        totalModelsAvailable: apiMockState.kiosApiVerifyOk ? 10 : 0,
        availableVideoModels: apiMockState.kiosApiVerifyOk ? ["MiniMax-H3"] : [],
        availableImageModels: [],
        autoGroupImageCapable: false,
        tokenGroupHint: null,
        durationMs: 25,
        error: apiMockState.kiosApiVerifyOk
          ? undefined
          : { code: "UPSTREAM_UNAVAILABLE", message: "Primary unavailable", httpStatus: 503 },
      }),
      createVideoTask: async () => {
        apiMockState.kiosApiCreateCalls += 1;
        throw new Error("Reactivation must NEVER call createVideoTask!");
      },
      getVideoTaskStatus: async () => {
        throw new Error("Unexpected poll");
      },
      downloadVideoContent: async () => {
        throw new Error("Unexpected download");
      },
    })),
    createKiosApiIdAdapter: vi.fn(() => ({
      createVideoJob: async () => {
        throw new Error("Unexpected secondary create");
      },
      getVideoJobStatus: async () => {
        throw new Error("Unexpected secondary poll");
      },
      downloadVideo: async () => {
        throw new Error("Unexpected secondary download");
      },
    })),
  };
});

import { GET as getProviderState } from "@/app/api/video/provider-state/route";
import { POST as postReactivatePrimary } from "@/app/api/video/provider-state/reactivate/route";

describe("Phase 3 — Video Provider Router SQL Migration Verification", () => {
  const sqlPath = path.resolve(
    process.cwd(),
    "supabase/migrations/20261206000005_phase3_video_provider_router.sql"
  );
  const sql = fs.readFileSync(sqlPath, "utf8");

  it("defines additive persistent tables, immutable provider-binding trigger, USD/IDR check, and least-privilege RLS", () => {
    expect(sql).toContain("create table if not exists public.media_provider_state");
    expect(sql).toContain("active_provider");
    expect(sql).toContain("primary_provider");
    expect(sql).toContain("fallback_provider");
    expect(sql).toContain("fallback_reason");
    expect(sql).toContain("activated_at");
    expect(sql).toContain("last_verified_at");
    expect(sql).toContain("manual_reactivated_at");

    expect(sql).toContain("create table if not exists public.video_provider_jobs");
    expect(sql).toContain("uq_video_provider_jobs_user_idempotency unique (user_id, idempotency_key)");
    expect(sql).toContain("idx_video_provider_jobs_provider_task_unique");
    expect(sql).toContain("(provider = 'kiosapi' and currency = 'USD')");
    expect(sql).toContain("(provider = 'kiosapi_id' and currency = 'IDR')");
    expect(sql).toContain("protect_video_provider_jobs_binding()");
    expect(sql).toContain("billing_recorded");

    expect(sql).toContain("revoke all on table public.%I from public");
    expect(sql).toContain("revoke all on table public.%I from anon");
    expect(sql).toContain("revoke all on table public.%I from authenticated");
    expect(sql).toContain("grant select on table public.%I to authenticated");
    expect(sql).toContain("grant all on table public.%I to service_role");
    expect(sql).not.toContain("drop table");
    expect(sql).not.toContain("truncate");
  });
});

describe("Phase 3 — VideoProviderRouter Core Routing, Fallback, Binding & Duplicate Billing Protection", () => {
  let store: PersistentMockVideoStore;
  let mocks: ReturnType<typeof makeMockAdapters>;

  beforeEach(() => {
    store = new PersistentMockVideoStore();
    mocks = makeMockAdapters();
  });

  it("keeps PAID_VIDEO_GENERATION_ENABLED strictly false by default and blocks accidental paid submissions", async () => {
    expect(PAID_VIDEO_GENERATION_ENABLED).toBe(false);

    const safeDefaultRouter = new VideoProviderRouter({
      store,
      primaryAdapter: mocks.primaryAdapter,
      secondaryAdapter: mocks.secondaryAdapter,
    });

    await expect(
      safeDefaultRouter.submitVideoJob(OWNER_UUID, makeBaseInput())
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_CAPABILITY",
    });

    expect(mocks.calls.primaryCreate).toHaveLength(0);
    expect(mocks.calls.secondaryCreate).toHaveLength(0);
  });

  it("routes new video jobs to PRIMARY KiosAPI.com (USD), polls, downloads, and records USD billing cleanly", async () => {
    const router = new VideoProviderRouter({
      store,
      primaryAdapter: mocks.primaryAdapter,
      secondaryAdapter: mocks.secondaryAdapter,
      allowPaidVideoGeneration: true,
    });

    const submitted = await router.submitVideoJob(OWNER_UUID, makeBaseInput());
    expect(submitted.deduplicated).toBe(false);
    expect(submitted.fallbackTriggered).toBe(false);
    expect(submitted.job.provider).toBe("kiosapi");
    expect(submitted.job.currency).toBe("USD");
    expect(submitted.job.modelId).toBe("MiniMax-H3");
    expect(submitted.job.providerTaskId).toBe("kiosapi-task-1");
    expect(submitted.providerState.activeProvider).toBe("kiosapi");
    expect(submitted.providerState.status).toBe("primary_active");
    expect(mocks.calls.primaryCreate).toHaveLength(1);
    expect(mocks.calls.secondaryCreate).toHaveLength(0);

    const polled = await router.pollVideoJob(OWNER_UUID, submitted.job.id);
    expect(polled.providerUsed).toBe("kiosapi");
    expect(polled.job.status).toBe("completed");
    expect(polled.job.completedAt).toBeTruthy();
    expect(polled.billingRecordedNow).toBe(true);
    expect(mocks.calls.primaryPoll).toEqual(["kiosapi-task-1"]);

    const downloaded = await router.downloadVideoJob(OWNER_UUID, submitted.job.id);
    expect(downloaded.providerUsed).toBe("kiosapi");
    expect(downloaded.contentType).toBe("video/mp4");
    expect(downloaded.contentLength).toBe(4);
    expect(mocks.calls.primaryDownload).toEqual(["kiosapi-task-1"]);

    // Verify USD cost ledger entries (1 estimate + 1 actual, 0 IDR entries)
    const usdCosts = store.costRecords.filter((c) => c.currency === "USD");
    const idrCosts = store.costRecords.filter((c) => c.currency === "IDR");
    expect(usdCosts).toHaveLength(2);
    expect(usdCosts.filter((c) => c.recordType === "actual")).toHaveLength(1);
    expect(usdCosts[1]?.totalCost).toBe(0.936);
    expect(idrCosts).toHaveLength(0);
  });

  it("triggers automatic fallback to Kiosapi.id ONLY on official insufficient balance and stays sticky across new jobs & restarts", async () => {
    mocks.setPrimaryCreateImpl(async () => {
      throw mapHttpErrorToProviderError({
        provider: "kiosapi",
        status: 402,
        bodyText: JSON.stringify({
          error: { code: "insufficient_balance", message: "Insufficient balance in KiosAPI account" },
        }),
        endpoint: "https://kiosapi.com/v1/videos",
        modelId: "MiniMax-H3",
      });
    });

    const routerBeforeRestart = new VideoProviderRouter({
      store,
      primaryAdapter: mocks.primaryAdapter,
      secondaryAdapter: mocks.secondaryAdapter,
      allowPaidVideoGeneration: true,
    });

    // Job 1 hits KiosAPI 402 insufficient_balance -> falls back cleanly to Kiosapi.id (IDR)
    const job1 = await routerBeforeRestart.submitVideoJob(
      OWNER_UUID,
      makeBaseInput({ idempotencyKey: "ep01-scene01-clip01" })
    );
    expect(job1.fallbackTriggered).toBe(true);
    expect(job1.job.provider).toBe("kiosapi_id");
    expect(job1.job.currency).toBe("IDR");
    expect(job1.job.modelId).toBe("minimax/h3");
    expect(job1.job.providerTaskId).toBe("kiosapi-id-job-1");
    expect(job1.providerState.activeProvider).toBe("kiosapi_id");
    expect(job1.providerState.status).toBe("fallback_active");
    expect(job1.providerState.fallbackReason).toMatch(/balance|quota/i);
    expect(job1.providerState.activatedAt).toBeTruthy();

    // Simulate FULL server restart / fresh deployment instance (brand-new router with same persistent store)
    const routerAfterRestart = new VideoProviderRouter({
      store,
      primaryAdapter: mocks.primaryAdapter,
      secondaryAdapter: mocks.secondaryAdapter,
      allowPaidVideoGeneration: true,
    });

    const persistedState = await routerAfterRestart.getProviderState(OWNER_UUID);
    expect(persistedState.activeProvider).toBe("kiosapi_id");
    expect(persistedState.status).toBe("fallback_active");

    // Job 2 after restart goes STRAIGHT to Kiosapi.id (NEVER auto-reverts to KiosAPI.com!)
    const job2 = await routerAfterRestart.submitVideoJob(
      OWNER_UUID,
      makeBaseInput({ idempotencyKey: "ep01-scene02-clip01" })
    );
    expect(job2.fallbackTriggered).toBe(false);
    expect(job2.job.provider).toBe("kiosapi_id");
    expect(job2.job.currency).toBe("IDR");
    expect(mocks.calls.primaryCreate).toHaveLength(1); // Only job 1 ever hit primary
    expect(mocks.calls.secondaryCreate).toHaveLength(2);

    // Poll & download Job 2 via Kiosapi.id endpoints -> records IDR actual cost
    const polled2 = await routerAfterRestart.pollVideoJob(OWNER_UUID, job2.job.id);
    expect(polled2.providerUsed).toBe("kiosapi_id");
    expect(polled2.job.status).toBe("completed");
    expect(polled2.job.actualCost).toBe(24000);
    expect(polled2.billingRecordedNow).toBe(true);

    const downloaded2 = await routerAfterRestart.downloadVideoJob(OWNER_UUID, job2.job.id);
    expect(downloaded2.providerUsed).toBe("kiosapi_id");
    expect(mocks.calls.secondaryPoll).toEqual(["kiosapi-id-job-2"]);
    expect(mocks.calls.secondaryDownload).toEqual(["kiosapi-id-job-2"]);

    const idrActuals = store.costRecords.filter(
      (c) => c.currency === "IDR" && c.recordType === "actual"
    );
    expect(idrActuals).toHaveLength(1);
    expect(idrActuals[0]?.totalCost).toBe(24000);
  });

  it("NEVER triggers fallback on HTTP 401, 403, 429 rate-limit, 502, 504, network timeout, 404 model not found, or 400 validation errors", async () => {
    const nonFallbackErrors: Array<{ label: string; error: ProviderError; expectReconcile?: boolean }> = [
      {
        label: "HTTP 401",
        error: mapHttpErrorToProviderError({
          provider: "kiosapi",
          status: 401,
          bodyText: '{"error":{"message":"Invalid API key"}}',
          endpoint: "https://kiosapi.com/v1/videos",
        }),
      },
      {
        label: "HTTP 403",
        error: mapHttpErrorToProviderError({
          provider: "kiosapi",
          status: 403,
          bodyText: '{"error":{"message":"Token not allowed in Video group"}}',
          endpoint: "https://kiosapi.com/v1/videos",
        }),
      },
      {
        label: "HTTP 429 ordinary rate-limit",
        error: mapHttpErrorToProviderError({
          provider: "kiosapi",
          status: 429,
          bodyText: '{"error":{"message":"Too many requests, please slow down"}}',
          endpoint: "https://kiosapi.com/v1/videos",
        }),
      },
      {
        label: "HTTP 502",
        error: mapHttpErrorToProviderError({
          provider: "kiosapi",
          status: 502,
          bodyText: "Bad Gateway",
          endpoint: "https://kiosapi.com/v1/videos",
        }),
      },
      {
        label: "HTTP 504",
        error: mapHttpErrorToProviderError({
          provider: "kiosapi",
          status: 504,
          bodyText: "Gateway Timeout",
          endpoint: "https://kiosapi.com/v1/videos",
        }),
        expectReconcile: true,
      },
      {
        label: "Network timeout",
        error: new ProviderError({
          provider: "kiosapi",
          code: "TIMEOUT",
          retryable: true,
          message: "Request timed out",
        }),
        expectReconcile: true,
      },
      {
        label: "Model not found (404)",
        error: mapHttpErrorToProviderError({
          provider: "kiosapi",
          status: 404,
          bodyText: '{"error":{"code":"model_not_found","message":"Model does not exist"}}',
          endpoint: "https://kiosapi.com/v1/videos",
        }),
      },
      {
        label: "Validation error (400)",
        error: mapHttpErrorToProviderError({
          provider: "kiosapi",
          status: 400,
          bodyText: '{"error":{"message":"Invalid resolution parameter"}}',
          endpoint: "https://kiosapi.com/v1/videos",
        }),
      },
    ];

    const router = new VideoProviderRouter({
      store,
      primaryAdapter: mocks.primaryAdapter,
      secondaryAdapter: mocks.secondaryAdapter,
      allowPaidVideoGeneration: true,
    });

    for (let i = 0; i < nonFallbackErrors.length; i += 1) {
      const scenario = nonFallbackErrors[i]!;
      expect(
        shouldTriggerVideoProviderFallback(scenario.error),
        `Expected ${scenario.label} NOT to trigger fallback`
      ).toBe(false);

      mocks.setPrimaryCreateImpl(async () => {
        throw scenario.error;
      });

      const key = `non-fallback-case-${i}-abcdef`;
      await expect(
        router.submitVideoJob(OWNER_UUID, makeBaseInput({ idempotencyKey: key }))
      ).rejects.toBeInstanceOf(ProviderError);

      const state = await router.getProviderState(OWNER_UUID);
      expect(state.activeProvider, `${scenario.label} must keep primary active`).toBe("kiosapi");
      expect(state.status, `${scenario.label} must keep primary_active`).toBe("primary_active");
      expect(mocks.calls.secondaryCreate, `${scenario.label} must NEVER invoke secondary`).toHaveLength(0);

      const job = await store.getJobByIdempotencyKey(OWNER_UUID, key);
      expect(job?.status).toBe(scenario.expectReconcile ? "reconciling" : "failed");
    }
  });

  it("strictly binds running jobs to their originating provider for poll & download across fallback switches and manual reactivation", async () => {
    const router = new VideoProviderRouter({
      store,
      primaryAdapter: mocks.primaryAdapter,
      secondaryAdapter: mocks.secondaryAdapter,
      allowPaidVideoGeneration: true,
    });

    // 1. Job A created on PRIMARY KiosAPI.com (remains queued/in_progress)
    const jobA = await router.submitVideoJob(
      OWNER_UUID,
      makeBaseInput({ idempotencyKey: "job-a-primary-bound" })
    );
    expect(jobA.job.provider).toBe("kiosapi");
    expect(jobA.job.providerTaskId).toBe("kiosapi-task-1");

    // 2. Job B encounters KiosAPI.com 402 insufficient balance -> activates fallback to Kiosapi.id
    mocks.setPrimaryCreateImpl(async () => {
      throw mapHttpErrorToProviderError({
        provider: "kiosapi",
        status: 402,
        bodyText: '{"error":{"code":"insufficient_balance","message":"Balance exhausted"}}',
        endpoint: "https://kiosapi.com/v1/videos",
      });
    });

    const jobB = await router.submitVideoJob(
      OWNER_UUID,
      makeBaseInput({ idempotencyKey: "job-b-secondary-bound" })
    );
    expect(jobB.fallbackTriggered).toBe(true);
    expect(jobB.job.provider).toBe("kiosapi_id");
    expect(jobB.job.providerTaskId).toBe("kiosapi-id-job-1");

    // 3. Even while fallback is ACTIVE, polling & downloading Job A MUST use PRIMARY KiosAPI.com!
    const polledA = await router.pollVideoJob(OWNER_UUID, jobA.job.id);
    expect(polledA.providerUsed).toBe("kiosapi");
    expect(polledA.job.status).toBe("completed");
    const downloadedA = await router.downloadVideoJob(OWNER_UUID, jobA.job.id);
    expect(downloadedA.providerUsed).toBe("kiosapi");
    expect(mocks.calls.primaryPoll).toEqual(["kiosapi-task-1"]);
    expect(mocks.calls.primaryDownload).toEqual(["kiosapi-task-1"]);

    // 4. Owner manually reactivates PRIMARY KiosAPI.com (free GET /v1/models check, $0.00)
    const reactivated = await router.reactivatePrimaryProvider(OWNER_UUID, {
      ownerConfirmed: true,
    });
    expect(reactivated.reactivated).toBe(true);
    expect(reactivated.billedCostUsd).toBe(0);
    expect(reactivated.billedCostIdr).toBe(0);
    expect(reactivated.providerState.activeProvider).toBe("kiosapi");
    expect(reactivated.providerState.status).toBe("primary_active");
    expect(reactivated.providerState.manualReactivatedAt).toBeTruthy();
    expect(mocks.calls.primaryVerify).toBe(1);

    // 5. Even AFTER Primary is reactivated, Job B (created on Kiosapi.id) MUST still poll & download on Kiosapi.id!
    const polledB = await router.pollVideoJob(OWNER_UUID, jobB.job.id);
    expect(polledB.providerUsed).toBe("kiosapi_id");
    expect(polledB.job.status).toBe("completed");
    const downloadedB = await router.downloadVideoJob(OWNER_UUID, jobB.job.id);
    expect(downloadedB.providerUsed).toBe("kiosapi_id");
    expect(mocks.calls.secondaryPoll).toEqual(["kiosapi-id-job-1"]);
    expect(mocks.calls.secondaryDownload).toEqual(["kiosapi-id-job-1"]);
  });

  it("prevents duplicate billing across duplicate idempotency submits, completed jobs, and ambiguous timeouts with reconciliation", async () => {
    const router = new VideoProviderRouter({
      store,
      primaryAdapter: mocks.primaryAdapter,
      secondaryAdapter: mocks.secondaryAdapter,
      allowPaidVideoGeneration: true,
    });

    // 1. Submit Job 1 & complete it
    const key1 = "idempotent-scene-clip-001";
    const first = await router.submitVideoJob(OWNER_UUID, makeBaseInput({ idempotencyKey: key1 }));
    await router.pollVideoJob(OWNER_UUID, first.job.id);

    // Re-poll completed job -> skippedUpstreamPoll=true, ZERO duplicate actual cost
    const secondPoll = await router.pollVideoJob(OWNER_UUID, first.job.id);
    expect(secondPoll.skippedUpstreamPoll).toBe(true);
    expect(secondPoll.billingRecordedNow).toBe(false);
    expect(mocks.calls.primaryPoll).toHaveLength(1);

    // Re-submit SAME idempotencyKey after completion -> returns cached completed job (0 new upstream submit!)
    const dupCompleted = await router.submitVideoJob(
      OWNER_UUID,
      makeBaseInput({ idempotencyKey: key1 })
    );
    expect(dupCompleted.deduplicated).toBe(true);
    expect(dupCompleted.job.id).toBe(first.job.id);
    expect(mocks.calls.primaryCreate).toHaveLength(1);
    expect(
      store.costRecords.filter((c) => c.recordType === "actual")
    ).toHaveLength(1);

    // 2. Timeout reconciliation prevents blind duplicate submission
    const timeoutKey = "timeout-reconcile-clip-002";
    mocks.setPrimaryCreateImpl(async () => {
      throw new ProviderError({
        provider: "kiosapi",
        code: "TIMEOUT",
        retryable: true,
        message: "Submit timed out after 30s",
      });
    });

    await expect(
      router.submitVideoJob(OWNER_UUID, makeBaseInput({ idempotencyKey: timeoutKey }))
    ).rejects.toMatchObject({ code: "TIMEOUT" });

    // Immediate retry with same idempotencyKey MUST NOT call upstream again (blocks double billing!)
    const retryWhileReconciling = await router.submitVideoJob(
      OWNER_UUID,
      makeBaseInput({ idempotencyKey: timeoutKey })
    );
    expect(retryWhileReconciling.deduplicated).toBe(true);
    expect(retryWhileReconciling.reconciliationRequired).toBe(true);
    expect(retryWhileReconciling.job.status).toBe("reconciling");
    expect(mocks.calls.primaryCreate).toHaveLength(2); // 1 for key1 + 1 for timeoutKey ONLY

    // Reconcile by attaching upstream task ID that actually succeeded during timeout -> resumes polling cleanly
    const reconciled = await router.reconcileTimedOutJob(
      OWNER_UUID,
      retryWhileReconciling.job.id,
      { outcome: "attach_upstream_task", providerTaskId: "kiosapi-recovered-task-99" }
    );
    expect(reconciled.status).toBe("in_progress");
    expect(reconciled.providerTaskId).toBe("kiosapi-recovered-task-99");

    const polledRecovered = await router.pollVideoJob(OWNER_UUID, reconciled.id);
    expect(polledRecovered.job.status).toBe("completed");
    expect(polledRecovered.providerUsed).toBe("kiosapi");
  });

  it("enforces manual reactivation confirmation and refuses reactivation when primary verification fails", async () => {
    const router = new VideoProviderRouter({
      store,
      primaryAdapter: mocks.primaryAdapter,
      secondaryAdapter: mocks.secondaryAdapter,
      allowPaidVideoGeneration: true,
    });

    await store.saveProviderState(OWNER_UUID, {
      activeProvider: "kiosapi_id",
      status: "fallback_active",
      fallbackReason: "Primary balance exhausted",
      activatedAt: new Date().toISOString(),
    });

    // Rejects without explicit owner confirmation
    await expect(
      router.reactivatePrimaryProvider(OWNER_UUID, { ownerConfirmed: false })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    // Refuses reactivation when free GET /v1/models fails
    mocks.setPrimaryVerifyResult({
      ok: false,
      provider: "kiosapi",
      baseUrl: "https://kiosapi.com/v1",
      configuredModel: "MiniMax-H3",
      configuredModelFound: false,
      totalModelsAvailable: 0,
      availableVideoModels: [],
      availableImageModels: [],
      autoGroupImageCapable: false,
      tokenGroupHint: null,
      durationMs: 30,
      error: { code: "UPSTREAM_UNAVAILABLE", message: "503 Service Unavailable", httpStatus: 503 },
    });

    const failedReactivation = await router.reactivatePrimaryProvider(OWNER_UUID, {
      ownerConfirmed: true,
    });
    expect(failedReactivation.reactivated).toBe(false);
    expect(failedReactivation.providerState.activeProvider).toBe("kiosapi_id");
    expect(failedReactivation.providerState.status).toBe("fallback_active");
    expect(failedReactivation.billedCostUsd).toBe(0);
    expect(mocks.calls.primaryCreate).toHaveLength(0);
  });

  it("respects KiosAPI.com vs Kiosapi.id capability differences honestly (duration, resolution, aspect ratio, I2V base64)", () => {
    // 15s is valid on KiosAPI.com (4..15s) but MUST be rejected on Kiosapi.id (max 12s)
    expect(() =>
      mapUnifiedInputToKiosApiIdRequest(makeBaseInput({ seconds: 15 }))
    ).toThrow(/4\.\.12 seconds/i);

    // 480P is KiosAPI.com-only
    expect(() =>
      mapUnifiedInputToKiosApiIdRequest(makeBaseInput({ resolution: "480P" }))
    ).toThrow(/768p.*2k/i);

    // 21:9 is unsupported on Kiosapi.id
    expect(() =>
      mapUnifiedInputToKiosApiIdRequest(makeBaseInput({ aspectRatio: "21:9" }))
    ).toThrow(/aspect ratio/i);

    // KiosAPI.com multi-image URL array cannot be passed directly as Kiosapi.id URLs
    expect(() =>
      mapUnifiedInputToKiosApiIdRequest(
        makeBaseInput({ images: ["https://example.com/neoz.png"] })
      )
    ).toThrow(/base64/i);

    // Valid Kiosapi.id I2V request maps strictly to minimax/h3-i2v with base64 + MIME
    const i2vReq = mapUnifiedInputToKiosApiIdRequest(
      makeBaseInput({
        seconds: 8,
        resolution: "768P",
        fallbackImageBase64: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB",
        fallbackImageMime: "image/png",
      })
    );
    expect(i2vReq.mode).toBe("i2v");
    expect(i2vReq.model).toBe("minimax/h3-i2v");
    expect(i2vReq.option).toBe("768p");
    expect(i2vReq.durationSeconds).toBe(8);
  });
});

describe("Phase 3 — Owner-Only Video Provider API Routes & Data API Privilege Enforcement", () => {
  beforeEach(() => {
    apiMockState.sessionUserId = OWNER_UUID;
    apiMockState.providerStateRow = {
      id: "state-video-1",
      user_id: OWNER_UUID,
      domain: "video",
      active_provider: "kiosapi_id",
      primary_provider: "kiosapi",
      fallback_provider: "kiosapi_id",
      fallback_reason: "kiosapi balance or quota exhausted (402): insufficient_balance",
      activated_at: "2026-12-06T01:00:00.000Z",
      last_verified_at: "2026-12-06T01:00:00.000Z",
      manual_reactivated_at: null,
      status: "fallback_active",
      created_at: "2026-12-06T00:00:00.000Z",
      updated_at: "2026-12-06T01:00:00.000Z",
    };
    apiMockState.videoJobs = [];
    apiMockState.costRecords = [
      {
        user_id: OWNER_UUID,
        category: "video_generation",
        record_type: "actual",
        currency: "USD",
        total_cost_usd: 0.936,
        total_cost_idr: 0,
      },
      {
        user_id: OWNER_UUID,
        category: "video_generation",
        record_type: "actual",
        currency: "IDR",
        total_cost_usd: 0,
        total_cost_idr: 24000,
      },
    ];
    apiMockState.providerLogs = [];
    apiMockState.authenticatedWriteDenials = [];
    apiMockState.kiosApiVerifyOk = true;
    apiMockState.kiosApiCreateCalls = 0;
  });

  it("blocks unauthenticated (401) and non-owner second user (403) on GET /provider-state & POST /reactivate", async () => {
    // 1. Unauthenticated -> 401
    apiMockState.sessionUserId = null;
    const unauthGet = await getProviderState();
    expect(unauthGet.status).toBe(401);

    const unauthPost = await postReactivatePrimary(
      new NextRequest("http://localhost/api/video/provider-state/reactivate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ownerConfirmed: true }),
      })
    );
    expect(unauthPost.status).toBe(401);

    // 2. Second authenticated user -> 403 OWNER_FORBIDDEN (zero state mutation)
    apiMockState.sessionUserId = INTRUDER_UUID;
    const intruderGet = await getProviderState();
    expect(intruderGet.status).toBe(403);

    const intruderPost = await postReactivatePrimary(
      new NextRequest("http://localhost/api/video/provider-state/reactivate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ownerConfirmed: true }),
      })
    );
    expect(intruderPost.status).toBe(403);
    expect(apiMockState.providerStateRow.active_provider).toBe("kiosapi_id");
    expect(apiMockState.kiosApiCreateCalls).toBe(0);
  });

  it("returns separated USD/IDR costs on GET and allows owner-confirmed free manual reactivation on POST", async () => {
    const getRes = await getProviderState();
    expect(getRes.status).toBe(200);
    const snap = (await getRes.json()) as {
      paidVideoGenerationEnabled: boolean;
      state: { activeProvider: string; status: string };
      costs: { usd: { videoActualUsd: number }; idr: { videoActualIdr: number } };
    };
    expect(snap.paidVideoGenerationEnabled).toBe(false);
    expect(snap.state.activeProvider).toBe("kiosapi_id");
    expect(snap.costs.usd.videoActualUsd).toBe(0.936);
    expect(snap.costs.idr.videoActualIdr).toBe(24000);

    // Rejects client user_id tampering -> 400
    const tamperRes = await postReactivatePrimary(
      new NextRequest("http://localhost/api/video/provider-state/reactivate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: INTRUDER_UUID, ownerConfirmed: true }),
      })
    );
    expect(tamperRes.status).toBe(400);

    // Rejects ownerConfirmed: false -> 400
    const unconfirmedRes = await postReactivatePrimary(
      new NextRequest("http://localhost/api/video/provider-state/reactivate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ownerConfirmed: false }),
      })
    );
    expect(unconfirmedRes.status).toBe(400);

    // Owner-confirmed manual reactivation succeeds via FREE GET /v1/models ($0.00 / Rp 0)
    const okRes = await postReactivatePrimary(
      new NextRequest("http://localhost/api/video/provider-state/reactivate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ownerConfirmed: true }),
      })
    );
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as {
      reactivated: boolean;
      billedCostUsd: number;
      billedCostIdr: number;
      providerState: { activeProvider: string; status: string; manualReactivatedAt: string | null };
    };
    expect(body.reactivated).toBe(true);
    expect(body.billedCostUsd).toBe(0);
    expect(body.billedCostIdr).toBe(0);
    expect(body.providerState.activeProvider).toBe("kiosapi");
    expect(body.providerState.status).toBe("primary_active");
    expect(body.providerState.manualReactivatedAt).toBeTruthy();
    expect(apiMockState.kiosApiCreateCalls).toBe(0);

    // Direct authenticated writes to media_provider_state / video_provider_jobs are strictly denied (42501)
    const authClient = makeApiSupabaseClient("authenticated");
    const directStateWrite = await authClient
      .from("media_provider_state")
      .update({ active_provider: "kiosapi_id" })
      .eq("user_id", OWNER_UUID);
    expect((directStateWrite as { error?: { code?: string } }).error?.code).toBe("42501");

    const directJobWrite = await authClient
      .from("video_provider_jobs")
      .insert({ user_id: OWNER_UUID, provider: "kiosapi_id" });
    expect((directJobWrite as { error?: { code?: string } }).error?.code).toBe("42501");
    expect(apiMockState.authenticatedWriteDenials).toHaveLength(2);
  });
});
