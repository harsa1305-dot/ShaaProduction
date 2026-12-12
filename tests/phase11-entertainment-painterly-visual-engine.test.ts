import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { buildCreativeStoryMessages } from "@/lib/creative/creative-service";
import {
  createProjectInputSchema,
  entertainmentPaletteInputSchema,
  visualIntensityInputSchema,
  type ProjectSummaryRecord,
} from "@/lib/creative/types";
import { compileAnimeStyleLockedVideoPrompt } from "@/lib/production/anime-style-bible";
import { buildProviderAwareVideoInput } from "@/lib/production/character-continuity";
import {
  ENTERTAINMENT_INTENSITY_IDS,
  ENTERTAINMENT_PALETTES,
  INFORMATIONAL_INTENSITY_IDS,
  LEGACY_ENTERTAINMENT_INTENSITY_MAP,
  LEGACY_ENTERTAINMENT_PALETTE_MAP,
  VISUAL_PROFILE_PRESETS,
  buildVisualProfileNegativeConstraints,
  buildVisualProfilePromptDirective,
  isEntertainmentPaletteId,
  isVisualIntensityId,
  normalizeEntertainmentPaletteId,
  normalizeVisualIntensityId,
  recommendVisualProfileForProject,
  resolveProjectVisualProfileConfig,
} from "@/lib/production/visual-profiles";
import { buildModularCompositingFilterGraph } from "@/lib/worker/compositing-engine";

async function importAnimeCompositingMjs() {
  const abs = path.resolve(process.cwd(), "scripts", "lib", "anime-compositing.mjs");
  return import(pathToFileURL(abs).href) as Promise<{
    ENTERTAINMENT_INTENSITY_IDS: readonly string[];
    INFORMATIONAL_INTENSITY_IDS: readonly string[];
    ENTERTAINMENT_PALETTE_IDS: readonly string[];
    LEGACY_ENTERTAINMENT_INTENSITY_MAP: Record<string, string>;
    LEGACY_ENTERTAINMENT_PALETTE_MAP: Record<string, string>;
    normalizeVisualIntensityId: (val: unknown) => string | null;
    normalizeEntertainmentPaletteId: (val: unknown) => string | null;
    normalizeVisualProfileConfig: (cfg: Record<string, unknown> | null) => Record<string, unknown> | null;
    buildModularCompositingFilterGraph: (opts: Record<string, unknown>) => {
      appliedEffects: string[];
      skippedEffects: string[];
      filterParts: string[];
    };
  }>;
}

describe("Entertainment Visual Identity Replacement — Cinematic Painterly Anime Engine (Profile B)", () => {
  it("1. defines exact canonical Profile B presets (soft_painterly, cinematic_painterly, expressive_painterly) with strong paper texture & boiling-paper OFF by default", () => {
    expect([...ENTERTAINMENT_INTENSITY_IDS]).toEqual([
      "soft_painterly",
      "cinematic_painterly",
      "expressive_painterly",
    ]);

    for (const id of ENTERTAINMENT_INTENSITY_IDS) {
      const spec = VISUAL_PROFILE_PRESETS[id];
      expect(spec.profile).toBe("entertainment_anime");
      // Strong paper texture, boiling-paper, lifted blacks, and colored lineart OFF by default
      expect(spec.defaultFlags.paperTexture).toBe(false);
      expect(spec.defaultFlags.liftedBlacks).toBe(false);
      expect(spec.defaultFlags.coloredLineart).toBe(false);
      expect(spec.defaultFlags.edgeEnhancement).toBe(false);
      // Refined Cinematic Painterly active pipeline (soft keeps vignette OFF for airy Slice of Life; cinematic/expressive enable subtle vignette)
      expect(spec.defaultFlags.enabled).toBe(true);
      expect(spec.defaultFlags.colorGrading).toBe(true);
      expect(spec.defaultFlags.bloomRimLight).toBe(true);
      expect(spec.defaultFlags.softDiffusion).toBe(true);
      expect(spec.defaultFlags.vignette).toBe(id !== "soft_painterly");
      expect(spec.defaultFlags.filmGrain).toBe(true);
      // Safe anti-artifact parameter bounds
      expect(spec.params.paperTextureOpacity).toBe(0);
      expect(spec.params.paperTextureCadence).toBe("static");
      expect(spec.params.diffusionOpacity).toBeGreaterThanOrEqual(0.08);
      expect(spec.params.diffusionOpacity).toBeLessThanOrEqual(0.18);
      expect(spec.params.grainStrength).toBeGreaterThanOrEqual(2);
      expect(spec.params.grainStrength).toBeLessThanOrEqual(6);
      expect(spec.params.bloomOpacity).toBeGreaterThan(0);
      expect(spec.params.bloomOpacity).toBeLessThanOrEqual(0.26);
    }

    // Monotonic aesthetic depth progression: soft < cinematic < expressive
    expect(VISUAL_PROFILE_PRESETS.soft_painterly.params.diffusionOpacity).toBeLessThan(
      VISUAL_PROFILE_PRESETS.cinematic_painterly.params.diffusionOpacity
    );
    expect(VISUAL_PROFILE_PRESETS.cinematic_painterly.params.diffusionOpacity).toBeLessThan(
      VISUAL_PROFILE_PRESETS.expressive_painterly.params.diffusionOpacity
    );
  });

  it("2. defines all 8 refined Cinematic Painterly lighting palettes and maps scene moods accurately", () => {
    expect(Object.keys(ENTERTAINMENT_PALETTES)).toEqual([
      "warm_daylight",
      "soft_sunset",
      "indoor_warm",
      "cool_daylight",
      "rainy_atmosphere",
      "emotional_evening",
      "night_fantasy",
      "comedic_bright",
    ]);

    const cases: Array<{
      genres: string[];
      ideaPrompt: string;
      expectedPalette: string;
    }> = [
      {
        genres: ["Drama"],
        ideaPrompt: "Neoz menunggu di stasiun saat hujan gerimis sore hari",
        expectedPalette: "rainy_atmosphere",
      },
      {
        genres: ["Fantasy"],
        ideaPrompt: "Vara menulis surat di dekat jendela senja keemasan",
        expectedPalette: "soft_sunset",
      },
      {
        genres: ["Slice of Life"],
        ideaPrompt: "Pagi yang sejuk berkabut di pelabuhan batu tua",
        expectedPalette: "cool_daylight",
      },
      {
        genres: ["Drama"],
        ideaPrompt: "Percakapan emosional perpisahan di kamar hangat malam hari",
        expectedPalette: "emotional_evening",
      },
      {
        genres: ["Mystery", "Supernatural"],
        ideaPrompt: "Lentera bulan purnama di kuil tengah malam",
        expectedPalette: "night_fantasy",
      },
      {
        genres: ["Slice of Life"],
        ideaPrompt: "Kafe kayu dengan lampu meja dan teh hangat di dalam ruangan",
        expectedPalette: "indoor_warm",
      },
      {
        genres: ["Comedy"],
        ideaPrompt: "Yuji salah bawa panci di pasar pagi",
        expectedPalette: "comedic_bright",
      },
      {
        genres: ["Adventure"],
        ideaPrompt: "Perjalanan Neoz, Vara, dan Yuji melintasi lembah hijau",
        expectedPalette: "warm_daylight",
      },
    ];

    for (const c of cases) {
      const rec = recommendVisualProfileForProject({
        contentType: "entertainment",
        genres: c.genres,
        ideaPrompt: c.ideaPrompt,
      });
      expect(rec.profile).toBe("entertainment_anime");
      expect(rec.entertainmentPalette).toBe(c.expectedPalette);
    }
  });

  it("3. maintains 100% backward-compatible legacy normalization across TypeScript, standalone ESM worker, and API Zod schemas", async () => {
    const mjs = await importAnimeCompositingMjs();

    // TS & ESM export parity
    expect([...mjs.ENTERTAINMENT_INTENSITY_IDS]).toEqual([...ENTERTAINMENT_INTENSITY_IDS]);
    expect([...mjs.INFORMATIONAL_INTENSITY_IDS]).toEqual([...INFORMATIONAL_INTENSITY_IDS]);
    expect([...mjs.ENTERTAINMENT_PALETTE_IDS]).toEqual(Object.keys(ENTERTAINMENT_PALETTES));
    expect(mjs.LEGACY_ENTERTAINMENT_INTENSITY_MAP).toEqual(LEGACY_ENTERTAINMENT_INTENSITY_MAP);
    expect(mjs.LEGACY_ENTERTAINMENT_PALETTE_MAP).toEqual(LEGACY_ENTERTAINMENT_PALETTE_MAP);

    // Intensity legacy normalization
    const legacyIntensityPairs: Array<[string, string]> = [
      ["soft_storybook", "soft_painterly"],
      ["classic_storybook", "cinematic_painterly"],
      ["expressive_storybook", "expressive_painterly"],
      ["soft_painterly", "soft_painterly"],
      ["cinematic_painterly", "cinematic_painterly"],
      ["expressive_painterly", "expressive_painterly"],
      ["soft_informative", "soft_informative"],
      ["cinematic_informative", "cinematic_informative"],
      ["dramatic_informative", "dramatic_informative"],
    ];
    for (const [input, expected] of legacyIntensityPairs) {
      expect(normalizeVisualIntensityId(input)).toBe(expected);
      expect(mjs.normalizeVisualIntensityId(input)).toBe(expected);
      expect(visualIntensityInputSchema.parse(input)).toBe(expected);
    }
    expect(isVisualIntensityId("classic_storybook")).toBe(false);
    expect(isVisualIntensityId("cinematic_painterly")).toBe(true);
    expect(normalizeVisualIntensityId("unknown_preset")).toBeNull();
    expect(mjs.normalizeVisualIntensityId("unknown_preset")).toBeNull();

    // Palette legacy normalization
    expect(normalizeEntertainmentPaletteId("gentle_emotional")).toBe("emotional_evening");
    expect(mjs.normalizeEntertainmentPaletteId("gentle_emotional")).toBe("emotional_evening");
    expect(entertainmentPaletteInputSchema.parse("gentle_emotional")).toBe("emotional_evening");
    expect(isEntertainmentPaletteId("gentle_emotional")).toBe(false);
    expect(isEntertainmentPaletteId("emotional_evening")).toBe(true);

    // Full createProjectInputSchema accepts legacy values and outputs canonical values
    const parsedLegacy = createProjectInputSchema.parse({
      title: "Proyek Legacy Entertainment",
      ideaPrompt: "Kisah petualangan klasik Neoz dan Vara untuk kompatibilitas backward",
      contentType: "entertainment",
      genres: ["Fantasy"],
      platform: "youtube",
      visualProfile: "entertainment_anime",
      visualIntensity: "classic_storybook",
      entertainmentPalette: "gentle_emotional",
    });
    expect(parsedLegacy.visualIntensity).toBe("cinematic_painterly");
    expect(parsedLegacy.entertainmentPalette).toBe("emotional_evening");

    // Standalone ESM normalizeVisualProfileConfig normalizes full saved payload cleanly
    const normalizedMjs = mjs.normalizeVisualProfileConfig({
      profile: "entertainment_anime",
      intensity: "expressive_storybook",
      entertainmentPalette: "gentle_emotional",
      flags: VISUAL_PROFILE_PRESETS.expressive_painterly.defaultFlags,
      params: VISUAL_PROFILE_PRESETS.expressive_painterly.params,
    });
    expect(normalizedMjs?.intensity).toBe("expressive_painterly");
    expect(normalizedMjs?.entertainmentPalette).toBe("emotional_evening");
  });

  it("4. keeps Profile A (informational_anime) 100% UNCHANGED — zero drift in presets, flags, params, or prompt constraints", () => {
    expect([...INFORMATIONAL_INTENSITY_IDS]).toEqual([
      "soft_informative",
      "cinematic_informative",
      "dramatic_informative",
    ]);

    const softA = VISUAL_PROFILE_PRESETS.soft_informative;
    expect(softA.defaultFlags).toEqual({
      enabled: true,
      colorGrading: true,
      edgeEnhancement: false,
      bloomRimLight: true,
      vignette: true,
      filmGrain: true,
      paperTexture: false,
      softDiffusion: false,
      liftedBlacks: false,
      coloredLineart: false,
    });

    const cinematicA = VISUAL_PROFILE_PRESETS.cinematic_informative;
    expect(cinematicA.defaultFlags.edgeEnhancement).toBe(true);
    expect(cinematicA.defaultFlags.softDiffusion).toBe(false);
    expect(cinematicA.defaultFlags.paperTexture).toBe(false);
    expect(cinematicA.params.edgeOpacity).toBe(0.24);
    expect(cinematicA.params.bloomOpacity).toBe(0.18);

    const dramaticA = VISUAL_PROFILE_PRESETS.dramatic_informative;
    expect(dramaticA.defaultFlags.edgeEnhancement).toBe(true);
    expect(dramaticA.params.edgeOpacity).toBe(0.32);
    expect(dramaticA.params.bloomOpacity).toBe(0.25);

    const resolvedA = resolveProjectVisualProfileConfig({
      contentType: "informational",
      informationalCategory: "History",
      presentationStyle: "investigative",
      ideaPrompt: "Investigasi sejarah perang laut",
    });
    expect(resolvedA.profile).toBe("informational_anime");
    expect(resolvedA.intensity).toBe("dramatic_informative");
    expect(resolvedA.entertainmentPalette).toBeNull();
    // Profile A must NOT inherit Entertainment-only negative constraints
    expect(buildVisualProfileNegativeConstraints(resolvedA)).toEqual([]);
  });

  it("5. forwards Cinematic Painterly positive & negative directives from AI story prompts to BOTH KiosAPI.com and Kiosapi.id video payloads", () => {
    const entertainmentProject: ProjectSummaryRecord = {
      id: "22222222-2222-4222-8222-222222222222",
      seriesId: null,
      seriesTitle: null,
      episodeId: null,
      episodeNumber: 1,
      episodeTitle: null,
      title: "Surat di Stasiun Senja",
      ideaPrompt: "Neoz dan Vara mengantarkan pesan terakhir saat hujan sore reda di kota tua",
      contentType: "entertainment",
      genres: ["Drama", "Fantasy"],
      platform: "youtube",
      workflowMode: "post_youtube",
      presenterSlug: null,
      presenterSlugs: [],
      narratorSlug: "vara",
      mainCastSlugs: ["neoz", "vara"],
      dialogueLanguage: "id",
      aspectRatio: "16:9",
      generationResolution: "2K",
      targetResolution: "1080p",
      targetDurationSeconds: 24,
      endingType: "complete",
      visualProfile: "entertainment_anime",
      visualIntensity: "cinematic_painterly",
      entertainmentPalette: "soft_sunset",
      motionMode: "auto_smart",
      stage: "create",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const storyMsgs = buildCreativeStoryMessages({ project: entertainmentProject });
    const storyCombined = storyMsgs.map((m) => m.content).join("\n");
    expect(storyCombined).toContain("cinematic_painterly");
    expect(storyCombined).toContain("soft_sunset");
    expect(storyCombined).toContain("ENTERTAINMENT CINEMATOGRAPHY & ENVIRONMENT CRAFT");
    expect(storyCombined).toContain("NO strong artificial full-frame paper texture overlay");
    expect(storyCombined).toContain("NO heavy global watercolor filter smeared over character faces");

    const visualCfg = resolveProjectVisualProfileConfig({
      contentType: "entertainment",
      genres: ["Drama", "Fantasy"],
      overrideIntensity: "cinematic_painterly",
      overridePalette: "soft_sunset",
    });
    const directive = buildVisualProfilePromptDirective(visualCfg);
    expect(directive).toContain("Keep characters clean, sharp, detailed 2D anime illustration");
    expect(directive).toContain("hand-painted environmental background art");

    const compiledPrompt = compileAnimeStyleLockedVideoPrompt({
      sceneActionPrompt: "Neoz stands near a sunlit arched station window while wind stirs his coat",
      characterLockLines: ["Neoz: canonical v1 dark undercut hair, crimson jacket"],
      environmentLock: "Old stone railway station at golden hour",
      cameraDirection: "Slow deliberate dolly-in",
      aspectRatio: "16:9",
      hasVisualReferenceAnchor: true,
      visualProfile: visualCfg,
      motionMode: "auto_smart",
    });
    expect(compiledPrompt).toContain("cinematic_painterly");
    expect(compiledPrompt).toContain("NO strong artificial full-frame paper texture overlay");
    expect(compiledPrompt).toContain("NO plastic-looking characters");

    for (const targetProvider of ["kiosapi", "kiosapi_id"] as const) {
      const payload = buildProviderAwareVideoInput({
        targetProvider,
        clip: {
          clipOrder: 1,
          sceneId: "scene-ent-1",
          sceneNumber: 1,
          sceneTitle: "Stasiun Senja",
          idempotencyKey: `painterly-check-${targetProvider}`,
          durationSeconds: 6,
          startOffsetSeconds: 0,
          endOffsetSeconds: 6,
          promptVisual: "Vara glances toward warm sunset reflections across wet cobblestones",
          cameraDirection: "Gentle wide atmospheric pan",
          environmentLock: "Wet cobblestone station square",
          continuityMode: "text_only",
          continuityFromClipOrder: null,
          characterSlugs: ["vara"],
          referenceImagePaths: [],
          dialogueCues: [],
          audioDirection: {
            mood: "emotional",
            bgmCue: "piano strings",
            sfxCues: ["gentle rain"],
            ambientCue: "distant train bell",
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
          estimatedCostUsd: 0.936,
          estimatedCostIdr: 24000,
        },
        registry: [],
        nativeResolution: "2K",
        aspectRatio: "16:9",
        generateAudio: true,
        projectId: entertainmentProject.id,
        visualProfile: visualCfg,
        motionMode: "auto_smart",
      });

      expect(payload.prompt).toContain("cinematic_painterly");
      expect(payload.prompt).toContain("soft_sunset");
      expect(payload.prompt).toContain("NO strong artificial full-frame paper texture overlay");
      expect(payload.prompt).toContain("NO generic 3D CGI");
      expect(payload.prompt).toContain("NO hybrid 2D/3D");
    }
  });

  it("6. supports optional owner-toggled paper texture cleanly (OFF by default, subtle bounded opacity when enabled) with TS <-> ESM filtergraph parity", async () => {
    const mjs = await importAnimeCompositingMjs();
    const defaultCfg = resolveProjectVisualProfileConfig({
      contentType: "entertainment",
      genres: ["Fantasy"],
      overrideIntensity: "cinematic_painterly",
    });
    expect(defaultCfg.flags.paperTexture).toBe(false);
    expect(defaultCfg.params.paperTextureOpacity).toBe(0);

    const optInCfg = resolveProjectVisualProfileConfig({
      contentType: "entertainment",
      genres: ["Fantasy"],
      overrideIntensity: "cinematic_painterly",
      overrideFlags: { paperTexture: true },
    });
    expect(optInCfg.flags.paperTexture).toBe(true);
    expect(optInCfg.params.paperTextureOpacity).toBe(0.08);
    expect(optInCfg.params.paperTextureCadence).toBe("static");

    const tsDefaultGraph = buildModularCompositingFilterGraph({
      inputLabel: "[vnorm]",
      width: 1280,
      height: 720,
      fps: 24,
      aspectRatio: "16:9",
      totalDurationSeconds: 12,
      visualProfile: defaultCfg,
    });
    const mjsDefaultGraph = mjs.buildModularCompositingFilterGraph({
      inputLabel: "[vnorm]",
      width: 1280,
      height: 720,
      fps: 24,
      aspectRatio: "16:9",
      totalDurationSeconds: 12,
      visualProfile: defaultCfg,
    });
    expect(tsDefaultGraph.appliedEffects).toEqual(mjsDefaultGraph.appliedEffects);
    expect(tsDefaultGraph.appliedEffects.join(" ")).not.toContain("paper_texture");
    // Natural shadow-preserving tone curve applied for entertainment_anime when liftedBlacks is false
    expect(tsDefaultGraph.filterParts.join(";")).toContain("curves=master='0/0.012");
    expect(mjsDefaultGraph.filterParts.join(";")).toContain("curves=master='0/0.012");

    const tsOptInGraph = buildModularCompositingFilterGraph({
      inputLabel: "[vnorm]",
      width: 1280,
      height: 720,
      fps: 24,
      aspectRatio: "16:9",
      totalDurationSeconds: 12,
      visualProfile: optInCfg,
      paperTextureInputIndex: 1,
    });
    const mjsOptInGraph = mjs.buildModularCompositingFilterGraph({
      inputLabel: "[vnorm]",
      width: 1280,
      height: 720,
      fps: 24,
      aspectRatio: "16:9",
      totalDurationSeconds: 12,
      visualProfile: optInCfg,
      paperTextureInputIndex: 1,
    });
    expect(tsOptInGraph.appliedEffects).toEqual(mjsOptInGraph.appliedEffects);
    expect(tsOptInGraph.appliedEffects).toContain("paper_texture_softlight_static");
  });
});
