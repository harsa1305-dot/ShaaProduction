import { describe, expect, it, vi } from "vitest";
import { KiosApiIdAdapter } from "@/lib/providers/kiosapi-id";
import {
  buildDefaultProductionTimeline,
  syncTimelineToActualAudioDurations,
} from "@/lib/production/timeline-service";
import {
  assertVoiceBudgetCap,
  BILINGUAL_AUDITION_SCRIPTS,
  buildInitialMascotVoiceBible,
  checkBilingualVoiceConsistency,
  computeVoiceSynthesisIdempotencyKey,
  estimateVoiceBatchWithCapIdr,
  executeVoiceAudition,
  extractVisemesFromLocalizedAudioBytes,
  getAuditionScriptForCharacter,
  InMemoryAudioTakeStore,
  mapExpressiveCueToProviderAndMix,
  PAID_VOICE_GENERATION_ENABLED,
  probeAudioDurationFromBytes,
  probeMp3AudioBytes,
  probeWavAudioBytes,
  synthesizeOrReuseAudioTake,
  validateMascotVoiceApproval,
  type VoiceIdentityBibleEntry,
} from "@/lib/voice";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";

/**
 * Generates a real 16-bit mono PCM WAV buffer with alternating speech-like energy
 * bursts and silences plus an optional extra `LIST` subchunk before `data` (non-44-byte header).
 */
function buildTestSpeechLikeWav(options: {
  durationMs: number;
  sampleRateHz?: number;
  includeExtraChunk?: boolean;
}): Uint8Array {
  const sampleRateHz = options.sampleRateHz ?? 16000;
  const totalSamples = Math.round((sampleRateHz * options.durationMs) / 1000);
  const dataBytes = totalSamples * 2;
  const extraChunk = options.includeExtraChunk ? 16 : 0; // "LIST" + size(8) + 8 bytes payload
  const totalSize = 12 + 24 + extraChunk + 8 + dataBytes;
  const buf = new ArrayBuffer(totalSize);
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) bytes[off + i] = s.charCodeAt(i);
  };

  writeStr(0, "RIFF");
  view.setUint32(4, totalSize - 8, true);
  writeStr(8, "WAVE");

  let off = 12;
  writeStr(off, "fmt ");
  view.setUint32(off + 4, 16, true);
  view.setUint16(off + 8, 1, true); // PCM
  view.setUint16(off + 10, 1, true); // mono
  view.setUint32(off + 12, sampleRateHz, true);
  view.setUint32(off + 16, sampleRateHz * 2, true);
  view.setUint16(off + 20, 2, true);
  view.setUint16(off + 22, 16, true);
  off += 24;

  if (options.includeExtraChunk) {
    writeStr(off, "LIST");
    view.setUint32(off + 4, 8, true);
    writeStr(off + 8, "INFOtest");
    off += 16;
  }

  writeStr(off, "data");
  view.setUint32(off + 4, dataBytes, true);
  off += 8;

  for (let i = 0; i < totalSamples; i += 1) {
    const t = i / sampleRateHz;
    // Alternate silence (0..0.1s), vowel-like low-ZCR burst (0.1..0.35s), fricative-like high-ZCR burst (0.35..0.55s)
    const phase = t % 0.6;
    let sample = 0;
    if (phase >= 0.1 && phase < 0.35) {
      sample = Math.sin(2 * Math.PI * 220 * t) * 0.55;
    } else if (phase >= 0.35 && phase < 0.55) {
      sample = Math.sin(2 * Math.PI * 3400 * t) * 0.25;
    }
    view.setInt16(off + i * 2, Math.max(-32768, Math.min(32767, Math.round(sample * 32767))), true);
  }

  return bytes;
}

/**
 * Generates minimal valid MPEG-1 Layer III CBR 128kbps @ 44100Hz frames (417 bytes/frame, ~26.122ms/frame).
 */
function buildTestMp3Frames(frameCount: number): Uint8Array {
  const frameLen = 417; // floor((1152/8 * 128000) / 44100)
  const out = new Uint8Array(frameCount * frameLen);
  for (let f = 0; f < frameCount; f += 1) {
    const base = f * frameLen;
    out[base] = 0xff;
    out[base + 1] = 0xfb; // MPEG1 Layer III, no CRC
    out[base + 2] = 0x90; // 128kbps (index 9), 44100Hz (index 0), no padding
    out[base + 3] = 0xc4; // mono
  }
  return out;
}

describe("Phase 5 — Voice Identity & Audio Engine (Mock-Only, $0.00 / Rp 0)", () => {
  it("5.1–5.2 provides paired id-ID and en-US audition scripts honoring owner personality directives & bilingual voice consistency", () => {
    expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);

    for (const slug of ["neoz", "vara", "yuji"] as const) {
      const idScript = getAuditionScriptForCharacter(slug, "character_script", "id");
      const enScript = getAuditionScriptForCharacter(slug, "character_script", "en");
      expect(idScript.length).toBeGreaterThan(80);
      expect(enScript.length).toBeGreaterThan(80);
      expect(idScript).not.toBe(enScript);
    }

    // No romantic framing between Neoz & Vara in bilingual scripts
    const varaEn = BILINGUAL_AUDITION_SCRIPTS.en.vara.text.toLowerCase();
    expect(varaEn).not.toMatch(/love|romance|boyfriend|date|kiss/);

    const consistency = checkBilingualVoiceConsistency({
      characterSlug: "neoz",
      voiceId: "Indonesian_BossyLeader",
    });
    expect(consistency.sameVoiceAcrossLanguages).toBe(true);
    expect(consistency.silentlySubstituted).toBe(false);
    expect(consistency.enSupported).toBe("audition_required");
    expect(consistency.disclosure).toContain("Indonesian_BossyLeader");
  });

  it("5.3 enforces distinct Voice IDs across Neoz, Vara, and Yuji at approval validation boundary", () => {
    const existingBible: VoiceIdentityBibleEntry[] = buildInitialMascotVoiceBible().map(
      (entry) =>
        entry.characterSlug === "neoz"
          ? {
              ...entry,
              approvedVoiceId: "Indonesian_BossyLeader",
              approvedStatus: "approved",
              isLocked: true,
              approvedAt: "2026-12-10T00:00:00.000Z",
            }
          : entry
    );

    expect(() =>
      validateMascotVoiceApproval({
        ownerId: OWNER_ID,
        targetMascot: "yuji",
        auditionProvider: "kiosapi_id",
        candidateVoiceId: "Indonesian_BossyLeader",
        candidateModelId: "minimax/speech-2.8-turbo",
        isMockSample: false,
        storageBucket: "audio",
        storagePath: `${OWNER_ID}/auditions/yuji/sample.mp3`,
        storageFileVerified: true,
        audioAccessedServerVerified: true,
        playbackCompletedServerVerified: true,
        completedPlaybackSessionVerified: true,
        ownerExplicitlyApproved: true,
        existingBible,
      })
    ).toThrow(/already locked to Neoz/i);

    // Distinct preset succeeds cleanly
    const ok = validateMascotVoiceApproval({
      ownerId: OWNER_ID,
      targetMascot: "yuji",
      auditionProvider: "kiosapi_id",
      candidateVoiceId: "Indonesian_DeterminedBoy",
      candidateModelId: "minimax/speech-2.8-turbo",
      isMockSample: false,
      storageBucket: "audio",
      storagePath: `${OWNER_ID}/auditions/yuji/sample.mp3`,
      storageFileVerified: true,
      audioAccessedServerVerified: true,
      playbackCompletedServerVerified: true,
      completedPlaybackSessionVerified: true,
      ownerExplicitlyApproved: true,
      existingBible,
    });
    expect(ok.approved).toBe(true);
    expect(ok.voiceId).toBe("Indonesian_DeterminedBoy");
  });

  it("5.4 maps expressive dialogue cues safely to Kiosapi.id speed [0.25..4.0] without inventing unsupported API fields", () => {
    const mapped = mapExpressiveCueToProviderAndMix({
      emotion: "mischievous",
      speed: 9.9, // out of range -> must clamp to 4.0
      pauseBeforeMs: 50,
      pauseAfterMs: 220,
      interruptionMode: "overlap_interrupt",
    });

    expect(Object.keys(mapped.providerPayload)).toEqual(["speed"]);
    expect(mapped.providerPayload.speed).toBe(4.0);
    expect(mapped.postProcessMix.interruptionMode).toBe("overlap_interrupt");
    expect(mapped.postProcessMix.overlapLeadMs).toBe(250);
    expect(mapped.postProcessMix.pauseBeforeMs).toBe(50);

    const lowClamp = mapExpressiveCueToProviderAndMix({ speed: 0.05 });
    expect(lowClamp.providerPayload.speed).toBe(0.25);

    const defaultEmotion = mapExpressiveCueToProviderAndMix({ emotion: "cold" });
    expect(defaultEmotion.providerPayload.speed).toBe(0.92);
    expect(defaultEmotion.postProcessMix.interruptionMode).toBe("none");
  });

  it("5.5 probes exact binary duration from WAV (including extra RIFF subchunks) & MP3 frames and syncs timeline voice + subtitles", () => {
    const wavBytes = buildTestSpeechLikeWav({ durationMs: 1800, includeExtraChunk: true });
    const wavProbe = probeWavAudioBytes(wavBytes);
    expect(wavProbe.valid).toBe(true);
    expect(wavProbe.durationMs).toBe(1800);
    expect(wavProbe.durationSeconds).toBe(1.8);

    const mp3Bytes = buildTestMp3Frames(40); // ~1044.9ms
    const mp3Probe = probeMp3AudioBytes(mp3Bytes);
    expect(mp3Probe.valid).toBe(true);
    expect(mp3Probe.frameCount).toBe(40);
    expect(mp3Probe.durationMs).toBeGreaterThan(1000);
    expect(mp3Probe.durationMs).toBeLessThan(1100);

    const genericProbe = probeAudioDurationFromBytes(wavBytes, "audio/wav");
    expect(genericProbe.probed).toBe(true);
    expect(genericProbe.durationMs).toBe(1800);

    // Sync timeline to measured actual audio durations with natural overlap interruption
    const draft = buildDefaultProductionTimeline({
      ownerId: OWNER_ID,
      productionRunId: "run-1",
      projectId: PROJECT_ID,
      clips: [
        {
          clipOrder: 1,
          sceneTitle: "Alley Banter",
          durationSeconds: 8,
          dialogueCues: [
            {
              id: "cue-neoz",
              speakerSlug: "neoz",
              speakerName: "Neoz",
              text: "Jangan sentuh tuas itu.",
              language: "id",
              startSec: 0,
              endSec: 2,
              interruptionMode: "none",
              pauseAfterMs: 100,
            },
            {
              id: "cue-yuji",
              speakerSlug: "yuji",
              speakerName: "Yuji",
              text: "Ups, sudah kepencet!",
              language: "id",
              startSec: 2.2,
              endSec: 4,
              interruptionMode: "overlap_interrupt",
            },
          ],
          audioDirection: {
            mood: "playful",
            bgmCue: "light_tension",
            sfxCues: [],
            ambientCue: "",
            targetLufs: -14,
            nativeAudioEnabled: false,
          },
        },
      ],
    });

    const synced = syncTimelineToActualAudioDurations(draft, {
      "voice-1-cue-neoz": {
        actualDurationMs: 2600,
        lipSyncStatus: "audio_derived_ready",
        visemeCount: 14,
      },
      "voice-1-cue-yuji": {
        actualDurationMs: 1450,
        lipSyncStatus: "audio_derived_ready",
        visemeCount: 9,
      },
    });

    const voiceTrack = synced.timeline.tracks.find((t) => t.kind === "voice")!;
    const subTrack = synced.timeline.tracks.find((t) => t.kind === "subtitle")!;

    expect(voiceTrack.items[0]!.durationMs).toBe(2600);
    expect(voiceTrack.items[0]!.lipSyncStatus).toBe("audio_derived_ready");
    // Yuji interrupts Neoz by overlapping 250ms before Neoz finishes (2600 + 100 - 250 = 2450)
    expect(voiceTrack.items[1]!.startMs).toBe(2450);
    expect(voiceTrack.items[1]!.durationMs).toBe(1450);

    // Linked subtitle items match exact synced voice timings
    expect(subTrack.items[0]!.durationMs).toBe(2600);
    expect(subTrack.items[1]!.startMs).toBe(2450);
    expect(subTrack.items[1]!.durationMs).toBe(1450);
  });

  it("5.6 extracts acoustic visemes strictly from final localized PCM WAV bytes and rejects script/reference/mock/MP3 fabrication", () => {
    const wavBytes = buildTestSpeechLikeWav({ durationMs: 1200 });

    // Valid final localized WAV -> audio_derived_ready with real acoustic intervals
    const ok = extractVisemesFromLocalizedAudioBytes({
      sourceType: "final_localized_audio",
      audioAssetId: "audio-asset-1",
      audioLanguage: "id-ID",
      targetLanguage: "id-ID",
      isMockPreview: false,
      bytes: wavBytes,
      contentType: "audio/wav",
    });
    expect(ok.status).toBe("audio_derived_ready");
    expect(ok.derivedFromOriginalScript).toBe(false);
    expect(ok.derivedFromReferenceSample).toBe(false);
    expect(ok.extractionMethod).toBe("pcm_acoustic_envelope_zcr");
    expect(ok.visemeTimestamps.length).toBeGreaterThan(2);
    expect(ok.visemeTimestamps.some((v) => v.viseme !== "SIL")).toBe(true);

    // Rejects original_script & voice_reference_sample
    for (const badSource of ["original_script", "voice_reference_sample"] as const) {
      const rejected = extractVisemesFromLocalizedAudioBytes({
        sourceType: badSource,
        audioAssetId: "audio-asset-1",
        audioLanguage: "id-ID",
        targetLanguage: "id-ID",
        isMockPreview: false,
        bytes: wavBytes,
        contentType: "audio/wav",
      });
      expect(rejected.status).toBe("data_unavailable");
      expect(rejected.visemeTimestamps).toEqual([]);
    }

    // Rejects language mismatch
    const langMismatch = extractVisemesFromLocalizedAudioBytes({
      sourceType: "final_localized_audio",
      audioAssetId: "audio-asset-1",
      audioLanguage: "en-US",
      targetLanguage: "id-ID",
      isMockPreview: false,
      bytes: wavBytes,
      contentType: "audio/wav",
    });
    expect(langMismatch.status).toBe("data_unavailable");

    // Mock preview & compressed MP3 honestly report data_unavailable (never fabricated!)
    const mockRes = extractVisemesFromLocalizedAudioBytes({
      sourceType: "final_localized_audio",
      audioAssetId: "audio-asset-mock",
      audioLanguage: "id-ID",
      targetLanguage: "id-ID",
      isMockPreview: true,
      bytes: wavBytes,
      contentType: "audio/wav",
    });
    expect(mockRes.status).toBe("data_unavailable");

    const mp3Res = extractVisemesFromLocalizedAudioBytes({
      sourceType: "final_localized_audio",
      audioAssetId: "audio-asset-mp3",
      audioLanguage: "id-ID",
      targetLanguage: "id-ID",
      isMockPreview: false,
      bytes: buildTestMp3Frames(20),
      contentType: "audio/mpeg",
    });
    expect(mp3Res.status).toBe("data_unavailable");
    expect(mp3Res.extractionMethod).toBe("unavailable_compressed_format");
    expect(mp3Res.measuredDurationMs).toBeGreaterThan(400);
  });

  it("5.7 preserves append-only take versioning, deterministic idempotency reuse (Rp 0), zero duplicate charges, and hard paid block", async () => {
    const store = new InMemoryAudioTakeStore();
    const synthSpy = vi.fn(async () => ({
      model: "minimax/speech-2.8-turbo" as const,
      voice: "Indonesian_BossyLeader" as const,
      contentType: "audio/wav",
      bytes: buildTestSpeechLikeWav({ durationMs: 1500 }),
      byteLength: 48044,
      inputChars: 36,
      actualCostIdr: 90,
      remainingBalanceIdr: 49910,
      estimatedCostIdr: 90,
      durationMs: 120,
    }));

    const key1 = computeVoiceSynthesisIdempotencyKey({
      userId: OWNER_ID,
      scopeId: PROJECT_ID,
      cueId: "cue-1",
      voiceId: "Indonesian_BossyLeader",
      modelId: "minimax/speech-2.8-turbo",
      language: "id-ID",
      text: "Jangan  bergerak   gegabah.",
      speed: 1.0,
      responseFormat: "wav",
    });
    const key2 = computeVoiceSynthesisIdempotencyKey({
      userId: OWNER_ID,
      scopeId: PROJECT_ID,
      cueId: "cue-1",
      voiceId: "Indonesian_BossyLeader",
      modelId: "minimax/speech-2.8-turbo",
      language: "id",
      text: "Jangan bergerak gegabah.",
      speed: 1.0,
      responseFormat: "wav",
    });
    expect(key1).toBe(key2);

    // Default PAID_VOICE_GENERATION_ENABLED=false hard blocks live_paid
    await expect(
      synthesizeOrReuseAudioTake(
        {
          userId: OWNER_ID,
          projectId: PROJECT_ID,
          dialogueLineId: "cue-1",
          characterSlug: "neoz",
          voiceId: "Indonesian_BossyLeader",
          modelId: "minimax/speech-2.8-turbo",
          text: "Jangan bergerak gegabah.",
          executionMode: "live_paid",
        },
        { store, kiosApiIdAdapter: { synthesizeSpeech: synthSpy } as unknown as KiosApiIdAdapter }
      )
    ).rejects.toThrow(/PAID_VOICE_GENERATION_ENABLED=false/i);
    expect(synthSpy).not.toHaveBeenCalled();

    // First live call (only with explicit test override) synthesizes v1 & records billing 1x
    const first = await synthesizeOrReuseAudioTake(
      {
        userId: OWNER_ID,
        projectId: PROJECT_ID,
        dialogueLineId: "cue-1",
        characterSlug: "neoz",
        voiceId: "Indonesian_BossyLeader",
        modelId: "minimax/speech-2.8-turbo",
        text: "Jangan bergerak gegabah.",
        executionMode: "live_paid",
        responseFormat: "wav",
        maxCapIdr: 500,
      },
      {
        store,
        kiosApiIdAdapter: { synthesizeSpeech: synthSpy } as unknown as KiosApiIdAdapter,
        allowLivePaidOverride: true,
      }
    );
    expect(first.deduplicated).toBe(false);
    expect(first.take.takeVersion).toBe(1);
    expect(first.take.durationMs).toBe(1500);
    expect(first.take.lipSync.status).toBe("audio_derived_ready");
    expect(first.billedCostIdr).toBe(90);
    expect(synthSpy).toHaveBeenCalledTimes(1);
    expect(store.getBillingCount()).toBe(1);

    // Identical retry / double-click reuses v1 at Rp 0 with ZERO duplicate TTS or billing calls
    const retry = await synthesizeOrReuseAudioTake(
      {
        userId: OWNER_ID,
        projectId: PROJECT_ID,
        dialogueLineId: "cue-1",
        characterSlug: "neoz",
        voiceId: "Indonesian_BossyLeader",
        modelId: "minimax/speech-2.8-turbo",
        text: "Jangan bergerak gegabah.",
        executionMode: "live_paid",
        responseFormat: "wav",
      },
      {
        store,
        kiosApiIdAdapter: { synthesizeSpeech: synthSpy } as unknown as KiosApiIdAdapter,
        allowLivePaidOverride: true,
      }
    );
    expect(retry.deduplicated).toBe(true);
    expect(retry.take.id).toBe(first.take.id);
    expect(retry.billedCostIdr).toBe(0);
    expect(synthSpy).toHaveBeenCalledTimes(1);
    expect(store.getBillingCount()).toBe(1);

    // Explicit regenerate appends v2 while preserving v1 immutably
    const regen = await synthesizeOrReuseAudioTake(
      {
        userId: OWNER_ID,
        projectId: PROJECT_ID,
        dialogueLineId: "cue-1",
        characterSlug: "neoz",
        voiceId: "Indonesian_BossyLeader",
        modelId: "minimax/speech-2.8-turbo",
        text: "Jangan bergerak gegabah.",
        executionMode: "live_paid",
        responseFormat: "wav",
        regenerate: true,
      },
      {
        store,
        kiosApiIdAdapter: { synthesizeSpeech: synthSpy } as unknown as KiosApiIdAdapter,
        allowLivePaidOverride: true,
      }
    );
    expect(regen.take.takeVersion).toBe(2);
    expect(regen.take.supersedesAssetId).toBe(first.take.id);
    const history = await store.listTakesForCue(OWNER_ID, PROJECT_ID, "cue-1");
    expect(history).toHaveLength(2);
    expect(history[0]!.takeVersion).toBe(1);
    expect(history[0]!.isActiveTake).toBe(false);
    expect(history[1]!.takeVersion).toBe(2);
    expect(history[1]!.isActiveTake).toBe(true);
  });

  it("5.8 calculates transparent IDR batch cost with deduplicated Rp 0 hits and enforces hard maxCapIdr", async () => {
    const estimate = estimateVoiceBatchWithCapIdr({
      items: [
        {
          itemId: "1",
          characterSlug: "neoz",
          voiceId: "Indonesian_BossyLeader",
          modelId: "minimax/speech-2.8-turbo",
          language: "id-ID",
          text: "a".repeat(1000), // Rp 2,500
        },
        {
          itemId: "2",
          characterSlug: "vara",
          voiceId: "Indonesian_CalmWoman",
          modelId: "minimax/speech-2.8-hd",
          language: "en-US",
          text: "b".repeat(500), // Rp 2,000
        },
        {
          itemId: "3",
          characterSlug: "yuji",
          voiceId: "Indonesian_DeterminedBoy",
          modelId: "minimax/speech-2.8-turbo",
          language: "id-ID",
          text: "c".repeat(1000), // cached -> Rp 0
          willDeduplicateCacheHit: true,
        },
      ],
      maxCapIdr: 4000,
    });

    expect(estimate.billableItems).toBe(2);
    expect(estimate.deduplicatedCacheHitItems).toBe(1);
    expect(estimate.netIdr).toBe(4500);
    expect(estimate.capStatus).toBe("exceeds_cap");
    expect(estimate.exceededByIdr).toBe(500);
    expect(() => assertVoiceBudgetCap(estimate)).toThrow(/budget cap exceeded/i);

    // Audition bilingual language propagates honestly in zero-cost mock_preview
    const audition = await executeVoiceAudition(OWNER_ID, {
      characterSlug: "vara",
      characterName: "Vara",
      voiceId: "Indonesian_CalmWoman",
      modelId: "minimax/speech-2.8-turbo",
      sampleType: "character_script",
      scriptText: BILINGUAL_AUDITION_SCRIPTS.en.vara.text,
      language: "en",
      executionMode: "mock_preview",
    });
    expect(audition.record.language).toBe("en");
    expect(audition.record.actualCostIdr).toBe(0);
    expect(audition.record.ownerDecision).toBe("pending");
  });

  it("enforces maxAttempts=1 (no timeout double-billing) and format-aware Accept header on Kiosapi.id synthesizeSpeech", async () => {
    const calls: Array<{ accept: string | null }> = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({ accept: headers.get("accept") });
      return new Response("upstream timeout", { status: 504 });
    };

    const adapter = new KiosApiIdAdapter({
      apiKey: "kios_test_mock_key_1234567890",
      fetchImpl: mockFetch,
    });

    await expect(
      adapter.synthesizeSpeech({
        model: "minimax/speech-2.8-turbo",
        input: "Tes singkat",
        voice: "Indonesian_CalmWoman",
        responseFormat: "wav",
        speed: 1.0,
      })
    ).rejects.toThrow();

    // Must attempt strictly ONCE (no retry double-billing) and request audio/wav
    expect(calls).toHaveLength(1);
    expect(calls[0]!.accept).toContain("audio/wav");
  });
});
