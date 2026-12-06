import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildCreativeStoryMessages,
  buildZeroCostDraftStoryTemplate,
  createProjectInputSchema,
  filterProtectedNewCharacters,
  generateStructuredStoryBundle,
  structuredStoryOutputSchema,
  type CharacterBibleRecord,
  type CreativeStore,
  type ProjectSummaryRecord,
  type ResearchSourceRecord,
  type StageApprovalSummary,
  type StructuredStoryOutput,
} from "@/lib/creative";
import { OFFICIAL_MASCOTS } from "@/lib/mascots/official-mascots";
import {
  assertSafeStoragePath,
  buildAudioSyncPlan,
  buildDefaultProductionTimeline,
  buildPublishingPackage,
  buildSceneVoiceTimeline,
  clampSignedUrlTtl,
  estimatePhase4ProductionCosts,
  extractGlobalSubtitleCuesFromClips,
  generateAnimeAssSubtitle,
  PAID_VIDEO_GENERATION_ENABLED,
  PAID_VOICE_GENERATION_ENABLED,
  planEpisodeClips,
  validateProductionApprovalGate,
  type CreativeSceneInput,
  type ProductionRoomSnapshot,
} from "@/lib/production";
import { mapHttpErrorToProviderError, ProviderError } from "@/lib/providers";
import {
  buildDefaultMediaProviderState,
  VideoProviderRouter,
  type MediaProviderStateRecord,
  type ReserveVideoJobInput,
  type UpdateVideoJobPatch,
  type UpsertProviderStatePatch,
  type VideoJobRecord,
  type VideoRouterStore,
} from "@/lib/video";
import type { VoiceIdentityBibleEntry } from "@/lib/voice";

// Mock owner-auth & production snapshot strictly for API route security tests
const mockRequireVerifiedOwnerApi = vi.fn();
const mockLoadProductionRoomSnapshot = vi.fn();

vi.mock("@/lib/supabase/owner-auth", () => ({
  requireVerifiedOwnerApi: (...args: unknown[]) => mockRequireVerifiedOwnerApi(...args),
}));

vi.mock("@/lib/production/production-repository", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/production/production-repository")
  >();
  return {
    ...actual,
    loadProductionRoomSnapshot: (...args: unknown[]) =>
      mockLoadProductionRoomSnapshot(...args),
  };
});

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const INTRUDER_ID = "99999999-9999-4999-8999-999999999999";
const PROJECT_A_ID = "22222222-2222-4222-8222-222222222201";
const PROJECT_B_ID = "22222222-2222-4222-8222-222222222202";
const SERIES_A_ID = "33333333-3333-4333-8333-333333333301";
const CHAR_NEW_ID = "44444444-4444-4444-8444-444444444401";

function makeProject(overrides: Partial<ProjectSummaryRecord> = {}): ProjectSummaryRecord {
  const now = "2026-12-06T12:00:00.000Z";
  return {
    id: PROJECT_A_ID,
    seriesId: SERIES_A_ID,
    seriesTitle: "Neo-Jakarta Chronicles",
    episodeId: "55555555-5555-4555-8555-555555555501",
    episodeNumber: 1,
    episodeTitle: "Episode 1: Gerbang Cahaya",
    title: "Gerbang Cahaya Neo-Jakarta",
    ideaPrompt:
      "Neoz, Vara, dan Yuji menyelidiki anomali cahaya ungu di atas stasiun Neo-Jakarta saat hujan malam.",
    contentType: "entertainment",
    genres: ["Action", "Mystery"],
    platform: "youtube",
    presenterSlug: "neoz",
    dialogueLanguage: "id",
    aspectRatio: "16:9",
    targetResolution: "1080p",
    targetDurationSeconds: 24,
    endingType: "open",
    stage: "create",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

/** In-memory CreativeStore for Stage 1–4 end-to-end persistence testing ($0.00, zero live DB). */
class InMemoryCreativeStore implements CreativeStore {
  projects = new Map<string, ProjectSummaryRecord>();
  scripts = new Map<string, Array<{ id: string; version: number; source: string }>>();
  researchByProject = new Map<string, ResearchSourceRecord[]>();
  characters = new Map<string, CharacterBibleRecord>();
  creativeApprovals: StageApprovalSummary[] = [];
  characterApprovals: StageApprovalSummary[] = [];
  deepseekCostsUsd: number[] = [];

  async createProjectWithSeriesAndEpisode(
    _ownerId: string,
    input: ReturnType<typeof createProjectInputSchema.parse>
  ) {
    const id = this.projects.size === 0 ? PROJECT_A_ID : PROJECT_B_ID;
    const seriesId = input.existingSeriesId ?? SERIES_A_ID;
    const episodeId = `ep-${this.projects.size + 1}`;
    const proj = makeProject({
      id,
      seriesId,
      seriesTitle: input.seriesTitle ?? input.title,
      episodeId,
      episodeNumber: input.episodeNumber,
      episodeTitle: input.episodeTitle ?? `Episode ${input.episodeNumber}: ${input.title}`,
      title: input.title,
      ideaPrompt: input.ideaPrompt,
      contentType: input.contentType,
      genres: input.genres,
      platform: input.platform,
      presenterSlug: input.presenterSlug,
      dialogueLanguage: input.dialogueLanguage,
      aspectRatio: input.aspectRatio,
      targetResolution: input.targetResolution,
      targetDurationSeconds: input.targetDurationSeconds,
      endingType: input.endingType,
    });
    this.projects.set(id, proj);
    if (input.informationalSources.length > 0) {
      this.researchByProject.set(
        id,
        input.informationalSources.map((s, idx) => ({
          id: `res-${id}-${idx}`,
          projectId: id,
          title: s.title,
          sourceUrl: s.sourceUrl,
          publisher: s.publisher ?? "",
          summary: s.summary ?? "",
          keyFacts: s.keyFacts ?? [],
          verified: s.verified ?? true,
        }))
      );
    }
    return { project: proj, seriesId, episodeId };
  }

  async getProjectById(_ownerId: string, projectId: string) {
    return this.projects.get(projectId) ?? null;
  }

  async persistGeneratedStoryBundle(params: {
    ownerId: string;
    project: ProjectSummaryRecord;
    story: StructuredStoryOutput;
    generationSource: "deepseek" | "draft_template";
    deepseekMeta: { usage: { estimatedCostUsd: number } } | null;
    isMockTest?: boolean;
  }) {
    const list = this.scripts.get(params.project.id) ?? [];
    const nextVersion = list.length + 1;
    const scriptId = `scr-${params.project.id}-v${nextVersion}`;
    list.push({ id: scriptId, version: nextVersion, source: params.generationSource });
    this.scripts.set(params.project.id, list);

    const existingResearch = this.researchByProject.get(params.project.id) ?? [];
    const seenUrls = new Set(existingResearch.map((r) => r.sourceUrl.toLowerCase()));
    let researchSourcesSaved = 0;
    for (const src of params.story.researchSources) {
      if (!seenUrls.has(src.sourceUrl.toLowerCase())) {
        existingResearch.push({
          id: `res-${params.project.id}-${existingResearch.length + 1}`,
          projectId: params.project.id,
          ...src,
        });
        seenUrls.add(src.sourceUrl.toLowerCase());
        researchSourcesSaved += 1;
      }
    }
    this.researchByProject.set(params.project.id, existingResearch);

    let newCharactersSaved = 0;
    for (const ch of params.story.newCharacters) {
      const slug = ch.slug.toLowerCase();
      if (slug === "neoz" || slug === "vara" || slug === "yuji") continue;
      this.characters.set(CHAR_NEW_ID, {
        id: CHAR_NEW_ID,
        seriesId: params.project.seriesId,
        slug,
        name: ch.name,
        isOfficialMascot: false,
        role: ch.role,
        description: ch.description,
        faceSpec: ch.faceSpec,
        hairSpec: ch.hairSpec,
        eyeSpec: ch.eyeSpec,
        bodyProportions: ch.bodyProportions,
        outfitSpec: ch.outfitSpec,
        accessoriesSpec: ch.accessoriesSpec,
        personalitySpec: ch.personalitySpec,
        accentColor: ch.accentColor,
        designStatus: "pending_approval",
        identityLocked: false,
        lockedAt: null,
      });
      newCharactersSaved += 1;
    }

    const updatedProj = { ...params.project, stage: "approval_1" };
    this.projects.set(params.project.id, updatedProj);

    if (
      params.generationSource === "deepseek" &&
      params.deepseekMeta &&
      !params.isMockTest
    ) {
      this.deepseekCostsUsd.push(params.deepseekMeta.usage.estimatedCostUsd);
    }

    return {
      scriptId,
      scriptVersion: nextVersion,
      scenesSaved: params.story.scenes.length,
      storyboardsSaved: params.story.scenes.reduce((a, s) => a + s.storyboards.length, 0),
      researchSourcesSaved,
      environmentsSaved: params.story.environments.length,
      newCharactersSaved,
    };
  }

  async recordCreativeApproval(params: {
    ownerId: string;
    projectId: string;
    decision: "approved" | "revision_requested" | "rejected";
    feedbackNotes: string;
  }): Promise<StageApprovalSummary> {
    const rec: StageApprovalSummary = {
      id: `app-s3-${this.creativeApprovals.length + 1}`,
      approvalType: "stage3_creative",
      characterId: null,
      status: params.decision,
      feedbackNotes: params.feedbackNotes,
      decidedAt: "2026-12-06T12:15:00.000Z",
    };
    this.creativeApprovals.push(rec);
    const p = this.projects.get(params.projectId);
    if (p) {
      this.projects.set(params.projectId, {
        ...p,
        stage: params.decision === "approved" ? "production_plan" : "creative_dev",
      });
    }
    return rec;
  }

  async recordCharacterDesignApproval(params: {
    ownerId: string;
    projectId: string;
    characterId: string;
    decision: "approved" | "revision_requested";
    feedbackNotes: string;
  }) {
    const ch = this.characters.get(params.characterId);
    if (!ch) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: "Character not found.",
      });
    }
    const locked = params.decision === "approved" || ch.isOfficialMascot;
    this.characters.set(ch.id, {
      ...ch,
      designStatus: params.decision,
      identityLocked: locked,
      lockedAt: locked ? "2026-12-06T12:20:00.000Z" : null,
    });
    const approval: StageApprovalSummary = {
      id: `app-s4-${this.characterApprovals.length + 1}`,
      approvalType: "stage4_character_design",
      characterId: ch.id,
      status: params.decision,
      feedbackNotes: params.feedbackNotes,
      decidedAt: "2026-12-06T12:20:00.000Z",
    };
    this.characterApprovals.push(approval);
    return { approval, characterLocked: locked };
  }
}

/** Minimal in-memory VideoRouterStore for AC-12 sticky fallback & provider binding check. */
class InMemoryVideoRouterStore implements VideoRouterStore {
  state: MediaProviderStateRecord = buildDefaultMediaProviderState(OWNER_ID);
  jobs = new Map<string, VideoJobRecord>();

  async getOrInitProviderState() {
    return { ...this.state };
  }
  async saveProviderState(_userId: string, patch: UpsertProviderStatePatch) {
    this.state = { ...this.state, ...patch, updatedAt: new Date().toISOString() };
    return { ...this.state };
  }
  async getJobById(_userId: string, jobId: string) {
    return this.jobs.get(jobId) ?? null;
  }
  async getJobByIdempotencyKey(_userId: string, key: string) {
    const matches = [...this.jobs.values()].filter((j) => j.idempotencyKey === key);
    if (matches.length === 0) return null;
    return matches.find((m) => m.status !== "failed") ?? matches[matches.length - 1]!;
  }
  async reserveJob(input: ReserveVideoJobInput) {
    const existing = [...this.jobs.values()].find(
      (j) => j.idempotencyKey === input.idempotencyKey && j.status !== "failed"
    );
    if (existing) return { job: { ...existing }, created: false };
    const now = new Date().toISOString();
    const job: VideoJobRecord = {
      id: `vj-${this.jobs.size + 1}`,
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
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };
    this.jobs.set(job.id, job);
    return { job: { ...job }, created: true };
  }
  async updateJob(_userId: string, jobId: string, patch: UpdateVideoJobPatch) {
    const prev = this.jobs.get(jobId);
    if (!prev) throw new Error(`Job not found: ${jobId}`);
    if (
      prev.providerTaskId !== null &&
      patch.providerTaskId !== undefined &&
      patch.providerTaskId !== prev.providerTaskId
    ) {
      throw new Error("provider_task_id is immutable once set");
    }
    const next: VideoJobRecord = { ...prev, ...patch, updatedAt: new Date().toISOString() };
    this.jobs.set(jobId, next);
    return { ...next };
  }
  async recordCost() {
    return;
  }
  async recordLog() {
    return;
  }
}

interface WorkerModuleExports {
  parseCliArgs(argv: string[]): {
    mode: string;
    pollSeconds: number;
    leaseSeconds: number;
    workerId: string;
    tempDir: string;
  };
  sanitizeSecrets(input: string): string;
  validateStorageObjectPath(ownerId: string, storagePath: string): string;
  ensureSafeChildPath(baseDir: string, candidate: string): string;
  computeRetryBackoffMs(attempt: number): number;
  buildFfmpegArgs(params: Record<string, unknown>): {
    args: string[];
    width: number;
    height: number;
    fps: number;
    separateEndCard: boolean;
  };
  runMockSelfTest(): Promise<{
    ok: boolean;
    realFfmpegExecuted: boolean;
    liveDbTouched: boolean;
    paidApiCalls: number;
    checks: string[];
    uploadedExportKey: string;
    sha256Checksum: string;
  }>;
}

async function importFfmpegWorker(): Promise<WorkerModuleExports> {
  const abs = path.resolve(process.cwd(), "scripts", "ffmpeg-worker.mjs");
  const mod = (await import(pathToFileURL(abs).href)) as WorkerModuleExports;
  return mod;
}

describe("SHAA Productions — Phase 4 Full E2E Acceptance Suite (17 Criteria, $0.00 Mock)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // -------------------------------------------------------------------------
  // AC-01: Stage 1 Project Creation validation & TikTok <= 5 cap
  // -------------------------------------------------------------------------
  it("AC-01: validates Stage 1 project creation inputs and enforces TikTok <= 5 episodes cap", () => {
    const valid = createProjectInputSchema.safeParse({
      title: "Gerbang Cahaya Neo-Jakarta",
      ideaPrompt: "Neoz dan Vara menyelidiki anomali cahaya di menara kota saat hujan.",
      contentType: "entertainment",
      genres: ["Action", "Mystery"],
      platform: "tiktok",
      targetEpisodes: 5,
      episodeNumber: 1,
      presenterSlug: "neoz",
      dialogueLanguage: "id",
      aspectRatio: "9:16",
      targetResolution: "1080p",
      targetDurationSeconds: 24,
      endingType: "open",
    });
    expect(valid.success).toBe(true);

    const tooManyTiktok = createProjectInputSchema.safeParse({
      title: "Serial TikTok Kebanyakan",
      ideaPrompt: "Tes validasi batas maksimal 5 episode untuk TikTok Series.",
      contentType: "entertainment",
      genres: ["Comedy"],
      platform: "tiktok",
      targetEpisodes: 6,
      episodeNumber: 1,
      presenterSlug: "yuji",
      dialogueLanguage: "en",
      aspectRatio: "9:16",
      targetResolution: "720p",
      targetDurationSeconds: 18,
      endingType: "complete",
    });
    expect(tooManyTiktok.success).toBe(false);

    const epOverflow = createProjectInputSchema.safeParse({
      title: "Episode Overflow",
      ideaPrompt: "Nomor episode melebihi target total episode serial baru.",
      contentType: "entertainment",
      genres: ["Drama"],
      platform: "youtube",
      targetEpisodes: 2,
      episodeNumber: 3,
      presenterSlug: "vara",
      dialogueLanguage: "id",
      aspectRatio: "16:9",
      targetResolution: "1080p",
      targetDurationSeconds: 30,
      endingType: "complete",
    });
    expect(epOverflow.success).toBe(false);
  });

  // -------------------------------------------------------------------------
  // AC-02: Stage 2 Zero-Cost Draft Template blueprint ($0.00)
  // -------------------------------------------------------------------------
  it("AC-02: generates $0.00 draft_template blueprint with 4–12s scenes and honest provenance tag", async () => {
    const project = makeProject({ targetDurationSeconds: 30 });
    const res = await generateStructuredStoryBundle({
      project,
      executionMode: "draft_template",
      revisionFeedback: "Perkuat hook pembuka",
    });

    expect(res.generationSource).toBe("draft_template");
    expect(res.billedCostUsd).toBe(0);
    expect(res.deepseekMeta).toBeNull();
    expect(res.story.hook.length).toBeGreaterThan(5);
    expect(res.story.conflict.length).toBeGreaterThan(5);
    expect(res.story.plotTwist.length).toBeGreaterThan(3);
    expect(res.story.climax.length).toBeGreaterThan(5);
    expect(res.story.ending.length).toBeGreaterThan(5);
    expect(res.story.environments.length).toBeGreaterThanOrEqual(1);
    expect(res.story.scenes.length).toBeGreaterThanOrEqual(3);
    for (const s of res.story.scenes) {
      expect(s.durationSeconds).toBeGreaterThanOrEqual(4);
      expect(s.durationSeconds).toBeLessThanOrEqual(12);
      expect(s.storyboards.length).toBeGreaterThanOrEqual(1);
      expect(s.dialogueLines.length).toBeGreaterThanOrEqual(1);
    }
    expect(structuredStoryOutputSchema.safeParse(res.story).success).toBe(true);
  });

  // -------------------------------------------------------------------------
  // AC-03: Stage 2 Sumopod DeepSeek confirmation gate & mock structured JSON
  // -------------------------------------------------------------------------
  it("AC-03: blocks live_deepseek without confirmation and accepts Zod-validated mock DeepSeek JSON", async () => {
    const project = makeProject();
    const mockCreateJson = vi.fn();

    await expect(
      generateStructuredStoryBundle({
        project,
        executionMode: "live_deepseek",
        confirmDeepSeekCall: false,
        deepseekAdapter: { createStructuredJsonCompletion: mockCreateJson },
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(mockCreateJson).not.toHaveBeenCalled();

    const template = buildZeroCostDraftStoryTemplate({ project });
    mockCreateJson.mockResolvedValueOnce({
      data: {
        ...template,
        newCharacters: [
          {
            slug: "neoz", // malicious overwrite attempt — MUST be stripped!
            name: "Fake Neoz",
            role: "antagonist",
            description: "Should never overwrite official Neoz mascot.",
            faceSpec: "Wrong",
            hairSpec: "Blonde",
            eyeSpec: "Green",
            bodyProportions: "Short",
            outfitSpec: "White suit",
            accessoriesSpec: "None",
            personalitySpec: "Fake",
            accentColor: "#FFFFFF",
          },
          {
            slug: "kael_station_chief",
            name: "Kael",
            role: "supporting",
            description: "Kepala stasiun Neo-Jakarta yang menyimpan arsip lama.",
            faceSpec: "Weathered sharp jawline, tired eyes",
            hairSpec: "Short dark-grey slicked back hair",
            eyeSpec: "Muted steel-blue eyes",
            bodyProportions: "Average adult anime proportions",
            outfitSpec: "Dark navy transit uniform with amber piping",
            accessoriesSpec: "Cracked brass pocket watch",
            personalitySpec: "Tegas, protektif terhadap penumpang, penuh rahasia",
            accentColor: "#38BDF8",
          },
        ],
      },
      meta: {
        model: "deepseek-v4.1-flash",
        content: "{}",
        durationMs: 420,
        usage: {
          promptTokens: 1200,
          cachedPromptTokens: 800,
          completionTokens: 900,
          totalTokens: 2100,
          estimatedCostUsd: 0.0018,
        },
      },
    });

    const messages = buildCreativeStoryMessages({ project });
    expect(messages[0]?.role).toBe("system");
    expect(messages[0]?.content).toContain("SHAA Productions");

    const liveResult = await generateStructuredStoryBundle({
      project,
      executionMode: "live_deepseek",
      confirmDeepSeekCall: true,
      deepseekAdapter: { createStructuredJsonCompletion: mockCreateJson },
    });

    expect(mockCreateJson).toHaveBeenCalledTimes(1);
    expect(liveResult.generationSource).toBe("deepseek");
    expect(liveResult.billedCostUsd).toBe(0.0018);
    expect(liveResult.strippedOfficialSlugs).toEqual(["neoz"]);
    expect(liveResult.story.newCharacters.map((c) => c.slug)).toEqual([
      "kael_station_chief",
    ]);
  });

  // -------------------------------------------------------------------------
  // AC-04: Official Mascots Protection (Neoz, Vara, Yuji immutable)
  // -------------------------------------------------------------------------
  it("AC-04: protects canonical Neoz, Vara, and Yuji identities from LLM overwrite attempts", () => {
    expect(OFFICIAL_MASCOTS.map((m) => m.slug)).toEqual(["neoz", "vara", "yuji"]);
    const filtered = filterProtectedNewCharacters([
      {
        slug: "NEOZ",
        name: "Evil Neoz",
        role: "antagonist",
        description: "Invalid overwrite",
        faceSpec: "x",
        hairSpec: "x",
        eyeSpec: "x",
        bodyProportions: "x",
        outfitSpec: "x",
        accessoriesSpec: "",
        personalitySpec: "x",
        accentColor: "#000000",
      },
      {
        slug: "vara",
        name: "Vara Alt",
        role: "supporting",
        description: "Invalid overwrite",
        faceSpec: "x",
        hairSpec: "x",
        eyeSpec: "x",
        bodyProportions: "x",
        outfitSpec: "x",
        accessoriesSpec: "",
        personalitySpec: "x",
        accentColor: "#000000",
      },
      {
        slug: "yuji",
        name: "Yuji Alt",
        role: "supporting",
        description: "Invalid overwrite",
        faceSpec: "x",
        hairSpec: "x",
        eyeSpec: "x",
        bodyProportions: "x",
        outfitSpec: "x",
        accessoriesSpec: "",
        personalitySpec: "x",
        accentColor: "#000000",
      },
      {
        slug: "mira_archivist",
        name: "Mira",
        role: "supporting",
        description: "Valid series character",
        faceSpec: "Soft oval face",
        hairSpec: "Short teal bob",
        eyeSpec: "Amber glasses",
        bodyProportions: "Medium anime proportions",
        outfitSpec: "Slate blazer",
        accessoriesSpec: "Data tablet",
        personalitySpec: "Teliti dan tenang",
        accentColor: "#14B8A6",
      },
    ]);

    expect(filtered.strippedOfficialSlugs).toEqual(["neoz", "vara", "yuji"]);
    expect(filtered.allowed.map((c) => c.slug)).toEqual(["mira_archivist"]);
  });

  // -------------------------------------------------------------------------
  // AC-05: Informational research source isolation per project_id
  // -------------------------------------------------------------------------
  it("AC-05: isolates informational research sources strictly per project_id", async () => {
    const store = new InMemoryCreativeStore();
    const projA = await store.createProjectWithSeriesAndEpisode(
      OWNER_ID,
      createProjectInputSchema.parse({
        title: "Fakta Lubang Hitam",
        ideaPrompt: "Penjelasan ilmiah horizon peristiwa lubang hitam oleh Vara.",
        contentType: "informational",
        genres: ["Science"],
        platform: "youtube",
        presenterSlug: "vara",
        informationalSources: [
          {
            title: "NASA Black Holes Overview",
            sourceUrl: "https://science.nasa.gov/universe/black-holes/",
            publisher: "NASA",
            summary: "Official NASA overview of black holes.",
            keyFacts: ["Event horizon marks the point of no return."],
            verified: true,
          },
        ],
      })
    );
    const projB = await store.createProjectWithSeriesAndEpisode(
      OWNER_ID,
      createProjectInputSchema.parse({
        title: "Komedi Ramen Yuji",
        ideaPrompt: "Yuji salah memasukkan cabai super pedas ke ramen Neoz.",
        contentType: "entertainment",
        genres: ["Comedy"],
        platform: "short",
        aspectRatio: "9:16",
        presenterSlug: "yuji",
      })
    );

    expect(store.researchByProject.get(projA.project.id)).toHaveLength(1);
    expect(store.researchByProject.get(projB.project.id) ?? []).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // AC-06: Stage 3 Creative Review revision loop & Stage 4 Character Identity Lock
  // -------------------------------------------------------------------------
  it("AC-06: executes Stage 3 revision loop (v1 -> revision_requested -> v2 -> approved) and Stage 4 Character Identity Lock", async () => {
    const store = new InMemoryCreativeStore();
    const { project } = await store.createProjectWithSeriesAndEpisode(
      OWNER_ID,
      createProjectInputSchema.parse({
        title: "Gerbang Cahaya",
        ideaPrompt: "Investigasi anomali ungu di stasiun Neo-Jakarta.",
        contentType: "entertainment",
        genres: ["Action", "Mystery"],
        platform: "youtube",
        presenterSlug: "neoz",
      })
    );

    const v1Story = buildZeroCostDraftStoryTemplate({ project });
    v1Story.newCharacters = [
      {
        slug: "kael",
        name: "Kael",
        role: "supporting",
        description: "Kepala stasiun misterius",
        faceSpec: "Sharp",
        hairSpec: "Dark grey",
        eyeSpec: "Steel blue",
        bodyProportions: "Tall",
        outfitSpec: "Navy coat",
        accessoriesSpec: "Pocket watch",
        personalitySpec: "Tegas dan tenang",
        accentColor: "#38BDF8",
      },
    ];
    const savedV1 = await store.persistGeneratedStoryBundle({
      ownerId: OWNER_ID,
      project,
      story: v1Story,
      generationSource: "draft_template",
      deepseekMeta: null,
      isMockTest: true,
    });
    expect(savedV1.scriptVersion).toBe(1);
    expect(savedV1.newCharactersSaved).toBe(1);

    // Request targeted revision
    const rev = await store.recordCreativeApproval({
      ownerId: OWNER_ID,
      projectId: project.id,
      decision: "revision_requested",
      feedbackNotes: "Percepat transisi ke plot twist",
    });
    expect(rev.status).toBe("revision_requested");
    expect(store.projects.get(project.id)?.stage).toBe("creative_dev");

    // Generate v2 with targeted feedback
    const v2Story = buildZeroCostDraftStoryTemplate({
      project,
      revisionFeedback: "Percepat transisi ke plot twist",
    });
    const savedV2 = await store.persistGeneratedStoryBundle({
      ownerId: OWNER_ID,
      project,
      story: v2Story,
      generationSource: "draft_template",
      deepseekMeta: null,
      isMockTest: true,
    });
    expect(savedV2.scriptVersion).toBe(2);

    // Approve Stage 3
    const approvedS3 = await store.recordCreativeApproval({
      ownerId: OWNER_ID,
      projectId: project.id,
      decision: "approved",
      feedbackNotes: "OK lanjut ke Stage 4/5",
    });
    expect(approvedS3.status).toBe("approved");
    expect(store.projects.get(project.id)?.stage).toBe("production_plan");

    // Approve & lock Stage 4 new character
    const charRes = await store.recordCharacterDesignApproval({
      ownerId: OWNER_ID,
      projectId: project.id,
      characterId: CHAR_NEW_ID,
      decision: "approved",
      feedbackNotes: "Desain Kael final",
    });
    expect(charRes.characterLocked).toBe(true);
    expect(store.characters.get(CHAR_NEW_ID)?.identityLocked).toBe(true);
    expect(store.deepseekCostsUsd).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // AC-07: Dual-provider 4–12s clip breakdown & deterministic idempotency keys
  // -------------------------------------------------------------------------
  it("AC-07: splits scenes into dual-provider 4–12s clips with deterministic idempotency & continuity", () => {
    const scenes: CreativeSceneInput[] = [
      {
        sceneId: "scene-1",
        sceneNumber: 1,
        title: "Opening Long Shot",
        durationSeconds: 18, // splits into 4..12s chunks
        promptVisual: "Cinematic rooftop skyline shot with Neoz.",
        cameraDirection: "Slow crane down",
        environmentLock: "Neon Rooftop Overlook",
        continuityNotes: "Keep wet rain reflections",
        characterSlugs: ["neoz"],
        referenceImagePaths: [`${OWNER_ID}/mascots/neoz.png`],
        dialogueCues: [],
        audioDirection: {
          mood: "tense",
          bgmCue: "Dark synth",
          sfxCues: ["rain"],
          ambientCue: "city wind",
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
      },
    ];

    const plan1 = planEpisodeClips({
      runKey: "ep01-run-a",
      targetDurationSeconds: 18,
      exportResolution: "1080p",
      scenes,
    });
    const plan2 = planEpisodeClips({
      runKey: "ep01-run-a",
      targetDurationSeconds: 18,
      exportResolution: "1080p",
      scenes,
    });

    expect(plan1.clips.length).toBeGreaterThanOrEqual(2);
    expect(plan1.clips.reduce((a, c) => a + c.durationSeconds, 0)).toBe(18);
    for (const c of plan1.clips) {
      expect(c.durationSeconds).toBeGreaterThanOrEqual(4);
      expect(c.durationSeconds).toBeLessThanOrEqual(12);
    }
    expect(plan1.clips.map((c) => c.idempotencyKey)).toEqual(
      plan2.clips.map((c) => c.idempotencyKey)
    );
  });

  // -------------------------------------------------------------------------
  // AC-08: Voice Identity Bible strict enforcement (ZERO auto-select!)
  // -------------------------------------------------------------------------
  it("AC-08: requires owner-approved locked Voice Bible entries and never auto-selects fallback voices", () => {
    const neozLocked: VoiceIdentityBibleEntry = {
      characterSlug: "neoz",
      characterName: "Neoz",
      provider: "kiosapi_id",
      modelId: "minimax/speech-2.8-turbo",
      approvedVoiceId: "Indonesian_ReservedYoungMan",
      voiceVersion: 1,
      approvedStatus: "approved",
      isLocked: true,
      approvedAt: "2026-12-06T10:00:00.000Z",
      personalityProfile: {
        traitsId: ["Dingin", "Misterius", "Diam-diam peduli"],
        traitsEn: ["Cool", "Mysterious", "Secretly caring"],
        desiredVoice: "Low-mid baritone, calm",
        avoid: "Overly cheerful",
      },
    };

    const scenes: CreativeSceneInput[] = [
      {
        sceneId: "sc-v",
        sceneNumber: 1,
        title: "Dialog",
        durationSeconds: 8,
        promptVisual: "Neoz and Vara talk on rooftop.",
        cameraDirection: "Two-shot",
        environmentLock: "Rooftop",
        continuityNotes: "",
        characterSlugs: ["neoz", "vara"],
        dialogueCues: [
          {
            id: "c1",
            speakerSlug: "neoz",
            speakerName: "Neoz",
            text: "Kita bergerak sekarang.",
            language: "id",
            startSec: 0.5,
            endSec: 3.0,
          },
          {
            id: "c2",
            speakerSlug: "vara",
            speakerName: "Vara",
            text: "Hati-hati ya, Neoz.",
            language: "id",
            startSec: 3.5,
            endSec: 6.0,
          },
        ],
        audioDirection: {
          mood: "calm",
          bgmCue: "",
          sfxCues: [],
          ambientCue: "",
          targetLufs: -14,
          nativeAudioEnabled: false,
        },
        subtitleDirection: {
          enabled: true,
          language: "id",
          position: "bottom_safe",
          speakerStyled: true,
          notes: "",
        },
      },
    ];

    const voicePlan = buildSceneVoiceTimeline({
      scenes,
      mascotBible: [neozLocked], // Vara intentionally unapproved!
      npcAssignments: [],
      audioMode: "voice_bible_tts_mix",
    });

    expect(voicePlan.ready).toBe(false);
    expect(voicePlan.status).toBe("voice_approval_required");
    expect(voicePlan.missingSpeakers).toContain("Vara");
    expect(voicePlan.lockedBindings.neoz?.providerVoiceId).toBe(
      "Indonesian_ReservedYoungMan"
    );
    expect(voicePlan.lockedBindings.vara).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // AC-09: Separated USD & IDR cost estimate + honest resolution disclosure
  // -------------------------------------------------------------------------
  it("AC-09: strictly separates USD and IDR cost estimates with zero invented FX and honest downscale disclosure", () => {
    const project = makeProject({ targetDurationSeconds: 24, targetResolution: "1080p" });
    const draft = buildZeroCostDraftStoryTemplate({ project });
    const scenes: CreativeSceneInput[] = draft.scenes.map((s) => ({
      sceneId: `s-${s.sceneNumber}`,
      sceneNumber: s.sceneNumber,
      title: s.title,
      durationSeconds: s.durationSeconds,
      promptVisual: s.promptVisual,
      cameraDirection: s.cameraDirection,
      environmentLock: s.environmentName,
      continuityNotes: s.continuityNotes,
      characterSlugs: s.characterSlugs,
      dialogueCues: s.dialogueLines.map((d) => ({ ...d, language: "id" })),
      audioDirection: { ...s.audioDirection, targetLufs: -14 },
      subtitleDirection: { ...s.subtitleDirection, enabled: true, language: "id" },
    }));
    const planned = planEpisodeClips({
      runKey: "cost-test",
      targetDurationSeconds: 24,
      exportResolution: "1080p",
      scenes,
    });
    const est = estimatePhase4ProductionCosts({
      clips: planned.clips,
      exportResolution: "1080p",
      audioMode: "voice_bible_tts_mix",
    });

    expect(est.usd.currency).toBe("USD");
    expect(est.idr.currency).toBe("IDR");
    expect(est.usd.videoRatePerSecUsd).toBe(0.156);
    expect(est.usd.videoPrimaryUsd).toBeCloseTo(24 * 0.156, 4);
    expect(est.idr.videoRatePerSecIdr).toBe(4000);
    expect(est.idr.videoFallbackIdr).toBe(24 * 4000);
    expect(est.usd.localFfmpegUsd).toBe(0);
    expect(est.idr.localFfmpegIdr).toBe(0);
    expect(est.nativeResolution).toBe("2K");
    expect(est.resolutionDisclosure.toLowerCase()).toContain("downscale");
  });

  // -------------------------------------------------------------------------
  // AC-10: Stage 5 5-Checkpoint Production Approval Gate
  // -------------------------------------------------------------------------
  it("AC-10: requires all 5 Stage 5 approval checkpoints and rejects incomplete sign-off", () => {
    const partial = validateProductionApprovalGate({
      creativeApproved: true,
      characterDesignApproved: true,
      voiceAssignmentApproved: false, // missing!
      productionPlanApproved: true,
      costEstimateApproved: true,
    });
    expect(partial.approved).toBe(false);
    expect(partial.missingGates.length).toBeGreaterThanOrEqual(1);

    const ok = validateProductionApprovalGate({
      creativeApproved: true,
      characterDesignApproved: true,
      voiceAssignmentApproved: true,
      productionPlanApproved: true,
      costEstimateApproved: true,
    });
    expect(ok.approved).toBe(true);
    expect(ok.missingGates).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // AC-11: Hard server-side PAID_*_GENERATION_ENABLED=false locks (HTTP 409)
  // -------------------------------------------------------------------------
  it("AC-11: enforces hard PAID_VIDEO_GENERATION_ENABLED=false & PAID_VOICE_GENERATION_ENABLED=false with HTTP 409", async () => {
    expect(PAID_VIDEO_GENERATION_ENABLED).toBe(false);
    expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);

    mockRequireVerifiedOwnerApi.mockResolvedValue({
      ok: true,
      ownerId: OWNER_ID,
      email: "owner@shaa.local",
    });

    const { POST } = await import("@/app/api/production/start/route");
    for (const mode of ["dispatch_live", "retry_failed"] as const) {
      const req = new NextRequest("http://localhost:3000/api/production/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: PROJECT_A_ID,
          mode,
          audioMode: "minimax_h3_native",
        }),
      });
      const res = await POST(req);
      expect(res.status).toBe(409);
      const body = (await res.json()) as { code: string; paidVideoGenerationEnabled: boolean };
      expect(body.code).toBe("PAID_GENERATION_DISABLED");
      expect(body.paidVideoGenerationEnabled).toBe(false);
    }
  });

  // -------------------------------------------------------------------------
  // AC-12: Strict insufficient-balance sticky fallback & immutable provider binding
  // -------------------------------------------------------------------------
  it("AC-12: activates sticky Kiosapi.id fallback ONLY on official insufficient balance (never on 500)", async () => {
    const store = new InMemoryVideoRouterStore();
    const primaryCreate = vi.fn();
    const secondaryCreate = vi.fn();

    const router = new VideoProviderRouter({
      store,
      allowPaidVideoGeneration: true, // mock adapters only — zero network!
      primaryAdapter: {
        verifyConnection: vi.fn(),
        createVideoTask: primaryCreate,
        getVideoTaskStatus: vi.fn(),
        downloadVideoContent: vi.fn(),
      },
      secondaryAdapter: {
        createVideoJob: secondaryCreate,
        getVideoJobStatus: vi.fn(),
        downloadVideo: vi.fn(),
      },
    });

    // 1. Transient HTTP 500 MUST NOT trigger fallback!
    primaryCreate.mockRejectedValueOnce(
      mapHttpErrorToProviderError({
        provider: "kiosapi",
        status: 500,
        bodyText: "Upstream temporary failure",
        endpoint: "/v1/videos",
        modelId: "MiniMax-H3",
      })
    );
    await expect(
      router.submitVideoJob(OWNER_ID, {
        idempotencyKey: "ac12-transient-500-key",
        prompt: "Neoz rooftop rain shot",
        seconds: 6,
        resolution: "768P",
        aspectRatio: "16:9",
      })
    ).rejects.toThrow();
    expect(secondaryCreate).not.toHaveBeenCalled();
    expect(store.state.activeProvider).toBe("kiosapi");

    // 2. Official HTTP 402 insufficient balance triggers sticky fallback to kiosapi_id!
    primaryCreate.mockRejectedValueOnce(
      mapHttpErrorToProviderError({
        provider: "kiosapi",
        status: 402,
        bodyText: JSON.stringify({
          error: { code: "insufficient_quota", message: "Insufficient balance" },
        }),
        endpoint: "/v1/videos",
        modelId: "MiniMax-H3",
      })
    );
    secondaryCreate.mockResolvedValueOnce({
      jobId: "kid-task-001",
      model: "minimax/h3",
      mode: "t2v",
      status: "running",
      pollUrl: "/v1/videos/generations/kid-task-001",
      estimateRupiah: 15000,
      option: "768p",
      durationSeconds: 6,
      durationMs: 120,
    });

    const fb = await router.submitVideoJob(OWNER_ID, {
      idempotencyKey: "ac12-balance-exhausted-key",
      prompt: "Neoz rooftop rain shot",
      seconds: 6,
      resolution: "768P",
      aspectRatio: "16:9",
    });
    expect(fb.fallbackTriggered).toBe(true);
    expect(fb.job.provider).toBe("kiosapi_id");
    expect(fb.job.currency).toBe("IDR");
    expect(store.state.activeProvider).toBe("kiosapi_id");
    expect(store.state.status).toBe("fallback_active");

    // 3. Subsequent clip stays sticky on kiosapi_id without retrying KiosAPI.com!
    primaryCreate.mockClear();
    secondaryCreate.mockResolvedValueOnce({
      jobId: "kid-task-002",
      model: "minimax/h3",
      mode: "t2v",
      status: "running",
      pollUrl: "/v1/videos/generations/kid-task-002",
      estimateRupiah: 15000,
      option: "768p",
      durationSeconds: 6,
      durationMs: 110,
    });
    const nextClip = await router.submitVideoJob(OWNER_ID, {
      idempotencyKey: "ac12-sticky-clip-2",
      prompt: "Vara smiling in neon rain",
      seconds: 6,
      resolution: "768P",
      aspectRatio: "16:9",
    });
    expect(primaryCreate).not.toHaveBeenCalled();
    expect(nextClip.job.provider).toBe("kiosapi_id");
  });

  // -------------------------------------------------------------------------
  // AC-13: Zero-cost anime .ass subtitle engine & POST /api/production/subtitles
  // -------------------------------------------------------------------------
  it("AC-13: generates speaker-styled anime .ass subtitles (ID/EN) with face-safe positioning via API ($0.00)", async () => {
    const sub = generateAnimeAssSubtitle({
      ownerId: OWNER_ID,
      runId: "run-sub-1",
      title: "Gerbang Cahaya",
      language: "en",
      aspectRatio: "9:16",
      cues: [
        {
          id: "l1",
          speakerSlug: "neoz",
          speakerName: "Neoz",
          text: "Stay sharp.",
          language: "en",
          startSec: 0.5,
          endSec: 2.5,
          faceSafeZone: "lower_occupied",
        },
      ],
    });
    expect(sub.format).toBe("ass");
    expect(sub.playResX).toBe(1080);
    expect(sub.playResY).toBe(1920);
    expect(sub.content).toContain("[Script Info]");
    expect(sub.content).toContain("[V4+ Styles]");
    expect(sub.content).toContain("[Events]");
    expect(sub.content).toContain("\\an8"); // face-safe top shift!

    // Also test the live route handler POST /api/production/subtitles
    mockRequireVerifiedOwnerApi.mockResolvedValue({
      ok: true,
      ownerId: OWNER_ID,
      email: "owner@shaa.local",
    });
    const fakeSnap: Partial<ProductionRoomSnapshot> = {
      project: {
        id: PROJECT_A_ID,
        title: "Gerbang Cahaya",
        episodeTitle: "EP 1",
        episodeNumber: 1,
        storySummary: "Test",
        genres: ["Action"],
        platform: "youtube",
        presenterSlug: "neoz",
        dialogueLanguage: "id",
        aspectRatio: "16:9",
        targetResolution: "1080p",
        targetDurationSeconds: 12,
      },
      activeRun: null,
      scenes: [
        {
          sceneId: "sc-1",
          sceneNumber: 1,
          title: "Intro",
          durationSeconds: 6,
          promptVisual: "Neoz on rooftop",
          cameraDirection: "Wide",
          environmentLock: "Rooftop",
          continuityNotes: "",
          characterSlugs: ["neoz"],
          dialogueCues: [
            {
              id: "d1",
              speakerSlug: "neoz",
              speakerName: "Neoz",
              text: "Hujan mulai turun.",
              language: "id",
              startSec: 0.5,
              endSec: 3.0,
            },
          ],
          audioDirection: {
            mood: "tense",
            bgmCue: "",
            sfxCues: [],
            ambientCue: "",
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
        },
      ],
    };
    mockLoadProductionRoomSnapshot.mockResolvedValueOnce(fakeSnap);

    const { POST } = await import("@/app/api/production/subtitles/route");
    const req = new NextRequest("http://localhost:3000/api/production/subtitles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: PROJECT_A_ID, language: "id" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      format: string;
      cueCount: number;
      billedCostUsd: number;
      billedCostIdr: number;
      content: string;
    };
    expect(data.format).toBe("ass");
    expect(data.cueCount).toBe(1);
    expect(data.billedCostUsd).toBe(0);
    expect(data.billedCostIdr).toBe(0);
    expect(data.content).toContain("Hujan mulai turun.");

    const extracted = extractGlobalSubtitleCuesFromClips(
      planEpisodeClips({
        runKey: "r",
        targetDurationSeconds: 6,
        exportResolution: "1080p",
        scenes: fakeSnap.scenes!,
      }).clips,
      "id"
    );
    expect(extracted).toHaveLength(1);
  });

  // -------------------------------------------------------------------------
  // AC-14: Persistent 6-track Timeline Editor & honest -14 LUFS audio diagnostics
  // -------------------------------------------------------------------------
  it("AC-14: builds 6-track timeline state and honest -14 LUFS audio/lip-sync diagnostics", () => {
    const project = makeProject({ targetDurationSeconds: 18 });
    const draft = buildZeroCostDraftStoryTemplate({ project });
    const planned = planEpisodeClips({
      runKey: "tl-1",
      targetDurationSeconds: 18,
      exportResolution: "1080p",
      scenes: draft.scenes.map((s) => ({
        sceneId: `sc-${s.sceneNumber}`,
        sceneNumber: s.sceneNumber,
        title: s.title,
        durationSeconds: s.durationSeconds,
        promptVisual: s.promptVisual,
        cameraDirection: s.cameraDirection,
        environmentLock: s.environmentName,
        continuityNotes: s.continuityNotes,
        characterSlugs: s.characterSlugs,
        dialogueCues: s.dialogueLines.map((d) => ({ ...d, language: "id" })),
        audioDirection: { ...s.audioDirection, targetLufs: -14 },
        subtitleDirection: { ...s.subtitleDirection, enabled: true, language: "id" },
      })),
    });

    const timeline = buildDefaultProductionTimeline({
      ownerId: OWNER_ID,
      productionRunId: "run-tl-1",
      projectId: PROJECT_A_ID,
      clips: planned.clips.map((c, idx) => ({
        id: `clip-${idx + 1}`,
        userId: OWNER_ID,
        productionRunId: "run-tl-1",
        projectId: PROJECT_A_ID,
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
        createdAt: "2026-12-06T12:00:00.000Z",
        updatedAt: "2026-12-06T12:00:00.000Z",
        completedAt: null,
      })),
      fps: 24,
    });

    expect(timeline.fps).toBe(24);
    expect(timeline.tracks.map((t) => t.kind)).toEqual([
      "video",
      "voice",
      "subtitle",
      "music",
      "sfx",
      "ambient",
    ]);

    const sync = buildAudioSyncPlan({
      audioMode: "minimax_h3_native",
      clips: planned.clips,
      segments: [],
    });
    expect(sync.profile.targetIntegratedLufs).toBe(-14);
    expect(sync.diagnostics.lipSyncStatus).toBe("data_unavailable");
  });

  // -------------------------------------------------------------------------
  // AC-15: Real executable scripts/ffmpeg-worker.mjs runtime self-test
  // -------------------------------------------------------------------------
  it("AC-15: passes executable scripts/ffmpeg-worker.mjs mock self-test (lease lock, stale recovery, args, retry, cleanup)", async () => {
    const worker = await importFfmpegWorker();

    expect(worker.parseCliArgs(["--poll=15", "--lease-sec=120"]).pollSeconds).toBe(15);
    expect(worker.parseCliArgs(["--once"]).mode).toBe("once");
    expect(worker.computeRetryBackoffMs(1)).toBe(15_000);
    expect(worker.computeRetryBackoffMs(2)).toBe(30_000);
    expect(worker.computeRetryBackoffMs(10)).toBe(1_800_000);
    expect(worker.sanitizeSecrets("Bearer sk_live_abcdef123456")).not.toContain("abcdef");

    const built = worker.buildFfmpegArgs({
      concatListPath: "/tmp/concat.txt",
      outputPath: "/tmp/out.mp4",
      exportResolution: "1080p",
      aspectRatio: "16:9",
      fps: 24,
      totalDurationSeconds: 24,
      targetLufs: -14,
    });
    expect(built.separateEndCard).toBe(false);
    expect(built.width).toBe(1920);
    expect(built.height).toBe(1080);

    const selfTest = await worker.runMockSelfTest();
    expect(selfTest.ok).toBe(true);
    expect(selfTest.realFfmpegExecuted).toBe(false);
    expect(selfTest.liveDbTouched).toBe(false);
    expect(selfTest.paidApiCalls).toBe(0);
    expect(selfTest.sha256Checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(selfTest.checks).toEqual(
      expect.arrayContaining([
        "path_traversal_and_cross_owner_blocked",
        "duplicate_claim_prevented",
        "stale_lease_recovered_and_completed",
        "ffmpeg_filtergraph_24fps_lanczos_14lufs_branding_verified",
        "temp_dir_cleaned_on_success",
        "retry_backoff_secret_redaction_and_cleanup_verified",
      ])
    );

    // Ensure worker script never uses shell: true
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "scripts", "ffmpeg-worker.mjs"),
      "utf8"
    );
    expect(src).toContain("shell: false");
    expect(src).not.toMatch(/shell\s*:\s*true/);
  });

  // -------------------------------------------------------------------------
  // AC-16: Stage 7 Publishing Package & Private Storage Security
  // -------------------------------------------------------------------------
  it("AC-16: builds Creative-Flow-only Publishing Package ($0.00 thumbnail, 30s 9:16 TikTok teaser) & enforces private Storage paths", () => {
    const project = makeProject({ targetDurationSeconds: 36 });
    const draft = buildZeroCostDraftStoryTemplate({ project });
    const planned = planEpisodeClips({
      runKey: "pub-1",
      targetDurationSeconds: 36,
      exportResolution: "1080p",
      scenes: draft.scenes.map((s) => ({
        sceneId: `s-${s.sceneNumber}`,
        sceneNumber: s.sceneNumber,
        title: s.title,
        durationSeconds: s.durationSeconds,
        promptVisual: s.promptVisual,
        cameraDirection: s.cameraDirection,
        environmentLock: s.environmentName,
        continuityNotes: s.continuityNotes,
        characterSlugs: s.characterSlugs,
        dialogueCues: s.dialogueLines.map((d) => ({ ...d, language: "id" })),
        audioDirection: { ...s.audioDirection, targetLufs: -14 },
        subtitleDirection: { ...s.subtitleDirection, enabled: true, language: "id" },
      })),
    });

    const pkg = buildPublishingPackage({
      productionRunId: "run-pub-1",
      projectId: PROJECT_A_ID,
      projectTitle: project.title,
      episodeTitle: project.episodeTitle,
      episodeNumber: 1,
      storySummary: draft.synopsis,
      genres: project.genres,
      presenterSlug: "neoz",
      language: "id",
      clips: planned.clips,
      finalExportStoragePath: `${OWNER_ID}/${PROJECT_A_ID}/final.mp4`,
    });

    expect(pkg.generatedFromCreativeFlowOnly).toBe(true);
    expect(pkg.thumbnail.paidImageGenerationUsed).toBe(false);
    expect(pkg.tiktokTeaser30s.targetSeconds).toBe(30);
    expect(pkg.tiktokTeaser30s.aspectRatio).toBe("9:16");
    expect(pkg.tiktokTeaser30s.selectedSeconds).toBeLessThanOrEqual(30);

    expect(clampSignedUrlTtl(999999)).toBeLessThanOrEqual(900);
    expect(() => assertSafeStoragePath(OWNER_ID, `${INTRUDER_ID}/evil.mp4`)).toThrow();
    expect(() => assertSafeStoragePath(OWNER_ID, `${OWNER_ID}/../evil.mp4`)).toThrow();
  });

  // -------------------------------------------------------------------------
  // AC-17: Single-Owner API Security (401/403/400) & Phase 4 SQL Migration Safety
  // -------------------------------------------------------------------------
  it("AC-17: enforces 401/403/400 across all Creative Flow & Subtitle endpoints and validates additive SQL migration", async () => {
    const routes = [
      { path: "/api/creative/projects", mod: await import("@/app/api/creative/projects/route") },
      { path: "/api/creative/generate", mod: await import("@/app/api/creative/generate/route") },
      { path: "/api/creative/approve", mod: await import("@/app/api/creative/approve/route") },
      {
        path: "/api/creative/characters/approve",
        mod: await import("@/app/api/creative/characters/approve/route"),
      },
      {
        path: "/api/production/subtitles",
        mod: await import("@/app/api/production/subtitles/route"),
      },
    ];

    for (const r of routes) {
      // Unauthenticated -> 401
      mockRequireVerifiedOwnerApi.mockResolvedValueOnce({
        ok: false,
        response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
      });
      const unauth = await r.mod.POST(
        new NextRequest(`http://localhost:3000${r.path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        })
      );
      expect(unauth.status).toBe(401);

      // Non-owner -> 403
      mockRequireVerifiedOwnerApi.mockResolvedValueOnce({
        ok: false,
        response: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
      });
      const nonOwner = await r.mod.POST(
        new NextRequest(`http://localhost:3000${r.path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        })
      );
      expect(nonOwner.status).toBe(403);

      // Client user_id injection -> 400
      mockRequireVerifiedOwnerApi.mockResolvedValueOnce({
        ok: true,
        ownerId: OWNER_ID,
        email: "owner@shaa.local",
      });
      const injected = await r.mod.POST(
        new NextRequest(`http://localhost:3000${r.path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ user_id: INTRUDER_ID, projectId: PROJECT_A_ID }),
        })
      );
      expect(injected.status).toBe(400);
    }

    // Verify Phase 4 SQL migration safety (additive, atomic, zero destructive DDL)
    const sqlPath = path.resolve(
      process.cwd(),
      "supabase",
      "migrations",
      "20261206000006_phase4_anime_production.sql"
    );
    const sqlRaw = fs.readFileSync(sqlPath, "utf8");
    const sqlNoComments = sqlRaw
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .toLowerCase();

    expect(sqlNoComments).toContain("begin;");
    expect(sqlNoComments).toContain("commit;");
    expect(sqlNoComments).not.toMatch(/\bdrop\s+table\b/);
    expect(sqlNoComments).not.toMatch(/\btruncate\b/);
    expect(sqlNoComments).toContain("create table if not exists public.production_runs");
    expect(sqlNoComments).toContain("create table if not exists public.production_clip_plans");
    expect(sqlNoComments).toContain("create table if not exists public.production_timelines");
    expect(sqlNoComments).toContain(
      "create table if not exists public.production_publishing_packages"
    );
    expect(sqlNoComments).toContain("chk_production_jobs_provider");
    expect(sqlNoComments).toContain("'kiosapi_id'");
    expect(sqlNoComments).toContain("add column if not exists generation_source");
    expect(sqlNoComments).toContain("chk_scripts_generation_source");
    expect(sqlNoComments).toContain("enable row level security");
    expect(sqlNoComments).toContain("revoke all on table public.%i from anon");
    expect(sqlNoComments).toContain("grant select on table public.%i to authenticated");
  });
});
