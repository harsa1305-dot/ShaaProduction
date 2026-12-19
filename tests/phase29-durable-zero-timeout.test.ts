import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  advanceDeepSeekAiBrainStage,
  brainUnderstandReasonPlanSchema,
  createInitialAiBrainCheckpoint,
  socialMediaMetadataOutputSchema,
} from "@/lib/brain";
import {
  structuredStoryOutputSchema,
  type ProjectSummaryRecord,
} from "@/lib/creative/types";
import {
  AI_SOCKET_TIMEOUT_MS,
  ProviderError,
  SERVERLESS_AI_MAX_DURATION_SECONDS,
  type DeepSeekCompletionResult,
} from "@/lib/providers";
import { driveDurableJobToCompletion } from "@/lib/studio/durable-job-client";
import {
  computeAiBrainProgress,
  toPublicAiBrainJob,
  type PersistedAiBrainJob,
  type PublicAiBrainJob,
} from "@/lib/studio/durable-job-store";

const REPO_ROOT = path.resolve(__dirname, "..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function makeTestProject(): ProjectSummaryRecord {
  const now = new Date().toISOString();
  return {
    id: "11111111-1111-4111-8111-111111111111",
    seriesId: "22222222-2222-4222-8222-222222222222",
    seriesTitle: "Test Series",
    episodeId: "33333333-3333-4333-8333-333333333333",
    episodeNumber: 1,
    episodeTitle: "Episode 1",
    title: "Misteri Jam Tua di Stasiun Hujan",
    contentType: "entertainment",
    platform: "youtube",
    workflowMode: "post_youtube",
    genres: ["slice-of-life", "drama"],
    ideaPrompt:
      "Neoz dan Vara menunggu kereta terakhir saat hujan deras sambil menemukan jam saku misterius di bangku kayu stasiun tua.",
    presenterSlug: "neoz",
    presenterSlugs: ["neoz", "vara"],
    mainCastSlugs: ["neoz", "vara"],
    lockedCharacterSlugs: [],
    dialogueLanguage: "id",
    aspectRatio: "16:9",
    generationResolution: "768P",
    targetResolution: "1080p",
    targetDurationSeconds: 18,
    endingType: "complete",
    stage: "story_generation",
    visualProfile: "entertainment_anime",
    visualIntensity: "cinematic_painterly",
    entertainmentPalette: "rainy_atmosphere",
    motionMode: "auto_smart",
    createdAt: now,
    updatedAt: now,
  };
}

function fakeMeta(id: string, cost = 0.0005): DeepSeekCompletionResult {
  return {
    id,
    model: "deepseek-v4-flash",
    content: "{}",
    reasoningContent: null,
    toolCalls: [],
    finishReason: "stop",
    durationMs: 420,
    usage: {
      promptTokens: 500,
      cachedPromptTokens: 100,
      completionTokens: 250,
      totalTokens: 750,
      estimatedCostUsd: cost,
    },
  };
}

describe("Phase 29 — All-AI-Model Zero-Timeout Durable Architecture", () => {
  it("enables Vercel Fluid Compute, Workflow SDK wrapper, and proxy.ts exclusion", () => {
    const vercelJson = JSON.parse(readRepoFile("vercel.json")) as { fluid?: boolean };
    expect(vercelJson.fluid).toBe(true);

    const nextConfig = readRepoFile("next.config.ts");
    expect(nextConfig).toContain('import { withWorkflow } from "workflow/next"');
    expect(nextConfig).toContain("export default withWorkflow(nextConfig)");

    const proxyTs = readRepoFile("src/proxy.ts");
    expect(proxyTs).toContain("/.well-known/workflow/");
    expect(proxyTs).toContain("\\\\.well-known/workflow/");
  });

  it("exports maxDuration = 300 across every AI route (no legacy 60s caps)", () => {
    const aiRoutes = [
      "src/app/api/creative/generate/route.ts",
      "src/app/api/creative/generate/jobs/route.ts",
      "src/app/api/research/autonomous/route.ts",
      "src/app/api/research/autonomous/jobs/route.ts",
      "src/app/api/production/voice/synthesize/route.ts",
      "src/app/api/production/voice/jobs/route.ts",
      "src/app/api/voice/auditions/route.ts",
      "src/app/api/production/start/route.ts",
      "src/app/api/production/poll/route.ts",
      "src/app/api/production/publishing/route.ts",
      "src/app/api/production/teaser/route.ts",
      "src/app/api/production/assemble/route.ts",
      "src/app/api/production/recover/route.ts",
      "src/app/api/brain/route.ts",
    ];

    for (const rel of aiRoutes) {
      const src = readRepoFile(rel);
      expect(src, `${rel} must declare maxDuration = 300`).toMatch(
        /export\s+const\s+maxDuration\s*=\s*300\s*;/
      );
      expect(src, `${rel} must NOT keep legacy maxDuration = 60`).not.toMatch(
        /export\s+const\s+maxDuration\s*=\s*60\s*;/
      );
    }
  });

  it("sets generous unified anti-hang single-call socket ceilings across all AI models", () => {
    expect(SERVERLESS_AI_MAX_DURATION_SECONDS).toBe(300);
    expect(AI_SOCKET_TIMEOUT_MS.deepseekChat).toBeGreaterThanOrEqual(180_000);
    expect(AI_SOCKET_TIMEOUT_MS.deepseekBrainStage).toBeGreaterThanOrEqual(180_000);
    expect(AI_SOCKET_TIMEOUT_MS.deepseekResearchTurn).toBeGreaterThanOrEqual(120_000);
    expect(AI_SOCKET_TIMEOUT_MS.deepseekResearchSynthesis).toBeGreaterThanOrEqual(150_000);
    expect(AI_SOCKET_TIMEOUT_MS.deepseekSocialMetadata).toBeGreaterThanOrEqual(180_000);
    expect(AI_SOCKET_TIMEOUT_MS.voiceTtsSynthesize).toBeGreaterThanOrEqual(180_000);
    expect(AI_SOCKET_TIMEOUT_MS.videoTaskSubmit).toBeGreaterThanOrEqual(120_000);
    expect(AI_SOCKET_TIMEOUT_MS.videoTaskPoll).toBeGreaterThanOrEqual(60_000);
    expect(AI_SOCKET_TIMEOUT_MS.videoContentDownload).toBeGreaterThanOrEqual(210_000);
    expect(AI_SOCKET_TIMEOUT_MS.imageGeneration).toBeGreaterThanOrEqual(180_000);
  });

  it("wraps all paid AI workflow steps in FatalError so Vercel Workflow never auto-retries paid calls", () => {
    const workflowFiles = [
      "src/workflows/creative-brain-workflow.ts",
      "src/workflows/autonomous-research-workflow.ts",
      "src/workflows/voice-batch-workflow.ts",
      "src/workflows/social-metadata-workflow.ts",
    ];

    for (const rel of workflowFiles) {
      const src = readRepoFile(rel);
      expect(src).toContain('"use workflow"');
      expect(src).toContain('"use step"');
      expect(src).toContain("FatalError");
      expect(src).toContain("throw new FatalError");
    }
  });

  it("advances SHAA AI Brain atomically across JSON-serialized checkpoints and resumes after mid-run failure without repeating earlier paid stages", async () => {
    const project = makeTestProject();
    let callCount = 0;
    let shouldFailDirectOnce = true;

    const fakeAdapter = {
      createStructuredJsonCompletion: vi.fn(async (req: { messages: Array<{ content: string }> }) => {
        callCount += 1;
        const userMsg = req.messages[1]?.content ?? "";

        if (userMsg.includes("STAGE 1-4")) {
          return {
            data: {
              understanding: {
                goal: "Sajikan momen misterius hangat di stasiun hujan",
                topic: project.title,
                targetAudience: "Penonton anime 2D Indonesia",
                contentType: "entertainment",
                narrativeTone: "melankolis hangat",
              },
              researchSeparation: {
                researchNeeded: false,
                verifiedFacts: [],
                assumptions: ["Stasiun kayu tua di pinggir kota saat hujan malam"],
                unverifiedPoints: [],
              },
              reasoning: {
                coreThesis: "Sebuah jam saku tua mengingatkan Neoz dan Vara pada waktu yang tak terulang.",
                keyTakeaways: [
                  "Ketegangan dingin Neoz mereda lewat kepekaan Vara",
                  "Jam saku membuka rahasia kecil yang menghangatkan malam hujan",
                ],
                causalChain: ["Hujan menunda kereta", "Menemukan jam saku", "Suara detik jam membawa makna"],
                deliveryOrder: ["Hook", "Inti", "Penutup"],
                conclusionSummary: "Kereta datang saat jam kembali berdetak lembut.",
              },
              narrativePlan: {
                hookSummary: "Hujan deras jatuh saat Neoz melihat jam saku berkilau di bangku kayu.",
                bodyChapters: ["Vara mengamati ukiran jam dengan lembut dan menenangkan Neoz."],
                closingSummary: "Lampu kereta terakhir menyinari senyum tipis penuh makna.",
                sceneBlueprints: [
                  {
                    sceneNumber: 1,
                    section: "hook",
                    allocatedSeconds: 6,
                    beatObjective: "Neoz menemukan jam saku di bangku stasiun hujan",
                    keyPointDelivered: "Misteri jam saku",
                    environmentIdea: "Peron Stasiun Kayu Hujan",
                  },
                  {
                    sceneNumber: 2,
                    section: "main_body",
                    allocatedSeconds: 6,
                    beatObjective: "Vara membuka penutup jam dan menemukan ukiran",
                    keyPointDelivered: "Makna kenangan jam",
                    environmentIdea: "Peron Stasiun Kayu Hujan",
                  },
                  {
                    sceneNumber: 3,
                    section: "closing",
                    allocatedSeconds: 6,
                    beatObjective: "Kereta tiba sambil jam kembali berdetak",
                    keyPointDelivered: "Resolusi hangat",
                    environmentIdea: "Peron Stasiun Kayu Hujan",
                  },
                ],
              },
            },
            meta: fakeMeta("m-plan", 0.0004),
          };
        }

        if (userMsg.includes("STAGE 5")) {
          return {
            data: {
              scenes: [
                {
                  sceneNumber: 1,
                  title: "Kilau Jam di Bangku Basah",
                  section: "hook",
                  allocatedSeconds: 6,
                  beatObjective: "Neoz memungut jam saku di bawah hujan deras",
                  actionBeatSeconds: 1.0,
                  dialogueLines: [
                    {
                      id: "s1_l1",
                      speakerSlug: "neoz",
                      speakerName: "Neoz",
                      text: "Jam saku tua ini masih hangat, padahal hujan sudah turun sejak sore tadi.",
                      emotion: "calm",
                      pauseBeforeMs: 200,
                      pauseAfterMs: 200,
                      interruptionMode: "none",
                    },
                  ],
                },
                {
                  sceneNumber: 2,
                  title: "Ukiran Kenangan",
                  section: "main_body",
                  allocatedSeconds: 6,
                  beatObjective: "Vara mengamati jarum jam yang berhenti tepat tengah malam",
                  actionBeatSeconds: 1.0,
                  dialogueLines: [
                    {
                      id: "s2_l1",
                      speakerSlug: "vara",
                      speakerName: "Vara",
                      text: "Lihat ukirannya, Neoz. Pemiliknya sengaja menghentikan waktu demi mengingat seseorang yang berharga.",
                      emotion: "warm",
                      pauseBeforeMs: 200,
                      pauseAfterMs: 200,
                      interruptionMode: "none",
                    },
                  ],
                },
                {
                  sceneNumber: 3,
                  title: "Detak Kereta Terakhir",
                  section: "closing",
                  allocatedSeconds: 6,
                  beatObjective: "Jam berdetak kembali tepat saat cahaya kereta menembus hujan",
                  actionBeatSeconds: 1.0,
                  dialogueLines: [
                    {
                      id: "s3_l1",
                      speakerSlug: "neoz",
                      speakerName: "Neoz",
                      text: "Ayo kita titipkan ke petugas stasiun. Biar waktu miliknya kembali berjalan malam ini.",
                      emotion: "calm",
                      pauseBeforeMs: 200,
                      pauseAfterMs: 200,
                      interruptionMode: "none",
                    },
                  ],
                },
              ],
            },
            meta: fakeMeta("m-write", 0.0006),
          };
        }

        if (userMsg.includes("STAGE 6")) {
          return {
            data: {
              logicScore: 92,
              accuracyScore: 95,
              relevanceScore: 94,
              naturalnessScore: 93,
              isApproved: true,
              durationAssessment: "optimal",
              issuesFound: [],
              summary: "Naskah pas durasi dan natural.",
            },
            meta: fakeMeta("m-critique", 0.0003),
          };
        }

        if (userMsg.includes("STAGE 8") && shouldFailDirectOnce) {
          shouldFailDirectOnce = false;
          throw new ProviderError({
            provider: "sumopod",
            code: "UPSTREAM_UNAVAILABLE",
            httpStatus: 502,
            retryable: true,
            message: "Simulated transient Sumopod 502 on Stage 8 direct",
          });
        }

        return {
          data: {
            title: "Misteri Jam Tua di Stasiun Hujan",
            synopsis: "Neoz dan Vara menemukan jam saku tua di peron kayu saat hujan malam.",
            hook: "Jam saku tua berkilau di bangku basah stasiun.",
            storyOutline: "Penemuan jam saku, pembacaan ukiran hangat, dan kembalinya detak saat kereta datang.",
            conflict: "Jam berhenti berdetak tanpa diketahui siapa pemiliknya.",
            plotTwist: "Kehangatan tangan Vara membuat pegas jam kembali berdetak pelan.",
            climax: "Cahaya lampu kereta menyapu hujan saat detak jam terdengar jelas.",
            ending: "Neoz dan Vara menitipkan jam ke petugas stasiun sebelum naik kereta.",
            researchSources: [],
            newCharacters: [],
            environments: [
              {
                name: "Peron Stasiun Kayu Hujan",
                architectureSpec: "Atap kayu tua dengan lentera hangat dan rel basah bergaya anime 2D painterly",
                layoutSpec: "Bangku kayu panjang menghadap rel kereta berkabut hujan",
                propsSpec: "Jam saku kuningan, payung transparan, papan jadwal kayu",
                lightingSpec: "Pencahayaan sinematik lentera hangat kontras hujan biru lembut",
                colorPalette: "Biru hujan lembut, emas hangat lentera, kayu cokelat tua",
                cameraOrientationRules: "180-degree rule enforced along train platform axis",
              },
            ],
            scenes: [
              {
                sceneNumber: 1,
                title: "Kilau Jam di Bangku Basah",
                durationSeconds: 6,
                environmentName: "Peron Stasiun Kayu Hujan",
                promptVisual:
                  "2D Japanese TV anime painterly style inspired by Kyoto Animation, soft watercolor rain background, cinematic warm lantern lighting, Neoz with black messy hair, red jacket, red neck tattoo, blinking naturally while picking up a brass pocket watch from a wet wooden station bench as raindrops ripple across puddles",
                cameraDirection: "Medium close-up slow dolly in with shallow painterly bokeh rain",
                actingDirection: { expression: "cold curious gaze", posture: "leaning slightly forward", pacing: "measured calm" },
                dialogueLines: [
                  {
                    id: "s1_l1",
                    speakerSlug: "neoz",
                    speakerName: "Neoz",
                    text: "Jam saku tua ini masih hangat, padahal hujan sudah turun sejak sore tadi.",
                    emotion: "calm",
                    startSec: 0.4,
                    endSec: 5.4,
                    faceSafeZone: "bottom_safe",
                    pauseBeforeMs: 200,
                    pauseAfterMs: 200,
                    interruptionMode: "none",
                  },
                ],
                audioDirection: {
                  mood: "atmospheric gentle mystery",
                  bgmCue: "soft piano and rain ambience",
                  sfxCues: ["gentle rain", "soft metallic clink"],
                  ambientCue: "distant rain on station roof",
                  nativeAudioEnabled: true,
                },
                subtitleDirection: {
                  position: "bottom_safe",
                  speakerStyled: false,
                  notes: "Subtitles disabled by default",
                },
                continuityNotes: "Neoz holds the brass watch in his right gloved hand",
                characterSlugs: ["neoz"],
                characterAssignments: [
                  {
                    characterSlug: "neoz",
                    role: "lead",
                    actingNotes: "Subtle eye blink and calm finger shift on watch lid",
                    interactionNotes: "Solo focus beat",
                  },
                ],
                inputMode: "images",
                storyboards: [
                  {
                    panelOrder: 1,
                    shotType: "medium_close_up",
                    framingNotes: "Rule of thirds with warm station lantern glow behind Neoz",
                    actionDescription: "Neoz picks up the pocket watch while hair shifts in rain breeze",
                  },
                ],
              },
              {
                sceneNumber: 2,
                title: "Ukiran Kenangan",
                durationSeconds: 6,
                environmentName: "Peron Stasiun Kayu Hujan",
                promptVisual:
                  "2D Japanese TV anime painterly style inspired by Kyoto Animation, soft watercolor background, warm atmospheric lantern bounce light, Vara with dark purple hair, purple floral hair ornament, white floral kimono-inspired blouse looking gently at the opened brass pocket watch beside Neoz in respectful platonic distance",
                cameraDirection: "Over-the-shoulder two-shot gently panning to Vara's warm expression",
                actingDirection: { expression: "warm empathetic eyes", posture: "gentle lean near watch", pacing: "unhurried soft" },
                dialogueLines: [
                  {
                    id: "s2_l1",
                    speakerSlug: "vara",
                    speakerName: "Vara",
                    text: "Lihat ukirannya, Neoz. Pemiliknya sengaja menghentikan waktu demi mengingat seseorang yang berharga.",
                    emotion: "warm",
                    startSec: 0.3,
                    endSec: 5.5,
                    faceSafeZone: "bottom_safe",
                    pauseBeforeMs: 200,
                    pauseAfterMs: 200,
                    interruptionMode: "none",
                  },
                ],
                audioDirection: {
                  mood: "warm nostalgic piano",
                  bgmCue: "delicate violin swelling gently",
                  sfxCues: ["pocket watch lid click"],
                  ambientCue: "steady soft rain",
                  nativeAudioEnabled: true,
                },
                subtitleDirection: {
                  position: "bottom_safe",
                  speakerStyled: false,
                  notes: "Subtitles disabled by default",
                },
                continuityNotes: "Both stand under the wooden shelter facing the watch",
                characterSlugs: ["vara", "neoz"],
                characterAssignments: [
                  {
                    characterSlug: "vara",
                    role: "lead",
                    actingNotes: "Soft blink, warm hand gesture pointing at engraving",
                    interactionNotes: "Speaks gently to Neoz in platonic teamwork",
                  },
                  {
                    characterSlug: "neoz",
                    role: "supporting",
                    actingNotes: "Subtle nod listening quietly",
                    interactionNotes: "Holds watch steady for Vara to inspect",
                  },
                ],
                inputMode: "images",
                storyboards: [
                  {
                    panelOrder: 1,
                    shotType: "over_the_shoulder",
                    framingNotes: "Warm golden glow reflecting off watch face onto Vara's eyes",
                    actionDescription: "Vara traces the air above the engraving while rain falls outside",
                  },
                ],
              },
              {
                sceneNumber: 3,
                title: "Detak Kereta Terakhir",
                durationSeconds: 6,
                environmentName: "Peron Stasiun Kayu Hujan",
                promptVisual:
                  "2D Japanese TV anime painterly style inspired by Kyoto Animation, atmospheric rainy station wide shot, luminous golden train headlights cutting softly through misty rain, Neoz closing the ticking brass watch calmly as Vara smiles warmly beside him",
                cameraDirection: "Wide cinematic tracking shot pulling slightly back as train arrives",
                actingDirection: { expression: "composed subtle resolve", posture: "standing upright walking toward station booth", pacing: "graceful closing" },
                dialogueLines: [
                  {
                    id: "s3_l1",
                    speakerSlug: "neoz",
                    speakerName: "Neoz",
                    text: "Ayo kita titipkan ke petugas stasiun. Biar waktu miliknya kembali berjalan malam ini.",
                    emotion: "calm",
                    startSec: 0.4,
                    endSec: 5.4,
                    faceSafeZone: "bottom_safe",
                    pauseBeforeMs: 200,
                    pauseAfterMs: 200,
                    interruptionMode: "none",
                  },
                ],
                audioDirection: {
                  mood: "hopeful serene finale",
                  bgmCue: "warm piano resolution chord",
                  sfxCues: ["soft pocket watch ticking", "distant train chime"],
                  ambientCue: "rain easing under train light",
                  nativeAudioEnabled: true,
                },
                subtitleDirection: {
                  position: "bottom_safe",
                  speakerStyled: false,
                  notes: "Subtitles disabled by default",
                },
                continuityNotes: "Pocket watch closed safely in Neoz's hand",
                characterSlugs: ["neoz", "vara"],
                characterAssignments: [
                  {
                    characterSlug: "neoz",
                    role: "lead",
                    actingNotes: "Closes watch lid smoothly and turns toward station office",
                    interactionNotes: "Walks beside Vara toward platform booth",
                  },
                  {
                    characterSlug: "vara",
                    role: "supporting",
                    actingNotes: "Warm approving smile, hair swaying in train breeze",
                    interactionNotes: "Walks alongside Neoz platonically",
                  },
                ],
                inputMode: "images",
                storyboards: [
                  {
                    panelOrder: 1,
                    shotType: "wide_shot",
                    framingNotes: "Golden train glow illuminating rainy painterly station",
                    actionDescription: "Neoz and Vara walk calmly toward the station clerk window",
                  },
                ],
              },
            ],
          },
          meta: fakeMeta("m-direct", 0.0009),
        };
      }),
    };

    const brainInput = {
      project,
      deepseekAdapter: fakeAdapter as never,
      maxRevisionPasses: 0,
      failClosedOnScriptGate: false,
      failClosedOnStyleLock: false,
    };

    // Step 1..3: plan -> write -> critique (each serialized round-trip through JSON!)
    let cp = createInitialAiBrainCheckpoint(brainInput);
    const s1 = await advanceDeepSeekAiBrainStage(brainInput, cp);
    expect(s1.executedStage).toBe("plan");
    expect(s1.done).toBe(false);
    expect(s1.checkpoint.nextStage).toBe("write");
    cp = JSON.parse(JSON.stringify(s1.checkpoint));

    const s2 = await advanceDeepSeekAiBrainStage(brainInput, cp);
    expect(s2.executedStage).toBe("write");
    expect(s2.done).toBe(false);
    expect(s2.checkpoint.nextStage).toBe("critique");
    cp = JSON.parse(JSON.stringify(s2.checkpoint));

    const s3 = await advanceDeepSeekAiBrainStage(brainInput, cp);
    expect(s3.executedStage).toBe("critique");
    expect(s3.done).toBe(false);
    expect(s3.checkpoint.nextStage).toBe("direct");
    cp = JSON.parse(JSON.stringify(s3.checkpoint));
    expect(callCount).toBe(3);

    // Step 4 fails transiently on 'direct' — checkpoint preserves Stages 1..3!
    await expect(advanceDeepSeekAiBrainStage(brainInput, cp)).rejects.toThrow(
      /Simulated transient Sumopod 502/
    );
    expect(callCount).toBe(4);

    // Resume directly from saved 'direct' checkpoint — NEVER repeats plan/write/critique!
    const s4Resume = await advanceDeepSeekAiBrainStage(brainInput, cp);
    expect(s4Resume.executedStage).toBe("direct");
    expect(s4Resume.done).toBe(false);
    expect(callCount).toBe(5);
    cp = JSON.parse(JSON.stringify(s4Resume.checkpoint));

    // Finalize (or repair_style -> finalize) cleanly completes with full Brain result
    let finalOutcome = s4Resume;
    while (!finalOutcome.done) {
      finalOutcome = await advanceDeepSeekAiBrainStage(brainInput, cp);
      cp = JSON.parse(JSON.stringify(finalOutcome.checkpoint));
    }
    expect(finalOutcome.done).toBe(true);
    expect(finalOutcome.executedStage).toBe("finalize");
    expect(finalOutcome.finalResult?.story.scenes).toHaveLength(3);
    expect(finalOutcome.finalResult?.billedCostUsd).toBeGreaterThan(0);
    // Plan, Write, Critique were NEVER re-invoked after resume!
    expect(callCount).toBeLessThanOrEqual(6);
  });

  it("sanitizes public AI Brain jobs without leaking ownerId or bulky checkpoint payloads", () => {
    const progress = computeAiBrainProgress("write", ["research", "plan"], true);
    expect(progress.progressPercent).toBeGreaterThan(20);
    expect(progress.progressPercent).toBeLessThan(100);

    const rawJob: PersistedAiBrainJob = {
      version: 1,
      jobId: "brain_test_1",
      projectId: "11111111-1111-4111-8111-111111111111",
      ownerId: "secret-owner-uuid",
      executionEngine: "vercel_workflow",
      workflowRunId: "wrun_abc",
      status: "failed",
      currentStage: "direct",
      stageLabelId: "Sutradara Storyboard",
      stageLabelEn: "Directing Storyboard",
      completedStages: ["plan", "write", "critique"],
      totalEstimatedStages: 5,
      progressPercent: 68,
      enableAutonomousResearch: false,
      revisionFeedback: "",
      confirmDeepSeekCall: true,
      accumulatedCostUsd: 0.0013,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      completedAt: null,
      checkpoint: createInitialAiBrainCheckpoint(),
      autonomousResearchSummary: null,
      autonomousResearchPayload: null,
      result: null,
      error: {
        message: "Transient 502",
        code: "UPSTREAM_UNAVAILABLE",
        errorCategory: "deepseek_connection_error",
        provider: "sumopod",
        modelId: "deepseek-v4-flash",
        httpStatus: 502,
        failedStage: "direct",
        resumable: true,
      },
    };

    const pub = toPublicAiBrainJob(rawJob) as Record<string, unknown>;
    expect(pub.ownerId).toBeUndefined();
    expect(pub.checkpoint).toBeUndefined();
    expect(pub.autonomousResearchPayload).toBeUndefined();
    expect(pub.hasResumableCheckpoint).toBe(true);
  });

  it("drives BOTH vercel_workflow polling and step_checkpoint sequential fallback cleanly", async () => {
    const baseJob: PublicAiBrainJob = {
      version: 1,
      jobId: "brain_dual_1",
      projectId: "11111111-1111-4111-8111-111111111111",
      executionEngine: "step_checkpoint",
      workflowRunId: null,
      status: "running",
      currentStage: "plan",
      stageLabelId: "Plan",
      stageLabelEn: "Plan",
      completedStages: [],
      totalEstimatedStages: 5,
      progressPercent: 10,
      enableAutonomousResearch: false,
      revisionFeedback: "",
      confirmDeepSeekCall: true,
      accumulatedCostUsd: 0,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      completedAt: null,
      autonomousResearchSummary: null,
      result: null,
      error: null,
      hasResumableCheckpoint: false,
    };

    // 1. Test step_checkpoint engine
    let stepCalls = 0;
    const stepFetch = vi.fn(async () => {
      stepCalls += 1;
      const done = stepCalls >= 2;
      const nextJob: PublicAiBrainJob = {
        ...baseJob,
        status: done ? "completed" : "running",
        currentStage: done ? "completed" : "write",
        progressPercent: done ? 100 : 50,
      };
      return new Response(JSON.stringify({ ok: true, done, job: nextJob }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const stepRes = await driveDurableJobToCompletion({
      endpoint: "/api/creative/generate/jobs",
      projectId: baseJob.projectId,
      initialJob: baseJob,
      fetchImpl: stepFetch as unknown as typeof fetch,
    });
    expect(stepRes.ok).toBe(true);
    expect(stepCalls).toBe(2);
    expect(stepRes.job?.status).toBe("completed");

    // 2. Test vercel_workflow polling engine (with 1 transient 502 poll glitch tolerated!)
    let pollCalls = 0;
    const wfFetch = vi.fn(async () => {
      pollCalls += 1;
      if (pollCalls === 1) {
        return new Response("Bad Gateway", { status: 502 });
      }
      const nextJob: PublicAiBrainJob = {
        ...baseJob,
        executionEngine: "vercel_workflow",
        workflowRunId: "wrun_live_1",
        status: "completed",
        currentStage: "completed",
        progressPercent: 100,
      };
      return new Response(JSON.stringify({ ok: true, found: true, job: nextJob }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const wfRes = await driveDurableJobToCompletion({
      endpoint: "/api/creative/generate/jobs",
      projectId: baseJob.projectId,
      initialJob: {
        ...baseJob,
        executionEngine: "vercel_workflow",
        workflowRunId: "wrun_live_1",
      },
      pollIntervalMs: 10,
      fetchImpl: wfFetch as unknown as typeof fetch,
    });
    expect(wfRes.ok).toBe(true);
    expect(pollCalls).toBe(2);
    expect(wfRes.job?.status).toBe("completed");
  });

  it("accepts verbose DeepSeek environmentIdea (>180 chars) and rich anime prose while preserving strict structural rules", () => {
    const richEnvIdea =
      "Peron stasiun kereta kayu klasik era retro di tepi kota pegunungan saat hujan malam deras, diterangi lentera kuning hangat bergaya painterly Kyoto Animation dengan refleksi cahaya lembut di genangan air, kabut tipis di atas rel besi, dan papan jadwal kayu tua yang sedikit basah oleh cipratan hujan.".repeat(
        4
      );
    expect(richEnvIdea.length).toBeGreaterThan(800);

    const parsedPlan = brainUnderstandReasonPlanSchema.parse({
      understanding: {
        goal: "Menyajikan drama anime 2D atmosferik yang sangat kaya detail visual dan emosi hangat.",
        topic: "Misteri Jam Tua di Stasiun Hujan",
        targetAudience: "Penonton anime 2D Indonesia pecinta cerita atmosferik",
        contentType: "entertainment",
        narrativeTone: "melankolis hangat penuh ketenangan visual",
      },
      researchSeparation: {
        researchNeeded: false,
        verifiedFacts: [],
        assumptions: ["Stasiun kayu tua di pinggir kota saat hujan malam."],
        unverifiedPoints: [],
      },
      reasoning: {
        coreThesis: "Jam saku tua yang berhenti berdetak mengajarkan nilai waktu yang tak terulang.",
        keyTakeaways: ["Detail visual hujan memperdalam emosi karakter."],
        causalChain: ["Hujan menunda kereta", "Penemuan jam saku"],
        deliveryOrder: ["Hook visual", "Inti cerita", "Resolusi hangat"],
        conclusionSummary: "Kereta datang tepat ketika jam kembali berdetak lembut.",
      },
      narrativePlan: {
        hookSummary: "Neoz menemukan jam saku kuningan berkilau di bangku basah stasiun.",
        bodyChapters: ["Vara membuka tutup jam dan menemukan ukiran nama lama."],
        closingSummary: "Lampu kereta terakhir menerangi peron saat mereka menitipkan jam.",
        sceneBlueprints: [
          {
            sceneNumber: 1,
            section: "hook",
            allocatedSeconds: 6,
            beatObjective: "Neoz memungut jam saku di bawah rintik hujan deras dengan gestur tenang.",
            keyPointDelivered: "Memperkenalkan misteri jam saku yang masih terasa hangat.",
            environmentIdea: richEnvIdea,
          },
          {
            sceneNumber: 2,
            section: "closing",
            allocatedSeconds: 6,
            beatObjective: "Vara mengamati ukiran jam dengan lembut sebelum kereta datang.",
            keyPointDelivered: "Menutup cerita dengan kehangatan tanpa romantisme.",
            environmentIdea: richEnvIdea,
          },
        ],
      },
    });

    expect(parsedPlan.narrativePlan.sceneBlueprints[0].environmentIdea.length).toBeLessThanOrEqual(
      800
    );
    expect(parsedPlan.narrativePlan.sceneBlueprints[0].environmentIdea.length).toBeGreaterThan(200);

    // Still strictly rejects invalid scene durations (<4s or >12s) and missing required fields
    const badDuration = brainUnderstandReasonPlanSchema.safeParse({
      ...parsedPlan,
      narrativePlan: {
        ...parsedPlan.narrativePlan,
        sceneBlueprints: [
          {
            ...parsedPlan.narrativePlan.sceneBlueprints[0],
            allocatedSeconds: 25,
          },
        ],
      },
    });
    expect(badDuration.success).toBe(false);

    // Also verifies rich storyboard + social metadata word-safe bounds
    const richStory = structuredStoryOutputSchema.safeParse({
      title: "Misteri Jam Tua di Stasiun Hujan",
      synopsis: "Neoz dan Vara menemukan jam saku tua di peron kayu saat hujan malam.",
      hook: "Jam saku tua berkilau di bangku basah stasiun.",
      storyOutline: "Penemuan jam saku dan kembalinya detak saat kereta tiba.",
      conflict: "Jam berhenti berdetak tanpa diketahui pemiliknya.",
      plotTwist: "Kehangatan tangan Vara membuat pegas jam kembali berdetak pelan.",
      climax: "Cahaya lampu kereta menyapu hujan saat detak jam terdengar.",
      ending: "Neoz dan Vara menitipkan jam ke petugas stasiun.",
      environments: [
        {
          name: "Peron Stasiun Kayu Hujan",
          architectureSpec: richEnvIdea,
          layoutSpec: richEnvIdea,
          propsSpec: richEnvIdea,
          lightingSpec: richEnvIdea,
          colorPalette: richEnvIdea,
          cameraOrientationRules: richEnvIdea,
        },
      ],
      scenes: [
        {
          sceneNumber: 1,
          title: "Kilau Jam di Bangku Basah",
          durationSeconds: 6,
          environmentName: "Peron Stasiun Kayu Hujan",
          promptVisual: richEnvIdea,
          cameraDirection: richEnvIdea,
          actingDirection: {
            expression: richEnvIdea,
            posture: richEnvIdea,
            pacing: richEnvIdea,
          },
          dialogueLines: [],
          audioDirection: {
            mood: "atmospheric gentle mystery",
            bgmCue: richEnvIdea,
            sfxCues: ["soft rain"],
            ambientCue: richEnvIdea,
            nativeAudioEnabled: true,
          },
          subtitleDirection: {
            position: "bottom_safe",
            speakerStyled: false,
            notes: richEnvIdea,
          },
          continuityNotes: richEnvIdea,
          characterSlugs: ["neoz"],
          characterAssignments: [
            {
              characterSlug: "neoz",
              role: "lead",
              actingNotes: richEnvIdea,
              interactionNotes: richEnvIdea,
              extraModelHint: "ignored safely instead of failing strict parse",
            },
          ],
          inputMode: "images",
          storyboards: [
            {
              panelOrder: 1,
              shotType: "medium_close_up cinematic painterly anime shot",
              framingNotes: richEnvIdea,
              actionDescription: richEnvIdea,
            },
          ],
        },
      ],
    });
    expect(richStory.success).toBe(true);

    const richSocial = socialMediaMetadataOutputSchema.safeParse({
      videoTitle: "Misteri Jam Tua di Stasiun Hujan — Anime 2D SHAA Productions yang sangat panjang sekali untuk memastikan pemotongan rapi pada batas kata otomatis",
      videoDescription: richEnvIdea,
      tiktokCaption: richEnvIdea,
      youtubeDescription: richEnvIdea,
      youtubeShortsDescription: richEnvIdea,
      hashtags: ["#ShaaProduction", "#AnimeIndonesia", "#VioletEvergardenVibes"],
      youtubeTags: ["anime indonesia", "shaa productions", "animasi 2d"],
      callToAction: richEnvIdea,
      seriesTitle: "Kisah Stasiun Hujan",
      episodeDescription: richEnvIdea,
    });
    expect(richSocial.success).toBe(true);
  });
});
