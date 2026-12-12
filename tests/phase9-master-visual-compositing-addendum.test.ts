import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fsSync from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  ENTERTAINMENT_GENRES,
  INFORMATIONAL_CATEGORIES,
  INFORMATIONAL_PRESENTATION_STYLES,
  RECOMMENDED_DEFAULT_DURATIONS,
  resolveEffectiveCastSelection,
} from "@/lib/creative/constants";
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
  CHARACTER_IDENTITY_BIBLE,
  CHARACTER_REFERENCE_REVIEWS,
  getRelationshipDynamicsForCast,
} from "@/lib/mascots/character-identity-bible";
import { OFFICIAL_MASCOTS, type MascotSlug } from "@/lib/mascots/official-mascots";
import {
  buildEpisodeMotionPlan,
  classifyClipMotionCadence,
} from "@/lib/production/anime-motion";
import {
  ANIME_STYLE_BIBLE,
  compileAnimeStyleLockedVideoPrompt,
} from "@/lib/production/anime-style-bible";
import { buildProviderAwareVideoInput } from "@/lib/production/character-continuity";
import { enforceProjectCastDiscipline } from "@/lib/production/cinematography-pacing";
import {
  estimatePhase4ProductionCosts,
  planEpisodeClips,
} from "@/lib/production/clip-planner";
import { buildPublishingPackage } from "@/lib/production/publishing-package";
import { generateAnimeAssSubtitle } from "@/lib/production/subtitle-generator";
import {
  PAID_VIDEO_GENERATION_ENABLED,
  PAID_VOICE_GENERATION_ENABLED,
} from "@/lib/production/types";
import { buildStudioSystemPrefix } from "@/lib/providers/sumopod-deepseek";
import {
  ENTERTAINMENT_PALETTES,
  VISUAL_PROFILE_PRESETS,
  buildVisualProfileNegativeConstraints,
  buildVisualProfilePromptDirective,
  normalizeEntertainmentPaletteId,
  normalizeVisualIntensityId,
  recommendVisualProfileForProject,
  resolveProjectVisualProfileConfig,
} from "@/lib/production/visual-profiles";
import {
  checkOwnerRegistrationStatus,
  registerInitialOwnerAccount,
} from "@/lib/supabase/owner-auth";
import {
  LocalFfmpegAssembler,
  ProductionWorkerRunner,
  buildFfmpegAssemblyArgs,
  buildModularCompositingFilterGraph,
  checkWorkerResourcePreflight,
  computeFileSha256Stream,
  ensurePaperTextureAssetsInDir,
  probeFfmpegAvailableFilters,
  resolveFfmpegBinaryPath,
  resolveFfmpegEncodingProfile,
  resolveFfprobeBinaryPath,
  verifyAssembledVideoOutputWithFfprobe,
} from "@/lib/worker";

const execFileAsync = promisify(execFile);

function findInstalledFfmpegBinary(): string | null {
  const fromEnv = resolveFfmpegBinaryPath();
  if (fromEnv && fromEnv !== "ffmpeg" && fsSync.existsSync(fromEnv)) {
    return fromEnv;
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      const wingetDir = path.join(localAppData, "Microsoft", "WinGet", "Packages");
      if (fsSync.existsSync(wingetDir)) {
        for (const entry of fsSync.readdirSync(wingetDir)) {
          if (!entry.toLowerCase().includes("gyan.ffmpeg")) continue;
          const pkgRoot = path.join(wingetDir, entry);
          for (const child of fsSync.readdirSync(pkgRoot)) {
            const candidate = path.join(pkgRoot, child, "bin", "ffmpeg.exe");
            if (fsSync.existsSync(candidate)) return candidate;
          }
        }
      }
    }
  }
  return "ffmpeg";
}

async function isExecutableAvailable(binPath: string): Promise<boolean> {
  try {
    await execFileAsync(binPath, ["-version"], {
      shell: false,
      timeout: 5_000,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

async function importStandaloneWorker() {
  const abs = path.resolve(process.cwd(), "scripts", "ffmpeg-worker.mjs");
  return import(pathToFileURL(abs).href) as Promise<{
    buildFfmpegArgs: (opts: Record<string, unknown>) => {
      args: string[];
      width: number;
      height: number;
      fps: number;
      separateEndCard: boolean;
      usesFilterComplex: boolean;
      appliedEffects: string[];
      skippedEffects: string[];
      fallbackDisclosures: string[];
    };
    createRealFfmpegAssembler: (opts?: Record<string, unknown>) => {
      id: string;
      realFfmpegExecuted: boolean;
      assemble: (req: Record<string, unknown>) => Promise<{
        outputPath: string;
        fileSizeBytes: number;
        width: number;
        height: number;
        fps: number;
        totalDurationSeconds: number;
        compositingReport?: {
          profile: string;
          intensity: string;
          appliedEffects: string[];
          skippedEffects: string[];
          fallbackDisclosures: string[];
        };
        outputVerification?: {
          verified: boolean;
          videoCodec: string | null;
          audioCodec: string | null;
          width: number;
          height: number;
          fps: number;
          durationSeconds: number;
          audioSyncDriftSeconds: number | null;
          issues: string[];
        };
        performanceMetrics?: {
          renderDurationMs: number;
          secondsPerVideoMinute: number;
          outputSizeBytes: number;
        };
      }>;
    };
  }>;
}

describe("Phase 9 — Master Visual Engine, Compositing, Motion, Single-Owner Lock & Addendum QA", () => {
  describe("Addendum #1 — Single-Owner Registration Lock (Server-Enforced & Concurrency-Safe)", () => {
    function createMockAdminClient(initialState: {
      users: Array<{ id: string; email: string; role: string }>;
      authUsers: Array<{ id: string; email: string }>;
      simulateRace23505?: boolean;
      simulateDbError?: boolean;
    }) {
      const deletedAuthIds: string[] = [];
      let nextAuthId = 1;
      const aliases: Array<Record<string, unknown>> = [];

      const admin = {
        auth: {
          admin: {
            listUsers: async () => {
              if (initialState.simulateDbError) {
                return { data: null, error: { message: "Auth unavailable" } };
              }
              return { data: { users: [...initialState.authUsers] }, error: null };
            },
            createUser: async ({ email }: { email: string }) => {
              const id = `00000000-0000-4000-8000-${String(nextAuthId++).padStart(12, "0")}`;
              initialState.authUsers.push({ id, email });
              return { data: { user: { id, email } }, error: null };
            },
            deleteUser: async (id: string) => {
              deletedAuthIds.push(id);
              const idx = initialState.authUsers.findIndex((u) => u.id === id);
              if (idx >= 0) initialState.authUsers.splice(idx, 1);
              return { data: {}, error: null };
            },
          },
        },
        from: (table: string) => {
          if (table === "users") {
            return {
              select: () => ({
                limit: async () => {
                  if (initialState.simulateDbError) {
                    return { data: null, error: { message: "DB error" } };
                  }
                  return { data: [...initialState.users], error: null };
                },
              }),
              insert: async (row: { id: string; email: string; role: string }) => {
                if (initialState.simulateRace23505 || initialState.users.length > 0) {
                  return {
                    error: {
                      code: "23505",
                      message:
                        'duplicate key value violates unique constraint "idx_users_single_owner"',
                    },
                  };
                }
                initialState.users.push({ id: row.id, email: row.email, role: row.role });
                return { error: null };
              },
            };
          }
          if (table === "owner_login_aliases") {
            return {
              insert: async (row: Record<string, unknown>) => {
                aliases.push(row);
                return { error: null };
              },
            };
          }
          throw new Error(`Unexpected table: ${table}`);
        },
      };

      return { admin: admin as never, deletedAuthIds, aliases };
    }

    it("allows exactly ONE initial owner registration, immediately locks permanently, and rejects subsequent registrations", async () => {
      const state: {
        users: Array<{ id: string; email: string; role: string }>;
        authUsers: Array<{ id: string; email: string }>;
      } = { users: [], authUsers: [] };
      const { admin, aliases } = createMockAdminClient(state);

      // Initially open while zero owners exist
      const before = await checkOwnerRegistrationStatus({ adminClient: admin });
      expect(before.registrationOpen).toBe(true);
      expect(before.ownerExists).toBe(false);
      expect(before.reason).toBe("open_no_owner");

      // First owner registration succeeds and immediately locks
      const first = await registerInitialOwnerAccount(
        {
          email: "owner@shaaproductions.studio",
          password: "SuperSecureOwnerPassword123!",
          displayName: "SHAA Studio Owner",
          usernameAlias: "ShaaProduction",
        },
        { adminClient: admin }
      );
      expect(first.ok).toBe(true);
      if (first.ok) {
        expect(first.registrationLockedAfterCreate).toBe(true);
        expect(first.usernameAlias).toBe("ShaaProduction");
      }
      expect(aliases).toHaveLength(1);

      // Re-checking status after restart/refresh reports permanently locked
      const after = await checkOwnerRegistrationStatus({ adminClient: admin });
      expect(after.registrationOpen).toBe(false);
      expect(after.ownerExists).toBe(true);
      expect(after.reason).toBe("locked_owner_exists");

      // Second registration attempt is rejected server-side with HTTP 403
      const second = await registerInitialOwnerAccount(
        {
          email: "attacker@example.com",
          password: "AnotherStrongPassword456!",
        },
        { adminClient: admin }
      );
      expect(second.ok).toBe(false);
      if (!second.ok) {
        expect(second.status).toBe(403);
        expect(second.code).toBe("OWNER_REGISTRATION_LOCKED");
      }
      expect(state.users).toHaveLength(1);
      expect(state.users[0]?.email).toBe("owner@shaaproductions.studio");
    });

    it("protects against simultaneous race conditions (PostgreSQL 23505) and deletes orphaned Auth user", async () => {
      const state = { users: [], authUsers: [], simulateRace23505: true };
      const { admin, deletedAuthIds } = createMockAdminClient(state);

      const raceLoser = await registerInitialOwnerAccount(
        {
          email: "concurrent@example.com",
          password: "RaceConditionPassword123!",
        },
        { adminClient: admin }
      );

      expect(raceLoser.ok).toBe(false);
      if (!raceLoser.ok) {
        expect(raceLoser.status).toBe(403);
        expect(raceLoser.code).toBe("OWNER_REGISTRATION_LOCKED");
      }
      expect(deletedAuthIds).toHaveLength(1);
      expect(state.authUsers).toHaveLength(0);
    });

    it("fails closed when Supabase admin client is unconfigured or DB returns an error", async () => {
      const unconfigured = await checkOwnerRegistrationStatus({ adminClient: null });
      expect(unconfigured.registrationOpen).toBe(false);
      expect(unconfigured.reason).toBe("supabase_unconfigured");

      const { admin } = createMockAdminClient({
        users: [],
        authUsers: [],
        simulateDbError: true,
      });
      const dbFail = await checkOwnerRegistrationStatus({ adminClient: admin });
      expect(dbFail.registrationOpen).toBe(false);
      expect(dbFail.reason).toBe("database_error");
    });
  });

  describe("Phase 1 — Category-Aware Anime Visual Profile Architecture (Profile A & Profile B)", () => {
    it("prevents over-processing lightweight daily-life informational tips (routes to soft_informative, never dramatic)", () => {
      const lightTips = recommendVisualProfileForProject({
        contentType: "informational",
        informationalCategory: "Education",
        presentationStyle: "explainer",
        genres: ["Education"],
        ideaPrompt: "Tips harian cara mengatur jadwal belajar dasar untuk pemula agar lebih fokus",
      });
      expect(lightTips.profile).toBe("informational_anime");
      expect(lightTips.intensity).toBe("soft_informative");
      expect(lightTips.entertainmentPalette).toBeNull();

      const resolvedLight = resolveProjectVisualProfileConfig({
        contentType: "informational",
        informationalCategory: "Education",
        presentationStyle: "explainer",
        ideaPrompt: "Tips harian produktivitas dasar",
      });
      expect(resolvedLight.intensity).toBe("soft_informative");
      expect(resolvedLight.flags.edgeEnhancement).toBe(false);
      expect(resolvedLight.flags.paperTexture).toBe(false);
    });

    it("routes serious history/investigative dossiers to dramatic_informative and science/tech to cinematic_informative", () => {
      const historyDoc = recommendVisualProfileForProject({
        contentType: "informational",
        informationalCategory: "History",
        presentationStyle: "investigative",
        genres: ["History"],
        ideaPrompt: "Investigasi mendalam keruntuhan jalur dagang maritim abad 17",
      });
      expect(historyDoc.profile).toBe("informational_anime");
      expect(historyDoc.intensity).toBe("dramatic_informative");

      const scienceExp = recommendVisualProfileForProject({
        contentType: "informational",
        informationalCategory: "Science",
        presentationStyle: "explainer",
        genres: ["Science"],
        ideaPrompt: "Bagaimana teleskop luar angkasa mengukur jarak galaksi jauh",
      });
      expect(scienceExp.profile).toBe("informational_anime");
      expect(scienceExp.intensity).toBe("cinematic_informative");
    });

    it("routes Entertainment genres to Profile B Cinematic Painterly Anime with all 8 refined palettes, optional paper texture OFF by default & owner override support", () => {
      expect(Object.keys(ENTERTAINMENT_PALETTES)).toHaveLength(8);
      expect(Object.keys(VISUAL_PROFILE_PRESETS)).toHaveLength(6);

      const fantasy = recommendVisualProfileForProject({
        contentType: "entertainment",
        genres: ["Fantasy", "Adventure"],
        ideaPrompt: "Petualangan Neoz, Vara, dan Yuji mencari lentera kuno di lembah angin",
      });
      expect(fantasy.profile).toBe("entertainment_anime");
      expect(fantasy.intensity).toBe("cinematic_painterly");
      expect(fantasy.entertainmentPalette).toBe("warm_daylight");

      const mysteryNight = recommendVisualProfileForProject({
        contentType: "entertainment",
        genres: ["Mystery"],
        ideaPrompt: "Misteri bayangan di malam bulan purnama di stasiun tua",
      });
      expect(mysteryNight.intensity).toBe("expressive_painterly");
      expect(mysteryNight.entertainmentPalette).toBe("night_fantasy");

      const sliceOfLife = recommendVisualProfileForProject({
        contentType: "entertainment",
        genres: ["Comedy"],
        ideaPrompt: "Kekacauan Yuji di dapur pagi hari",
      });
      expect(sliceOfLife.intensity).toBe("soft_painterly");
      expect(sliceOfLife.entertainmentPalette).toBe("comedic_bright");

      // Default Cinematic Painterly (and rainy drama Expressive Painterly) both keep strong paper texture & boiling-paper OFF
      const defaultResolved = resolveProjectVisualProfileConfig({
        contentType: "entertainment",
        genres: ["Drama", "Fantasy"],
        ideaPrompt: "Surat terakhir di bawah hujan sore yang tenang",
      });
      expect(defaultResolved.profile).toBe("entertainment_anime");
      expect(defaultResolved.intensity).toBe("expressive_painterly");
      expect(defaultResolved.entertainmentPalette).toBe("rainy_atmosphere");
      expect(defaultResolved.flags.paperTexture).toBe(false);
      expect(defaultResolved.flags.liftedBlacks).toBe(false);
      expect(defaultResolved.flags.coloredLineart).toBe(false);
      expect(defaultResolved.flags.bloomRimLight).toBe(true);
      expect(defaultResolved.flags.softDiffusion).toBe(true);
      expect(defaultResolved.flags.vignette).toBe(true);
      expect(defaultResolved.flags.filmGrain).toBe(true);
      expect(defaultResolved.params.paperTextureOpacity).toBe(0);
      expect(defaultResolved.params.paperTextureCadence).toBe("static");

      // Owner manual override + legacy normalization + safe anti-artifact clamping
      const overridden = resolveProjectVisualProfileConfig({
        contentType: "entertainment",
        genres: ["Comedy"],
        overrideIntensity: "classic_storybook",
        overridePalette: "gentle_emotional",
        overrideFlags: { paperTexture: true, coloredLineart: false },
        overrideParams: { paperTextureOpacity: 0.99, diffusionOpacity: 0.99, grainStrength: 99 },
      });
      expect(overridden.ownerOverridden).toBe(true);
      expect(overridden.intensity).toBe("cinematic_painterly");
      expect(overridden.entertainmentPalette).toBe("emotional_evening");
      expect(overridden.flags.paperTexture).toBe(true);
      expect(overridden.flags.coloredLineart).toBe(false);
      // Anti-artifact safe caps enforced
      expect(overridden.params.paperTextureOpacity).toBeLessThanOrEqual(0.25);
      expect(overridden.params.diffusionOpacity).toBeLessThanOrEqual(0.3);
      expect(overridden.params.grainStrength).toBeLessThanOrEqual(14);

      const directive = buildVisualProfilePromptDirective(overridden);
      expect(directive).toContain("entertainment_anime");
      expect(directive).toContain("cinematic_painterly");
      expect(directive).toContain("emotional_evening");
      expect(directive.toLowerCase()).toContain("painterly");
      expect(buildVisualProfileNegativeConstraints(overridden).length).toBeGreaterThanOrEqual(5);
    });
  });

  describe("Phase 2 & 3 — Modular Compositing Fallbacks, Selective 12-in-24 Motion Engine & Worker Parity", () => {
    it("separates deliberate character acting (12-in-24) from rapid camera pans and lip-sync close-ups (24 FPS)", () => {
      const plan = buildEpisodeMotionPlan(
        [
          {
            clipOrder: 1,
            cameraDirection: "Static medium two-shot",
            promptVisual: "Neoz stands quietly holding a notebook, subtle shoulder shift",
            hasSpokenDialogue: false,
            dialogueWordCount: 0,
          },
          {
            clipOrder: 2,
            cameraDirection: "Fast horizontal panning tracking shot across the rooftop",
            promptVisual: "Camera tracks across city skyline",
            hasSpokenDialogue: false,
            dialogueWordCount: 0,
          },
          {
            clipOrder: 3,
            cameraDirection: "Close-up facial focus on Vara speaking warmly",
            promptVisual: "Vara speaks a clear explanatory paragraph with mouth articulation",
            hasSpokenDialogue: true,
            dialogueWordCount: 14,
          },
        ],
        { mode: "auto_smart", targetOutputFps: 24 }
      );

      expect(plan.clips[0]?.treatment).toBe("character_acting_twos_12_in_24");
      expect(plan.clips[0]?.ffmpegMotionFilters).toEqual(["fps=12:round=near", "fps=24"]);
      expect(plan.clips[1]?.treatment).toBe("camera_smooth_24fps");
      expect(plan.clips[1]?.ffmpegMotionFilters).toEqual(["fps=24"]);
      expect(plan.clips[2]?.treatment).toBe("lip_sync_protected_24fps");
      expect(plan.clips[2]?.ffmpegMotionFilters).toEqual(["fps=24"]);
      expect(plan.requiresPerClipCadenceGraph).toBe(true);

      const smoothAll = classifyClipMotionCadence(
        { clipOrder: 1, cameraDirection: "Static shot" },
        { mode: "smooth_24fps", targetOutputFps: 24 }
      );
      expect(smoothAll.treatment).toBe("camera_smooth_24fps");
      expect(smoothAll.effectiveCharacterFps).toBe(24);
    });

    it("falls back cleanly when optional FFmpeg filters are missing without crashing or silently hiding degradation", () => {
      const profileA = resolveProjectVisualProfileConfig({
        contentType: "informational",
        informationalCategory: "History",
        presentationStyle: "investigative",
      });

      // Simulate minimal FFmpeg build missing sobel, gblur, vignette, noise (only edgedetect & boxblur present)
      const limitedFilters = new Set([
        "scale",
        "pad",
        "fps",
        "setsar",
        "format",
        "split",
        "eq",
        "colorbalance",
        "edgedetect",
        "boxblur",
        "lutrgb",
        "negate",
        "blend",
      ]);

      const graph = buildModularCompositingFilterGraph({
        inputLabel: "[vnorm]",
        width: 1280,
        height: 720,
        fps: 24,
        aspectRatio: "16:9",
        totalDurationSeconds: 12,
        visualProfile: profileA,
        availableFilters: limitedFilters,
      });

      expect(graph.appliedEffects).toContain("color_grading");
      expect(graph.appliedEffects).toContain("edge_enhancement");
      expect(graph.appliedEffects).toContain("bloom_rim_light");
      expect(graph.skippedEffects).toContain("vignette");
      expect(graph.skippedEffects).toContain("film_grain");
      expect(graph.fallbackDisclosures.join(" ")).toContain("edgedetect");
      expect(graph.fallbackDisclosures.join(" ")).toContain("boxblur");
      expect(graph.fallbackDisclosures.length).toBeGreaterThanOrEqual(4);
      expect(graph.filterParts.join(";")).toContain("edgedetect");
      expect(graph.filterParts.join(";")).toContain("boxblur");
    });

    it("maintains filter_complex & branding parity between TypeScript LocalFfmpegAssembler and standalone scripts/ffmpeg-worker.mjs", async () => {
      const worker = await importStandaloneWorker();
      const profileB = resolveProjectVisualProfileConfig({
        contentType: "entertainment",
        genres: ["Fantasy"],
        overrideIntensity: "cinematic_painterly",
        overridePalette: "soft_sunset",
      });

      const tsBuilt = buildFfmpegAssemblyArgs({
        concatListPath: "/tmp/concat.txt",
        outputPath: "/tmp/out.mp4",
        exportResolution: "1080p",
        aspectRatio: "16:9",
        fps: 24,
        totalDurationSeconds: 12,
        targetLufs: -14,
        visualProfile: profileB,
        fontFile: null,
        branding: {
          cornerWatermarkText: "ShaaProduction",
          endingCenterText: "ShaaProduction",
          endingWindowSeconds: 3.5,
          separateEndCard: false,
        },
      });

      const mjsBuilt = worker.buildFfmpegArgs({
        concatListPath: "/tmp/concat.txt",
        outputPath: "/tmp/out.mp4",
        exportResolution: "1080p",
        aspectRatio: "16:9",
        fps: 24,
        totalDurationSeconds: 12,
        targetLufs: -14,
        visualProfile: profileB,
        fontFile: null,
      });

      expect(tsBuilt.usesFilterComplex).toBe(true);
      expect(mjsBuilt.usesFilterComplex).toBe(true);
      expect(tsBuilt.branding.separateEndCard).toBe(false);
      expect(mjsBuilt.separateEndCard).toBe(false);
      expect(tsBuilt.appliedEffects).toEqual(mjsBuilt.appliedEffects);
      expect(tsBuilt.appliedEffects).toEqual(
        expect.arrayContaining([
          "color_grading",
          "bloom_rim_light",
          "soft_diffusion_orton",
          "vignette",
          "film_grain",
        ])
      );
      expect(tsBuilt.appliedEffects.join(" ")).not.toContain("paper_texture");
      expect(tsBuilt.appliedEffects).not.toContain("lifted_blacks");
      expect(tsBuilt.appliedEffects).not.toContain("colored_lineart");
      expect(tsBuilt.args.join(" ")).toContain("ShaaProduction");
      expect(mjsBuilt.args.join(" ")).toContain("ShaaProduction");

      // Optional opt-in paper texture still achieves exact TS <-> MJS parity when explicitly toggled ON
      const profileBOptInPaper = resolveProjectVisualProfileConfig({
        contentType: "entertainment",
        genres: ["Fantasy"],
        overrideIntensity: "cinematic_painterly",
        overrideFlags: { paperTexture: true },
      });
      const tsOptIn = buildFfmpegAssemblyArgs({
        concatListPath: "/tmp/concat.txt",
        outputPath: "/tmp/out-optin.mp4",
        exportResolution: "1080p",
        aspectRatio: "16:9",
        fps: 24,
        totalDurationSeconds: 12,
        targetLufs: -14,
        visualProfile: profileBOptInPaper,
        paperTextureInputPath: "/tmp/paper-static.png",
        paperTextureInputIsConcatLoop: false,
        fontFile: null,
      });
      const mjsOptIn = worker.buildFfmpegArgs({
        concatListPath: "/tmp/concat.txt",
        outputPath: "/tmp/out-optin.mp4",
        exportResolution: "1080p",
        aspectRatio: "16:9",
        fps: 24,
        totalDurationSeconds: 12,
        targetLufs: -14,
        visualProfile: profileBOptInPaper,
        paperTextureInputPath: "/tmp/paper-static.png",
        paperTextureInputIsConcatLoop: false,
        fontFile: null,
      });
      expect(tsOptIn.appliedEffects).toEqual(mjsOptIn.appliedEffects);
      expect(tsOptIn.appliedEffects).toContain("paper_texture_softlight_static");
    });

    it("verifies 4 original reusable watercolor paper textures exist on disk in assets/textures/paper/", async () => {
      const paperDir = path.resolve(process.cwd(), "assets", "textures", "paper");
      const files = await fsp.readdir(paperDir);
      const pngs = files.filter((f) => f.endsWith(".png"));
      expect(pngs.length).toBeGreaterThanOrEqual(4);
      for (const file of pngs) {
        const bytes = await fsp.readFile(path.join(paperDir, file));
        // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
        expect(bytes[0]).toBe(0x89);
        expect(bytes[1]).toBe(0x50);
        expect(bytes[2]).toBe(0x4e);
        expect(bytes[3]).toBe(0x47);
      }
    });
  });

  describe("Addendum #2–#10 — Workflow Modes, Narrator vs Presenter, Research Integrity, Yuji Asset, No QRIS & Paid Gates", () => {
    it("enforces Post YouTube, Post Short (TikTok max 5 episodes & YouTube Shorts), Narrator Voice, and Research Record schemas", () => {
      expect(ENTERTAINMENT_GENRES.length).toBeGreaterThanOrEqual(8);
      expect(INFORMATIONAL_CATEGORIES.length).toBeGreaterThanOrEqual(8);
      expect(INFORMATIONAL_PRESENTATION_STYLES.length).toBeGreaterThanOrEqual(6);
      expect(RECOMMENDED_DEFAULT_DURATIONS.entertainmentYoutubeSeconds).toBe(300);
      expect(RECOMMENDED_DEFAULT_DURATIONS.informationalYoutubeSeconds).toBe(600);
      expect(RECOMMENDED_DEFAULT_DURATIONS.maxTikTokSeriesEpisodes).toBe(5);

      // Post Short targeting TikTok rejects > 5 episodes
      const overCap = createProjectInputSchema.safeParse({
        title: "TikTok Mini Series",
        ideaPrompt: "Serial pendek komedi Yuji dan Neoz di pasar malam",
        contentType: "entertainment",
        genres: ["Comedy"],
        platform: "short",
        workflowMode: "post_short",
        shortFormPlatforms: ["tiktok", "youtube_shorts"],
        targetEpisodes: 6,
        episodeNumber: 1,
        presenterSlug: null,
        narratorSlug: "vara",
        mainCastSlugs: ["neoz", "yuji"],
        aspectRatio: "9:16",
        targetDurationSeconds: 30,
      });
      expect(overCap.success).toBe(false);

      // Informational Post YouTube with separate Visual Presenter vs Narrator Voice + Research Record
      const infoValid = createProjectInputSchema.safeParse({
        title: "Sejarah Jalur Rempah",
        ideaPrompt: "Dokumenter edukasi tentang pelayaran Nusantara berdasarkan arsip maritim resmi",
        contentType: "informational",
        genres: ["History"],
        informationalCategory: "History",
        presentationStyle: "documentary",
        platform: "youtube",
        workflowMode: "post_youtube",
        presenterSlug: "vara",
        narratorSlug: "neoz",
        mainCastSlugs: ["vara"],
        aspectRatio: "16:9",
        targetDurationSeconds: 600,
        visualProfile: "informational_anime",
        visualIntensity: "dramatic_informative",
        motionMode: "auto_smart",
        researchRecord: {
          researchTopic: "Jalur Rempah Nusantara Abad 16",
          mainFindings: ["Maluku menjadi pusat cengkeh dunia pada abad ke-16."],
          importantClaims: [
            {
              claim: "Cengkeh hanya tumbuh asli di Kepulauan Maluku pada awal abad ke-16.",
              sourceTitle: "Arsip Maritim Nusantara",
              verificationStatus: "verified",
            },
          ],
          uncertaintyNotes: "Estimasi tonase kapal dagang tahunan bervariasi antar catatan pelabuhan.",
        },
        informationalSources: [
          {
            title: "Arsip Maritim Nusantara",
            sourceUrl: "https://example.org/arsip-maritim",
            publisher: "Lembaga Sejarah",
            publishedDate: "2024-05-12",
            accessedDate: "2026-12-10",
            reliabilityNotes: "Arsip primer terkurasi",
            summary: "Catatan jalur rempah",
            keyFacts: ["Cengkeh berasal dari Maluku"],
            verified: true,
          },
        ],
      });
      expect(infoValid.success).toBe(true);
    });

    it("keeps Visual Presenter and Owner-Controlled Narrator Voice separate in prompts & cast discipline", () => {
      const project: ProjectSummaryRecord = {
        id: "11111111-1111-4111-8111-111111111111",
        seriesId: null,
        seriesTitle: null,
        episodeId: null,
        episodeNumber: 1,
        episodeTitle: null,
        title: "Sains Cahaya Bintang",
        ideaPrompt: "Penjelasan dokumenter bagaimana spektrum bintang dianalisis oleh astronom",
        contentType: "informational",
        genres: ["Science"],
        platform: "youtube",
        workflowMode: "post_youtube",
        informationalCategory: "Science",
        presentationStyle: "documentary",
        presenterSlug: "vara",
        narratorSlug: "neoz",
        mainCastSlugs: ["vara"],
        dialogueLanguage: "id",
        aspectRatio: "16:9",
        generationResolution: "768P",
        targetResolution: "1080p",
        targetDurationSeconds: 30,
        endingType: "complete",
        visualProfile: "informational_anime",
        visualIntensity: "cinematic_informative",
        motionMode: "auto_smart",
        researchRecord: {
          researchTopic: "Spektroskopi Bintang",
          mainFindings: ["Garis serapan menunjukkan komposisi kimia bintang."],
          importantClaims: [],
          uncertaintyNotes: "Jarak bintang sangat redup memiliki margin galat paralaks.",
        },
        stage: "create",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const msgs = buildCreativeStoryMessages({ project });
      const combined = msgs.map((m) => m.content).join("\n");
      expect(combined).toContain("OWNER-SELECTED NARRATOR VOICE");
      expect(combined).toContain("Neoz (neoz)");
      expect(combined).toContain("Vara (vara)");
      expect(combined).toContain("INFORMATIONAL RESEARCH INTEGRITY");
      expect(combined).toContain("Spektroskopi Bintang");
      expect(combined).toContain("cinematic_informative");

      // Cast discipline allows owner-selected narrator (`neoz`) to speak narration without forcing him on-screen
      const enforced = enforceProjectCastDiscipline(
        {
          title: "Sains Cahaya Bintang",
          synopsis: "Spektroskopi bintang",
          hook: "Hook",
          storyOutline: "Outline",
          conflict: "Question",
          plotTwist: "Discovery",
          climax: "Insight",
          ending: "Close",
          researchSources: [],
          newCharacters: [],
          environments: [
            {
              name: "Observatory",
              architectureSpec: "Dome",
              layoutSpec: "Center",
              propsSpec: "Telescope",
              lightingSpec: "Cool slate",
              colorPalette: "Slate",
              cameraOrientationRules: "180",
            },
          ],
          scenes: [
            {
              sceneNumber: 1,
              title: "Opening",
              durationSeconds: 6,
              environmentName: "Observatory",
              promptVisual: "Vara points toward star spectrum diagram",
              cameraDirection: "Slow push-in",
              actingDirection: { expression: "Calm", posture: "Upright", pacing: "Steady" },
              dialogueLines: [
                {
                  id: "l1",
                  speakerSlug: "neoz",
                  speakerName: "Neoz",
                  text: "Cahaya bintang menyimpan jejak unsur kimianya.",
                  startSec: 0.4,
                  endSec: 4.0,
                  emotion: "calm",
                  faceSafeZone: "bottom_safe",
                },
                {
                  id: "l2",
                  speakerSlug: "yuji", // Unselected mascot — MUST be stripped/reassigned!
                  speakerName: "Yuji",
                  text: "Halo!",
                  startSec: 4.2,
                  endSec: 5.5,
                  emotion: "happy",
                  faceSafeZone: "bottom_safe",
                },
              ],
              audioDirection: {
                mood: "calm",
                bgmCue: "soft synth",
                sfxCues: [],
                ambientCue: "",
                nativeAudioEnabled: true,
              },
              subtitleDirection: { position: "bottom_safe", speakerStyled: true, notes: "" },
              continuityNotes: "",
              characterSlugs: ["vara", "yuji"],
              characterAssignments: [],
              inputMode: "images",
              storyboards: [
                {
                  panelOrder: 1,
                  shotType: "Medium",
                  framingNotes: "16:9",
                  actionDescription: "Vara presents spectrum",
                },
              ],
            },
          ],
        },
        { presenterSlug: "vara", narratorSlug: "neoz", mainCastSlugs: ["vara"] }
      );

      expect(enforced.story.scenes[0]?.characterSlugs).toEqual(["vara"]);
      expect(enforced.story.scenes[0]?.dialogueLines[0]?.speakerSlug).toBe("neoz");
      expect(enforced.story.scenes[0]?.dialogueLines[1]?.speakerSlug).toBe("vara");
      expect(enforced.correctedDisallowedSlugs).toContain("yuji");
    });

    it("enriches TikTok 30s promotional teaser metadata & video prompt visual profile directives cleanly", () => {
      const pkg = buildPublishingPackage({
        productionRunId: "run-1",
        projectId: "proj-1",
        projectTitle: "Gerbang Lentera",
        storySummary: "Kisah petualangan Neoz dan Vara.",
        genres: ["Fantasy"],
        presenterSlug: "vara",
        language: "id",
        clips: [
          { clipOrder: 1, sceneTitle: "Hook Lentera", durationSeconds: 10, characterSlugs: ["vara"] },
          { clipOrder: 2, sceneTitle: "Misteri Gerbang", durationSeconds: 10, characterSlugs: ["neoz", "vara"] },
          { clipOrder: 3, sceneTitle: "Konfrontasi", durationSeconds: 10, characterSlugs: ["neoz"] },
          { clipOrder: 4, sceneTitle: "Penutup", durationSeconds: 10, characterSlugs: ["vara"] },
        ],
      });

      expect(pkg.tiktokTeaser30s.aspectRatio).toBe("9:16");
      expect(pkg.tiktokTeaser30s.selectedSeconds).toBe(30);
      expect(pkg.tiktokTeaser30s.clipOrders).toEqual([1, 2, 3]);
      expect(pkg.tiktokTeaser30s.hookLine).toContain("Gerbang Lentera");
      expect(pkg.tiktokTeaser30s.separateOutputNotice).toContain("9:16");
      expect(pkg.tiktokTeaser30s.callToAction).toContain("YouTube");
      expect(pkg.thumbnail.paidImageGenerationUsed).toBe(false);
      expect(pkg.autoPublishEnabled).toBe(false);

      const visualCfg = resolveProjectVisualProfileConfig({
        contentType: "entertainment",
        genres: ["Fantasy"],
      });
      const prompt = compileAnimeStyleLockedVideoPrompt({
        sceneActionPrompt: "Vara raises an ancient warm lantern in a twilight alley",
        characterLockLines: ["Vara: dark purple hair, violet eyes"],
        environmentLock: "Twilight lantern alley",
        cameraDirection: "Slow deliberate push-in",
        aspectRatio: "16:9",
        hasVisualReferenceAnchor: true,
        visualProfile: visualCfg,
        motionMode: "auto_smart",
      });
      expect(prompt).toContain("entertainment_anime");
      expect(prompt).toContain("12-in-24 Animate-on-Twos");
    });

    it("enforces Latest Yuji voice reference, keeps paid gates strictly OFF, and contains ZERO QRIS code", () => {
      const yujiReview = CHARACTER_REFERENCE_REVIEWS.yuji;
      expect(yujiReview.activeVoiceAsset.intakeFilename).toBe(
        "voice_yuji- animation character, friendly.mp3"
      );
      expect(yujiReview.supersededVoiceAssets?.[0]?.intakeFilename).toBe(
        "voice_yuji - encouraging, clear and steady.mp3"
      );
      expect(yujiReview.supersededVoiceAssets?.[0]?.status).toBe("superseded_inactive");
      expect(CHARACTER_REFERENCE_REVIEWS.neoz.activeVoiceAsset.intakeFilename).toContain(
        "uploaded_media_"
      );
      expect(CHARACTER_REFERENCE_REVIEWS.vara.activeVoiceAsset.intakeFilename).toContain(
        "uploaded_media_"
      );
      expect(CHARACTER_IDENTITY_BIBLE.yuji.character_slug).toBe("yuji");

      // Paid generation gates strictly OFF
      expect(PAID_VIDEO_GENERATION_ENABLED).toBe(false);
      expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);

      // Zero QRIS routes, payment gateways, or QRIS additions in any API / production / creative / worker modules
      const excludedDirs = [
        path.resolve(process.cwd(), "src", "app", "api"),
        path.resolve(process.cwd(), "src", "lib", "production"),
        path.resolve(process.cwd(), "src", "lib", "creative"),
        path.resolve(process.cwd(), "src", "lib", "worker"),
        path.resolve(process.cwd(), "scripts"),
      ];
      const qrisHits: string[] = [];
      const walk = (dir: string) => {
        if (!fsSync.existsSync(dir)) return;
        for (const entry of fsSync.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else if (/\.(ts|tsx|js|mjs)$/i.test(entry.name)) {
            const content = fsSync.readFileSync(full, "utf8");
            if (/\bqris\b/i.test(content)) {
              qrisHits.push(path.relative(process.cwd(), full));
            }
          }
        }
      };
      for (const r of excludedDirs) walk(r);
      expect(qrisHits).toEqual([]);
    });

    it("keeps client bundles free of runtime Zod imports", () => {
      const clientFiles = [
        "src/lib/production/visual-profiles.ts",
        "src/lib/production/anime-motion.ts",
        "src/lib/creative/constants.ts",
        "src/components/CreateProjectWizard.tsx",
        "src/components/ProductionRoomClient.tsx",
        "src/components/LoginForm.tsx",
      ];
      for (const rel of clientFiles) {
        const src = fsSync.readFileSync(path.resolve(process.cwd(), rel), "utf8");
        expect(src).not.toMatch(/from\s+["']zod["']/);
      }
    });
  });

  describe("Step 5 — Real Local FFmpeg 9.1 Compositing, 6-Scenario Visual QA Matrix & ffprobe Verification Benchmarks", () => {
    it(
      "renders all 6 required local FFmpeg 9.1 QA scenarios (4 Entertainment Painterly + 2 Informational Regression) with mixed 12-in-24/24p motion and rejects corrupt outputs via ffprobe",
      async () => {
        const ffmpegBin = findInstalledFfmpegBinary();
        if (!ffmpegBin || !(await isExecutableAvailable(ffmpegBin))) {
          return;
        }
        const ffprobeBin = resolveFfprobeBinaryPath(ffmpegBin);
        const filters = await probeFfmpegAvailableFilters(ffmpegBin);
        expect(filters.has("sobel")).toBe(true);
        expect(filters.has("gblur")).toBe(true);
        expect(filters.has("blend")).toBe(true);
        expect(filters.has("vignette")).toBe(true);
        expect(filters.has("noise")).toBe(true);
        expect(filters.has("drawtext")).toBe(true);
        expect(filters.has("ass")).toBe(true);

        const workDir = await fsp.mkdtemp(
          path.join(os.tmpdir(), "shaa-phase9-compositing-")
        );
        const assembler = new LocalFfmpegAssembler({ binaryPath: ffmpegBin });
        const standaloneWorker = await importStandaloneWorker();
        const standaloneAssembler = standaloneWorker.createRealFfmpegAssembler({
          binaryPath: ffmpegBin,
        });

        try {
          // Synthesize $0.00 local test clips (16:9 and 9:16), voice MP3, BGM MP3, and .ass subtitle
          const clipActing16 = path.join(workDir, "clip-acting-16x9.mp4");
          const clipPan16 = path.join(workDir, "clip-pan-16x9.mp4");
          const clipShort916 = path.join(workDir, "clip-short-9x16.mp4");
          const voicePath = path.join(workDir, "voice-narrator.mp3");
          const bgmPath = path.join(workDir, "bgm-painterly.mp3");
          const subPath = path.join(workDir, "episode.ass");

          await Promise.all([
            execFileAsync(
              ffmpegBin,
              [
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc2=size=960x540:rate=24:duration=2.5",
                "-f", "lavfi", "-i", "sine=frequency=240:sample_rate=48000:duration=2.5",
                "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-shortest", clipActing16,
              ],
              { shell: false }
            ),
            execFileAsync(
              ffmpegBin,
              [
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "smptebars=size=960x540:rate=24:duration=2.5",
                "-f", "lavfi", "-i", "sine=frequency=320:sample_rate=48000:duration=2.5",
                "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-shortest", clipPan16,
              ],
              { shell: false }
            ),
            execFileAsync(
              ffmpegBin,
              [
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc2=size=540x960:rate=24:duration=3",
                "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                "-an", clipShort916,
              ],
              { shell: false }
            ),
            execFileAsync(
              ffmpegBin,
              [
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2.5",
                "-c:a", "libmp3lame", "-b:a", "128k", voicePath,
              ],
              { shell: false }
            ),
            execFileAsync(
              ffmpegBin,
              [
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "sine=frequency=180:sample_rate=48000:duration=5",
                "-c:a", "libmp3lame", "-b:a", "128k", bgmPath,
              ],
              { shell: false }
            ),
          ]);

          await fsp.writeFile(
            subPath,
            [
              "[Script Info]",
              "ScriptType: v4.00+",
              "PlayResX: 1280",
              "PlayResY: 720",
              "",
              "[V4+ Styles]",
              "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
              "Style: Default,Arial,36,&H00FFFFFF,&H000000FF,&H000F0A09,&H80000000,1,0,0,0,100,100,0,0,1,2,1,2,40,40,40,1",
              "",
              "[Events]",
              "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
              "Dialogue: 0,0:00:00.20,0:00:02.40,Default,Neoz,0,0,0,,Pengujian compositing anime SHAA Productions.",
            ].join("\n"),
            "utf8"
          );

          // Scenario 1: Entertainment soft_painterly (16:9 720p, warm_daylight, paper texture OFF)
          const profileBSoft = resolveProjectVisualProfileConfig({
            contentType: "entertainment",
            genres: ["Slice of Life", "Comedy"],
            overrideIntensity: "soft_painterly",
            overridePalette: "warm_daylight",
          });
          const outBSoft = path.join(workDir, "out-ent-soft-painterly-16x9.mp4");
          const resBSoft = await assembler.assemble({
            workDir,
            outputPath: outBSoft,
            clips: [
              {
                clipOrder: 1,
                localPath: clipActing16,
                durationSeconds: 2.5,
                cameraDirection: "Gentle medium two-shot",
                promptVisual: "Vara and Yuji walk along a sunlit canal bridge",
              },
            ],
            audioTracks: [
              { kind: "voice", localPath: voicePath, startOffsetSeconds: 0.1, volume: 1.0 },
              { kind: "bgm", localPath: bgmPath, startOffsetSeconds: 0, volume: 0.2, loop: true },
            ],
            subtitleLocalPath: subPath,
            nativeResolution: "768P",
            exportResolution: "720p",
            aspectRatio: "16:9",
            fps: 24,
            targetLufs: -14,
            clipCrossfadeSeconds: 0,
            visualProfile: profileBSoft,
            motionConfig: { mode: "auto_smart", targetOutputFps: 24 },
            branding: {
              cornerWatermarkText: "ShaaProduction",
              endingCenterText: "ShaaProduction",
              endingWindowSeconds: 1.5,
              separateEndCard: false,
            },
          });
          expect(resBSoft.realFfmpegExecuted).toBe(true);
          expect(resBSoft.compositingReport?.profile).toBe("entertainment_anime");
          expect(resBSoft.compositingReport?.intensity).toBe("soft_painterly");
          expect(resBSoft.compositingReport?.appliedEffects).toEqual(
            expect.arrayContaining([
              "color_grading",
              "bloom_rim_light",
              "soft_diffusion_orton",
              "film_grain",
            ])
          );
          expect(resBSoft.compositingReport?.appliedEffects).not.toContain("vignette");
          expect(resBSoft.compositingReport?.appliedEffects.join(" ")).not.toContain("paper_texture");
          expect(resBSoft.outputVerification?.verified).toBe(true);
          expect(resBSoft.outputVerification?.width).toBe(1280);
          expect(resBSoft.outputVerification?.height).toBe(720);
          expect(resBSoft.outputVerification?.fps).toBeCloseTo(24, 0);

          // Scenario 2: Entertainment cinematic_painterly (16:9 720p, soft_sunset, mixed 12-in-24 / 24p motion, paper texture OFF)
          const profileBCinematic = resolveProjectVisualProfileConfig({
            contentType: "entertainment",
            genres: ["Fantasy", "Adventure"],
            overrideIntensity: "cinematic_painterly",
            overridePalette: "soft_sunset",
          });
          const outBCinematic = path.join(workDir, "out-ent-cinematic-painterly-16x9.mp4");
          const resBCinematic = await assembler.assemble({
            workDir,
            outputPath: outBCinematic,
            clips: [
              {
                clipOrder: 1,
                localPath: clipActing16,
                durationSeconds: 2.5,
                cameraDirection: "Calm medium shot",
                promptVisual: "Vara holds a glowing lantern at golden sunset",
              },
              {
                clipOrder: 2,
                localPath: clipPan16,
                durationSeconds: 2.5,
                cameraDirection: "Smooth horizontal panning tracking shot across the valley",
                promptVisual: "Wind ripples across painted lakeside grass at golden hour",
              },
            ],
            audioTracks: [
              { kind: "voice", localPath: voicePath, startOffsetSeconds: 0.1, volume: 1.0 },
              { kind: "bgm", localPath: bgmPath, startOffsetSeconds: 0, volume: 0.22, loop: true },
            ],
            subtitleLocalPath: subPath,
            nativeResolution: "768P",
            exportResolution: "720p",
            aspectRatio: "16:9",
            fps: 24,
            targetLufs: -14,
            clipCrossfadeSeconds: 0,
            visualProfile: profileBCinematic,
            motionConfig: { mode: "auto_smart", targetOutputFps: 24 },
            branding: {
              cornerWatermarkText: "ShaaProduction",
              endingCenterText: "ShaaProduction",
              endingWindowSeconds: 2.5,
              separateEndCard: false,
            },
          });
          expect(resBCinematic.realFfmpegExecuted).toBe(true);
          expect(resBCinematic.fileSizeBytes).toBeGreaterThan(20_000);
          expect(resBCinematic.compositingReport?.profile).toBe("entertainment_anime");
          expect(resBCinematic.compositingReport?.intensity).toBe("cinematic_painterly");
          expect(resBCinematic.compositingReport?.appliedEffects).toEqual(
            expect.arrayContaining([
              "color_grading",
              "bloom_rim_light",
              "soft_diffusion_orton",
              "vignette",
              "film_grain",
            ])
          );
          expect(resBCinematic.compositingReport?.appliedEffects.join(" ")).not.toContain(
            "paper_texture"
          );
          expect(resBCinematic.compositingReport?.motionSummary.twosClipCount).toBe(1);
          expect(resBCinematic.compositingReport?.motionSummary.smoothClipCount).toBe(1);
          expect(resBCinematic.outputVerification?.verified).toBe(true);
          expect(resBCinematic.outputVerification?.width).toBe(1280);
          expect(resBCinematic.outputVerification?.height).toBe(720);
          expect(resBCinematic.outputVerification?.fps).toBeCloseTo(24, 0);

          // Scenario 3: Entertainment expressive_painterly (16:9 720p, emotional_evening, paper texture OFF)
          const profileBExpressive = resolveProjectVisualProfileConfig({
            contentType: "entertainment",
            genres: ["Drama", "Mystery"],
            overrideIntensity: "expressive_painterly",
            overridePalette: "emotional_evening",
          });
          const outBExpressive = path.join(workDir, "out-ent-expressive-painterly-16x9.mp4");
          const resBExpressive = await assembler.assemble({
            workDir,
            outputPath: outBExpressive,
            clips: [
              {
                clipOrder: 1,
                localPath: clipActing16,
                durationSeconds: 2.5,
                cameraDirection: "Intimate emotional close-up",
                promptVisual: "Neoz stands quietly by a twilight window in emotional dusk light",
              },
            ],
            audioTracks: [
              { kind: "voice", localPath: voicePath, startOffsetSeconds: 0.1, volume: 1.0 },
            ],
            nativeResolution: "768P",
            exportResolution: "720p",
            aspectRatio: "16:9",
            fps: 24,
            targetLufs: -14,
            clipCrossfadeSeconds: 0,
            visualProfile: profileBExpressive,
            motionConfig: { mode: "animate_on_twos_12_in_24", targetOutputFps: 24 },
            branding: {
              cornerWatermarkText: "ShaaProduction",
              endingCenterText: "ShaaProduction",
              endingWindowSeconds: 1.5,
              separateEndCard: false,
            },
          });
          expect(resBExpressive.realFfmpegExecuted).toBe(true);
          expect(resBExpressive.compositingReport?.profile).toBe("entertainment_anime");
          expect(resBExpressive.compositingReport?.intensity).toBe("expressive_painterly");
          expect(resBExpressive.compositingReport?.appliedEffects).toEqual(
            expect.arrayContaining([
              "color_grading",
              "bloom_rim_light",
              "soft_diffusion_orton",
              "vignette",
              "film_grain",
            ])
          );
          expect(resBExpressive.compositingReport?.appliedEffects.join(" ")).not.toContain(
            "paper_texture"
          );
          expect(resBExpressive.outputVerification?.verified).toBe(true);
          expect(resBExpressive.outputVerification?.width).toBe(1280);
          expect(resBExpressive.outputVerification?.height).toBe(720);
          expect(resBExpressive.outputVerification?.fps).toBeCloseTo(24, 0);

          // Scenario 4: Entertainment cinematic_painterly (9:16 720p via standalone worker, rainy_atmosphere + legacy payload normalization verification)
          const profileBVertical = resolveProjectVisualProfileConfig({
            contentType: "entertainment",
            genres: ["Drama"],
            overrideIntensity: "cinematic_painterly",
            overridePalette: "rainy_atmosphere",
            aspectRatio: "9:16",
          });
          const resBVertical = await standaloneAssembler.assemble({
            workDir,
            clips: [
              {
                clipOrder: 1,
                localPath: clipShort916,
                durationSeconds: 3,
                cameraDirection: "Vertical emotional close-up",
                promptVisual: "Raindrops shimmer on cobblestone beside Vara under warm lamp glow",
                hasSpokenDialogue: true,
                dialogueWordCount: 8,
              },
            ],
            audioTracks: [
              { kind: "voice", localPath: voicePath, startOffsetSeconds: 0.1, volume: 1.0 },
            ],
            subtitleLocalPath: null,
            outputFileName: "out-ent-cinematic-painterly-9x16.mp4",
            nativeResolution: "768P",
            exportResolution: "720p",
            aspectRatio: "9:16",
            framingMode: "pad",
            fps: 24,
            targetLufs: -14,
            // Pass legacy intensity string to verify standalone worker normalizes transparently
            visualProfile: {
              ...profileBVertical,
              intensity: "classic_storybook",
              entertainmentPalette: "gentle_emotional",
            },
            motionConfig: { mode: "auto_smart", targetOutputFps: 24 },
          });
          expect(resBVertical.fileSizeBytes).toBeGreaterThan(10_000);
          expect(resBVertical.width).toBe(720);
          expect(resBVertical.height).toBe(1280);
          expect(resBVertical.compositingReport?.profile).toBe("entertainment_anime");
          expect(resBVertical.compositingReport?.intensity).toBe("cinematic_painterly");
          expect(resBVertical.compositingReport?.appliedEffects).toEqual(
            expect.arrayContaining([
              "color_grading",
              "bloom_rim_light",
              "soft_diffusion_orton",
              "vignette",
              "film_grain",
            ])
          );
          expect(resBVertical.compositingReport?.appliedEffects.join(" ")).not.toContain(
            "paper_texture"
          );
          expect(resBVertical.outputVerification?.verified).toBe(true);
          expect(resBVertical.outputVerification?.audioCodec).toBe("aac");

          // Scenario 5: Informational cinematic_informative (16:9 720p — Profile A regression, UNCHANGED)
          const profileA = resolveProjectVisualProfileConfig({
            contentType: "informational",
            informationalCategory: "Science",
            presentationStyle: "explainer",
          });
          const outA = path.join(workDir, "out-profile-a-cinematic.mp4");
          const resA = await assembler.assemble({
            workDir,
            outputPath: outA,
            clips: [
              {
                clipOrder: 1,
                localPath: clipActing16,
                durationSeconds: 2.5,
                cameraDirection: "Static medium character shot",
                promptVisual: "Neoz explains orbital mechanics calmly",
              },
              {
                clipOrder: 2,
                localPath: clipPan16,
                durationSeconds: 2.5,
                cameraDirection: "Smooth horizontal panning tracking shot across diagram",
                promptVisual: "Wide orbital pan",
              },
            ],
            audioTracks: [
              { kind: "voice", localPath: voicePath, startOffsetSeconds: 0.2, volume: 1.0 },
              { kind: "bgm", localPath: bgmPath, startOffsetSeconds: 0, volume: 0.22, loop: true },
            ],
            subtitleLocalPath: subPath,
            nativeResolution: "768P",
            exportResolution: "720p",
            aspectRatio: "16:9",
            fps: 24,
            targetLufs: -14,
            clipCrossfadeSeconds: 0,
            includeNativeClipAudio: true,
            nativeAudioVolume: 0.15,
            visualProfile: profileA,
            motionConfig: { mode: "auto_smart", targetOutputFps: 24 },
            branding: {
              cornerWatermarkText: "ShaaProduction",
              endingCenterText: "ShaaProduction",
              endingWindowSeconds: 2.5,
              separateEndCard: false,
            },
          });
          expect(resA.realFfmpegExecuted).toBe(true);
          expect(resA.fileSizeBytes).toBeGreaterThan(20_000);
          expect(resA.compositingReport?.profile).toBe("informational_anime");
          expect(resA.compositingReport?.intensity).toBe("cinematic_informative");
          expect(resA.compositingReport?.appliedEffects).toEqual(
            expect.arrayContaining([
              "color_grading",
              "edge_enhancement",
              "bloom_rim_light",
              "vignette",
              "film_grain",
            ])
          );
          expect(resA.compositingReport?.motionSummary.twosClipCount).toBe(1);
          expect(resA.compositingReport?.motionSummary.smoothClipCount).toBe(1);
          expect(resA.outputVerification?.verified).toBe(true);
          expect(resA.outputVerification?.videoCodec).toBe("h264");
          expect(resA.outputVerification?.audioCodec).toBe("aac");
          expect(resA.outputVerification?.width).toBe(1280);
          expect(resA.outputVerification?.height).toBe(720);
          expect(resA.outputVerification?.fps).toBeCloseTo(24, 0);
          expect(resA.outputVerification?.audioSyncDriftSeconds ?? 0).toBeLessThanOrEqual(1.5);

          // Scenario 6: Informational soft_informative (9:16 720p via standalone worker — Profile A regression, UNCHANGED)
          const profileASoft = resolveProjectVisualProfileConfig({
            contentType: "informational",
            informationalCategory: "Education",
            presentationStyle: "explainer",
            ideaPrompt: "Tips harian produktivitas pemula",
            aspectRatio: "9:16",
          });
          const resStandalone = await standaloneAssembler.assemble({
            workDir,
            clips: [
              {
                clipOrder: 1,
                localPath: clipShort916,
                durationSeconds: 3,
                cameraDirection: "Close-up facial focus",
                promptVisual: "Vara speaks clearly",
                hasSpokenDialogue: true,
                dialogueWordCount: 10,
              },
            ],
            audioTracks: [
              { kind: "voice", localPath: voicePath, startOffsetSeconds: 0.1, volume: 1.0 },
            ],
            subtitleLocalPath: null,
            outputFileName: "out-standalone-soft-9x16.mp4",
            nativeResolution: "768P",
            exportResolution: "720p",
            aspectRatio: "9:16",
            framingMode: "pad",
            fps: 24,
            targetLufs: -14,
            visualProfile: profileASoft,
            motionConfig: { mode: "auto_smart", targetOutputFps: 24 },
          });
          expect(resStandalone.fileSizeBytes).toBeGreaterThan(10_000);
          expect(resStandalone.width).toBe(720);
          expect(resStandalone.height).toBe(1280);
          expect(resStandalone.outputVerification?.verified).toBe(true);
          expect(resStandalone.outputVerification?.audioCodec).toBe("aac");
          expect(resStandalone.compositingReport?.intensity).toBe("soft_informative");

          // Negative verification test: ffprobe verifier MUST reject broken / zero-byte / dimension-mismatched files
          const zeroByteFile = path.join(workDir, "broken-zero.mp4");
          await fsp.writeFile(zeroByteFile, Buffer.alloc(0));
          const brokenCheck = await verifyAssembledVideoOutputWithFfprobe({
            outputPath: zeroByteFile,
            ffprobeBinary: ffprobeBin,
            expectedWidth: 1280,
            expectedHeight: 720,
            expectedFps: 24,
            expectAudioStream: true,
          });
          expect(brokenCheck.verified).toBe(false);
          expect(brokenCheck.issues.length).toBeGreaterThan(0);

          const wrongDimCheck = await verifyAssembledVideoOutputWithFfprobe({
            outputPath: outA,
            ffprobeBinary: ffprobeBin,
            expectedWidth: 1920,
            expectedHeight: 1080,
            expectedFps: 24,
            expectAudioStream: true,
          });
          expect(wrongDimCheck.verified).toBe(false);
          expect(wrongDimCheck.issues.join(" ")).toContain("1920x1080");

          // Verify optional reusable paper texture assets remain intact on disk
          const paperPaths = await ensurePaperTextureAssetsInDir(path.join(workDir, "paper-check"));
          expect(paperPaths).toHaveLength(4);
          console.info(
            JSON.stringify({
              benchmark: "phase11_6scenario_ffmpeg91_visual_qa",
              s1_ent_soft_painterly_16x9: {
                renderMs: resBSoft.performanceMetrics?.renderDurationMs,
                outputBytes: resBSoft.fileSizeBytes,
                durationSec: resBSoft.outputVerification?.durationSeconds,
                fps: resBSoft.outputVerification?.fps,
                audioSyncDriftSec: resBSoft.outputVerification?.audioSyncDriftSeconds,
                appliedEffects: resBSoft.compositingReport?.appliedEffects,
              },
              s2_ent_cinematic_painterly_16x9: {
                renderMs: resBCinematic.performanceMetrics?.renderDurationMs,
                outputBytes: resBCinematic.fileSizeBytes,
                durationSec: resBCinematic.outputVerification?.durationSeconds,
                fps: resBCinematic.outputVerification?.fps,
                audioSyncDriftSec: resBCinematic.outputVerification?.audioSyncDriftSeconds,
                appliedEffects: resBCinematic.compositingReport?.appliedEffects,
              },
              s3_ent_expressive_painterly_16x9: {
                renderMs: resBExpressive.performanceMetrics?.renderDurationMs,
                outputBytes: resBExpressive.fileSizeBytes,
                durationSec: resBExpressive.outputVerification?.durationSeconds,
                fps: resBExpressive.outputVerification?.fps,
                audioSyncDriftSec: resBExpressive.outputVerification?.audioSyncDriftSeconds,
                appliedEffects: resBExpressive.compositingReport?.appliedEffects,
              },
              s4_ent_cinematic_painterly_9x16_standalone: {
                renderMs: resBVertical.performanceMetrics?.renderDurationMs,
                outputBytes: resBVertical.fileSizeBytes,
                durationSec: resBVertical.outputVerification?.durationSeconds,
                fps: resBVertical.outputVerification?.fps,
                appliedEffects: resBVertical.compositingReport?.appliedEffects,
              },
              s5_info_cinematic_informative_16x9: {
                renderMs: resA.performanceMetrics?.renderDurationMs,
                outputBytes: resA.fileSizeBytes,
                durationSec: resA.outputVerification?.durationSeconds,
                fps: resA.outputVerification?.fps,
                audioSyncDriftSec: resA.outputVerification?.audioSyncDriftSeconds,
                appliedEffects: resA.compositingReport?.appliedEffects,
              },
              s6_info_soft_informative_9x16_standalone: {
                renderMs: resStandalone.performanceMetrics?.renderDurationMs,
                outputBytes: resStandalone.fileSizeBytes,
                durationSec: resStandalone.outputVerification?.durationSeconds,
                fps: resStandalone.outputVerification?.fps,
                appliedEffects: resStandalone.compositingReport?.appliedEffects,
              },
            })
          );
        } finally {
          await fsp.rm(workDir, { recursive: true, force: true });
        }
      },
      180_000
    );
  });

  describe("Final Gap Audit — 2D Anime End-to-End, Multi-Presenter (0..3), Canon, Itemized Costs & ID Defaults", () => {
    it("enforces 2D TV ANIME QUALITY ONLY (NO 3D, NO photorealistic, NO hybrid 2D/3D, NO slideshow) from LLM prefix to video provider payload", () => {
      const styleNegs = ANIME_STYLE_BIBLE.negativeConstraints.join(" ").toLowerCase();
      expect(styleNegs).toContain("hybrid 2d/3d");
      expect(styleNegs).toContain("3d cgi");
      expect(styleNegs).toContain("photorealistic");
      expect(styleNegs).toContain("slideshow");

      const sysPrefix = buildStudioSystemPrefix("Test task");
      expect(sysPrefix).toContain("2D Japanese TV Anime quality ONLY");
      expect(sysPrefix).toContain("NO 3D CGI");
      expect(sysPrefix).toContain("NO photorealistic");
      expect(sysPrefix).toContain("NO hybrid 2D/3D");
      expect(sysPrefix).toContain("NO static slideshow");

      const profileB = resolveProjectVisualProfileConfig({
        contentType: "entertainment",
        genres: ["Fantasy"],
        overrideIntensity: "cinematic_painterly",
        overridePalette: "soft_sunset",
      });

      const directPrompt = compileAnimeStyleLockedVideoPrompt({
        sceneActionPrompt: "Neoz dan Vara berjalan menyusuri lorong lentera malam",
        cameraDirection: "Slow push-in 24 FPS",
        environmentLock: "Lantern Alley",
        characterLockLines: ["Neoz (canonical v1)", "Vara (canonical v1)"],
        aspectRatio: "16:9",
        hasVisualReferenceAnchor: false,
        visualProfile: profileB,
        motionMode: "auto_smart",
      });
      expect(directPrompt).toContain("NO hybrid 2D/3D");
      expect(directPrompt).toContain("cinematic_painterly");
      expect(directPrompt).toContain("NO strong artificial full-frame paper texture overlay");
      expect(directPrompt).toContain("12-in-24");

      const baseClip = {
        clipOrder: 1,
        sceneId: "scene-1",
        sceneNumber: 1,
        sceneTitle: "Opening",
        idempotencyKey: "gap-audit-clip-1",
        durationSeconds: 6,
        startOffsetSeconds: 0,
        endOffsetSeconds: 6,
        promptVisual: "Neoz membuka gerbang kuil kuno",
        cameraDirection: "Tracking medium shot",
        environmentLock: "Ancient Shrine",
        continuityMode: "text_only" as const,
        continuityFromClipOrder: null,
        characterSlugs: ["neoz"],
        referenceImagePaths: [],
        dialogueCues: [],
        audioDirection: {
          mood: "mysterious",
          bgmCue: "dark strings",
          sfxCues: [],
          ambientCue: "wind",
          targetLufs: -14,
          nativeAudioEnabled: true,
        },
        subtitleDirection: {
          enabled: true,
          language: "id" as const,
          position: "bottom_safe" as const,
          speakerStyled: true,
          notes: "",
        },
        estimatedCostUsd: 0.936,
        estimatedCostIdr: 24000,
      };

      for (const targetProvider of ["kiosapi", "kiosapi_id"] as const) {
        const videoInput = buildProviderAwareVideoInput({
          targetProvider,
          clip: baseClip,
          registry: [],
          nativeResolution: "2K",
          aspectRatio: "16:9",
          generateAudio: true,
          projectId: "proj-gap-1",
          visualProfile: profileB,
          motionMode: "animate_on_twos_12_in_24",
        });
        expect(videoInput.prompt).toContain("NO hybrid 2D/3D");
        expect(videoInput.prompt).toContain("cinematic_painterly");
        expect(videoInput.prompt).toContain("NO strong artificial full-frame paper texture overlay");
        expect(videoInput.prompt).toContain("12-in-24");
      }
      expect(normalizeVisualIntensityId("classic_storybook")).toBe("cinematic_painterly");
      expect(normalizeEntertainmentPaletteId("gentle_emotional")).toBe("emotional_evening");
    });

    it("supports all 8 presenter combinations (none, solo, any 2-mascot pair, and all 3 simultaneously) across schemas, story prompts, draft templates, and cast discipline", () => {
      const combinations: MascotSlug[][] = [
        [],
        ["neoz"],
        ["vara"],
        ["yuji"],
        ["neoz", "vara"],
        ["neoz", "yuji"],
        ["vara", "yuji"],
        ["neoz", "vara", "yuji"],
      ];

      for (const combo of combinations) {
        const cast = resolveEffectiveCastSelection({
          presenterSlug: combo[0] ?? null,
          presenterSlugs: combo,
          mainCastSlugs: combo.length > 0 ? combo : ["neoz"],
        });
        expect(cast.presenterSlugs).toEqual(combo);
        expect(cast.presenterSlug).toBe(combo[0] ?? null);

        const parsedCreate = createProjectInputSchema.safeParse({
          title: `Multi Presenter ${combo.join("-") || "none"}`,
          ideaPrompt: "Pembahasan anime 2D berkualitas TV tentang misteri bintang malam",
          contentType: "informational",
          genres: ["Science"],
          platform: "youtube",
          presenterSlug: combo[0] ?? null,
          presenterSlugs: combo,
          mainCastSlugs: combo.length > 0 ? combo : ["neoz"],
          aspectRatio: "16:9",
          targetDurationSeconds: 24,
        });
        expect(parsedCreate.success).toBe(true);

        const parsedCastUpdate = updateProjectCastSchema.safeParse({
          projectId: "11111111-1111-4111-8111-111111111111",
          presenterSlug: combo[0] ?? null,
          presenterSlugs: combo,
          mainCastSlugs: combo.length > 0 ? combo : ["neoz"],
        });
        expect(parsedCastUpdate.success).toBe(true);

        const project: ProjectSummaryRecord = {
          id: "11111111-1111-4111-8111-111111111111",
          seriesId: null,
          seriesTitle: null,
          episodeId: null,
          episodeNumber: 1,
          episodeTitle: null,
          title: "Uji Multi Presenter",
          ideaPrompt: "Menguji semua kombinasi presenter maskot resmi SHAA Productions",
          contentType: "informational",
          genres: ["Science"],
          platform: "youtube",
          presenterSlug: combo[0] ?? null,
          presenterSlugs: combo,
          mainCastSlugs: combo.length > 0 ? combo : ["neoz"],
          dialogueLanguage: "id",
          aspectRatio: "16:9",
          generationResolution: "768P",
          targetResolution: "1080p",
          targetDurationSeconds: 24,
          endingType: "complete",
          stage: "create",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };

        const msgs = buildCreativeStoryMessages({ project });
        const promptText = msgs.map((m) => m.content).join("\n");
        expect(promptText).toContain("2D TV ANIME ONLY");
        if (combo.length > 1) {
          expect(promptText).toContain(`VISUAL MULTI-PRESENTER MODE (${combo.length} CO-HOSTS)`);
        }

        const draft = buildZeroCostDraftStoryTemplate({ project });
        const enforced = enforceProjectCastDiscipline(draft, {
          presenterSlug: combo[0] ?? null,
          presenterSlugs: combo,
          mainCastSlugs: combo.length > 0 ? combo : ["neoz"],
        });
        expect(enforced.correctedDisallowedSlugs).toEqual([]);
        if (combo.length > 0) {
          for (const pres of combo) {
            expect(enforced.story.scenes[0]?.characterSlugs).toContain(pres);
            const assignment = enforced.story.scenes[0]?.characterAssignments?.find(
              (a) => a.characterSlug === pres
            );
            expect(assignment?.role).toBe("presenter");
          }
        }
      }
    });

    it("preserves Neoz/Vara/Yuji character canon & strictly platonic Neoz+Vara boundary", () => {
      const bySlug = new Map(OFFICIAL_MASCOTS.map((m) => [m.slug, m]));
      expect(bySlug.get("neoz")?.gender).toBe("male");
      expect(bySlug.get("vara")?.gender).toBe("female");
      expect(bySlug.get("yuji")?.gender).toBe("male");

      const dynamics = getRelationshipDynamicsForCast(["neoz", "vara"], "en").join(" ");
      expect(dynamics.toLowerCase()).toContain("platonic");
      expect(dynamics.toLowerCase()).toContain("no romance");

      // Owner-approved final personality directives & unlocked voice_id invariants
      expect(CHARACTER_IDENTITY_BIBLE.neoz.personality.toLowerCase()).toContain("cold");
      expect(CHARACTER_IDENTITY_BIBLE.vara.personality.toLowerCase()).toContain("warm");
      expect(CHARACTER_IDENTITY_BIBLE.yuji.personality.toLowerCase()).toContain("energetic");
      expect(CHARACTER_IDENTITY_BIBLE.neoz.voice_id).toBeNull();
      expect(CHARACTER_IDENTITY_BIBLE.vara.voice_id).toBeNull();
      expect(CHARACTER_IDENTITY_BIBLE.yuji.voice_id).toBeNull();
      expect(CHARACTER_IDENTITY_BIBLE.neoz.voice_provider).toBe("kiosapi_id");
      expect(CHARACTER_IDENTITY_BIBLE.vara.voice_provider).toBe("kiosapi_id");
      expect(CHARACTER_IDENTITY_BIBLE.yuji.voice_provider).toBe("kiosapi_id");
    });

    it("provides itemized per-provider & per-operation costs (video, voice, audio mixing, LLM, 30s teaser) and Indonesian default with optional English", () => {
      const parsedDefault = createProjectInputSchema.parse({
        title: "Episode Default Indonesia",
        ideaPrompt: "Cerita anime 2D singkat untuk verifikasi bahasa default Indonesia",
        contentType: "entertainment",
        genres: ["Adventure"],
        platform: "youtube",
      });
      expect(parsedDefault.dialogueLanguage).toBe("id");

      const planned = planEpisodeClips({
        runKey: "gap-audit-cost",
        targetDurationSeconds: 18,
        exportResolution: "1080p",
        generationResolution: "2K",
        scenes: [
          {
            sceneId: "s1",
            sceneNumber: 1,
            title: "Opening",
            durationSeconds: 18,
            promptVisual: "2D anime sky observatory",
            cameraDirection: "Slow pan",
            environmentLock: "Observatory",
            continuityNotes: "",
            characterSlugs: ["neoz", "vara"],
            dialogueCues: [
              {
                id: "c1",
                speakerSlug: "neoz",
                speakerName: "Neoz",
                text: "Kita mulai sekarang, jangan sampai terlambat.",
                language: "id",
                startSec: 0.4,
                endSec: 4.0,
              },
            ],
            audioDirection: {
              mood: "cinematic",
              bgmCue: "strings",
              sfxCues: ["whoosh"],
              ambientCue: "wind",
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
      });

      const est = estimatePhase4ProductionCosts({
        clips: planned.clips,
        exportResolution: "1080p",
        generationResolution: "2K",
        audioMode: "voice_bible_tts_mix",
        ttsModelId: "minimax/speech-2.8-turbo",
      });

      expect(est.scenariosSummed).toBe(false);
      expect(est.itemizedOperations).toBeDefined();
      expect(est.itemizedOperations?.videoPrimary.provider).toBe("kiosapi");
      expect(est.itemizedOperations?.videoPrimary.model).toBe("MiniMax-H3");
      expect(est.itemizedOperations?.videoFallback.provider).toBe("kiosapi_id");
      expect(est.itemizedOperations?.voiceTts.provider).toBe("kiosapi_id");
      expect(est.itemizedOperations?.voiceTts.model).toBe("minimax/speech-2.8-turbo");
      expect(est.itemizedOperations?.audioMixingAndSfx.estimatedCostUsd).toBe(0);
      expect(est.itemizedOperations?.audioMixingAndSfx.estimatedCostIdr).toBe(0);
      expect(est.itemizedOperations?.teaser30s.extraProviderCostUsd).toBe(0);
      expect(est.itemizedOperations?.teaser30s.extraProviderCostIdr).toBe(0);
      expect(est.itemizedOperations?.teaser30s.standalone30sReferenceUsd).toBeGreaterThan(0);
      expect(est.itemizedOperations?.teaser30s.standalone30sReferenceIdr).toBeGreaterThan(0);

      // Verify ID default & EN optional subtitle + publishing metadata
      const subId = generateAnimeAssSubtitle({
        ownerId: "owner-1",
        runId: "run-id-1",
        title: "Episode Default Indonesia",
        language: "id",
        aspectRatio: "16:9",
        cues: planned.clips[0]!.dialogueCues,
      });
      const subEn = generateAnimeAssSubtitle({
        ownerId: "owner-1",
        runId: "run-en-1",
        title: "Episode Optional English",
        language: "en",
        aspectRatio: "9:16",
        cues: [
          {
            ...planned.clips[0]!.dialogueCues[0]!,
            language: "en",
            text: "Let us begin now before the storm arrives.",
          },
        ],
      });
      expect(subId.content).toContain("PlayResX: 1920");
      expect(subId.content).toContain("PlayResY: 1080");
      expect(subEn.content).toContain("PlayResX: 1080");
      expect(subEn.content).toContain("PlayResY: 1920");
    });

    it("15. enforces duration-aware 10-minute 1080p VBV parity and zero-RAM streaming SHA-256 across TypeScript & standalone worker", async () => {
      const workerMod = (await import(
        pathToFileURL(path.resolve(process.cwd(), "scripts", "ffmpeg-worker.mjs")).href
      )) as {
        resolveFfmpegEncodingProfile: (opts: {
          exportResolution: "720p" | "1080p";
          totalDurationSeconds: number;
        }) => {
          tier: string;
          crf: string;
          maxBitrate: string;
          bufSize: string;
          maxVideoBitrateKbps: number;
          audioBitrateKbps: number;
          estimatedMaxOutputBytes: number;
        };
        buildFfmpegArgs: (opts: Record<string, unknown>) => {
          args: string[];
          encodingProfile: Record<string, unknown>;
        };
        computeFileSha256Stream: (filePath: string) => Promise<string>;
        MAX_FILE_BYTES: number;
        DEFAULT_FFMPEG_TIMEOUT_MS: number;
      };

      // 1) Timeout ceiling raised to 30 minutes for 10-minute 1080p CPU renders
      expect(workerMod.DEFAULT_FFMPEG_TIMEOUT_MS).toBe(30 * 60 * 1000);

      // 2) Short/mid-form <= 300s preserves verified 8M/16M CRF 18 192k baseline identically in TS & MJS
      for (const dur of [30, 300]) {
        const tsProfile = resolveFfmpegEncodingProfile({
          exportResolution: "1080p",
          totalDurationSeconds: dur,
        });
        const mjsProfile = workerMod.resolveFfmpegEncodingProfile({
          exportResolution: "1080p",
          totalDurationSeconds: dur,
        });
        expect(tsProfile).toEqual(mjsProfile);
        expect(tsProfile.tier).toBe("standard_1080p");
        expect(tsProfile.crf).toBe("18");
        expect(tsProfile.maxBitrate).toBe("8M");
        expect(tsProfile.bufSize).toBe("16M");
        expect(tsProfile.audioBitrateKbps).toBe(192);
      }

      // 3) Long-form 10-minute (600s), 15-minute (900s), and 20-minute (1200s) stay strictly below 512 MiB
      for (const dur of [600, 900, 1200]) {
        const tsProfile = resolveFfmpegEncodingProfile({
          exportResolution: "1080p",
          totalDurationSeconds: dur,
        });
        const mjsProfile = workerMod.resolveFfmpegEncodingProfile({
          exportResolution: "1080p",
          totalDurationSeconds: dur,
        });
        expect(tsProfile).toEqual(mjsProfile);
        expect(tsProfile.estimatedMaxOutputBytes).toBeLessThan(workerMod.MAX_FILE_BYTES);
        expect(tsProfile.audioBitrateKbps).toBe(160);
      }

      // Specifically check 600s (10-minute YouTube 1080p target): CRF 19, 5500k/11000k, 160k audio
      const ts600 = resolveFfmpegEncodingProfile({
        exportResolution: "1080p",
        totalDurationSeconds: 600,
      });
      expect(ts600.tier).toBe("longform_1080p");
      expect(ts600.crf).toBe("19");
      expect(ts600.maxBitrate).toBe("5500k");
      expect(ts600.bufSize).toBe("11000k");
      expect(ts600.estimatedMaxOutputBytes).toBeLessThan(430 * 1024 * 1024);

      // 4) CLI arg parity for 600s 1080p between buildFfmpegAssemblyArgs (TS) and buildFfmpegArgs (MJS)
      const tsBuilt = buildFfmpegAssemblyArgs({
        concatListPath: "/tmp/concat.txt",
        outputPath: "/tmp/out-10min.mp4",
        exportResolution: "1080p",
        aspectRatio: "16:9",
        fps: 24,
        totalDurationSeconds: 600,
        targetLufs: -14,
        hasNativeClipAudio: true,
        includeNativeClipAudio: true,
        fontFile: null,
      });
      const mjsBuilt = workerMod.buildFfmpegArgs({
        concatListPath: "/tmp/concat.txt",
        outputPath: "/tmp/out-10min.mp4",
        exportResolution: "1080p",
        aspectRatio: "16:9",
        fps: 24,
        totalDurationSeconds: 600,
        targetLufs: -14,
        hasNativeClipAudio: true,
        includeNativeClipAudio: true,
        fontFile: null,
      });
      expect(tsBuilt.encodingProfile).toEqual(mjsBuilt.encodingProfile);
      for (const builtArgs of [tsBuilt.args, mjsBuilt.args]) {
        expect(builtArgs[builtArgs.indexOf("-crf") + 1]).toBe("19");
        expect(builtArgs[builtArgs.indexOf("-maxrate") + 1]).toBe("5500k");
        expect(builtArgs[builtArgs.indexOf("-bufsize") + 1]).toBe("11000k");
        expect(builtArgs[builtArgs.indexOf("-b:a") + 1]).toBe("160k");
      }

      // 5) Streaming SHA-256 matches synchronous hash identically across TS & standalone worker
      const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-sha256-stream-"));
      try {
        const samplePath = path.join(tmpDir, "sample.bin");
        const payload = Buffer.alloc(2 * 1024 * 1024 + 137, 0x5a);
        await fsp.writeFile(samplePath, payload);
        const expectedHex = crypto.createHash("sha256").update(payload).digest("hex");
        const [tsHex, mjsHex] = await Promise.all([
          computeFileSha256Stream(samplePath),
          workerMod.computeFileSha256Stream(samplePath),
        ]);
        expect(tsHex).toBe(expectedHex);
        expect(mjsHex).toBe(expectedHex);
      } finally {
        await fsp.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("16. enforces Final Production Readiness: maxConcurrentJobs=1, RAM/disk preflight warnings & blocks, upload failure local render preservation + zero-rerender retry, and zero QRIS code", async () => {
      const workerMod = (await import(
        pathToFileURL(path.resolve(process.cwd(), "scripts", "ffmpeg-worker.mjs")).href
      )) as {
        checkWorkerResourcePreflight: (opts: Record<string, unknown>) => Promise<{
          ok: boolean;
          warnings: string[];
          blockers: string[];
        }>;
        runWorkerTick: (opts: Record<string, unknown>) => Promise<{
          status: string;
          jobId: string | null;
          errorCode?: string;
          preservedLocalOutputPath?: string | null;
          reusedPreservedRender?: boolean;
          resourceWarnings?: string[];
          workDir?: string;
        }>;
      };

      const MIB = 1024 * 1024;
      const GIB = 1024 * 1024 * 1024;

      // A) Preflight parity: OK, Warning, and Hard Block across TS & standalone worker
      const tsOk = await checkWorkerResourcePreflight({
        targetDir: os.tmpdir(),
        estimatedDurationSeconds: 600,
        exportResolution: "1080p",
        freeMemBytes: 3 * GIB,
        totalMemBytes: 8 * GIB,
        freeDiskBytes: 20 * GIB,
      });
      const mjsOk = await workerMod.checkWorkerResourcePreflight({
        targetDir: os.tmpdir(),
        estimatedDurationSeconds: 600,
        exportResolution: "1080p",
        freeMemBytes: 3 * GIB,
        totalMemBytes: 8 * GIB,
        freeDiskBytes: 20 * GIB,
      });
      expect(tsOk.ok).toBe(true);
      expect(tsOk.warnings).toEqual([]);
      expect(mjsOk.ok).toBe(true);
      expect(mjsOk.warnings).toEqual([]);

      const tsWarn = await checkWorkerResourcePreflight({
        targetDir: os.tmpdir(),
        estimatedDurationSeconds: 600,
        exportResolution: "1080p",
        freeMemBytes: 1200 * MIB, // Tight RAM (< 1.5 GB warn, >= 768 MB min)
        totalMemBytes: 7.26 * GIB,
        freeDiskBytes: 3 * GIB, // Tight disk (< 3.5 GB warn, >= 2.2 GB min)
      });
      const mjsWarn = await workerMod.checkWorkerResourcePreflight({
        targetDir: os.tmpdir(),
        estimatedDurationSeconds: 600,
        exportResolution: "1080p",
        freeMemBytes: 1200 * MIB,
        totalMemBytes: 7.26 * GIB,
        freeDiskBytes: 3 * GIB,
      });
      expect(tsWarn.ok).toBe(true);
      expect(tsWarn.warnings.length).toBe(2);
      expect(mjsWarn.ok).toBe(true);
      expect(mjsWarn.warnings.length).toBe(2);

      const tsBlock = await checkWorkerResourcePreflight({
        targetDir: os.tmpdir(),
        estimatedDurationSeconds: 600,
        exportResolution: "1080p",
        freeMemBytes: 400 * MIB,
        totalMemBytes: 7.26 * GIB,
        freeDiskBytes: 1.5 * GIB,
      });
      const mjsBlock = await workerMod.checkWorkerResourcePreflight({
        targetDir: os.tmpdir(),
        estimatedDurationSeconds: 600,
        exportResolution: "1080p",
        freeMemBytes: 400 * MIB,
        totalMemBytes: 7.26 * GIB,
        freeDiskBytes: 1.5 * GIB,
      });
      expect(tsBlock.ok).toBe(false);
      expect(tsBlock.blockers.length).toBe(2);
      expect(mjsBlock.ok).toBe(false);
      expect(mjsBlock.blockers.length).toBe(2);

      // B) ProductionWorkerRunner hard-locks maxConcurrentJobs to 1 even if caller passes > 1
      const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-readiness-guard-"));
      try {
        const ownerId = "00000000-0000-4000-8000-000000000001";
        const projectId = "00000000-0000-4000-8000-000000000010";
        const runId = "00000000-0000-4000-8000-000000000099";

        const dummyRunner = new ProductionWorkerRunner({
          maxConcurrentJobs: 4,
          tempRootDir: tmpRoot,
          queue: {
            claimNextAssemblyJob: async () => null,
            renewLeaseAndProgress: async () => true,
            completeAssemblyJob: async () => ({ videoAssetId: "a1" }),
            failAssemblyJob: async () => {},
          },
          storage: {
            upload: async () => {
              throw new Error("unused");
            },
            download: async () => {
              throw new Error("unused");
            },
            createSignedUrl: async () => {
              throw new Error("unused");
            },
            exists: async () => false,
          },
          assembler: {
            id: "mock",
            checkAvailability: async () => ({
              available: true,
              binaryPath: "ffmpeg",
              versionLine: "mock",
              checkedAt: new Date().toISOString(),
              installHint: "",
            }),
            assemble: async () => {
              throw new Error("unused");
            },
          },
        });
        expect(dummyRunner.maxConcurrentJobs).toBe(1);

        // C) Standalone worker: preflight block aborts BEFORE download/assemble & preserves completed assets
        let downloadCount = 0;
        let assembleCount = 0;
        let uploadAttempts = 0;
        const completedAssetIds = ["already-completed-asset-1"];
        const jobState = {
          id: "job-preserve-test-1",
          userId: ownerId,
          projectId,
          episodeId: null,
          productionRunId: runId,
          jobType: "video_assembly",
          status: "queued",
          attemptCount: 0,
          maxAttempts: 3,
          leaseToken: "lease-1",
          payload: {
            exportResolution: "1080p",
            nativeResolution: "2K",
            aspectRatio: "16:9",
            fps: 24,
            clips: [
              {
                clipOrder: 1,
                durationSeconds: 600,
                storageBucket: "clips",
                storagePath: `${ownerId}/${projectId}/clip-1.mp4`,
              },
            ],
          },
        };

        const mockQueue = {
          async claimNextAssemblyJob() {
            if (jobState.status !== "queued" && jobState.status !== "retrying") return null;
            jobState.status = "processing";
            jobState.attemptCount += 1;
            return { ...jobState };
          },
          async renewLeaseAndProgress() {
            return true;
          },
          async completeAssemblyJob() {
            jobState.status = "completed";
            completedAssetIds.push("asset-preserved-retry-ok");
            return { videoAssetId: "asset-preserved-retry-ok" };
          },
          async failAssemblyJob({ nextStatus }: { nextStatus: string }) {
            jobState.status = nextStatus;
          },
        };

        const mockStorage = {
          async download() {
            downloadCount += 1;
            return new Uint8Array(Buffer.from("CLIP_DATA_600S"));
          },
          async uploadFromFile({ localFilePath }: { localFilePath: string }) {
            uploadAttempts += 1;
            if (uploadAttempts === 1) {
              throw new Error("Simulated 413 Payload Too Large or transient upload disconnect");
            }
            const stat = await fsp.stat(localFilePath);
            return {
              bucket: "exports",
              storagePath: `${ownerId}/${projectId}/${runId}/episode-final.mp4`,
              byteLength: stat.size,
            };
          },
        };

        const mockAssembler = {
          id: "local_ffmpeg",
          realFfmpegExecuted: false,
          async assemble({ workDir, outputFileName }: { workDir: string; outputFileName: string }) {
            assembleCount += 1;
            const outPath = path.join(workDir, outputFileName);
            const payload = Buffer.from("VERIFIED_10MIN_RENDERED_MP4_BYTES_DO_NOT_DELETE");
            await fsp.writeFile(outPath, payload);
            const sha256Checksum = crypto.createHash("sha256").update(payload).digest("hex");
            return {
              engine: "local_ffmpeg",
              realFfmpegExecuted: false,
              outputPath: outPath,
              outputBytes: null,
              outputBufferedInMemory: false,
              fileSizeBytes: payload.byteLength,
              sha256Checksum,
              width: 1920,
              height: 1080,
              fps: 24,
              totalDurationSeconds: 600,
              brandingApplied: true,
              resolutionDisclosure: "2K -> 1080p",
              ffmpegArgs: [],
            };
          },
        };

        // Attempt 1: Preflight blocks -> 0 downloads, 0 renders, existing completed assets untouched
        const blockedTick = await workerMod.runWorkerTick({
          queue: mockQueue,
          storage: mockStorage,
          assembler: mockAssembler,
          workerId: "w-preflight",
          tempRootDir: tmpRoot,
          resourcePreflightFn: async () => tsBlock,
          warn: () => {},
        });
        expect(blockedTick.status).toBe("retrying");
        expect(blockedTick.errorCode).toBe("INSUFFICIENT_RESOURCES");
        expect(downloadCount).toBe(0);
        expect(assembleCount).toBe(0);
        expect(completedAssetIds).toEqual(["already-completed-asset-1"]);

        // Attempt 2: Preflight passes with warning -> render succeeds, upload fails -> local MP4 PRESERVED!
        const uploadFailTick = await workerMod.runWorkerTick({
          queue: mockQueue,
          storage: mockStorage,
          assembler: mockAssembler,
          workerId: "w-upload-fail",
          tempRootDir: tmpRoot,
          resourcePreflightFn: async () => tsWarn,
          warn: () => {},
        });
        expect(uploadFailTick.status).toBe("retrying");
        expect(uploadFailTick.resourceWarnings?.length).toBe(2);
        expect(uploadFailTick.preservedLocalOutputPath).toBeTruthy();
        expect(fsSync.existsSync(uploadFailTick.preservedLocalOutputPath!)).toBe(true);
        expect(fsSync.existsSync(uploadFailTick.workDir!)).toBe(false);
        expect(downloadCount).toBe(1);
        expect(assembleCount).toBe(1);

        // Attempt 3: Retry reuses preserved local MP4 -> ZERO re-download, ZERO re-render, completes & cleans up!
        const retryOkTick = await workerMod.runWorkerTick({
          queue: mockQueue,
          storage: mockStorage,
          assembler: mockAssembler,
          workerId: "w-retry-ok",
          tempRootDir: tmpRoot,
          resourcePreflightFn: async () => tsOk,
          warn: () => {},
        });
        expect(retryOkTick.status).toBe("completed");
        expect(retryOkTick.reusedPreservedRender).toBe(true);
        expect(downloadCount).toBe(1); // Still 1 — skipped clip re-download!
        expect(assembleCount).toBe(1); // Still 1 — skipped 10-minute FFmpeg re-render!
        expect(uploadAttempts).toBe(2);
        expect(fsSync.existsSync(uploadFailTick.preservedLocalOutputPath!)).toBe(false);
      } finally {
        await fsp.rm(tmpRoot, { recursive: true, force: true });
      }

      // D) Zero QRIS / third-party payment gateway strings anywhere in src/ or scripts/
      const forbiddenPattern = /\b(qris|midtrans|xendit|duitku|tripay)\b/i;
      const walk = (dir: string): string[] => {
        const hits: string[] = [];
        for (const entry of fsSync.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            hits.push(...walk(full));
          } else if (/\.(ts|tsx|mjs|js)$/.test(entry.name)) {
            const content = fsSync.readFileSync(full, "utf8");
            if (forbiddenPattern.test(content)) hits.push(full);
          }
        }
        return hits;
      };
      expect(walk(path.resolve(process.cwd(), "src"))).toEqual([]);
      expect(walk(path.resolve(process.cwd(), "scripts"))).toEqual([]);
    });
  });
});
