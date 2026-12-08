import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildCreativeStoryMessages,
  buildZeroCostDraftStoryTemplate,
  filterProtectedNewCharacters,
} from "@/lib/creative/creative-service";
import type { ProjectSummaryRecord } from "@/lib/creative/types";
import {
  assertApprovedIdentityNotOverwritten,
  assertDistinctMascotVoiceIds,
  buildCharacterDialogueStylePrompt,
  buildCharacterDraftDialogueLine,
  CHARACTER_IDENTITY_BIBLE,
  CHARACTER_IDENTITY_BIBLE_REQUIRED_FIELDS,
  CHARACTER_PERSONALITY_BIBLE,
  CHARACTER_REFERENCE_REVIEWS,
  CHARACTER_RELATIONSHIP_DYNAMICS,
  checkDistinctMascotVoiceIds,
  FINAL_OWNER_PERSONALITY_DIRECTIVES,
  getRelationshipDynamicsForCast,
  PERSONALITY_BIBLE_REQUIRED_FIELDS,
  PRIVATE_REFERENCE_STORAGE_PROPOSAL,
  resolveCharacterActingDirection,
} from "@/lib/mascots/character-identity-bible";
import { getOfficialMascot, OFFICIAL_MASCOTS, type MascotSlug } from "@/lib/mascots/official-mascots";
import { planEpisodeClips } from "@/lib/production/clip-planner";
import { buildSceneVoiceTimeline } from "@/lib/production/voice-integration";
import { buildStudioSystemPrefix } from "@/lib/providers/sumopod-deepseek";
import { KIOSAPI_ID_INDONESIAN_VOICE_PRESETS } from "@/lib/providers/voice-presets";
import { PAID_VIDEO_GENERATION_ENABLED } from "@/lib/video/types";
import {
  buildAudioDerivedLipSyncDirective,
  buildLocalizedDialogueUnit,
  checkSubtitleTimingCompatibility,
  ELEVENLABS_COMPATIBILITY_ASSESSMENT,
  KIOSAPI_ID_TTS_CAPABILITY_AUDIT,
  NATURAL_INDONESIAN_LOCALIZATION_EXAMPLES,
  switchDialogueUnitLanguage,
} from "@/lib/voice/localization";
import { isVerifiedIndonesianVoiceId, PAID_VOICE_GENERATION_ENABLED } from "@/lib/voice/presets";

const REPO_ROOT = process.cwd();

function makeProject(overrides: Partial<ProjectSummaryRecord> = {}): ProjectSummaryRecord {
  return {
    id: "proj-test-identity-1",
    seriesId: null,
    seriesTitle: "SHAA Test Series",
    episodeId: null,
    episodeNumber: 1,
    episodeTitle: "Episode 1",
    title: "Misteri Gerbang Malam",
    ideaPrompt: "Sebuah sinyal misterius muncul di atap kota tepat sebelum hujan turun.",
    contentType: "entertainment",
    genres: ["Action", "Mystery"],
    platform: "youtube",
    aspectRatio: "16:9",
    targetResolution: "1080p",
    generationResolution: "768P",
    targetDurationSeconds: 18,
    dialogueLanguage: "id",
    endingType: "complete",
    presenterSlug: null,
    mainCastSlugs: ["neoz", "vara", "yuji"],
    lockedCharacterSlugs: [],
    stage: "draft",
    createdAt: "2026-12-07T00:00:00Z",
    updatedAt: "2026-12-07T00:00:00Z",
    ...overrides,
  };
}

describe("Character Identity Bible, Reference Review & Voice Distinctness", () => {
  it("exposes all 18 required Character Identity Bible fields for Neoz, Vara, and Yuji without auto-locking voices", () => {
    for (const slug of ["neoz", "vara", "yuji"] as const) {
      const record = CHARACTER_IDENTITY_BIBLE[slug];
      for (const field of CHARACTER_IDENTITY_BIBLE_REQUIRED_FIELDS) {
        expect(record).toHaveProperty(field);
      }
      expect(record.character_slug).toBe(slug);
      expect(record.voice_provider).toBe("kiosapi_id");
      expect(record.voice_model).toBe("minimax/speech-2.8-turbo");
      // NEVER auto-lock any Voice ID
      expect(record.voice_id).toBeNull();
      expect(record.spoken_language).toBe("id-ID");
      expect(record.voice_identity_status).toBe("pending_owner_audition_approval");
      expect(record.owner_approval_status).not.toBe("approved_locked");
      expect(record.visual_reference_asset.publicExposureAllowed).toBe(false);
      expect(record.visual_reference_asset.gitCommitAllowed).toBe(false);
      expect(record.voice_reference_asset.publicExposureAllowed).toBe(false);
      expect(record.voice_reference_asset.gitCommitAllowed).toBe(false);
    }
  });

  it("preserves original v1 OFFICIAL_MASCOTS canon untouched while recording v2 review diffs & license alerts", () => {
    expect(getOfficialMascot("neoz").accentHex).toBe("#7C3AED");
    expect(getOfficialMascot("vara").accentHex).toBe("#EC4899");
    expect(getOfficialMascot("yuji").accentHex).toBe("#F59E0B");
    expect(OFFICIAL_MASCOTS).toHaveLength(3);

    // Yuji watermark / QR overlay alert
    const yujiRev = CHARACTER_REFERENCE_REVIEWS.yuji;
    expect(yujiRev.visualAsset.licenseReviewStatus).toBe("watermark_detected_needs_clean_source");
    expect(yujiRev.visualAsset.watermarkNotes?.toLowerCase()).toContain("free brushes");
    expect(yujiRev.detectedVisualDifferences.length).toBeGreaterThanOrEqual(4);

    // Vara copyright watermark + prompt-vs-image mismatch alert
    const varaRev = CHARACTER_REFERENCE_REVIEWS.vara;
    expect(varaRev.ownerApprovalStatus).toBe("rejected_needs_replacement");
    expect(varaRev.visualAsset.licenseReviewStatus).toBe("copyright_watermark_blocked");
    expect(varaRev.visualAsset.watermarkNotes).toContain("WARLOII.DEVIANTART.COM");
    expect(varaRev.visualAsset.promptMatchStatus).toBe("mismatch_with_prompt_description");

    // Vara replacement active audio & superseded earlier Indonesian MP3
    expect(varaRev.activeVoiceAsset.intakeFilename).toBe("uploaded_media_1796686978770.mp3");
    expect(varaRev.activeVoiceAsset.byteSize).toBe(278404);
    expect(varaRev.activeVoiceAsset.status).toBe("active_candidate_pending_review");
    expect(varaRev.supersededVoiceAssets).toHaveLength(1);
    expect(varaRev.supersededVoiceAssets[0]?.intakeFilename).toBe(
      "uploaded_media_2_1796686682997.mp3"
    );
    expect(varaRev.supersededVoiceAssets[0]?.status).toBe("superseded_inactive");

    // Neoz red-jacket v2 candidate recorded cleanly
    const neozRev = CHARACTER_REFERENCE_REVIEWS.neoz;
    expect(neozRev.visualAsset.intakeFilename).toBe("media_1796686660706_ed3dea28.jpg");
    expect(neozRev.visualAsset.promptMatchStatus).toBe("matches_prompt_description");
    expect(neozRev.activeVoiceAsset.intakeFilename).toBe("uploaded_media_1_1796686682997.mp3");
  });

  it("recommends mutually distinct, verified MiniMax Indonesian presets and rejects duplicate/unverified Voice IDs", () => {
    const recommended: Record<MascotSlug, string> = {
      neoz: CHARACTER_IDENTITY_BIBLE.neoz.recommended_builtin_voice_id,
      vara: CHARACTER_IDENTITY_BIBLE.vara.recommended_builtin_voice_id,
      yuji: CHARACTER_IDENTITY_BIBLE.yuji.recommended_builtin_voice_id,
    };

    expect(isVerifiedIndonesianVoiceId(recommended.neoz)).toBe(true);
    expect(isVerifiedIndonesianVoiceId(recommended.vara)).toBe(true);
    expect(isVerifiedIndonesianVoiceId(recommended.yuji)).toBe(true);
    expect(new Set(Object.values(recommended)).size).toBe(3);
    expect(() => assertDistinctMascotVoiceIds(recommended)).not.toThrow();

    // Reject duplicate Voice IDs between Neoz and Yuji
    expect(() =>
      assertDistinctMascotVoiceIds({
        neoz: "Indonesian_BossyLeader",
        vara: "Indonesian_CalmWoman",
        yuji: "Indonesian_BossyLeader",
      })
    ).toThrow(/Distinct Voice ID violation/);

    // Reject invented / unverified ElevenLabs-style Voice ID
    const unverified = checkDistinctMascotVoiceIds({
      neoz: "elevenlabs_fake_custom_id_123",
    });
    expect(unverified.valid).toBe(false);
    expect(unverified.unverifiedVoiceIds).toContain("elevenlabs_fake_custom_id_123");
  });

  it("blocks silent overwriting of owner-approved Character Identity Bible entries", () => {
    const base = {
      hair: "Dark obsidian hair",
      eyes: "Dark-violet eyes",
      outfit: "Black/purple coat",
      personality: "The Cold Rebel",
      voice_id: "Indonesian_BossyLeader",
    };

    // Unapproved silent mutation throws
    expect(() =>
      assertApprovedIdentityNotOverwritten({
        characterSlug: "neoz",
        existingApprovalStatus: "approved_locked",
        existingVersion: 1,
        existingSnapshot: base,
        incomingSnapshot: { ...base, hair: "Blonde hair" },
      })
    ).toThrow(/Identity Lock Violation/);

    // Explicit approval WITHOUT version bump still throws
    expect(() =>
      assertApprovedIdentityNotOverwritten({
        characterSlug: "neoz",
        existingApprovalStatus: "approved_locked",
        existingVersion: 1,
        existingSnapshot: base,
        incomingSnapshot: { ...base, hair: "Undercut black spiky hair" },
        explicitOwnerApproval: true,
        nextVersion: 1,
      })
    ).toThrow(/Identity Lock Violation/);

    // Explicit owner approval WITH version bump succeeds
    expect(() =>
      assertApprovedIdentityNotOverwritten({
        characterSlug: "neoz",
        existingApprovalStatus: "approved_locked",
        existingVersion: 1,
        existingSnapshot: base,
        incomingSnapshot: { ...base, hair: "Undercut black spiky hair" },
        explicitOwnerApproval: true,
        nextVersion: 2,
      })
    ).not.toThrow();
  });
});

describe("18-Field Personality Bible, Relationship Dynamics & Acting Engine", () => {
  it("contains all 18 personality dimensions with explicit provenance and keeps unapproved lore pending", () => {
    expect(CHARACTER_PERSONALITY_BIBLE.neoz.archetypeTitle).toBe("The Cold Rebel");
    expect(CHARACTER_PERSONALITY_BIBLE.vara.archetypeTitle).toBe("The Gentle Heart");
    expect(CHARACTER_PERSONALITY_BIBLE.yuji.archetypeTitle).toBe("The Energetic Friend");

    for (const slug of ["neoz", "vara", "yuji"] as const) {
      const entry = CHARACTER_PERSONALITY_BIBLE[slug];
      for (const field of PERSONALITY_BIBLE_REQUIRED_FIELDS) {
        expect(entry.fields[field]).toBeDefined();
        expect(["owner_approved", "proposed_pending_approval", "needs_owner_approval"]).toContain(
          entry.fields[field].status
        );
      }
      // Unapproved backstory / trauma / fears / goals / weaknesses NEVER auto-canonized
      expect(entry.fields.motivations.status).toBe("needs_owner_approval");
      expect(entry.fields.goals.status).toBe("needs_owner_approval");
      expect(entry.fields.weaknesses.status).toBe("needs_owner_approval");
      expect(entry.fields.fearsAndConcerns.status).toBe("needs_owner_approval");
      // Owner-approved final personality decisions resolved cleanly with no re-approval prompt
      expect(entry.fields.secondaryTraits.status).toBe("owner_approved");
      expect(entry.fields.secondaryTraits.reviewQuestion).toBeUndefined();
      expect(entry.fields.relationshipBehavior.status).toBe("owner_approved");
      expect(entry.fields.relationshipBehavior.reviewQuestion).toBeUndefined();
    }

    // Zero romantic relationships, zero flirting, zero romantic subtext, zero invented history
    for (const rel of Object.values(CHARACTER_RELATIONSHIP_DYNAMICS)) {
      expect(rel.provenance).toBe("owner_approved");
      expect(rel.relationshipType).toBe("platonic_friends_and_teammates");
      expect(rel.romanticRelationshipApproved).toBe(false);
      expect(rel.flirtingAllowed).toBe(false);
      expect(rel.romanticSubtextAllowed).toBe(false);
      expect(rel.unapprovedBackstoryAllowed).toBe(false);
    }
  });

  it("locks FINAL OWNER DIRECTIVE (NEOZ — KEEP, VARA — SOFTEN, YUJI — CHAOS, NO ROMANCE) without touching visual designs", () => {
    expect(FINAL_OWNER_PERSONALITY_DIRECTIVES.status).toBe("OWNER-APPROVED — FINAL");
    expect(FINAL_OWNER_PERSONALITY_DIRECTIVES.reapprovalRequired).toBe(false);
    expect(FINAL_OWNER_PERSONALITY_DIRECTIVES.decisions).toEqual({
      neoz: "KEEP",
      vara: "SOFTEN",
      yuji: "CHAOS",
      neozVaraRelationship: "NO_ROMANCE",
    });
    expect(FINAL_OWNER_PERSONALITY_DIRECTIVES.visualBoundary).toEqual({
      visualDesignsChanged: false,
      v1VisualCanonPreserved: true,
      v2VisualCandidatesApproved: false,
    });

    // 1. NEOZ — KEEP: cold, mysterious, judes/sharp-tongued, easily annoyed, secretly caring through actions
    const neozBible = CHARACTER_PERSONALITY_BIBLE.neoz;
    expect(neozBible.fields.corePersonality.summary.toLowerCase()).toContain("judes");
    expect(neozBible.fields.corePersonality.summary.toLowerCase()).toContain("easily annoyed");
    expect(neozBible.fields.corePersonality.summary.toLowerCase()).toContain("secretly");
    expect(neozBible.fields.emotionalResponses.status).toBe("owner_approved");
    expect(neozBible.speakingStyle.id.toLowerCase()).toContain("ketus");
    expect(neozBible.speakingStyle.id.toLowerCase()).toContain("mudah kesal");

    // 2. VARA — SOFTEN: warm, elegant, mature, wise, cheerful, supportive; teasing NOT dominant
    const varaMascot = getOfficialMascot("vara");
    expect(varaMascot.personality.id).not.toContain("Suka menggoda Neoz");
    expect(varaMascot.personality.en).not.toContain("Loves teasing Neoz");
    expect(varaMascot.tagline.id.toLowerCase()).toContain("ceria");
    expect(varaMascot.tagline.id.toLowerCase()).toContain("suportif");
    const varaBible = CHARACTER_PERSONALITY_BIBLE.vara;
    expect(varaBible.fields.senseOfHumor.status).toBe("owner_approved");
    expect(varaBible.fields.secondaryTraits.summary.toLowerCase()).toContain("never a dominant trait");
    expect(varaBible.speakingStyle.avoid.join(" ").toLowerCase()).toContain("frequent teasing");

    // 3. YUJI — CHAOS: energetic, mischievous (usil), playful, friendly non-malicious scene-grounded chaos
    const yujiBible = CHARACTER_PERSONALITY_BIBLE.yuji;
    expect(yujiBible.fields.corePersonality.summary.toLowerCase()).toContain("usil");
    expect(yujiBible.fields.corePersonality.summary.toLowerCase()).toContain("chaos");
    expect(yujiBible.fields.corePersonality.summary.toLowerCase()).toContain("friendly");
    expect(yujiBible.fields.senseOfHumor.status).toBe("owner_approved");
    expect(yujiBible.speakingStyle.avoid.join(" ").toLowerCase()).toContain("malicious");
    expect(yujiBible.speakingStyle.avoid.join(" ").toLowerCase()).toContain("nonstop talking");

    // 4. NO ROMANCE between Neoz & Vara in system prefix, dynamics, and prompts
    const sysPrefix = buildStudioSystemPrefix("Test task").toLowerCase();
    expect(sysPrefix).toContain("strictly platonic");
    expect(sysPrefix).toContain("zero romance");
    expect(sysPrefix).toContain("zero flirting");
    expect(sysPrefix).toContain("zero romantic subtext");

    const pairMsgs = buildCreativeStoryMessages({
      project: makeProject({ mainCastSlugs: ["neoz", "vara"], dialogueLanguage: "id" }),
    });
    const combinedPairPrompt = `${pairMsgs[0]!.content}\n${pairMsgs[1]!.content}`.toLowerCase();
    expect(combinedPairPrompt).toContain("no romance");
    expect(combinedPairPrompt).toContain("platonic");
    expect(combinedPairPrompt).toContain("zero flirting");
    expect(combinedPairPrompt).toContain("love confessions");

    // 5. Strict visual immutability: v1 visuals untouched & v2 reference candidates remain unapproved
    const neozM = getOfficialMascot("neoz");
    const yujiM = getOfficialMascot("yuji");
    expect(neozM.visual.hair).toBe("Dark obsidian layered anime hair with slight bangs framing the eyes");
    expect(neozM.visual.eyes).toBe("Sharp narrow dark-violet eyes with restrained, observant gaze");
    expect(neozM.visual.outfit).toBe("Dark tailored jacket/coat with matte black layers and deep purple trim accents");
    expect(varaMascot.visual.hair).toBe("Long flowing silk-like anime hair with soft pink highlights or ribbon accent");
    expect(varaMascot.visual.eyes).toBe("Expressive rose-tinted luminous eyes with gentle curved lashes");
    expect(varaMascot.visual.outfit).toBe("Refined modern-cinematic outfit in dark/cream tones highlighted with elegant pink accents");
    expect(yujiM.visual.hair).toBe("Messy dynamic chestnut-brown anime hair with energetic spikes");
    expect(yujiM.visual.eyes).toBe("Bright amber-gold eyes sparkling with curiosity and mischief");
    expect(yujiM.visual.outfit).toBe("Sporty casual streetwear jacket/hoodie with vivid yellow accents");
    expect(CHARACTER_REFERENCE_REVIEWS.neoz.ownerApprovalStatus).toBe("pending_owner_approval");
    expect(CHARACTER_REFERENCE_REVIEWS.yuji.ownerApprovalStatus).toBe("pending_owner_approval");
    expect(CHARACTER_REFERENCE_REVIEWS.vara.ownerApprovalStatus).toBe("rejected_needs_replacement");
    expect(CHARACTER_IDENTITY_BIBLE.neoz.owner_approval_status).toBe("pending_owner_approval");
    expect(CHARACTER_IDENTITY_BIBLE.yuji.owner_approval_status).toBe("pending_owner_approval");
    expect(CHARACTER_IDENTITY_BIBLE.vara.owner_approval_status).toBe("rejected_needs_replacement");
  });

  it("applies Neoz annoyance toward Yuji's chaos, Yuji active mischief, and strictly platonic Neoz+Vara cues across every beat and language", () => {
    const beats = ["hook", "development", "climax", "cliffhanger", "resolution"] as const;
    const forbiddenRomancePattern =
      /\b(cinta|sayangku|pacar|kekasih|romantis|cemburu|flirt|darling|sweetheart|love you|crush|kiss|romance)\b/i;

    for (const lang of ["id", "en"] as const) {
      for (const beat of beats) {
        // Neoz + Vara dialogue across EVERY beat stays strictly non-romantic & non-flirtatious
        const neozWithVara = buildCharacterDraftDialogueLine({
          slug: "neoz",
          role: "partner",
          beatRole: beat,
          language: lang,
          projectTitle: "Operasi Senja",
          ideaSnippet: "Menyelidiki sinyal di menara utara",
          partnerOrLeadName: "Vara",
          partnerOrLeadSlug: "vara",
        });
        const varaWithNeoz = buildCharacterDraftDialogueLine({
          slug: "vara",
          role: "partner",
          beatRole: beat,
          language: lang,
          projectTitle: "Operasi Senja",
          ideaSnippet: "Menyelidiki sinyal di menara utara",
          partnerOrLeadName: "Neoz",
          partnerOrLeadSlug: "neoz",
        });
        expect(neozWithVara.text).not.toMatch(forbiddenRomancePattern);
        expect(varaWithNeoz.text).not.toMatch(forbiddenRomancePattern);
        expect(neozWithVara.text).not.toBe(varaWithNeoz.text);

        // Solo lead lines across ALL 5 beats remain mutually distinct across Neoz, Vara, Yuji
        const lNeoz = buildCharacterDraftDialogueLine({
          slug: "neoz",
          role: "lead",
          beatRole: beat,
          language: lang,
          projectTitle: "Operasi Senja",
          ideaSnippet: "Menyelidiki sinyal di menara utara",
        });
        const lVara = buildCharacterDraftDialogueLine({
          slug: "vara",
          role: "lead",
          beatRole: beat,
          language: lang,
          projectTitle: "Operasi Senja",
          ideaSnippet: "Menyelidiki sinyal di menara utara",
        });
        const lYuji = buildCharacterDraftDialogueLine({
          slug: "yuji",
          role: "lead",
          beatRole: beat,
          language: lang,
          projectTitle: "Operasi Senja",
          ideaSnippet: "Menyelidiki sinyal di menara utara",
        });
        expect(new Set([lNeoz.text, lVara.text, lYuji.text]).size).toBe(3);
      }

      // Neoz reacts with natural annoyance when paired with Yuji outside climax
      const neozAnnoyed = buildCharacterDraftDialogueLine({
        slug: "neoz",
        role: "partner",
        beatRole: "development",
        language: lang,
        projectTitle: "Operasi Senja",
        ideaSnippet: "Panel listrik menyala tiba-tiba",
        partnerOrLeadName: "Yuji",
        partnerOrLeadSlug: "yuji",
      });
      expect(neozAnnoyed.emotion).toBe("annoyed");

      // Yuji shows playful mischievous chaos when reacting to Neoz outside climax
      const yujiChaos = buildCharacterDraftDialogueLine({
        slug: "yuji",
        role: "partner",
        beatRole: "development",
        language: lang,
        projectTitle: "Operasi Senja",
        ideaSnippet: "Panel listrik menyala tiba-tiba",
        partnerOrLeadName: "Neoz",
        partnerOrLeadSlug: "neoz",
      });
      expect(yujiChaos.emotion).toBe("mischievous");
    }

    // Acting Engine: partner-aware cues for Neoz+Yuji, Yuji development chaos, and platonic Neoz+Vara
    const neozWithYujiAct = resolveCharacterActingDirection("neoz", {
      beatRole: "development",
      hasPartner: true,
      partnerNames: ["Yuji"],
      partnerSlugs: ["yuji"],
    });
    expect(neozWithYujiAct.expression.toLowerCase()).toContain("exasperated");
    expect(neozWithYujiAct.gestures.toLowerCase()).toContain("exhale");

    const yujiDevAct = resolveCharacterActingDirection("yuji", {
      beatRole: "development",
      hasPartner: true,
      partnerNames: ["Neoz"],
      partnerSlugs: ["neoz"],
    });
    expect(yujiDevAct.expression.toLowerCase()).toContain("cheeky");
    expect(yujiDevAct.gestures.toLowerCase()).toContain("not idle chatter");

    const neozVaraClipPlan = planEpisodeClips({
      runKey: "platonic-pair-check",
      targetDurationSeconds: 6,
      exportResolution: "1080p",
      generationResolution: "768P",
      scenes: [
        {
          sceneId: "sc-nv",
          sceneNumber: 1,
          title: "Scene 1: Development",
          durationSeconds: 6,
          promptVisual: "Rooftop briefing at twilight.",
          cameraDirection: "Medium two-shot",
          environmentLock: "Rooftop",
          continuityNotes: "",
          characterSlugs: ["neoz", "vara"],
          dialogueCues: [],
          audioDirection: {
            mood: "focused",
            bgmCue: "Minimal synth",
            sfxCues: [],
            ambientCue: "Night wind",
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
    expect(neozVaraClipPlan.clips[0]!.promptVisual.toLowerCase()).toContain(
      "strictly platonic teammate framing"
    );

    // Multi-scene draft story for Neoz + Vara contains zero romantic/flirtatious lines
    const nvDraft = buildZeroCostDraftStoryTemplate({
      project: makeProject({
        mainCastSlugs: ["neoz", "vara"],
        targetDurationSeconds: 24,
        dialogueLanguage: "id",
      }),
    });
    for (const scene of nvDraft.scenes) {
      for (const line of scene.dialogueLines) {
        expect(line.text).not.toMatch(forbiddenRomancePattern);
      }
    }
  });

  it("produces unmistakably distinct dialogue lines for Neoz, Vara, and Yuji in both Indonesian and English", () => {
    for (const lang of ["id", "en"] as const) {
      const neozStory = buildZeroCostDraftStoryTemplate({
        project: makeProject({ mainCastSlugs: ["neoz"], dialogueLanguage: lang }),
      });
      const varaStory = buildZeroCostDraftStoryTemplate({
        project: makeProject({ mainCastSlugs: ["vara"], dialogueLanguage: lang }),
      });
      const yujiStory = buildZeroCostDraftStoryTemplate({
        project: makeProject({ mainCastSlugs: ["yuji"], dialogueLanguage: lang }),
      });

      const neozHook = neozStory.scenes[0]!.dialogueLines[0]!.text;
      const varaHook = varaStory.scenes[0]!.dialogueLines[0]!.text;
      const yujiHook = yujiStory.scenes[0]!.dialogueLines[0]!.text;

      expect(new Set([neozHook, varaHook, yujiHook]).size).toBe(3);

      const neozEnd = neozStory.scenes.at(-1)!.dialogueLines[0]!.text;
      const varaEnd = varaStory.scenes.at(-1)!.dialogueLines[0]!.text;
      const yujiEnd = yujiStory.scenes.at(-1)!.dialogueLines[0]!.text;
      expect(new Set([neozEnd, varaEnd, yujiEnd]).size).toBe(3);
    }
  });

  it("preserves personality & speaking identity across language switch (id <-> en) and never injects unselected mascots", () => {
    const idPrompt = buildCharacterDialogueStylePrompt("neoz", "id-ID");
    const enPrompt = buildCharacterDialogueStylePrompt("neoz", "en-US");
    expect(idPrompt.archetypeTitle).toBe(enPrompt.archetypeTitle);
    expect(idPrompt.personalityDirective).toBe(enPrompt.personalityDirective);
    expect(idPrompt.actingSubtlety).toBe(enPrompt.actingSubtlety);
    expect(idPrompt.voiceIdentityInvariant).toBe(true);

    // Solo Vara project must NOT leak Neoz or Yuji into user prompt, localization rules, scenes, or clips
    const soloVaraProject = makeProject({
      presenterSlug: null,
      mainCastSlugs: ["vara"],
      dialogueLanguage: "id",
    });
    const msgs = buildCreativeStoryMessages({ project: soloVaraProject });
    const userPrompt = msgs[1]!.content.toLowerCase();
    expect(userPrompt).toContain("vara");
    expect(userPrompt).not.toContain("neoz");
    expect(userPrompt).not.toContain("yuji");

    const draft = buildZeroCostDraftStoryTemplate({ project: soloVaraProject });
    for (const scene of draft.scenes) {
      expect(scene.characterSlugs).toEqual(["vara"]);
      for (const line of scene.dialogueLines) {
        expect(line.speakerSlug).toBe("vara");
      }
    }

    // Official mascot protection remains active
    const filtered = filterProtectedNewCharacters([
      {
        slug: "neoz",
        name: "Evil Neoz",
        role: "antagonist",
        description: "Attempted overwrite",
        faceSpec: "Angular",
        hairSpec: "Blonde",
        eyeSpec: "Green",
        bodyProportions: "Average",
        outfitSpec: "White suit",
        accessoriesSpec: "None",
        personalitySpec: "Loud",
        accentColor: "#00FF00",
      },
      {
        slug: "kai_rival",
        name: "Kai",
        role: "supporting",
        description: "Investigative reporter",
        faceSpec: "Sharp",
        hairSpec: "Short dark brown",
        eyeSpec: "Hazel",
        bodyProportions: "Lean",
        outfitSpec: "Green jacket",
        accessoriesSpec: "Press badge",
        personalitySpec: "Sharp journalist",
        accentColor: "#10B981",
      },
    ]);
    expect(filtered.strippedOfficialSlugs).toEqual(["neoz"]);
    expect(filtered.allowed.map((c) => c.slug)).toEqual(["kai_rival"]);
  });

  it("activates relationship dynamics strictly for selected pairs without overwriting character identity", () => {
    expect(getRelationshipDynamicsForCast(["vara"])).toEqual([]);
    const nv = getRelationshipDynamicsForCast(["neoz", "vara"]);
    expect(nv).toHaveLength(1);
    expect(nv[0]).toContain("Neoz & Vara");
    expect(nv[0]).not.toContain("Yuji");

    const ny = getRelationshipDynamicsForCast(["neoz", "yuji"]);
    expect(ny).toHaveLength(1);
    expect(ny[0]).toContain("Neoz & Yuji");
    expect(ny[0]).not.toContain("Vara");

    const trio = getRelationshipDynamicsForCast(["neoz", "vara", "yuji"]);
    expect(trio).toHaveLength(4);
    expect(trio.at(-1)).toContain("Full Trio (Neoz + Vara + Yuji)");
  });

  it("shapes character-aware acting directions distinctly across scenes and animation clip plans", () => {
    const neozAct = resolveCharacterActingDirection("neoz", { beatRole: "hook" });
    const varaAct = resolveCharacterActingDirection("vara", { beatRole: "hook" });
    const yujiAct = resolveCharacterActingDirection("yuji", { beatRole: "hook" });
    const yujiClimax = resolveCharacterActingDirection("yuji", {
      beatRole: "climax",
      emotion: "intense",
    });

    expect(neozAct.subtlety).toBe("high_restraint");
    expect(varaAct.subtlety).toBe("balanced_grace");
    expect(yujiAct.subtlety).toBe("high_expressiveness");
    expect(new Set([neozAct.expression, varaAct.expression, yujiAct.expression]).size).toBe(3);
    // Yuji shifts from playful baseline to serious focused expression in climax
    expect(yujiClimax.expression).not.toBe(yujiAct.expression);

    const planned = planEpisodeClips({
      runKey: "acting-check",
      targetDurationSeconds: 6,
      exportResolution: "1080p",
      generationResolution: "768P",
      scenes: [
        {
          sceneId: "sc-1",
          sceneNumber: 1,
          title: "Scene 1: Hook",
          durationSeconds: 6,
          promptVisual: "Rooftop establishing shot at dusk.",
          cameraDirection: "Slow push-in",
          environmentLock: "Neon Rooftop",
          continuityNotes: "Keep warm sky rim light.",
          characterSlugs: ["vara"],
          dialogueCues: [],
          audioDirection: {
            mood: "calm",
            bgmCue: "Soft piano",
            sfxCues: [],
            ambientCue: "Evening breeze",
            targetLufs: -14,
            nativeAudioEnabled: true,
          },
          subtitleDirection: {
            enabled: true,
            language: "id",
            position: "bottom_safe",
            speakerStyled: true,
            notes: "Standard",
          },
        },
      ],
    });
    expect(planned.clips[0]!.promptVisual).toContain("Acting: Vara acting:");
    expect(planned.clips[0]!.promptVisual).not.toContain("Neoz acting:");
    expect(planned.clips[0]!.promptVisual).not.toContain("Yuji acting:");
  });
});

describe("7-Stage Indonesian Dialogue Localization, Voice Timeline & Audio-Derived Lip-Sync", () => {
  it("separates localization stages cleanly, preserves Voice ID on language switch, and enforces audio-derived lip-sync", () => {
    const example = NATURAL_INDONESIAN_LOCALIZATION_EXAMPLES[0]!;
    expect(example.original).toBe("You should never underestimate your opponent.");
    expect(example.naturalIndonesian).toBe("Kamu tidak boleh meremehkan lawanmu.");

    const unitId = buildLocalizedDialogueUnit({
      cueId: "cue-1",
      characterSlug: "neoz",
      sourceLanguage: "en-US",
      originalText: example.original,
      targetLanguage: "id-ID",
      localizedText: example.naturalIndonesian,
      preservedTerms: ["SHAA"],
      timingBudgetSec: 3.0,
      voiceId: "Indonesian_BossyLeader",
      isVoiceLocked: true,
      emotion: "intense",
      finalTtsAudio: {
        audioAssetId: "aud-id-001",
        storageBucket: "audio",
        storagePath: "owner/ep1/cue-1-id.mp3",
        language: "id-ID",
        actualDurationSec: 2.7,
        isMockPreview: false,
      },
      visemeTimestamps: [
        { startSec: 0.0, endSec: 0.2, viseme: "K" },
        { startSec: 0.2, endSec: 0.4, viseme: "AA" },
      ],
    });

    expect(unitId.voiceSelection.voiceId).toBe("Indonesian_BossyLeader");
    expect(unitId.voiceSelection.status).toBe("locked_approved");
    expect(unitId.audioDerivedLipSync.status).toBe("audio_derived_ready");
    expect(unitId.audioDerivedLipSync.derivedFromOriginalScript).toBe(false);
    expect(unitId.audioDerivedLipSync.derivedFromReferenceSample).toBe(false);
    expect(unitId.localizedDialogue.timingStatus).toBe("ok");

    // Switching language preserves identity & Voice ID, invalidates stale ID audio/lip-sync
    const unitEn = switchDialogueUnitLanguage(
      unitId,
      "en-US",
      "You should never underestimate your opponent."
    );
    expect(unitEn.characterIdentity).toEqual(unitId.characterIdentity);
    expect(unitEn.voiceSelection).toEqual(unitId.voiceSelection);
    expect(unitEn.localizedDialogue.targetLanguage).toBe("en-US");
    expect(unitEn.finalTtsAudio.audioAssetId).toBeNull();
    expect(unitEn.audioDerivedLipSync.status).toBe("data_unavailable");

    // Reject lip-sync derived from original source script or reference MP3 sample
    expect(() =>
      buildAudioDerivedLipSyncDirective({
        sourceKind: "original_script",
        targetLanguage: "id-ID",
        finalTtsAudio: unitId.finalTtsAudio,
      })
    ).toThrow(/original unlocalized source script/);

    expect(() =>
      buildAudioDerivedLipSyncDirective({
        sourceKind: "voice_reference_sample",
        targetLanguage: "id-ID",
        finalTtsAudio: unitId.finalTtsAudio,
      })
    ).toThrow(/voice reference sample MP3/);

    // Reject language mismatch between dialogue and supplied audio
    expect(() =>
      buildAudioDerivedLipSyncDirective({
        sourceKind: "final_localized_audio",
        targetLanguage: "id-ID",
        finalTtsAudio: {
          audioAssetId: "aud-en-999",
          storageBucket: "audio",
          storagePath: "owner/ep1/cue-1-en.mp3",
          language: "en-US",
          actualDurationSec: 2.5,
          isMockPreview: false,
        },
      })
    ).toThrow(/language mismatch/);

    // Subtitle pacing check
    const dense = checkSubtitleTimingCompatibility(
      "Kalimat yang sangat panjang sekali untuk satu detik dialog anime sehingga sulit dibaca penonton.",
      1.5,
      "id-ID"
    );
    expect(dense.status).toBe("over_budget");
  });

  it("keeps locked Voice ID invariant across languages in buildSceneVoiceTimeline and flags duplicate mascot Voice IDs", () => {
    const baseScene = {
      sceneId: "s1",
      sceneNumber: 1,
      title: "Scene 1",
      durationSeconds: 6,
      promptVisual: "Rooftop dialogue",
      cameraDirection: "Medium two-shot",
      environmentLock: "Rooftop",
      continuityNotes: "",
      characterSlugs: ["neoz", "yuji"],
      audioDirection: {
        mood: "tense",
        bgmCue: "Pulse",
        sfxCues: [],
        ambientCue: "Wind",
        targetLufs: -14,
        nativeAudioEnabled: false,
      },
      subtitleDirection: {
        enabled: true,
        language: "id" as const,
        position: "bottom_safe" as const,
        speakerStyled: true,
        notes: "",
      },
    };

    const bibleDistinct = [
      {
        characterSlug: "neoz",
        characterName: "Neoz",
        approvedStatus: "approved",
        isLocked: true,
        approvedVoiceId: "Indonesian_BossyLeader",
        modelId: "minimax/speech-2.8-turbo",
        voiceVersion: 1,
        approvedAt: "2026-12-07T00:00:00Z",
      },
      {
        characterSlug: "yuji",
        characterName: "Yuji",
        approvedStatus: "approved",
        isLocked: true,
        approvedVoiceId: "Indonesian_DeterminedBoy",
        modelId: "minimax/speech-2.8-turbo",
        voiceVersion: 1,
        approvedAt: "2026-12-07T00:00:00Z",
      },
    ] as never[];

    const planId = buildSceneVoiceTimeline({
      audioMode: "voice_bible_tts_mix",
      mascotBible: bibleDistinct,
      npcAssignments: [],
      scenes: [
        {
          ...baseScene,
          dialogueCues: [
            { id: "c1", speakerSlug: "neoz", speakerName: "Neoz", text: "Tenang.", language: "id", startSec: 0, endSec: 2 },
          ],
        },
      ],
    });
    const planEn = buildSceneVoiceTimeline({
      audioMode: "voice_bible_tts_mix",
      mascotBible: bibleDistinct,
      npcAssignments: [],
      scenes: [
        {
          ...baseScene,
          dialogueCues: [
            { id: "c1", speakerSlug: "neoz", speakerName: "Neoz", text: "Stay calm.", language: "en", startSec: 0, endSec: 2 },
          ],
        },
      ],
    });
    expect(planId.ready).toBe(true);
    expect(planEn.ready).toBe(true);
    expect(planId.timeline[0]!.providerVoiceId).toBe("Indonesian_BossyLeader");
    expect(planEn.timeline[0]!.providerVoiceId).toBe("Indonesian_BossyLeader");
    expect(planId.timeline[0]!.spokenLanguageCode).toBe("id-ID");
    expect(planEn.timeline[0]!.spokenLanguageCode).toBe("en-US");
    expect(planId.timeline[0]!.lipSyncSourceRequirement).toBe("final_localized_audio_only");

    // Duplicate locked Voice ID across Neoz and Yuji marks plan not ready with conflict details
    const planConflict = buildSceneVoiceTimeline({
      audioMode: "voice_bible_tts_mix",
      mascotBible: [
        {
          characterSlug: "neoz",
          characterName: "Neoz",
          approvedStatus: "approved",
          isLocked: true,
          approvedVoiceId: "Indonesian_BossyLeader",
          modelId: "minimax/speech-2.8-turbo",
          voiceVersion: 1,
          approvedAt: "2026-12-07T00:00:00Z",
        },
        {
          characterSlug: "yuji",
          characterName: "Yuji",
          approvedStatus: "approved",
          isLocked: true,
          approvedVoiceId: "Indonesian_BossyLeader",
          modelId: "minimax/speech-2.8-turbo",
          voiceVersion: 1,
          approvedAt: "2026-12-07T00:00:00Z",
        },
      ] as never[],
      npcAssignments: [],
      scenes: [
        {
          ...baseScene,
          dialogueCues: [
            { id: "c1", speakerSlug: "neoz", speakerName: "Neoz", text: "Fokus.", language: "id", startSec: 0, endSec: 2 },
            { id: "c2", speakerSlug: "yuji", speakerName: "Yuji", text: "Siap!", language: "id", startSec: 2.2, endSec: 4 },
          ],
        },
      ],
    });
    expect(planConflict.ready).toBe(false);
    expect(planConflict.distinctVoiceConflicts).toEqual([
      { voiceId: "Indonesian_BossyLeader", characters: ["neoz", "yuji"] },
    ]);
  });
});

describe("Provider Audits, Privacy Boundaries, Zero-Zod Isomorphic Safety & Cost Gates", () => {
  it("enforces hard paid-generation gates and retains MiniMax Speech 2.8 (ElevenLabs research-only)", () => {
    expect(PAID_VIDEO_GENERATION_ENABLED).toBe(false);
    expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);
    expect(KIOSAPI_ID_TTS_CAPABILITY_AUDIT.customVoiceCloningSupported).toBe(false);
    expect(KIOSAPI_ID_TTS_CAPABILITY_AUDIT.verifiedNativeIndonesianPresetCount).toBe(
      KIOSAPI_ID_INDONESIAN_VOICE_PRESETS.length
    );
    expect(KIOSAPI_ID_INDONESIAN_VOICE_PRESETS).toHaveLength(9);
    expect(ELEVENLABS_COMPATIBILITY_ASSESSMENT.activeProvider).toBe(false);
    expect(ELEVENLABS_COMPATIBILITY_ASSESSMENT.autoSwitchAllowed).toBe(false);
    expect(PRIVATE_REFERENCE_STORAGE_PROPOSAL.executed).toBe(false);
    expect(PRIVATE_REFERENCE_STORAGE_PROPOSAL.bucketVisibility).toBe("private");
  });

  it("keeps uploaded references out of public/, ignores private reference folders in .gitignore, keeps new modules zod-free, and fixes verify route preset count", () => {
    expect(fs.existsSync(path.join(REPO_ROOT, "public"))).toBe(false);

    const gitignore = fs.readFileSync(path.join(REPO_ROOT, ".gitignore"), "utf8");
    expect(gitignore).toContain("/.private-references/");
    expect(gitignore).toContain("/private-references/");
    expect(gitignore).toContain("*.mp3");

    const bibleSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/lib/mascots/character-identity-bible.ts"),
      "utf8"
    );
    const locSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/lib/voice/localization.ts"),
      "utf8"
    );
    expect(bibleSrc).not.toMatch(/from\s+["']zod["']/);
    expect(locSrc).not.toMatch(/from\s+["']zod["']/);

    const verifyRouteSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/app/api/providers/verify/route.ts"),
      "utf8"
    );
    expect(verifyRouteSrc).not.toContain("verifiedIndonesianPresetsCount: 16");
    expect(verifyRouteSrc).toContain("KIOSAPI_ID_INDONESIAN_VOICE_PRESETS.length");
  });
});
