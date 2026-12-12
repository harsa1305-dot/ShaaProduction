import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ENTERTAINMENT_GENRES,
  INFORMATIONAL_CATEGORIES,
  INFORMATIONAL_PRESENTATION_STYLES,
} from "@/lib/creative/constants";
import {
  buildAutoInformationalSelection,
  buildInformationalDirectionPromptBlock,
  hasOwnerOverriddenRecommendation,
  recommendInformationalSelection,
  resolveInformationalSelectionFromRecord,
  validateInformationalSelection,
  type InformationalContentSelection,
} from "@/lib/creative/informational-selection";
import {
  buildCreativeStoryMessages,
  buildZeroCostDraftStoryTemplate,
} from "@/lib/creative/creative-service";
import {
  createProjectInputSchema,
  updateProjectCastSchema,
  type ProjectSummaryRecord,
} from "@/lib/creative/types";
import {
  buildDurationPacingProfile,
  buildInformationalFactCheckSummary,
  selectPurposefulCinematographyShot,
} from "@/lib/production/cinematography-pacing";
import { buildPublishingPackage } from "@/lib/production/publishing-package";
import {
  recommendVisualProfileForProject,
  resolveProjectVisualProfileConfig,
} from "@/lib/production/visual-profiles";
import { ProductionOrchestrator } from "@/lib/production/orchestrator";
import type {
  CreativeSceneInput,
  ProductionClipRecord,
  ProductionRunRecord,
  ProductionStorageBucket,
} from "@/lib/production/types";

const mockRequireVerifiedOwnerApi = vi.fn();
const mockCreateProjectWithSeriesAndEpisode = vi.fn();
const mockUpdateProjectCast = vi.fn();

vi.mock("@/lib/supabase/owner-auth", () => ({
  requireVerifiedOwnerApi: (...args: unknown[]) => mockRequireVerifiedOwnerApi(...args),
}));

vi.mock("@/lib/creative/creative-repository", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/creative/creative-repository")>();
  return {
    ...actual,
    SupabaseCreativeStore: class MockSupabaseCreativeStore {
      createProjectWithSeriesAndEpisode(...args: unknown[]) {
        return mockCreateProjectWithSeriesAndEpisode(...args);
      }
      updateProjectCast(...args: unknown[]) {
        return mockUpdateProjectCast(...args);
      }
    },
  };
});

const OWNER_ID = "00000000-0000-4000-8000-000000000001";
const PROJECT_ID = "00000000-0000-4000-8000-000000000010";

describe("Final Informational Content Selection — Categories, Styles, AI Auto & End-to-End Integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireVerifiedOwnerApi.mockResolvedValue({
      ok: true,
      ownerId: OWNER_ID,
      email: "owner@shaaproduction.local",
    });
  });

  it("1. exposes the exact 8 Informational categories, 6 Presentation styles, and preserves Entertainment genres untouched", () => {
    expect([...INFORMATIONAL_CATEGORIES]).toEqual([
      "History",
      "Science",
      "Technology",
      "Biography",
      "Geography & Nature",
      "Economics & Society",
      "Psychology",
      "Education",
    ]);
    expect(INFORMATIONAL_PRESENTATION_STYLES.map((s) => s.id)).toEqual([
      "documentary",
      "explainer",
      "storytelling",
      "investigative",
      "timeline",
      "case_study",
    ]);
    // Entertainment genres preserved completely unchanged
    expect([...ENTERTAINMENT_GENRES]).toEqual([
      "Fantasy",
      "Comedy",
      "Mystery",
      "Adventure",
      "Slice of Life",
      "Drama",
      "Action",
      "Supernatural",
    ]);
  });

  it("2. enforces identical UI & Server validation rules for manual and auto Informational selection", () => {
    // Valid owner example: History primary + Science & Technology supporting, Documentary + Timeline
    const validManual: InformationalContentSelection = {
      selectionMode: "manual",
      primaryCategory: "History",
      supportingCategories: ["Science", "Technology"],
      primaryPresentationStyle: "documentary",
      supportingPresentationStyle: "timeline",
      aiRecommendation: null,
      ownerOverridden: false,
    };
    expect(validateInformationalSelection(validManual).valid).toBe(true);

    // Valid minimal manual (0 supporting categories, 0 supporting styles)
    expect(
      validateInformationalSelection({
        selectionMode: "manual",
        primaryCategory: "Psychology",
        supportingCategories: [],
        primaryPresentationStyle: "explainer",
        supportingPresentationStyle: null,
        aiRecommendation: null,
      }).valid
    ).toBe(true);

    // Reject empty primary category
    const emptyPrimaryCat = validateInformationalSelection({
      selectionMode: "manual",
      primaryCategory: "",
      supportingCategories: ["Science"],
      primaryPresentationStyle: "explainer",
      supportingPresentationStyle: null,
    });
    expect(emptyPrimaryCat.valid).toBe(false);
    expect(emptyPrimaryCat.issues.some((i) => i.field === "primaryCategory")).toBe(true);

    // Reject > 2 supporting categories
    const tooManySupportingCats = validateInformationalSelection({
      selectionMode: "manual",
      primaryCategory: "History",
      supportingCategories: ["Science", "Technology", "Education"],
      primaryPresentationStyle: "documentary",
      supportingPresentationStyle: null,
    });
    expect(tooManySupportingCats.valid).toBe(false);
    expect(
      tooManySupportingCats.issues.some((i) => i.field === "supportingCategories")
    ).toBe(true);

    // Reject primary category duplicated as supporting
    const dupPrimaryCat = validateInformationalSelection({
      selectionMode: "manual",
      primaryCategory: "History",
      supportingCategories: ["History", "Technology"],
      primaryPresentationStyle: "documentary",
      supportingPresentationStyle: null,
    });
    expect(dupPrimaryCat.valid).toBe(false);
    expect(dupPrimaryCat.issues.some((i) => i.field === "supportingCategories")).toBe(true);

    // Reject duplicate supporting category entries
    const dupSupportingCat = validateInformationalSelection({
      selectionMode: "manual",
      primaryCategory: "History",
      supportingCategories: ["Science", "Science"],
      primaryPresentationStyle: "documentary",
      supportingPresentationStyle: null,
    });
    expect(dupSupportingCat.valid).toBe(false);

    // Reject empty primary presentation style
    const emptyPrimaryStyle = validateInformationalSelection({
      selectionMode: "manual",
      primaryCategory: "Science",
      supportingCategories: [],
      primaryPresentationStyle: "",
      supportingPresentationStyle: null,
    });
    expect(emptyPrimaryStyle.valid).toBe(false);
    expect(emptyPrimaryStyle.issues.some((i) => i.field === "primaryPresentationStyle")).toBe(
      true
    );

    // Reject supporting presentation style equal to primary presentation style
    const sameStyle = validateInformationalSelection({
      selectionMode: "manual",
      primaryCategory: "Science",
      supportingCategories: [],
      primaryPresentationStyle: "investigative",
      supportingPresentationStyle: "investigative",
    });
    expect(sameStyle.valid).toBe(false);
    expect(sameStyle.issues.some((i) => i.field === "supportingPresentationStyle")).toBe(true);

    // Reject auto mode without valid aiRecommendation
    const autoMissingRec = validateInformationalSelection({
      selectionMode: "auto",
      primaryCategory: "History",
      supportingCategories: [],
      primaryPresentationStyle: "timeline",
      supportingPresentationStyle: null,
      aiRecommendation: null,
    });
    expect(autoMissingRec.valid).toBe(false);
    expect(autoMissingRec.issues.some((i) => i.field === "aiRecommendation")).toBe(true);

    // Verify Zod server schemas reject the exact same invalid inputs!
    const baseProject = {
      title: "Perkembangan Teknologi Nuklir",
      ideaPrompt:
        "Menelusuri sejarah perkembangan teknologi nuklir dari fisika atom awal hingga reaktor modern.",
      contentType: "informational" as const,
      genres: ["History", "Science", "Technology"],
      platform: "youtube" as const,
      presenterSlug: "neoz" as const,
      mainCastSlugs: ["neoz"],
    };

    expect(
      createProjectInputSchema.safeParse({
        ...baseProject,
        informationalSelection: validManual,
      }).success
    ).toBe(true);

    expect(
      createProjectInputSchema.safeParse({
        ...baseProject,
        informationalSelection: {
          ...validManual,
          supportingCategories: ["Science", "Technology", "Education"],
        },
      }).success
    ).toBe(false);

    expect(
      createProjectInputSchema.safeParse({
        ...baseProject,
        informationalSelection: {
          ...validManual,
          supportingPresentationStyle: "documentary",
        },
      }).success
    ).toBe(false);

    expect(
      updateProjectCastSchema.safeParse({
        projectId: PROJECT_ID,
        presenterSlug: "neoz",
        mainCastSlugs: ["neoz"],
        informationalSelection: {
          ...validManual,
          supportingCategories: ["History"],
        },
      }).success
    ).toBe(false);
  });

  it("3. produces accurate AI Auto recommendations with rationale and allows full owner override without lock-in", () => {
    // Owner's exact benchmark example: perkembangan teknologi nuklir -> History primary + Science & Technology supporting!
    const nuclearAuto = buildAutoInformationalSelection({
      title: "Perkembangan Teknologi Nuklir",
      ideaPrompt:
        "Menelusuri perkembangan teknologi nuklir dari penemuan reaksi atom hingga reaktor modern.",
      language: "id",
    });

    expect(nuclearAuto.selectionMode).toBe("auto");
    expect(nuclearAuto.primaryCategory).toBe("History");
    expect(nuclearAuto.supportingCategories).toEqual(["Science", "Technology"]);
    expect(nuclearAuto.primaryPresentationStyle).toBe("timeline");
    expect(nuclearAuto.supportingPresentationStyle).toBe("documentary");
    expect(nuclearAuto.aiRecommendation?.rationale.id.length).toBeGreaterThan(20);
    expect(nuclearAuto.aiRecommendation?.rationale.en.length).toBeGreaterThan(20);
    expect(nuclearAuto.ownerOverridden).toBe(false);
    expect(validateInformationalSelection(nuclearAuto).valid).toBe(true);

    // Owner overrides AI recommendation cleanly (AI NEVER locks or rejects owner edits!)
    const overridden: InformationalContentSelection = {
      ...nuclearAuto,
      primaryCategory: "Technology",
      supportingCategories: ["History"],
      primaryPresentationStyle: "explainer",
      supportingPresentationStyle: "case_study",
      ownerOverridden: true,
    };
    expect(hasOwnerOverriddenRecommendation(overridden, nuclearAuto.aiRecommendation)).toBe(true);
    expect(validateInformationalSelection(overridden).valid).toBe(true);

    // Diverse topics across other categories & styles always yield valid non-overlapping recommendations
    const sampleTopics = [
      {
        title: "Biografi Marie Curie",
        ideaPrompt: "Kisah hidup tokoh ilmuwan peraih dua Nobel kimia dan fisika.",
        expectedPrimary: "Biography",
      },
      {
        title: "Mengapa Otak Kita Mudah Terjebak Bias Kognitif",
        ideaPrompt: "Penjelasan psikologi perilaku manusia dalam pengambilan keputusan sehari-hari.",
        expectedPrimary: "Psychology",
      },
      {
        title: "Cincin Api Nusantara dan Gunung Berapi",
        ideaPrompt: "Dokumenter geografi bumi, lempeng tektonik, dan ekosistem gunung berapi Indonesia.",
        expectedPrimary: "Geography & Nature",
      },
      {
        title: "Studi Kasus Krisis Inflasi dan Keruntuhan Perusahaan",
        ideaPrompt: "Analisis kasus ekonomi pasar, inflasi, dan kebijakan moneter masyarakat.",
        expectedPrimary: "Economics & Society",
      },
      {
        title: "Tips Cara Belajar Efektif untuk Pemula",
        ideaPrompt: "Panduan edukasi dasar dan metode belajar yang mudah diikuti setiap hari.",
        expectedPrimary: "Education",
      },
      {
        title: "Membongkar Skandal Penipuan Korporasi",
        ideaPrompt: "Investigasi fakta tersembunyi di balik manipulasi laporan keuangan perusahaan.",
        expectedStyle: "investigative",
      },
    ];

    for (const sample of sampleTopics) {
      const rec = recommendInformationalSelection({
        title: sample.title,
        ideaPrompt: sample.ideaPrompt,
      });
      const wrapped = buildAutoInformationalSelection(sample);
      expect(validateInformationalSelection(wrapped).valid).toBe(true);
      expect(rec.supportingCategories.length).toBeLessThanOrEqual(2);
      expect(rec.supportingCategories).not.toContain(rec.primaryCategory);
      expect(rec.supportingPresentationStyle).not.toBe(rec.primaryPresentationStyle);
      if ("expectedPrimary" in sample && sample.expectedPrimary) {
        expect(rec.primaryCategory).toBe(sample.expectedPrimary);
      }
      if ("expectedStyle" in sample && sample.expectedStyle) {
        expect(rec.primaryPresentationStyle).toBe(sample.expectedStyle);
      }
    }
  });

  it("4. reads legacy Informational projects safely and leaves Entertainment projects untouched", () => {
    // Legacy project with scalar informationalCategory & presentationStyle only
    const legacyScalar = resolveInformationalSelectionFromRecord({
      contentType: "informational",
      packaging: {
        informationalCategory: "Science",
        presentationStyle: "documentary",
      },
      genres: ["Science"],
    });
    expect(legacyScalar).not.toBeNull();
    expect(legacyScalar?.selectionMode).toBe("manual");
    expect(legacyScalar?.primaryCategory).toBe("Science");
    expect(legacyScalar?.supportingCategories).toEqual([]);
    expect(legacyScalar?.primaryPresentationStyle).toBe("documentary");
    expect(legacyScalar?.supportingPresentationStyle).toBeNull();
    expect(validateInformationalSelection(legacyScalar!).valid).toBe(true);

    // Very old project with empty packaging and only genres array
    const legacyGenresOnly = resolveInformationalSelectionFromRecord({
      contentType: "informational",
      packaging: {},
      genres: ["History", "Technology", "Science", "Education"],
    });
    expect(legacyGenresOnly?.primaryCategory).toBe("History");
    expect(legacyGenresOnly?.supportingCategories).toEqual(["Technology", "Science"]); // capped at 2!
    expect(legacyGenresOnly?.primaryPresentationStyle).toBe("explainer");
    expect(validateInformationalSelection(legacyGenresOnly!).valid).toBe(true);

    // Entertainment project MUST always return null (genres untouched)
    const entertainment = resolveInformationalSelectionFromRecord({
      contentType: "entertainment",
      packaging: {},
      genres: ["Fantasy", "Adventure"],
    });
    expect(entertainment).toBeNull();
  });

  it("5. propagates primary & supporting category/style cleanly into Story/Script AI, Research, Cinematography, Visual Profiles, Packaging & Production Payloads", async () => {
    const nuclearSelection = buildAutoInformationalSelection({
      title: "Perkembangan Teknologi Nuklir",
      ideaPrompt:
        "Sejarah dan perkembangan teknologi nuklir dari reaksi fisi awal hingga pembangkit listrik modern.",
      language: "id",
    });

    const project: ProjectSummaryRecord = {
      id: PROJECT_ID,
      seriesId: null,
      seriesTitle: null,
      episodeId: null,
      episodeNumber: 1,
      episodeTitle: "Awal Era Atom",
      title: "Perkembangan Teknologi Nuklir",
      ideaPrompt:
        "Sejarah dan perkembangan teknologi nuklir dari reaksi fisi awal hingga pembangkit listrik modern.",
      contentType: "informational",
      genres: ["History", "Science", "Technology"],
      platform: "youtube",
      workflowMode: "post_youtube",
      informationalCategory: "History",
      presentationStyle: "timeline",
      informationalSelection: nuclearSelection,
      presenterSlug: "vara",
      presenterSlugs: ["vara"],
      narratorSlug: "vara",
      mainCastSlugs: ["vara", "neoz"],
      lockedCharacterSlugs: [],
      dialogueLanguage: "id",
      aspectRatio: "16:9",
      generationResolution: "768P",
      targetResolution: "1080p",
      targetDurationSeconds: 24,
      endingType: "complete",
      stage: "create",
      createdAt: "2026-12-12T00:00:00.000Z",
      updatedAt: "2026-12-12T00:00:00.000Z",
    };

    // A. Story & Script AI prompt (DeepSeek V4.1 Flash) & $0.00 Draft Template
    const promptBlock = buildInformationalDirectionPromptBlock(nuclearSelection);
    expect(promptBlock).toContain("PRIMARY RESEARCH CATEGORY (CORE FOCUS): History");
    expect(promptBlock).toContain("Science, Technology");
    expect(promptBlock).toContain("PRIMARY PRESENTATION STYLE (NARRATIVE STRUCTURE): Timeline");
    expect(promptBlock).toContain("SUPPORTING PRESENTATION STYLE (DELIVERY ENRICHMENT ONLY): Documentary");

    const messages = buildCreativeStoryMessages({ project });
    const fullPromptText = messages.map((m) => m.content).join("\n");
    expect(fullPromptText).toContain("PRIMARY RESEARCH CATEGORY (CORE FOCUS): History");
    expect(fullPromptText).toContain("Supporting Categories: Science, Technology");
    expect(fullPromptText).toContain("Primary Presentation Style: timeline");
    expect(fullPromptText).toContain("Supporting Style: documentary");

    const draft = buildZeroCostDraftStoryTemplate({ project });
    expect(draft.storyOutline).toContain("primaryCategory: History");
    expect(draft.storyOutline).toContain("supportingCategories: [Science, Technology]");
    expect(draft.storyOutline).toContain("presentationStyle: timeline + documentary");
    expect(draft.scenes[0]?.promptVisual).toContain("History + Science/Technology");
    expect(draft.scenes[0]?.cameraDirection).toContain("gentle_pan");

    // B. Research Workflow Fact-Check Summary
    const factCheck = buildInformationalFactCheckSummary({
      contentType: "informational",
      informationalSelection: nuclearSelection,
      sources: [
        {
          title: "IAEA Nuclear History Archive",
          sourceUrl: "https://www.iaea.org/nuclear-history",
          verified: true,
          keyFacts: ["First controlled self-sustaining nuclear chain reaction occurred in 1942."],
        },
      ],
    });
    expect(factCheck.primaryResearchFocus).toBe("History");
    expect(factCheck.supportingContextCategories).toEqual(["Science", "Technology"]);
    expect(factCheck.primaryPresentationStyle).toBe("timeline");
    expect(factCheck.supportingPresentationStyle).toBe("documentary");
    expect(factCheck.researchLimitationNote).toContain("History");
    expect(factCheck.researchLimitationNote).toContain("Science, Technology");

    // C. Cinematography Planning & Pacing
    const timelineShot = selectPurposefulCinematographyShot({
      beatRole: "hook",
      characterCount: 1,
      aspectRatio: "16:9",
      presentationStyle: "timeline",
      supportingPresentationStyle: "documentary",
    });
    expect(timelineShot.shotType).toBe("wide");
    expect(timelineShot.cameraMovement).toBe("gentle_pan");
    expect(timelineShot.cleanVisualDirective).toContain("Timeline + Documentary");

    const investigativeShot = selectPurposefulCinematographyShot({
      beatRole: "hook",
      characterCount: 1,
      aspectRatio: "16:9",
      presentationStyle: "investigative",
    });
    expect(investigativeShot.shotType).toBe("close_up");

    const pacing = buildDurationPacingProfile({
      contentType: "informational",
      platform: "youtube",
      aspectRatio: "16:9",
      targetDurationSeconds: 600,
      informationalSelection: nuclearSelection,
    });
    expect(pacing.pacingNotes).toContain("Timeline");
    expect(pacing.pacingNotes).toContain("Documentary");

    // D. Anime Visual Profile Selection
    const nuclearVisual = resolveProjectVisualProfileConfig({
      contentType: "informational",
      genres: project.genres,
      informationalSelection: nuclearSelection,
      ideaPrompt: project.ideaPrompt,
    });
    expect(nuclearVisual.profile).toBe("informational_anime");
    expect(nuclearVisual.intensity).toBe("dramatic_informative");
    expect(nuclearVisual.recommendationReason).toContain("History + Science, Technology");

    const lightEducationVisual = recommendVisualProfileForProject({
      contentType: "informational",
      informationalSelection: {
        selectionMode: "manual",
        primaryCategory: "Education",
        supportingCategories: ["Psychology"],
        primaryPresentationStyle: "explainer",
        supportingPresentationStyle: null,
        aiRecommendation: null,
        ownerOverridden: false,
      },
      ideaPrompt: "Cara mudah mengatur jadwal belajar harian",
    });
    expect(lightEducationVisual.profile).toBe("informational_anime");
    expect(lightEducationVisual.intensity).toBe("soft_informative");

    // E. Publishing Package Metadata
    const pkg = buildPublishingPackage({
      productionRunId: "run-info-1",
      projectId: PROJECT_ID,
      projectTitle: project.title,
      storySummary: project.ideaPrompt,
      genres: project.genres,
      informationalSelection: nuclearSelection,
      presenterSlug: "vara",
      language: "id",
      clips: [
        {
          clipOrder: 1,
          sceneTitle: "Era Atom 1942",
          durationSeconds: 8,
          characterSlugs: ["vara"],
        },
      ],
    });
    expect(pkg.informationalContext).toEqual({
      selectionMode: "auto",
      primaryCategory: "History",
      supportingCategories: ["Science", "Technology"],
      primaryPresentationStyle: "timeline",
      supportingPresentationStyle: "documentary",
      ownerOverridden: false,
    });
    expect(pkg.hashtags).toContain("#History");
    expect(pkg.hashtags).toContain("#Science");
    expect(pkg.hashtags).toContain("#Technology");

    // F. Production Orchestrator Request Payloads (`parent_production`, `video_assembly`, `teaser_assembly`)
    const enqueuedPayloads: Array<{ jobType: string; requestPayload: Record<string, unknown> }> =
      [];
    let storedRun: ProductionRunRecord | null = null;
    let storedClips: ProductionClipRecord[] = [];
    const mockStore = {
      async getLatestStage5Approval() {
        return null;
      },
      async saveStage5Approval() {
        throw new Error("unused");
      },
      async getRunById() {
        return storedRun;
      },
      async getRunByIdempotencyKey() {
        return storedRun;
      },
      async createRunWithClips(runInput: Record<string, unknown>, clips: unknown[]) {
        storedRun = {
          id: "run-info-1",
          userId: OWNER_ID,
          projectId: PROJECT_ID,
          episodeId: null,
          approvalId: null,
          parentJobId: null,
          idempotencyKey: String(runInput.idempotencyKey),
          title: String(runInput.title),
          storySummary: String(runInput.storySummary),
          status: "queued",
          stage: "planning",
          targetDurationSeconds: Number(runInput.targetDurationSeconds),
          plannedDurationSeconds: Number(runInput.plannedDurationSeconds),
          exportResolution: "1080p",
          nativeResolution: "768P",
          resolutionDisclosure: "768P -> 1080p",
          aspectRatio: "16:9",
          fps: 24,
          dialogueLanguage: "id",
          audioMode: "minimax_h3_native",
          estimatedCostUsd: 0,
          estimatedCostIdr: 0,
          actualCostUsd: 0,
          actualCostIdr: 0,
          totalClips: clips.length,
          completedClips: 0,
          failedClips: 0,
          reconcilingClips: 0,
          progress: 0,
          finalVideoAssetId: null,
          teaserVideoAssetId: null,
          subtitleId: null,
          isMockRun: true,
          diagnostics: {},
          errorCode: null,
          errorMessage: null,
          startedAt: null,
          completedAt: null,
          createdAt: "2026-12-12T00:00:00.000Z",
          updatedAt: "2026-12-12T00:00:00.000Z",
        };
        storedClips = (clips as Array<Record<string, unknown>>).map((c, i) => ({
          id: `clip-${i + 1}`,
          productionRunId: "run-info-1",
          userId: OWNER_ID,
          projectId: PROJECT_ID,
          sceneId: String(c.sceneId),
          clipOrder: Number(c.clipOrder),
          sceneTitle: String(c.sceneTitle),
          idempotencyKey: String(c.idempotencyKey),
          status: "completed",
          boundProvider: "kiosapi",
          videoProviderJobId: null,
          childJobId: null,
          videoAssetId: null,
          storageBucket: "clips",
          storagePath: `${OWNER_ID}/clips/c-${i + 1}.mp4`,
          lastFrameStoragePath: null,
          archivedFromSecondary: false,
          durationSeconds: Number(c.durationSeconds),
          startOffsetSeconds: Number(c.startOffsetSeconds),
          endOffsetSeconds: Number(c.endOffsetSeconds),
          promptVisual: String(c.promptVisual),
          cameraDirection: String(c.cameraDirection),
          environmentLock: String(c.environmentLock),
          continuityMode: "text_only",
          continuityFromClipId: null,
          continuityFromClipOrder: null,
          characterSlugs: ["vara"],
          referenceImagePaths: [],
          dialogueCues: [],
          audioDirection: {
            mood: "documentary",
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
          estimatedCostUsd: 0,
          estimatedCostIdr: 0,
          actualCostUsd: null,
          actualCostIdr: null,
          attemptCount: 1,
          errorCode: null,
          errorMessage: null,
          createdAt: "2026-12-12T00:00:00.000Z",
          updatedAt: "2026-12-12T00:00:00.000Z",
          completedAt: "2026-12-12T00:00:00.000Z",
        }));
        return { run: storedRun, clips: storedClips, created: true };
      },
      async updateRun(_o: string, _id: string, patch: Record<string, unknown>) {
        storedRun = { ...storedRun!, ...patch } as ProductionRunRecord;
        return storedRun;
      },
      async listClipsForRun() {
        return storedClips;
      },
      async updateClip() {
        throw new Error("unused");
      },
      async enqueueJob(jobInput: { jobType: string; requestPayload: Record<string, unknown> }) {
        enqueuedPayloads.push(jobInput);
        return {
          job: {
            id: `job-${enqueuedPayloads.length}`,
            status: "queued",
            ...jobInput,
          },
          created: true,
        };
      },
      async updateJob() {
        throw new Error("unused");
      },
      async recordVideoAsset() {
        throw new Error("unused");
      },
      async getVideoAssetById() {
        return null;
      },
      async saveSubtitleMetadata() {
        return { id: "sub-1" };
      },
      async saveTimeline(t: Record<string, unknown>) {
        return { id: "tl-1", version: 1, updatedAt: "2026-12-12T00:00:00.000Z", ...t };
      },
      async getTimelineByRunId() {
        return null;
      },
      async savePublishingPackage(_o: string, p: unknown) {
        return p;
      },
    };

    const mockStorage = {
      async upload(p: {
        ownerId: string;
        path: string;
        bucket: ProductionStorageBucket;
        bytes: Uint8Array;
        contentType: string;
      }) {
        return {
          bucket: p.bucket,
          path: p.path,
          byteLength: p.bytes.byteLength,
          contentType: p.contentType,
          sha256Checksum: "a".repeat(64),
        };
      },
      async download() {
        throw new Error("unused");
      },
      async createSignedUrl() {
        throw new Error("unused");
      },
      async exists() {
        return true;
      },
    };

    const orchestrator = new ProductionOrchestrator({
      store: mockStore as never,
      videoRouter: {} as never,
      storage: mockStorage,
    });

    const sampleScene: CreativeSceneInput = {
      sceneId: "scene-1",
      sceneNumber: 1,
      title: "Era Atom 1942",
      durationSeconds: 8,
      promptVisual: "2D anime observatory timeline overview",
      cameraDirection: "gentle_pan",
      environmentLock: "Observatory",
      continuityNotes: "",
      characterSlugs: ["vara"],
      dialogueCues: [],
      audioDirection: {
        mood: "documentary",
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
    };

    await orchestrator.createPlannedRun(OWNER_ID, {
      projectId: PROJECT_ID,
      runKey: "nuclear-v1",
      title: project.title,
      storySummary: project.ideaPrompt,
      targetDurationSeconds: 8,
      exportResolution: "1080p",
      generationResolution: "768P",
      aspectRatio: "16:9",
      dialogueLanguage: "id",
      audioMode: "minimax_h3_native",
      scenes: [sampleScene],
      informationalSelection: nuclearSelection,
      isMockRun: true,
    });
    await orchestrator.prepareSubtitlesAndEnqueueAssembly(OWNER_ID, "run-info-1", {
      visualProfile: nuclearVisual,
      informationalSelection: nuclearSelection,
    });
    await orchestrator.enqueueTikTokTeaserAssembly(OWNER_ID, "run-info-1", {
      visualProfile: nuclearVisual,
      informationalSelection: nuclearSelection,
    });

    const parentJob = enqueuedPayloads.find((j) => j.jobType === "parent_production");
    const assemblyJob = enqueuedPayloads.find((j) => j.jobType === "video_assembly");
    const teaserJob = enqueuedPayloads.find((j) => j.jobType === "teaser_assembly");
    expect(parentJob?.requestPayload.informationalSelection).toEqual(nuclearSelection);
    expect(assemblyJob?.requestPayload.informationalSelection).toEqual(nuclearSelection);
    expect(teaserJob?.requestPayload.informationalSelection).toEqual(nuclearSelection);
  });

  it("6. enforces server-side validation on POST /api/creative/projects and POST /api/creative/cast (0 paid API calls)", async () => {
    const projectsRoute = await import("@/app/api/creative/projects/route");
    const castRoute = await import("@/app/api/creative/cast/route");

    // A. Reject > 2 supporting categories on POST /api/creative/projects -> HTTP 400
    const badCreateRes = await projectsRoute.POST(
      new NextRequest("http://localhost/api/creative/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Perkembangan Teknologi Nuklir",
          ideaPrompt: "Sejarah perkembangan teknologi nuklir dan dampaknya terhadap energi modern.",
          contentType: "informational",
          genres: ["History"],
          platform: "youtube",
          presenterSlug: "vara",
          mainCastSlugs: ["vara"],
          informationalSelection: {
            selectionMode: "manual",
            primaryCategory: "History",
            supportingCategories: ["Science", "Technology", "Education"],
            primaryPresentationStyle: "documentary",
            supportingPresentationStyle: null,
            aiRecommendation: null,
            ownerOverridden: false,
          },
        }),
      })
    );
    expect(badCreateRes.status).toBe(400);
    expect(mockCreateProjectWithSeriesAndEpisode).not.toHaveBeenCalled();

    // B. Accept valid AI Auto selection on POST /api/creative/projects -> HTTP 201 ($0.00)
    const validAuto = buildAutoInformationalSelection({
      title: "Perkembangan Teknologi Nuklir",
      ideaPrompt: "Sejarah perkembangan teknologi nuklir dan dampaknya terhadap energi modern.",
      language: "id",
    });
    mockCreateProjectWithSeriesAndEpisode.mockResolvedValueOnce({
      project: { id: PROJECT_ID, title: "Perkembangan Teknologi Nuklir", informationalSelection: validAuto },
      series: null,
      episode: null,
    });
    const okCreateRes = await projectsRoute.POST(
      new NextRequest("http://localhost/api/creative/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Perkembangan Teknologi Nuklir",
          ideaPrompt: "Sejarah perkembangan teknologi nuklir dan dampaknya terhadap energi modern.",
          contentType: "informational",
          genres: ["History", "Science", "Technology"],
          platform: "youtube",
          presenterSlug: "vara",
          mainCastSlugs: ["vara"],
          informationalCategory: validAuto.primaryCategory,
          presentationStyle: validAuto.primaryPresentationStyle,
          informationalSelection: validAuto,
        }),
      })
    );
    expect(okCreateRes.status).toBe(201);
    expect(mockCreateProjectWithSeriesAndEpisode).toHaveBeenCalledTimes(1);

    // C. Reject duplicate supporting presentation style on POST /api/creative/cast -> HTTP 400
    const badCastRes = await castRoute.POST(
      new NextRequest("http://localhost/api/creative/cast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          presenterSlug: "vara",
          mainCastSlugs: ["vara"],
          informationalSelection: {
            selectionMode: "manual",
            primaryCategory: "History",
            supportingCategories: ["Science"],
            primaryPresentationStyle: "timeline",
            supportingPresentationStyle: "timeline",
            aiRecommendation: null,
            ownerOverridden: false,
          },
        }),
      })
    );
    expect(badCastRes.status).toBe(400);
    expect(mockUpdateProjectCast).not.toHaveBeenCalled();

    // D. Accept owner override in Creative Review via POST /api/creative/cast -> HTTP 200 ($0.00)
    const ownerOverride: InformationalContentSelection = {
      ...validAuto,
      primaryCategory: "Technology",
      supportingCategories: ["History"],
      primaryPresentationStyle: "case_study",
      supportingPresentationStyle: "explainer",
      ownerOverridden: true,
    };
    mockUpdateProjectCast.mockResolvedValueOnce({
      id: PROJECT_ID,
      informationalSelection: ownerOverride,
    });
    const okCastRes = await castRoute.POST(
      new NextRequest("http://localhost/api/creative/cast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          presenterSlug: "vara",
          mainCastSlugs: ["vara"],
          informationalSelection: ownerOverride,
        }),
      })
    );
    expect(okCastRes.status).toBe(200);
    expect(mockUpdateProjectCast).toHaveBeenCalledTimes(1);
  });
});
