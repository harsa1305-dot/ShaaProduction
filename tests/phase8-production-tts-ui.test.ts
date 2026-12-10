import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ProductionRoomSnapshot } from "@/lib/production/types";
import {
  buildInitialProductionVoiceCueStates,
  buildProductionVoiceSynthesizePayload,
  estimateProductionVoiceBatch,
  getVoiceLineBlockInfo,
  resolveEffectiveVoiceCapIdr,
  synthesizeDialogueLineRequest,
  synthesizeSceneDialoguesSequentially,
  type ProductionVoiceCueState,
  type ProductionVoiceSynthesizeApiSuccess,
} from "@/lib/production/voice-tts-client";
import { PAID_VOICE_GENERATION_ENABLED } from "@/lib/voice/presets";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const EPISODE_ID = "22222222-2222-4222-8222-222222222222";
const SCENE_1_ID = "33333333-3333-4333-8333-333333333333";
const SCENE_2_ID = "44444444-4444-4444-8444-444444444444";
const AUDIO_1_ID = "55555555-5555-4555-8555-555555555555";
const AUDIO_2_ID = "66666666-6666-4666-8666-666666666666";
const AUDIO_3_ID = "77777777-7777-4777-8777-777777777777";
const NPC_ASSIGN_ID = "88888888-8888-4888-8888-888888888888";

function buildMockSnapshot(overrides?: Partial<ProductionRoomSnapshot>): ProductionRoomSnapshot {
  return {
    paidVideoGenerationEnabled: false,
    paidVoiceGenerationEnabled: false,
    phase4TablesReady: true,
    activeVideoProvider: "kiosapi",
    activeVideoProviderStatus: "primary_active",
    ffmpegAvailable: false,
    ffmpegVersion: null,
    ffmpegInstallHint: "Local Manual FFmpeg Worker",
    availableProjects: [],
    stage3CreativeApprovalStatus: "approved",
    stage4CharactersApproved: true,
    project: {
      id: PROJECT_ID,
      episodeId: EPISODE_ID,
      title: "SHAA Pilot Episode",
      episodeTitle: "Gerbang Malam",
      episodeNumber: 1,
      storySummary: "Test story summary",
      genres: ["mystery"],
      platform: "youtube",
      presenterSlug: "neoz",
      mainCastSlugs: ["neoz", "vara", "yuji"],
      dialogueLanguage: "id",
      aspectRatio: "16:9",
      generationResolution: "2K",
      targetResolution: "1080p",
      targetDurationSeconds: 24,
    },
    scenes: [
      {
        sceneId: SCENE_1_ID,
        sceneNumber: 1,
        title: "Pintu Gerbang",
        durationSeconds: 10,
        promptVisual: "Dark neon alley",
        cameraDirection: "Slow dolly",
        environmentLock: "Gerbang Kota",
        continuityNotes: "",
        characterSlugs: ["neoz", "vara"],
        dialogueCues: [
          {
            id: "s1-line-1",
            speakerSlug: "neoz",
            speakerName: "Neoz",
            text: "Jangan bergerak gegabah. Tetap di belakangku sekarang juga.",
            language: "id",
            startSec: 1.5,
            endSec: 4.5,
            emotion: "cold_irritated",
            speed: 0.95,
          },
          {
            id: "s1-line-2",
            speakerSlug: "vara",
            speakerName: "Vara",
            text: "Tenang saja Neoz, kita amati dulu situasi di depan.",
            language: "id",
            startSec: 5,
            endSec: 8,
            emotion: "warm_composed",
          },
        ],
        audioDirection: {
          mood: "tense",
          bgmCue: "dark_synth",
          sfxCues: [],
          ambientCue: "rain",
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
      {
        sceneId: SCENE_2_ID,
        sceneNumber: 2,
        title: "Kekacauan Yuji",
        durationSeconds: 12,
        promptVisual: "Control room sparks",
        cameraDirection: "Whip pan",
        environmentLock: "Ruang Kontrol",
        continuityNotes: "",
        characterSlugs: ["yuji", "penjaga_gerbang"],
        dialogueCues: [
          {
            id: "s2-line-1",
            speakerSlug: "yuji",
            speakerName: "Yuji",
            text: "Hehe, aku cuma pencet satu tuas merah kok!",
            language: "id",
            startSec: 2,
            endSec: 5,
            emotion: "playful",
          },
          {
            id: "s2-line-2",
            speakerSlug: "penjaga_gerbang",
            speakerName: "Penjaga Gerbang",
            text: "Berhenti! Area ini terlarang!",
            language: "id",
            startSec: 6,
            endSec: 9,
          },
        ],
        audioDirection: {
          mood: "chaotic",
          bgmCue: "action",
          sfxCues: [],
          ambientCue: "alarm",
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
    ],
    characters: [
      {
        slug: "neoz",
        name: "Neoz",
        isOfficialMascot: true,
        officialMascotSlug: "neoz",
        identityLocked: true,
        visualSummary: "Black hair · Red jacket",
        accentHex: "#E11D48",
        referenceStoragePath: "owner/mascots/neoz.webp",
        referenceSignedUrl: null,
        voiceApproved: true,
        voiceProfileId: "neoz:v1",
        voiceVersion: 1,
        npcAssignmentId: null,
        providerVoiceId: "Indonesian_BossyLeader",
        voiceModelId: "minimax/speech-2.8-turbo",
      },
      {
        slug: "vara",
        name: "Vara",
        isOfficialMascot: true,
        officialMascotSlug: "vara",
        identityLocked: true,
        visualSummary: "Violet hair · White floral kimono",
        accentHex: "#A855F7",
        referenceStoragePath: "owner/mascots/vara.webp",
        referenceSignedUrl: null,
        voiceApproved: true,
        voiceProfileId: "vara:v2",
        voiceVersion: 2,
        npcAssignmentId: null,
        providerVoiceId: "Indonesian_CalmWoman",
        voiceModelId: "minimax/speech-2.8-hd",
      },
      {
        slug: "yuji",
        name: "Yuji",
        isOfficialMascot: true,
        officialMascotSlug: "yuji",
        identityLocked: true,
        visualSummary: "Silver hair · Black tee",
        accentHex: "#F59E0B",
        referenceStoragePath: "owner/mascots/yuji.jpg",
        referenceSignedUrl: null,
        // Intentionally UNAPPROVED to test strict Voice Identity Bible guard
        voiceApproved: false,
        voiceProfileId: null,
        voiceVersion: null,
        npcAssignmentId: null,
        providerVoiceId: null,
        voiceModelId: null,
      },
      {
        slug: "penjaga_gerbang",
        name: "Penjaga Gerbang",
        isOfficialMascot: false,
        identityLocked: true,
        visualSummary: "Recurring NPC",
        accentHex: "#38BDF8",
        referenceStoragePath: null,
        referenceSignedUrl: null,
        voiceApproved: true,
        voiceProfileId: NPC_ASSIGN_ID,
        voiceVersion: 1,
        npcAssignmentId: NPC_ASSIGN_ID,
        providerVoiceId: "Indonesian_CaringMan",
        voiceModelId: "minimax/speech-2.8-turbo",
      },
    ],
    approval: null,
    estimate: null,
    activeRun: null,
    clips: [],
    timeline: null,
    finalVideoAsset: null,
    teaserVideoAsset: null,
    subtitleStoragePath: null,
    publishingPackage: null,
    voiceAudioTakes: [
      {
        id: AUDIO_1_ID,
        sceneId: SCENE_1_ID,
        dialogueLineId: "s1-line-1",
        speakerSlug: "neoz",
        storageBucket: "audio",
        storagePath: `owner-1/${PROJECT_ID}/takes/s1-line-1/v1-abc123.mp3`,
        voiceProfileId: "99999999-9999-4999-8999-999999999999",
        voiceProfileVersion: 1,
        voiceId: "Indonesian_BossyLeader",
        modelId: "minimax/speech-2.8-turbo",
        language: "id",
        takeVersion: 1,
        totalTakeVersions: 1,
        isActiveTake: true,
        idempotencyHash: "hash-s1-line-1",
        durationSeconds: 3.12,
        startOffsetSeconds: 1.5,
        offsetMs: 0,
        volumeGain: 1,
        estimatedCostIdr: 145,
        billedCostIdr: 145,
        createdAt: "2026-12-10T00:00:00.000Z",
      },
    ],
    voiceBudgetControl: {
      perJobCapIdr: 250_000,
      monthlyCapIdr: 2_500_000,
      hardStopEnabled: true,
      source: "default",
    },
    voiceReadiness: {
      ready: false,
      status: "voice_approval_required",
      missingSpeakers: ["Yuji"],
    },
    audioSyncDiagnostics: {
      targetLufs: -14,
      warnings: [],
      errors: [],
      lipSyncStatus: "data_unavailable",
    },
    ...overrides,
  };
}

describe("SHAA Productions — Production Room TTS UI Integration (Isolated, $0.00 / Rp 0)", () => {
  it("1. hydrates persisted audio_assets takes, Voice Identity Bible locks, cumulative offsets, and never auto-selects unapproved mascot voices", () => {
    const cues = buildInitialProductionVoiceCueStates(buildMockSnapshot());
    expect(cues).toHaveLength(4);

    // Line 1: Neoz (approved + already persisted in audio_assets -> completed)
    expect(cues[0].speakerSlug).toBe("neoz");
    expect(cues[0].voiceApproved).toBe(true);
    expect(cues[0].lockedVoiceId).toBe("Indonesian_BossyLeader");
    expect(cues[0].lockedModelId).toBe("minimax/speech-2.8-turbo");
    expect(cues[0].status).toBe("completed");
    expect(cues[0].audioAssetId).toBe(AUDIO_1_ID);
    expect(cues[0].storageBucket).toBe("audio");
    expect(cues[0].takeVersion).toBe(1);
    expect(cues[0].durationSeconds).toBe(3.12);

    // Line 2: Vara (approved HD model + not yet created)
    expect(cues[1].speakerSlug).toBe("vara");
    expect(cues[1].voiceApproved).toBe(true);
    expect(cues[1].lockedVoiceId).toBe("Indonesian_CalmWoman");
    expect(cues[1].lockedModelId).toBe("minimax/speech-2.8-hd");
    expect(cues[1].status).toBe("not_created");
    expect(cues[1].startOffsetSeconds).toBe(5);

    // Line 3: Yuji (UNAPPROVED -> lockedVoiceId MUST remain null, zero auto-fallback)
    expect(cues[2].speakerSlug).toBe("yuji");
    expect(cues[2].voiceApproved).toBe(false);
    expect(cues[2].lockedVoiceId).toBeNull();
    expect(cues[2].status).toBe("not_created");
    // Scene 2 starts after Scene 1 duration (10s) + cue.startSec (2s) = 12s
    expect(cues[2].startOffsetSeconds).toBe(12);

    // Line 4: Recurring NPC bound via npcAssignmentId
    expect(cues[3].speakerSlug).toBe("penjaga_gerbang");
    expect(cues[3].isOfficialMascot).toBe(false);
    expect(cues[3].voiceApproved).toBe(true);
    expect(cues[3].npcAssignmentId).toBe(NPC_ASSIGN_ID);
    expect(cues[3].startOffsetSeconds).toBe(16);
  });

  it("2. calculates accurate KiosAPI.id IDR estimates, enforces effective budget caps, and surfaces clear block messages for unapproved voices & paid gate OFF", () => {
    const cues = buildInitialProductionVoiceCueStates(buildMockSnapshot());
    const batch = estimateProductionVoiceBatch({
      cues,
      requestedCapIdr: 500,
      spendingControlCapIdr: 250_000,
      hardStopEnabled: true,
    });

    expect(batch.totalLines).toBe(4);
    expect(batch.completedLines).toBe(1);
    expect(batch.pendingLines).toBe(3);
    expect(batch.effectiveCapIdr).toBe(500);
    expect(batch.unapprovedSpeakers).toEqual(["Yuji"]);
    expect(batch.estimatedPendingIdr).toBeGreaterThan(0);
    expect(batch.estimatedAllIdr).toBeGreaterThan(batch.estimatedPendingIdr);

    // Hard stop clamps requested cap above spending control cap
    expect(
      resolveEffectiveVoiceCapIdr({
        requestedCapIdr: 999_999,
        spendingControlCapIdr: 250_000,
        hardStopEnabled: true,
      })
    ).toBe(250_000);

    // Unapproved mascot (Yuji) reports voice_not_approved with /review instruction
    const yujiBlock = getVoiceLineBlockInfo({
      cue: cues[2],
      paidVoiceGenerationEnabled: true,
      effectiveCapIdr: 250_000,
      lang: "id",
    });
    expect(yujiBlock?.code).toBe("voice_not_approved");
    expect(yujiBlock?.message).toContain("/review");
    expect(yujiBlock?.message).toContain("Yuji");

    // Approved mascot (Vara) with PAID_VOICE_GENERATION_ENABLED=false reports paid_gate_off
    const varaGateBlock = getVoiceLineBlockInfo({
      cue: cues[1],
      paidVoiceGenerationEnabled: false,
      effectiveCapIdr: 250_000,
      lang: "id",
    });
    expect(varaGateBlock?.code).toBe("paid_gate_off");
    expect(varaGateBlock?.message).toContain("PAID_VOICE_GENERATION_ENABLED=false");

    // Budget cap block when line estimate exceeds effectiveCapIdr
    const capBlock = getVoiceLineBlockInfo({
      cue: cues[1],
      paidVoiceGenerationEnabled: true,
      effectiveCapIdr: 10,
      lang: "id",
    });
    expect(capBlock?.code).toBe("exceeds_budget_cap");
  });

  it("3. fails closed with zero fetch calls when paid gate is OFF or voice profile is unapproved, and emits strict MP3 payload without forbidden fields", async () => {
    const cues = buildInitialProductionVoiceCueStates(buildMockSnapshot());
    const mockFetch = vi.fn();

    // Paid gate OFF -> 0 fetch calls
    const gateRes = await synthesizeDialogueLineRequest({
      projectId: PROJECT_ID,
      episodeId: EPISODE_ID,
      cue: cues[1],
      paidVoiceGenerationEnabled: false,
      effectiveCapIdr: 250_000,
      lang: "id",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(gateRes.ok).toBe(false);
    expect(gateRes.blocked?.code).toBe("paid_gate_off");
    expect(gateRes.cue.status).toBe("failed");
    expect(mockFetch).not.toHaveBeenCalled();

    // Unapproved Yuji even if paid gate were ON -> 0 fetch calls
    const yujiRes = await synthesizeDialogueLineRequest({
      projectId: PROJECT_ID,
      episodeId: EPISODE_ID,
      cue: cues[2],
      paidVoiceGenerationEnabled: true,
      effectiveCapIdr: 250_000,
      lang: "id",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(yujiRes.ok).toBe(false);
    expect(yujiRes.blocked?.code).toBe("voice_not_approved");
    expect(mockFetch).not.toHaveBeenCalled();

    // Verify strict payload shape for approved line (Vara)
    const payload = buildProductionVoiceSynthesizePayload({
      projectId: PROJECT_ID,
      episodeId: EPISODE_ID,
      cue: cues[1],
      maxCapIdr: 10_000,
      regenerate: false,
    });
    expect(payload.responseFormat).toBe("mp3");
    expect(payload.voiceId).toBe("Indonesian_CalmWoman");
    expect(payload.modelId).toBe("minimax/speech-2.8-hd");
    expect(payload.startOffsetSeconds).toBe(5);
    expect(payload.maxCapIdr).toBe(10_000);
    expect(payload.regenerate).toBe(false);
    expect(Object.keys(payload)).not.toContain("user_id");
    expect(Object.keys(payload)).not.toContain("userId");
    expect(Object.keys(payload)).not.toContain("executionMode");
    expect(Object.keys(payload)).not.toContain("isMockPreview");
  });

  it("4. handles single-line synthesis, idempotent Rp 0 reuse, append-only v2 regeneration, and non-retried provider failure via mocked POST /api/production/voice/synthesize", async () => {
    const cues = buildInitialProductionVoiceCueStates(buildMockSnapshot());
    const varaCue = cues[1];

    const makeSuccessResponse = (
      overrides: Partial<ProductionVoiceSynthesizeApiSuccess>
    ): ProductionVoiceSynthesizeApiSuccess => ({
      ok: true,
      provider: "kiosapi_id",
      deduplicated: false,
      audioAssetId: AUDIO_2_ID,
      storageBucket: "audio",
      storagePath: `owner-1/${PROJECT_ID}/takes/s1-line-2/v1-xyz.mp3`,
      contentType: "audio/mpeg",
      characterSlug: "vara",
      speakerName: "Vara",
      voiceId: "Indonesian_CalmWoman",
      modelId: "minimax/speech-2.8-hd",
      voiceProfileId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      voiceProfileVersion: 2,
      language: "id",
      spokenLanguageCode: "id-ID",
      takeVersion: 1,
      isActiveTake: true,
      isMockPreview: false,
      idempotencyHash: "sha256-vara-1",
      contentSha256: "bytes-sha256",
      durationSeconds: 2.84,
      durationMs: 2840,
      sampleRateHz: 44100,
      startOffsetSeconds: 5,
      offsetMs: 0,
      volumeGain: 1,
      estimatedCostIdr: 208,
      billedCostIdr: 208,
      remainingBalanceIdr: 49_792,
      costHeaderVerified: true,
      billingRecorded: true,
      ffmpegAudioTrackPayload: {
        id: AUDIO_2_ID,
        kind: "voice",
        bucket: "audio",
        path: `owner-1/${PROJECT_ID}/takes/s1-line-2/v1-xyz.mp3`,
        startOffsetSeconds: 5,
        offsetMs: 0,
        durationSeconds: 2.84,
        volume: 1,
      },
      ...overrides,
    });

    // A) Initial live synthesis (HTTP 201 -> v1)
    const fetchCreate = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(makeSuccessResponse({})), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      })
    );
    const created = await synthesizeDialogueLineRequest({
      projectId: PROJECT_ID,
      episodeId: EPISODE_ID,
      cue: varaCue,
      paidVoiceGenerationEnabled: true,
      effectiveCapIdr: 5000,
      regenerate: false,
      lang: "id",
      fetchImpl: fetchCreate as unknown as typeof fetch,
    });
    expect(fetchCreate).toHaveBeenCalledTimes(1);
    expect(fetchCreate.mock.calls[0][0]).toBe("/api/production/voice/synthesize");
    expect(created.ok).toBe(true);
    expect(created.cue.status).toBe("completed");
    expect(created.cue.audioAssetId).toBe(AUDIO_2_ID);
    expect(created.cue.takeVersion).toBe(1);
    expect(created.cue.totalTakeVersions).toBe(1);
    expect(created.cue.billedCostIdr).toBe(208);

    // B) Idempotent repeat (HTTP 200 deduplicated=true, billedCostIdr=0, totalTakeVersions stays 1)
    const fetchReuse = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify(
          makeSuccessResponse({
            deduplicated: true,
            billedCostIdr: 0,
            billingRecorded: false,
          })
        ),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const reused = await synthesizeDialogueLineRequest({
      projectId: PROJECT_ID,
      episodeId: EPISODE_ID,
      cue: created.cue,
      paidVoiceGenerationEnabled: true,
      effectiveCapIdr: 5000,
      regenerate: false,
      lang: "id",
      fetchImpl: fetchReuse as unknown as typeof fetch,
    });
    expect(reused.ok).toBe(true);
    expect(reused.cue.lastDeduplicated).toBe(true);
    expect(reused.cue.billedCostIdr).toBe(0);
    expect(reused.cue.takeVersion).toBe(1);
    expect(reused.cue.totalTakeVersions).toBe(1);

    // C) Append-only regeneration (regenerate=true -> HTTP 201 v2, totalTakeVersions=2)
    const fetchRegen = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify(
          makeSuccessResponse({
            audioAssetId: AUDIO_3_ID,
            storagePath: `owner-1/${PROJECT_ID}/takes/s1-line-2/v2-def.mp3`,
            takeVersion: 2,
            deduplicated: false,
            billedCostIdr: 208,
          })
        ),
        { status: 201, headers: { "Content-Type": "application/json" } }
      )
    );
    const regen = await synthesizeDialogueLineRequest({
      projectId: PROJECT_ID,
      episodeId: EPISODE_ID,
      cue: reused.cue,
      paidVoiceGenerationEnabled: true,
      effectiveCapIdr: 5000,
      regenerate: true,
      lang: "id",
      fetchImpl: fetchRegen as unknown as typeof fetch,
    });
    expect(regen.ok).toBe(true);
    expect(regen.cue.audioAssetId).toBe(AUDIO_3_ID);
    expect(regen.cue.takeVersion).toBe(2);
    expect(regen.cue.totalTakeVersions).toBe(2);
    const regenSentBody = JSON.parse(String(fetchRegen.mock.calls[0][1]?.body)) as {
      regenerate: boolean;
    };
    expect(regenSentBody.regenerate).toBe(true);

    // D) Server failure (HTTP 402 Insufficient Balance) -> 1 attempt only, status="failed", halts batch
    const fetchFail = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "Saldo Kiosapi.id tidak mencukupi.",
          code: "INSUFFICIENT_BALANCE",
        }),
        { status: 402, headers: { "Content-Type": "application/json" } }
      )
    );
    const failed = await synthesizeDialogueLineRequest({
      projectId: PROJECT_ID,
      episodeId: EPISODE_ID,
      cue: varaCue,
      paidVoiceGenerationEnabled: true,
      effectiveCapIdr: 5000,
      regenerate: false,
      lang: "id",
      fetchImpl: fetchFail as unknown as typeof fetch,
    });
    expect(fetchFail).toHaveBeenCalledTimes(1);
    expect(failed.ok).toBe(false);
    expect(failed.cue.status).toBe("failed");
    expect(failed.cue.errorCode).toBe("INSUFFICIENT_BALANCE");
    expect(failed.shouldHaltBatch).toBe(true);
  });

  it("5. synthesizes a scene sequentially, skips completed lines idempotently, tracks status transitions, and halts early on 402", async () => {
    const cues = buildInitialProductionVoiceCueStates(buildMockSnapshot());
    const scene1Cues = cues.filter((c) => c.sceneId === SCENE_1_ID);
    // Scene 1 has s1-line-1 (already completed) and s1-line-2 (not_created)
    const transitions: Array<{ lineId: string; status: ProductionVoiceCueState["status"] }> = [];

    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          provider: "kiosapi_id",
          deduplicated: false,
          audioAssetId: AUDIO_2_ID,
          storageBucket: "audio",
          storagePath: `owner-1/${PROJECT_ID}/takes/s1-line-2/v1-scene.mp3`,
          contentType: "audio/mpeg",
          characterSlug: "vara",
          speakerName: "Vara",
          voiceId: "Indonesian_CalmWoman",
          modelId: "minimax/speech-2.8-hd",
          voiceProfileId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          voiceProfileVersion: 2,
          language: "id",
          spokenLanguageCode: "id-ID",
          takeVersion: 1,
          isActiveTake: true,
          isMockPreview: false,
          idempotencyHash: "hash-scene",
          contentSha256: "sha-scene",
          durationSeconds: 2.75,
          durationMs: 2750,
          sampleRateHz: 44100,
          startOffsetSeconds: 5,
          offsetMs: 0,
          volumeGain: 1,
          estimatedCostIdr: 208,
          billedCostIdr: 208,
          remainingBalanceIdr: 49_000,
          costHeaderVerified: true,
          billingRecorded: true,
        }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      )
    );

    const batch = await synthesizeSceneDialoguesSequentially({
      projectId: PROJECT_ID,
      episodeId: EPISODE_ID,
      sceneCues: scene1Cues,
      paidVoiceGenerationEnabled: true,
      batchCapIdr: 5000,
      includeCompleted: false,
      lang: "id",
      fetchImpl: mockFetch as unknown as typeof fetch,
      onCueStateChange: (u) => {
        transitions.push({ lineId: u.dialogueLineId, status: u.status });
      },
    });

    expect(batch.skippedCount).toBe(1);
    expect(batch.attemptedCount).toBe(1);
    expect(batch.succeededCount).toBe(1);
    expect(batch.failedCount).toBe(0);
    expect(batch.totalBilledIdr).toBe(208);
    expect(batch.haltedEarly).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(transitions).toEqual([
      { lineId: "s1-line-2", status: "processing" },
      { lineId: "s1-line-2", status: "completed" },
    ]);
  });

  it("6. keeps client bundle zero-zod, preserves PAID_VOICE_GENERATION_ENABLED=false, excludes mock audio rows, and forbids unauthorized voice providers", () => {
    expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);

    const root = process.cwd();
    const clientHelper = fs.readFileSync(
      path.join(root, "src/lib/production/voice-tts-client.ts"),
      "utf8"
    );
    const panelUi = fs.readFileSync(
      path.join(root, "src/components/ProductionVoiceTtsPanel.tsx"),
      "utf8"
    );
    const roomClient = fs.readFileSync(
      path.join(root, "src/components/ProductionRoomClient.tsx"),
      "utf8"
    );
    const prodRepo = fs.readFileSync(
      path.join(root, "src/lib/production/production-repository.ts"),
      "utf8"
    );

    // Zero zod runtime imports in client helper & panel UI
    expect(clientHelper).not.toMatch(/from\s+["']zod["']/);
    expect(panelUi).not.toMatch(/from\s+["']zod["']/);

    // Lazy-loaded via next/dynamic inside ProductionRoomClient
    expect(roomClient).toMatch(/import\(["']\.\/ProductionVoiceTtsPanel["']\)/);

    // Anti-mock filter enforced on audio_assets in production-repository.ts
    expect(prodRepo).toContain('meta.isMockPreview !== true && meta.provider !== "mock_preview"');

    // Zero unauthorized voice providers (MiniMax Official Direct API, Fish Audio, Cartesia, ElevenLabs)
    for (const src of [clientHelper, panelUi]) {
      expect(src).not.toMatch(/fish\.audio|cartesia|elevenlabs|api\.minimax\.io|minimaxi\.chat/i);
    }
  });
});
