import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  getUnifiedVoiceEngineCapabilityStatus,
  KiosApiIdVoiceAdapter,
} from "@/lib/providers/audio-adapter";
import {
  assertLockedVoiceProfileDeleteAllowed,
  assertLockedVoiceProfileRowUpdateAllowed,
  assertNoClientUserIdOverride,
  AUDITION_EVALUATION_CRITERIA,
  AUDITION_SCRIPTS,
  buildAuditionStoragePath,
  buildInitialMascotVoiceBible,
  computeMinimumPlaybackMs,
  executeVoiceAudition,
  generateMockPreviewAudioWav,
  getAuditionScriptForCharacter,
  getAvailableNpcVoicePresets,
  getStandardAuditionPlanEstimateIdr,
  isVerifiedIndonesianVoiceId,
  MASCOT_AUDITION_SHORTLISTS,
  PAID_VOICE_GENERATION_ENABLED,
  resolveVoiceForEpisode,
  validateAndComputeAuditionEvaluation,
  validateMascotVoiceApproval,
  validateNpcVoiceAssignment,
  VERIFIED_INDONESIAN_VOICE_PRESETS,
  VOICE_AUDIO_STORAGE_BUCKET,
  VOICE_PROFILE_IMMUTABLE_COLUMNS,
  VOICE_TTS_MODELS,
  type NpcVoiceAssignmentRecord,
  type VoiceIdentityBibleEntry,
} from "@/lib/voice";

describe("Phase 2 — Verified 9 Indonesian Presets, Shortlists & IDR Cost Estimator", () => {
  it("contains all 9 verified native Indonesian presets and exact owner shortlists", () => {
    expect(VERIFIED_INDONESIAN_VOICE_PRESETS).toHaveLength(9);

    const expectedIds = [
      "Indonesian_CalmWoman",
      "Indonesian_ConfidentWoman",
      "Indonesian_SweetGirl",
      "Indonesian_GentleGirl",
      "Indonesian_CharmingGirl",
      "Indonesian_CaringMan",
      "Indonesian_BossyLeader",
      "Indonesian_ReservedYoungMan",
      "Indonesian_DeterminedBoy",
    ];
    for (const id of expectedIds) {
      expect(isVerifiedIndonesianVoiceId(id)).toBe(true);
    }
    expect(isVerifiedIndonesianVoiceId("Indonesian_InventedHero")).toBe(false);

    // Exact owner-approved shortlists aligned 1:1 with character-identity-bible.ts
    expect(MASCOT_AUDITION_SHORTLISTS.neoz).toEqual([
      "Indonesian_BossyLeader",
      "Indonesian_ReservedYoungMan",
      "Indonesian_CaringMan",
    ]);
    expect(MASCOT_AUDITION_SHORTLISTS.vara).toEqual([
      "Indonesian_CalmWoman",
      "Indonesian_GentleGirl",
      "Indonesian_ConfidentWoman",
    ]);
    expect(MASCOT_AUDITION_SHORTLISTS.yuji).toEqual([
      "Indonesian_DeterminedBoy",
      "Indonesian_CaringMan",
      "Indonesian_ReservedYoungMan",
    ]);

    // Primary Turbo (Rp 2.500/1k) & HD Comparison (Rp 4.000/1k)
    expect(VOICE_TTS_MODELS).toHaveLength(2);
    expect(VOICE_TTS_MODELS[0]?.id).toBe("minimax/speech-2.8-turbo");
    expect(VOICE_TTS_MODELS[0]?.priceIdrPer1kChars).toBe(2500);
    expect(VOICE_TTS_MODELS[1]?.id).toBe("minimax/speech-2.8-hd");
    expect(VOICE_TTS_MODELS[1]?.priceIdrPer1kChars).toBe(4000);
  });

  it("provides comparable-length scripts and transparent pre-audition IDR cost estimates", () => {
    const shared = getAuditionScriptForCharacter("neoz", "shared_script");
    const neozScript = getAuditionScriptForCharacter("neoz", "character_script");
    const varaScript = getAuditionScriptForCharacter("vara", "character_script");
    const yujiScript = getAuditionScriptForCharacter("yuji", "character_script");

    expect(shared).toBe(AUDITION_SCRIPTS.shared.text);
    for (const s of [shared, neozScript, varaScript, yujiScript]) {
      expect(s.length).toBeGreaterThanOrEqual(140);
      expect(s.length).toBeLessThanOrEqual(180);
    }

    const plan = getStandardAuditionPlanEstimateIdr(0);
    expect(plan.round1TurboSharedOnly.turboSampleCount).toBe(9);
    expect(plan.round1TurboSharedOnly.totalEstimatedIdr).toBeGreaterThan(3000);
    expect(plan.round1TurboSharedOnly.totalEstimatedIdr).toBeLessThan(4500);

    expect(plan.round1TurboFullShortlist.turboSampleCount).toBe(18);
    expect(plan.completeShortlistPlusHdFinalists.hdSampleCount).toBe(3);
    expect(plan.completeShortlistPlusHdFinalists.totalEstimatedIdr).toBeGreaterThan(
      plan.round1TurboFullShortlist.totalEstimatedIdr
    );
  });
});

describe("Phase 2 — Zero-Cost Safety Gate & Mocked Audition Execution", () => {
  it("hard-blocks live paid voice generation while PAID_VOICE_GENERATION_ENABLED is false", async () => {
    expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);

    const mockSynth = vi.fn();

    await expect(
      executeVoiceAudition(
        "owner-uuid-1",
        {
          characterSlug: "neoz",
          characterName: "Neoz",
          voiceId: "Indonesian_ReservedYoungMan",
          modelId: "minimax/speech-2.8-turbo",
          scriptText: AUDITION_SCRIPTS.neoz.text,
          executionMode: "live_paid",
        },
        {
          kiosApiIdAdapter: { synthesizeSpeech: mockSynth },
        }
      )
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_CAPABILITY",
      provider: "kiosapi_id",
    });

    expect(mockSynth).not.toHaveBeenCalled();

    // Modular KiosApiIdVoiceAdapter also enforces the paid safety gate by default
    const lockedVoiceAdapter = new KiosApiIdVoiceAdapter({
      adapter: { synthesizeSpeech: mockSynth },
    });
    await expect(
      lockedVoiceAdapter.synthesizeVoice({
        characterName: "Neoz",
        text: AUDITION_SCRIPTS.neoz.text,
        language: "id",
        voiceProfileVersion: 1,
        voiceId: "Indonesian_ReservedYoungMan",
      })
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_CAPABILITY",
      provider: "kiosapi_id",
    });
    expect(mockSynth).not.toHaveBeenCalled();

    const caps = getUnifiedVoiceEngineCapabilityStatus(PAID_VOICE_GENERATION_ENABLED);
    expect(caps.primaryVoiceProvider).toBe("kiosapi_id");
    expect(caps.primaryModel).toBe("minimax/speech-2.8-turbo");
    expect(caps.hdComparisonModel).toBe("minimax/speech-2.8-hd");
    expect(caps.verifiedIndonesianPresetCount).toBe(9);
    expect(caps.paidGenerationEnabled).toBe(false);
    expect(caps.mockPreviewReady).toBe(true);
  });

  it("generates playable zero-cost mock preview WAV and uploads to private audio bucket", async () => {
    const uploaded: Array<{ bucket: string; path: string; contentType: string; size: number }> = [];

    const { record, audioBytes } = await executeVoiceAudition(
      "owner-001",
      {
        characterSlug: "vara",
        characterName: "Vara",
        voiceId: "Indonesian_CalmWoman",
        modelId: "minimax/speech-2.8-turbo",
        sampleType: "character_script",
        scriptText: AUDITION_SCRIPTS.vara.text,
        executionMode: "mock_preview",
      },
      {
        uploadToPrivateAudioStorage: async ({ bucket, path: p, bytes, contentType }) => {
          uploaded.push({ bucket, path: p, contentType, size: bytes.byteLength });
        },
      }
    );

    // Valid RIFF/WAVE header
    const header = String.fromCharCode(...audioBytes.slice(0, 4));
    const waveTag = String.fromCharCode(...audioBytes.slice(8, 12));
    expect(header).toBe("RIFF");
    expect(waveTag).toBe("WAVE");
    expect(audioBytes.byteLength).toBeGreaterThan(44);

    // Zero actual balance spent, pending decision, private audio bucket
    expect(record.isMockPreview).toBe(true);
    expect(record.actualCostIdr).toBe(0);
    expect(record.estimatedCostIdr).toBeGreaterThan(0);
    expect(record.ownerDecision).toBe("pending");
    expect(record.storageBucket).toBe(VOICE_AUDIO_STORAGE_BUCKET);
    expect(record.storagePath).toMatch(
      /^owner-001\/auditions\/vara\/speech-2\.8-turbo-Indonesian_CalmWoman-\d+\.wav$/
    );

    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]?.bucket).toBe("audio");
    expect(uploaded[0]?.contentType).toBe("audio/wav");

    // Distinct deterministic mock WAV helper works directly
    const wav = generateMockPreviewAudioWav({
      characterSlug: "yuji",
      voiceId: "Indonesian_DeterminedBoy",
    });
    expect(wav.contentType).toBe("audio/wav");
    expect(wav.bytes.byteLength).toBeGreaterThan(44);
  });

  it("rejects unverified Voice IDs during audition execution", async () => {
    await expect(
      executeVoiceAudition("owner-001", {
        characterSlug: "neoz",
        characterName: "Neoz",
        voiceId: "Fake_Anime_Voice_99",
        scriptText: AUDITION_SCRIPTS.neoz.text,
        executionMode: "mock_preview",
      })
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      provider: "kiosapi_id",
    });
  });

  it("handles mocked Turbo vs HD MP3 synthesis, actual IDR cost capture, and never auto-approves", async () => {
    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x01, 0x02]);
    const mockSynth = vi
      .fn()
      .mockResolvedValueOnce({
        bytes: fakeMp3,
        contentType: "audio/mpeg",
        byteLength: fakeMp3.byteLength,
        model: "minimax/speech-2.8-turbo",
        voice: "Indonesian_ReservedYoungMan",
        inputChars: AUDITION_SCRIPTS.neoz.text.length,
        estimatedCostIdr: 392.5,
        actualCostIdr: 393,
        remainingBalanceIdr: 399607,
        durationMs: 320,
      })
      .mockResolvedValueOnce({
        bytes: fakeMp3,
        contentType: "audio/mpeg",
        byteLength: fakeMp3.byteLength,
        model: "minimax/speech-2.8-hd",
        voice: "Indonesian_ReservedYoungMan",
        inputChars: AUDITION_SCRIPTS.neoz.text.length,
        estimatedCostIdr: 628,
        actualCostIdr: 628,
        remainingBalanceIdr: 398979,
        durationMs: 490,
      });

    const uploadedPaths: string[] = [];
    const uploadStub = async (p: {
      bucket: "audio";
      path: string;
      bytes: Uint8Array;
      contentType: string;
    }) => {
      expect(p.bucket).toBe("audio");
      expect(p.contentType).toBe("audio/mpeg");
      uploadedPaths.push(p.path);
    };

    const turbo = await executeVoiceAudition(
      "owner-001",
      {
        characterSlug: "neoz",
        characterName: "Neoz",
        voiceId: "Indonesian_ReservedYoungMan",
        modelId: "minimax/speech-2.8-turbo",
        scriptText: AUDITION_SCRIPTS.neoz.text,
        executionMode: "live_paid",
      },
      {
        allowPaidLiveGeneration: true, // Unit-test mock override ONLY
        kiosApiIdAdapter: { synthesizeSpeech: mockSynth },
        uploadToPrivateAudioStorage: uploadStub,
      }
    );

    const hd = await executeVoiceAudition(
      "owner-001",
      {
        characterSlug: "neoz",
        characterName: "Neoz",
        voiceId: "Indonesian_ReservedYoungMan",
        modelId: "minimax/speech-2.8-hd",
        scriptText: AUDITION_SCRIPTS.neoz.text,
        executionMode: "live_paid",
      },
      {
        allowPaidLiveGeneration: true, // Unit-test mock override ONLY
        kiosApiIdAdapter: { synthesizeSpeech: mockSynth },
        uploadToPrivateAudioStorage: uploadStub,
      }
    );

    expect(turbo.record.isMockPreview).toBe(false);
    expect(turbo.record.actualCostIdr).toBe(393);
    expect(turbo.record.ownerDecision).toBe("pending");
    expect(turbo.record.storagePath.endsWith(".mp3")).toBe(true);

    expect(hd.record.isMockPreview).toBe(false);
    expect(hd.record.actualCostIdr).toBe(628);
    expect(hd.record.ownerDecision).toBe("pending");
    expect(hd.record.storagePath).toContain("speech-2.8-hd");

    expect(uploadedPaths).toHaveLength(2);
    expect(
      buildAuditionStoragePath({
        ownerId: "u1",
        characterSlug: "neoz",
        modelId: "minimax/speech-2.8-hd",
        voiceId: "Indonesian_BossyLeader",
        ext: "mp3",
        timestampMs: 12345,
      })
    ).toBe("u1/auditions/neoz/speech-2.8-hd-Indonesian_BossyLeader-12345.mp3");
  });
});

describe("Phase 2 — 7-Criteria Evaluation & Voice Identity Bible Guards", () => {
  it("computes accurate 7-criteria evaluation average, validates ranges, and rejects browser listened/user_id tampering", () => {
    expect(AUDITION_EVALUATION_CRITERIA).toHaveLength(7);

    const evaluated = validateAndComputeAuditionEvaluation({
      scores: {
        indonesian_pronunciation: 5,
        naturalness: 4,
        clarity: 5,
        character_suitability: 5,
        emotional_expressiveness: 4,
        audio_quality: 5,
        consistency: 4,
        unknown_key_ignored: 1,
      },
      notes: "Artikulasi sangat natural dan berwibawa untuk Neoz.",
      decision: "shortlisted",
    });

    // (5+4+5+5+4+5+4)/7 = 32/7 = 4.5714 -> 4.57
    expect(evaluated.overallScore).toBe(4.57);
    expect(Object.keys(evaluated.evaluationScores)).toHaveLength(7);
    expect(evaluated.ownerDecision).toBe("shortlisted");
    expect("listenedAt" in evaluated).toBe(false);

    // Rejects browser-supplied listened / listened_at / owner_decision:approved / user_id
    expect(() =>
      validateAndComputeAuditionEvaluation({
        scores: { clarity: 5 },
        listened: true,
      })
    ).toThrow();
    expect(() =>
      validateAndComputeAuditionEvaluation({
        scores: { clarity: 5 },
        decision: "approved",
      })
    ).toThrow();
    expect(() =>
      validateAndComputeAuditionEvaluation({
        scores: { clarity: 5 },
        user_id: "attacker-uuid",
      })
    ).toThrow(/Ownership violation/i);
    expect(() => assertNoClientUserIdOverride({ userId: "attacker-uuid" })).toThrow(
      /Ownership violation/i
    );

    expect(() =>
      validateAndComputeAuditionEvaluation({
        scores: { clarity: 6 },
      })
    ).toThrow();
  });

  it("starts Neoz, Vara, Yuji strictly unlocked and enforces all 7 approval protection guards", () => {
    const bible = buildInitialMascotVoiceBible();
    expect(bible).toHaveLength(3);
    for (const entry of bible) {
      expect(entry.isLocked).toBe(false);
      expect(entry.approvedStatus).toBe("draft");
      expect(entry.approvedVoiceId).toBeNull();
      expect(entry.approvedAt).toBeNull();
    }

    const baseValidApproval = {
      ownerId: "owner-uuid-1",
      targetMascot: "neoz" as const,
      auditionProvider: "kiosapi_id",
      candidateVoiceId: "Indonesian_ReservedYoungMan",
      candidateModelId: "minimax/speech-2.8-turbo" as const,
      isMockSample: false,
      storageBucket: "audio",
      storagePath:
        "owner-uuid-1/auditions/neoz/speech-2.8-turbo-Indonesian_ReservedYoungMan-1765000000000.mp3",
      storageFileVerified: true,
      audioAccessedServerVerified: true,
      playbackCompletedServerVerified: true,
      completedPlaybackSessionVerified: true,
      ownerExplicitlyApproved: true,
      existingBible: bible,
    };

    // Guard 1: Rejects auto-lock without explicit owner approval
    expect(() =>
      validateMascotVoiceApproval({
        ...baseValidApproval,
        ownerExplicitlyApproved: false,
      })
    ).toThrow(/Explicit owner approval/i);

    // Guard 2: Rejects locking from mock preview
    expect(() =>
      validateMascotVoiceApproval({
        ...baseValidApproval,
        isMockSample: true,
      })
    ).toThrow(/mock preview/i);

    // Guard 3: Rejects unverified provider
    expect(() =>
      validateMascotVoiceApproval({
        ...baseValidApproval,
        auditionProvider: "mock_preview",
      })
    ).toThrow(/Unverified audition provider/i);

    // Guard 4: Rejects missing or wrong-owner private Storage path
    expect(() =>
      validateMascotVoiceApproval({
        ...baseValidApproval,
        storagePath: "other-user/auditions/neoz/sample.mp3",
      })
    ).toThrow(/owner-scoped private Supabase Storage/i);

    // Guard 5: Rejects unverified private Storage file existence
    expect(() =>
      validateMascotVoiceApproval({
        ...baseValidApproval,
        storageFileVerified: false,
      })
    ).toThrow(/could not be verified in private Supabase Storage/i);

    // Guard 6A: Rejects if audio was never accessed via server playback session
    expect(() =>
      validateMascotVoiceApproval({
        ...baseValidApproval,
        audioAccessedServerVerified: false,
      })
    ).toThrow(/not been accessed/i);

    // Guard 6B: Rejects if audio was accessed ONLY without verified playback completion
    expect(() =>
      validateMascotVoiceApproval({
        ...baseValidApproval,
        playbackCompletedServerVerified: false,
      })
    ).toThrow(/playback completion is required/i);

    // Guard 6C: Rejects if no completed server playback session row exists
    expect(() =>
      validateMascotVoiceApproval({
        ...baseValidApproval,
        completedPlaybackSessionVerified: false,
      })
    ).toThrow(/playback completion is required/i);

    // Guard 7: Valid explicit approval for Neoz -> v1
    const neozApproved = validateMascotVoiceApproval(baseValidApproval);
    expect(neozApproved.approved).toBe(true);
    expect(neozApproved.nextVersion).toBe(1);
    expect(neozApproved.requiresNewVersionInsert).toBe(false);

    // Guard 8: Distinct Voice ID rule — Yuji cannot lock Neoz's locked preset
    const bibleAfterNeoz: VoiceIdentityBibleEntry[] = bible.map((entry) =>
      entry.characterSlug === "neoz"
        ? {
            ...entry,
            approvedVoiceId: "Indonesian_ReservedYoungMan",
            approvedStatus: "approved",
            isLocked: true,
            voiceVersion: 1,
          }
        : entry
    );

    expect(() =>
      validateMascotVoiceApproval({
        ...baseValidApproval,
        targetMascot: "yuji",
        storagePath:
          "owner-uuid-1/auditions/yuji/speech-2.8-turbo-Indonesian_ReservedYoungMan-1765000000001.mp3",
        existingBible: bibleAfterNeoz,
      })
    ).toThrow(/already locked to Neoz/i);

    // Guard 9: Voice Version Protection — re-approving Neoz requires inserting v2 without overwriting v1
    const neozUpgrade = validateMascotVoiceApproval({
      ...baseValidApproval,
      candidateVoiceId: "Indonesian_BossyLeader",
      candidateModelId: "minimax/speech-2.8-hd",
      storagePath:
        "owner-uuid-1/auditions/neoz/speech-2.8-hd-Indonesian_BossyLeader-1765000000002.mp3",
      existingBible: bibleAfterNeoz,
    });
    expect(neozUpgrade.nextVersion).toBe(2);
    expect(neozUpgrade.requiresNewVersionInsert).toBe(true);
    expect(neozUpgrade.voiceId).toBe("Indonesian_BossyLeader");
  });

  it("enforces full-row immutability across ALL 27 columns of locked/approved voice_profiles (allowing only updated_at)", () => {
    expect(VOICE_PROFILE_IMMUTABLE_COLUMNS).toHaveLength(27);
    expect(computeMinimumPlaybackMs(10)).toBe(7000);
    expect(computeMinimumPlaybackMs(0.3)).toBe(500);
    expect(computeMinimumPlaybackMs(120)).toBe(30000);

    const lockedRow: Record<string, unknown> = {
      id: "vp-001",
      user_id: "owner-001",
      character_id: "char-neoz",
      version: 1,
      is_locked: true,
      provider: "kiosapi_id",
      provider_voice_id: "Indonesian_ReservedYoungMan",
      language: "id",
      pitch: "medium-low",
      timbre: "cool resonant",
      resonance: "chest",
      articulation: "crisp",
      tempo: "measured",
      intonation: "calm authoritative",
      characteristics: "mysterious",
      laugh_style: "subtle smirk",
      cry_style: "restrained",
      shout_style: "commanding",
      whisper_style: "icy focus",
      approved_at: "2026-12-06T00:00:00Z",
      created_at: "2026-12-06T00:00:00Z",
      updated_at: "2026-12-06T00:00:00Z",
      character_name: "Neoz",
      model_id: "minimax/speech-2.8-turbo",
      approved_status: "approved",
      personality_profile: { traitsId: ["Tenang", "Misterius"] },
      is_recurring_npc: false,
      series_id: null,
    };

    const mutationSamples: Record<(typeof VOICE_PROFILE_IMMUTABLE_COLUMNS)[number], unknown> = {
      id: "vp-tampered",
      user_id: "attacker-999",
      character_id: "char-vara",
      version: 2,
      is_locked: false,
      provider: "custom",
      provider_voice_id: "Indonesian_BossyLeader",
      language: "en",
      pitch: "high",
      timbre: "bright",
      resonance: "nasal",
      articulation: "slurred",
      tempo: "fast",
      intonation: "cheerful",
      characteristics: "playful",
      laugh_style: "loud",
      cry_style: "dramatic",
      shout_style: "panicked",
      whisper_style: "soft",
      approved_at: "2027-01-01T00:00:00Z",
      created_at: "2027-01-01T00:00:00Z",
      character_name: "Neoz Edited",
      model_id: "minimax/speech-2.8-hd",
      approved_status: "draft",
      personality_profile: { traitsId: ["Tampered"] },
      is_recurring_npc: true,
      series_id: "series-999",
    };

    // Every single one of the 27 non-updated_at columns MUST be rejected on locked/approved row
    for (const col of VOICE_PROFILE_IMMUTABLE_COLUMNS) {
      const tampered = { ...lockedRow, [col]: mutationSamples[col] };
      expect(() => assertLockedVoiceProfileRowUpdateAllowed(lockedRow, tampered)).toThrow();
    }

    // Even when ONLY approved_status = 'approved' (is_locked = false hypothetical), still fully immutable
    const approvedOnlyRow = { ...lockedRow, is_locked: false, approved_status: "approved" };
    expect(() =>
      assertLockedVoiceProfileRowUpdateAllowed(approvedOnlyRow, {
        ...approvedOnlyRow,
        pitch: "changed-pitch",
      })
    ).toThrow(/Voice Version Protection/i);

    // Deleting locked or approved row is strictly rejected
    expect(() => assertLockedVoiceProfileDeleteAllowed(lockedRow)).toThrow(
      /cannot be deleted/i
    );
    expect(() => assertLockedVoiceProfileDeleteAllowed(approvedOnlyRow)).toThrow(
      /cannot be deleted/i
    );

    // Technical `updated_at` change ONLY is permitted
    expect(() =>
      assertLockedVoiceProfileRowUpdateAllowed(lockedRow, {
        ...lockedRow,
        updated_at: "2026-12-06T01:00:00Z",
      })
    ).not.toThrow();
  });
});

describe("Phase 2 — NPC Voice Assignment & Cross-Episode Consistency", () => {
  it("prevents NPCs from reusing locked mascot Voice IDs and resolves voices consistently across episodes", () => {
    const lockedMainVoiceIds = [
      "Indonesian_ReservedYoungMan",
      "Indonesian_CalmWoman",
      "Indonesian_DeterminedBoy",
    ];

    const available = getAvailableNpcVoicePresets(lockedMainVoiceIds);
    expect(available).toHaveLength(6);
    expect(available.map((p) => p.id)).not.toContain("Indonesian_ReservedYoungMan");
    expect(available.map((p) => p.id)).not.toContain("Indonesian_CalmWoman");

    const availableFemale = getAvailableNpcVoicePresets(lockedMainVoiceIds, "female");
    expect(availableFemale.every((p) => p.gender === "female")).toBe(true);

    // Rejects collision with locked main mascot Voice ID
    expect(() =>
      validateNpcVoiceAssignment(
        {
          npcName: "Penjaga Gerbang",
          voiceId: "Indonesian_ReservedYoungMan",
          firstEpisodeNumber: 1,
        },
        lockedMainVoiceIds
      )
    ).toThrow(/locked to a main mascot/i);

    // Rejects invalid episode range
    expect(() =>
      validateNpcVoiceAssignment(
        {
          npcName: "Sensei Kaito",
          voiceId: "Indonesian_BossyLeader",
          firstEpisodeNumber: 5,
          lastEpisodeNumber: 2,
        },
        lockedMainVoiceIds
      )
    ).toThrow(/lastEpisodeNumber/i);

    // Valid recurring NPC
    const validNpc = validateNpcVoiceAssignment(
      {
        npcName: "Sensei Kaito",
        npcRole: "mentor",
        isRecurring: true,
        modelId: "minimax/speech-2.8-turbo",
        voiceId: "Indonesian_BossyLeader",
        firstEpisodeNumber: 1,
        lastEpisodeNumber: 4,
      },
      lockedMainVoiceIds
    );
    expect(validNpc.voiceId).toBe("Indonesian_BossyLeader");

    const bible = buildInitialMascotVoiceBible().map((entry) =>
      entry.characterSlug === "vara"
        ? {
            ...entry,
            approvedVoiceId: "Indonesian_CalmWoman" as const,
            approvedStatus: "approved" as const,
            isLocked: true,
          }
        : entry
    );

    const npcList: NpcVoiceAssignmentRecord[] = [
      {
        id: "npc-1",
        seriesId: null,
        npcName: "Sensei Kaito",
        npcRole: "mentor",
        isRecurring: true,
        provider: "kiosapi_id",
        modelId: "minimax/speech-2.8-turbo",
        voiceId: "Indonesian_BossyLeader",
        language: "id",
        emotionNotes: "Tegas namun bijaksana",
        firstEpisodeNumber: 1,
        lastEpisodeNumber: 4,
        isActive: true,
      },
    ];

    const varaEp3 = resolveVoiceForEpisode({
      speakerName: "Vara",
      episodeNumber: 3,
      mascotBible: bible,
      npcAssignments: npcList,
    });
    expect(varaEp3.source).toBe("mascot_bible");
    expect(varaEp3.voiceId).toBe("Indonesian_CalmWoman");
    expect(varaEp3.locked).toBe(true);

    const senseiEp2 = resolveVoiceForEpisode({
      speakerName: "Sensei Kaito",
      episodeNumber: 2,
      mascotBible: bible,
      npcAssignments: npcList,
    });
    expect(senseiEp2.source).toBe("recurring_npc");
    expect(senseiEp2.voiceId).toBe("Indonesian_BossyLeader");

    const senseiEp5 = resolveVoiceForEpisode({
      speakerName: "Sensei Kaito",
      episodeNumber: 5,
      mascotBible: bible,
      npcAssignments: npcList,
    });
    expect(senseiEp5.source).toBe("unassigned");
    expect(senseiEp5.voiceId).toBeNull();
  });
});

describe("Phase 2 — Additive-Only SQL Migration & Seed Security Audit", () => {
  it("verifies 20261206000002_phase2_voice_engine.sql is strictly additive with strict RLS and zero secrets", () => {
    const sqlPath = path.join(
      process.cwd(),
      "supabase",
      "migrations",
      "20261206000002_phase2_voice_engine.sql"
    );
    const sql = fs.readFileSync(sqlPath, "utf8");

    // Zero destructive DDL & zero broad dynamic ILIKE constraint drop loops
    expect(sql).not.toMatch(/drop\s+table/i);
    expect(sql).not.toMatch(/truncate\s+table/i);
    expect(sql).not.toMatch(/pg_get_constraintdef/i);
    expect(sql).not.toMatch(/ilike\s+'%/i);

    // Atomic transaction + Phase 1 preflight check
    expect(sql).toMatch(/^begin;/m);
    expect(sql).toMatch(/^commit;/m);
    expect(sql).toContain("to_regclass('public.voice_profiles')");

    // Safe session-timezone-independent timestamptz defaults (no timezone('utc', now()))
    expect(sql).not.toContain("timezone('utc', now())");
    expect(sql).toContain("default now()");
    expect(sql).toContain("new.updated_at = pg_catalog.now();");

    // Zero duplicate storage bucket creation (reuses private 'audio' bucket from Phase 1)
    expect(sql).not.toMatch(/insert\s+into\s+storage\.buckets/i);

    // Precise constraint replacement preserving all existing Phase 1 valid values
    expect(sql).toContain("drop constraint if exists voice_profiles_provider_check");
    expect(sql).toContain("drop constraint if exists cost_records_currency_check");
    expect(sql).toContain("drop constraint if exists provider_logs_provider_check");
    expect(sql).toContain("drop constraint if exists production_jobs_provider_check");
    expect(sql).toContain("drop constraint if exists production_jobs_job_type_check");
    for (const existingJobType of [
      "clip_video",
      "character_image",
      "thumbnail_image",
      "audio_process",
      "subtitle_generate",
      "video_assembly",
      "teaser_assembly",
      "voice_tts",
      "voice_audition",
    ]) {
      expect(sql).toContain(`'${existingJobType}'`);
    }

    // Additive extensions on existing tables
    expect(sql).toContain("alter table public.voice_profiles");
    expect(sql).toContain("add column if not exists model_id");
    expect(sql).toContain("add column if not exists approved_status");
    expect(sql).toContain("alter table public.cost_records");
    expect(sql).toContain("add column if not exists input_chars");
    expect(sql).toContain("add column if not exists unit_price_idr");
    expect(sql).toContain("add column if not exists total_cost_idr");
    expect(sql).toContain("check (currency in ('USD', 'IDR'))");

    // New tables & defense-in-depth DB guards (including playback session separation)
    expect(sql).toContain("create table if not exists public.voice_auditions");
    expect(sql).toContain("audio_accessed_at timestamptz");
    expect(sql).toContain("playback_completed_at timestamptz");
    expect(sql).toContain("chk_voice_auditions_completion_requires_access");
    expect(sql).toContain("chk_voice_auditions_listened_requires_completion");
    expect(sql).toContain("create table if not exists public.voice_audition_playback_sessions");
    expect(sql).toContain("estimated_cost_idr");
    expect(sql).toContain("actual_cost_idr");
    expect(sql).toContain("chk_voice_auditions_storage_path");
    expect(sql).toContain("chk_voice_auditions_no_mock_approval");
    expect(sql).toContain("create table if not exists public.npc_voice_assignments");
    expect(sql).toContain("idx_voice_auditions_user_created");
    expect(sql).toContain("idx_voice_playback_sessions_user_audition");
    expect(sql).toContain("idx_voice_playback_sessions_audition_id");
    expect(sql).toContain("idx_npc_voice_assignments_series_id");
    expect(sql).toContain("idx_cost_records_user_currency");

    // Hardened least-privilege RLS: authenticated has SELECT ONLY on voice_auditions,
    // voice_profiles, npc_voice_assignments; voice_audition_playback_sessions is service_role ONLY.
    expect(sql).toContain("array['voice_auditions', 'voice_profiles', 'npc_voice_assignments']");
    expect(sql).toContain("enable row level security");
    expect(sql).toContain("revoke all on table public.%I from public");
    expect(sql).toContain("revoke all on table public.%I from anon");
    expect(sql).toContain("revoke all on table public.%I from authenticated");
    expect(sql).toContain("grant select on table public.%I to authenticated");
    expect(sql).toContain("grant all on table public.%I to service_role");
    expect(sql).toContain("revoke all on table public.voice_audition_playback_sessions from authenticated");
    expect(sql).toContain("grant all on table public.voice_audition_playback_sessions to service_role");
    expect(sql).not.toMatch(/grant\s+select,\s*insert/i);
    expect(sql).toContain('drop policy if exists "%s_insert_own"');
    expect(sql).toContain('drop policy if exists "%s_update_own"');
    expect(sql).toContain('drop policy if exists "%s_delete_own"');
    expect(sql).toContain("using ((select auth.uid()) = user_id)");
    expect(sql).not.toContain("auth.role()");

    // Database-level FULL-ROW Voice Version Protection & integrity triggers
    expect(sql).toContain("create or replace function public.protect_locked_voice_profiles()");
    expect(sql).toContain("(pg_catalog.to_jsonb(new) operator(pg_catalog.-) 'updated_at')");
    expect(sql).toContain("(pg_catalog.to_jsonb(old) operator(pg_catalog.-) 'updated_at')");
    expect(sql).toContain("create or replace function public.protect_voice_auditions_integrity()");
    expect(sql).toContain("create or replace function public.protect_voice_playback_sessions_integrity()");
    expect(sql).toContain("create or replace function public.protect_npc_voice_assignments_owner()");
    expect(sql).toContain("trg_voice_profiles_protect_locked");
    expect(sql).toContain("trg_voice_auditions_protect_integrity");
    expect(sql).toContain("trg_voice_playback_sessions_protect_integrity");
    expect(sql).toContain("trg_npc_voice_assignments_protect_owner");
    expect(sql).toContain("chk_voice_profiles_approved_requires_voice");

    // Zero secrets
    expect(sql).not.toMatch(/kios_live_/i);
    expect(sql).not.toMatch(/sk-[a-zA-Z0-9]{16,}/);
    expect(sql).not.toMatch(/sb_secret_/i);
  });

  it("verifies studio-service.ts never auto-locks seeded official mascot voice_profiles", () => {
    const servicePath = path.join(
      process.cwd(),
      "src",
      "lib",
      "supabase",
      "studio-service.ts"
    );
    const src = fs.readFileSync(servicePath, "utf8");
    const voiceSeedSection = src.slice(
      src.indexOf("const voiceRows ="),
      src.indexOf(".from(\"voice_profiles\")")
    );
    expect(voiceSeedSection).toContain("is_locked: false");
    expect(voiceSeedSection).toContain("approved_at: null");
    expect(voiceSeedSection).toContain("provider_voice_id: null");
    expect(voiceSeedSection).not.toContain("is_locked: true");
  });
});
