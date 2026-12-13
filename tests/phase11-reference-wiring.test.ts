import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildClipReferenceResolver,
  buildProviderAwareVideoInput,
} from "@/lib/production/character-continuity";
import type { CharacterReferenceSummary, PlannedClipSpec } from "@/lib/production/types";

function mascot(
  slug: string,
  overrides: Partial<CharacterReferenceSummary> = {}
): CharacterReferenceSummary {
  return {
    slug,
    name: slug,
    isOfficialMascot: true,
    identityLocked: true,
    visualSummary: `${slug} canonical design`,
    accentHex: "#ffffff",
    referenceStoragePath: `owner/${slug}.png`,
    referenceSignedUrl: `https://signed.example.com/${slug}.png?token=abc`,
    voiceApproved: true,
    voiceProfileId: null,
    providerVoiceId: null,
    voiceModelId: null,
    ...overrides,
  } as CharacterReferenceSummary;
}

function clip(characterSlugs: string[]): PlannedClipSpec {
  return {
    clipOrder: 1,
    sceneId: "scene-1",
    sceneNumber: 1,
    sceneTitle: "Opening",
    idempotencyKey: "ref-wiring-1",
    durationSeconds: 6,
    startOffsetSeconds: 0,
    endOffsetSeconds: 6,
    promptVisual: "Neoz and Vara cross a lantern bridge at dusk",
    cameraDirection: "Slow dolly-in",
    environmentLock: "Lantern bridge",
    continuityMode: "text_only",
    continuityFromClipOrder: null,
    characterSlugs,
    referenceImagePaths: [],
    dialogueCues: [],
    audioDirection: {
      mood: "calm",
      bgmCue: "strings",
      sfxCues: [],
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
    estimatedCostUsd: 0.576,
    estimatedCostIdr: 0,
  } as PlannedClipSpec;
}

describe("Approved character reference wiring (Neoz / Vara / Yuji → MiniMax H3 `images`)", () => {
  const registry = [
    mascot("neoz"),
    mascot("vara"),
    mascot("yuji", { identityLocked: false }),
  ];

  it("resolves only locked characters in the clip's cast order, https-only, deduplicated", async () => {
    const resolve = buildClipReferenceResolver(registry);
    const r = await resolve({ characterSlugs: ["vara", "NEOZ", "yuji", "ghost", "vara"] });
    expect(r.characterReferenceSignedUrls).toEqual([
      "https://signed.example.com/vara.png?token=abc",
      "https://signed.example.com/neoz.png?token=abc",
    ]);
  });

  it("drops non-https and missing URLs and caps the list at 9", async () => {
    const many = Array.from({ length: 12 }, (_, i) => mascot(`c${i}`));
    const withBad = [
      ...many,
      mascot("insecure", { referenceSignedUrl: "http://insecure.example.com/x.png" }),
      mascot("nourl", { referenceSignedUrl: null }),
    ];
    const resolve = buildClipReferenceResolver(withBad);
    const r = await resolve({
      characterSlugs: ["insecure", "nourl", ...many.map((m) => m.slug)],
    });
    expect(r.characterReferenceSignedUrls).toHaveLength(9);
    expect(r.characterReferenceSignedUrls.every((u) => u.startsWith("https://"))).toBe(true);
  });

  it("KiosAPI.com H3 receives `images` (never mixed with inputReference); Kiosapi.id never receives URL arrays", async () => {
    const resolve = buildClipReferenceResolver(registry);
    const refs = await resolve({ characterSlugs: ["neoz", "vara"] });

    const primary = buildProviderAwareVideoInput({
      targetProvider: "kiosapi",
      clip: clip(["neoz", "vara"]),
      registry,
      nativeResolution: "768P",
      aspectRatio: "16:9",
      generateAudio: true,
      projectId: "proj-1",
      characterReferenceSignedUrls: refs.characterReferenceSignedUrls,
    });
    expect(primary.images).toEqual(refs.characterReferenceSignedUrls);
    expect(primary.inputReference).toBeUndefined();
    expect(primary.prompt).not.toContain("Text Canon Anchor ONLY");

    const secondary = buildProviderAwareVideoInput({
      targetProvider: "kiosapi_id",
      clip: clip(["neoz", "vara"]),
      registry,
      nativeResolution: "768P",
      aspectRatio: "16:9",
      generateAudio: true,
      projectId: "proj-1",
      characterReferenceSignedUrls: refs.characterReferenceSignedUrls,
    });
    expect(secondary.images).toBeUndefined();
    expect(secondary.inputReference).toBeUndefined();
  });

  it("downloads and caches singleFallbackImageBytes for Kiosapi.id I2V fallback when storage is supplied", async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    let downloads = 0;
    const resolve = buildClipReferenceResolver(registry, {
      ownerId: "00000000-0000-4000-8000-000000000001",
      storage: {
        download: async () => {
          downloads += 1;
          return pngBytes;
        },
      },
    });

    const r1 = await resolve({ characterSlugs: ["neoz", "vara"] });
    const r2 = await resolve({ characterSlugs: ["neoz"] });
    expect(r1.singleFallbackImageBytes).toEqual(pngBytes);
    expect(r2.singleFallbackImageBytes).toEqual(pngBytes);
    expect(downloads).toBe(1); // Cached per-run

    const secondary = buildProviderAwareVideoInput({
      targetProvider: "kiosapi_id",
      clip: clip(["neoz"]),
      registry,
      nativeResolution: "768P",
      aspectRatio: "16:9",
      generateAudio: true,
      projectId: "proj-1",
      characterReferenceSignedUrls: r1.characterReferenceSignedUrls,
      singleFallbackImageBytes: r1.singleFallbackImageBytes,
    });
    expect(secondary.fallbackImageBase64).toMatch(/^data:image\/png;base64,/);
    expect(secondary.fallbackImageMime).toBe("image/png");
    expect(secondary.images).toBeUndefined();
  });

  it("is wired into POST /api/production/start so live dispatch is no longer text-only", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src", "app", "api", "production", "start", "route.ts"),
      "utf8"
    );
    expect(src).toContain("resolveReferenceSignedUrls: buildClipReferenceResolver(snapshot.characters,");
  });
});
