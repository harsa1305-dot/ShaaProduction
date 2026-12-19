import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearDynamicCatalogCache,
  fetchDynamicProviderCatalog,
} from "@/lib/providers/catalog-service";
import {
  buildDefaultOwnerProviderSelection,
  updateOwnerProviderSelectionSchema,
  validateProviderModelPairing,
} from "@/lib/providers/owner-selection-repository";
import {
  cancelProductionRun,
  recoverProductionRun,
  type LifecycleClipSnapshot,
  type LifecycleJobSnapshot,
  type LifecycleRunSnapshot,
  type ProductionLifecycleStore,
} from "@/lib/production/run-lifecycle";
import {
  createEpisodeSchema,
  createSeriesSchema,
  updateProjectDraftSchema,
} from "@/lib/studio/draft-series-repository";
import {
  AUTOMATIC_VIDEO_FALLBACK_ENABLED,
  resolveVideoProviderLabels,
  shouldTriggerVideoProviderFallback,
  VIDEO_PROVIDER_SPECS,
} from "@/lib/video";
import { ProviderError } from "@/lib/providers/errors";
import {
  buildVerifiedBuiltInPresetsCatalog,
  createCustomVoiceEntrySchema,
  resolveCustomVoiceVerificationStatus,
} from "@/lib/voice/custom-voice-library";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const RUN_ID = "33333333-3333-4333-8333-333333333333";

function makeInMemoryLifecycleStore(seed: {
  run: LifecycleRunSnapshot;
  clips: LifecycleClipSnapshot[];
  jobs: LifecycleJobSnapshot[];
  concurrentCompleteBeforeUpdate?: boolean;
}): {
  store: ProductionLifecycleStore;
  state: {
    run: LifecycleRunSnapshot;
    clips: LifecycleClipSnapshot[];
    jobs: LifecycleJobSnapshot[];
  };
} {
  const state = {
    run: { ...seed.run, diagnostics: { ...seed.run.diagnostics } },
    clips: seed.clips.map((c) => ({ ...c })),
    jobs: seed.jobs.map((j) => ({ ...j })),
  };

  const store: ProductionLifecycleStore = {
    async getRun(ownerId, runId) {
      if (state.run.userId !== ownerId || state.run.id !== runId) return null;
      return { ...state.run, diagnostics: { ...state.run.diagnostics } };
    },
    async listClips(ownerId, runId) {
      if (state.run.userId !== ownerId || state.run.id !== runId) return [];
      return state.clips.map((c) => ({ ...c }));
    },
    async listJobs(ownerId, runId) {
      if (state.run.userId !== ownerId || state.run.id !== runId) return [];
      return state.jobs.map((j) => ({ ...j }));
    },
    async cancelNonTerminalJobs() {
      let count = 0;
      for (const j of state.jobs) {
        if (["queued", "processing", "retrying", "needs_reconciliation"].includes(j.status)) {
          j.status = "cancelled";
          j.leaseExpiresAt = null;
          count += 1;
        }
      }
      return count;
    },
    async markNonCompletedClipsCancelled() {
      let count = 0;
      for (const c of state.clips) {
        if (c.status !== "completed") {
          c.status = "failed";
          count += 1;
        }
      }
      return count;
    },
    async updateNonCompletedRun(_ownerId, _runId, patch) {
      if (seed.concurrentCompleteBeforeUpdate || state.run.status === "completed") {
        return false;
      }
      state.run.status = patch.status;
      state.run.stage = patch.stage;
      if (patch.failedClips !== undefined) state.run.failedClips = patch.failedClips;
      if (patch.reconcilingClips !== undefined) {
        state.run.reconcilingClips = patch.reconcilingClips;
      }
      state.run.errorCode = patch.errorCode;
      state.run.errorMessage = patch.errorMessage;
      state.run.diagnostics = { ...patch.diagnostics };
      return true;
    },
    async requeueRecoverableClips(_ownerId, _runId, clipIds) {
      let count = 0;
      const set = new Set(clipIds);
      for (const c of state.clips) {
        if (set.has(c.id) && c.status !== "completed") {
          c.status = "queued";
          if (!c.videoProviderJobId && !c.boundProvider) {
            c.attemptCount = 0;
          }
          count += 1;
        }
      }
      return count;
    },
    async releaseStaleWorkerLeases(_ownerId, _runId, nowIso) {
      let count = 0;
      for (const j of state.jobs) {
        if (
          ["processing", "retrying", "needs_reconciliation"].includes(j.status) &&
          j.leaseExpiresAt &&
          j.leaseExpiresAt < nowIso
        ) {
          j.status = "queued";
          j.leaseExpiresAt = null;
          count += 1;
        }
      }
      return count;
    },
  };

  return { store, state };
}

describe("Phase 19 — Unified Studio & Owner-Controlled Independent Provider Selection", () => {
  beforeEach(() => {
    vi.stubEnv("KIOS_ID_API_KEY", "test-kios-id-key");
    vi.stubEnv("MINIMAX_API_KEY", "test-minimax-key");
    vi.stubEnv("MINIMAX_MODEL", "MiniMax-H3");
    clearDynamicCatalogCache();
    vi.restoreAllMocks();
  });

  // --------------------------------------------------------------------------
  // 1. ZERO PRIMARY/BACKUP HIERARCHY & ZERO AUTOMATIC FALLBACK
  // --------------------------------------------------------------------------
  describe("1. Independent Owner-Controlled Provider Selection (Zero Auto-Fallback)", () => {
    it("enforces AUTOMATIC_VIDEO_FALLBACK_ENABLED=false and neutral owner_selectable specs", () => {
      expect(AUTOMATIC_VIDEO_FALLBACK_ENABLED).toBe(false);
      expect(VIDEO_PROVIDER_SPECS.kiosapi.role).toBe("owner_selectable");
      expect(VIDEO_PROVIDER_SPECS.kiosapi_id.role).toBe("owner_selectable");
      expect(VIDEO_PROVIDER_SPECS.kiosapi.models).toContain("MiniMax-H3");
      expect(VIDEO_PROVIDER_SPECS.kiosapi_id.models).toEqual(["minimax/h3", "minimax/h3-i2v"]);

      const balanceErr = new ProviderError({
        provider: "kiosapi",
        code: "INSUFFICIENT_BALANCE",
        httpStatus: 402,
        message: "Insufficient balance",
      });
      expect(shouldTriggerVideoProviderFallback(balanceErr)).toBe(false);

      const idLabels = resolveVideoProviderLabels(
        { activeProvider: "kiosapi", status: "primary_active" },
        "id"
      );
      expect(idLabels.autoFallbackEnabled).toBe(false);
      expect(idLabels.primaryRoleLabel).not.toMatch(/utama|primary/i);
      expect(idLabels.secondaryRoleLabel).not.toMatch(/cadangan|backup/i);
    });

    it("validates independent provider + model pairings and rejects cross-provider mismatches", () => {
      expect(() =>
        validateProviderModelPairing({
          videoProvider: "kiosapi",
          videoModel: "MiniMax-H3",
          ttsProvider: "kiosapi_id",
          ttsModel: "xai/grok-tts",
        })
      ).not.toThrow();

      expect(() =>
        validateProviderModelPairing({
          videoProvider: "kiosapi_id",
          videoModel: "minimax/h3-i2v",
          ttsProvider: "kiosapi_id",
          ttsModel: "minimax/speech-2.8-turbo",
        })
      ).not.toThrow();

      expect(() =>
        validateProviderModelPairing({
          videoProvider: "kiosapi",
          videoModel: "minimax/h3",
          ttsProvider: "kiosapi_id",
          ttsModel: "xai/grok-tts",
        })
      ).toThrow(/identity mismatch/i);

      const def = buildDefaultOwnerProviderSelection(OWNER_ID, "kiosapi");
      expect(def.autoFallbackEnabled).toBe(false);
      expect(def.primaryBackupHierarchy).toBe("none");
      expect(def.videoModel).toBe("MiniMax-H3");
      expect(def.ttsModel).toBe("xai/grok-tts");

      const parsed = updateOwnerProviderSelectionSchema.safeParse({
        videoProvider: "kiosapi_id",
        videoModel: "minimax/h3",
        ttsProvider: "kiosapi_id",
        ttsModel: "xai/grok-tts",
        ownerConfirmed: true,
      });
      expect(parsed.success).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // 2. DYNAMIC MODEL CATALOG & HONEST voice-clone-tts AUDIT
  // --------------------------------------------------------------------------
  describe("2. Dynamic Model Catalog & KiosAPI.com voice-clone-tts Investigation", () => {
    it("fetches zero-cost dynamic model catalog across KiosAPI.com & Kiosapi.id and flags voice-clone-tts honestly as unverified", async () => {
      const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://kiosapi.com/api/pricing") {
          return new Response(
            JSON.stringify({
              group_ratio: { Audio: 0.5, Video: 1 },
              data: [
                {
                  model_name: "MiniMax-H3",
                  enable_groups: ["Video"],
                  supported_endpoint_types: ["openai-video"],
                },
                {
                  model_name: "voice-clone-tts",
                  enable_groups: ["Audio"],
                  supported_endpoint_types: ["openai"],
                  billing_expr: 'tier("base", p * 1)',
                },
                {
                  model_name: "grok-tts",
                  enable_groups: ["Audio"],
                  supported_endpoint_types: ["openai"],
                  billing_expr: 'tier("base", p * 15.75 + c * 0)',
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("kiosapi.com/v1/models")) {
          return new Response(
            JSON.stringify({ data: [{ id: "MiniMax-H3", owned_by: "minimax" }] }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("api.kiosapi.id/v1/models")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "xai/grok-tts",
                  kind: "audio",
                  provider: "xAI",
                  health: "operational",
                  media: { unit: "kilochar", options: ["standard"] },
                },
                {
                  id: "minimax/h3",
                  kind: "video",
                  provider: "MiniMax",
                  health: "operational",
                  media: { unit: "second", options: ["768p", "2k"] },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("api.kiosapi.id/v1/saldo")) {
          return new Response(
            JSON.stringify({ saldo_rupiah: 398000, month_spend_rupiah: 2000 }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as unknown as typeof fetch;

      const snapshot = await fetchDynamicProviderCatalog({
        forceRefresh: true,
        fetchImpl: mockFetch,
      });

      expect(snapshot.billedCostUsd).toBe(0);
      expect(snapshot.billedCostIdr).toBe(0);
      expect(snapshot.autoFallbackEnabled).toBe(false);
      expect(snapshot.primaryBackupHierarchy).toBe("none");

      const voiceCloneModel = snapshot.models.find(
        (m) => m.provider === "kiosapi" && m.id === "voice-clone-tts"
      );
      expect(voiceCloneModel).toBeDefined();
      expect(voiceCloneModel?.modality).toBe("voice_cloning");
      expect(voiceCloneModel?.verifiedExecutionAdapter).toBe(false);
      expect(voiceCloneModel?.tokenGroups).toEqual(["Audio"]);

      expect(snapshot.voiceCloningInvestigation.foundInPublicPricingCatalog).toBe(true);
      expect(snapshot.voiceCloningInvestigation.publicDocsVerified).toBe(false);
      expect(snapshot.voiceCloningInvestigation.endpointSchemaVerified).toBe(false);
      expect(snapshot.voiceCloningInvestigation.persistentVoiceIdVerified).toBe(false);
      expect(snapshot.voiceCloningInvestigation.kiosapiIdCloningSupported).toBe(false);
      expect(snapshot.voiceCloningInvestigation.status).toBe("unverified_provider_schema");

      const grokModel = snapshot.models.find(
        (m) => m.provider === "kiosapi_id" && m.id === "xai/grok-tts"
      );
      expect(grokModel?.verifiedExecutionAdapter).toBe(true);
      expect(grokModel?.pricingSummary).toContain("500");

      // Second call hits 60s server cache with zero extra network calls
      const callCountAfterFirst = (mockFetch as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
      const cached = await fetchDynamicProviderCatalog({ fetchImpl: mockFetch });
      expect(cached.cached).toBe(true);
      expect((mockFetch as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
        callCountAfterFirst
      );
    });
  });

  // --------------------------------------------------------------------------
  // 3. SAFE PRODUCTION RUN CANCELLATION & RECOVERY + COMPLETED RUN PROTECTION
  // --------------------------------------------------------------------------
  describe("3. Production Control Center — Cancellation & Recovery", () => {
    it("cancels unfinished jobs & clips while preserving completed clips (Rp 0 / $0)", async () => {
      const { store, state } = makeInMemoryLifecycleStore({
        run: {
          id: RUN_ID,
          userId: OWNER_ID,
          projectId: PROJECT_ID,
          status: "processing",
          stage: "generating_clips",
          approvalId: "44444444-4444-4444-8444-444444444444",
          totalClips: 3,
          completedClips: 1,
          failedClips: 0,
          reconcilingClips: 0,
          completedAt: null,
          errorCode: null,
          errorMessage: null,
          diagnostics: {},
        },
        clips: [
          {
            id: "clip-1",
            status: "completed",
            storagePath: `${OWNER_ID}/clips/c1.mp4`,
            videoAssetId: "asset-1",
            videoProviderJobId: "vpj-1",
          },
          {
            id: "clip-2",
            status: "processing",
            storagePath: null,
            videoAssetId: null,
            videoProviderJobId: null,
          },
          {
            id: "clip-3",
            status: "queued",
            storagePath: null,
            videoAssetId: null,
            videoProviderJobId: null,
          },
        ],
        jobs: [
          { id: "job-1", jobType: "clip_video", status: "completed", leaseExpiresAt: null },
          {
            id: "job-2",
            jobType: "video_assembly",
            status: "queued",
            leaseExpiresAt: null,
          },
        ],
      });

      const res = await cancelProductionRun(store, OWNER_ID, {
        productionRunId: RUN_ID,
        reason: "Owner pausing episode for script edit",
        ownerConfirmed: true,
      });

      expect(res.cancelled).toBe(true);
      expect(res.billedCostUsd).toBe(0);
      expect(res.billedCostIdr).toBe(0);
      expect(res.preservedCompletedClipsCount).toBe(1);
      expect(res.cancelledClipsCount).toBe(2);
      expect(res.cancelledJobsCount).toBe(1);
      expect(state.clips[0]?.status).toBe("completed");
      expect(state.clips[1]?.status).toBe("failed");
      expect(state.jobs[0]?.status).toBe("completed");
      expect(state.jobs[1]?.status).toBe("cancelled");
      expect(state.run.errorCode).toBe("OWNER_CANCELLED");
    });

    it("STRICTLY blocks cancelling or recovering a completed production run (Completed Run Protection)", async () => {
      const { store } = makeInMemoryLifecycleStore({
        run: {
          id: RUN_ID,
          userId: OWNER_ID,
          projectId: PROJECT_ID,
          status: "completed",
          stage: "completed",
          approvalId: "44444444-4444-4444-8444-444444444444",
          totalClips: 2,
          completedClips: 2,
          failedClips: 0,
          reconcilingClips: 0,
          completedAt: "2026-12-13T10:00:00.000Z",
          errorCode: null,
          errorMessage: null,
          diagnostics: {},
        },
        clips: [],
        jobs: [],
      });

      await expect(
        cancelProductionRun(store, OWNER_ID, {
          productionRunId: RUN_ID,
          reason: "Should fail",
          ownerConfirmed: true,
        })
      ).rejects.toThrow(/Completed Run Protection/i);

      await expect(
        recoverProductionRun(store, OWNER_ID, {
          productionRunId: RUN_ID,
          action: "resume_incomplete",
        })
      ).rejects.toThrow(/Completed Run Protection/i);
    });

    it("recovers incomplete failed clips & expired worker leases without touching completed clips or triggering paid calls", async () => {
      const { store, state } = makeInMemoryLifecycleStore({
        run: {
          id: RUN_ID,
          userId: OWNER_ID,
          projectId: PROJECT_ID,
          status: "failed",
          stage: "failed",
          approvalId: "44444444-4444-4444-8444-444444444444",
          totalClips: 3,
          completedClips: 1,
          failedClips: 2,
          reconcilingClips: 0,
          completedAt: null,
          errorCode: "OWNER_CANCELLED",
          errorMessage: "Cancelled",
          diagnostics: {},
        },
        clips: [
          {
            id: "clip-1",
            status: "completed",
            storagePath: `${OWNER_ID}/clips/c1.mp4`,
            videoAssetId: "asset-1",
            videoProviderJobId: "vpj-1",
          },
          {
            id: "clip-2",
            status: "failed",
            storagePath: null,
            videoAssetId: null,
            videoProviderJobId: null,
          },
          {
            id: "clip-3",
            status: "needs_reconciliation",
            storagePath: null,
            videoAssetId: null,
            videoProviderJobId: null,
          },
        ],
        jobs: [
          {
            id: "job-stale",
            jobType: "video_assembly",
            status: "processing",
            leaseExpiresAt: "2026-12-13T00:00:00.000Z",
          },
        ],
      });

      const res = await recoverProductionRun(
        store,
        OWNER_ID,
        {
          productionRunId: RUN_ID,
          action: "resume_incomplete",
          note: "Resuming after owner switch",
        },
        "2026-12-14T00:00:00.000Z"
      );

      expect(res.recovered).toBe(true);
      expect(res.billedCostUsd).toBe(0);
      expect(res.billedCostIdr).toBe(0);
      expect(res.preservedCompletedClipsCount).toBe(1);
      expect(res.requeuedClipsCount).toBe(2);
      expect(res.releasedLeasesCount).toBe(1);
      expect(res.nextStatus).toBe("queued");
      expect(res.nextStage).toBe("approved");
      expect(state.clips[0]?.status).toBe("completed");
      expect(state.clips[1]?.status).toBe("queued");
      expect(state.clips[2]?.status).toBe("queued");
      expect(state.jobs[0]?.status).toBe("queued");
    });

    it("rescues queued unsubmitted clips stuck at attemptCount=3, clears stale halt markers, and keeps completed clips untouched", async () => {
      const { store, state } = makeInMemoryLifecycleStore({
        run: {
          id: RUN_ID,
          userId: OWNER_ID,
          projectId: PROJECT_ID,
          status: "queued",
          stage: "approved",
          approvalId: "44444444-4444-4444-8444-444444444444",
          totalClips: 3,
          completedClips: 1,
          failedClips: 0,
          reconcilingClips: 0,
          completedAt: null,
          errorCode: null,
          errorMessage: null,
          diagnostics: {
            haltReason: "Halted dispatch after 3 consecutive clip failure(s).",
            haltAction: "halted_stop_condition",
          },
        },
        clips: [
          {
            id: "clip-stuck-1",
            status: "queued",
            storagePath: null,
            videoAssetId: null,
            videoProviderJobId: null,
            boundProvider: null,
            attemptCount: 3,
          },
          {
            id: "clip-stuck-2",
            status: "failed",
            storagePath: null,
            videoAssetId: null,
            videoProviderJobId: null,
            boundProvider: null,
            attemptCount: 3,
          },
          {
            id: "clip-done-7",
            status: "completed",
            storagePath: `${OWNER_ID}/runs/${RUN_ID}/clip-007-kiosapi.mp4`,
            videoAssetId: "asset-7",
            videoProviderJobId: "vpj-7",
            boundProvider: "kiosapi",
            attemptCount: 1,
          },
        ],
        jobs: [],
      });

      const res = await recoverProductionRun(
        store,
        OWNER_ID,
        { productionRunId: RUN_ID, action: "resume_incomplete" },
        "2026-12-19T14:00:00.000Z"
      );

      expect(res.requeuedClipsCount).toBe(2);
      expect(res.preservedCompletedClipsCount).toBe(1);
      expect(state.clips[0]?.attemptCount).toBe(0);
      expect(state.clips[1]?.attemptCount).toBe(0);
      expect(state.clips[2]?.status).toBe("completed");
      expect(state.clips[2]?.attemptCount).toBe(1);
      expect(state.run.diagnostics.haltReason).toBeUndefined();
      expect(state.run.diagnostics.haltAction).toBeUndefined();
    });

    it("accepts projectId & productionRunId on owner selection updates and keeps Production Control Center synced with Stage 5/6", () => {
      const parsed = updateOwnerProviderSelectionSchema.safeParse({
        videoProvider: "kiosapi",
        videoModel: "MiniMax-H3",
        ttsProvider: "kiosapi_id",
        ttsModel: "xai/grok-tts",
        projectId: PROJECT_ID,
        productionRunId: RUN_ID,
        ownerConfirmed: true,
      });
      expect(parsed.success).toBe(true);

      const badProj = updateOwnerProviderSelectionSchema.safeParse({
        videoProvider: "kiosapi",
        projectId: "not-a-uuid",
      });
      expect(badProj.success).toBe(false);

      const roomSource = fs.readFileSync(
        path.join(process.cwd(), "src/components/ProductionRoomClient.tsx"),
        "utf8"
      );
      expect(roomSource).toContain("onSelectionApplied=");
      expect(roomSource).toContain("syncedVideoProvider={selectedVideoProvider}");
      expect(roomSource).toContain("max_attempts_reached");
    });
  });

  // --------------------------------------------------------------------------
  // 4. PERSISTENT DRAFTS, SERIES/EPISODES & CUSTOM VOICE LIBRARY VALIDATION
  // --------------------------------------------------------------------------
  describe("4. Persistent Drafts, Series/Episodes & Custom Voice Library Validation", () => {
    it("enforces TikTok <= 5 episodes cap and validates draft/episode payloads", () => {
      expect(
        createSeriesSchema.safeParse({
          title: "TikTok Mini Arc",
          platform: "tiktok",
          targetEpisodes: 6,
        }).success
      ).toBe(false);

      expect(
        createSeriesSchema.safeParse({
          title: "TikTok Mini Arc",
          platform: "tiktok",
          targetEpisodes: 5,
        }).success
      ).toBe(true);

      expect(
        updateProjectDraftSchema.safeParse({
          projectId: PROJECT_ID,
          title: "Updated Draft Title",
          draftArchived: true,
        }).success
      ).toBe(true);

      expect(
        createEpisodeSchema.safeParse({
          seriesId: PROJECT_ID,
          title: "Episode 2: After the Rain",
          targetDurationSeconds: 180,
        }).success
      ).toBe(true);
    });

    it("enforces fail-closed verification on Custom Voice Library entries (KiosAPI.com voice-clone-tts NEVER verified)", () => {
      expect(
        resolveCustomVoiceVerificationStatus({
          provider: "kiosapi",
          modelId: "voice-clone-tts",
          providerVoiceId: "hypothetical-clone-id",
          sourceType: "owner_custom_voice_id",
        })
      ).toBe("documentation_pending");

      expect(
        resolveCustomVoiceVerificationStatus({
          provider: "kiosapi_id",
          modelId: "xai/grok-tts",
          providerVoiceId: "leo",
          sourceType: "verified_preset",
        })
      ).toBe("verified");

      expect(
        resolveCustomVoiceVerificationStatus({
          provider: "kiosapi_id",
          modelId: "xai/grok-tts",
          providerVoiceId: "leo",
          sourceType: "verified_preset",
          isActive: false,
        })
      ).toBe("archived");

      const catalog = buildVerifiedBuiltInPresetsCatalog();
      expect(catalog.grokTts.map((p) => p.id)).toEqual([
        "leo",
        "ara",
        "rex",
        "eve",
        "sal",
      ]);

      expect(
        createCustomVoiceEntrySchema.safeParse({
          slug: "narrator-calm-id",
          displayName: "Narrator Calm ID",
          provider: "kiosapi_id",
          modelId: "xai/grok-tts",
          providerVoiceId: "ara",
          sourceType: "verified_preset",
          language: "id",
        }).success
      ).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // 5. OWNER-ONLY API SECURITY & SQL MIGRATION 000013 HARDENING AUDIT
  // --------------------------------------------------------------------------
  describe("5. Owner-Only Route Protection & Migration 000013 Security", () => {
    it("rejects unauthenticated requests (401) across all new Unified Studio endpoints", async () => {
      const { GET: catalogGet } = await import("@/app/api/providers/catalog/route");
      const { GET: selectionGet } = await import("@/app/api/providers/selection/route");
      const { GET: seriesGet } = await import("@/app/api/studio/series/route");
      const { GET: episodesGet } = await import("@/app/api/studio/episodes/route");
      const { GET: libraryGet } = await import("@/app/api/voice/library/route");
      const { POST: cancelPost } = await import("@/app/api/production/cancel/route");
      const { POST: recoverPost } = await import("@/app/api/production/recover/route");

      const routes = [
        () => catalogGet(new NextRequest("http://localhost/api/providers/catalog")),
        () => selectionGet(),
        () => seriesGet(),
        () => episodesGet(new NextRequest("http://localhost/api/studio/episodes")),
        () => libraryGet(new NextRequest("http://localhost/api/voice/library")),
        () =>
          cancelPost(
            new NextRequest("http://localhost/api/production/cancel", {
              method: "POST",
              body: JSON.stringify({ productionRunId: RUN_ID, ownerConfirmed: true }),
            })
          ),
        () =>
          recoverPost(
            new NextRequest("http://localhost/api/production/recover", {
              method: "POST",
              body: JSON.stringify({ productionRunId: RUN_ID }),
            })
          ),
      ];

      for (const invoke of routes) {
        const res = await invoke();
        expect([401, 503]).toContain(res.status);
      }
    });

    it("verifies SQL migration 000013 enforces RLS, zero auto-fallback CHECK, fail-closed kiosapi voice check, and security invoker search_path", () => {
      const sqlPath = path.join(
        process.cwd(),
        "supabase/migrations/20261214000013_unified_studio_controls_and_voice_library.sql"
      );
      const sql = fs.readFileSync(sqlPath, "utf8");
      expect(sql).toContain("begin;");
      expect(sql).toContain("commit;");
      expect(sql).toContain("auto_fallback_enabled = false");
      expect(sql).toContain("chk_custom_voice_library_kiosapi_fail_closed");
      expect(sql).toContain("security invoker");
      expect(sql).toContain("set search_path = ''");
      expect(sql).toContain("enable row level security");
      expect(sql).toContain("force row level security");
      expect(sql).toContain("revoke all on table public.owner_provider_preferences from public, anon, authenticated");
      expect(sql).toContain("revoke all on table public.custom_voice_library from public, anon, authenticated");
    });
  });
});
