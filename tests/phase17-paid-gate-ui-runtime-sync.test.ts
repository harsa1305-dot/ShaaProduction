import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProductionRoomClient } from "@/components/ProductionRoomClient";
import { VideoProviderRouterCard } from "@/components/VideoProviderRouterCard";
import { buildConsolidatedLivePilotPackage } from "@/lib/production/pilot-planner";
import {
  isPaidVideoGenerationEnabled,
  isPaidVoiceGenerationEnabled,
  PAID_VIDEO_GENERATION_ENABLED,
  PAID_VOICE_GENERATION_ENABLED,
  type CreativeSceneInput,
  type ProductionRoomSnapshot,
} from "@/lib/production/types";
import { buildSceneVoiceTimeline } from "@/lib/production/voice-integration";
import {
  buildDefaultMediaProviderState,
  type VideoProviderDashboardSnapshot,
} from "@/lib/video/types";

const OWNER_ID = "00000000-0000-0000-0000-000000000001";
const PROJECT_ID = "3d8d0ff7-6e41-4fdc-ae46-7cccd2d2a3fe";

function buildSampleScene(): CreativeSceneInput {
  return {
    sceneId: "scene-1",
    sceneNumber: 1,
    title: "Opening Scene",
    durationSeconds: 6,
    promptVisual: "Neoz stands beneath cherry blossoms in painterly 2D anime lighting.",
    cameraDirection: "slow push-in",
    environmentLock: "Moonlit courtyard",
    continuityNotes: "Keep Neoz red jacket consistent.",
    characterSlugs: ["neoz"],
    dialogueCues: [
      {
        id: "cue-1",
        speakerSlug: "neoz",
        speakerName: "Neoz",
        text: "Kita mulai sekarang.",
        language: "id",
        startSec: 0.4,
        endSec: 2.8,
      },
    ],
    audioDirection: {
      mood: "calm",
      bgmCue: "soft strings",
      sfxCues: ["wind_rustle"],
      ambientCue: "night_breeze",
      targetLufs: -14,
      nativeAudioEnabled: false,
    },
    subtitleDirection: {
      enabled: true,
      language: "id",
      position: "bottom_safe",
      speakerStyled: true,
      notes: "Clean anime subtitle",
    },
  };
}

function buildProductionRoomSnapshot(overrides?: {
  paidVideoGenerationEnabled?: boolean;
  paidVoiceGenerationEnabled?: boolean;
}): ProductionRoomSnapshot {
  return {
    paidVideoGenerationEnabled: overrides?.paidVideoGenerationEnabled ?? false,
    paidVoiceGenerationEnabled: overrides?.paidVoiceGenerationEnabled ?? false,
    phase4TablesReady: true,
    activeVideoProvider: "kiosapi",
    activeVideoProviderStatus: "primary_active",
    ffmpegAvailable: false,
    ffmpegVersion: null,
    ffmpegInstallHint: "Vercel Serverless — run local manual FFmpeg worker.",
    availableProjects: [
      {
        id: PROJECT_ID,
        title: "Test Anime Episode",
        stage: "review",
        episodeNumber: 1,
        generationResolution: "768P",
        targetResolution: "1080p",
        targetDurationSeconds: 18,
      },
    ],
    stage3CreativeApprovalStatus: "approved",
    stage4CharactersApproved: true,
    project: {
      id: PROJECT_ID,
      episodeId: "ep-1",
      title: "Test Anime Episode",
      episodeTitle: "Episode 1",
      episodeNumber: 1,
      storySummary: "Ringkasan uji sinkronisasi status paid gate.",
      contentType: "entertainment",
      genres: ["Fantasy"],
      platform: "youtube",
      presenterSlug: "neoz",
      presenterSlugs: ["neoz"],
      narratorSlug: "vara",
      mainCastSlugs: ["neoz", "vara", "yuji"],
      dialogueLanguage: "id",
      aspectRatio: "16:9",
      generationResolution: "768P",
      targetResolution: "1080p",
      targetDurationSeconds: 18,
    },
    scenes: [buildSampleScene()],
    characters: [],
    approval: null,
    estimate: null,
    activeRun: null,
    clips: [],
    timeline: null,
    finalVideoAsset: null,
    teaserVideoAsset: null,
    subtitleStoragePath: null,
    publishingPackage: null,
    voiceAudioTakes: [],
    voiceBudgetControl: {
      perJobCapIdr: null,
      monthlyCapIdr: null,
      hardStopEnabled: false,
      capsEnforced: false,
      source: "unlimited_owner",
    },
    voicePresetConflicts: [],
    voiceReadiness: {
      ready: false,
      status: "voice_approval_required",
      missingSpeakers: ["Neoz"],
    },
    audioSyncDiagnostics: {
      targetLufs: -14,
      warnings: [],
      errors: [],
      lipSyncStatus: "data_unavailable",
    },
  };
}

function buildVideoRouterSnapshot(
  paidVideoGenerationEnabled: boolean
): VideoProviderDashboardSnapshot {
  return {
    paidVideoGenerationEnabled,
    providerStateTableReady: true,
    videoJobsTableReady: true,
    state: buildDefaultMediaProviderState(OWNER_ID),
    recentJobs: [],
    costs: {
      usd: {
        totalActualUsd: 0,
        totalEstimatedUsd: 0,
        videoActualUsd: 0,
        jobCount: 0,
        recentJobCount: 0,
      },
      idr: {
        totalActualIdr: 0,
        totalEstimatedIdr: 0,
        videoActualIdr: 0,
        voiceActualIdr: 0,
        jobCount: 0,
        recentJobCount: 0,
      },
      meta: {
        loadedRowCount: 0,
        totalRowCount: 0,
        isTruncated: false,
        isComplete: true,
        source: "rpc_aggregate",
        jobCountIsExact: true,
      },
    },
  };
}

describe("Phase 17 — Paid Video Gen & Paid Voice Gen UI + Runtime Sync", () => {
  it("renders Paid Video Gen and Paid Voice Gen badges dynamically as ON (green) in ProductionRoomClient when snapshot flags are true", () => {
    const html = renderToStaticMarkup(
      React.createElement(ProductionRoomClient, {
        lang: "id",
        initialSnapshot: buildProductionRoomSnapshot({
          paidVideoGenerationEnabled: true,
          paidVoiceGenerationEnabled: true,
        }),
      })
    );

    expect(html).toContain("Paid Video Gen: ON");
    expect(html).toContain("Paid Voice Gen: ON");
    expect(html).not.toContain("Paid Video Gen: OFF");
    expect(html).not.toContain("Paid Voice Gen: OFF");

    // Verify green emerald styling is applied to both top badges
    expect(html).toMatch(
      /bg-emerald-500\/15 text-emerald-300 border-emerald-500\/35[^>]*>[\s\S]*?Paid Video Gen: ON/
    );
    expect(html).toMatch(
      /bg-emerald-500\/15 text-emerald-300 border-emerald-500\/35[^>]*>[\s\S]*?Paid Voice Gen: ON/
    );

    // Inline Production TTS gate indicator also reflects ON
    expect(html).toContain("Paid Gate:");
    expect(html).toMatch(/Paid Gate:[\s\S]*?text-emerald-300[^>]*>ON</);
    expect(html).not.toContain("· Paid Gate: OFF");
  });

  it("renders Paid Video Gen and Paid Voice Gen badges dynamically as OFF in ProductionRoomClient when snapshot flags are false", () => {
    const html = renderToStaticMarkup(
      React.createElement(ProductionRoomClient, {
        lang: "id",
        initialSnapshot: buildProductionRoomSnapshot({
          paidVideoGenerationEnabled: false,
          paidVoiceGenerationEnabled: false,
        }),
      })
    );

    expect(html).toContain("Paid Video Gen: OFF");
    expect(html).toContain("Paid Voice Gen: OFF");
    expect(html).not.toContain("Paid Video Gen: ON");
    expect(html).not.toContain("Paid Voice Gen: ON");
    expect(html).toMatch(/Paid Gate:[\s\S]*?text-\[#FBBF24\][^>]*>OFF</);
  });

  it("supports independent ON/OFF combinations between Paid Video Gen and Paid Voice Gen in ProductionRoomClient", () => {
    const videoOnlyHtml = renderToStaticMarkup(
      React.createElement(ProductionRoomClient, {
        lang: "en",
        initialSnapshot: buildProductionRoomSnapshot({
          paidVideoGenerationEnabled: true,
          paidVoiceGenerationEnabled: false,
        }),
      })
    );
    expect(videoOnlyHtml).toContain("Paid Video Gen: ON");
    expect(videoOnlyHtml).toContain("Paid Voice Gen: OFF");
    expect(videoOnlyHtml).not.toContain("Paid Video Gen: OFF");
    expect(videoOnlyHtml).not.toContain("Paid Voice Gen: ON");

    const voiceOnlyHtml = renderToStaticMarkup(
      React.createElement(ProductionRoomClient, {
        lang: "en",
        initialSnapshot: buildProductionRoomSnapshot({
          paidVideoGenerationEnabled: false,
          paidVoiceGenerationEnabled: true,
        }),
      })
    );
    expect(voiceOnlyHtml).toContain("Paid Video Gen: OFF");
    expect(voiceOnlyHtml).toContain("Paid Voice Gen: ON");
    expect(voiceOnlyHtml).not.toContain("Paid Video Gen: ON");
    expect(voiceOnlyHtml).not.toContain("Paid Voice Gen: OFF");
  });

  it("renders Paid Video Gen badge dynamically (ON green / OFF neutral) in VideoProviderRouterCard for both ID and EN", () => {
    for (const lang of ["id", "en"] as const) {
      const onHtml = renderToStaticMarkup(
        React.createElement(VideoProviderRouterCard, {
          lang,
          initialSnapshot: buildVideoRouterSnapshot(true),
        })
      );
      expect(onHtml).toContain("Paid Video Gen: ON");
      expect(onHtml).not.toContain("Paid Video Gen: OFF");
      expect(onHtml).toMatch(
        /bg-emerald-500\/15 text-emerald-300 border-emerald-500\/35[^>]*>[\s\S]*?Paid Video Gen: ON/
      );

      const offHtml = renderToStaticMarkup(
        React.createElement(VideoProviderRouterCard, {
          lang,
          initialSnapshot: buildVideoRouterSnapshot(false),
        })
      );
      expect(offHtml).toContain("Paid Video Gen: OFF");
      expect(offHtml).not.toContain("Paid Video Gen: ON");
      expect(offHtml).toMatch(/text-\[#F59E0B\][^>]*>[\s\S]*?Paid Video Gen: OFF/);
    }
  });

  it("synchronizes buildConsolidatedLivePilotPackage with runtime env flags and stays fail-closed when unset", () => {
    // Preview / unset env remains strictly fail-closed (false)
    const previewPkg = buildConsolidatedLivePilotPackage({ env: {} });
    expect(previewPkg.paidVideoGenerationEnabled).toBe(false);
    expect(previewPkg.paidVoiceGenerationEnabled).toBe(false);

    // Non-"true" truthy-looking strings also fail closed
    const strictPkg = buildConsolidatedLivePilotPackage({
      env: {
        SHAA_ENABLE_PAID_VIDEO_GENERATION: "TRUE",
        SHAA_ENABLE_PAID_VOICE_GENERATION: "1",
      },
    });
    expect(strictPkg.paidVideoGenerationEnabled).toBe(false);
    expect(strictPkg.paidVoiceGenerationEnabled).toBe(false);

    // Production runtime flags ("true") propagate accurately
    const prodPkg = buildConsolidatedLivePilotPackage({
      env: {
        SHAA_ENABLE_PAID_VIDEO_GENERATION: "true",
        SHAA_ENABLE_PAID_VOICE_GENERATION: "true",
      },
    });
    expect(prodPkg.paidVideoGenerationEnabled).toBe(true);
    expect(prodPkg.paidVoiceGenerationEnabled).toBe(true);

    // Independent flags
    const videoOnlyPkg = buildConsolidatedLivePilotPackage({
      env: {
        SHAA_ENABLE_PAID_VIDEO_GENERATION: "true",
        SHAA_ENABLE_PAID_VOICE_GENERATION: "false",
      },
    });
    expect(videoOnlyPkg.paidVideoGenerationEnabled).toBe(true);
    expect(videoOnlyPkg.paidVoiceGenerationEnabled).toBe(false);

    // Reads process.env when options.env is omitted
    const prevVideo = process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION;
    const prevVoice = process.env.SHAA_ENABLE_PAID_VOICE_GENERATION;
    try {
      process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION = "true";
      process.env.SHAA_ENABLE_PAID_VOICE_GENERATION = "true";
      const liveEnvPkg = buildConsolidatedLivePilotPackage();
      expect(liveEnvPkg.paidVideoGenerationEnabled).toBe(true);
      expect(liveEnvPkg.paidVoiceGenerationEnabled).toBe(true);

      delete process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION;
      delete process.env.SHAA_ENABLE_PAID_VOICE_GENERATION;
      const unsetEnvPkg = buildConsolidatedLivePilotPackage();
      expect(unsetEnvPkg.paidVideoGenerationEnabled).toBe(false);
      expect(unsetEnvPkg.paidVoiceGenerationEnabled).toBe(false);
    } finally {
      if (prevVideo === undefined) delete process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION;
      else process.env.SHAA_ENABLE_PAID_VIDEO_GENERATION = prevVideo;
      if (prevVoice === undefined) delete process.env.SHAA_ENABLE_PAID_VOICE_GENERATION;
      else process.env.SHAA_ENABLE_PAID_VOICE_GENERATION = prevVoice;
    }
  });

  it("synchronizes buildSceneVoiceTimeline with runtime allowPaidVoiceGeneration and wires it in production-repository.ts", () => {
    const baseInput = {
      scenes: [buildSampleScene()],
      mascotBible: [],
      npcAssignments: [],
      audioMode: "voice_bible_tts_mix" as const,
    };

    const enabledPlan = buildSceneVoiceTimeline({
      ...baseInput,
      allowPaidVoiceGeneration: true,
    });
    expect(enabledPlan.paidVoiceGenerationEnabled).toBe(true);
    expect(
      enabledPlan.notes.some((n) => n.includes("PAID_VOICE_GENERATION_ENABLED=false"))
    ).toBe(false);

    const disabledPlan = buildSceneVoiceTimeline({
      ...baseInput,
      allowPaidVoiceGeneration: false,
    });
    expect(disabledPlan.paidVoiceGenerationEnabled).toBe(false);
    expect(
      disabledPlan.notes.some((n) => n.includes("PAID_VOICE_GENERATION_ENABLED=false"))
    ).toBe(true);

    // Default omitted value remains strictly fail-closed
    const defaultPlan = buildSceneVoiceTimeline(baseInput);
    expect(defaultPlan.paidVoiceGenerationEnabled).toBe(false);

    // Verify production-repository.ts passes runtime isPaidVoiceGenerationEnabled()
    const repoSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/production/production-repository.ts"),
      "utf8"
    );
    expect(repoSource).toMatch(
      /buildSceneVoiceTimeline\(\{[\s\S]*?allowPaidVoiceGeneration:\s*isPaidVoiceGenerationEnabled\(\)/
    );
  });

  it("keeps compile-time defaults fail-closed and preserves Preview fail-closed behavior", () => {
    expect(PAID_VIDEO_GENERATION_ENABLED).toBe(false);
    expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);
    expect(isPaidVideoGenerationEnabled({})).toBe(false);
    expect(isPaidVoiceGenerationEnabled({})).toBe(false);
    expect(isPaidVideoGenerationEnabled({ SHAA_ENABLE_PAID_VIDEO_GENERATION: "true" })).toBe(true);
    expect(isPaidVoiceGenerationEnabled({ SHAA_ENABLE_PAID_VOICE_GENERATION: "true" })).toBe(true);
  });
});
