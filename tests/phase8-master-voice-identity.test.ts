import fs from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { describe, expect, it, vi } from "vitest";
import {
  buildCreativeStoryMessages,
  buildZeroCostDraftStoryTemplate,
  normalizeStorySceneDurations,
} from "@/lib/creative/creative-service";
import {
  structuredDialogueLineSchema,
  type ProjectSummaryRecord,
} from "@/lib/creative/types";
import {
  CHARACTER_IDENTITY_BIBLE,
  CHARACTER_REFERENCE_REVIEWS,
} from "@/lib/mascots/character-identity-bible";
import type { ProductionRoomSnapshot } from "@/lib/production/types";
import {
  buildInitialProductionVoiceCueStates,
  getVoiceLineBlockInfo,
} from "@/lib/production/voice-tts-client";
import { KiosApiIdAdapter } from "@/lib/providers/kiosapi-id";
import {
  assertLockedVoiceProfileRowUpdateAllowed,
  assertVoiceBudgetCap,
  buildInitialMascotVoiceBible,
  CANONICAL_DIALOGUE_EMOTIONS,
  checkBilingualVoiceConsistency,
  computeMascotBilingualAuditionStatus,
  computeVoiceSynthesisIdempotencyKey,
  detectVoicePresetConflicts,
  estimateVoiceBatchWithCapIdr,
  EXPRESSIVE_SPEED_MAX,
  EXPRESSIVE_SPEED_MIN,
  getCharacterBaselineSpeed,
  getFocusedAuditionPlanEstimateIdr,
  INDONESIAN_EMOTION_ALIASES,
  InMemoryAudioTakeStore,
  LEGACY_MINIMAX_AUDITION_SHORTLISTS,
  mapExpressiveCueToProviderAndMix,
  MASCOT_AUDITION_SHORTLISTS,
  MASCOT_BASELINE_SPEEDS,
  MASCOT_VOICE_CANDIDATE_PLANS,
  normalizeDialogueEmotion,
  PAID_VOICE_GENERATION_ENABLED,
  probeMp3AudioBytes,
  synthesizeOrReuseAudioTake,
  validateMascotVoiceApproval,
  validateNpcVoiceAssignment,
  VERIFIED_INDONESIAN_VOICE_PRESETS,
  type NpcVoiceAssignmentRecord,
  type VoiceIdentityBibleEntry,
} from "@/lib/voice";
import { handleProductionVoiceSynthesize } from "@/lib/voice/production-tts-handler";
import { resolveApprovedVoiceForProductionSynthesis } from "@/lib/voice/supabase-audio-take-store";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const SCENE_ID = "44444444-4444-4444-8444-444444444444";
const NEOZ_CHAR_ID = "55555555-5555-4555-8555-555555555555";
const NEOZ_PROFILE_ID = "66666666-6666-4666-8666-666666666666";

function buildSyntheticMp3Frames(frameCount = 40): Uint8Array {
  const frameLen = 417; // MPEG1 Layer III, 128kbps, 44100Hz, no padding (~26.122ms/frame)
  const out = new Uint8Array(frameCount * frameLen);
  for (let f = 0; f < frameCount; f += 1) {
    const base = f * frameLen;
    out[base] = 0xff;
    out[base + 1] = 0xfb;
    out[base + 2] = 0x90;
    out[base + 3] = 0xc4;
  }
  return out;
}

describe("Master Voice Identity & Audio Production Completion (100% Isolated, Rp 0)", () => {
  it("B.1–B.5 aligns active Grok TTS presets and preserves legacy MiniMax shortlists with zero auto-locking", () => {
    expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);
    expect(VERIFIED_INDONESIAN_VOICE_PRESETS).toHaveLength(5);

    for (const slug of ["neoz", "vara", "yuji"] as const) {
      const auditSpec = CHARACTER_REFERENCE_REVIEWS[slug];
      const expectedLegacyOrdered = [
        auditSpec.voiceAnalysis.closestMiniMaxIndonesianVoiceId,
        ...auditSpec.voiceAnalysis.auditionBackupVoiceIds,
      ];
      expect(LEGACY_MINIMAX_AUDITION_SHORTLISTS[slug]).toEqual(expectedLegacyOrdered);
      expect(MASCOT_AUDITION_SHORTLISTS[slug].length).toBeGreaterThanOrEqual(2);
      expect(CHARACTER_IDENTITY_BIBLE[slug].voice_id).toBeNull();
      expect(MASCOT_VOICE_CANDIDATE_PLANS[slug].neverLockByPresetNameOnly).toBe(true);
    }

    // Active Grok TTS primary candidates (never locked without real audition)
    expect(MASCOT_VOICE_CANDIDATE_PLANS.neoz.primaryAuditionCandidates).toEqual(["leo"]);
    expect(MASCOT_VOICE_CANDIDATE_PLANS.vara.primaryAuditionCandidates).toEqual(["ara"]);
    expect(MASCOT_VOICE_CANDIDATE_PLANS.yuji.primaryAuditionCandidates).toEqual(["rex"]);

    // Focused audition estimate uses verified KiosAPI.id IDR tariffs transparently
    const focused = getFocusedAuditionPlanEstimateIdr(0);
    expect(focused.candidateCounts.totalPrimaryCandidates).toBe(4);
    expect(focused.focusedIdCharacterOnlyTurbo.totalEstimatedIdr).toBeGreaterThan(0);
    expect(focused.focusedIdSharedAndCharacterTurbo.totalEstimatedIdr).toBeGreaterThan(
      focused.focusedIdCharacterOnlyTurbo.totalEstimatedIdr
    );
    expect(focused.completeFocusedIdEnAndHd.totalEstimatedIdr).toBeGreaterThan(
      focused.focusedIdSharedAndCharacterTurbo.totalEstimatedIdr
    );
  });

  it("B.6–B.10 enforces mascot↔mascot conflicts, retroactive NPC conflicts, playback attestation, immutable versioning, and approvedSpeed validation", () => {
    const bible = buildInitialMascotVoiceBible();
    const activeNpcs: NpcVoiceAssignmentRecord[] = [
      {
        id: "npc-1",
        seriesId: null,
        npcName: "Komandan Raka",
        npcRole: "mentor",
        isRecurring: true,
        provider: "kiosapi_id",
        modelId: "minimax/speech-2.8-turbo",
        voiceId: "Indonesian_BossyLeader",
        language: "id",
        emotionNotes: "Tegas",
        firstEpisodeNumber: 1,
        lastEpisodeNumber: null,
        isActive: true,
      },
    ];

    // Retroactive NPC conflict detected in pure conflict auditor before approval
    const preConflicts = detectVoicePresetConflicts({
      mascotBible: bible,
      npcAssignments: activeNpcs,
      proposedMascotLock: {
        characterSlug: "neoz",
        characterName: "Neoz",
        voiceId: "Indonesian_BossyLeader",
      },
    });
    expect(preConflicts).toHaveLength(1);
    expect(preConflicts[0]?.kind).toBe("mascot_vs_npc");
    expect(preConflicts[0]?.voiceId).toBe("Indonesian_BossyLeader");

    const baseApproval = {
      ownerId: OWNER_ID,
      targetMascot: "neoz" as const,
      auditionProvider: "kiosapi_id",
      candidateVoiceId: "Indonesian_BossyLeader",
      candidateModelId: "minimax/speech-2.8-turbo" as const,
      isMockSample: false,
      storageBucket: "audio",
      storagePath: `${OWNER_ID}/auditions/neoz/speech-2.8-turbo-Indonesian_BossyLeader-1.mp3`,
      storageFileVerified: true,
      audioAccessedServerVerified: true,
      playbackCompletedServerVerified: true,
      completedPlaybackSessionVerified: true,
      ownerExplicitlyApproved: true,
      existingBible: bible,
    };

    // Retroactive NPC conflict MUST block locking Neoz to Indonesian_BossyLeader
    expect(() =>
      validateMascotVoiceApproval({
        ...baseApproval,
        existingNpcAssignments: activeNpcs,
      })
    ).toThrow(/already assigned to active NPC/i);

    // Inactive NPC does NOT block locking; valid approvedSpeed is returned cleanly
    const approved = validateMascotVoiceApproval({
      ...baseApproval,
      existingNpcAssignments: activeNpcs.map((n) => ({ ...n, isActive: false })),
      approvedSpeed: 0.91,
    });
    expect(approved.approved).toBe(true);
    expect(approved.approvedSpeed).toBe(0.91);
    expect(approved.nextVersion).toBe(1);

    // Out-of-range approvedSpeed (< 0.75 or > 1.35) MUST be rejected
    expect(() =>
      validateMascotVoiceApproval({
        ...baseApproval,
        approvedSpeed: 0.5,
      })
    ).toThrow(/approvedSpeed must be between 0.75 and 1.35/i);
    expect(() =>
      validateMascotVoiceApproval({
        ...baseApproval,
        approvedSpeed: 1.8,
      })
    ).toThrow(/approvedSpeed must be between 0.75 and 1.35/i);

    // Mock sample, uncompleted playback, and missing owner confirmation remain hard-blocked
    expect(() =>
      validateMascotVoiceApproval({ ...baseApproval, isMockSample: true })
    ).toThrow(/mock preview/i);
    expect(() =>
      validateMascotVoiceApproval({
        ...baseApproval,
        playbackCompletedServerVerified: false,
      })
    ).toThrow(/Server-verified playback completion/i);
    expect(() =>
      validateMascotVoiceApproval({
        ...baseApproval,
        ownerExplicitlyApproved: false,
      })
    ).toThrow(/Explicit owner approval/i);

    // Mascot↔mascot conflict rejected + NPC↔locked-mascot conflict rejected
    const bibleWithNeozLocked: VoiceIdentityBibleEntry[] = bible.map((entry) =>
      entry.characterSlug === "neoz"
        ? {
            ...entry,
            approvedVoiceId: "Indonesian_BossyLeader",
            approvedStatus: "approved",
            isLocked: true,
            voiceVersion: 1,
          }
        : entry
    );
    expect(() =>
      validateMascotVoiceApproval({
        ...baseApproval,
        targetMascot: "yuji",
        existingBible: bibleWithNeozLocked,
      })
    ).toThrow(/already locked to Neoz/i);
    expect(() =>
      validateNpcVoiceAssignment(
        {
          npcName: "Penjaga Gerbang",
          voiceId: "Indonesian_BossyLeader",
          modelId: "minimax/speech-2.8-turbo",
        },
        ["Indonesian_BossyLeader"]
      )
    ).toThrow(/locked to a main mascot/i);

    // Re-approving a locked mascot bumps version monotonically (v1 -> v2) and locked row is immutable
    const v2 = validateMascotVoiceApproval({
      ...baseApproval,
      candidateVoiceId: "Indonesian_ReservedYoungMan",
      existingBible: bibleWithNeozLocked,
      approvedSpeed: 0.94,
    });
    expect(v2.requiresNewVersionInsert).toBe(true);
    expect(v2.nextVersion).toBe(2);

    expect(() =>
      assertLockedVoiceProfileRowUpdateAllowed(
        {
          id: NEOZ_PROFILE_ID,
          user_id: OWNER_ID,
          is_locked: true,
          approved_status: "approved",
          provider_voice_id: "Indonesian_BossyLeader",
        },
        {
          id: NEOZ_PROFILE_ID,
          user_id: OWNER_ID,
          is_locked: true,
          approved_status: "approved",
          provider_voice_id: "Indonesian_ReservedYoungMan",
        }
      )
    ).toThrow(/immutable/i);
  });

  it("C.1–C.6 standardizes all 17 canonical emotions + Indonesian aliases, emits explicit warnings for unknown emotions, clamps baseline+delta to 0.75–1.35, and never invents unsupported OpenAPI params", () => {
    expect(CANONICAL_DIALOGUE_EMOTIONS).toHaveLength(17);

    // Every canonical emotion normalizes cleanly without warnings
    for (const emotion of CANONICAL_DIALOGUE_EMOTIONS) {
      const res = normalizeDialogueEmotion(emotion);
      expect(res.canonicalEmotion).toBe(emotion);
      expect(res.wasUnknownFallback).toBe(false);
      expect(res.warning).toBeNull();
    }

    // All required Indonesian aliases map deterministically
    const requiredIdMappings: Record<string, string> = {
      tenang: "calm",
      hangat: "warm",
      dingin: "cold",
      kesal: "irritated",
      marah: "angry",
      santai: "calm",
      ceria: "playful",
      usil: "mischievous",
      tegang: "tense",
      berbisik: "whisper",
      serius: "serious",
      mendesak: "urgent",
    };
    for (const [idAlias, expectedCanonical] of Object.entries(requiredIdMappings)) {
      expect(INDONESIAN_EMOTION_ALIASES[idAlias]).toBe(expectedCanonical);
      const res = normalizeDialogueEmotion(idAlias);
      expect(res.canonicalEmotion).toBe(expectedCanonical);
      expect(res.wasAliased).toBe(true);
      expect(res.wasUnknownFallback).toBe(false);
      expect(res.warning).toBeNull();
    }

    // Unknown emotions MUST NOT silently turn into neutral without an explicit warning
    const unknown = normalizeDialogueEmotion("sarkastik_cyberpunk");
    expect(unknown.canonicalEmotion).toBe("neutral");
    expect(unknown.wasUnknownFallback).toBe(true);
    expect(unknown.warning).toBeTruthy();
    expect(unknown.warning).toContain("sarkastik_cyberpunk");

    // Mascot baseline speed + emotion delta composition clamped strictly within 0.75–1.35
    expect(MASCOT_BASELINE_SPEEDS).toEqual({ neoz: 0.94, vara: 0.98, yuji: 1.07 });
    expect(getCharacterBaselineSpeed("neoz")).toBe(0.94);
    expect(getCharacterBaselineSpeed("neoz", 0.9)).toBe(0.9);

    const neozCold = mapExpressiveCueToProviderAndMix({
      characterSlug: "neoz",
      emotion: "dingin",
    });
    expect(neozCold.postProcessMix.emotion).toBe("cold");
    expect(neozCold.providerPayload.speed).toBe(0.86); // 0.94 - 0.08
    expect(Object.keys(neozCold.providerPayload)).toEqual(["speed"]);
    expect(neozCold.postProcessMix.volumeControlEngine).toBe("ffmpeg");
    expect(neozCold.postProcessMix.pitchControlSupported).toBe(false);
    expect(neozCold.postProcessMix.intonationControlSupported).toBe(false);

    const lowerClamp = mapExpressiveCueToProviderAndMix({
      characterSlug: "neoz",
      baselineSpeed: 0.78,
      emotion: "berbisik", // -0.12 -> 0.66 clamped to 0.75
    });
    expect(lowerClamp.providerPayload.speed).toBe(EXPRESSIVE_SPEED_MIN);

    const upperClamp = mapExpressiveCueToProviderAndMix({
      characterSlug: "yuji",
      baselineSpeed: 1.28,
      emotion: "mendesak", // +0.18 -> 1.46 clamped to 1.35
    });
    expect(upperClamp.providerPayload.speed).toBe(EXPRESSIVE_SPEED_MAX);

    // Unknown emotion through mapExpressiveCueToProviderAndMix propagates warning explicitly
    const unknownMapped = mapExpressiveCueToProviderAndMix({
      characterSlug: "vara",
      emotion: "dramatic_opera",
    });
    expect(unknownMapped.postProcessMix.emotion).toBe("neutral");
    expect(unknownMapped.warning).toContain("dramatic_opera");
    expect(Object.keys(unknownMapped.providerPayload)).toEqual(["speed"]);
  });

  it("C.7 synchronizes DeepSeek prompt, dialogue schema, draft template, and emotion normalization for pauseBeforeMs, pauseAfterMs, and interruptionMode", () => {
    const project: ProjectSummaryRecord = {
      id: PROJECT_ID,
      seriesId: null,
      seriesTitle: "SHAA Chronicles",
      title: "Gerbang Tengah Malam",
      episodeId: null,
      episodeNumber: 1,
      episodeTitle: "Episode 1",
      contentType: "entertainment",
      genres: ["action", "mystery"],
      endingType: "open",
      dialogueLanguage: "id",
      platform: "youtube",
      aspectRatio: "16:9",
      generationResolution: "768P",
      targetResolution: "1080p",
      targetDurationSeconds: 18,
      presenterSlug: null,
      mainCastSlugs: ["neoz", "yuji"],
      ideaPrompt: "Neoz dan Yuji menyelidiki gerbang bercahaya di atap kota.",
      stage: "create",
      createdAt: "2026-12-11T00:00:00.000Z",
      updatedAt: "2026-12-11T00:00:00.000Z",
    };

    const messages = buildCreativeStoryMessages({ project });
    const fullPrompt = messages.map((m) => m.content).join("\n");
    expect(fullPrompt).toContain("pauseBeforeMs");
    expect(fullPrompt).toContain("pauseAfterMs");
    expect(fullPrompt).toContain("interruptionMode");
    expect(fullPrompt).toContain("tight_turn");
    expect(fullPrompt).toContain("overlap_interrupt");
    expect(fullPrompt).toContain("NEVER write SSML");
    for (const em of CANONICAL_DIALOGUE_EMOTIONS) {
      expect(fullPrompt).toContain(em);
    }

    const parsedLine = structuredDialogueLineSchema.parse({
      id: "s1-l1",
      speakerSlug: "yuji",
      speakerName: "Yuji",
      text: "Tunggu dulu, Neoz—itu tuasnya menyala!",
      startSec: 1.5,
      endSec: 3.4,
      emotion: "usil",
      pauseBeforeMs: 0,
      pauseAfterMs: 140,
      interruptionMode: "overlap_interrupt",
    });
    expect(parsedLine.interruptionMode).toBe("overlap_interrupt");
    expect(parsedLine.pauseBeforeMs).toBe(0);

    const draft = buildZeroCostDraftStoryTemplate({ project });
    // Inject an Indonesian alias and an unknown emotion to prove non-silent normalization
    draft.scenes[0]!.dialogueLines[0]!.emotion = "dingin";
    if (draft.scenes[0]!.dialogueLines[1]) {
      draft.scenes[0]!.dialogueLines[1]!.emotion = "alien_static";
    }
    const normalized = normalizeStorySceneDurations(draft, 18, "neoz");
    expect(normalized.scenes[0]!.dialogueLines[0]!.emotion).toBe("cold");
    expect(normalized.scenes[0]!.dialogueLines[0]!.emotionNormalizationWarning).toBeUndefined();
    if (normalized.scenes[0]!.dialogueLines[1]) {
      expect(normalized.scenes[0]!.dialogueLines[1]!.emotion).toBe("neutral");
      expect(normalized.scenes[0]!.dialogueLines[1]!.emotionNormalizationWarning).toContain(
        "alien_static"
      );
      expect(normalized.scenes[0]!.dialogueLines[1]!.interruptionMode).toBe("overlap_interrupt");
    }
  });

  it("D.1–D.6 computes bilingual id-ID/en-US audition readiness strictly from real non-mock voice_auditions and verifies hardcoded language=id removal", () => {
    // 1. Mock English audition MUST NEVER mark en-US as approved or tested
    const mockOnly = computeMascotBilingualAuditionStatus({
      characterSlug: "neoz",
      approvedVoiceId: "Indonesian_BossyLeader",
      isLocked: true,
      auditions: [
        {
          characterSlug: "neoz",
          voiceId: "Indonesian_BossyLeader",
          language: "id",
          provider: "kiosapi_id",
          isMockPreview: false,
          playbackCompletedAt: "2026-12-11T00:00:00.000Z",
          listenedAt: "2026-12-11T00:00:00.000Z",
        },
        {
          characterSlug: "neoz",
          voiceId: "Indonesian_BossyLeader",
          language: "en",
          provider: "mock_preview",
          isMockPreview: true,
          playbackCompletedAt: "2026-12-11T00:01:00.000Z",
          listenedAt: "2026-12-11T00:01:00.000Z",
        },
      ],
    });
    expect(mockOnly.sameVoiceAcrossLanguages).toBe(true);
    expect(mockOnly.idStatus).toBe("approved_real_audition");
    expect(mockOnly.enStatus).toBe("audition_required");
    expect(mockOnly.enRealCompletedAuditionCount).toBe(0);
    expect(mockOnly.mockPreviewAuditionCount).toBe(1);
    expect(mockOnly.testedLanguages).toEqual(["id-ID"]);
    expect(mockOnly.pendingLanguages).toEqual(["en-US"]);
    expect(mockOnly.languageBoostSupported).toBe(false);

    // 2. Real non-mock completed English audition using the EXACT SAME Voice ID unlocks en-US status
    const realBilingual = computeMascotBilingualAuditionStatus({
      characterSlug: "neoz",
      approvedVoiceId: "Indonesian_BossyLeader",
      isLocked: true,
      auditions: [
        {
          characterSlug: "neoz",
          voiceId: "Indonesian_BossyLeader",
          language: "id",
          provider: "kiosapi_id",
          isMockPreview: false,
          playbackCompletedAt: "2026-12-11T00:00:00.000Z",
          listenedAt: "2026-12-11T00:00:00.000Z",
        },
        {
          characterSlug: "neoz",
          voiceId: "Indonesian_BossyLeader",
          language: "en",
          provider: "kiosapi_id",
          isMockPreview: false,
          playbackCompletedAt: "2026-12-11T00:02:00.000Z",
          listenedAt: "2026-12-11T00:02:00.000Z",
        },
      ],
    });
    expect(realBilingual.idStatus).toBe("approved_real_audition");
    expect(realBilingual.enStatus).toBe("approved_real_audition");
    expect(realBilingual.testedLanguages).toEqual(["id-ID", "en-US"]);
    expect(realBilingual.pendingLanguages).toEqual([]);

    // 3. checkBilingualVoiceConsistency stays honest and never invents language_boost
    const preEn = checkBilingualVoiceConsistency({
      characterSlug: "neoz",
      voiceId: "Indonesian_BossyLeader",
      hasEnglishAuditionApproved: false,
    });
    expect(preEn.enSupported).toBe("audition_required");
    expect(preEn.languageBoostSupported).toBe(false);

    const postEn = checkBilingualVoiceConsistency({
      characterSlug: "neoz",
      voiceId: "Indonesian_BossyLeader",
      hasEnglishAuditionApproved: true,
    });
    expect(postEn.enSupported).toBe("approved");
    expect(postEn.languageBoostSupported).toBe(false);

    // 4. Static guard: voice-repository.ts MUST NOT hardcode `.eq("language", "id")` or `language: "id"`
    const repoSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/voice/voice-repository.ts"),
      "utf8"
    );
    expect(repoSource).not.toContain('.eq("language", "id")');
    expect(repoSource).not.toMatch(/language:\s*"id"/);
  });

  it("E & G hydrates approvedSpeed from personality_profile JSONB, applies mascot baseline + emotion delta in mocked Production TTS, enforces idempotency, budget cap, MP3 parser, and zero-zod client bundles", async () => {
    // 1. Mocked Supabase resolveApprovedVoiceForProductionSynthesis reads personality_profile.approvedSpeed
    const rowsByTable: Record<string, Array<Record<string, unknown>>> = {
      projects: [{ id: PROJECT_ID, user_id: OWNER_ID }],
      scenes: [{ id: SCENE_ID, project_id: PROJECT_ID, user_id: OWNER_ID }],
      characters: [
        { id: NEOZ_CHAR_ID, user_id: OWNER_ID, slug: "neoz", name: "Neoz", is_official_mascot: true },
      ],
      voice_profiles: [
        {
          id: NEOZ_PROFILE_ID,
          user_id: OWNER_ID,
          character_id: NEOZ_CHAR_ID,
          version: 2,
          provider: "kiosapi_id",
          model_id: "minimax/speech-2.8-turbo",
          provider_voice_id: "Indonesian_BossyLeader",
          is_locked: true,
          approved_status: "approved",
          approved_at: "2026-12-11T00:00:00.000Z",
          personality_profile: { approvedSpeed: 0.9 },
        },
      ],
    };

    const mockAdmin = {
      from: (table: string) => {
        const filters: Array<{ col: string; val: unknown }> = [];
        const builder: Record<string, unknown> = {
          select: () => builder,
          eq: (col: string, val: unknown) => {
            filters.push({ col, val });
            return builder;
          },
          order: () => builder,
          limit: () => builder,
          maybeSingle: async () => {
            const matched = (rowsByTable[table] ?? []).find((r) =>
              filters.every((f) => r[f.col] === f.val)
            );
            return { data: matched ?? null, error: null };
          },
        };
        return builder;
      },
    } as unknown as SupabaseClient;

    const resolvedVoice = await resolveApprovedVoiceForProductionSynthesis(
      {
        ownerId: OWNER_ID,
        projectId: PROJECT_ID,
        sceneId: SCENE_ID,
        characterSlug: "neoz",
      },
      { adminClient: mockAdmin }
    );
    expect(resolvedVoice.approvedSpeed).toBe(0.9);
    expect(resolvedVoice.baselineSpeed).toBe(0.9);

    // 2. Production TTS handler uses approvedSpeed (0.90) + emotion delta ("dingin" = -0.08 -> 0.82)
    // and enforces exact MP3 duration probe + SHA-256 idempotency + zero unsupported OpenAPI fields
    const mp3Bytes = buildSyntheticMp3Frames(40);
    const probe = probeMp3AudioBytes(mp3Bytes);
    expect(probe.valid).toBe(true);
    expect(probe.frameCount).toBe(40);

    let capturedBody: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(new Uint8Array(mp3Bytes), {
        status: 200,
        headers: {
          "Content-Type": "audio/mpeg",
          "X-Kiosapi-Cost-IDR": "250",
          "X-Kiosapi-Balance-IDR": "99750",
        },
      });
    });

    const adapter = new KiosApiIdAdapter({
      apiKey: "test-isolated-key",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const store = new InMemoryAudioTakeStore();

    const makeReq = () =>
      new NextRequest("http://localhost:3000/api/production/voice/synthesize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          sceneId: SCENE_ID,
          dialogueLineId: "s1-l1",
          characterSlug: "neoz",
          text: "Tetap di belakangku.",
          language: "id",
          responseFormat: "mp3",
          expressive: { emotion: "dingin", pauseBeforeMs: 100, interruptionMode: "tight_turn" },
          maxCapIdr: 5000,
        }),
      });

    const firstRes = await handleProductionVoiceSynthesize(makeReq(), {
      requireOwner: async () => ({
        ok: true,
        ownerId: OWNER_ID,
        ownerEmail: "owner@shaa.test",
      }),
      checkRateLimit: () => ({ allowed: true, limit: 20, remaining: 20, retryAfterSec: 0 }),
      allowPaidVoiceGeneration: true,
      resolveApprovedVoice: async () => resolvedVoice,
      createStore: () => store,
      createAdapter: () => adapter,
      getSpendingCapIdr: () => 50_000,
      shouldPersistLogs: () => false,
    });
    expect(firstRes.status).toBe(201);
    const firstJson = (await firstRes.json()) as Record<string, unknown>;
    expect(firstJson.approvedSpeed).toBe(0.9);
    expect(firstJson.baselineSpeed).toBe(0.9);
    expect(firstJson.emotionNormalizationWarning).toBeNull();
    expect(capturedBody).not.toBeNull();
    expect(capturedBody!.speed).toBe(0.82); // 0.90 + (-0.08)
    expect("emotion" in capturedBody!).toBe(false);
    expect("pitch" in capturedBody!).toBe(false);
    expect("intonation" in capturedBody!).toBe(false);
    expect("language_boost" in capturedBody!).toBe(false);

    // Second identical call reuses idempotent take at Rp 0 with zero extra fetch calls
    const secondRes = await handleProductionVoiceSynthesize(makeReq(), {
      requireOwner: async () => ({
        ok: true,
        ownerId: OWNER_ID,
        ownerEmail: "owner@shaa.test",
      }),
      checkRateLimit: () => ({ allowed: true, limit: 20, remaining: 19, retryAfterSec: 0 }),
      allowPaidVoiceGeneration: true,
      resolveApprovedVoice: async () => resolvedVoice,
      createStore: () => store,
      createAdapter: () => adapter,
      getSpendingCapIdr: () => 50_000,
      shouldPersistLogs: () => false,
    });
    expect(secondRes.status).toBe(200);
    const secondJson = (await secondRes.json()) as Record<string, unknown>;
    expect(secondJson.deduplicated).toBe(true);
    expect(secondJson.billedCostIdr).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Budget cap fail-closed verification
    const overCapEstimate = estimateVoiceBatchWithCapIdr({
      items: [
        {
          itemId: "line-1",
          characterSlug: "neoz",
          voiceId: "Indonesian_BossyLeader",
          modelId: "minimax/speech-2.8-hd",
          language: "id",
          text: "A".repeat(1000),
        },
      ],
      maxCapIdr: 1000,
    });
    expect(() => assertVoiceBudgetCap(overCapEstimate)).toThrow(/budget cap exceeded/i);

    // Deterministic SHA-256 idempotency hash changes when speed changes
    const h1 = computeVoiceSynthesisIdempotencyKey({
      userId: OWNER_ID,
      scopeId: PROJECT_ID,
      cueId: "s1-l1",
      voiceId: "Indonesian_BossyLeader",
      modelId: "minimax/speech-2.8-turbo",
      language: "id",
      text: "Tetap di belakangku.",
      speed: 0.82,
    });
    const h2 = computeVoiceSynthesisIdempotencyKey({
      userId: OWNER_ID,
      scopeId: PROJECT_ID,
      cueId: "s1-l1",
      voiceId: "Indonesian_BossyLeader",
      modelId: "minimax/speech-2.8-turbo",
      language: "id",
      text: "Tetap di belakangku.",
      speed: 0.94,
    });
    expect(h1).not.toBe(h2);

    // Default production gate stays fail-closed (HTTP 403) when allowPaidVoiceGeneration is omitted
    const blockedRes = await handleProductionVoiceSynthesize(makeReq(), {
      requireOwner: async () => ({
        ok: true,
        ownerId: OWNER_ID,
        ownerEmail: "owner@shaa.test",
      }),
      checkRateLimit: () => ({ allowed: true, limit: 20, remaining: 18, retryAfterSec: 0 }),
    });
    expect(blockedRes.status).toBe(403);
    expect(blockedRes).toBeInstanceOf(NextResponse);

    // SynthesizeOrReuseAudioTake also fail-closes live_paid when flag is false
    await expect(
      synthesizeOrReuseAudioTake(
        {
          userId: OWNER_ID,
          projectId: PROJECT_ID,
          dialogueLineId: "s1-l2",
          characterSlug: "neoz",
          voiceId: "Indonesian_BossyLeader",
          modelId: "minimax/speech-2.8-turbo",
          text: "Jangan gegabah.",
          executionMode: "live_paid",
        },
        { store }
      )
    ).rejects.toThrow(/PAID_VOICE_GENERATION_ENABLED=false/i);

    // 3. Production TTS UI helper surfaces resolvedSpeed + emotionNormalizationWarning + paid gate block
    const uiSnapshot = {
      paidVideoGenerationEnabled: false,
      paidVoiceGenerationEnabled: false,
      phase4TablesReady: true,
      activeVideoProvider: "kiosapi",
      activeVideoProviderStatus: "primary_active",
      ffmpegAvailable: true,
      ffmpegVersion: "9.1",
      ffmpegInstallHint: "",
      availableProjects: [],
      stage3CreativeApprovalStatus: "approved",
      stage4CharactersApproved: true,
      project: {
        id: PROJECT_ID,
        title: "Pilot",
        episodeTitle: "Ep 1",
        episodeNumber: 1,
        storySummary: "Test",
        genres: ["action"],
        platform: "youtube",
        presenterSlug: null,
        dialogueLanguage: "id",
        aspectRatio: "16:9",
        targetResolution: "1080p",
        targetDurationSeconds: 12,
      },
      scenes: [
        {
          sceneId: SCENE_ID,
          sceneNumber: 1,
          title: "Gerbang",
          durationSeconds: 6,
          promptVisual: "Rooftop",
          cameraDirection: "Push",
          environmentLock: "Rooftop",
          continuityNotes: "",
          characterSlugs: ["neoz"],
          dialogueCues: [
            {
              id: "line-unknown-em",
              speakerSlug: "neoz",
              speakerName: "Neoz",
              text: "Jangan mendekat.",
              language: "id",
              startSec: 0.5,
              endSec: 2.5,
              emotion: "cyber_whisper_unknown",
              interruptionMode: "tight_turn",
            },
          ],
          audioDirection: {
            mood: "tense",
            bgmCue: "",
            sfxCues: [],
            ambientCue: "",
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
          visualSummary: "Neoz",
          accentHex: "#7C3AED",
          referenceStoragePath: null,
          referenceSignedUrl: null,
          voiceApproved: true,
          voiceProfileId: NEOZ_PROFILE_ID,
          voiceVersion: 2,
          providerVoiceId: "Indonesian_BossyLeader",
          voiceModelId: "minimax/speech-2.8-turbo",
          approvedSpeed: 0.9,
          baselineSpeed: 0.9,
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
      voiceAudioTakes: [],
      voicePresetConflicts: [],
      voiceReadiness: { ready: true, status: "ready", missingSpeakers: [] },
      audioSyncDiagnostics: {
        targetLufs: -14,
        warnings: [],
        errors: [],
        lipSyncStatus: "data_unavailable",
      },
    } as ProductionRoomSnapshot;

    const uiCues = buildInitialProductionVoiceCueStates(uiSnapshot);
    expect(uiCues).toHaveLength(1);
    expect(uiCues[0]?.canonicalEmotion).toBe("neutral");
    expect(uiCues[0]?.emotionNormalizationWarning).toContain("cyber_whisper_unknown");
    expect(uiCues[0]?.baselineSpeed).toBe(0.9);
    expect(uiCues[0]?.resolvedSpeed).toBe(0.9);
    const block = getVoiceLineBlockInfo({
      cue: uiCues[0]!,
      paidVoiceGenerationEnabled: false,
      effectiveCapIdr: 50_000,
      lang: "id",
    });
    expect(block?.code).toBe("paid_gate_off");

    // 4. Client bundle zero-zod guard on Voice Identity & Production TTS client modules
    for (const relPath of [
      "src/lib/voice/presets.ts",
      "src/lib/voice/expressive-cues.ts",
      "src/lib/production/voice-tts-client.ts",
      "src/components/VoiceAuditionStudio.tsx",
      "src/components/ProductionVoiceTtsPanel.tsx",
    ]) {
      const src = fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
      expect(src).not.toMatch(/from\s+["']zod["']/);
    }
  });
});
