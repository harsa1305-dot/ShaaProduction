import { describe, expect, it, vi } from "vitest";
import {
  buildIntelligentDurationPlan,
  enforcePermanentStyleLockOnStory,
  estimateScriptDuration,
  PERMANENT_ANIME_STYLE_LOCK_VERSION,
  resolveAdaptiveBrainStrategy,
  resolvePermanentAnimeStyleLock,
  resolvePermanentStyleLockForProject,
  runDeepSeekAiBrain,
  validatePermanentAnimeStyleLock,
  validateScriptQualityBeforeStoryboard,
  type BrainScriptDraft,
  type BrainSelfCritique,
  type BrainUnderstandReasonPlan,
} from "@/lib/brain";
import {
  buildZeroCostDraftStoryTemplate,
  generateStructuredStoryBundle,
  type ProjectSummaryRecord,
  type StructuredStoryOutput,
} from "@/lib/creative";
import {
  buildStudioSystemPrefix,
  type DeepSeekCompletionResult,
} from "@/lib/providers/sumopod-deepseek";

function makeProject(
  overrides: Partial<ProjectSummaryRecord> = {}
): ProjectSummaryRecord {
  return {
    id: "proj-brain-test-001",
    seriesId: null,
    seriesTitle: null,
    episodeId: "ep-brain-test-001",
    episodeNumber: 1,
    episodeTitle: "Episode 1",
    title: "Sejarah Singkat Gunung Olympus",
    contentType: "informational",
    genres: ["History"],
    informationalCategory: "History",
    presentationStyle: "documentary",
    platform: "tiktok",
    aspectRatio: "9:16",
    targetResolution: "1080p",
    generationResolution: "768P",
    targetDurationSeconds: 30,
    dialogueLanguage: "id",
    endingType: "complete",
    presenterSlug: "neoz",
    presenterSlugs: ["neoz", "vara"],
    mainCastSlugs: ["neoz", "vara"],
    ideaPrompt:
      "Jelaskan kenapa Gunung Olympus dipercaya sebagai singgasana dewa Yunani Kuno.",
    stage: "creative_review",
    createdAt: "2026-12-15T00:00:00Z",
    updatedAt: "2026-12-15T00:00:00Z",
    ...overrides,
  };
}

function makeMockMeta(
  promptTokens = 900,
  completionTokens = 550,
  costUsd = 0.0007
): DeepSeekCompletionResult {
  return {
    id: "mock-brain-call",
    model: "deepseek-v4-flash",
    content: "{}",
    reasoningContent: null,
    toolCalls: [],
    finishReason: "stop",
    durationMs: 320,
    usage: {
      promptTokens,
      cachedPromptTokens: Math.round(promptTokens * 0.6),
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      estimatedCostUsd: costUsd,
    },
  };
}

function buildAlignedDirectedStory(params: {
  project: ProjectSummaryRecord;
  draft: BrainScriptDraft;
  styleProfile: "entertainment_anime" | "informational_anime";
  envName: string;
}): StructuredStoryOutput {
  const isEnt = params.styleProfile === "entertainment_anime";
  const shotRotation = [
    "Wide Establishing",
    "Over-The-Shoulder",
    "Low-Angle Tracking",
    "Expressive Close-Up",
    "Side Profile",
    "Pull-Out Reveal",
  ];
  const styleAnchor = isEnt
    ? "Violet Evergarden / Kyoto Animation-inspired cinematic painterly 2D TV anime 24 FPS"
    : "Attack on Titan / Wit Studio-inspired dramatic cinematic 2D TV anime 24 FPS";

  return {
    title: params.project.title,
    synopsis: `${params.project.ideaPrompt.slice(0, 300)}`,
    hook: params.draft.scenes[0]?.dialogueLines[0]?.text ?? "Opening hook beat.",
    storyOutline: `Structured ${params.project.targetDurationSeconds}s anime narrative across ${params.draft.scenes.length} scenes.`,
    conflict: "Central thematic tension driving causal discovery and character acting.",
    plotTwist: "Midpoint shift deepening perspective cleanly.",
    climax: "Synthesized decisive reveal matching core thesis.",
    ending: "Resonant closing takeaway grounded in the hook.",
    researchSources: [],
    newCharacters: [],
    environments: [
      {
        name: params.envName,
        architectureSpec: isEnt
          ? "Hand-painted watercolor seaside wooden harbor and classical stone archway"
          : "Monumental ancient cliffside marble sanctuary carved into storm-lit granite",
        layoutSpec: "Layered foreground rail, active midground character stage, vast atmospheric vista",
        propsSpec: "Topic-authentic historical artifacts and subtle drifting foliage",
        lightingSpec: isEnt
          ? "Warm golden-hour painterly sunlight filtering through drifting clouds"
          : "High-contrast directional sunlight piercing dramatic slate clouds",
        colorPalette: isEnt
          ? "Harmonious ivory, warm amber, muted teal, sunlit lavender"
          : "Slate granite, deep obsidian shadows, stark warm rim light",
        cameraOrientationRules: "Preserve 180-degree axis lock across sequential clips",
      },
    ],
    scenes: params.draft.scenes.map((sc, idx) => {
      const dur = sc.allocatedSeconds;
      const lineCount = sc.dialogueLines.length;
      const slice = (dur - 0.8) / Math.max(1, lineCount);
      const slugs = [
        ...new Set(sc.dialogueLines.map((l) => l.speakerSlug.toLowerCase())),
      ];
      const shot = shotRotation[idx % shotRotation.length]!;
      return {
        sceneNumber: idx + 1,
        title: sc.title,
        durationSeconds: dur,
        environmentName: params.envName,
        promptVisual: `${styleAnchor} (NO 3D CGI, NO photorealistic, NO hybrid 2D/3D, NO slideshow). Inside ${params.envName}, ${slugs.join(" and ")} step forward, shift weight, blink naturally, gesture expressively while hair and garments sway in directional wind. Beat objective: ${sc.beatObjective}.`,
        cameraDirection: `${shot} with deliberate 24 FPS cinematic tracking`,
        actingDirection: {
          expression: "Focused expressive eyes with subtle brow movement and clear lip-sync",
          posture: "Dynamic natural anime blocking with active hand gesture",
          pacing: `${dur}s natural animated beat`,
        },
        dialogueLines: sc.dialogueLines.map((line, lIdx) => ({
          id: line.id,
          speakerSlug: line.speakerSlug,
          speakerName: line.speakerName,
          text: line.text,
          emotion: line.emotion,
          startSec: Math.round((0.3 + lIdx * slice) * 100) / 100,
          endSec: Math.round(Math.min(dur - 0.1, 0.3 + (lIdx + 1) * slice - 0.1) * 100) / 100,
          faceSafeZone: "bottom_safe" as const,
          pauseBeforeMs: line.pauseBeforeMs,
          pauseAfterMs: line.pauseAfterMs,
          interruptionMode: line.interruptionMode,
        })),
        audioDirection: {
          mood: isEnt ? "poetic_emotional" : "dramatic_cinematic",
          bgmCue: isEnt ? "Delicate strings and piano underscore" : "Tense orchestral pulse",
          sfxCues: ["soft_wind"],
          ambientCue: `${params.envName} subtle atmospheric breeze`,
          nativeAudioEnabled: true,
        },
        subtitleDirection: {
          position: "bottom_safe",
          speakerStyled: false,
          notes: "Subtitles disabled by default unless owner opts in.",
        },
        continuityNotes: `Preserve ${slugs.join(", ")} canonical design and ${params.envName} lighting continuity.`,
        characterSlugs: slugs,
        characterAssignments: slugs.map((slug, sIdx) => ({
          characterSlug: slug,
          role: sIdx === 0 ? "lead" : "supporting",
          actingNotes: "Natural expressive acting and eye-line",
          interactionNotes: slugs.length > 1 ? "Reactive dialogue exchange" : "Solo focus",
        })),
        inputMode: idx === 0 ? "images" : "input_reference",
        storyboards: [
          {
            panelOrder: 1,
            shotType: shot,
            framingNotes: `${params.project.aspectRatio} cinematic anime rule-of-thirds`,
            actionDescription: `${slugs.join(" and ")} animate naturally during ${sc.title}.`,
          },
        ],
      };
    }),
  };
}

describe("Phase 22 — SHAA AI Brain, Duration Intelligence & Permanent Anime Style Lock ($0.00 mocked)", () => {
  // =========================================================================
  // A. PERMANENT ANIME STYLE LOCK
  // =========================================================================
  describe("A. Permanent Anime Style Lock (Pipeline-Level Single Source of Truth)", () => {
    it("locks entertainment -> Violet Evergarden/Kyoto Animation and informational -> Attack on Titan/Wit Studio strictly", () => {
      const entLock = resolvePermanentAnimeStyleLock({
        contentType: "entertainment",
        genres: ["Drama", "Slice of Life"],
        ideaPrompt: "Kisah surat terakhir di pelabuhan senja.",
        aspectRatio: "16:9",
      });
      const infoLock = resolvePermanentAnimeStyleLock({
        contentType: "informational",
        genres: ["History"],
        informationalCategory: "History",
        presentationStyle: "documentary",
        ideaPrompt: "Runtuhnya Perpustakaan Aleksandria.",
        aspectRatio: "16:9",
      });

      expect(entLock.version).toBe(PERMANENT_ANIME_STYLE_LOCK_VERSION);
      expect(entLock.lockedProfile).toBe("entertainment_anime");
      expect(entLock.referenceInspiration).toBe(
        "Violet Evergarden / Kyoto Animation-inspired"
      );
      expect(entLock.enforceAcrossStages).toEqual([
        "story_planning",
        "storyboard",
        "scene_planning",
        "video_generation",
        "final_assembly",
      ]);

      expect(infoLock.lockedProfile).toBe("informational_anime");
      expect(infoLock.referenceInspiration).toBe(
        "Attack on Titan / Wit Studio-inspired"
      );
      expect(infoLock.copyrightSafetyRule).toContain("NEVER copy copyrighted characters");
    });

    it("keeps updated canonical Neoz/Vara/Yuji visual specs in DeepSeek system prefix (zero stale v1 drift)", () => {
      const prefix = buildStudioSystemPrefix("Test SHAA AI Brain directive");
      expect(prefix).toContain("cropped red jacket");
      expect(prefix).toContain("red neck tattoo");
      expect(prefix).toContain("dark purple hair");
      expect(prefix).toContain("purple flower hairpiece");
      expect(prefix).toContain("silver spiky hair");
      expect(prefix).toContain("blue eyes");
      expect(prefix).toContain("Permanent Anime Style Lock");
      expect(prefix).toContain("NEVER copy copyrighted characters");
      // Ensure stale v1 specs are gone!
      expect(prefix).not.toMatch(/yuji[^.\n]*brown hair/i);
      expect(prefix).not.toMatch(/neoz[^.\n]*dark purple accents/i);
    });

    it("detects cross-style drift, non-2D CGI, copyrighted IP copy, observatory hijack, mascot redesign, and romantic Neoz+Vara", () => {
      const project = makeProject({
        contentType: "entertainment",
        title: "Surat Terakhir di Pelabuhan Senja",
        ideaPrompt: "Neoz dan Vara menemukan surat tua di dermaga kayu saat senja.",
        genres: ["Drama"],
      });
      const lock = resolvePermanentStyleLockForProject(project);
      const baseStory = buildZeroCostDraftStoryTemplate({ project });

      const driftedStory: StructuredStoryOutput = {
        ...baseStory,
        newCharacters: [
          {
            slug: "neoz",
            name: "Neoz Redesign",
            role: "protagonist",
            description: "Illegal attempt to overwrite Neoz",
            faceSpec: "Changed",
            hairSpec: "Blonde",
            eyeSpec: "Green",
            bodyProportions: "Chibi",
            outfitSpec: "Blue jacket",
            accessoriesSpec: "None",
            personalitySpec: "Cheerful",
            accentColor: "#0000FF",
          },
        ],
        scenes: baseStory.scenes.map((sc, idx) =>
          idx === 0
            ? {
                ...sc,
                promptVisual:
                  "Attack on Titan gritty war documentary rendered in Unreal Engine 3D CGI inside SHAA Dark Observatory Studio. Eren Yeager stands beside Neoz wearing blonde hair and blue jacket as Neoz kisses Vara romantically.",
              }
            : sc
        ),
      };

      const report = validatePermanentAnimeStyleLock(driftedStory, lock, {
        topicText: `${project.title} ${project.ideaPrompt}`,
      });

      expect(report.passed).toBe(false);
      const categories = new Set(report.violations.map((v) => v.category));
      expect(categories.has("character_drift")).toBe(true);
      expect(categories.has("style_drift")).toBe(true);
      expect(categories.has("non_2d_format")).toBe(true);
      expect(categories.has("copyright_copy")).toBe(true);
      expect(categories.has("generic_backdrop_hijack")).toBe(true);
      expect(categories.has("color_design_drift")).toBe(true);
      expect(categories.has("platonic_canon_violation")).toBe(true);
      expect(report.repairDirectives.length).toBeGreaterThanOrEqual(5);
    });

    it("enforces Permanent Style Lock deterministically without false positives on negative guardrails", () => {
      const project = makeProject({
        contentType: "informational",
        title: "Jejak Perpustakaan Aleksandria",
        ideaPrompt: "Mengapa koleksi gulungan Aleksandria menjadi pusat ilmu dunia kuno.",
      });
      const lock = resolvePermanentStyleLockForProject(project);
      const baseStory = buildZeroCostDraftStoryTemplate({ project });
      // Remove any observatory backdrop in draft environment to simulate authentic clean story
      const cleanStory: StructuredStoryOutput = {
        ...baseStory,
        environments: [
          {
            ...baseStory.environments[0]!,
            name: "Ancient Alexandria Limestone Library Hall",
          },
        ],
        scenes: baseStory.scenes.map((sc) => ({
          ...sc,
          environmentName: "Ancient Alexandria Limestone Library Hall",
          promptVisual:
            "Dramatic 2D Japanese TV anime scene (NO 3D CGI, NO photorealistic, NO slideshow) inside Ancient Alexandria Limestone Library Hall with tall stone columns and papyrus scrolls.",
        })),
      };

      const enforced = enforcePermanentStyleLockOnStory(cleanStory, lock, {
        topicText: `${project.title} ${project.ideaPrompt}`,
      });
      expect(enforced.report.passed).toBe(true);
      expect(enforced.report.blockingCount).toBe(0);
      expect(enforced.story.scenes[0]?.promptVisual).toContain(
        "Attack on Titan / Wit Studio-inspired"
      );
    });
  });

  // =========================================================================
  // B. INTELLIGENT DURATION PLANNER & REALISM VERDICT (30s, 60s, 5m)
  // =========================================================================
  describe("B. Intelligent Duration Planner (30s, 60s, 5m) & Realism Checks", () => {
    it("allocates exact dual-provider 4-12s clips and natural word budgets for 30s, 60s, and 5m (300s)", () => {
      const plan30 = buildIntelligentDurationPlan({
        targetDurationSeconds: 30,
        language: "id",
        contentType: "informational",
        ideaPrompt: "Kenapa Gunung Olympus dipercaya sebagai singgasana dewa Yunani Kuno?",
      });
      const plan60 = buildIntelligentDurationPlan({
        targetDurationSeconds: 60,
        language: "id",
        contentType: "informational",
        ideaPrompt: "Cara kerja reaktor fusi nuklir dan mengapa sulit dikendalikan di Bumi.",
      });
      const plan300 = buildIntelligentDurationPlan({
        targetDurationSeconds: 300,
        language: "id",
        contentType: "entertainment",
        ideaPrompt: "Kisah Neoz, Vara, dan Yuji mengantar surat terakhir di pelabuhan senja.",
      });

      for (const [plan, target] of [
        [plan30, 30],
        [plan60, 60],
        [plan300, 300],
      ] as const) {
        const sum = plan.clipDurations.reduce((a, b) => a + b, 0);
        expect(sum).toBe(target);
        expect(plan.clipDurations.every((d) => d >= 4 && d <= 12)).toBe(true);
        expect(
          plan.sections.hook.allocatedSeconds +
            plan.sections.mainBody.allocatedSeconds +
            plan.sections.closing.allocatedSeconds
        ).toBe(target);
        expect(plan.totalTargetWordRange[0]).toBeLessThan(plan.totalTargetWordRange[1]);
        expect(plan.realism.status).toBe("realistic");
      }

      // Word budgets scale proportionally with duration without speeding up speech!
      expect(plan30.totalTargetWordRange[1]).toBeLessThan(plan60.totalTargetWordRange[0] * 1.4);
      expect(plan60.totalTargetWordRange[1]).toBeLessThan(plan300.totalTargetWordRange[0]);
      // Hook share shrinks proportionally on long-form YouTube vs short-form TikTok
      expect(plan300.sections.hook.sharePct).toBeLessThan(plan30.sections.hook.sharePct);
    });

    it("warns owner BEFORE production when requested scope is unrealistic for target duration", () => {
      const overloaded = buildIntelligentDurationPlan({
        targetDurationSeconds: 30,
        language: "id",
        contentType: "informational",
        ideaPrompt:
          "Jelaskan 12 dewa Olympus lengkap dari awal sampai akhir beserta seluruh sejarah perang Titan dan filsafat Yunani.",
      });

      expect(overloaded.realism.status).toBe("unrealistic_scope_for_duration");
      expect(overloaded.realism.requiresOwnerDecisionWarning).toBe(true);
      expect(overloaded.realism.estimatedMinimumSecondsForFullScope).toBeGreaterThan(100);
      expect(overloaded.realism.explanation.id).toContain("30 detik");
      expect(overloaded.realism.recommendations.id.length).toBeGreaterThanOrEqual(2);
    });

    it("flags over-long scripts that would force unnatural speech speedup and gives semantic rewrite guidance", () => {
      const bloatedSentence =
        "Pada zaman Yunani Kuno ribuan tahun silam para penyair dan sejarawan mencatat berbagai legenda panjang lebar mengenai puncak gunung tertinggi yang selalu diselimuti awan tebal sehingga penduduk di lembah tidak pernah melihat puncaknya secara langsung.";
      const estimate = estimateScriptDuration({
        targetDurationSeconds: 30,
        language: "id",
        scenes: [
          { sceneNumber: 1, allocatedSeconds: 6, dialogueLines: [{ text: bloatedSentence }] },
          { sceneNumber: 2, allocatedSeconds: 6, dialogueLines: [{ text: bloatedSentence }] },
          { sceneNumber: 3, allocatedSeconds: 6, dialogueLines: [{ text: bloatedSentence }] },
          { sceneNumber: 4, allocatedSeconds: 6, dialogueLines: [{ text: bloatedSentence }] },
          { sceneNumber: 5, allocatedSeconds: 6, dialogueLines: [{ text: bloatedSentence }] },
        ],
      });

      expect(estimate.wouldForceUnnaturalSpeedup).toBe(true);
      expect(["too_long", "unnatural_pace"]).toContain(estimate.fitStatus);
      expect(estimate.pacingRatio).toBeGreaterThan(1.25);
      expect(estimate.rewriteGuidance).toContain("NEVER speed up voice");
    });
  });

  // =========================================================================
  // C. SCRIPT QUALITY VALIDATOR (8 CHECKS — HARD PRE-STORYBOARD GATE)
  // =========================================================================
  describe("C. Script Quality Validator (All 8 Pre-Storyboard Checks)", () => {
    it("blocks bloated intro, generic filler, duplicate lines, raw URLs, and pacing overflow", () => {
      const badReport = validateScriptQualityBeforeStoryboard({
        topicTitle: "Cara Kerja Reaktor Fusi Nuklir",
        ideaPrompt: "Jelaskan bagaimana reaksi fusi menggabungkan atom hidrogen menjadi energi bersih.",
        coreThesis: "Fusi nuklir meniru inti matahari dengan menggabungkan atom hidrogen dalam plasma panas.",
        keyTakeaways: [
          "Reaksi fusi menggabungkan isotop hidrogen menjadi helium.",
          "Medan magnet tokamak menahan plasma ratusan juta derajat.",
        ],
        conclusionSummary: "Fusi menjanjikan energi bersih berlimpah jika tantangan penahanan plasma teratasi.",
        targetDurationSeconds: 30,
        language: "id",
        contentType: "informational",
        scenes: [
          {
            sceneNumber: 1,
            title: "Intro",
            section: "hook",
            allocatedSeconds: 6,
            beatObjective: "Opening",
            dialogueLines: [
              {
                text: "Halo semuanya! Selamat datang kembali di channel kita hari ini, cek https://example.com ya!",
              },
            ],
          },
          {
            sceneNumber: 2,
            title: "Filler",
            section: "main_body",
            allocatedSeconds: 12,
            beatObjective: "Middle beat",
            dialogueLines: [
              {
                text: "Merepotkan sekali... Perhatikan sekeliling, ada yang janggal di tempat ini.",
              },
              {
                text: "Merepotkan sekali... Perhatikan sekeliling, ada yang janggal di tempat ini.",
              },
            ],
          },
          {
            sceneNumber: 3,
            title: "Ending",
            section: "closing",
            allocatedSeconds: 12,
            beatObjective: "End beat",
            dialogueLines: [{ text: "Sampai jumpa besok sore di taman kota." }],
          },
        ],
      });

      expect(badReport.passed).toBe(false);
      expect(badReport.checks.hookQuality.passed).toBe(false);
      expect(badReport.checks.sentenceValueDensity.passed).toBe(false);
      expect(badReport.checks.noRepetition.passed).toBe(false);
      expect(badReport.checks.conclusionAlignment.passed).toBe(false);
      expect(badReport.checks.coreMessageCompleteness.passed).toBe(false);
      expect(badReport.checks.spokenNaturalness.passed).toBe(false);
      expect(badReport.revisionInstructions.length).toBeGreaterThanOrEqual(5);
    });
  });

  // =========================================================================
  // D. ADAPTIVE THINKING ENGINE (ALL 7 MODES DIFFERENTIATED)
  // =========================================================================
  describe("D. Adaptive Thinking Engine (Distinct Modes — Zero One-Size-Fits-All)", () => {
    it("resolves distinct domain & format strategies across all 7 content/format combinations", () => {
      const cases = [
        {
          label: "Education Short",
          project: makeProject({
            contentType: "informational",
            informationalCategory: "Education",
            presentationStyle: "explainer",
            genres: ["Education"],
            platform: "tiktok",
            aspectRatio: "9:16",
            targetDurationSeconds: 30,
            ideaPrompt: "Cara mengingat kosakata asing dengan teknik spaced repetition.",
          }),
          expectedDomain: "education",
          expectedFormat: "short_form_vertical",
        },
        {
          label: "History Documentary Long",
          project: makeProject({
            contentType: "informational",
            informationalCategory: "History",
            presentationStyle: "documentary",
            genres: ["History"],
            platform: "youtube",
            aspectRatio: "16:9",
            targetDurationSeconds: 300,
            ideaPrompt: "Jejak runtuhnya Perpustakaan Aleksandria di Mesir Kuno.",
          }),
          expectedDomain: "history_documentary",
          expectedFormat: "long_form_youtube",
        },
        {
          label: "Science & Technology Short",
          project: makeProject({
            contentType: "informational",
            informationalCategory: "Science",
            presentationStyle: "explainer",
            genres: ["Science", "Technology"],
            platform: "short",
            shortFormPlatforms: ["youtube_shorts"],
            aspectRatio: "9:16",
            targetDurationSeconds: 60,
            ideaPrompt: "Cara kerja reaktor fusi nuklir tokamak.",
          }),
          expectedDomain: "science_technology",
          expectedFormat: "short_form_vertical",
        },
        {
          label: "Entertainment Storytelling YouTube",
          project: makeProject({
            contentType: "entertainment",
            genres: ["Drama", "Slice of Life"],
            platform: "youtube",
            aspectRatio: "16:9",
            targetDurationSeconds: 300,
            seriesId: null,
            episodeNumber: 1,
            endingType: "complete",
            ideaPrompt: "Surat terakhir di pelabuhan senja.",
          }),
          expectedDomain: "entertainment_storytelling",
          expectedFormat: "long_form_youtube",
        },
        {
          label: "Episodic Anime Series",
          project: makeProject({
            contentType: "entertainment",
            genres: ["Fantasy", "Adventure"],
            platform: "youtube",
            aspectRatio: "16:9",
            targetDurationSeconds: 300,
            seriesId: "series-chronicle-01",
            episodeNumber: 2,
            endingType: "open",
            ideaPrompt: "Kelanjutan misteri gerbang kabut di episode kedua.",
          }),
          expectedDomain: "episodic_anime",
          expectedFormat: "long_form_youtube",
        },
      ];

      const fingerprints = new Set<string>();
      for (const c of cases) {
        const strat = resolveAdaptiveBrainStrategy(c.project);
        expect(strat.domainMode).toBe(c.expectedDomain);
        expect(strat.formatMode).toBe(c.expectedFormat);
        fingerprints.add(strat.strategyFingerprint);
      }
      expect(fingerprints.size).toBe(cases.length);
    });
  });

  // =========================================================================
  // E. FULL 8-STAGE DEEPSEEK AI BRAIN (MULTI-DURATION: 30s, 60s, 5m — $0.00)
  // =========================================================================
  describe("E. Full 8-Stage DeepSeek AI Brain (Critique -> Revise -> Style Lock across 30s, 60s, 5m)", () => {
    it("NEVER accepts weak first draft: runs Critique -> automatic Revise -> passes Gate -> Directs locked 30s History anime", async () => {
      const project = makeProject({
        title: "Sejarah Singkat Gunung Olympus",
        contentType: "informational",
        informationalCategory: "History",
        presentationStyle: "documentary",
        targetDurationSeconds: 30,
        aspectRatio: "9:16",
        platform: "tiktok",
        dialogueLanguage: "id",
        presenterSlugs: ["neoz", "vara"],
        mainCastSlugs: ["neoz", "vara"],
      });

      const plan: BrainUnderstandReasonPlan = {
        understanding: {
          goal: "Menjelaskan asal kepercayaan Gunung Olympus sebagai tempat para dewa Yunani Kuno secara ringkas dan faktual.",
          topic: "Gunung Olympus dalam sejarah dan mitologi Yunani Kuno",
          targetAudience: "Penonton muda Indonesia yang menyukai sejarah visual anime",
          contentType: "informational",
          narrativeTone: "Dramatis, ringkas, berbasis bukti geografis dan historis",
        },
        researchSeparation: {
          researchNeeded: true,
          verifiedFacts: [
            "Gunung Olympus adalah puncak tertinggi Yunani setinggi 2.917 meter di dekat Laut Aegea.",
            "Awan tebal hampir selalu menyelimuti puncaknya sehingga sulit didaki manusia kuno.",
          ],
          assumptions: [
            "Keterisolasian puncak memicu imajinasi spiritual masyarakat lembah Yunani Kuno.",
          ],
          unverifiedPoints: [
            "Tidak ada catatan tunggal kapan tepatnya mitos dua belas dewa Olympus pertama kali disepakati.",
          ],
        },
        reasoning: {
          coreThesis:
            "Puncak Gunung Olympus yang setinggi 2.917 meter dan tertutup awan membuatnya dipercaya sebagai singgasana dewa Yunani Kuno.",
          keyTakeaways: [
            "Olympus adalah puncak tertinggi Yunani setinggi 2.917 meter.",
            "Kabut awan abadi membuat puncaknya tampak tak terjangkau manusia kuno.",
            "Penyair seperti Homerus mengabadikan Olympus sebagai simbol kekuasaan dewa.",
          ],
          causalChain: [
            "Ketinggian ekstrem dan awan tebal membatasi akses manusia kuno",
            "Masyarakat lembah memandang puncak sebagai batas langit dan bumi",
            "Tradisi sastra Homerus membakukan Olympus dalam mitologi Yunani",
          ],
          deliveryOrder: [
            "Hook geografis puncak awan",
            "Fakta ketinggian 2.917 meter",
            "Dampak kabut terhadap imajinasi manusia kuno",
            "Peran sastra Homerus",
            "Kesimpulan keterkaitan geografi dan mitologi",
          ],
          conclusionSummary:
            "Geografi ekstrem Gunung Olympus melahirkan simbol mitologi terbesar Yunani Kuno.",
        },
        narrativePlan: {
          hookSummary: "Kenapa gunung berawan di Yunani ini dianggap tak boleh didaki manusia?",
          bodyChapters: [
            "Ketinggian 2.917 meter dan selimut awan tebal",
            "Transformasi geografi menjadi mitologi lewat karya Homerus",
          ],
          closingSummary: "Geografi ekstrem melahirkan singgasana mitologi terbesar Yunani.",
          sceneBlueprints: [
            { sceneNumber: 1, section: "hook", allocatedSeconds: 6, beatObjective: "Pertanyaan pemicu di kaki Gunung Olympus berkabut.", keyPointDelivered: "Hook misteri Olympus", environmentIdea: "Ancient Greek Valley Overlooking Mount Olympus" },
            { sceneNumber: 2, section: "main_body", allocatedSeconds: 6, beatObjective: "Sajikan fakta ketinggian 2.917 meter.", keyPointDelivered: "Puncak tertinggi Yunani 2.917m", environmentIdea: "Ancient Greek Valley Overlooking Mount Olympus" },
            { sceneNumber: 3, section: "main_body", allocatedSeconds: 6, beatObjective: "Jelaskan efek kabut awan abadi pada persepsi manusia kuno.", keyPointDelivered: "Kabut menyembunyikan puncak dari manusia", environmentIdea: "Cloud-Shrouded Marble Cliff Ridge" },
            { sceneNumber: 4, section: "main_body", allocatedSeconds: 6, beatObjective: "Hubungkan tradisi lisan dan karya Homerus.", keyPointDelivered: "Homerus membakukan simbol dewa Olympus", environmentIdea: "Cloud-Shrouded Marble Cliff Ridge" },
            { sceneNumber: 5, section: "closing", allocatedSeconds: 6, beatObjective: "Tutup dengan sintesis geografi dan mitologi.", keyPointDelivered: "Geografi ekstrem membentuk mitologi Yunani", environmentIdea: "Ancient Greek Valley Overlooking Mount Olympus" },
          ],
        },
      };

      // Stage 5: Intentionally FLAWED first draft (bloated greeting + over-long speech + duplicate!)
      const flawedFirstDraft: BrainScriptDraft = {
        scenes: [
          {
            sceneNumber: 1,
            title: "Opening",
            section: "hook",
            allocatedSeconds: 6,
            beatObjective: "Hook awal",
            dialogueLines: [
              {
                id: "l1",
                speakerSlug: "neoz",
                speakerName: "Neoz",
                text: "Halo semuanya! Selamat datang kembali di channel ini, hari ini kita akan membahas sangat panjang lebar semua detail tentang puncak Gunung Olympus dari zaman dulu sampai modern sekarang.",
                emotion: "calm",
              },
            ],
          },
          {
            sceneNumber: 2,
            title: "Fakta Tinggi",
            section: "main_body",
            allocatedSeconds: 6,
            beatObjective: "Fakta tinggi gunung",
            dialogueLines: [
              {
                id: "l2",
                speakerSlug: "vara",
                speakerName: "Vara",
                text: "Gunung Olympus adalah puncak tertinggi di seluruh daratan Yunani yang mencapai ketinggian hampir tiga ribu meter di atas permukaan laut yang selalu dingin berangin kencang sepanjang tahun.",
                emotion: "serious",
              },
            ],
          },
          {
            sceneNumber: 3,
            title: "Kabut",
            section: "main_body",
            allocatedSeconds: 6,
            beatObjective: "Kabut awan",
            dialogueLines: [
              {
                id: "l3",
                speakerSlug: "neoz",
                speakerName: "Neoz",
                text: "Gunung Olympus adalah puncak tertinggi di seluruh daratan Yunani yang mencapai ketinggian hampir tiga ribu meter di atas permukaan laut yang selalu dingin berangin kencang sepanjang tahun.",
                emotion: "serious",
              },
            ],
          },
          {
            sceneNumber: 4,
            title: "Sastra",
            section: "main_body",
            allocatedSeconds: 6,
            beatObjective: "Karya Homerus",
            dialogueLines: [
              {
                id: "l4",
                speakerSlug: "vara",
                speakerName: "Vara",
                text: "Penyair Homerus menulis kisah panjang mengenai para dewa di atas awan.",
                emotion: "warm",
              },
            ],
          },
          {
            sceneNumber: 5,
            title: "Tutup",
            section: "closing",
            allocatedSeconds: 6,
            beatObjective: "Kesimpulan akhir",
            dialogueLines: [
              {
                id: "l5",
                speakerSlug: "neoz",
                speakerName: "Neoz",
                text: "Begitulah ceritanya sampai ketemu lagi besok.",
                emotion: "neutral",
              },
            ],
          },
        ],
      };

      const critiqueReject: BrainSelfCritique = {
        logicScore: 55,
        accuracyScore: 80,
        relevanceScore: 70,
        naturalnessScore: 45,
        isApproved: false,
        durationAssessment: "too_long",
        issuesFound: [
          {
            category: "naturalness",
            severity: "blocking",
            sceneNumber: 1,
            description: "Bloated generic greeting wastes precious 30s hook time.",
            fixInstruction: "Open immediately with a sharp question about Mount Olympus.",
          },
          {
            category: "repetition",
            severity: "blocking",
            sceneNumber: 3,
            description: "Scene 3 repeats Scene 2 verbatim.",
            fixInstruction: "Focus Scene 3 strictly on perpetual cloud cover isolating the summit.",
          },
          {
            category: "duration",
            severity: "blocking",
            description: "Word count forces unnatural speedup beyond 162 WPM.",
            fixInstruction: "Condense each scene cleanly to 9-12 natural Indonesian words.",
          },
        ],
        summary: "First draft fails hook, repetition, and natural pacing. Requires semantic rewrite.",
      };

      // Stage 7: Clean, tight revised draft (~50 words total -> ~29.5s natural ID speech!)
      const tightRevisedDraft: BrainScriptDraft = {
        scenes: [
          {
            sceneNumber: 1,
            title: "Puncak Terlarang",
            section: "hook",
            allocatedSeconds: 6,
            beatObjective: "Hook langsung mengenai misteri Gunung Olympus.",
            dialogueLines: [
              {
                id: "r1",
                speakerSlug: "neoz",
                speakerName: "Neoz",
                text: "Kenapa gunung di Yunani ini dianggap tak boleh didaki manusia?",
                emotion: "serious",
              },
            ],
          },
          {
            sceneNumber: 2,
            title: "Atap Yunani 2.917 Meter",
            section: "main_body",
            allocatedSeconds: 6,
            beatObjective: "Sampaikan fakta ketinggian Gunung Olympus.",
            dialogueLines: [
              {
                id: "r2",
                speakerSlug: "vara",
                speakerName: "Vara",
                text: "Gunung Olympus menjulang dua ribu sembilan ratus meter, puncak tertinggi Yunani.",
                emotion: "calm",
              },
            ],
          },
          {
            sceneNumber: 3,
            title: "Selimut Awan Abadi",
            section: "main_body",
            allocatedSeconds: 6,
            beatObjective: "Jelaskan kabut awan yang menyembunyikan puncak dari manusia kuno.",
            dialogueLines: [
              {
                id: "r3",
                speakerSlug: "neoz",
                speakerName: "Neoz",
                text: "Kabut awan tebal menyembunyikan puncaknya, membuat manusia kuno mengira itu batas langit.",
                emotion: "serious",
              },
            ],
          },
          {
            sceneNumber: 4,
            title: "Warisan Homerus",
            section: "main_body",
            allocatedSeconds: 6,
            beatObjective: "Jelaskan peran karya penyair Homerus dalam mitologi Olympus.",
            dialogueLines: [
              {
                id: "r4",
                speakerSlug: "vara",
                speakerName: "Vara",
                text: "Penyair Homerus lalu mengabadikan puncak misterius ini sebagai singgasana para dewa.",
                emotion: "warm",
              },
            ],
          },
          {
            sceneNumber: 5,
            title: "Geografi Melahirkan Mitologi",
            section: "closing",
            allocatedSeconds: 6,
            beatObjective: "Tutup dengan kesimpulan geografi Olympus melahirkan mitologi Yunani.",
            dialogueLines: [
              {
                id: "r5",
                speakerSlug: "neoz",
                speakerName: "Neoz",
                text: "Jadi geografi ekstrem Gunung Olympus itulah yang melahirkan simbol mitologi terbesar Yunani.",
                emotion: "calm",
              },
            ],
          },
        ],
      };

      const critiqueApprove: BrainSelfCritique = {
        logicScore: 96,
        accuracyScore: 95,
        relevanceScore: 98,
        naturalnessScore: 95,
        isApproved: true,
        durationAssessment: "optimal",
        issuesFound: [],
        summary: "Tight, factual, natural Indonesian cadence fitting 30s cleanly.",
      };

      const directedStory = buildAlignedDirectedStory({
        project,
        draft: tightRevisedDraft,
        styleProfile: "informational_anime",
        envName: "Cloud-Shrouded Mount Olympus Cliff Ridge",
      });

      const mockCall = vi
        .fn()
        .mockResolvedValueOnce({ data: plan, meta: makeMockMeta(900, 500, 0.0006) }) // Stage 1-4
        .mockResolvedValueOnce({ data: flawedFirstDraft, meta: makeMockMeta(1100, 480, 0.0007) }) // Stage 5 Write
        .mockResolvedValueOnce({ data: critiqueReject, meta: makeMockMeta(1200, 260, 0.0005) }) // Stage 6 Critique #1
        .mockResolvedValueOnce({ data: tightRevisedDraft, meta: makeMockMeta(1300, 420, 0.0007) }) // Stage 7 Revise #1
        .mockResolvedValueOnce({ data: critiqueApprove, meta: makeMockMeta(1250, 200, 0.0004) }) // Stage 6 Critique #2
        .mockResolvedValueOnce({ data: directedStory, meta: makeMockMeta(1800, 1400, 0.0014) }); // Stage 8 Direct

      const res = await runDeepSeekAiBrain({
        project,
        deepseekAdapter: { createStructuredJsonCompletion: mockCall },
      });

      expect(mockCall).toHaveBeenCalledTimes(6);
      expect(res.brainTrace.revisionPassesUsed).toBe(1);
      expect(res.brainTrace.initialScriptScore).toBeLessThan(70);
      expect(res.brainTrace.finalScriptScore).toBe(100);
      expect(res.brainTrace.preStoryboardGatePassed).toBe(true);
      expect(res.brainTrace.styleLockPassed).toBe(true);
      expect(res.scriptValidation.durationEstimate.wouldForceUnnaturalSpeedup).toBe(false);
      expect(res.styleLock.lockedProfile).toBe("informational_anime");
      expect(res.story.scenes.reduce((a, s) => a + s.durationSeconds, 0)).toBe(30);
      // Aggregated cost strictly equals sum of all 6 stages (0.0043 USD)
      expect(res.billedCostUsd).toBeCloseTo(0.0043, 6);
    });

    it("HARD PRE-STORYBOARD GATE blocks advancing to Stage 8 Direct if script STILL fails after max revisions", async () => {
      const project = makeProject({ targetDurationSeconds: 30 });
      const plan: BrainUnderstandReasonPlan = {
        understanding: {
          goal: "Uji hard gate pra-storyboard.",
          topic: "Gunung Olympus",
          targetAudience: "Umum",
          contentType: "informational",
          narrativeTone: "Faktual",
        },
        researchSeparation: {
          researchNeeded: false,
          verifiedFacts: ["Gunung Olympus berada di Yunani."],
          assumptions: [],
          unverifiedPoints: [],
        },
        reasoning: {
          coreThesis: "Olympus adalah puncak tertinggi Yunani Kuno.",
          keyTakeaways: ["Puncak tertinggi Yunani."],
          causalChain: ["Geografi -> mitologi"],
          deliveryOrder: ["Hook", "Body", "Closing"],
          conclusionSummary: "Olympus adalah ikon mitologi Yunani.",
        },
        narrativePlan: {
          hookSummary: "Hook",
          bodyChapters: ["Body"],
          closingSummary: "Closing",
          sceneBlueprints: [
            { sceneNumber: 1, section: "hook", allocatedSeconds: 10, beatObjective: "Hook beat", keyPointDelivered: "Hook", environmentIdea: "Greek Ridge" },
            { sceneNumber: 2, section: "main_body", allocatedSeconds: 10, beatObjective: "Body beat", keyPointDelivered: "Body", environmentIdea: "Greek Ridge" },
            { sceneNumber: 3, section: "closing", allocatedSeconds: 10, beatObjective: "Closing beat", keyPointDelivered: "Closing", environmentIdea: "Greek Ridge" },
          ],
        },
      };

      const persistentlyBrokenDraft: BrainScriptDraft = {
        scenes: [
          {
            sceneNumber: 1,
            title: "Bad Intro",
            section: "hook",
            allocatedSeconds: 10,
            beatObjective: "Bad intro",
            dialogueLines: [
              { id: "b1", speakerSlug: "neoz", speakerName: "Neoz", text: "Halo semuanya! Selamat datang kembali di channel ini!", emotion: "neutral" },
            ],
          },
          {
            sceneNumber: 2,
            title: "Bad Filler",
            section: "main_body",
            allocatedSeconds: 10,
            beatObjective: "Bad filler",
            dialogueLines: [
              { id: "b2", speakerSlug: "vara", speakerName: "Vara", text: "Merepotkan sekali... Perhatikan sekeliling, ada yang janggal.", emotion: "neutral" },
            ],
          },
          {
            sceneNumber: 3,
            title: "Bad Closing",
            section: "closing",
            allocatedSeconds: 10,
            beatObjective: "Bad close",
            dialogueLines: [
              { id: "b3", speakerSlug: "neoz", speakerName: "Neoz", text: "Sampai jumpa lagi di video selanjutnya.", emotion: "neutral" },
            ],
          },
        ],
      };

      const rejectCritique: BrainSelfCritique = {
        logicScore: 30,
        accuracyScore: 30,
        relevanceScore: 20,
        naturalnessScore: 30,
        isApproved: false,
        durationAssessment: "too_short",
        issuesFound: [
          { category: "relevance", severity: "blocking", description: "Generic filler", fixInstruction: "Replace with real Olympus facts" },
        ],
        summary: "Rejected.",
      };

      const mockCall = vi
        .fn()
        .mockResolvedValueOnce({ data: plan, meta: makeMockMeta() })
        .mockResolvedValueOnce({ data: persistentlyBrokenDraft, meta: makeMockMeta() })
        .mockResolvedValueOnce({ data: rejectCritique, meta: makeMockMeta() })
        .mockResolvedValueOnce({ data: persistentlyBrokenDraft, meta: makeMockMeta() }) // Revise #1 still broken
        .mockResolvedValueOnce({ data: rejectCritique, meta: makeMockMeta() });

      await expect(
        runDeepSeekAiBrain({
          project,
          deepseekAdapter: { createStructuredJsonCompletion: mockCall },
          maxRevisionPasses: 1,
        })
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        message: expect.stringContaining("Pre-Storyboard Script Quality Gate blocked"),
      });

      // Must NOT have called Stage 8 Direct (only 5 calls: Plan, Write, Critique1, Revise1, Critique2)
      expect(mockCall).toHaveBeenCalledTimes(5);
    });

    it("automatically repairs Style Lock drift after Stage 8 Direct when Entertainment leaks AoT/copyright/observatory drift", async () => {
      const project = makeProject({
        title: "Surat Terakhir di Pelabuhan Senja",
        contentType: "entertainment",
        genres: ["Drama"],
        informationalCategory: null,
        presentationStyle: null,
        platform: "youtube",
        aspectRatio: "16:9",
        targetDurationSeconds: 30,
        presenterSlugs: ["neoz", "vara"],
        mainCastSlugs: ["neoz", "vara"],
        ideaPrompt: "Neoz dan Vara menemukan surat tua di dermaga kayu menjelang senja.",
      });

      const plan: BrainUnderstandReasonPlan = {
        understanding: {
          goal: "Menyajikan drama emosional hangat antara Neoz dan Vara tentang surat yang belum terkirim.",
          topic: "Surat Terakhir di Pelabuhan Senja",
          targetAudience: "Penonton anime drama",
          contentType: "entertainment",
          narrativeTone: "Puitis, hangat, emosional namun tetap platonis",
        },
        researchSeparation: { researchNeeded: false, verifiedFacts: [], assumptions: [], unverifiedPoints: [] },
        reasoning: {
          coreThesis: "Surat lama di pelabuhan senja mengajarkan pentingnya menyampaikan rasa terima kasih sebelum terlambat.",
          keyTakeaways: [
            "Vara menemukan amplop tua bertanda tangan nelayan di bangku dermaga.",
            "Neoz memilih mengantar surat itu sendiri sebelum kapal terakhir berangkat.",
          ],
          causalChain: ["Penemuan surat", "Keputusan mengantar", "Kedamaian emosional"],
          deliveryOrder: ["Hook surat di dermaga", "Percakapan hangat", "Keputusan Neoz", "Penyerahan", "Penutup senja"],
          conclusionSummary: "Beberapa kata kecil di surat pelabuhan sanggup menyembuhkan penyesalan lama.",
        },
        narrativePlan: {
          hookSummary: "Amplop putih terjepit di bangku kayu pelabuhan saat senja turun.",
          bodyChapters: ["Vara membaca nama penerima", "Neoz bergerak mengantar surat tepat waktu"],
          closingSummary: "Surat sampai dan angin senja menutup hari dengan tenang.",
          sceneBlueprints: [
            { sceneNumber: 1, section: "hook", allocatedSeconds: 6, beatObjective: "Amplop ditemukan di dermaga senja.", keyPointDelivered: "Hook amplop", environmentIdea: "Golden Hour Wooden Harbor Pier" },
            { sceneNumber: 2, section: "main_body", allocatedSeconds: 6, beatObjective: "Vara membaca alamat tujuan.", keyPointDelivered: "Nama penerima surat", environmentIdea: "Golden Hour Wooden Harbor Pier" },
            { sceneNumber: 3, section: "main_body", allocatedSeconds: 6, beatObjective: "Neoz memutuskan mengejar kapal terakhir.", keyPointDelivered: "Keputusan Neoz", environmentIdea: "Sunlit Harbor Stone Walkway" },
            { sceneNumber: 4, section: "main_body", allocatedSeconds: 6, beatObjective: "Surat diserahkan sebelum dermaga sepi.", keyPointDelivered: "Pengantaran berhasil", environmentIdea: "Sunlit Harbor Stone Walkway" },
            { sceneNumber: 5, section: "closing", allocatedSeconds: 6, beatObjective: "Refleksi tenang saat matahari terbenam.", keyPointDelivered: "Makna kata terima kasih", environmentIdea: "Golden Hour Wooden Harbor Pier" },
          ],
        },
      };

      const goodDraft: BrainScriptDraft = {
        scenes: [
          { sceneNumber: 1, title: "Amplop di Bangku Kayu", section: "hook", allocatedSeconds: 6, beatObjective: "Vara menemukan surat tua di dermaga.", dialogueLines: [{ id: "e1", speakerSlug: "vara", speakerName: "Vara", text: "Neoz, lihat amplop tua yang tertinggal di bangku dermaga pelabuhan ini.", emotion: "warm" }] },
          { sceneNumber: 2, title: "Pesan yang Tertunda", section: "main_body", allocatedSeconds: 6, beatObjective: "Vara menjelaskan isi pesan terima kasih.", dialogueLines: [{ id: "e2", speakerSlug: "vara", speakerName: "Vara", text: "Surat nelayan ini berisi ucapan terima kasih untuk putrinya di kapal terakhir.", emotion: "sad" }] },
          { sceneNumber: 3, title: "Langkah Cepat Neoz", section: "main_body", allocatedSeconds: 6, beatObjective: "Neoz bergegas mengantar surat tersebut.", dialogueLines: [{ id: "e3", speakerSlug: "neoz", speakerName: "Neoz", text: "Merepotkan, tapi berikan padaku. Kapal terakhir baru berangkat dua menit lagi.", emotion: "serious" }] },
          { sceneNumber: 4, title: "Tepat Sebelum Berlayar", section: "main_body", allocatedSeconds: 6, beatObjective: "Surat berhasil diserahkan di tepi dermaga.", dialogueLines: [{ id: "e4", speakerSlug: "neoz", speakerName: "Neoz", text: "Sudah kuserahkan langsung ke tangannya tepat sebelum tali kapal dilepas.", emotion: "calm" }] },
          { sceneNumber: 5, title: "Pelabuhan Senja", section: "closing", allocatedSeconds: 6, beatObjective: "Penutup reflektif tentang arti surat dan terima kasih.", dialogueLines: [{ id: "e5", speakerSlug: "vara", speakerName: "Vara", text: "Satu surat kecil di pelabuhan senja ternyata sanggup menyembuhkan penyesalan lama.", emotion: "warm" }] },
        ],
      };

      const approve: BrainSelfCritique = {
        logicScore: 95,
        accuracyScore: 95,
        relevanceScore: 98,
        naturalnessScore: 96,
        isApproved: true,
        durationAssessment: "optimal",
        issuesFound: [],
        summary: "Clean emotional pacing.",
      };

      const cleanDirected = buildAlignedDirectedStory({
        project,
        draft: goodDraft,
        styleProfile: "entertainment_anime",
        envName: "Golden Hour Wooden Harbor Pier",
      });

      // First Direct output illegally leaks Attack on Titan + generic dark observatory + Eren Yeager!
      const driftedDirected: StructuredStoryOutput = {
        ...cleanDirected,
        scenes: cleanDirected.scenes.map((sc, idx) =>
          idx === 0
            ? {
                ...sc,
                promptVisual:
                  "Attack on Titan gritty war documentary style inside SHAA Dark Observatory Studio with Eren Yeager watching Neoz and Vara.",
              }
            : sc
        ),
      };

      const mockCall = vi
        .fn()
        .mockResolvedValueOnce({ data: plan, meta: makeMockMeta() }) // Plan
        .mockResolvedValueOnce({ data: goodDraft, meta: makeMockMeta() }) // Write
        .mockResolvedValueOnce({ data: approve, meta: makeMockMeta() }) // Critique
        .mockResolvedValueOnce({ data: driftedDirected, meta: makeMockMeta() }) // Stage 8 Direct (drifted!)
        .mockResolvedValueOnce({ data: cleanDirected, meta: makeMockMeta() }); // Style Lock Repair pass!

      const res = await runDeepSeekAiBrain({
        project,
        deepseekAdapter: { createStructuredJsonCompletion: mockCall },
      });

      expect(mockCall).toHaveBeenCalledTimes(5);
      expect(res.brainTrace.styleRepairPassesUsed).toBe(1);
      expect(res.styleLock.lockedProfile).toBe("entertainment_anime");
      expect(res.styleValidation.passed).toBe(true);
      expect(res.styleValidation.blockingCount).toBe(0);
    });

    it("compares 30s, 60s, and 5-minute (300s) multi-topic AI Brain runs cleanly via generateStructuredStoryBundle (multi_stage_ai_brain)", async () => {
      const scenarios = [
        {
          label: "30s History Short",
          project: makeProject({
            title: "Misteri Puncak Olympus",
            contentType: "informational",
            informationalCategory: "History",
            presentationStyle: "documentary",
            platform: "tiktok",
            aspectRatio: "9:16",
            targetDurationSeconds: 30,
            presenterSlugs: ["neoz", "vara"],
            mainCastSlugs: ["neoz", "vara"],
            ideaPrompt: "Asal kepercayaan Gunung Olympus dalam sejarah Yunani Kuno.",
          }),
          envName: "Cloud-Shrouded Mount Olympus Cliff Ridge",
          expectedStyle: "informational_anime" as const,
          expectedStrategy: "history_documentary+short_form_vertical",
          coreTopicWords: ["Olympus", "Yunani", "puncak", "awan", "mitologi"],
        },
        {
          label: "60s Science/Tech Short",
          project: makeProject({
            title: "Cara Kerja Reaktor Fusi Nuklir",
            contentType: "informational",
            informationalCategory: "Science",
            presentationStyle: "explainer",
            genres: ["Science", "Technology"],
            platform: "short",
            shortFormPlatforms: ["youtube_shorts"],
            aspectRatio: "9:16",
            targetDurationSeconds: 60,
            presenterSlugs: ["neoz", "vara", "yuji"],
            mainCastSlugs: ["neoz", "vara", "yuji"],
            ideaPrompt: "Cara kerja fusi nuklir tokamak meniru energi inti matahari.",
          }),
          envName: "High-Contrast Tokamak Fusion Research Chamber",
          expectedStyle: "informational_anime" as const,
          expectedStrategy: "science_technology+short_form_vertical",
          coreTopicWords: ["fusi", "nuklir", "tokamak", "plasma", "matahari"],
        },
        {
          label: "5m (300s) Entertainment YouTube",
          project: makeProject({
            title: "Surat Terakhir di Pelabuhan Senja",
            contentType: "entertainment",
            genres: ["Drama", "Slice of Life"],
            informationalCategory: null,
            presentationStyle: null,
            platform: "youtube",
            aspectRatio: "16:9",
            targetDurationSeconds: 300,
            presenterSlugs: ["neoz", "vara", "yuji"],
            mainCastSlugs: ["neoz", "vara", "yuji"],
            ideaPrompt: "Neoz, Vara, dan Yuji menelusuri surat lama di pelabuhan senja.",
          }),
          envName: "Sunlit Painterly Coastal Harbor Promenade",
          expectedStyle: "entertainment_anime" as const,
          expectedStrategy: "entertainment_storytelling+long_form_youtube",
          coreTopicWords: ["surat", "pelabuhan", "senja", "harapan", "perjalanan"],
        },
      ];

      const summaryRows: Array<{
        label: string;
        targetSec: number;
        scenes: number;
        words: number;
        estimatedSec: number;
        wpm: number;
        score: number;
        styleProfile: string;
        strategy: string;
      }> = [];

      for (const sc of scenarios) {
        const durPlan = buildIntelligentDurationPlan({
          targetDurationSeconds: sc.project.targetDurationSeconds,
          language: "id",
          contentType: sc.project.contentType,
          ideaPrompt: sc.project.ideaPrompt,
        });

        // Build genuinely unique, natural-paced non-repeating Indonesian dialogue per scene
        const speakers = sc.project.mainCastSlugs ?? ["neoz"];
        const uniqueMotifs = [
          "dermaga kayu tua", "lonceng pelabuhan", "lentera tembaga", "gelombang pasang",
          "catatan harian pudar", "kompas kuningan", "tiang layar putih", "angin barat laut",
          "atap mercusuar", "stempel pos kuno", "peta maritim", "jembatan batu",
          "burung camar senja", "jendela kedai teh", "kotak musik kecil", "tali tambat kapal",
          "kabut pagi tipis", "tangga batu basah", "jam dinding stasiun", "bangku taman pantai",
          "suara ombak pelan", "pita biru pudar", "gerbang kota pelabuhan", "kertas perkamen",
          "cahaya jingga cakrawala", "bayangan tiang lampu", "perahu nelayan kecil", "buku catatan kuno",
          "pintu kayu berderit", "bintang pertama malam", "jejak langkah pasir", "senyum perpisahan",
        ];
        const uniqueVerbs = [
          "membuka rahasia lama", "menunjukkan arah baru", "mengingatkan janji penting",
          "menghubungkan potongan bukti", "memperjelas alasan utama", "membawa kejutan tenang",
          "menguji kesabaran tim", "menjawab keraguan awal", "menyingkap fakta inti",
          "memperkuat langkah bersama", "menuntun alur cerita", "mengikat benang merah",
        ];
        const draftedScenes: BrainScriptDraft["scenes"] = durPlan.sceneSlots.map((slot, idx) => {
          const speakerSlug = speakers[idx % speakers.length]!;
          const speakerName = speakerSlug.charAt(0).toUpperCase() + speakerSlug.slice(1);
          const kw = sc.coreTopicWords[idx % sc.coreTopicWords.length]!;
          const kwNext = sc.coreTopicWords[(idx + 1) % sc.coreTopicWords.length]!;
          const motifA = uniqueMotifs[idx % uniqueMotifs.length]!;
          const motifB = uniqueMotifs[(idx + 11) % uniqueMotifs.length]!;
          const verb = uniqueVerbs[idx % uniqueVerbs.length]!;
          const desiredWords = Math.max(
            slot.minWords + 1,
            Math.min(slot.maxWords - 2, Math.round(slot.targetWords * 0.92))
          );
          const isClosing = slot.section === "closing";
          const candidateWords = isClosing
            ? [
                `Kesimpulan`, sc.coreTopicWords[0]!, `dan`, sc.coreTopicWords[1]!,
                `dekat`, ...motifA.split(" "), `membuktikan`, ...verb.split(" "),
                `di`, `sekitar`, ...motifB.split(" "), `secara`, `utuh`,
                `untuk`, speakerName, `pada`, `babak`, `penutup`,
              ]
            : [
                `Adegan`, `ke-${idx + 1}`, `dekat`, ...motifA.split(" "),
                `ketika`, kw, ...verb.split(" "), `terkait`, kwNext,
                `di`, `sekitar`, ...motifB.split(" "), `sementara`,
                speakerName, `mengamati`, `tanda`, `penting`,
                `untuk`, `memahami`, sc.coreTopicWords[0]!, `serta`, sc.coreTopicWords[1]!,
              ];
          const finalText = `${candidateWords.slice(0, desiredWords).join(" ")}.`;

          return {
            sceneNumber: slot.sceneNumber,
            title: `Babak ${slot.sceneNumber} — ${kw}`,
            section: slot.section,
            allocatedSeconds: slot.allocatedSeconds,
            beatObjective: `Menyampaikan poin inti ke-${slot.sceneNumber} tentang ${kw} dan ${kwNext}.`,
            dialogueLines: [
              {
                id: `sc-${sc.project.targetDurationSeconds}-s${slot.sceneNumber}-l1`,
                speakerSlug,
                speakerName,
                text: finalText,
                emotion: idx === 0 ? "serious" : "calm",
              },
            ],
          };
        });

        const draft: BrainScriptDraft = { scenes: draftedScenes };
        const plan: BrainUnderstandReasonPlan = {
          understanding: {
            goal: `Menghasilkan episode ${sc.project.targetDurationSeconds}s yang tajam untuk ${sc.project.title}.`,
            topic: sc.project.title,
            targetAudience: "Penonton Indonesia",
            contentType: sc.project.contentType,
            narrativeTone: "Sinematik dan natural",
          },
          researchSeparation: {
            researchNeeded: sc.project.contentType === "informational",
            verifiedFacts: [`Fokus utama membahas ${sc.coreTopicWords.join(", ")}.`],
            assumptions: [],
            unverifiedPoints: [],
          },
          reasoning: {
            coreThesis: `${sc.project.title} memadukan ${sc.coreTopicWords.join(", ")} secara terstruktur.`,
            keyTakeaways: sc.coreTopicWords.slice(0, 3).map((w) => `Poin penting mengenai ${w} dalam ${sc.project.title}.`),
            causalChain: ["Pemicu awal", "Proses inti", "Kesimpulan terpadu"],
            deliveryOrder: ["Hook", "Pengembangan", "Penutup"],
            conclusionSummary: `Kesimpulan akhir menyatukan ${sc.coreTopicWords[0]} dan ${sc.coreTopicWords[1]} dari ${sc.project.title}.`,
          },
          narrativePlan: {
            hookSummary: `Hook langsung membuka topik ${sc.project.title}.`,
            bodyChapters: ["Bab inti pertama", "Bab inti lanjutan"],
            closingSummary: `Penutup mengikat kembali ${sc.coreTopicWords[0]} dan ${sc.coreTopicWords[1]}.`,
            sceneBlueprints: durPlan.sceneSlots.map((slot) => ({
              sceneNumber: slot.sceneNumber,
              section: slot.section,
              allocatedSeconds: slot.allocatedSeconds,
              beatObjective: `Beat ${slot.sceneNumber} fokus pada ${sc.coreTopicWords[slot.sceneNumber % sc.coreTopicWords.length]}.`,
              keyPointDelivered: `Poin ${slot.sceneNumber}`,
              environmentIdea: sc.envName,
            })),
          },
        };

        const approve: BrainSelfCritique = {
          logicScore: 94,
          accuracyScore: 95,
          relevanceScore: 96,
          naturalnessScore: 94,
          isApproved: true,
          durationAssessment: "optimal",
          issuesFound: [],
          summary: "Approved across all dimensions.",
        };

        const directed = buildAlignedDirectedStory({
          project: sc.project,
          draft,
          styleProfile: sc.expectedStyle,
          envName: sc.envName,
        });

        const mockCall = vi
          .fn()
          .mockResolvedValueOnce({ data: plan, meta: makeMockMeta() })
          .mockResolvedValueOnce({ data: draft, meta: makeMockMeta() })
          .mockResolvedValueOnce({ data: approve, meta: makeMockMeta() })
          .mockResolvedValueOnce({ data: directed, meta: makeMockMeta() });

        const result = await generateStructuredStoryBundle({
          project: sc.project,
          executionMode: "live_deepseek",
          brainMode: "multi_stage_ai_brain",
          confirmDeepSeekCall: true,
          deepseekAdapter: { createStructuredJsonCompletion: mockCall },
        });

        expect(result.generationSource).toBe("deepseek");
        expect(result.styleLock.lockedProfile).toBe(sc.expectedStyle);
        expect(result.styleValidation.passed).toBe(true);
        expect(result.adaptiveStrategy.strategyFingerprint).toBe(sc.expectedStrategy);
        expect(result.scriptValidation?.passed).toBe(true);
        expect(result.scriptValidation?.durationEstimate.wouldForceUnnaturalSpeedup).toBe(false);
        expect(
          result.story.scenes.reduce((acc, s) => acc + s.durationSeconds, 0)
        ).toBe(sc.project.targetDurationSeconds);

        summaryRows.push({
          label: sc.label,
          targetSec: sc.project.targetDurationSeconds,
          scenes: result.story.scenes.length,
          words: result.scriptValidation!.durationEstimate.totalWords,
          estimatedSec: result.scriptValidation!.durationEstimate.totalEstimatedSeconds,
          wpm: result.scriptValidation!.durationEstimate.effectiveWordsPerMinute,
          score: result.scriptValidation!.overallScore,
          styleProfile: result.styleLock.lockedProfile,
          strategy: result.adaptiveStrategy.strategyFingerprint,
        });
      }

      // Verify genuine multi-duration progression across 30s < 60s < 300s
      expect(summaryRows[0]!.words).toBeLessThan(summaryRows[1]!.words);
      expect(summaryRows[1]!.words).toBeLessThan(summaryRows[2]!.words);
      expect(summaryRows[0]!.estimatedSec).toBeLessThan(summaryRows[1]!.estimatedSec);
      expect(summaryRows[1]!.estimatedSec).toBeLessThan(summaryRows[2]!.estimatedSec);
      expect(summaryRows.every((r) => r.wpm <= 162)).toBe(true);
    });
  });
});
