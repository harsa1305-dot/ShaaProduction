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
  public idempotencyProviderIndex = new Map<string, string>();
  public costRecords: VideoRouterCostLedgerEntry[] = [];
  public providerLogs: VideoRouterProviderLogEntry[] = [];
  private billingKeySet = new Set<string>();
  private actualBilledJobIds = new Set<string>();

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
    const matches = Array.from(this.jobsById.values())
      .filter((j) => j.userId === userId && j.idempotencyKey === idempotencyKey)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    if (matches.length === 0) return null;
    const activeOrCompleted = matches.find((j) => j.status !== "failed");
    return { ...(activeOrCompleted ?? matches[0]!) };
  }

  async reserveJob(
    input: ReserveVideoJobInput
  ): Promise<{ job: VideoJobRecord; created: boolean }> {
    // Mirror `chk_video_provider_jobs_provider_currency`
    const expectedCurrency = input.provider === "kiosapi_id" ? "IDR" : "USD";
    if (input.currency !== expectedCurrency) {
      throw new Error(
        `chk_video_provider_jobs_provider_currency violated: ${input.provider} requires ${expectedCurrency}`
      );
    }

    // Mirror `idx_video_provider_jobs_user_idem_provider`
    const perProviderKey = `${input.userId}::${input.idempotencyKey}::${input.provider}`;
    const existingProviderJobId = this.idempotencyProviderIndex.get(perProviderKey);
    if (existingProviderJobId) {
      return { job: { ...this.jobsById.get(existingProviderJobId)! }, created: false };
    }

    // Mirror `idx_video_provider_jobs_one_active_per_idempotency`:
    // At most ONE non-failed job (`submitting`/`reconciling`/`queued`/`in_progress`/`completed`) per idempotencyKey
    const activeWinner = Array.from(this.jobsById.values()).find(
      (j) =>
        j.userId === input.userId &&
        j.idempotencyKey === input.idempotencyKey &&
        j.status !== "failed"
    );
    if (activeWinner) {
      return { job: { ...activeWinner }, created: false };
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
    this.idempotencyProviderIndex.set(perProviderKey, id);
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

    const rawPatch = patch as UpdateVideoJobPatch & Record<string, unknown>;

    // Mirror hardened PostgreSQL trigger `protect_video_provider_jobs_binding()`:
    // 1. user_id & idempotency_key are immutable from creation
    if (rawPatch.userId !== undefined && rawPatch.userId !== existing.userId) {
      throw new Error("Ownership Protection: user_id on video_provider_jobs cannot be changed.");
    }
    if (
      rawPatch.idempotencyKey !== undefined &&
      rawPatch.idempotencyKey !== existing.idempotencyKey
    ) {
      throw new Error(
        "Idempotency Protection: idempotency_key on video_provider_jobs cannot be changed."
      );
    }

    // 2. provider, model_id, and currency are PERMANENTLY IMMUTABLE from creation,
    //    including when provider_task_id is still NULL (submitting / reconciling / failed).
    if (
      (rawPatch.provider !== undefined && rawPatch.provider !== existing.provider) ||
      (rawPatch.modelId !== undefined && rawPatch.modelId !== existing.modelId) ||
      (rawPatch.currency !== undefined && rawPatch.currency !== existing.currency)
    ) {
      throw new Error(
        "Job Provider Binding Protection: provider, model_id, and currency on video_provider_jobs are immutable from creation."
      );
    }

    // 3. provider_task_id is strictly WRITE-ONCE: NULL -> valid non-empty string only
    const nextProviderTaskId =
      patch.providerTaskId !== undefined ? patch.providerTaskId : existing.providerTaskId;
    if (existing.providerTaskId !== null && nextProviderTaskId !== existing.providerTaskId) {
      throw new Error(
        "Task ID Immutability Protection: provider_task_id on video_provider_jobs cannot be modified or cleared."
      );
    }
    if (nextProviderTaskId !== null && nextProviderTaskId.trim().length === 0) {
      throw new Error(
        "Task ID Validation Protection: provider_task_id must be a non-empty string."
      );
    }

    // 4. Completed jobs are terminal
    if (existing.status === "completed") {
      if (
        (patch.status !== undefined && patch.status !== "completed") ||
        (patch.completedAt !== undefined && patch.completedAt !== existing.completedAt)
      ) {
        throw new Error(
          "Completed Job Protection: completed video job cannot revert status or alter completed_at."
        );
      }
    }

    // 5. Billing integrity:
    //    - billing_recorded = true requires actual_cost IS NOT NULL
    //    - once billing_recorded = true, neither billing_recorded nor actual_cost may be modified or cleared
    const nextBillingRecorded =
      patch.billingRecorded !== undefined ? patch.billingRecorded : existing.billingRecorded;
    const nextActualCost =
      patch.actualCost !== undefined ? patch.actualCost : existing.actualCost;

    if (existing.billingRecorded === true) {
      if (nextBillingRecorded !== true) {
        throw new Error(
          "Billing Protection: billing_recorded cannot be reverted to false."
        );
      }
      if (nextActualCost !== existing.actualCost) {
        throw new Error(
          "Billing Protection: actual_cost cannot be changed or cleared after billing_recorded is true."
        );
      }
    }
    if (nextBillingRecorded === true && nextActualCost === null) {
      throw new Error(
        "Billing Protection: billing_recorded cannot be set to true while actual_cost is NULL."
      );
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
    // Mirror `chk_cost_records_video_provider_currency`
    const expectedCurrency = entry.provider === "kiosapi_id" ? "IDR" : "USD";
    if (entry.currency !== expectedCurrency) {
      throw new Error(
        `chk_cost_records_video_provider_currency violated: ${entry.provider} requires ${expectedCurrency}`
      );
    }

    // Mirror `idx_cost_records_billing_idempotency_unique` (idempotent on 23505)
    const idemKey = `${entry.userId}::${entry.billingIdempotencyKey}`;
    if (this.billingKeySet.has(idemKey)) {
      return;
    }

    // Mirror `idx_cost_records_one_actual_per_video_job` (idempotent on 23505)
    if (entry.recordType === "actual" && this.actualBilledJobIds.has(entry.videoProviderJobId)) {
      return;
    }

    this.billingKeySet.add(idemKey);
    if (entry.recordType === "actual") {
      this.actualBilledJobIds.add(entry.videoProviderJobId);
    }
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
  kiosApiConfiguredModelFound: true,
  kiosApiAvailableVideoModels: ["MiniMax-H3"] as string[],
  kiosApiTokenGroupHint: null as string | null,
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

  let selectHead = false;
  let selectCount: string | undefined;
  let pageRange: [number, number] | null = null;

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
      const sliced = pageRange ? rows.slice(pageRange[0], pageRange[1] + 1) : rows;
      return {
        data: selectHead ? null : sliced,
        error: null,
        count: selectCount === "exact" ? rows.length : null,
      };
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
    select: (_cols?: string, opts?: { head?: boolean; count?: string }) => {
      void _cols;
      selectHead = Boolean(opts?.head);
      selectCount = opts?.count;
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
    range: (from: number, to: number) => {
      pageRange = [from, to];
      return builder;
    },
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
        configuredModelFound:
          apiMockState.kiosApiVerifyOk && apiMockState.kiosApiConfiguredModelFound,
        totalModelsAvailable: apiMockState.kiosApiVerifyOk
          ? Math.max(apiMockState.kiosApiAvailableVideoModels.length, 1)
          : 0,
        availableVideoModels: apiMockState.kiosApiVerifyOk
          ? [...apiMockState.kiosApiAvailableVideoModels]
          : [],
        availableImageModels: [],
        autoGroupImageCapable: false,
        tokenGroupHint: apiMockState.kiosApiTokenGroupHint,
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

  it("defines additive persistent tables, preflight set_updated_at check, unconditional provider-binding trigger, billing integrity, and least-privilege RLS", () => {
    // Preflight SQL checks (Section C)
    expect(sql).toContain("to_regprocedure('public.set_updated_at()') is null");
    expect(sql).toContain("idx_users_single_owner");
    expect(sql).toContain("column_name in ('unit_price_idr', 'total_cost_idr')");

    expect(sql).toContain("create table if not exists public.media_provider_state");
    expect(sql).toContain("active_provider");
    expect(sql).toContain("primary_provider");
    expect(sql).toContain("fallback_provider");
    expect(sql).toContain("fallback_reason");
    expect(sql).toContain("activated_at");
    expect(sql).toContain("last_verified_at");
    expect(sql).toContain("manual_reactivated_at");

    expect(sql).toContain("create table if not exists public.video_provider_jobs");
    expect(sql).toContain("idx_video_provider_jobs_user_idem_provider");
    expect(sql).toContain("idx_video_provider_jobs_one_active_per_idempotency");
    expect(sql).toContain("idx_video_provider_jobs_provider_task_unique");
    expect(sql).toContain("(provider = 'kiosapi' and currency = 'USD')");
    expect(sql).toContain("(provider = 'kiosapi_id' and currency = 'IDR')");
    expect(sql).toContain("chk_video_provider_jobs_provider_task_nonempty");
    expect(sql).toContain("chk_video_provider_jobs_billing_requires_actual_cost");
    expect(sql).toContain("billing_recorded = false or actual_cost is not null");

    // Additive cost_records billing deduplication & USD/IDR currency lock (Section B)
    expect(sql).toContain("add column if not exists video_provider_job_id uuid");
    expect(sql).toContain("add column if not exists billing_idempotency_key text");
    expect(sql).toContain("chk_cost_records_video_provider_currency");
    expect(sql).toContain("idx_cost_records_billing_idempotency_unique");
    expect(sql).toContain("idx_cost_records_one_actual_per_video_job");

    // Hardened binding trigger: provider/model_id/currency immutable unconditionally from creation,
    // provider_task_id write-once, actual_cost non-null & immutable once billing_recorded = true
    expect(sql).toContain("protect_video_provider_jobs_binding()");
    expect(sql).toContain("provider, model_id, and currency on video_provider_jobs");
    expect(sql).toContain("immutable from creation");
    expect(sql).toContain("Task ID Immutability Protection");
    expect(sql).toContain("billing_recorded cannot be set to true while actual_cost is NULL");
    expect(sql).toContain("actual_cost on video_provider_jobs");
    expect(sql).toContain("cannot be changed or cleared after billing_recorded is true");

    // Least-privilege RLS & additive-only safety
    expect(sql).toContain("revoke all on table public.%I from public");
    expect(sql).toContain("revoke all on table public.%I from anon");
    expect(sql).toContain("revoke all on table public.%I from authenticated");
    expect(sql).toContain("grant select on table public.%I to authenticated");
    expect(sql).toContain("grant all on table public.%I to service_role");
    const executableSql = sql
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .toLowerCase();
    expect(executableSql).not.toMatch(/\bdrop\s+table\b/);
    expect(executableSql).not.toMatch(/\btruncate\b/);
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

  it("NEVER triggers automatic fallback even on official insufficient balance; switches ONLY on explicit owner selection and persists across restarts", async () => {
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

    // Job 1 hits KiosAPI 402 insufficient_balance -> MUST fail cleanly WITHOUT auto-switching to Kiosapi.id!
    await expect(
      routerBeforeRestart.submitVideoJob(
        OWNER_UUID,
        makeBaseInput({ idempotencyKey: "ep01-scene01-clip01" })
      )
    ).rejects.toMatchObject({ code: "INSUFFICIENT_BALANCE" });

    expect(mocks.calls.secondaryCreate).toHaveLength(0);
    const stateAfter402 = await routerBeforeRestart.getProviderState(OWNER_UUID);
    expect(stateAfter402.activeProvider).toBe("kiosapi");

    // Owner explicitly chooses Kiosapi.id via selectVideoProvider ($0.00 / Rp 0)
    const manualSelect = await routerBeforeRestart.selectVideoProvider(OWNER_UUID, {
      provider: "kiosapi_id",
      ownerConfirmed: true,
    });
    expect(manualSelect.selected).toBe(true);
    expect(manualSelect.billedCostUsd).toBe(0);
    expect(manualSelect.billedCostIdr).toBe(0);
    expect(manualSelect.providerState.activeProvider).toBe("kiosapi_id");

    // Simulate FULL server restart / fresh deployment instance (brand-new router with same persistent store)
    const routerAfterRestart = new VideoProviderRouter({
      store,
      primaryAdapter: mocks.primaryAdapter,
      secondaryAdapter: mocks.secondaryAdapter,
      allowPaidVideoGeneration: true,
    });

    const persistedState = await routerAfterRestart.getProviderState(OWNER_UUID);
    expect(persistedState.activeProvider).toBe("kiosapi_id");

    // Job 2 after restart runs strictly on owner-selected Kiosapi.id (NEVER auto-switches!)
    const job2 = await routerAfterRestart.submitVideoJob(
      OWNER_UUID,
      makeBaseInput({ idempotencyKey: "ep01-scene02-clip01" })
    );
    expect(job2.fallbackTriggered).toBe(false);
    expect(job2.job.provider).toBe("kiosapi_id");
    expect(job2.job.currency).toBe("IDR");
    expect(mocks.calls.primaryCreate).toHaveLength(1);
    expect(mocks.calls.secondaryCreate).toHaveLength(1);

    // Poll & download Job 2 via Kiosapi.id endpoints -> records IDR actual cost
    const polled2 = await routerAfterRestart.pollVideoJob(OWNER_UUID, job2.job.id);
    expect(polled2.providerUsed).toBe("kiosapi_id");
    expect(polled2.job.status).toBe("completed");
    expect(polled2.job.actualCost).toBe(24000);
    expect(polled2.billingRecordedNow).toBe(true);

    const downloaded2 = await routerAfterRestart.downloadVideoJob(OWNER_UUID, job2.job.id);
    expect(downloaded2.providerUsed).toBe("kiosapi_id");
    expect(mocks.calls.secondaryPoll).toEqual(["kiosapi-id-job-1"]);
    expect(mocks.calls.secondaryDownload).toEqual(["kiosapi-id-job-1"]);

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

    // 2. Owner explicitly switches to Kiosapi.id (no automatic fallback) and submits Job B
    await router.selectVideoProvider(OWNER_UUID, {
      provider: "kiosapi_id",
      ownerConfirmed: true,
    });

    const jobB = await router.submitVideoJob(
      OWNER_UUID,
      makeBaseInput({ idempotencyKey: "job-b-secondary-bound" })
    );
    expect(jobB.fallbackTriggered).toBe(false);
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

describe("Phase 3 Hardening — Strict Provider Binding, Billing Integrity, 402 Precision, Reactivation & Reconciliation (Section G)", () => {
  let store: PersistentMockVideoStore;
  let mocks: ReturnType<typeof makeMockAdapters>;

  beforeEach(() => {
    store = new PersistentMockVideoStore();
    mocks = makeMockAdapters();
  });

  it("1 & 2. locks provider, model_id, currency, user_id, and idempotency_key from row creation even when provider_task_id IS NULL (submitting & reconciling)", async () => {
    const reserved = await store.reserveJob({
      userId: OWNER_UUID,
      projectId: null,
      productionJobId: null,
      sceneId: null,
      idempotencyKey: "immutable-from-creation-001",
      provider: "kiosapi",
      modelId: "MiniMax-H3",
      currency: "USD",
      estimatedCost: 0.936,
      requestPayload: {},
    });

    expect(reserved.created).toBe(true);
    expect(reserved.job.status).toBe("submitting");
    expect(reserved.job.providerTaskId).toBeNull();

    // Attempt to mutate provider BEFORE provider_task_id is set (status = submitting)
    await expect(
      store.updateJob(OWNER_UUID, reserved.job.id, {
        provider: "kiosapi_id",
      } as unknown as UpdateVideoJobPatch)
    ).rejects.toThrow(/Job Provider Binding Protection/i);

    // Attempt to mutate model_id BEFORE provider_task_id is set
    await expect(
      store.updateJob(OWNER_UUID, reserved.job.id, {
        modelId: "minimax/h3",
      } as unknown as UpdateVideoJobPatch)
    ).rejects.toThrow(/Job Provider Binding Protection/i);

    // Attempt to mutate currency BEFORE provider_task_id is set
    await expect(
      store.updateJob(OWNER_UUID, reserved.job.id, {
        currency: "IDR",
      } as unknown as UpdateVideoJobPatch)
    ).rejects.toThrow(/Job Provider Binding Protection/i);

    // Attempt to mutate user_id or idempotency_key
    await expect(
      store.updateJob(OWNER_UUID, reserved.job.id, {
        userId: INTRUDER_UUID,
      } as unknown as UpdateVideoJobPatch)
    ).rejects.toThrow(/Ownership Protection/i);

    await expect(
      store.updateJob(OWNER_UUID, reserved.job.id, {
        idempotencyKey: "hijacked-idempotency-key",
      } as unknown as UpdateVideoJobPatch)
    ).rejects.toThrow(/Idempotency Protection/i);

    // Move to `reconciling` (provider_task_id still NULL): switching provider MUST remain impossible
    const reconciling = await store.updateJob(OWNER_UUID, reserved.job.id, {
      status: "reconciling",
      errorCode: "TIMEOUT",
    });
    expect(reconciling.status).toBe("reconciling");
    expect(reconciling.providerTaskId).toBeNull();

    await expect(
      store.updateJob(OWNER_UUID, reserved.job.id, {
        provider: "kiosapi_id",
        modelId: "minimax/h3",
        currency: "IDR",
      } as unknown as UpdateVideoJobPatch)
    ).rejects.toThrow(/Job Provider Binding Protection/i);

    // Even attempting to reserve a parallel secondary row for the SAME idempotency_key while
    // primary is in `reconciling` MUST return the existing reconciling primary row (created=false)
    const blockedSecondaryReserve = await store.reserveJob({
      userId: OWNER_UUID,
      projectId: null,
      productionJobId: null,
      sceneId: null,
      idempotencyKey: "immutable-from-creation-001",
      provider: "kiosapi_id",
      modelId: "minimax/h3",
      currency: "IDR",
      estimatedCost: 24000,
      requestPayload: {},
    });
    expect(blockedSecondaryReserve.created).toBe(false);
    expect(blockedSecondaryReserve.job.id).toBe(reserved.job.id);
    expect(blockedSecondaryReserve.job.provider).toBe("kiosapi");
    expect(blockedSecondaryReserve.job.status).toBe("reconciling");
  });

  it("3. enforces write-once provider_task_id (NULL -> valid non-empty string only; rejects overwrite, whitespace, or clear to NULL)", async () => {
    const { job } = await store.reserveJob({
      userId: OWNER_UUID,
      projectId: null,
      productionJobId: null,
      sceneId: null,
      idempotencyKey: "write-once-task-id-001",
      provider: "kiosapi",
      modelId: "MiniMax-H3",
      currency: "USD",
      estimatedCost: 0.936,
      requestPayload: {},
    });

    // Reject whitespace-only task ID
    await expect(
      store.updateJob(OWNER_UUID, job.id, { providerTaskId: "   " })
    ).rejects.toThrow(/Task ID Validation Protection/i);

    // Write once: NULL -> valid task ID succeeds
    const bound = await store.updateJob(OWNER_UUID, job.id, {
      providerTaskId: "kiosapi-task-immutable-777",
      status: "queued",
    });
    expect(bound.providerTaskId).toBe("kiosapi-task-immutable-777");

    // Reject overwriting with a different provider_task_id
    await expect(
      store.updateJob(OWNER_UUID, job.id, {
        providerTaskId: "kiosapi-task-other-999",
      })
    ).rejects.toThrow(/Task ID Immutability Protection/i);

    // Reject clearing provider_task_id back to NULL
    await expect(
      store.updateJob(OWNER_UUID, job.id, {
        providerTaskId: null,
      })
    ).rejects.toThrow(/Task ID Immutability Protection/i);

    // Confirm stored value remains untouched
    const reloaded = await store.getJobById(OWNER_UUID, job.id);
    expect(reloaded?.providerTaskId).toBe("kiosapi-task-immutable-777");
  });

  it("4 & 5. enforces billing_recorded requires non-null actual_cost, locks actual_cost after billing, and deduplicates cost_records without mixing USD/IDR", async () => {
    const { job } = await store.reserveJob({
      userId: OWNER_UUID,
      projectId: null,
      productionJobId: null,
      sceneId: null,
      idempotencyKey: "billing-integrity-001",
      provider: "kiosapi",
      modelId: "MiniMax-H3",
      currency: "USD",
      estimatedCost: 0.936,
      requestPayload: {},
    });

    // 4. Reject billing_recorded = true while actual_cost IS NULL
    await expect(
      store.updateJob(OWNER_UUID, job.id, {
        billingRecorded: true,
        actualCost: null,
      })
    ).rejects.toThrow(/billing_recorded cannot be set to true while actual_cost is NULL/i);

    // Valid completion + billing lock with non-null actual_cost
    const billed = await store.updateJob(OWNER_UUID, job.id, {
      providerTaskId: "kiosapi-billed-task-1",
      status: "completed",
      completedAt: new Date().toISOString(),
      actualCost: 0.936,
      billingRecorded: true,
    });
    expect(billed.billingRecorded).toBe(true);
    expect(billed.actualCost).toBe(0.936);

    // 5a. Reject altering actual_cost after billing_recorded = true
    await expect(
      store.updateJob(OWNER_UUID, job.id, {
        actualCost: 1.5,
      })
    ).rejects.toThrow(/actual_cost cannot be changed or cleared after billing_recorded is true/i);

    // 5b. Reject clearing actual_cost to NULL after billing_recorded = true
    await expect(
      store.updateJob(OWNER_UUID, job.id, {
        actualCost: null,
      })
    ).rejects.toThrow(/actual_cost cannot be changed or cleared after billing_recorded is true/i);

    // 5c. Reject reverting billing_recorded back to false
    await expect(
      store.updateJob(OWNER_UUID, job.id, {
        billingRecorded: false,
      })
    ).rejects.toThrow(/billing_recorded cannot be reverted to false/i);

    // 5d. Verify cost_records DB-level idempotency (replaying same job even with different key produces strictly 1 actual record)
    await store.recordCost({
      userId: OWNER_UUID,
      videoProviderJobId: job.id,
      billingIdempotencyKey: `video_job:${job.id}:actual`,
      provider: "kiosapi",
      modelId: "MiniMax-H3",
      recordType: "actual",
      currency: "USD",
      units: 1,
      unitType: "seconds",
      unitPrice: 0.936,
      totalCost: 0.936,
    });
    // Exact replay with same billingIdempotencyKey
    await store.recordCost({
      userId: OWNER_UUID,
      videoProviderJobId: job.id,
      billingIdempotencyKey: `video_job:${job.id}:actual`,
      provider: "kiosapi",
      modelId: "MiniMax-H3",
      recordType: "actual",
      currency: "USD",
      units: 1,
      unitType: "seconds",
      unitPrice: 0.936,
      totalCost: 0.936,
    });
    // Replay with DIFFERENT billingIdempotencyKey for the SAME videoProviderJobId (one-actual-per-job unique index!)
    await store.recordCost({
      userId: OWNER_UUID,
      videoProviderJobId: job.id,
      billingIdempotencyKey: `video_job:${job.id}:actual_retry_2`,
      provider: "kiosapi",
      modelId: "MiniMax-H3",
      recordType: "actual",
      currency: "USD",
      units: 1,
      unitType: "seconds",
      unitPrice: 0.936,
      totalCost: 0.936,
    });

    const actualsForJob = store.costRecords.filter(
      (c) => c.videoProviderJobId === job.id && c.recordType === "actual"
    );
    expect(actualsForJob).toHaveLength(1);
    expect(actualsForJob[0]?.currency).toBe("USD");
    expect(actualsForJob[0]?.totalCost).toBe(0.936);

    // 5e. Reject mismatched provider-currency in cost_records (kiosapi=USD, kiosapi_id=IDR)
    await expect(
      store.recordCost({
        userId: OWNER_UUID,
        videoProviderJobId: job.id,
        billingIdempotencyKey: `video_job:${job.id}:bad_currency`,
        provider: "kiosapi",
        modelId: "MiniMax-H3",
        recordType: "estimate",
        currency: "IDR",
        units: 6,
        unitType: "seconds",
        unitPrice: 4000,
        totalCost: 24000,
      })
    ).rejects.toThrow(/chk_cost_records_video_provider_currency/i);
  });

  it("6. NEVER triggers fallback on non-insufficient-balance HTTP 402 responses (payment_method_required, billing_hold, plain 402, empty 402, spend_cap_reached)", async () => {
    const nonBalance402Cases = [
      {
        label: "HTTP 402 payment_method_required",
        bodyText: JSON.stringify({
          error: {
            code: "payment_method_required",
            message: "Please verify your payment method in dashboard",
          },
        }),
        expectedCode: "PAYMENT_REQUIRED",
      },
      {
        label: "HTTP 402 billing_hold",
        bodyText: JSON.stringify({
          error: {
            code: "billing_hold",
            message: "Account invoice requires manual verification",
          },
        }),
        expectedCode: "PAYMENT_REQUIRED",
      },
      {
        label: "HTTP 402 plain text Payment Required",
        bodyText: "Payment Required",
        expectedCode: "PAYMENT_REQUIRED",
      },
      {
        label: "HTTP 402 empty body",
        bodyText: "",
        expectedCode: "PAYMENT_REQUIRED",
      },
      {
        label: "HTTP 402 spend_cap_reached",
        bodyText: JSON.stringify({
          error: {
            code: "spend_cap_reached",
            message: "Key monthly spend cap reached",
          },
        }),
        expectedCode: "SPEND_CAP_REACHED",
      },
    ];

    const router = new VideoProviderRouter({
      store,
      primaryAdapter: mocks.primaryAdapter,
      secondaryAdapter: mocks.secondaryAdapter,
      allowPaidVideoGeneration: true,
    });

    for (let i = 0; i < nonBalance402Cases.length; i += 1) {
      const tc = nonBalance402Cases[i]!;
      const err = mapHttpErrorToProviderError({
        provider: "kiosapi",
        status: 402,
        bodyText: tc.bodyText,
        endpoint: "https://kiosapi.com/v1/videos",
        modelId: "MiniMax-H3",
      });

      expect(err.code, `${tc.label} must map to ${tc.expectedCode}`).toBe(tc.expectedCode);
      expect(shouldTriggerVideoProviderFallback(err), `${tc.label} must NOT trigger fallback`).toBe(
        false
      );

      mocks.setPrimaryCreateImpl(async () => {
        throw err;
      });

      await expect(
        router.submitVideoJob(
          OWNER_UUID,
          makeBaseInput({ idempotencyKey: `non-balance-402-case-${i}-xyz` })
        )
      ).rejects.toMatchObject({ code: tc.expectedCode });

      const state = await router.getProviderState(OWNER_UUID);
      expect(state.activeProvider, `${tc.label} must preserve kiosapi primary`).toBe("kiosapi");
      expect(state.status).toBe("primary_active");
      expect(mocks.calls.secondaryCreate).toHaveLength(0);
    }
  });

  it("7. keeps immutable failed KiosAPI.com row on 402 insufficient balance WITHOUT auto-fallback, and creates fresh immutable Kiosapi.id row ONLY after owner manually switches", async () => {
    mocks.setPrimaryCreateImpl(async () => {
      throw mapHttpErrorToProviderError({
        provider: "kiosapi",
        status: 402,
        bodyText: JSON.stringify({
          error: {
            code: "insufficient_user_quota",
            message: "Saldo tidak mencukupi / insufficient balance for MiniMax-H3",
          },
        }),
        endpoint: "https://kiosapi.com/v1/videos",
        modelId: "MiniMax-H3",
      });
    });

    const router = new VideoProviderRouter({
      store,
      primaryAdapter: mocks.primaryAdapter,
      secondaryAdapter: mocks.secondaryAdapter,
      allowPaidVideoGeneration: true,
    });

    const sharedKey = "fallback-immutable-audit-001";
    await expect(
      router.submitVideoJob(
        OWNER_UUID,
        makeBaseInput({ idempotencyKey: sharedKey })
      )
    ).rejects.toMatchObject({ code: "INSUFFICIENT_BALANCE" });

    // Strictly ZERO automatic fallback: only the single failed kiosapi row exists
    expect(mocks.calls.secondaryCreate).toHaveLength(0);
    expect((await router.getProviderState(OWNER_UUID)).activeProvider).toBe("kiosapi");

    // Owner explicitly switches provider to Kiosapi.id, then retries with the same idempotencyKey
    await router.selectVideoProvider(OWNER_UUID, {
      provider: "kiosapi_id",
      ownerConfirmed: true,
    });

    const result = await router.submitVideoJob(
      OWNER_UUID,
      makeBaseInput({ idempotencyKey: sharedKey })
    );

    expect(result.fallbackTriggered).toBe(false);
    expect(result.job.provider).toBe("kiosapi_id");
    expect(result.job.modelId).toBe("minimax/h3");
    expect(result.job.currency).toBe("IDR");
    expect(result.job.providerTaskId).toBe("kiosapi-id-job-1");
    expect(result.providerState.activeProvider).toBe("kiosapi_id");

    // Verify TWO immutable rows exist for this idempotencyKey:
    //   1) Failed KiosAPI.com row (`kiosapi` / `MiniMax-H3` / `USD` / `actualCost: 0` / `providerTaskId: null`)
    //   2) Owner-selected Kiosapi.id row (`kiosapi_id` / `minimax/h3` / `IDR` / `providerTaskId: kiosapi-id-job-1`)
    const rowsForKey = Array.from(store.jobsById.values()).filter(
      (j) => j.idempotencyKey === sharedKey
    );
    expect(rowsForKey).toHaveLength(2);

    const primaryRow = rowsForKey.find((r) => r.provider === "kiosapi");
    const secondaryRow = rowsForKey.find((r) => r.provider === "kiosapi_id");
    expect(primaryRow).toBeDefined();
    expect(primaryRow?.status).toBe("failed");
    expect(primaryRow?.modelId).toBe("MiniMax-H3");
    expect(primaryRow?.currency).toBe("USD");
    expect(primaryRow?.actualCost).toBe(0);
    expect(primaryRow?.providerTaskId).toBeNull();
    expect(primaryRow?.errorCode).toBe("INSUFFICIENT_BALANCE");

    expect(secondaryRow).toBeDefined();
    expect(secondaryRow?.id).toBe(result.job.id);
    expect(secondaryRow?.modelId).toBe("minimax/h3");
    expect(secondaryRow?.currency).toBe("IDR");
    expect(secondaryRow?.providerTaskId).toBe("kiosapi-id-job-1");
  });

  it("8. refuses manual reactivation when GET /v1/models returns HTTP 200 without MiniMax-H3 OR when API key is missing ($0.00 cost, 0 createVideoTask calls)", async () => {
    await store.saveProviderState(OWNER_UUID, {
      activeProvider: "kiosapi_id",
      status: "fallback_active",
      fallbackReason: "Primary balance exhausted",
      activatedAt: new Date().toISOString(),
    });

    const router = new VideoProviderRouter({
      store,
      primaryAdapter: mocks.primaryAdapter,
      secondaryAdapter: mocks.secondaryAdapter,
      allowPaidVideoGeneration: true,
    });

    // Case A: HTTP 200 from GET /v1/models, but empty model list (default group token)
    mocks.setPrimaryVerifyResult({
      ok: true,
      provider: "kiosapi",
      baseUrl: "https://kiosapi.com/v1",
      configuredModel: "MiniMax-H3",
      configuredModelFound: false,
      totalModelsAvailable: 0,
      availableVideoModels: [],
      availableImageModels: [],
      autoGroupImageCapable: false,
      tokenGroupHint:
        "KiosAPI returned 0 models for this API key. Create a token specifically in the Video group.",
      durationMs: 28,
    });

    const resEmpty = await router.reactivatePrimaryProvider(OWNER_UUID, { ownerConfirmed: true });
    expect(resEmpty.reactivated).toBe(false);
    expect(resEmpty.failureReason).toMatch(/Video group|MiniMax-H3/i);
    expect(resEmpty.providerState.activeProvider).toBe("kiosapi_id");
    expect(resEmpty.providerState.status).toBe("fallback_active");
    expect(resEmpty.billedCostUsd).toBe(0);
    expect(resEmpty.billedCostIdr).toBe(0);

    // Case B: HTTP 200 with other video/image models, but MiniMax-H3 is NOT in availableVideoModels
    mocks.setPrimaryVerifyResult({
      ok: true,
      provider: "kiosapi",
      baseUrl: "https://kiosapi.com/v1",
      configuredModel: "MiniMax-H3",
      configuredModelFound: false,
      totalModelsAvailable: 2,
      availableVideoModels: ["wan3-preview"],
      availableImageModels: ["gpt-image-2"],
      autoGroupImageCapable: true,
      tokenGroupHint: null,
      durationMs: 31,
    });

    const resWrongModels = await router.reactivatePrimaryProvider(OWNER_UUID, {
      ownerConfirmed: true,
    });
    expect(resWrongModels.reactivated).toBe(false);
    expect(resWrongModels.failureReason).toMatch(/MiniMax-H3/i);
    expect(resWrongModels.providerState.activeProvider).toBe("kiosapi_id");
    expect(resWrongModels.providerState.status).toBe("fallback_active");
    expect(resWrongModels.billedCostUsd).toBe(0);
    expect(resWrongModels.billedCostIdr).toBe(0);

    // Case C: Missing MINIMAX_API_KEY (adapter factory throws CONFIG_ERROR)
    const missingKeyRouter = new VideoProviderRouter({
      store,
      primaryAdapter: () => {
        throw new ProviderError({
          provider: "kiosapi",
          code: "CONFIG_ERROR",
          retryable: false,
          message: "MINIMAX_API_KEY is not configured in environment variables.",
        });
      },
      secondaryAdapter: mocks.secondaryAdapter,
      allowPaidVideoGeneration: true,
    });

    const resMissingKey = await missingKeyRouter.reactivatePrimaryProvider(OWNER_UUID, {
      ownerConfirmed: true,
    });
    expect(resMissingKey.reactivated).toBe(false);
    expect(resMissingKey.failureReason).toMatch(/MINIMAX_API_KEY/i);
    expect(resMissingKey.providerState.activeProvider).toBe("kiosapi_id");
    expect(resMissingKey.billedCostUsd).toBe(0);
    expect(resMissingKey.billedCostIdr).toBe(0);

    // Strictly ZERO paid createVideoTask calls across all reactivation attempts
    expect(mocks.calls.primaryCreate).toHaveLength(0);
    expect(mocks.calls.secondaryCreate).toHaveLength(0);
  });

  it("9. timeout reconciliation blocks duplicate submission across providers and guarantees zero duplicate billing", async () => {
    const router = new VideoProviderRouter({
      store,
      primaryAdapter: mocks.primaryAdapter,
      secondaryAdapter: mocks.secondaryAdapter,
      allowPaidVideoGeneration: true,
    });

    const key = "reconcile-no-double-bill-001";
    mocks.setPrimaryCreateImpl(async () => {
      throw new ProviderError({
        provider: "kiosapi",
        code: "TIMEOUT",
        retryable: true,
        message: "Gateway timed out after POST /v1/videos was dispatched",
      });
    });

    // Initial submit times out -> enters `reconciling`, keeps primary active, ZERO secondary calls
    await expect(
      router.submitVideoJob(OWNER_UUID, makeBaseInput({ idempotencyKey: key }))
    ).rejects.toMatchObject({ code: "TIMEOUT" });

    expect(mocks.calls.primaryCreate).toHaveLength(1);
    expect(mocks.calls.secondaryCreate).toHaveLength(0);

    // Even if fallback state were later switched by another job, retrying the timed-out idempotencyKey
    // MUST return the reconciling primary job (reconciliationRequired=true) and NEVER re-submit to Kiosapi.id!
    await store.saveProviderState(OWNER_UUID, {
      activeProvider: "kiosapi_id",
      status: "fallback_active",
      fallbackReason: "Another job exhausted balance",
      activatedAt: new Date().toISOString(),
    });

    const retry = await router.submitVideoJob(OWNER_UUID, makeBaseInput({ idempotencyKey: key }));
    expect(retry.deduplicated).toBe(true);
    expect(retry.reconciliationRequired).toBe(true);
    expect(retry.job.provider).toBe("kiosapi");
    expect(retry.job.status).toBe("reconciling");
    expect(mocks.calls.primaryCreate).toHaveLength(1);
    expect(mocks.calls.secondaryCreate).toHaveLength(0);

    // Attach verified upstream task ID from reconciliation -> poll to completion -> strictly 1 actual billing record
    const attached = await router.reconcileTimedOutJob(OWNER_UUID, retry.job.id, {
      outcome: "attach_upstream_task",
      providerTaskId: "kiosapi-reconciled-task-888",
    });
    expect(attached.provider).toBe("kiosapi");
    expect(attached.providerTaskId).toBe("kiosapi-reconciled-task-888");

    const poll1 = await router.pollVideoJob(OWNER_UUID, attached.id);
    expect(poll1.providerUsed).toBe("kiosapi");
    expect(poll1.job.status).toBe("completed");
    expect(poll1.job.billingRecorded).toBe(true);
    expect(poll1.job.actualCost).toBe(0.936);
    expect(poll1.billingRecordedNow).toBe(true);

    // Subsequent poll & duplicate submit produce ZERO additional upstream calls and ZERO extra actual cost rows
    const poll2 = await router.pollVideoJob(OWNER_UUID, attached.id);
    expect(poll2.skippedUpstreamPoll).toBe(true);
    expect(poll2.billingRecordedNow).toBe(false);

    const submitAfterComplete = await router.submitVideoJob(
      OWNER_UUID,
      makeBaseInput({ idempotencyKey: key })
    );
    expect(submitAfterComplete.deduplicated).toBe(true);
    expect(submitAfterComplete.job.id).toBe(attached.id);
    expect(mocks.calls.primaryCreate).toHaveLength(1);
    expect(mocks.calls.secondaryCreate).toHaveLength(0);
    expect(mocks.calls.primaryPoll).toEqual(["kiosapi-reconciled-task-888"]);

    const actualRows = store.costRecords.filter(
      (c) => c.videoProviderJobId === attached.id && c.recordType === "actual"
    );
    expect(actualRows).toHaveLength(1);
    expect(actualRows[0]?.currency).toBe("USD");
    expect(actualRows[0]?.totalCost).toBe(0.936);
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
    apiMockState.kiosApiConfiguredModelFound = true;
    apiMockState.kiosApiAvailableVideoModels = ["MiniMax-H3"];
    apiMockState.kiosApiTokenGroupHint = null;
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

  it("returns HTTP 409 with clear failureReason on POST /reactivate when GET /v1/models returns HTTP 200 without MiniMax-H3", async () => {
    apiMockState.kiosApiVerifyOk = true;
    apiMockState.kiosApiConfiguredModelFound = false;
    apiMockState.kiosApiAvailableVideoModels = [];
    apiMockState.kiosApiTokenGroupHint =
      "Model 'MiniMax-H3' is not enabled on this KiosAPI token's group.";

    const res = await postReactivatePrimary(
      new NextRequest("http://localhost/api/video/provider-state/reactivate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ownerConfirmed: true }),
      })
    );

    expect(res.status).toBe(409);
    const body = (await res.json()) as {
      reactivated: boolean;
      failureReason: string | null;
      billedCostUsd: number;
      billedCostIdr: number;
      providerState: { activeProvider: string; status: string };
    };
    expect(body.reactivated).toBe(false);
    expect(body.failureReason).toMatch(/MiniMax-H3/i);
    expect(body.billedCostUsd).toBe(0);
    expect(body.billedCostIdr).toBe(0);
    expect(body.providerState.activeProvider).toBe("kiosapi_id");
    expect(body.providerState.status).toBe("fallback_active");
    expect(apiMockState.kiosApiCreateCalls).toBe(0);
  });
});
