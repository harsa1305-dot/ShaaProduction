import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { partitionCompletedRunPatch } from "@/lib/production/completed-run-guard";
import {
  ProductionOrchestrator,
  type CreateProductionRunStoreInput,
  type EnqueueProductionJobInput,
  type PersistedProductionJobRecord,
  type ProductionClipPatch,
  type ProductionRunPatch,
  type ProductionStore,
} from "@/lib/production/orchestrator";
import { SupabaseProductionStore } from "@/lib/production/production-repository";
import type {
  CharacterReferenceSummary,
  CreativeSceneInput,
  PlannedClipSpec,
  ProductionApprovalGateInput,
  ProductionApprovalRecord,
  ProductionClipRecord,
  ProductionRunRecord,
  ProductionStorageBucket,
  ProductionTimelineRecord,
  PublishingPackageRecord,
  VideoAssetRecord,
} from "@/lib/production/types";
import { SupabaseWorkerQueue } from "@/lib/worker/supabase-queue";
import type { ClaimedAssemblyJob } from "@/lib/worker/types";

const mockRequireVerifiedOwnerApi = vi.fn();
const mockLoadProductionRoomSnapshot = vi.fn();
const mockCreatePlannedRun = vi.fn();
const mockAssertServerApprovalGate = vi.fn();
const mockDispatchClips = vi.fn();
const mockRecordProviderLog = vi.fn();
const mockAdminFrom = vi.fn();

vi.mock("@/lib/supabase/owner-auth", () => ({
  requireVerifiedOwnerApi: (...args: unknown[]) => mockRequireVerifiedOwnerApi(...args),
}));

vi.mock("@/lib/providers/provider-logger", () => ({
  recordProviderLog: (...args: unknown[]) => mockRecordProviderLog(...args),
  recordCostEntry: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseAdminClient: () => ({ from: (...args: unknown[]) => mockAdminFrom(...args) }),
  createSupabaseServerClient: vi.fn(),
}));

const OWNER_ID = "00000000-0000-4000-8000-000000000001";
const PROJECT_ID = "3d8d0ff7-6e41-4fdc-ae46-7cccd2d2a3fe";
const COMPLETED_RUN_ID = "a707cea5-3dc2-49cb-9dce-acdc1adb43c5";
const COMPLETED_ASSET_ID = "42354614-b2b6-49f1-9be2-4e5d91ddaeaf";
const COMPLETED_AT = "2026-12-13T07:51:38.756+00:00";

function makeTriggerGuardedSupabaseMock(opts?: {
  initialRun?: Record<string, unknown>;
  initialJobs?: Array<Record<string, unknown>>;
  simulateConcurrentCompletionOnRunUpdate?: boolean;
  simulateUnexpectedZeroRowOnRunUpdate?: boolean;
}) {
  const runs: Array<Record<string, unknown>> = [
    opts?.initialRun ?? {
      id: COMPLETED_RUN_ID,
      user_id: OWNER_ID,
      project_id: PROJECT_ID,
      episode_id: null,
      approval_id: "00000000-0000-4000-8000-000000000050",
      parent_job_id: "00000000-0000-4000-8000-000000000060",
      idempotency_key: "prod-run:3d8d0ff7-6e41-4fdc-ae46-7cccd2d2a3fe:plan-3d8d0ff7-v1",
      title: "mitologi yunani",
      story_summary: "Story",
      status: "completed",
      stage: "completed",
      target_duration_seconds: 30,
      planned_duration_seconds: 30,
      export_resolution: "720p",
      native_resolution: "768P",
      resolution_disclosure: "768P -> 720p",
      aspect_ratio: "16:9",
      fps: 24,
      dialogue_language: "id",
      audio_mode: "minimax_h3_native",
      estimated_cost_usd: 1.5,
      estimated_cost_idr: 30000,
      actual_cost_usd: 1.5,
      actual_cost_idr: 0,
      total_clips: 5,
      completed_clips: 5,
      failed_clips: 0,
      reconciling_clips: 0,
      progress: 100,
      final_video_asset_id: COMPLETED_ASSET_ID,
      teaser_video_asset_id: null,
      subtitle_id: "b0cec9d2-94e7-4c54-bba6-a28b0ee09ed1",
      is_mock_run: false,
      diagnostics: {},
      error_code: null,
      error_message: null,
      started_at: "2026-12-13T07:24:59.823+00:00",
      completed_at: COMPLETED_AT,
      created_at: "2026-12-13T07:24:58.000+00:00",
      updated_at: "2026-12-13T07:51:40.182+00:00",
    },
  ];
  const jobs: Array<Record<string, unknown>> = opts?.initialJobs ?? [];
  const videoAssets: Array<Record<string, unknown>> = [];
  const providerLogs: Array<Record<string, unknown>> = [];
  let productionRunUpdateCount = 0;

  const tables: Record<string, Array<Record<string, unknown>>> = {
    production_runs: runs,
    production_jobs: jobs,
    video_assets: videoAssets,
    provider_logs: providerLogs,
  };

  const applyFilters = (
    rows: Array<Record<string, unknown>>,
    filters: Array<{ op: "eq" | "neq" | "is" | "in"; col: string; val: unknown }>
  ) =>
    rows.filter((row) =>
      filters.every((f) => {
        if (f.op === "eq") return row[f.col] === f.val;
        if (f.op === "neq") return row[f.col] !== f.val;
        if (f.op === "is") return row[f.col] === f.val;
        return Array.isArray(f.val) && f.val.includes(row[f.col]);
      })
    );

  // Enforces the exact BEFORE UPDATE trigger `public.protect_production_runs_integrity()`!
  const enforceProductionRunsTrigger = (
    oldRow: Record<string, unknown>,
    patch: Record<string, unknown>
  ): string | null => {
    const candidate = { ...oldRow, ...patch };
    if (oldRow.status === "completed") {
      if (candidate.status !== "completed" || candidate.completed_at !== oldRow.completed_at) {
        return "Completed Run Protection: completed production_runs row cannot revert status or alter completed_at.";
      }
      if (
        oldRow.final_video_asset_id !== null &&
        oldRow.final_video_asset_id !== undefined &&
        candidate.final_video_asset_id !== oldRow.final_video_asset_id
      ) {
        return "Completed Run Protection: completed production_runs row cannot overwrite final_video_asset_id.";
      }
    }
    return null;
  };

  let concurrentTriggeredOnce = false;

  const client = {
    from(tableName: string) {
      const filters: Array<{ op: "eq" | "neq" | "is" | "in"; col: string; val: unknown }> = [];
      let action: "select" | "insert" | "update" = "select";
      let payload: Record<string, unknown> | null = null;
      let singleMode: "none" | "single" | "maybeSingle" = "none";

      const execute = () => {
        const rows = tables[tableName] ?? [];
        if (action === "insert" && payload) {
          const inserted = { id: `row-${rows.length + 1}`, ...payload };
          rows.push(inserted);
          return { data: inserted, error: null };
        }
        if (action === "update" && payload) {
          if (tableName === "production_runs") {
            productionRunUpdateCount += 1;
            if (opts?.simulateConcurrentCompletionOnRunUpdate && !concurrentTriggeredOnce) {
              concurrentTriggeredOnce = true;
              const target = runs.find((r) => r.id === (filters.find((f) => f.col === "id")?.val ?? ""));
              if (target) {
                target.status = "completed";
                target.stage = "completed";
                target.progress = 100;
                target.completed_at = COMPLETED_AT;
                target.final_video_asset_id = COMPLETED_ASSET_ID;
              }
            }
            if (opts?.simulateUnexpectedZeroRowOnRunUpdate) {
              return { data: singleMode === "none" ? [] : null, error: null };
            }
          }

          const matched = applyFilters(rows, filters);
          if (tableName === "production_runs") {
            for (const row of matched) {
              const triggerErr = enforceProductionRunsTrigger(row, payload);
              if (triggerErr) {
                return { data: null, error: { message: triggerErr, code: "P0001" } };
              }
            }
          }
          for (const row of matched) {
            Object.assign(row, payload);
          }
          if (singleMode === "maybeSingle") {
            return { data: matched[0] ?? null, error: null };
          }
          if (singleMode === "single") {
            return matched[0]
              ? { data: matched[0], error: null }
              : { data: null, error: { message: "No row updated" } };
          }
          return { data: matched, error: null };
        }

        const matched = applyFilters(rows, filters);
        if (singleMode === "maybeSingle") {
          return { data: matched[0] ?? null, error: null };
        }
        if (singleMode === "single") {
          return matched[0]
            ? { data: matched[0], error: null }
            : { data: null, error: { message: "Not found" } };
        }
        return { data: matched, error: null };
      };

      const builder: Record<string, unknown> = {
        select() {
          if (action === "select") action = "select";
          return builder;
        },
        insert(row: Record<string, unknown>) {
          action = "insert";
          payload = row;
          return builder;
        },
        update(patch: Record<string, unknown>) {
          action = "update";
          payload = patch;
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push({ op: "eq", col, val });
          return builder;
        },
        neq(col: string, val: unknown) {
          filters.push({ op: "neq", col, val });
          return builder;
        },
        is(col: string, val: unknown) {
          filters.push({ op: "is", col, val });
          return builder;
        },
        in(col: string, val: unknown) {
          filters.push({ op: "in", col, val });
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        maybeSingle() {
          singleMode = "maybeSingle";
          return Promise.resolve(execute());
        },
        single() {
          singleMode = "single";
          return Promise.resolve(execute());
        },
        then(onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
          return Promise.resolve(execute()).then(onFulfilled, onRejected);
        },
      };
      return builder;
    },
  };

  return {
    client,
    runs,
    jobs,
    videoAssets,
    providerLogs,
    getProductionRunUpdateCount: () => productionRunUpdateCount,
  };
}

class TriggerAwareProductionStore implements ProductionStore {
  public approvals: ProductionApprovalRecord[] = [];
  public runs = new Map<string, ProductionRunRecord>();
  public clips = new Map<string, ProductionClipRecord>();
  public jobs = new Map<string, PersistedProductionJobRecord>();
  public assets = new Map<string, VideoAssetRecord>();
  public timelines = new Map<string, ProductionTimelineRecord>();
  public packages = new Map<string, PublishingPackageRecord>();
  public operationalLogs: Array<Record<string, unknown>> = [];
  public updateRunCalls = 0;

  async getLatestStage5Approval(ownerId: string, projectId: string) {
    return (
      [...this.approvals]
        .filter((a) => a.userId === ownerId && a.projectId === projectId)
        .at(-1) ?? null
    );
  }

  async saveStage5Approval(
    ownerId: string,
    input: ProductionApprovalGateInput,
    decidedAtIso: string
  ) {
    const rec: ProductionApprovalRecord = {
      id: "00000000-0000-4000-8000-000000000501",
      userId: ownerId,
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
      approvedByUserId: ownerId,
      feedbackNotes: input.feedbackNotes ?? "",
      decidedAt: decidedAtIso,
      createdAt: decidedAtIso,
      updatedAt: decidedAtIso,
    };
    this.approvals.push(rec);
    return rec;
  }

  async getRunById(ownerId: string, runId: string) {
    const r = this.runs.get(runId);
    return r && r.userId === ownerId ? { ...r } : null;
  }

  async getRunByIdempotencyKey(ownerId: string, key: string) {
    const r = [...this.runs.values()].find(
      (item) => item.userId === ownerId && item.idempotencyKey === key
    );
    return r ? { ...r } : null;
  }

  async createRunWithClips(runInput: CreateProductionRunStoreInput, clips: PlannedClipSpec[]) {
    const existing = await this.getRunByIdempotencyKey(runInput.userId, runInput.idempotencyKey);
    if (existing) {
      return {
        run: existing,
        clips: await this.listClipsForRun(runInput.userId, existing.id),
        created: false,
      };
    }
    const now = new Date().toISOString();
    const id = `run-${this.runs.size + 1}`;
    const run: ProductionRunRecord = {
      id,
      ...runInput,
      parentJobId: null,
      status: "queued",
      stage: "approved",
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
    this.runs.set(id, run);
    const createdClips: ProductionClipRecord[] = clips.map((c, idx) => {
      const clip: ProductionClipRecord = {
        id: `${id}-clip-${idx + 1}`,
        userId: runInput.userId,
        productionRunId: id,
        projectId: runInput.projectId,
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
      };
      this.clips.set(clip.id, clip);
      return { ...clip };
    });
    return { run: { ...run }, clips: createdClips, created: true };
  }

  async updateRun(ownerId: string, runId: string, patch: ProductionRunPatch) {
    this.updateRunCalls += 1;
    const cur = this.runs.get(runId);
    if (!cur || cur.userId !== ownerId) throw new Error("Run not found");
    // Strict trigger parity: NEVER allow a completed run to revert status or mutate completedAt/finalVideoAssetId
    if (cur.status === "completed") {
      if (patch.status !== undefined && patch.status !== "completed") {
        throw new Error(
          "Completed Run Protection: completed production_runs row cannot revert status or alter completed_at."
        );
      }
      if (patch.completedAt !== undefined && patch.completedAt !== cur.completedAt) {
        throw new Error(
          "Completed Run Protection: completed production_runs row cannot revert status or alter completed_at."
        );
      }
      if (
        cur.finalVideoAssetId !== null &&
        patch.finalVideoAssetId !== undefined &&
        patch.finalVideoAssetId !== cur.finalVideoAssetId
      ) {
        throw new Error(
          "Completed Run Protection: completed production_runs row cannot overwrite final_video_asset_id."
        );
      }
    }
    const next: ProductionRunRecord = {
      ...cur,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.runs.set(runId, next);
    return { ...next };
  }

  async listClipsForRun(ownerId: string, runId: string) {
    return [...this.clips.values()]
      .filter((c) => c.userId === ownerId && c.productionRunId === runId)
      .sort((a, b) => a.clipOrder - b.clipOrder)
      .map((c) => ({ ...c }));
  }

  async updateClip(ownerId: string, clipId: string, patch: ProductionClipPatch) {
    const cur = this.clips.get(clipId);
    if (!cur || cur.userId !== ownerId) throw new Error("Clip not found");
    const next = { ...cur, ...patch, updatedAt: new Date().toISOString() };
    this.clips.set(clipId, next);
    return { ...next };
  }

  async enqueueJob(input: EnqueueProductionJobInput) {
    const existing = [...this.jobs.values()].find(
      (j) => j.userId === input.userId && j.idempotencyKey === input.idempotencyKey
    );
    if (existing) return { job: { ...existing }, created: false };
    const now = new Date().toISOString();
    const rec: PersistedProductionJobRecord = {
      id: `job-${this.jobs.size + 1}`,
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
    this.jobs.set(rec.id, rec);
    return { job: { ...rec }, created: true };
  }

  async updateJob(ownerId: string, jobId: string, patch: Record<string, unknown>) {
    const cur = this.jobs.get(jobId);
    if (!cur || cur.userId !== ownerId) throw new Error("Job not found");
    const next = { ...cur, ...patch } as PersistedProductionJobRecord;
    this.jobs.set(jobId, next);
    return { ...next };
  }

  async getJobByIdempotencyKey(ownerId: string, idempotencyKey: string) {
    const hit = [...this.jobs.values()].find(
      (j) => j.userId === ownerId && j.idempotencyKey === idempotencyKey
    );
    return hit ? { ...hit } : null;
  }

  async recordOperationalLog(entry: Record<string, unknown>) {
    this.operationalLogs.push(entry);
  }

  async recordVideoAsset(asset: Omit<VideoAssetRecord, "id" | "createdAt">) {
    const rec: VideoAssetRecord = {
      ...asset,
      id: `asset-${this.assets.size + 1}`,
      createdAt: new Date().toISOString(),
    };
    this.assets.set(rec.id, rec);
    return { ...rec };
  }

  async getVideoAssetById(ownerId: string, assetId: string) {
    const hit = this.assets.get(assetId);
    return hit && hit.userId === ownerId ? { ...hit } : null;
  }

  async saveSubtitleMetadata() {
    return { id: "sub-1" };
  }

  async saveTimeline(tl: {
    userId: string;
    productionRunId: string;
    projectId: string;
    fps: number;
    totalDurationMs: number;
    tracks: ProductionTimelineRecord["tracks"];
    inspectorNotes: string;
  }) {
    const rec: ProductionTimelineRecord = {
      id: `tl-${this.timelines.size + 1}`,
      version: 1,
      updatedAt: new Date().toISOString(),
      ...tl,
    };
    this.timelines.set(tl.productionRunId, rec);
    return { ...rec };
  }

  async getTimelineByRunId(ownerId: string, runId: string) {
    const t = this.timelines.get(runId);
    return t && t.userId === ownerId ? { ...t } : null;
  }

  async savePublishingPackage(ownerId: string, pkg: PublishingPackageRecord) {
    this.packages.set(`${ownerId}:${pkg.productionRunId}`, pkg);
    return pkg;
  }
}

function makeRegistry(): CharacterReferenceSummary[] {
  return [
    {
      slug: "neoz",
      name: "Neoz",
      isOfficialMascot: true,
      officialMascotSlug: "neoz",
      identityLocked: true,
      visualSummary: "Black hair, red jacket",
      accentHex: "#E11D48",
      referenceStoragePath: `${OWNER_ID}/mascots/neoz/ref.png`,
      referenceSignedUrl: "https://example.supabase.co/storage/neoz.png",
      voiceApproved: true,
      voiceProfileId: "vp-neoz",
      providerVoiceId: "Indonesian_BossyLeader",
      voiceModelId: "minimax/speech-2.8-turbo",
      approvedSpeed: 0.94,
    },
  ];
}

function makeScenes(): CreativeSceneInput[] {
  return [
    {
      sceneId: "scene-1",
      sceneNumber: 1,
      title: "Mitologi Yunani Pembuka",
      durationSeconds: 10,
      promptVisual: "2D anime scene at Olympus marble temple",
      cameraDirection: "Slow pan",
      environmentLock: "Olympus Temple",
      continuityNotes: "Golden light",
      characterSlugs: ["neoz"],
      dialogueCues: [
        {
          id: "cue-1",
          speakerSlug: "neoz",
          speakerName: "Neoz",
          text: "Kisah para dewa dimulai.",
          language: "id",
          startSec: 0,
          endSec: 3,
          emotion: "neutral",
        },
      ],
      audioDirection: {
        mood: "dramatic",
        bgmCue: "orchestral",
        sfxCues: ["wind"],
        ambientCue: "temple wind",
        targetLufs: -14,
        nativeAudioEnabled: true,
      },
      subtitleDirection: {
        enabled: true,
        language: "id",
        secondaryLanguage: null,
        position: "bottom_safe",
        speakerStyled: true,
        notes: "",
      },
    },
  ];
}

describe("Phase 15 — Completed Production Run Protection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("1. keeps PostgreSQL trigger protect_production_runs_integrity() completely intact in migration SQL", () => {
    const sql = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "supabase",
        "migrations",
        "20261206000006_phase4_anime_production.sql"
      ),
      "utf8"
    );
    expect(sql).toContain("create or replace function public.protect_production_runs_integrity()");
    expect(sql).toContain(
      "Completed Run Protection: completed production_runs row (id=%) cannot revert status or alter completed_at."
    );
    expect(sql).toContain("create trigger trg_production_runs_protect");
    expect(sql).toContain("before update on public.production_runs");
  });

  it("2. duplicate & delayed completion callbacks in SupabaseWorkerQueue and ffmpeg-worker.mjs are idempotent and preserve completed_at & final_video_asset_id", async () => {
    const workerMod = (await import(
      pathToFileURL(path.resolve(process.cwd(), "scripts", "ffmpeg-worker.mjs")).href
    )) as {
      createSupabaseQueueAdapter: (client: unknown) => {
        completeAssemblyJob: (params: Record<string, unknown>) => Promise<{ videoAssetId: string }>;
        failAssemblyJob: (params: Record<string, unknown>) => Promise<void>;
      };
    };

    const baseJob: ClaimedAssemblyJob = {
      id: "275ca916-b783-40e4-92c1-a1d3a3b2767e",
      userId: OWNER_ID,
      projectId: PROJECT_ID,
      episodeId: null,
      productionRunId: COMPLETED_RUN_ID,
      jobType: "video_assembly",
      attemptCount: 1,
      maxAttempts: 3,
      workerId: "worker-1",
      leaseToken: "lease-1",
      leaseExpiresAt: "2026-12-13T08:00:00.000Z",
      payload: {
        runId: COMPLETED_RUN_ID,
        title: "mitologi yunani",
        clipPaths: [{ clipOrder: 1, durationSeconds: 6, bucket: "clips", path: `${OWNER_ID}/c1.mp4` }],
        subtitlePath: `${OWNER_ID}/runs/${COMPLETED_RUN_ID}/subtitles-id.ass`,
        exportResolution: "720p",
        nativeResolution: "768P",
        aspectRatio: "16:9",
        fps: 24,
        targetLufs: -14,
      },
    };

    const baseAsset = {
      storageBucket: "exports" as const,
      storagePath: `${OWNER_ID}/${PROJECT_ID}/${COMPLETED_RUN_ID}/episode-final-retry.mp4`,
      fileSizeBytes: 20_524_466,
      sha256Checksum: "b".repeat(64),
      nativeResolution: "768P" as const,
      exportResolution: "720p" as const,
      resolutionDisclosure: "768P -> 720p",
      aspectRatio: "16:9" as const,
      fps: 24,
      durationSeconds: 30,
      brandingApplied: true,
      engine: "local_ffmpeg" as const,
    };

    for (const variant of ["ts", "esm"] as const) {
      const db = makeTriggerGuardedSupabaseMock({
        initialJobs: [
          {
            id: baseJob.id,
            user_id: OWNER_ID,
            project_id: PROJECT_ID,
            production_run_id: COMPLETED_RUN_ID,
            job_type: "video_assembly",
            status: "processing",
            worker_id: "worker-1",
            lease_token: "lease-1",
          },
        ],
      });
      const queue =
        variant === "ts"
          ? new SupabaseWorkerQueue(db.client as never)
          : workerMod.createSupabaseQueueAdapter(db.client);

      mockRecordProviderLog.mockClear();
      // Late completion callback hits an ALREADY completed run with a different timestamp & asset:
      const res = await queue.completeAssemblyJob({
        job: baseJob,
        asset: baseAsset,
        completedAt: "2026-12-13T09:00:00.000Z",
      });

      // Idempotent return preserves original completed asset & timestamp without triggering SQL error!
      expect(res.videoAssetId).toBe(COMPLETED_ASSET_ID);
      expect(db.runs[0]!.status).toBe("completed");
      expect(db.runs[0]!.completed_at).toBe(COMPLETED_AT);
      expect(db.runs[0]!.final_video_asset_id).toBe(COMPLETED_ASSET_ID);
      expect(db.getProductionRunUpdateCount()).toBe(0);
      if (variant === "ts") {
        expect(mockRecordProviderLog).toHaveBeenCalledWith(
          expect.objectContaining({
            provider: "ffmpeg",
            endpoint: "worker.completeAssemblyJob",
            metadata: expect.objectContaining({
              event: "completed_run_duplicate_completion_skipped",
            }),
          })
        );
      } else {
        expect(db.providerLogs.length).toBe(1);
        expect(
          (db.providerLogs[0]!.sanitized_metadata as Record<string, unknown>).event
        ).toBe("completed_run_duplicate_completion_skipped");
      }
    }
  });

  it("3. handles mid-flight concurrent completion race & late job failure safely without mutating completed_at or status", async () => {
    const workerMod = (await import(
      pathToFileURL(path.resolve(process.cwd(), "scripts", "ffmpeg-worker.mjs")).href
    )) as {
      createSupabaseQueueAdapter: (client: unknown) => {
        completeAssemblyJob: (params: Record<string, unknown>) => Promise<{ videoAssetId: string }>;
        failAssemblyJob: (params: Record<string, unknown>) => Promise<void>;
      };
    };

    for (const variant of ["ts", "esm"] as const) {
      const db = makeTriggerGuardedSupabaseMock({
        initialRun: {
          id: COMPLETED_RUN_ID,
          user_id: OWNER_ID,
          project_id: PROJECT_ID,
          status: "processing",
          stage: "assembling",
          progress: 85,
          final_video_asset_id: null,
          teaser_video_asset_id: null,
          completed_at: null,
        },
        initialJobs: [
          {
            id: "job-race-1",
            user_id: OWNER_ID,
            project_id: PROJECT_ID,
            production_run_id: COMPLETED_RUN_ID,
            job_type: "video_assembly",
            status: "processing",
            worker_id: "worker-2",
            lease_token: "lease-2",
          },
        ],
        simulateConcurrentCompletionOnRunUpdate: true,
      });

      const queue =
        variant === "ts"
          ? new SupabaseWorkerQueue(db.client as never)
          : workerMod.createSupabaseQueueAdapter(db.client);

      mockRecordProviderLog.mockClear();
      const out = await queue.completeAssemblyJob({
        job: {
          id: "job-race-1",
          userId: OWNER_ID,
          projectId: PROJECT_ID,
          episodeId: null,
          productionRunId: COMPLETED_RUN_ID,
          jobType: "video_assembly",
          attemptCount: 1,
          maxAttempts: 3,
          workerId: "worker-2",
          leaseToken: "lease-2",
          leaseExpiresAt: "2026-12-13T08:00:00.000Z",
          payload: {
            runId: COMPLETED_RUN_ID,
            title: "mitologi yunani",
            clipPaths: [],
            subtitlePath: null,
            exportResolution: "720p",
            nativeResolution: "768P",
            aspectRatio: "16:9",
            fps: 24,
            targetLufs: -14,
          },
        },
        asset: {
          storageBucket: "exports",
          storagePath: `${OWNER_ID}/race.mp4`,
          fileSizeBytes: 1024,
          sha256Checksum: "c".repeat(64),
          nativeResolution: "768P",
          exportResolution: "720p",
          resolutionDisclosure: "768P -> 720p",
          aspectRatio: "16:9",
          fps: 24,
          durationSeconds: 30,
          brandingApplied: true,
          engine: "local_ffmpeg",
        },
        completedAt: "2026-12-13T09:10:00.000Z",
      });

      expect(out.videoAssetId).toBe(COMPLETED_ASSET_ID);
      expect(db.runs[0]!.status).toBe("completed");
      expect(db.runs[0]!.completed_at).toBe(COMPLETED_AT);
      if (variant === "ts") {
        expect(mockRecordProviderLog).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: expect.objectContaining({
              event: "completed_run_concurrent_completion_skipped",
            }),
          })
        );
      } else {
        expect(
          (db.providerLogs[0]!.sanitized_metadata as Record<string, unknown>).event
        ).toBe("completed_run_concurrent_completion_skipped");
      }

      // Late failAssemblyJob on an already completed run is also harmless & logged!
      db.jobs.push({
        id: "job-late-fail",
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        production_run_id: COMPLETED_RUN_ID,
        job_type: "video_assembly",
        status: "processing",
        worker_id: "worker-stale",
        lease_token: "lease-stale",
      });

      mockRecordProviderLog.mockClear();
      await queue.failAssemblyJob({
        job: {
          id: "job-late-fail",
          userId: OWNER_ID,
          projectId: PROJECT_ID,
          episodeId: null,
          productionRunId: COMPLETED_RUN_ID,
          jobType: "video_assembly",
          attemptCount: 3,
          maxAttempts: 3,
          workerId: "worker-stale",
          leaseToken: "lease-stale",
          leaseExpiresAt: "2026-12-13T08:00:00.000Z",
          payload: {
            runId: COMPLETED_RUN_ID,
            title: "mitologi yunani",
            clipPaths: [],
            subtitlePath: null,
            exportResolution: "720p",
            nativeResolution: "768P",
            aspectRatio: "16:9",
            fps: 24,
            targetLufs: -14,
          },
        },
        nextStatus: "failed",
        nextRetryAt: null,
        errorCode: "FFMPEG_EXIT",
        errorMessage: "Late delayed failure",
      });

      expect(db.runs[0]!.status).toBe("completed");
      expect(db.runs[0]!.completed_at).toBe(COMPLETED_AT);
      if (variant === "ts") {
        expect(mockRecordProviderLog).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: expect.objectContaining({
              event: "completed_run_late_failure_skipped",
            }),
          })
        );
      } else {
        expect(db.providerLogs.length).toBe(2);
        expect(
          (db.providerLogs[1]!.sanitized_metadata as Record<string, unknown>).event
        ).toBe("completed_run_late_failure_skipped");
      }
    }
  });

  it("4. never silently treats an unexpected 0-row update or trigger error as success", async () => {
    const dbZeroRow = makeTriggerGuardedSupabaseMock({
      initialRun: {
        id: COMPLETED_RUN_ID,
        user_id: OWNER_ID,
        project_id: PROJECT_ID,
        status: "processing",
        stage: "assembling",
        progress: 85,
        final_video_asset_id: null,
        teaser_video_asset_id: null,
        completed_at: null,
      },
      initialJobs: [
        {
          id: "job-zero-1",
          user_id: OWNER_ID,
          project_id: PROJECT_ID,
          production_run_id: COMPLETED_RUN_ID,
          job_type: "video_assembly",
          status: "processing",
          worker_id: "worker-1",
          lease_token: "lease-1",
        },
      ],
      simulateUnexpectedZeroRowOnRunUpdate: true,
    });

    const queue = new SupabaseWorkerQueue(dbZeroRow.client as never);
    await expect(
      queue.completeAssemblyJob({
        job: {
          id: "job-zero-1",
          userId: OWNER_ID,
          projectId: PROJECT_ID,
          episodeId: null,
          productionRunId: COMPLETED_RUN_ID,
          jobType: "video_assembly",
          attemptCount: 1,
          maxAttempts: 3,
          workerId: "worker-1",
          leaseToken: "lease-1",
          leaseExpiresAt: "2026-12-13T08:00:00.000Z",
          payload: {
            runId: COMPLETED_RUN_ID,
            title: "mitologi yunani",
            clipPaths: [],
            subtitlePath: null,
            exportResolution: "720p",
            nativeResolution: "768P",
            aspectRatio: "16:9",
            fps: 24,
            targetLufs: -14,
          },
        },
        asset: {
          storageBucket: "exports",
          storagePath: `${OWNER_ID}/zero.mp4`,
          fileSizeBytes: 1024,
          sha256Checksum: "d".repeat(64),
          nativeResolution: "768P",
          exportResolution: "720p",
          resolutionDisclosure: "768P -> 720p",
          aspectRatio: "16:9",
          fps: 24,
          durationSeconds: 30,
          brandingApplied: true,
          engine: "local_ffmpeg",
        },
        completedAt: "2026-12-13T09:00:00.000Z",
      })
    ).rejects.toThrow(/matched 0 rows/i);

    // SupabaseProductionStore.updateRun with zero rows on a non-completed run MUST also throw:
    mockAdminFrom.mockImplementation((table: string) => dbZeroRow.client.from(table));
    const repoStore = new SupabaseProductionStore();
    await expect(
      repoStore.updateRun(OWNER_ID, COMPLETED_RUN_ID, { progress: 90 })
    ).rejects.toThrow(/Conditional update matched 0 rows/i);
  });

  it("5. SupabaseProductionStore.updateRun skips conflicting mutations on completed runs, logs to provider_logs, and allows safe teaser attachment", async () => {
    const db = makeTriggerGuardedSupabaseMock();
    mockAdminFrom.mockImplementation((table: string) => db.client.from(table));
    const store = new SupabaseProductionStore();

    // Conflicting late status/completedAt/finalVideoAssetId update is skipped & logged cleanly
    const lateResult = await store.updateRun(OWNER_ID, COMPLETED_RUN_ID, {
      status: "processing",
      stage: "assembling",
      progress: 80,
      completedAt: null,
      finalVideoAssetId: null,
    });
    expect(lateResult.status).toBe("completed");
    expect(lateResult.completedAt).toBe(COMPLETED_AT);
    expect(lateResult.finalVideoAssetId).toBe(COMPLETED_ASSET_ID);
    expect(db.getProductionRunUpdateCount()).toBe(0);
    expect(mockRecordProviderLog).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "supabase",
        endpoint: "production_runs.updateRun",
        metadata: expect.objectContaining({
          event: "completed_run_late_update_skipped",
          productionRunId: COMPLETED_RUN_ID,
        }),
      })
    );

    // Safe non-conflicting teaser attachment succeeds cleanly under SQL trigger parity!
    const teaserAttached = await store.updateRun(OWNER_ID, COMPLETED_RUN_ID, {
      teaserVideoAssetId: "99999999-9999-4999-8999-999999999999",
    });
    expect(teaserAttached.status).toBe("completed");
    expect(teaserAttached.completedAt).toBe(COMPLETED_AT);
    expect(teaserAttached.finalVideoAssetId).toBe(COMPLETED_ASSET_ID);
    expect(teaserAttached.teaserVideoAssetId).toBe("99999999-9999-4999-8999-999999999999");

    // Partition helper check
    const part = partitionCompletedRunPatch(lateResult, {
      status: "failed",
      completedAt: null,
      teaserVideoAssetId: "teaser-2",
      diagnostics: { note: "bad" },
    });
    expect(part.attemptedConflictingMutation).toBe(true);
    expect(part.skippedFields).toEqual(
      expect.arrayContaining(["status", "completedAt", "diagnostics"])
    );
    expect(part.safePatch).toEqual({ teaserVideoAssetId: "teaser-2" });
  });

  it("6. ProductionOrchestrator blocks retry/dispatch and harmlessly ignores stale polling/assembly on completed runs", async () => {
    const store = new TriggerAwareProductionStore();
    const pollSpy = vi.fn();
    const submitSpy = vi.fn();
    const storageUploadSpy = vi.fn(async ({ bucket, path: p, contentType }: { bucket: ProductionStorageBucket; path: string; contentType: string }) => ({
      bucket,
      path: p,
      contentType,
      byteLength: 120,
      sha256Checksum: "e".repeat(64),
    }));

    const orchestrator = new ProductionOrchestrator({
      store,
      allowPaidVideoGeneration: true,
      allowPaidVoiceGeneration: false,
      videoRouter: {
        getProviderState: vi.fn(),
        submitVideoJob: submitSpy,
        pollVideoJob: pollSpy,
        downloadVideoJob: vi.fn(),
      },
      storage: {
        upload: storageUploadSpy,
        exists: vi.fn().mockResolvedValue(true),
        createSignedUrl: vi.fn(),
        download: vi.fn(),
      },
    });

    await orchestrator.recordStage5Approval(OWNER_ID, {
      projectId: PROJECT_ID,
      creativeApproved: true,
      characterDesignApproved: true,
      voiceAssignmentApproved: true,
      productionPlanApproved: true,
      costEstimateApproved: true,
      estimatedCostUsd: 1.5,
      estimatedCostIdr: 30000,
      feedbackNotes: "Approved",
    });

    // Normal processing run executes & transitions cleanly to completed
    const planned = await orchestrator.createPlannedRun(OWNER_ID, {
      projectId: PROJECT_ID,
      runKey: "phase15-normal",
      title: "Mitologi Yunani",
      storySummary: "Normal run",
      targetDurationSeconds: 10,
      exportResolution: "720p",
      generationResolution: "768P",
      aspectRatio: "16:9",
      dialogueLanguage: "id",
      audioMode: "minimax_h3_native",
      scenes: makeScenes(),
      isMockRun: true,
    });

    const clip = planned.clips[0]!;
    await store.updateClip(OWNER_ID, clip.id, {
      status: "completed",
      storagePath: `${OWNER_ID}/clips/c1.mp4`,
      videoAssetId: "asset-clip-1",
    });
    const prep = await orchestrator.prepareSubtitlesAndEnqueueAssembly(OWNER_ID, planned.run.id);
    expect(prep.run.status).toBe("processing");
    expect(prep.run.stage).toBe("assembling");

    // Simulate worker marking the run completed (terminal state)
    await store.updateRun(OWNER_ID, planned.run.id, {
      status: "completed",
      stage: "completed",
      progress: 100,
      finalVideoAssetId: COMPLETED_ASSET_ID,
      completedAt: COMPLETED_AT,
    });
    await store.updateJob(OWNER_ID, prep.assemblyJob.id, {
      status: "completed",
      progress: 100,
      completedAt: COMPLETED_AT,
    });

    const updatesBeforeStaleOps = store.updateRunCalls;

    // A) Stale batch poll is harmless, ZERO upstream calls, ZERO updateRun calls, readyForAssembly=false
    const stalePoll = await orchestrator.pollInFlightClips(OWNER_ID, planned.run.id);
    expect(stalePoll.polled).toBe(0);
    expect(stalePoll.readyForAssembly).toBe(false);
    expect(pollSpy).not.toHaveBeenCalled();

    // B) Stale single-clip poll is harmless and preserves completed state
    const singlePoll = await orchestrator.pollAndArchiveClip(OWNER_ID, planned.run.id, clip.id);
    expect(singlePoll.run.status).toBe("completed");
    expect(singlePoll.run.completedAt).toBe(COMPLETED_AT);
    expect(pollSpy).not.toHaveBeenCalled();

    // C) Duplicate prepareSubtitlesAndEnqueueAssembly returns idempotently without mutating run
    storageUploadSpy.mockClear();
    const dupAsm = await orchestrator.prepareSubtitlesAndEnqueueAssembly(OWNER_ID, planned.run.id);
    expect(dupAsm.created).toBe(false);
    expect(dupAsm.run.status).toBe("completed");
    expect(dupAsm.assemblyJob.id).toBe(prep.assemblyJob.id);
    expect(storageUploadSpy).not.toHaveBeenCalled();

    // D) Retry or dispatch on a completed run is blocked cleanly with guidance to create a new run
    await expect(
      orchestrator.dispatchClips(OWNER_ID, planned.run.id, {
        characterRegistry: makeRegistry(),
        onlyFailed: true,
      })
    ).rejects.toThrow(/already completed and immutable/i);

    await expect(
      orchestrator.dispatchClips(OWNER_ID, planned.run.id, {
        characterRegistry: makeRegistry(),
        onlyFailed: false,
      })
    ).rejects.toThrow(/already completed and immutable/i);

    expect(submitSpy).not.toHaveBeenCalled();
    expect(store.updateRunCalls).toBe(updatesBeforeStaleOps);
    expect(
      store.operationalLogs.some((l) => l.endpoint === "orchestrator.completed_run_dispatch_blocked")
    ).toBe(true);
    expect(
      store.operationalLogs.some(
        (l) => l.endpoint === "orchestrator.completed_run_late_assemble_ignored"
      )
    ).toBe(true);
  });

  it("8. concurrent mid-flight completion during pollAndArchiveClip or prepareSubtitlesAndEnqueueAssembly never reverts completed status", async () => {
    const store = new TriggerAwareProductionStore();
    let completeRunDuringSubtitleUpload = false;
    const downloadSpy = vi.fn().mockResolvedValue({
      providerUsed: "kiosapi" as const,
      bytes: new Uint8Array([1, 2, 3, 4]),
      contentType: "video/mp4",
    });

    const orchestrator = new ProductionOrchestrator({
      store,
      allowPaidVideoGeneration: true,
      allowPaidVoiceGeneration: false,
      videoRouter: {
        getProviderState: vi.fn(),
        submitVideoJob: vi.fn(),
        pollVideoJob: vi.fn().mockResolvedValue({
          providerUsed: "kiosapi",
          job: {
            providerJobId: "ext-job-1",
            status: "completed",
            actualCost: 0.3,
            estimatedCost: 0.3,
          },
        }),
        downloadVideoJob: downloadSpy,
      },
      storage: {
        upload: async ({ bucket, path: p, contentType, bytes }) => {
          if (bucket === "subtitles" && completeRunDuringSubtitleUpload) {
            // Simulate worker completing the run mid-flight while subtitle upload runs!
            const active = [...store.runs.values()][0]!;
            await store.updateRun(OWNER_ID, active.id, {
              status: "completed",
              stage: "completed",
              progress: 100,
              finalVideoAssetId: COMPLETED_ASSET_ID,
              completedAt: COMPLETED_AT,
            });
          }
          return {
            bucket,
            path: p,
            contentType,
            byteLength: bytes.byteLength,
            sha256Checksum: "f".repeat(64),
          };
        },
        exists: vi.fn().mockResolvedValue(true),
        createSignedUrl: vi.fn(),
        download: vi.fn(),
      },
    });

    await orchestrator.recordStage5Approval(OWNER_ID, {
      projectId: PROJECT_ID,
      creativeApproved: true,
      characterDesignApproved: true,
      voiceAssignmentApproved: true,
      productionPlanApproved: true,
      costEstimateApproved: true,
      estimatedCostUsd: 0.5,
      estimatedCostIdr: 10000,
      feedbackNotes: "Race test",
    });

    const planned = await orchestrator.createPlannedRun(OWNER_ID, {
      projectId: PROJECT_ID,
      runKey: "phase15-midflight-race",
      title: "Mid-Flight Race",
      storySummary: "Test concurrent completion during poll & assemble",
      targetDurationSeconds: 10,
      exportResolution: "720p",
      generationResolution: "768P",
      aspectRatio: "16:9",
      dialogueLanguage: "id",
      audioMode: "minimax_h3_native",
      scenes: makeScenes(),
      isMockRun: true,
    });

    const clip = planned.clips[0]!;
    await store.updateClip(OWNER_ID, clip.id, {
      status: "processing",
      boundProvider: "kiosapi",
      videoProviderJobId: "ext-job-1",
    });

    // Mid-flight completion during download in pollAndArchiveClip:
    downloadSpy.mockImplementationOnce(async () => {
      await store.updateRun(OWNER_ID, planned.run.id, {
        status: "completed",
        stage: "completed",
        progress: 100,
        finalVideoAssetId: COMPLETED_ASSET_ID,
        completedAt: COMPLETED_AT,
      });
      return {
        providerUsed: "kiosapi" as const,
        bytes: new Uint8Array([1, 2, 3, 4]),
        contentType: "video/mp4",
      };
    });

    const pollOut = await orchestrator.pollAndArchiveClip(OWNER_ID, planned.run.id, clip.id);
    expect(pollOut.run.status).toBe("completed");
    expect(pollOut.run.completedAt).toBe(COMPLETED_AT);
    expect(
      store.operationalLogs.some(
        (l) => l.endpoint === "orchestrator.completed_run_late_poll_rollup_skipped"
      )
    ).toBe(true);

    // Mid-flight completion during prepareSubtitlesAndEnqueueAssembly on a second processing run:
    const planned2 = await orchestrator.createPlannedRun(OWNER_ID, {
      projectId: PROJECT_ID,
      runKey: "phase15-midflight-race-2",
      title: "Mid-Flight Race 2",
      storySummary: "Test concurrent completion during subtitle upload",
      targetDurationSeconds: 10,
      exportResolution: "720p",
      generationResolution: "768P",
      aspectRatio: "16:9",
      dialogueLanguage: "id",
      audioMode: "minimax_h3_native",
      scenes: makeScenes(),
      isMockRun: true,
    });
    const clip2 = planned2.clips[0]!;
    await store.updateClip(OWNER_ID, clip2.id, {
      status: "completed",
      storagePath: `${OWNER_ID}/clips/c2.mp4`,
      videoAssetId: "asset-c2",
    });
    completeRunDuringSubtitleUpload = true;
    const origRun1 = store.runs.get(planned.run.id)!;
    // Update the target run specifically inside upload spy by removing run1 temporarily? Easier: complete planned2 explicitly via mock swap:
    void origRun1;
    const targetRun2 = store.runs.get(planned2.run.id)!;
    targetRun2.status = "processing";
    // Override storage.upload only once for planned2 test via a second orchestrator instance:
    const orch2 = new ProductionOrchestrator({
      store,
      allowPaidVideoGeneration: true,
      allowPaidVoiceGeneration: false,
      videoRouter: {
        getProviderState: vi.fn(),
        submitVideoJob: vi.fn(),
        pollVideoJob: vi.fn(),
        downloadVideoJob: downloadSpy,
      },
      storage: {
        upload: async ({ bucket, path: p, contentType, bytes }) => {
          if (bucket === "subtitles") {
            await store.updateRun(OWNER_ID, planned2.run.id, {
              status: "completed",
              stage: "completed",
              progress: 100,
              finalVideoAssetId: COMPLETED_ASSET_ID,
              completedAt: COMPLETED_AT,
            });
          }
          return {
            bucket,
            path: p,
            contentType,
            byteLength: bytes.byteLength,
            sha256Checksum: "f".repeat(64),
          };
        },
        exists: vi.fn().mockResolvedValue(true),
        createSignedUrl: vi.fn(),
        download: vi.fn(),
      },
    });
    const asmOut = await orch2.prepareSubtitlesAndEnqueueAssembly(OWNER_ID, planned2.run.id, {
      includeSubtitles: true,
    });
    expect(asmOut.run.status).toBe("completed");
    expect(asmOut.run.completedAt).toBe(COMPLETED_AT);
    expect(
      store.operationalLogs.some(
        (l) => l.endpoint === "orchestrator.completed_run_concurrent_assemble_skipped"
      )
    ).toBe(true);
  });

  it("7. POST /api/production/start allocates a brand-new runKey when planning after an already-completed activeRun", async () => {
    vi.doMock("@/lib/production/production-repository", async (importOriginal) => {
      const actual = (await importOriginal()) as Record<string, unknown>;
      return {
        ...actual,
        loadProductionRoomSnapshot: (...args: unknown[]) =>
          mockLoadProductionRoomSnapshot(...args),
        createServerProductionOrchestrator: () => ({
          createPlannedRun: (...args: unknown[]) => mockCreatePlannedRun(...args),
          assertServerApprovalGate: (...args: unknown[]) => mockAssertServerApprovalGate(...args),
          dispatchClips: (...args: unknown[]) => mockDispatchClips(...args),
        }),
      };
    });

    vi.resetModules();
    const { POST } = await import("@/app/api/production/start/route");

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
        targetDurationSeconds: 30,
        targetResolution: "720p",
        generationResolution: "768P",
        aspectRatio: "16:9",
        dialogueLanguage: "id",
        informationalSelection: null,
      },
      scenes: makeScenes(),
      characters: makeRegistry(),
      activeRun: {
        id: COMPLETED_RUN_ID,
        idempotencyKey: `plan-${PROJECT_ID.slice(0, 8)}-v1`,
        status: "completed",
        completedAt: COMPLETED_AT,
        finalVideoAssetId: COMPLETED_ASSET_ID,
      },
    });
    mockCreatePlannedRun.mockImplementation(async (_ownerId: string, input: { runKey: string }) => ({
      run: { id: "new-run-id-v2", idempotencyKey: input.runKey, status: "queued" },
      clips: [],
      timeline: null,
      created: true,
    }));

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
    const callArg = mockCreatePlannedRun.mock.calls[0]![1] as { runKey: string };
    expect(callArg.runKey).toMatch(/^plan-3d8d0ff7-v2-[a-z0-9]+$/);
    expect(callArg.runKey).not.toBe(`plan-${PROJECT_ID.slice(0, 8)}-v1`);
  });

  it("8. POST /api/production/start blocks accidental duplicate paid dispatch_live on an already-completed project unless confirmDuplicatePaidRun=true", async () => {
    const prevPaid = process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION;
    const prevKey = process.env.MINIMAX_API_KEY;
    process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION = "true";
    process.env.MINIMAX_API_KEY = "test-minimax-key";

    try {
      vi.doMock("@/lib/production/production-repository", async (importOriginal) => {
        const actual = (await importOriginal()) as Record<string, unknown>;
        return {
          ...actual,
          loadProductionRoomSnapshot: (...args: unknown[]) =>
            mockLoadProductionRoomSnapshot(...args),
          createServerProductionOrchestrator: () => ({
            createPlannedRun: (...args: unknown[]) => mockCreatePlannedRun(...args),
            assertServerApprovalGate: (...args: unknown[]) => mockAssertServerApprovalGate(...args),
            dispatchClips: (...args: unknown[]) => mockDispatchClips(...args),
          }),
        };
      });

      vi.resetModules();
      const { POST } = await import("@/app/api/production/start/route");

      mockRequireVerifiedOwnerApi.mockResolvedValue({
        ok: true,
        ownerId: OWNER_ID,
        email: "owner@shaaproduction.local",
      });
      mockAssertServerApprovalGate.mockResolvedValue({ id: "appr-1" });
      mockDispatchClips.mockClear();
      mockDispatchClips.mockResolvedValue({ run: { id: "new-run-v2" }, outcomes: [] });
      mockLoadProductionRoomSnapshot.mockResolvedValue({
        project: {
          id: PROJECT_ID,
          title: "mitologi yunani",
          storySummary: "Ringkasan",
          targetDurationSeconds: 30,
          targetResolution: "720p",
          generationResolution: "768P",
          aspectRatio: "16:9",
          dialogueLanguage: "id",
          informationalSelection: null,
        },
        scenes: makeScenes(),
        characters: makeRegistry(),
        clips: [],
        activeRun: {
          id: COMPLETED_RUN_ID,
          idempotencyKey: `plan-${PROJECT_ID.slice(0, 8)}-v1`,
          status: "completed",
          completedAt: COMPLETED_AT,
          finalVideoAssetId: COMPLETED_ASSET_ID,
        },
      });

      // Without explicit confirmDuplicatePaidRun=true -> HTTP 409 & ZERO dispatchClips calls!
      const blocked = await POST(
        new NextRequest("http://localhost/api/production/start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: PROJECT_ID,
            productionRunId: "55555555-5555-4555-8555-555555555555",
            mode: "dispatch_live",
            audioMode: "minimax_h3_native",
            videoProvider: "kiosapi",
            videoModel: "MiniMax-H3",
          }),
        })
      );
      expect(blocked.status).toBe(409);
      const blockedBody = (await blocked.json()) as { code?: string };
      expect(blockedBody.code).toBe("PROJECT_ALREADY_COMPLETED");
      expect(mockDispatchClips).not.toHaveBeenCalled();

      // With explicit confirmDuplicatePaidRun=true -> allowed intentionally
      const allowed = await POST(
        new NextRequest("http://localhost/api/production/start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: PROJECT_ID,
            productionRunId: "55555555-5555-4555-8555-555555555555",
            mode: "dispatch_live",
            audioMode: "minimax_h3_native",
            videoProvider: "kiosapi",
            videoModel: "MiniMax-H3",
            confirmDuplicatePaidRun: true,
          }),
        })
      );
      expect(allowed.status).toBe(200);
      expect(mockDispatchClips).toHaveBeenCalledTimes(1);

      const fsMod = await import("node:fs");
      const pathMod = await import("node:path");
      const roomSrc = fsMod.readFileSync(
        pathMod.join(process.cwd(), "src/components/ProductionRoomClient.tsx"),
        "utf8"
      );
      expect(roomSrc).toContain('if (initialSnapshot.activeRun?.status === "completed") return "player"');
      expect(roomSrc).toContain("confirmDuplicatePaidRun: true");
      expect(roomSrc).toContain("confirmRegenerateCompletedRun");
    } finally {
      if (prevPaid === undefined) delete process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION;
      else process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION = prevPaid;
      if (prevKey === undefined) delete process.env.MINIMAX_API_KEY;
      else process.env.MINIMAX_API_KEY = prevKey;
    }
  });
});
