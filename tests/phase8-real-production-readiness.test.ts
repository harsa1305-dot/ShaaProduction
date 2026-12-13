import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ANIME_STYLE_BIBLE,
  ANIME_STYLE_BIBLE_VERSION,
  compileAnimeStyleLockedVideoPrompt,
  evaluateClipVisualConsistencyChecklist,
} from "@/lib/production/anime-style-bible";
import {
  assertPrivateReferenceAssetSafety,
  AUDITED_IMAGE_REFERENCE_ASSETS,
  AUDITED_VOICE_REFERENCE_ASSETS,
  OFFICIAL_TRIO_REFERENCE_DOCUMENTATION,
  getOwnerReferenceAssetAuditReport,
} from "@/lib/production/reference-assets";
import {
  buildConsolidatedLivePilotPackage,
  VERIFIED_USD_TO_IDR_REFERENCE,
} from "@/lib/production/pilot-planner";
import { buildContinuityPromptDirective } from "@/lib/production/character-continuity";
import {
  PAID_VIDEO_GENERATION_ENABLED,
  PAID_VOICE_GENERATION_ENABLED,
} from "@/lib/production/types";
import {
  buildVoiceOwnerReviewRubric,
  checkReferenceAudioProviderCompatibility,
  VERIFIED_VOICE_PROVIDER_MATRIX,
} from "@/lib/voice/reference-voice-strategy";
import { OFFICIAL_MASCOTS } from "@/lib/mascots/official-mascots";

describe("Real Production Readiness — 2D TV Anime Style Lock, Reference Governance, Voice Strategy & Pilot Package", () => {
  it("keeps hard paid video & voice gates strictly false by default", () => {
    expect(PAID_VIDEO_GENERATION_ENABLED).toBe(false);
    expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);
  });

  it("compiles structured 2D TV Anime Style Lock prompts with negative constraints and visible motion requirements", () => {
    const prompt = compileAnimeStyleLockedVideoPrompt({
      sceneActionPrompt: "Neoz turns his head sharply and adjusts his red jacket collar.",
      characterLockLines: ["Neoz (male): black spiky hair, red jacket"],
      environmentLock: "SHAA Studio rooftop at dusk",
      cameraDirection: "Medium close-up slow push-in",
      aspectRatio: "9:16",
      hasVisualReferenceAnchor: true,
      continuityFromClipOrder: 1,
    });

    expect(prompt).toContain(ANIME_STYLE_BIBLE_VERSION);
    expect(prompt).toContain("2D Japanese TV anime");
    expect(prompt).toContain("NO photorealistic humans");
    expect(prompt).toContain("NO generic 3D CGI");
    expect(prompt).toContain("NO static illustration with only camera zoom/pan");
    expect(prompt).toContain("Visual Reference Anchor ACTIVE");
    expect(prompt).toContain("Action Continuity:");
    expect(ANIME_STYLE_BIBLE.cleanBrandingRules.cornerWatermarkText).toBe("ShaaProduction");
    expect(ANIME_STYLE_BIBLE.cleanBrandingRules.separateEndCard).toBe(false);

    // Continuity directive inherits the versioned 2D anime style lock
    const directive = buildContinuityPromptDirective({
      clip: {
        promptVisual: "Vara holds her storyboard calmly.",
        cameraDirection: "Gentle pan",
        environmentLock: "Studio dusk",
        characterSlugs: ["vara"],
        continuityMode: "reference_images",
        continuityFromClipOrder: null,
      },
      registry: [],
      aspectRatio: "9:16",
      hasVisualReferenceAnchor: true,
    });
    expect(directive).toContain("High-budget 24 FPS cinematic Japanese TV anime style");
    expect(directive).toContain("Strict Negative Constraints:");
  });

  it("detects non-anime 3D drift, static zoom slideshows, and character identity drift via frame checklist", () => {
    const passing = evaluateClipVisualConsistencyChecklist({
      clipOrder: 1,
      characterSlugs: ["neoz"],
      looks2dTvAnime: true,
      hasPhotorealOr3dDrift: false,
      hasVisibleCharacterMotion: true,
      isStaticZoomOnly: false,
      firstFrameIdentityIntact: true,
      middleFrameIdentityIntact: true,
      lastFrameIdentityIntact: true,
      hasAnatomyOrMorphingArtifacts: false,
      mouthMovesWhenSpeaking: true,
      cleanNoUnwantedOverlays: true,
    });
    expect(passing.passed).toBe(true);
    expect(passing.status).toBe("pass");

    const nonAnime = evaluateClipVisualConsistencyChecklist({
      clipOrder: 1,
      characterSlugs: ["neoz"],
      looks2dTvAnime: false,
      hasPhotorealOr3dDrift: true,
      hasVisibleCharacterMotion: true,
      isStaticZoomOnly: false,
      firstFrameIdentityIntact: true,
      middleFrameIdentityIntact: true,
      lastFrameIdentityIntact: true,
      hasAnatomyOrMorphingArtifacts: false,
      mouthMovesWhenSpeaking: true,
      cleanNoUnwantedOverlays: true,
    });
    expect(nonAnime.passed).toBe(false);
    expect(nonAnime.status).toBe("fail_non_anime");

    const staticZoom = evaluateClipVisualConsistencyChecklist({
      clipOrder: 2,
      characterSlugs: ["vara"],
      looks2dTvAnime: true,
      hasPhotorealOr3dDrift: false,
      hasVisibleCharacterMotion: false,
      isStaticZoomOnly: true,
      firstFrameIdentityIntact: true,
      middleFrameIdentityIntact: true,
      lastFrameIdentityIntact: true,
      hasAnatomyOrMorphingArtifacts: false,
      mouthMovesWhenSpeaking: true,
      cleanNoUnwantedOverlays: true,
    });
    expect(staticZoom.passed).toBe(false);
    expect(staticZoom.status).toBe("fail_static");

    const identityDrift = evaluateClipVisualConsistencyChecklist({
      clipOrder: 3,
      characterSlugs: ["yuji"],
      looks2dTvAnime: true,
      hasPhotorealOr3dDrift: false,
      hasVisibleCharacterMotion: true,
      isStaticZoomOnly: false,
      firstFrameIdentityIntact: true,
      middleFrameIdentityIntact: false,
      lastFrameIdentityIntact: false,
      hasAnatomyOrMorphingArtifacts: true,
      mouthMovesWhenSpeaking: true,
      cleanNoUnwantedOverlays: true,
    });
    expect(identityDrift.passed).toBe(false);
    expect(identityDrift.status).toBe("fail_identity_drift");
  });

  it("enforces private reference asset security, watermark blocks, Yuji/Vara voice precedence, and v1 canon preservation", () => {
    const audit = getOwnerReferenceAssetAuditReport();
    expect(audit.v1CanonPreservedUntouched).toBe(true);
    expect(audit.privateStorageOnlyEnforced).toBe(true);
    expect(audit.externalUploadsExecuted).toBe(0);

    // Yuji latest voice sample and Vara replacement sample are active
    expect(AUDITED_VOICE_REFERENCE_ASSETS.yuji.intakeFilename).toBe(
      "uploaded_media_0_1796686682997.mp3"
    );
    expect(AUDITED_VOICE_REFERENCE_ASSETS.vara.intakeFilename).toBe(
      "uploaded_media_1796686978770.mp3"
    );
    expect(AUDITED_VOICE_REFERENCE_ASSETS.vara.supersededFilename).toBe(
      "uploaded_media_2_1796686682997.mp3"
    );

    // All 3 official mascots (Neoz, Vara, Yuji) now have verified clean unwatermarked individual sheets
    expect(AUDITED_IMAGE_REFERENCE_ASSETS.neoz.eligibleForExternalVideoPilot).toBe(true);
    expect(AUDITED_IMAGE_REFERENCE_ASSETS.vara.eligibleForExternalVideoPilot).toBe(true);
    expect(AUDITED_IMAGE_REFERENCE_ASSETS.yuji.eligibleForExternalVideoPilot).toBe(true);
    expect(AUDITED_IMAGE_REFERENCE_ASSETS.neoz.watermarkStatus).toBe("clean_unwatermarked");
    expect(AUDITED_IMAGE_REFERENCE_ASSETS.vara.watermarkStatus).toBe("clean_unwatermarked");
    expect(AUDITED_IMAGE_REFERENCE_ASSETS.yuji.watermarkStatus).toBe("clean_unwatermarked");
    expect(audit.blockingVisualIssues).toEqual([]);

    // Combined Trio sheet is registered strictly as private documentation & consistency reference
    expect(OFFICIAL_TRIO_REFERENCE_DOCUMENTATION.usedAsSingleCharacterPrimary).toBe(false);
    expect(OFFICIAL_TRIO_REFERENCE_DOCUMENTATION.publicExposureAllowed).toBe(false);
    expect(OFFICIAL_TRIO_REFERENCE_DOCUMENTATION.gitCommitAllowed).toBe(false);
    expect(OFFICIAL_TRIO_REFERENCE_DOCUMENTATION.mascotsIncluded).toEqual(["neoz", "vara", "yuji"]);

    // Security policy STILL rejects public/ paths and permanent public URLs
    expect(() =>
      assertPrivateReferenceAssetSafety({
        storagePath: "public/voices/neoz.mp3",
        role: "voice_reference",
      })
    ).toThrow();
    expect(() =>
      assertPrivateReferenceAssetSafety({
        storagePath: "https://example.com/neoz.mp3",
        role: "voice_reference",
      })
    ).toThrow();
    expect(() =>
      assertPrivateReferenceAssetSafety({
        storagePath: "owner-1/vara/vara-canonical-sheet-v2.png",
        role: "visual_reference",
        mascotSlug: "vara",
        forExternalProviderUpload: true,
      })
    ).not.toThrow();

    // No private MP3 reference files exist inside repo public/ folder
    const publicDir = path.join(process.cwd(), "public");
    if (fs.existsSync(publicDir)) {
      const files = fs.readdirSync(publicDir, { recursive: true }) as string[];
      expect(files.some((f) => f.toLowerCase().endsWith(".mp3"))).toBe(false);
    }

    // Official v1 canon untouched
    expect(OFFICIAL_MASCOTS.find((m) => m.slug === "neoz")?.accentHex).toBe("#7C3AED");
    expect(OFFICIAL_MASCOTS.find((m) => m.slug === "vara")?.accentHex).toBe("#EC4899");
    expect(OFFICIAL_MASCOTS.find((m) => m.slug === "yuji")?.accentHex).toBe("#F59E0B");
  });

  it("reports voice provider capabilities honestly: never claims Kiosapi.id clones voices and keeps ElevenLabs disabled", () => {
    const kiosId = VERIFIED_VOICE_PROVIDER_MATRIX.find((p) => p.providerId === "kiosapi_id")!;
    expect(kiosId.activeInCurrentStack).toBe(true);
    expect(kiosId.supportsCustomReferenceVoice).toBe(false);
    expect(kiosId.method).toBe("fixed_preset_approximation");

    const eleven = VERIFIED_VOICE_PROVIDER_MATRIX.find((p) => p.providerId === "elevenlabs")!;
    expect(eleven.activeInCurrentStack).toBe(false);

    const fish = VERIFIED_VOICE_PROVIDER_MATRIX.find((p) => p.providerId === "fish_audio")!;
    expect(fish.activeInCurrentStack).toBe(false);
    expect(fish.supportsCustomReferenceVoice).toBe(true);

    // Fish Audio supports all 3 existing MP3 durations (7.84s, 17.4s, 8.75s)
    expect(checkReferenceAudioProviderCompatibility("neoz", "fish_audio").compatible).toBe(true);
    expect(checkReferenceAudioProviderCompatibility("vara", "fish_audio").compatible).toBe(true);
    expect(checkReferenceAudioProviderCompatibility("yuji", "fish_audio").compatible).toBe(true);

    // MiniMax Direct requires >= 10s -> Vara (17.4s) passes, Neoz (7.84s) & Yuji (8.75s) flagged honestly!
    expect(checkReferenceAudioProviderCompatibility("vara", "minimax_direct").compatible).toBe(true);
    expect(checkReferenceAudioProviderCompatibility("neoz", "minimax_direct").compatible).toBe(false);
    expect(checkReferenceAudioProviderCompatibility("yuji", "minimax_direct").compatible).toBe(false);

    // ElevenLabs blocked by owner policy
    expect(checkReferenceAudioProviderCompatibility("neoz", "elevenlabs").compatible).toBe(false);

    // Review rubric requires owner listening
    const rubric = buildVoiceOwnerReviewRubric("neoz", "kiosapi_id");
    expect(rubric.isTrueReferenceClone).toBe(false);
    expect(rubric.ownerListeningRequired).toBe(true);
    expect(rubric.dimensions).toHaveLength(7);
  });

  it("builds one consolidated itemized 18s 9:16 Live Pilot Approval Package with exact math and stop conditions", () => {
    const pkg = buildConsolidatedLivePilotPackage({
      videoGenerationResolution: "768P",
      ffmpegAvailableLocally: false,
    });

    expect(pkg.ownerApprovalRequiredBeforeExecution).toBe(true);
    expect(pkg.externalTransfersExecutedSoFar).toBe(0);
    expect(pkg.paidVideoGenerationEnabled).toBe(false);
    expect(pkg.paidVoiceGenerationEnabled).toBe(false);

    expect(pkg.pilotSpec.totalDurationSeconds).toBe(18);
    expect(pkg.pilotSpec.shotCount).toBe(3);
    expect(pkg.pilotSpec.aspectRatio).toBe("9:16");
    expect(pkg.pilotSpec.targetFps).toBe(24);
    expect(pkg.pilotSpec.branding.cornerWatermarkText).toBe("ShaaProduction");
    expect(pkg.pilotSpec.branding.separateEndCard).toBe(false);

    // Exact video cost math: 18s * $0.096 = $1.728 (768P); 18s * $0.156 = $2.808 (2K)
    expect(pkg.videoOptions.primary768pUpscaledTo1080p.estimatedCostUsd).toBeCloseTo(1.728, 3);
    expect(pkg.videoOptions.primary2kDownscaledTo1080p.estimatedCostUsd).toBeCloseTo(2.808, 3);
    expect(pkg.videoOptions.fallbackReferenceOnlyKiosapiId.estimated768pIdr).toBe(45_000);
    expect(pkg.videoOptions.fallbackReferenceOnlyKiosapiId.estimated2kIdr).toBe(72_000);

    // Bank Indonesia rate transparently included
    expect(pkg.pricingMetadata.usdToIdrReference.rateIdrPerUsd).toBe(
      VERIFIED_USD_TO_IDR_REFERENCE.rateIdrPerUsd
    );

    // Voice Option A is honestly disclosed as preset approximation, Option B1 Fish Audio true clone
    expect(pkg.voiceOptions.optionA_KiosapiIdPresetApproximation.isTrueReferenceClone).toBe(false);
    expect(pkg.voiceOptions.optionB1_FishAudioTrueClone.isTrueReferenceClone).toBe(true);
    expect(pkg.voiceOptions.optionB1_FishAudioTrueClone.allThreeExistingSamplesCompatible).toBe(
      true
    );
    expect(pkg.voiceOptions.optionB2_MiniMaxDirectTrueClone.allThreeExistingSamplesCompatible).toBe(
      false
    );

    // Hard caps and stop conditions present
    expect(pkg.recommendedConsolidatedCap.proposedHardCapUsd).toBeGreaterThanOrEqual(
      pkg.recommendedConsolidatedCap.estimatedTotalUsd
    );
    expect(pkg.recommendedConsolidatedCap.stopConditions.length).toBeGreaterThanOrEqual(4);
    expect(pkg.prerequisitesAndBlockers.visualAssetBlockers).toHaveLength(0);
    expect(pkg.pilotSpec.shots.every((s) => s.referenceImageEligibleNow)).toBe(true);
    expect(pkg.prerequisitesAndBlockers.localFfmpegRequiredNote).toContain("NOT yet installed");
  });
});
