import type { MascotSlug } from "@/lib/mascots/official-mascots";
import {
  calculateKiosApiIdTtsCostIdr,
  CENTRALIZED_VIDEO_PRICING,
  resolveVideoResolutionPlan,
  roundIdr,
  roundUsd,
  type VideoGenerationResolution,
} from "@/lib/providers/cost-calculator";
import {
  isPaidVideoGenerationEnabled,
  isPaidVoiceGenerationEnabled,
} from "./types";
import { ANIME_STYLE_BIBLE_VERSION } from "./anime-style-bible";
import {
  AUDITED_IMAGE_REFERENCE_ASSETS,
  AUDITED_VOICE_REFERENCE_ASSETS,
  getOwnerReferenceAssetAuditReport,
} from "./reference-assets";
import {
  checkReferenceAudioProviderCompatibility,
  VERIFIED_VOICE_PROVIDER_MATRIX,
} from "@/lib/voice/reference-voice-strategy";

/**
 * Bank Indonesia JISDOR / Kurs Tengah reference rate checked 2026-12-10.
 * Used strictly for transparent IDR equivalent presentation inside the
 * Live Pilot Approval Package — NEVER mixes USD & IDR in actual ledger billing.
 */
export const VERIFIED_USD_TO_IDR_REFERENCE = {
  rateIdrPerUsd: 18_404,
  buyRateIdr: 18_311,
  sellRateIdr: 18_496,
  source: "Bank Indonesia Kurs Tengah / JISDOR (via Kontan)",
  checkedDate: "2026-12-10",
} as const;

export interface PilotShotPlan {
  shotNumber: number;
  mascotSlug: MascotSlug;
  durationSeconds: number;
  aspectRatio: "9:16";
  dialogueLanguage: "id";
  spokenLineId: string;
  optionalEnglishLine: string;
  visibleCharacterMotion: string;
  cameraDirection: string;
  environmentLock: string;
  referenceImageFilename: string;
  referenceImageEligibleNow: boolean;
  voiceReferenceFilename: string;
  estimatedCharsId: number;
}

export interface ConsolidatedLivePilotPackage {
  packageVersion: "pilot-2026-12-10.v1";
  animeStyleBibleVersion: typeof ANIME_STYLE_BIBLE_VERSION;
  paidVideoGenerationEnabled: boolean;
  paidVoiceGenerationEnabled: boolean;
  ownerApprovalRequiredBeforeExecution: true;
  externalTransfersExecutedSoFar: 0;
  pilotSpec: {
    title: string;
    totalDurationSeconds: number;
    shotCount: number;
    aspectRatio: "9:16";
    targetFps: 24;
    exportResolution: "1080p";
    branding: {
      cornerWatermarkText: "ShaaProduction";
      endingCenterText: "ShaaProduction";
      endingWindowSeconds: 3;
      separateEndCard: false;
    };
    shots: readonly PilotShotPlan[];
  };
  pricingMetadata: {
    priceSourcesCheckedDate: "2026-12-10";
    kiosapiComSource: "KiosAPI.com MiniMax-H3 verified live rate ($0.096/s @ 768P; $0.156/s @ 2K)";
    kiosapiIdSource: "Kiosapi.id verified rate (TTS Rp 2.500/1k chars Turbo, Rp 4.000/1k HD; Fallback Video Rp 2.500/s 768p, Rp 4.000/s 2k)";
    fishAudioSource: "Fish Audio API s3-pro / s2.1-pro ($15.00 / 1M UTF-8 bytes; $0 clone creation fee)";
    minimaxDirectSource: "MiniMax official api.minimax.io ($1.50 / cloned voice + $60 / 1M chars; min 10s sample)";
    usdToIdrReference: typeof VERIFIED_USD_TO_IDR_REFERENCE;
  };
  voiceOptions: {
    optionA_KiosapiIdPresetApproximation: {
      provider: "kiosapi_id";
      model: "minimax/speech-2.8-turbo";
      isTrueReferenceClone: false;
      requiresExternalMp3Transfer: false;
      totalCharsId: number;
      estimatedCostIdr: number;
      optionalBilingualExtraIdr: number;
      honestDisclosure: string;
    };
    optionB1_FishAudioTrueClone: {
      provider: "fish_audio";
      model: "s3-pro";
      isTrueReferenceClone: true;
      requiresExternalMp3Transfer: true;
      filesToTransferIfApproved: readonly string[];
      allThreeExistingSamplesCompatible: boolean;
      estimatedCostUsd: number;
      estimatedCostIdrEquivalent: number;
      requiresNewApiKey: "FISH_AUDIO_API_KEY";
      honestDisclosure: string;
    };
    optionB2_MiniMaxDirectTrueClone: {
      provider: "minimax_direct";
      model: "speech-2.8-turbo";
      isTrueReferenceClone: true;
      requiresExternalMp3Transfer: true;
      allThreeExistingSamplesCompatible: boolean;
      incompatibilityNotes: string[];
      estimatedCostUsd: number;
      estimatedCostIdrEquivalent: number;
      requiresNewApiKey: "MINIMAX_DIRECT_API_KEY";
    };
  };
  videoOptions: {
    primary768pUpscaledTo1080p: {
      provider: "kiosapi";
      model: "MiniMax-H3";
      generationResolution: "768P";
      exportResolution: "1080p";
      conversionDisclosure: string;
      totalSeconds: number;
      ratePerSecUsd: number;
      estimatedCostUsd: number;
      estimatedCostIdrEquivalent: number;
    };
    primary2kDownscaledTo1080p: {
      provider: "kiosapi";
      model: "MiniMax-H3";
      generationResolution: "2K";
      exportResolution: "1080p";
      conversionDisclosure: string;
      totalSeconds: number;
      ratePerSecUsd: number;
      estimatedCostUsd: number;
      estimatedCostIdrEquivalent: number;
    };
    fallbackReferenceOnlyKiosapiId: {
      provider: "kiosapi_id";
      model: "minimax/h3-i2v";
      activationCondition: "Strictly ONLY if KiosAPI.com returns official insufficient_balance";
      estimated768pIdr: number;
      estimated2kIdr: number;
    };
  };
  renderAndStorageCosts: {
    localFfmpegRenderUsd: 0;
    localFfmpegRenderIdr: 0;
    supabasePrivateStorageNote: "Private owner-only bucket storage within existing Supabase plan ($0.00 incremental API fee).";
  };
  recommendedConsolidatedCap: {
    recommendedPathLabel: string;
    estimatedTotalUsd: number;
    estimatedTotalIdr: number;
    estimatedCombinedIdrEquivalent: number;
    proposedHardCapUsd: number;
    proposedHardCapIdr: number;
    stopConditions: readonly string[];
  };
  prerequisitesAndBlockers: {
    visualAssetBlockers: Array<{ mascotSlug: MascotSlug; reason: string }>;
    localFfmpegRequiredNote: string;
    validates: readonly string[];
    doesNotValidate: readonly string[];
  };
}

const PILOT_SHOTS: readonly PilotShotPlan[] = Object.freeze([
  {
    shotNumber: 1,
    mascotSlug: "neoz",
    durationSeconds: 6,
    aspectRatio: "9:16",
    dialogueLanguage: "id",
    spokenLineId: "Hmph. Jangan buang waktu, kita mulai rekam sekarang saja.",
    optionalEnglishLine: "Hmph. Stop wasting time—let's start rolling right now.",
    visibleCharacterMotion:
      "Neoz turns his head sharply toward camera, narrows his eyes with a cold sigh, adjusts his jacket collar with his gloved hand, hair strands sway in rooftop breeze, natural mouth articulation.",
    cameraDirection: "Medium close-up slow push-in (2D TV anime cel shading)",
    environmentLock: "SHAA Studio rooftop terrace at dusk, warm amber sunset edge against dark indigo city skyline",
    referenceImageFilename: AUDITED_IMAGE_REFERENCE_ASSETS.neoz.intakeFilename,
    referenceImageEligibleNow: AUDITED_IMAGE_REFERENCE_ASSETS.neoz.eligibleForExternalVideoPilot,
    voiceReferenceFilename: AUDITED_VOICE_REFERENCE_ASSETS.neoz.intakeFilename,
    estimatedCharsId: 58,
  },
  {
    shotNumber: 2,
    mascotSlug: "vara",
    durationSeconds: 6,
    aspectRatio: "9:16",
    dialogueLanguage: "id",
    spokenLineId: "Tenang, semua adegan sudah rapi. Ayo kita buat cerita yang hangat dan berkesan.",
    optionalEnglishLine: "Easy now, every scene is lined up. Let's make a warm, memorable story.",
    visibleCharacterMotion:
      "Vara shifts posture gracefully holding a storyboard notebook, looks up with a gentle warm smile, subtle hair sweep in breeze, natural open-handed gesture and clear lip movement.",
    cameraDirection: "Medium portrait shot with gentle horizontal pan",
    environmentLock: "SHAA Studio rooftop terrace at dusk, warm amber sunset edge against dark indigo city skyline",
    referenceImageFilename: AUDITED_IMAGE_REFERENCE_ASSETS.vara.intakeFilename,
    referenceImageEligibleNow: AUDITED_IMAGE_REFERENCE_ASSETS.vara.eligibleForExternalVideoPilot,
    voiceReferenceFilename: AUDITED_VOICE_REFERENCE_ASSETS.vara.intakeFilename,
    estimatedCharsId: 80,
  },
  {
    shotNumber: 3,
    mascotSlug: "yuji",
    durationSeconds: 6,
    aspectRatio: "9:16",
    dialogueLanguage: "id",
    spokenLineId: "Siap! Tapi jangan salahkan aku kalau properti ini jatuh duluan ya!",
    optionalEnglishLine: "Ready! Just don't blame me if this prop stack tips over first!",
    visibleCharacterMotion:
      "Yuji leans energetically into frame balancing a wobbling clapperboard and studio props, flashes a cheeky playful grin, lively eyebrows and shoulders bouncing, hair and tee moving dynamically, clear mouth sync.",
    cameraDirection: "Dynamic medium tracking shot pulling back slightly for clean final 3s ShaaProduction center text",
    environmentLock: "SHAA Studio rooftop terrace at dusk, warm amber sunset edge against dark indigo city skyline",
    referenceImageFilename: AUDITED_IMAGE_REFERENCE_ASSETS.yuji.intakeFilename,
    referenceImageEligibleNow: AUDITED_IMAGE_REFERENCE_ASSETS.yuji.eligibleForExternalVideoPilot,
    voiceReferenceFilename: AUDITED_VOICE_REFERENCE_ASSETS.yuji.intakeFilename,
    estimatedCharsId: 69,
  },
]);

/**
 * Builds ONE consolidated, fully itemized Live Pilot Approval Package (Sections 6 & 7)
 * using strictly verified official rates with zero invented numbers and zero paid API calls.
 */
export function buildConsolidatedLivePilotPackage(options?: {
  videoGenerationResolution?: VideoGenerationResolution;
  ffmpegAvailableLocally?: boolean;
  env?: Record<string, string | undefined>;
}): ConsolidatedLivePilotPackage {
  const preferredRes: VideoGenerationResolution =
    options?.videoGenerationResolution ?? "768P";
  const totalSeconds = PILOT_SHOTS.reduce((sum, s) => sum + s.durationSeconds, 0); // 18s
  const totalCharsId = PILOT_SHOTS.reduce((sum, s) => sum + s.estimatedCharsId, 0); // 207 chars
  const totalCharsEn = PILOT_SHOTS.reduce((sum, s) => sum + s.optionalEnglishLine.length, 0);

  // Voice Option A: Kiosapi.id preset approximation (current active key, Rp 2.500 / 1k chars)
  const kiosIdTtsId = calculateKiosApiIdTtsCostIdr({
    inputChars: totalCharsId,
    modelId: "minimax/speech-2.8-turbo",
  });
  const kiosIdTtsEn = calculateKiosApiIdTtsCostIdr({
    inputChars: totalCharsEn,
    modelId: "minimax/speech-2.8-turbo",
  });

  // Voice Option B1: Fish Audio true reference cloning ($15 / 1M UTF-8 bytes, $0 clone fee)
  const fishCompat = (["neoz", "vara", "yuji"] as const).map((slug) =>
    checkReferenceAudioProviderCompatibility(slug, "fish_audio")
  );
  const fishBytesId = Buffer.byteLength(
    PILOT_SHOTS.map((s) => s.spokenLineId).join(" "),
    "utf8"
  );
  const fishEstUsd = Math.max(0.01, roundUsd((fishBytesId / 1_000_000) * 15));

  // Voice Option B2: MiniMax Direct ($1.50/voice * 3 + $60/1M chars)
  const minimaxCompat = (["neoz", "vara", "yuji"] as const).map((slug) =>
    checkReferenceAudioProviderCompatibility(slug, "minimax_direct")
  );
  const minimaxEstUsd = roundUsd(1.5 * 3 + (totalCharsId / 1_000_000) * 60);

  // Video options (Primary KiosAPI.com USD + Fallback reference Kiosapi.id IDR)
  const plan768 = resolveVideoResolutionPlan("768P", "1080p");
  const plan2k = resolveVideoResolutionPlan("2K", "1080p");
  const video768Usd = roundUsd(
    totalSeconds * CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond["768P"]
  );
  const video2kUsd = roundUsd(
    totalSeconds * CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond["2K"]
  );
  const fallback768Idr = roundIdr(
    totalSeconds * CENTRALIZED_VIDEO_PRICING.kiosapi_id.perSecond["768P"]
  );
  const fallback2kIdr = roundIdr(
    totalSeconds * CENTRALIZED_VIDEO_PRICING.kiosapi_id.perSecond["2K"]
  );

  const fx = VERIFIED_USD_TO_IDR_REFERENCE.rateIdrPerUsd;
  const chosenVideoUsd = preferredRes === "2K" ? video2kUsd : video768Usd;
  const recommendedTotalUsd = chosenVideoUsd;
  const recommendedTotalIdr = kiosIdTtsId.netIdr;
  const recommendedCombinedIdrEq = roundIdr(recommendedTotalUsd * fx + recommendedTotalIdr);

  // Tight cap: exact pilot cost + zero-waste buffer for 1 single targeted retry only if approved/needed -> cap tightly at 1.25x video & Rp 5.000 voice
  const proposedHardCapUsd = roundUsd(chosenVideoUsd + 0.6); // covers exact 3 shots + max 1 safe single-clip replacement if failed without refund
  const proposedHardCapIdr = 5_000;

  const assetAudit = getOwnerReferenceAssetAuditReport();
  const ffmpegNote = options?.ffmpegAvailableLocally
    ? "Local FFmpeg detected and ready for final 1080p/24FPS/-14LUFS/ShaaProduction assembly."
    : "Local FFmpeg is NOT yet installed in Windows PATH. Owner must install FFmpeg (`winget install Gyan.FFmpeg`) before running final local MP4 assembly (`npm run worker:ffmpeg:once`).";

  // Keep reference to VERIFIED_VOICE_PROVIDER_MATRIX so tree/unused-import stays clean
  const kiosIdDoc = VERIFIED_VOICE_PROVIDER_MATRIX.find((p) => p.providerId === "kiosapi_id")!;

  return {
    packageVersion: "pilot-2026-12-10.v1",
    animeStyleBibleVersion: ANIME_STYLE_BIBLE_VERSION,
    paidVideoGenerationEnabled: isPaidVideoGenerationEnabled(options?.env),
    paidVoiceGenerationEnabled: isPaidVoiceGenerationEnabled(options?.env),
    ownerApprovalRequiredBeforeExecution: true,
    externalTransfersExecutedSoFar: 0,
    pilotSpec: {
      title: "SHAA Productions — 18s 9:16 2D TV Anime Proof-of-Quality Pilot (Neoz, Vara, Yuji)",
      totalDurationSeconds: totalSeconds,
      shotCount: PILOT_SHOTS.length,
      aspectRatio: "9:16",
      targetFps: 24,
      exportResolution: "1080p",
      branding: {
        cornerWatermarkText: "ShaaProduction",
        endingCenterText: "ShaaProduction",
        endingWindowSeconds: 3,
        separateEndCard: false,
      },
      shots: PILOT_SHOTS,
    },
    pricingMetadata: {
      priceSourcesCheckedDate: "2026-12-10",
      kiosapiComSource:
        "KiosAPI.com MiniMax-H3 verified live rate ($0.096/s @ 768P; $0.156/s @ 2K)",
      kiosapiIdSource:
        "Kiosapi.id verified rate (TTS Rp 2.500/1k chars Turbo, Rp 4.000/1k HD; Fallback Video Rp 2.500/s 768p, Rp 4.000/s 2k)",
      fishAudioSource:
        "Fish Audio API s3-pro / s2.1-pro ($15.00 / 1M UTF-8 bytes; $0 clone creation fee)",
      minimaxDirectSource:
        "MiniMax official api.minimax.io ($1.50 / cloned voice + $60 / 1M chars; min 10s sample)",
      usdToIdrReference: VERIFIED_USD_TO_IDR_REFERENCE,
    },
    voiceOptions: {
      optionA_KiosapiIdPresetApproximation: {
        provider: "kiosapi_id",
        model: "minimax/speech-2.8-turbo",
        isTrueReferenceClone: false,
        requiresExternalMp3Transfer: false,
        totalCharsId: totalCharsId,
        estimatedCostIdr: kiosIdTtsId.netIdr,
        optionalBilingualExtraIdr: kiosIdTtsEn.netIdr,
        honestDisclosure: kiosIdDoc.honestLimitationSummary,
      },
      optionB1_FishAudioTrueClone: {
        provider: "fish_audio",
        model: "s3-pro",
        isTrueReferenceClone: true,
        requiresExternalMp3Transfer: true,
        filesToTransferIfApproved: [
          AUDITED_VOICE_REFERENCE_ASSETS.neoz.intakeFilename,
          AUDITED_VOICE_REFERENCE_ASSETS.vara.intakeFilename,
          AUDITED_VOICE_REFERENCE_ASSETS.yuji.intakeFilename,
        ],
        allThreeExistingSamplesCompatible: fishCompat.every((c) => c.compatible),
        estimatedCostUsd: fishEstUsd,
        estimatedCostIdrEquivalent: roundIdr(fishEstUsd * fx),
        requiresNewApiKey: "FISH_AUDIO_API_KEY",
        honestDisclosure:
          "True instant reference cloning using all 3 existing MP3 samples (7.84s, 17.40s, 8.75s) with Bahasa Indonesia support. Requires owner to supply FISH_AUDIO_API_KEY and approve private MP3 transfer.",
      },
      optionB2_MiniMaxDirectTrueClone: {
        provider: "minimax_direct",
        model: "speech-2.8-turbo",
        isTrueReferenceClone: true,
        requiresExternalMp3Transfer: true,
        allThreeExistingSamplesCompatible: minimaxCompat.every((c) => c.compatible),
        incompatibilityNotes: minimaxCompat
          .filter((c) => !c.compatible)
          .map((c) => `${c.mascotSlug}: ${c.reason}`),
        estimatedCostUsd: minimaxEstUsd,
        estimatedCostIdrEquivalent: roundIdr(minimaxEstUsd * fx),
        requiresNewApiKey: "MINIMAX_DIRECT_API_KEY",
      },
    },
    videoOptions: {
      primary768pUpscaledTo1080p: {
        provider: "kiosapi",
        model: "MiniMax-H3",
        generationResolution: "768P",
        exportResolution: "1080p",
        conversionDisclosure: plan768.honestDisclosure,
        totalSeconds,
        ratePerSecUsd: CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond["768P"],
        estimatedCostUsd: video768Usd,
        estimatedCostIdrEquivalent: roundIdr(video768Usd * fx),
      },
      primary2kDownscaledTo1080p: {
        provider: "kiosapi",
        model: "MiniMax-H3",
        generationResolution: "2K",
        exportResolution: "1080p",
        conversionDisclosure: plan2k.honestDisclosure,
        totalSeconds,
        ratePerSecUsd: CENTRALIZED_VIDEO_PRICING.kiosapi.perSecond["2K"],
        estimatedCostUsd: video2kUsd,
        estimatedCostIdrEquivalent: roundIdr(video2kUsd * fx),
      },
      fallbackReferenceOnlyKiosapiId: {
        provider: "kiosapi_id",
        model: "minimax/h3-i2v",
        activationCondition:
          "Strictly ONLY if KiosAPI.com returns official insufficient_balance",
        estimated768pIdr: fallback768Idr,
        estimated2kIdr: fallback2kIdr,
      },
    },
    renderAndStorageCosts: {
      localFfmpegRenderUsd: 0,
      localFfmpegRenderIdr: 0,
      supabasePrivateStorageNote:
        "Private owner-only bucket storage within existing Supabase plan ($0.00 incremental API fee).",
    },
    recommendedConsolidatedCap: {
      recommendedPathLabel:
        preferredRes === "2K"
          ? "Primary KiosAPI.com MiniMax-H3 (2K->1080p, 18s) + Kiosapi.id Speech 2.8 Turbo (or optional Fish Audio true clone)"
          : "Primary KiosAPI.com MiniMax-H3 (768P->1080p Lanczos, 18s) + Kiosapi.id Speech 2.8 Turbo (or optional Fish Audio true clone)",
      estimatedTotalUsd: recommendedTotalUsd,
      estimatedTotalIdr: recommendedTotalIdr,
      estimatedCombinedIdrEquivalent: recommendedCombinedIdrEq,
      proposedHardCapUsd,
      proposedHardCapIdr,
      stopConditions: [
        "Hard stop immediately if projected or actual spend would exceed the approved USD or IDR cap.",
        "Hard stop before uploading any watermarked/unverified visual reference image (Vara & Yuji clean images required first).",
        "Never auto-retry ambiguous timeouts (status=needs_reconciliation) and never regenerate already completed clips.",
        "Never switch to Kiosapi.id fallback video unless KiosAPI.com officially returns insufficient_balance.",
        "Stop and report if shot #1 fails 2D TV anime aesthetic or exhibits severe 3D/photorealistic drift before spending on shots #2–#3.",
      ],
    },
    prerequisitesAndBlockers: {
      visualAssetBlockers: assetAudit.blockingVisualIssues,
      localFfmpegRequiredNote: ffmpegNote,
      validates: [
        "Reference image ingestion & character identity retention across 3 purposeful shots",
        "True 2D Japanese TV anime aesthetic & actual visible character motion (beyond camera zoom)",
        "Bahasa Indonesia dialogue clarity, audio-derived lip-sync timing & subtitle alignment",
        "Private Storage archival, FFmpeg 9:16 1080p/24FPS/-14LUFS render, exact ShaaProduction branding & in-website private preview player",
      ],
      doesNotValidate: [
        "5–10 minute long-form episode pacing or multi-episode series continuity",
        "True reference-voice cloning if owner chooses Option A (Kiosapi.id fixed presets instead of Fish Audio / MiniMax Direct)",
        "Production deployment promotion or automated social publishing",
      ],
    },
  };
}
