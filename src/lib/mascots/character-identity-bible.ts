import {
  getOfficialMascot,
  OFFICIAL_MASCOTS,
  type MascotSlug,
  type OfficialMascotSpec,
} from "./official-mascots";
import {
  KIOSAPI_ID_INDONESIAN_VOICE_PRESETS,
  type KiosApiIdIndonesianVoiceId,
} from "@/lib/providers/voice-presets";

/**
 * Pure isomorphic Character Identity Bible, Versioned Reference Review,
 * 18-Field Personality Bible, Relationship Dynamics, and Character-Aware Acting Engine.
 *
 * STRICT RULES:
 *   - Extends `OFFICIAL_MASCOTS` as the single source of truth — NEVER silently overwrites canon!
 *   - ZERO `zod` imports (safe for Client Components without inflating client JS bundles).
 *   - NEVER auto-locks any Voice ID (`voice_id` stays `null` until explicit owner approval).
 *   - NEVER auto-canonizes invented backstories, trauma, fears, or romantic relationships.
 *   - NEVER exposes private uploaded reference assets in `public/` or public URLs.
 */

export type SpokenLanguageCode = "id-ID" | "en-US";
export type VoiceIdentityStatus =
  | "pending_owner_audition_approval"
  | "approved_locked"
  | "revision_pending";
export type OwnerApprovalStatus =
  | "pending_owner_approval"
  | "approved_locked"
  | "rejected_needs_replacement";
export type CanonFieldProvenance =
  | "owner_approved"
  | "proposed_pending_approval"
  | "needs_owner_approval";

export interface PrivateReferenceAssetDescriptor {
  version: string;
  role: "visual_reference" | "voice_reference";
  status: "active_candidate_pending_review" | "superseded_inactive" | "blocked_review_required";
  /** Private intake filename only — NEVER a public URL or repo-tracked file path. */
  intakeFilename: string;
  mimeType: string;
  byteSize: number;
  storagePolicy: "private_owner_only";
  publicExposureAllowed: false;
  gitCommitAllowed: false;
  externalProviderUploadAllowed: false;
  licenseReviewStatus:
    | "pending_owner_confirmation"
    | "watermark_detected_needs_clean_source"
    | "copyright_watermark_blocked";
  watermarkNotes: string | null;
  promptMatchStatus?: "matches_prompt_description" | "mismatch_with_prompt_description";
  promptMatchNotes?: string | null;
  spokenLanguageObserved?: string;
  approximateDurationNote?: string;
  transcriptExcerpt?: string;
  supersededByFilename?: string | null;
}

/**
 * Complete 18-field Character Identity Bible record per official mascot (Section B).
 * Canonical visual/personality fields keep existing `OFFICIAL_MASCOTS` canon untouched
 * until the owner explicitly approves a versioned update.
 */
export interface CharacterIdentityBibleRecord {
  character_slug: MascotSlug;
  canonical_name: string;
  visual_reference_asset: PrivateReferenceAssetDescriptor;
  visual_identity_description: string;
  hair: string;
  eyes: string;
  outfit: string;
  accessories: string;
  distinguishing_features: string;
  personality: string;
  speaking_personality: string;
  voice_reference_asset: PrivateReferenceAssetDescriptor;
  voice_provider: "kiosapi_id";
  voice_model: "minimax/speech-2.8-turbo" | "minimax/speech-2.8-hd";
  /** MUST remain `null` until the studio owner approves & locks a voice after audition. */
  voice_id: KiosApiIdIndonesianVoiceId | null;
  spoken_language: SpokenLanguageCode;
  voice_identity_status: VoiceIdentityStatus;
  owner_approval_status: OwnerApprovalStatus;
  /** Non-locked audition guidance (NEVER used automatically as locked production voice). */
  superseded_voice_reference_assets: readonly PrivateReferenceAssetDescriptor[];
  recommended_builtin_voice_id: KiosApiIdIndonesianVoiceId;
  recommended_builtin_alternatives: readonly KiosApiIdIndonesianVoiceId[];
  canon_version: number;
  candidate_review_version: number;
  invariance_rules: {
    distinctVoiceIdRequired: true;
    voiceInvariantAcrossLanguage: true;
    voiceInvariantAcrossGenreAndEpisode: true;
    immutableOnceOwnerApproved: true;
    neverAutoLockUnselectedCharacter: true;
  };
}

export interface CharacterVisualSnapshot {
  versionLabel: string;
  hair: string;
  eyes: string;
  outfit: string;
  accessories: string;
  distinguishingFeatures: string;
  overallExpression: string;
  accentHex?: string;
}

export interface SubjectiveVoiceReferenceAnalysis {
  /** Strictly qualitative listening notes — NO fabricated Hz, dB, or similarity percentages. */
  measurementDisclaimer: string;
  observedGenderAndAgeImpression: string;
  pitchImpression: string;
  timbreAndTexture: string;
  speakingPace: string;
  energyAndWarmth: string;
  dictionAndAccent: string;
  cadenceAndPauses: string;
  closestMiniMaxIndonesianVoiceId: KiosApiIdIndonesianVoiceId;
  auditionBackupVoiceIds: readonly KiosApiIdIndonesianVoiceId[];
  matchRationale: string;
  honestLimitations: string;
}

export interface VersionedCharacterReferenceReview {
  characterSlug: MascotSlug;
  canonicalName: string;
  v1CurrentCanon: CharacterVisualSnapshot;
  v2CandidateReference: CharacterVisualSnapshot;
  visualAsset: PrivateReferenceAssetDescriptor;
  detectedVisualDifferences: readonly string[];
  visualBlockers: readonly string[];
  proposedCanonicalUpdateSummary: string;
  activeVoiceAsset: PrivateReferenceAssetDescriptor;
  supersededVoiceAssets: readonly PrivateReferenceAssetDescriptor[];
  voiceAnalysis: SubjectiveVoiceReferenceAnalysis;
  ownerApprovalStatus: OwnerApprovalStatus;
  ownerDecisionQuestions: readonly string[];
}

export interface ProvenancedPersonalityField {
  status: CanonFieldProvenance;
  summary: string;
  details: readonly string[];
  /** Explicit discrepancy vs existing `OFFICIAL_MASCOTS` strings when applicable. */
  priorCanonDiff?: string;
  /** Question posed to the owner whenever status is not yet `owner_approved`. */
  reviewQuestion?: string;
}

/**
 * Full 18-field Personality Bible per canonical mascot (Part 2 — Personality Engine).
 * Every field explicitly tags provenance so AI-proposed details are NEVER silently
 * treated as owner-approved canon.
 */
export interface CharacterPersonalityBibleEntry {
  characterSlug: MascotSlug;
  canonicalName: string;
  archetypeTitle: string;
  archetypeTitleId: string;
  canonAnchorRef: `OFFICIAL_MASCOTS.${MascotSlug}`;
  /** 18 structured personality dimensions */
  fields: {
    corePersonality: ProvenancedPersonalityField;
    dominantTraits: ProvenancedPersonalityField;
    secondaryTraits: ProvenancedPersonalityField;
    motivations: ProvenancedPersonalityField;
    goals: ProvenancedPersonalityField;
    strengths: ProvenancedPersonalityField;
    weaknesses: ProvenancedPersonalityField;
    fearsAndConcerns: ProvenancedPersonalityField;
    emotionalResponses: ProvenancedPersonalityField;
    decisionMakingStyle: ProvenancedPersonalityField;
    communicationStyle: ProvenancedPersonalityField;
    senseOfHumor: ProvenancedPersonalityField;
    conflictBehavior: ProvenancedPersonalityField;
    relationshipBehavior: ProvenancedPersonalityField;
    speakingPatterns: ProvenancedPersonalityField;
    physicalActingTendencies: ProvenancedPersonalityField;
    emotionalExpression: ProvenancedPersonalityField;
    characterDevelopmentBoundaries: ProvenancedPersonalityField;
  };
  /** Concise style & acting metadata used by prompt builders & acting engine */
  speakingStyle: {
    id: string;
    en: string;
    avoid: readonly string[];
  };
  actingProfile: {
    baselineExpression: string;
    baselinePosture: string;
    gestureStyle: string;
    eyeContactStyle: string;
    movementPacing: string;
    subtletyLevel: "high_restraint" | "balanced_grace" | "high_expressiveness";
    tenseReaction: string;
    warmReaction: string;
    surprisedReaction: string;
    annoyedReaction?: string;
    playfulChaosReaction?: string;
  };
}

export interface RelationshipDynamicSpec {
  key: "neoz_vara" | "neoz_yuji" | "vara_yuji" | "neoz_vara_yuji";
  participants: readonly MascotSlug[];
  label: string;
  provenance: CanonFieldProvenance;
  relationshipType: "platonic_friends_and_teammates";
  romanticRelationshipApproved: false;
  flirtingAllowed: false;
  romanticSubtextAllowed: false;
  unapprovedBackstoryAllowed: false;
  summaryEn: string;
  summaryId: string;
  interactionGuidelines: readonly string[];
  priorCanonNote?: string;
}

/**
 * Immutable record of the studio owner's FINAL Personality Bible decisions.
 * Supersedes prior proposed revisions for these 4 aspects — do NOT re-ask approval.
 * Visual designs and pending v2 visual reference candidates are strictly NOT changed.
 */
export const FINAL_OWNER_PERSONALITY_DIRECTIVES = {
  status: "OWNER-APPROVED — FINAL" as const,
  reapprovalRequired: false as const,
  decisions: {
    neoz: "KEEP" as const,
    vara: "SOFTEN" as const,
    yuji: "CHAOS" as const,
    neozVaraRelationship: "NO_ROMANCE" as const,
  },
  rules: {
    neoz: "Cold, mysterious, sharp-tongued (judes), easily annoyed (mudah kesal), flat/sharp/curt responses, secretly deeply caring shown primarily through actions; naturally exasperated by Yuji's chaos.",
    vara: "Warm, elegant, mature, wise, cheerful, and friendly; teasing Neoz is softened to rare light humor only (never dominant, never frequently mocking or provoking).",
    yuji: "Energetic, mischievous (usil), cheerful, playful, spontaneous catalyst of entertaining, scene-grounded chaos with friendly (non-malicious) intent; lively physical presence rather than nonstop chatter/laughter.",
    neozVaraRelationship:
      "Strictly platonic friends and teammates. ZERO couple status, ZERO romantic attraction, ZERO flirting, ZERO romantic subtext, ZERO romantic jealousy, and ZERO love confessions.",
  },
  visualBoundary: {
    visualDesignsChanged: false as const,
    v1VisualCanonPreserved: true as const,
    v2VisualCandidatesApproved: false as const,
  },
} as const;

const VERIFIED_PRESET_SET = new Set<string>(
  KIOSAPI_ID_INDONESIAN_VOICE_PRESETS.map((p) => p.id)
);

const SUBJECTIVE_DISCLAIMER =
  "Subjective qualitative listening impression only — no measured Hz, dB, formant, or numerical voice-similarity percentage is claimed. Final selection requires live owner audition.";

const NEOZ_CANON: OfficialMascotSpec = getOfficialMascot("neoz");
const VARA_CANON: OfficialMascotSpec = getOfficialMascot("vara");
const YUJI_CANON: OfficialMascotSpec = getOfficialMascot("yuji");

const NEOZ_VISUAL_CANDIDATE_ASSET: PrivateReferenceAssetDescriptor = {
  version: "v2-candidate-2026-12-07",
  role: "visual_reference",
  status: "active_candidate_pending_review",
  intakeFilename: "media_1796686660706_ed3dea28.jpg",
  mimeType: "image/jpeg",
  byteSize: 136269,
  storagePolicy: "private_owner_only",
  publicExposureAllowed: false,
  gitCommitAllowed: false,
  externalProviderUploadAllowed: false,
  licenseReviewStatus: "pending_owner_confirmation",
  watermarkNotes: "No watermark or copyright overlay observed in visual inspection. Owner should still confirm source usage rights before production.",
  promptMatchStatus: "matches_prompt_description",
  promptMatchNotes: "Matches attached prompt brief closely (cropped red tactical jacket, black undercut spiky hair, red eyes, red neck tattoos, cross mark under left eye, piercings, gray cargo pants with knee pads).",
};

const YUJI_VISUAL_CANDIDATE_ASSET: PrivateReferenceAssetDescriptor = {
  version: "v2-candidate-2026-12-07",
  role: "visual_reference",
  status: "blocked_review_required",
  intakeFilename: "media_1796686666083_547205e3.jpg",
  mimeType: "image/jpeg",
  byteSize: 111076,
  storagePolicy: "private_owner_only",
  publicExposureAllowed: false,
  gitCommitAllowed: false,
  externalProviderUploadAllowed: false,
  licenseReviewStatus: "watermark_detected_needs_clean_source",
  watermarkNotes:
    "OVERLAY ALERT: Visible 'free brushes' text and QR code overlay in the bottom-left corner overlapping the lower-left leg area. Requires license verification and a clean unwatermarked reference before production.",
  promptMatchStatus: "matches_prompt_description",
  promptMatchNotes:
    "Matches outfit/hair/eyes brief (silver-white spiky hair, icy blue eyes, black oversized tee, light gray joggers). Note: visual expression is noticeably calmer/more aloof than Yuji's lively, energetic personality and voice sample.",
};

const VARA_VISUAL_CANDIDATE_ASSET: PrivateReferenceAssetDescriptor = {
  version: "v2-candidate-2026-12-07",
  role: "visual_reference",
  status: "blocked_review_required",
  intakeFilename: "media_1796686669492_93c06df5.jpg",
  mimeType: "image/jpeg",
  byteSize: 126532,
  storagePolicy: "private_owner_only",
  publicExposureAllowed: false,
  gitCommitAllowed: false,
  externalProviderUploadAllowed: false,
  licenseReviewStatus: "copyright_watermark_blocked",
  watermarkNotes:
    "COPYRIGHT WATERMARK ALERT: Visible '© WARLOII.DEVIANTART.COM' watermark across the center of the sheet. Do NOT commit, publish, or upload to external AI providers without explicit copyright clearance or replacement.",
  promptMatchStatus: "mismatch_with_prompt_description",
  promptMatchNotes:
    "CRITICAL MISMATCH: Prompt text described long dark brown hair, pink-toned eyes, beige/brown cardigan, and gray fitted dress. Actual uploaded image shows long dark plum-black hair with a large purple floral ornament, bright violet/purple eyes, black scalloped choker, white off-shoulder floral kimono/yukata-style top with wide hanging sleeves, blue obi sash, and high-waisted slim-flared black trousers.",
};

const NEOZ_VOICE_CANDIDATE_ASSET: PrivateReferenceAssetDescriptor = {
  version: "v2-voice-2026-12-07",
  role: "voice_reference",
  status: "active_candidate_pending_review",
  intakeFilename: "uploaded_media_1_1796686682997.mp3",
  mimeType: "audio/mpeg",
  byteSize: 125432,
  storagePolicy: "private_owner_only",
  publicExposureAllowed: false,
  gitCommitAllowed: false,
  externalProviderUploadAllowed: false,
  licenseReviewStatus: "pending_owner_confirmation",
  watermarkNotes: "Owner-supplied MP3 voice reference sample; retain privately as non-public reference only.",
  spokenLanguageObserved: "English (British/Commonwealth street-accented impression)",
  approximateDurationNote: "~8 seconds (subjective listening)",
  transcriptExcerpt:
    "Life on these streets ain't easy, mate. You keep your head low, your fists ready, and never trust a smile too quick.",
};

const VARA_VOICE_SUPERSEDED_ASSET: PrivateReferenceAssetDescriptor = {
  version: "v2-voice-initial-superseded-2026-12-07",
  role: "voice_reference",
  status: "superseded_inactive",
  intakeFilename: "uploaded_media_2_1796686682997.mp3",
  mimeType: "audio/mpeg",
  byteSize: 156953,
  storagePolicy: "private_owner_only",
  publicExposureAllowed: false,
  gitCommitAllowed: false,
  externalProviderUploadAllowed: false,
  licenseReviewStatus: "pending_owner_confirmation",
  watermarkNotes: "SUPERSEDED by owner follow-up message ('sorry suara vara pakai ini aja'). Do NOT use as active Vara voice reference.",
  spokenLanguageObserved: "Indonesian",
  approximateDurationNote: "~8 seconds (subjective listening)",
  transcriptExcerpt:
    "Suara tak hanya didengar, tapi juga dirasakan. Tempo tenang, artikulasi jelas, kata sampai utuh.",
  supersededByFilename: "uploaded_media_1796686978770.mp3",
};

const VARA_VOICE_ACTIVE_ASSET: PrivateReferenceAssetDescriptor = {
  version: "v2-voice-replacement-2026-12-07",
  role: "voice_reference",
  status: "active_candidate_pending_review",
  intakeFilename: "uploaded_media_1796686978770.mp3",
  mimeType: "audio/mpeg",
  byteSize: 278404,
  storagePolicy: "private_owner_only",
  publicExposureAllowed: false,
  gitCommitAllowed: false,
  externalProviderUploadAllowed: false,
  licenseReviewStatus: "pending_owner_confirmation",
  watermarkNotes:
    "Active replacement sample explicitly chosen by owner follow-up message, superseding uploaded_media_2_1796686682997.mp3.",
  spokenLanguageObserved: "English (neutral / mildly British-leaning impression)",
  approximateDurationNote: "~17 seconds (subjective listening)",
  transcriptExcerpt:
    "It was a beautiful morning. I went to the market to buy some fresh fruit and bread. The person behind the counter smiled and asked how my day was going. I told them I was planning a trip to the mountains soon. It's important to take a break and enjoy the fresh air sometimes.",
};

const YUJI_VOICE_SUPERSEDED_ASSET: PrivateReferenceAssetDescriptor = {
  version: "v1-voice-superseded-2026-12-07",
  role: "voice_reference",
  status: "superseded_inactive",
  intakeFilename: "voice_yuji - encouraging, clear and steady.mp3",
  mimeType: "audio/mpeg",
  byteSize: 0,
  storagePolicy: "private_owner_only",
  publicExposureAllowed: false,
  gitCommitAllowed: false,
  externalProviderUploadAllowed: false,
  licenseReviewStatus: "pending_owner_confirmation",
  watermarkNotes:
    "SUPERSEDED by owner latest Yuji voice reference ('voice_yuji- animation character, friendly.mp3'). Do NOT use as active Yuji reference.",
  supersededByFilename: "voice_yuji- animation character, friendly.mp3",
};

const YUJI_VOICE_CANDIDATE_ASSET: PrivateReferenceAssetDescriptor = {
  version: "v2-voice-latest-2026-12-07",
  role: "voice_reference",
  status: "active_candidate_pending_review",
  intakeFilename: "voice_yuji- animation character, friendly.mp3",
  mimeType: "audio/mpeg",
  byteSize: 156953,
  storagePolicy: "private_owner_only",
  publicExposureAllowed: false,
  gitCommitAllowed: false,
  externalProviderUploadAllowed: false,
  licenseReviewStatus: "pending_owner_confirmation",
  watermarkNotes:
    "Latest owner-approved Yuji reference sample ('voice_yuji- animation character, friendly.mp3'; intake alias uploaded_media_0_1796686682997.mp3), replacing 'voice_yuji - encouraging, clear and steady.mp3'. Retain privately only.",
  spokenLanguageObserved: "English (American conversational impression)",
  approximateDurationNote: "~8 seconds (subjective listening)",
  transcriptExcerpt:
    "This friendly voice is perfect for cartoons, TikTok shorts, YouTube videos, or anything that needs a fun, smooth-talking character.",
};

/**
 * Versioned visual & voice reference reviews comparing locked v1 canon (`OFFICIAL_MASCOTS`)
 * against v2 candidate reference files attached by the owner.
 */
export const CHARACTER_REFERENCE_REVIEWS: Record<
  MascotSlug,
  VersionedCharacterReferenceReview
> = {
  neoz: {
    characterSlug: "neoz",
    canonicalName: NEOZ_CANON.name,
    v1CurrentCanon: {
      versionLabel: "v1-locked-official-mascots",
      hair: NEOZ_CANON.visual.hair,
      eyes: NEOZ_CANON.visual.eyes,
      outfit: NEOZ_CANON.visual.outfit,
      accessories: NEOZ_CANON.visual.accessories,
      distinguishingFeatures: "No tattoos or facial piercings; dark tailored coat aesthetic.",
      overallExpression: NEOZ_CANON.visual.face,
      accentHex: NEOZ_CANON.accentHex,
    },
    v2CandidateReference: {
      versionLabel: "v2-candidate-pending-approval",
      hair: "Black messy/spiky top with shaved/faded undercut sides",
      eyes: "Sharp red eyes with controlled, cold gaze",
      outfit:
        "Cropped red tactical/bomber jacket with dark maroon shoulder and sleeve straps, black fitted turtleneck inner shirt, gray cargo pants with black tactical knee pads and suspender loops, black strapped tactical gloves, black lace-up combat boots",
      accessories:
        "Large black ear tunnel/gauge, 3 small helix ear hoops, dual eyebrow studs, dual under-eye studs, black utility belt with red pull tabs",
      distinguishingFeatures:
        "Prominent red tribal/flame-like tattoos wrapping the neck; small black cross marking beneath the left eye",
      overallExpression: "Cold, guarded smirk (eyes closed) and sharp intimidating side-glance",
    },
    visualAsset: NEOZ_VISUAL_CANDIDATE_ASSET,
    detectedVisualDifferences: [
      "Color palette shift: matte black / deep purple (#7C3AED) -> crimson red tactical jacket, red eyes, gray cargo pants, black boots.",
      "Hair shift: dark obsidian layered hair with bangs -> black messy/spiky hair with shaved/faded undercut sides.",
      "Eye color shift: dark-violet eyes -> red eyes.",
      "New markings & jewelry: prominent red tribal neck tattoos, small black cross mark under left eye, eyebrow & under-eye studs, black ear tunnel + 3 helix hoops (none existed in v1).",
      "Outfit shift: tailored dark coat -> cropped tactical bomber jacket, fitted black turtleneck, knee-pad cargo pants, strapped gloves, combat boots.",
    ],
    visualBlockers: [
      "Pending explicit owner confirmation of image license/origin and approval to replace v1 purple/black tailored canon.",
    ],
    proposedCanonicalUpdateSummary:
      "Promote v2 tactical red-jacket Neoz visual sheet ONLY after owner explicitly approves replacing v1 (#7C3AED black/purple tailored coat) and confirms usage rights.",
    activeVoiceAsset: NEOZ_VOICE_CANDIDATE_ASSET,
    supersededVoiceAssets: [],
    voiceAnalysis: {
      measurementDisclaimer: SUBJECTIVE_DISCLAIMER,
      observedGenderAndAgeImpression: "Mature adult male impression",
      pitchImpression: "Low / deep-baritone impression",
      timbreAndTexture: "Rough, gravelly, calloused, dry chest-heavy texture",
      speakingPace: "Deliberate, measured, slightly slower conversational pace",
      energyAndWarmth: "Cold, restrained, grounded, street-hardened, intimidating; low surface warmth",
      dictionAndAccent: "Tough British/Commonwealth street accent ('mate', 'ain't'); clipped consonants",
      cadenceAndPauses: "Tight controlled pauses between clauses conveying calm authority and menace",
      closestMiniMaxIndonesianVoiceId: "Indonesian_BossyLeader",
      auditionBackupVoiceIds: ["Indonesian_ReservedYoungMan", "Indonesian_CaringMan"],
      matchRationale:
        "Indonesian_BossyLeader is the closest documented built-in Indonesian preset for commanding, firm, intimidating authority; Indonesian_ReservedYoungMan is recommended alongside it in audition for colder/quieter restraint.",
      honestLimitations:
        "Kiosapi.id does NOT expose custom voice cloning. None of the 9 documented built-in MiniMax Indonesian voices is specified as gravelly/rough/calloused like the uploaded MP3 sample, so exact rasp fidelity cannot be claimed without live audition (or an optional future provider with authorized voice cloning).",
    },
    ownerApprovalStatus: "pending_owner_approval",
    ownerDecisionQuestions: [
      "Setuju mengganti desain kanonik v1 Neoz (coat hitam/ungu #7C3AED) dengan sheet v2 (jaket merah tactical, tato leher merah, undercut, mata merah)?",
      "Apakah sumber gambar media_1796686660706_ed3dea28.jpg bebas hak cipta / berlisensi untuk produksi komersial SHAA Productions?",
      "Apakah ingin mengaudisi Indonesian_BossyLeader vs Indonesian_ReservedYoungMan (berbayar Rp 2.500/1k karakter Turbo) setelah KIOS_ID_API_KEY aktif?",
    ],
  },
  vara: {
    characterSlug: "vara",
    canonicalName: VARA_CANON.name,
    v1CurrentCanon: {
      versionLabel: "v1-locked-official-mascots",
      hair: VARA_CANON.visual.hair,
      eyes: VARA_CANON.visual.eyes,
      outfit: VARA_CANON.visual.outfit,
      accessories: VARA_CANON.visual.accessories,
      distinguishingFeatures: "Soft pink highlights/ribbon accent, graceful modern heroine styling.",
      overallExpression: VARA_CANON.visual.face,
      accentHex: VARA_CANON.accentHex,
    },
    v2CandidateReference: {
      versionLabel: "v2-candidate-blocked-mismatch-and-watermark",
      hair: "Long dark purple/plum-black hair styled half-up, flowing past the waist",
      eyes: "Bright violet/purple ornate luminous eyes with soft pink cheek blush",
      outfit:
        "White off-shoulder kimono/yukata-style top with wide hanging sleeves and purple floral print, blue obi/sash tied at the waist, high-waisted slim-flared black trousers, black ankle-strap platform sandals",
      accessories:
        "Large purple iris/orchid floral hair ornament with gold leaves on right side; black scalloped choker",
      distinguishingFeatures:
        "Small beauty mark beneath outer eye area; center watermark '© WARLOII.DEVIANTART.COM'",
      overallExpression: "Poised, serene, mildly gentle-aloof expression with slight soft smile on bottom headshot",
    },
    visualAsset: VARA_VISUAL_CANDIDATE_ASSET,
    detectedVisualDifferences: [
      "CRITICAL MISMATCH vs PROMPT BRIEF: Prompt described dark brown hair, pink-toned eyes, beige/brown cardigan, and gray fitted dress — attached image shows white off-shoulder floral kimono top, blue obi sash, black flared pants, plum-black hair, purple hair flower, and bright violet eyes.",
      "Palette & outfit diff vs v1 canon: pink-accented modern dark/cream outfit (#EC4899) -> purple/white/blue/black neo-traditional floral kimono top + trousers.",
      "Eye color diff: rose-tinted (v1) / pink-toned (prompt) -> bright violet/purple (attached image).",
      "Copyright watermark detected across the center: '© WARLOII.DEVIANTART.COM'.",
    ],
    visualBlockers: [
      "BLOCKED — Copyright watermark '© WARLOII.DEVIANTART.COM' visible across image center. Must NOT be committed, published, or sent to external AI APIs.",
      "BLOCKED — Image content does NOT match owner's written brief (beige/brown cardigan + gray fitted dress). Clarify whether the wrong file was attached.",
    ],
    proposedCanonicalUpdateSummary:
      "HOLD v1 canon (#EC4899) untouched. Do NOT adopt media_1796686669492_93c06df5.jpg until owner clarifies the cardigan/dress vs kimono mismatch and provides an original/licensed unwatermarked Vara sheet.",
    activeVoiceAsset: VARA_VOICE_ACTIVE_ASSET,
    supersededVoiceAssets: [VARA_VOICE_SUPERSEDED_ASSET],
    voiceAnalysis: {
      measurementDisclaimer: SUBJECTIVE_DISCLAIMER,
      observedGenderAndAgeImpression: "Adult female impression (poised, emotionally mature)",
      pitchImpression: "Clear, balanced mid / warm mezzo-soprano impression",
      timbreAndTexture: "Smooth, silky, gentle, clean texture with zero harshness and soft calm breaths",
      speakingPace: "Unhurried, relaxed, poised storytelling pace",
      energyAndWarmth: "Serene, warm, friendly, approachable, comforting, empathetic; high warmth",
      dictionAndAccent: "Polished neutral / mildly British-leaning English diction with crisp, unforced articulation",
      cadenceAndPauses: "Gentle, natural conversational cadence with calm sentence transitions",
      closestMiniMaxIndonesianVoiceId: "Indonesian_CalmWoman",
      auditionBackupVoiceIds: ["Indonesian_GentleGirl", "Indonesian_ConfidentWoman"],
      matchRationale:
        "Indonesian_CalmWoman aligns most closely with the replacement sample's serene, warm, unhurried, mature female poise; Indonesian_GentleGirl (softer) and Indonesian_ConfidentWoman (firmer maturity) serve as comparison backups.",
      honestLimitations:
        "Built-in MiniMax Indonesian voices use MiniMax's own Indonesian timbre rather than cloning the uploaded English sample. Replacement file uploaded_media_1796686978770.mp3 is active; earlier Indonesian sample uploaded_media_2_1796686682997.mp3 is marked superseded and inactive.",
    },
    ownerApprovalStatus: "rejected_needs_replacement",
    ownerDecisionQuestions: [
      "Apakah file gambar Vara salah unggah? (Brief teks menyebut cardigan beige/cokelat + dress abu-abu + mata pink, sedangkan gambar berisi kimono floral putih + celana hitam + mata ungu).",
      "Gambar Vara memuat watermark '© WARLOII.DEVIANTART.COM' — mohon ganti dengan sheet orisinal/berlisensi tanpa watermark sebelum disetujui.",
      "Konfirmasi suara pengganti Vara (uploaded_media_1796686978770.mp3, English ~17 detik) sudah dicatat aktif dan menggantikan sample Indonesia sebelumnya.",
    ],
  },
  yuji: {
    characterSlug: "yuji",
    canonicalName: YUJI_CANON.name,
    v1CurrentCanon: {
      versionLabel: "v1-locked-official-mascots",
      hair: YUJI_CANON.visual.hair,
      eyes: YUJI_CANON.visual.eyes,
      outfit: YUJI_CANON.visual.outfit,
      accessories: YUJI_CANON.visual.accessories,
      distinguishingFeatures: "Wide energetic grin, sporty yellow-accent jacket/hoodie and wristband.",
      overallExpression: YUJI_CANON.visual.face,
      accentHex: YUJI_CANON.accentHex,
    },
    v2CandidateReference: {
      versionLabel: "v2-candidate-watermark-review-required",
      hair: "Silver/white spiky anime hair with dark undercut nape",
      eyes: "Light icy blue eyes",
      outfit:
        "Black oversized short-sleeve t-shirt, light gray drawstring jogger sweatpants with dark side stripe, chunky white/black/gray sneakers",
      accessories: "None observed (minimalist casual streetwear)",
      distinguishingFeatures:
        "Dark undercut contrast under bright silver-white spikes; bottom-left overlay 'free brushes' + QR code",
      overallExpression: "Calm, composed, mildly aloof neutral expression (contrasts with playful/energetic voice)",
    },
    visualAsset: YUJI_VISUAL_CANDIDATE_ASSET,
    detectedVisualDifferences: [
      "Hair shift: chestnut-brown spiky hair -> silver/white spiky hair with dark undercut nape.",
      "Eye color shift: bright amber-gold eyes -> light icy blue eyes.",
      "Outfit & palette shift: sporty yellow-accent jacket/hoodie + yellow wristband (#F59E0B) -> minimalist black oversized tee, gray drawstring joggers, chunky sneakers.",
      "Expression tone contrast: v1 shows wide energetic grin, whereas v2 sheet shows calm/aloof neutral face — note gap vs Yuji's lively, friendly voice & 'The Energetic Friend' personality.",
      "Overlay detected: 'free brushes' text + QR code in bottom-left corner.",
    ],
    visualBlockers: [
      "NEEDS CLEAN SOURCE — Visible 'free brushes' text + QR code overlay in bottom-left corner overlapping the lower-left leg area. Verify source license and supply a clean sheet before production.",
    ],
    proposedCanonicalUpdateSummary:
      "Hold v1 canon (#F59E0B) untouched until owner supplies a clean unwatermarked v2 silver-hair Yuji sheet, confirms license, and confirms whether the calm face with energetic personality contrast is intentional.",
    activeVoiceAsset: YUJI_VOICE_CANDIDATE_ASSET,
    supersededVoiceAssets: [YUJI_VOICE_SUPERSEDED_ASSET],
    voiceAnalysis: {
      measurementDisclaimer: SUBJECTIVE_DISCLAIMER,
      observedGenderAndAgeImpression: "Late-teen / young-adult male impression",
      pitchImpression: "Mid-to-upper-mid pitch with lively upward inflections",
      timbreAndTexture: "Bright, smooth, clean, resonant timbre with zero rasp",
      speakingPace: "Moderate-to-brisk conversational pace",
      energyAndWarmth: "Upbeat, friendly, enthusiastic, animated-host energy; high approachability",
      dictionAndAccent: "Crisp American English conversational diction",
      cadenceAndPauses: "Playful rhythmic lift on emphasis words ('perfect', 'fun', 'smooth-talking')",
      closestMiniMaxIndonesianVoiceId: "Indonesian_DeterminedBoy",
      auditionBackupVoiceIds: ["Indonesian_CaringMan", "Indonesian_ReservedYoungMan"],
      matchRationale:
        "Indonesian_DeterminedBoy is the closest documented youthful, energetic male Indonesian MiniMax preset; Indonesian_CaringMan is a backup if owner prefers smoother friendly warmth (provided Neoz does not lock the same ID).",
      honestLimitations:
        "Built-in preset will not replicate the exact uploaded sample timbre; live owner audition in Indonesian is required to verify comedic/playful timing.",
    },
    ownerApprovalStatus: "pending_owner_approval",
    ownerDecisionQuestions: [
      "Mohon konfirmasi lisensi & ganti gambar Yuji dengan versi bersih tanpa overlay 'free brushes' + QR code.",
      "Apakah kontras visual Yuji (wajah tenang/rambut perak-putih) dengan kepribadian/suara ceria-energik disengaja?",
      "Setuju mengganti desain kanonik v1 Yuji (rambut cokelat, hoodie aksen kuning #F59E0B) setelah versi bersih tersedia?",
    ],
  },
};

/**
 * Full 18-field Character Identity Bible per official mascot (Section B).
 * Preserves locked v1 canonical visual specs (`OFFICIAL_MASCOTS`) until owner approves v2.
 * Keeps `voice_id: null` (NEVER auto-locked).
 */
export const CHARACTER_IDENTITY_BIBLE: Record<MascotSlug, CharacterIdentityBibleRecord> = {
  neoz: {
    character_slug: "neoz",
    canonical_name: NEOZ_CANON.name,
    visual_reference_asset: NEOZ_VISUAL_CANDIDATE_ASSET,
    visual_identity_description: `${NEOZ_CANON.description.en} [Current locked canon: v1 #7C3AED. Candidate v2 red-jacket reference pending owner approval.]`,
    hair: NEOZ_CANON.visual.hair,
    eyes: NEOZ_CANON.visual.eyes,
    outfit: NEOZ_CANON.visual.outfit,
    accessories: NEOZ_CANON.visual.accessories,
    distinguishing_features:
      "Sharp stoic jawline, calm observant gaze, tall lean athletic anime silhouette (v2 candidate red neck tattoos & left under-eye cross mark pending owner approval).",
    personality:
      "The Cold Rebel (KEEP — Final): cold, mysterious, sharp-tongued (judes), easily annoyed, yet secretly deeply caring toward friends through actions rather than words.",
    speaking_personality:
      "Flat, sharp, curt, economical phrasing; low measured cadence with dry bluntness or terse exasperated snaps when annoyed; never overly friendly or chatty.",
    voice_reference_asset: NEOZ_VOICE_CANDIDATE_ASSET,
    voice_provider: "kiosapi_id",
    voice_model: "minimax/speech-2.8-turbo",
    voice_id: null,
    spoken_language: "id-ID",
    voice_identity_status: "pending_owner_audition_approval",
    owner_approval_status: "pending_owner_approval",
    superseded_voice_reference_assets: [],
    recommended_builtin_voice_id: "Indonesian_BossyLeader",
    recommended_builtin_alternatives: ["Indonesian_ReservedYoungMan", "Indonesian_CaringMan"],
    canon_version: 1,
    candidate_review_version: 2,
    invariance_rules: {
      distinctVoiceIdRequired: true,
      voiceInvariantAcrossLanguage: true,
      voiceInvariantAcrossGenreAndEpisode: true,
      immutableOnceOwnerApproved: true,
      neverAutoLockUnselectedCharacter: true,
    },
  },
  vara: {
    character_slug: "vara",
    canonical_name: VARA_CANON.name,
    visual_reference_asset: VARA_VISUAL_CANDIDATE_ASSET,
    visual_identity_description: `${VARA_CANON.description.en} [Current locked canon: v1 #EC4899. Candidate v2 image BLOCKED pending copyright watermark removal & cardigan/dress vs kimono clarification.]`,
    hair: VARA_CANON.visual.hair,
    eyes: VARA_CANON.visual.eyes,
    outfit: VARA_CANON.visual.outfit,
    accessories: VARA_CANON.visual.accessories,
    distinguishing_features:
      "Graceful poised silhouette, expressive luminous eyes, soft pink ribbon/accent motif in v1 canon (v2 candidate image blocked due to watermark & prompt mismatch).",
    personality:
      "The Gentle Heart (SOFTEN — Final): warm, elegant, mature, wise, with a cheerful and friendly side; balanced, supportive, and natural (teasing reduced to rare light humor only, never dominant).",
    speaking_personality:
      "Unhurried, soothing, articulate, warm, and encouraging phrasing; natural friendly poise with occasional light humor rather than frequent teasing.",
    voice_reference_asset: VARA_VOICE_ACTIVE_ASSET,
    voice_provider: "kiosapi_id",
    voice_model: "minimax/speech-2.8-turbo",
    voice_id: null,
    spoken_language: "id-ID",
    voice_identity_status: "pending_owner_audition_approval",
    owner_approval_status: "rejected_needs_replacement",
    superseded_voice_reference_assets: [VARA_VOICE_SUPERSEDED_ASSET],
    recommended_builtin_voice_id: "Indonesian_CalmWoman",
    recommended_builtin_alternatives: ["Indonesian_GentleGirl", "Indonesian_ConfidentWoman"],
    canon_version: 1,
    candidate_review_version: 2,
    invariance_rules: {
      distinctVoiceIdRequired: true,
      voiceInvariantAcrossLanguage: true,
      voiceInvariantAcrossGenreAndEpisode: true,
      immutableOnceOwnerApproved: true,
      neverAutoLockUnselectedCharacter: true,
    },
  },
  yuji: {
    character_slug: "yuji",
    canonical_name: YUJI_CANON.name,
    visual_reference_asset: YUJI_VISUAL_CANDIDATE_ASSET,
    visual_identity_description: `${YUJI_CANON.description.en} [Current locked canon: v1 #F59E0B. Candidate v2 silver-hair reference requires clean unwatermarked file & owner approval.]`,
    hair: YUJI_CANON.visual.hair,
    eyes: YUJI_CANON.visual.eyes,
    outfit: YUJI_CANON.visual.outfit,
    accessories: YUJI_CANON.visual.accessories,
    distinguishing_features:
      "Agile youthful posture, dynamic spiky hair silhouette, lively readable body language (v2 candidate sheet contains bottom-left 'free brushes' + QR overlay requiring replacement).",
    personality:
      "The Energetic Friend (CHAOS — Final): energetic, mischievous (usil), cheerful, playful, spontaneous source of entertaining, scene-grounded chaos with friendly, non-malicious intent.",
    speaking_personality:
      "Lively, playful, spontaneous, upbeat phrasing packed with quick jokes and active energy (not mindless nonstop chatter); turns genuinely earnest in high-stakes beats.",
    voice_reference_asset: YUJI_VOICE_CANDIDATE_ASSET,
    voice_provider: "kiosapi_id",
    voice_model: "minimax/speech-2.8-turbo",
    voice_id: null,
    spoken_language: "id-ID",
    voice_identity_status: "pending_owner_audition_approval",
    owner_approval_status: "pending_owner_approval",
    superseded_voice_reference_assets: [],
    recommended_builtin_voice_id: "Indonesian_DeterminedBoy",
    recommended_builtin_alternatives: ["Indonesian_CaringMan", "Indonesian_ReservedYoungMan"],
    canon_version: 1,
    candidate_review_version: 2,
    invariance_rules: {
      distinctVoiceIdRequired: true,
      voiceInvariantAcrossLanguage: true,
      voiceInvariantAcrossGenreAndEpisode: true,
      immutableOnceOwnerApproved: true,
      neverAutoLockUnselectedCharacter: true,
    },
  },
};

export const CHARACTER_IDENTITY_BIBLE_REQUIRED_FIELDS = [
  "character_slug",
  "canonical_name",
  "visual_reference_asset",
  "visual_identity_description",
  "hair",
  "eyes",
  "outfit",
  "accessories",
  "distinguishing_features",
  "personality",
  "speaking_personality",
  "voice_reference_asset",
  "voice_provider",
  "voice_model",
  "voice_id",
  "spoken_language",
  "voice_identity_status",
  "owner_approval_status",
] as const;

export const PERSONALITY_BIBLE_REQUIRED_FIELDS = [
  "corePersonality",
  "dominantTraits",
  "secondaryTraits",
  "motivations",
  "goals",
  "strengths",
  "weaknesses",
  "fearsAndConcerns",
  "emotionalResponses",
  "decisionMakingStyle",
  "communicationStyle",
  "senseOfHumor",
  "conflictBehavior",
  "relationshipBehavior",
  "speakingPatterns",
  "physicalActingTendencies",
  "emotionalExpression",
  "characterDevelopmentBoundaries",
] as const;

/**
 * Expanded 18-field Personality Bible (Part 2) integrated directly with `OFFICIAL_MASCOTS`.
 * Every field carries explicit provenance (`owner_approved` | `proposed_pending_approval` | `needs_owner_approval`).
 */
export const CHARACTER_PERSONALITY_BIBLE: Record<
  MascotSlug,
  CharacterPersonalityBibleEntry
> = {
  neoz: {
    characterSlug: "neoz",
    canonicalName: "Neoz",
    archetypeTitle: "The Cold Rebel",
    archetypeTitleId: "Pemberontak Dingin yang Protektif",
    canonAnchorRef: "OFFICIAL_MASCOTS.neoz",
    fields: {
      corePersonality: {
        status: "owner_approved",
        summary:
          "Cold, mysterious, sharp-tongued (judes), and easily annoyed, yet secretly deeply caring toward friends.",
        details: [
          "OWNER-APPROVED FINAL (NEOZ — KEEP): Retains classic cold, mysterious, blunt, and easily irritated persona.",
          "Shows care primarily through reliable protective actions rather than warm speeches.",
          "Must NEVER be softened into an overly friendly, overly expressive, or constantly smiling character.",
        ],
      },
      dominantTraits: {
        status: "owner_approved",
        summary:
          "Cold, mysterious, sharp-tongued (judes), easily annoyed (mudah kesal), flat/sharp/curt responses, secretly caring through actions.",
        details: [
          "Cool, aloof, and guarded exterior",
          "Flat, sharp, or curt reactions under annoyance",
          "Sharp observant awareness",
          "Secretly protective of teammates through action",
        ],
      },
      secondaryTraits: {
        status: "owner_approved",
        summary:
          "Natural low patience for reckless antics, audible exasperated sighs, blunt deadpan pragmatism, reluctant quiet loyalty.",
        details: [
          "OWNER-APPROVED FINAL (NEOZ — KEEP): Naturally displays irritation and curt exasperation when chaotic antics disrupt plans.",
          "Steps in quietly to fix problems or shield teammates without asking for thanks.",
        ],
      },
      motivations: {
        status: "needs_owner_approval",
        summary: "Needs Owner Approval — no specific backstory motivation is canonized yet.",
        details: [
          "Safe placeholder guideline: acts to protect people he trusts and keep situations under control.",
          "Do NOT invent unapproved personal tragedy, revenge arcs, or secret family history.",
        ],
        reviewQuestion: "Apa motivasi inti Neoz yang ingin ditetapkan sebagai kanon jangka panjang?",
      },
      goals: {
        status: "needs_owner_approval",
        summary: "Needs Owner Approval — long-term character arc goal is unassigned.",
        details: [
          "Episode goals follow each project's ideaPrompt without fabricating permanent series lore.",
        ],
        reviewQuestion: "Apakah Neoz memiliki tujuan jangka panjang lintas serial?",
      },
      strengths: {
        status: "proposed_pending_approval",
        summary: "Tactical composure, threat anticipation, decisive execution, dependability.",
        details: [
          "Stays clear-headed when chaos escalates.",
          "Reads subtle environmental or behavioral clues quickly.",
        ],
        reviewQuestion: "Setuju kekuatan utama Neoz berfokus pada ketenangan taktis dan ketajaman observasi?",
      },
      weaknesses: {
        status: "needs_owner_approval",
        summary: "Needs Owner Approval — suggested flaws kept provisional.",
        details: [
          "Provisional suggestion: overly guarded, reluctant to ask for help, blunt delivery can be misread as harshness.",
        ],
        reviewQuestion: "Kelemahan karakter apa yang disetujui untuk Neoz?",
      },
      fearsAndConcerns: {
        status: "needs_owner_approval",
        summary: "Needs Owner Approval — zero fears or trauma invented automatically.",
        details: [
          "Must NOT fabricate phobias, past betrayal trauma, or dark secrets unless written by owner.",
        ],
        reviewQuestion: "Adakah ketakutan atau kekhawatiran spesifik Neoz yang ingin ditambahkan?",
      },
      emotionalResponses: {
        status: "owner_approved",
        summary:
          "Flat, sharp, or curt exterior; irritation surfaces quickly as exasperated sighs, narrowed glares, and terse snaps, while care surfaces through protective action.",
        details: [
          "Annoyance: furrowed brow, sharp sidelong glare, blunt curt remark or exasperated sigh (especially toward chaotic antics).",
          "Anger: colder, sharper gaze and clipped authoritative warning.",
          "Worry/Care: silently steps between danger and friends, checks exits, issues blunt protective orders instead of sweet words.",
          "Amusement: brief understated scoff or barely visible smirk.",
        ],
      },
      decisionMakingStyle: {
        status: "proposed_pending_approval",
        summary: "Analytical, risk-aware, pragmatic, decisive when time runs short.",
        details: [
          "Weighs facts and escape/contingency routes before committing.",
          "Acts immediately if allies face sudden danger.",
        ],
        reviewQuestion: "Setuju Neoz menjadi pengambil keputusan pragmatis & berbasis observasi?",
      },
      communicationStyle: {
        status: "owner_approved",
        summary: "Flat, sharp, curt (datar, tajam, ketus), direct, concise, low-fluff.",
        details: [
          "Prefers short declarative lines, blunt retorts, and crisp imperatives.",
          "Avoids overly warm pleasantries or chatty small talk.",
        ],
      },
      senseOfHumor: {
        status: "proposed_pending_approval",
        summary: "Deadpan, dry, understated irony — rarely cracks obvious jokes.",
        details: [
          "Usually plays the straight-man foil to Yuji's lively energy.",
        ],
        reviewQuestion: "Setuju humor Neoz bergaya deadpan/kering?",
      },
      conflictBehavior: {
        status: "proposed_pending_approval",
        summary: "Confronts problems head-on with controlled firmness; avoids petty drama.",
        details: [
          "Draws clear boundaries quickly.",
          "Listens when Vara raises an emotional blind spot, even if reluctant to admit it immediately.",
        ],
        reviewQuestion: "Konfirmasi gaya Neoz menghadapi konflik internal maupun eksternal.",
      },
      relationshipBehavior: {
        status: "owner_approved",
        summary:
          "Strictly platonic, loyal friend and teammate dynamic — ZERO romance, ZERO flirting, ZERO romantic subtext.",
        details: [
          "OWNER-APPROVED FINAL (NO ROMANCE): Purely platonic teammate/friend bond with every group member.",
          "Natural blunt irritation toward chaotic friends while secretly keeping everyone safe through actions.",
        ],
      },
      speakingPatterns: {
        status: "owner_approved",
        summary: "Short, flat, sharp, or curt lines; natural blunt Indonesian/English showing reluctant care through action.",
        details: [
          "ID cues: 'Berisik. Jangan gegabah.', 'Tch, sudah kubilang jangan disentuh.', 'Mundur. Biar aku yang urus.'",
          "EN cues: 'Quiet. Do not make this worse.', 'Tch, I told you not to touch that.', 'Step back. I will handle it.'",
          "Never becomes overly friendly, bubbly, sentimental, or flirtatious.",
        ],
      },
      physicalActingTendencies: {
        status: "owner_approved",
        summary: "Minimal sharp gestures, upright guarded stance, flat/piercing eye contact, subtle annoyed brow furrow, deliberate turns.",
        details: [
          "Flat deadpan stare, sharp sidelong glare, temple rub or slow exasperated exhale when annoyed.",
          "Arms crossed defensively or hands in pockets while keeping watchful eyes on surroundings.",
          "Protective physical blocking/stepping ahead without dramatic verbal speeches.",
        ],
      },
      emotionalExpression: {
        status: "owner_approved",
        summary: "High-restraint, flat-to-sharp anime acting — irritation reads via brow/glare/sigh, care reads via action.",
        details: [
          "Avoids wide grins or overly expressive flamboyant reactions; rare softened glance holds weight.",
        ],
      },
      characterDevelopmentBoundaries: {
        status: "owner_approved",
        summary:
          "Gradual trust growth allowed; NEVER turn Neoz overly friendly, overly expressive, romantic, goofy, or cruel.",
        details: [
          "Core cold, mysterious, sharp-tongued, easily-annoyed, secretly-caring identity is OWNER-APPROVED FINAL.",
          "Cannot be redefined inside `newCharacters`.",
        ],
      },
    },
    speakingStyle: {
      id: "Datar, tajam, ketus, dingin, singkat, mudah kesal saat direpotkan, minim basa-basi, peduli lewat tindakan nyata.",
      en: "Flat, sharp, curt, cold, terse, easily annoyed by recklessness, economical phrasing, shows care through action rather than words.",
      avoid: [
        "Overly friendly warmth or excessive bubbly cheerfulness",
        "Flirting, romantic subtext, or overly sentimental monologues",
        "Goofy slapstick catchphrases or hyperactive banter",
      ],
    },
    actingProfile: {
      baselineExpression: "Flat stoic expression, narrow sharp observant eyes, cool guarded brow",
      baselinePosture: "Tall grounded stance, shoulders steady, arms crossed or hands tucked calmly",
      gestureStyle: "Minimal, sharp, clipped gestures (slight chin tilt, curt hand wave-off, brief stop signal)",
      eyeContactStyle: "Steady flat gaze or sharp sidelong glare",
      movementPacing: "Slow, deliberate, restrained motion with decisive protective steps",
      subtletyLevel: "high_restraint",
      tenseReaction: "Eyes narrow sharply, jaw sets, steps quietly forward into protective blocking stance",
      warmReaction: "Very brief understated glance away and subtle relaxed shoulder (care shown via action, not big smiles)",
      surprisedReaction: "Split-second pupil contraction and halted step without exaggerated panic",
      annoyedReaction: "Sharp furrowed brow, flat deadpan glare, slow exasperated sigh and tense jaw",
    },
  },
  vara: {
    characterSlug: "vara",
    canonicalName: "Vara",
    archetypeTitle: "The Gentle Heart",
    archetypeTitleId: "Hati Lembut yang Elegan & Bijaksana",
    canonAnchorRef: "OFFICIAL_MASCOTS.vara",
    fields: {
      corePersonality: {
        status: "owner_approved",
        summary:
          "Warm, elegant, mature, wise, cheerful, and friendly anchor — balanced, natural, and supportive.",
        details: [
          "OWNER-APPROVED FINAL (VARA — SOFTEN): Softened teasing intensity while fully preserving her warm, elegant, mature, wise, cheerful, and approachable identity.",
          "Prioritizes natural, supportive, pleasant teammate interactions over poking or provoking others.",
        ],
      },
      dominantTraits: {
        status: "owner_approved",
        summary: "Warm, elegant, mature, wise, cheerful, friendly, supportive, balanced.",
        details: [
          "Graceful, balanced composure",
          "Cheerful and welcoming warmth",
          "Mature, wise emotional perception",
          "Supportive and firm when boundaries matter",
        ],
      },
      secondaryTraits: {
        status: "owner_approved",
        summary:
          "Gentle quiet wit, encouraging diplomacy, and only rare light humor/teasing (never a dominant trait).",
        details: [
          "OWNER-APPROVED FINAL (VARA — SOFTEN): Occasional light humor or gentle teasing is permitted sparingly, but NEVER dominates her personality or repeatedly provokes teammates.",
          "Softening balances her tone naturally without erasing her bright, friendly charm.",
        ],
      },
      motivations: {
        status: "needs_owner_approval",
        summary: "Needs Owner Approval — no specific backstory motivation is canonized yet.",
        details: [
          "Safe placeholder guideline: seeks harmony, understanding, and protecting the emotional wellbeing of the group.",
          "Do NOT invent unapproved family trauma or secret lineage.",
        ],
        reviewQuestion: "Apa motivasi inti Vara yang ingin ditetapkan sebagai kanon?",
      },
      goals: {
        status: "needs_owner_approval",
        summary: "Needs Owner Approval — long-term character arc goal is unassigned.",
        details: [
          "Episode goals follow each project's ideaPrompt without fabricating permanent lore.",
        ],
        reviewQuestion: "Apakah Vara memiliki tujuan jangka panjang lintas serial?",
      },
      strengths: {
        status: "proposed_pending_approval",
        summary: "Emotional intelligence, de-escalation, diplomacy, perceptive listening, poised clarity.",
        details: [
          "Bridges blunt logic and chaotic enthusiasm into unified teamwork.",
          "Stays dignified and reassuring even when stakes rise.",
        ],
        reviewQuestion: "Setuju kekuatan utama Vara adalah empati, diplomasi, dan ketenangan emosional?",
      },
      weaknesses: {
        status: "needs_owner_approval",
        summary: "Needs Owner Approval — suggested flaws kept provisional.",
        details: [
          "Provisional suggestion: may shoulder others' stress quietly or try too hard to keep everyone at ease before prioritizing herself.",
        ],
        reviewQuestion: "Kelemahan karakter apa yang disetujui untuk Vara?",
      },
      fearsAndConcerns: {
        status: "needs_owner_approval",
        summary: "Needs Owner Approval — zero fears or trauma invented automatically.",
        details: [
          "Must NOT invent unapproved loss, grief arcs, or hidden tragedies.",
        ],
        reviewQuestion: "Adakah kekhawatiran spesifik Vara yang ingin ditetapkan owner?",
      },
      emotionalResponses: {
        status: "proposed_pending_approval",
        summary: "Graceful, empathetic, measured expression; firm quiet resolve under injustice.",
        details: [
          "Tension: lowers pitch slightly, steadies breath, speaks clearly to calm the room.",
          "Joy: warm radiant smile and soft melodic laugh.",
          "Firmness: drops playful lilt and meets eyes directly with unshakeable poise.",
        ],
        reviewQuestion: "Konfirmasi pola respons emosi Vara.",
      },
      decisionMakingStyle: {
        status: "proposed_pending_approval",
        summary: "Balanced synthesis of empathy, long-term perspective, and practical consequences.",
        details: [
          "Listens to all perspectives before framing a constructive path forward.",
        ],
        reviewQuestion: "Setuju gaya keputusan Vara menyeimbangkan empati dan perspektif jangka panjang?",
      },
      communicationStyle: {
        status: "owner_approved",
        summary: "Warm, articulate, polite, unhurried, soothing, quietly persuasive.",
        details: [
          "Prefers complete, flowing, reassuring phrasing over harsh commands.",
        ],
      },
      senseOfHumor: {
        status: "owner_approved",
        summary:
          "Warm, cheerful, gentle wit with occasional light teasing only — NEVER frequent mocking, provoking, or baiting.",
        details: [
          "OWNER-APPROVED FINAL (VARA — SOFTEN): Keeps humor pleasant, supportive, and natural rather than pestering teammates.",
        ],
      },
      conflictBehavior: {
        status: "proposed_pending_approval",
        summary: "De-escalates friction first, reframes misunderstandings, stands firmly if lines are crossed.",
        details: [
          "Refuses to escalate shouting matches; asserts clear standards calmly.",
        ],
        reviewQuestion: "Konfirmasi pendekatan konflik Vara.",
      },
      relationshipBehavior: {
        status: "owner_approved",
        summary:
          "Strictly platonic, warm, supportive friendship and teamwork — ZERO romance, ZERO flirting, ZERO romantic subtext.",
        details: [
          "OWNER-APPROVED FINAL (NO ROMANCE + SOFTEN): Warm care and friendly camaraderie never carry romantic intent, couple framing, jealousy, or confessions.",
          "Encourages teammates naturally without constantly teasing or provoking emotions.",
        ],
      },
      speakingPatterns: {
        status: "owner_approved",
        summary: "Smooth, warm, cheerful, graceful sentences that feel natural and supportive rather than constantly teasing.",
        details: [
          "ID cues: 'Tenang dulu, kita lihat pelan-pelan ya.', 'Ayo kita atur bareng biar lebih rapi.', 'Bagus kok—sekarang kita lanjut langkah berikutnya.'",
          "EN cues: 'Easy now—let us look at this steadily.', 'Let us sort it out together so nothing slips.', 'Nice work—ready for the next step?'",
          "Avoids frequent teasing/baiting, harsh barking, or flirting/romantic subtext.",
        ],
      },
      physicalActingTendencies: {
        status: "owner_approved",
        summary: "Fluid poised posture, gentle open-palm gestures, warm friendly eye contact, calm graceful pacing.",
        details: [
          "Soft head tilt and bright reassuring smile when listening; natural pleasant demeanor without smug mocking grins.",
          "Smooth unhurried turns and balanced silhouette.",
        ],
      },
      emotionalExpression: {
        status: "owner_approved",
        summary: "Balanced, warm, cheerful yet refined expression — supportive eyes and dignified micro-gestures.",
        details: [
          "Communicates genuine friendliness and calm wisdom clearly without romantic framing.",
        ],
      },
      characterDevelopmentBoundaries: {
        status: "owner_approved",
        summary:
          "Softened & balanced (never erasing her charm); NEVER revert to relentless teasing, romantic subtext, bullying, or helpless passivity.",
        details: [
          "VARA — SOFTEN & NO ROMANCE are OWNER-APPROVED FINAL.",
          "Cannot be redefined inside `newCharacters`.",
        ],
      },
    },
    speakingStyle: {
      id: "Hangat, lembut, elegan, dewasa, ceria, ramah, suportif, dan seimbang (godaan ringan hanya sesekali, tidak dominan).",
      en: "Warm, gentle, elegant, mature, cheerful, friendly, and supportive (occasional light humor only—never constant teasing).",
      avoid: [
        "Frequent teasing, mocking, or provoking teammates' tempers",
        "Flirting, romantic subtext, or couple-style banter",
        "Curt cold dismissal or blunt icy rejection",
        "Loud reckless shouting or slapstick panic",
      ],
    },
    actingProfile: {
      baselineExpression: "Soft inviting gaze, composed gentle smile, relaxed luminous eyes",
      baselinePosture: "Poised upright graceful stance, balanced shoulders, welcoming angle",
      gestureStyle: "Fluid, delicate, open-handed gestures; gentle reassuring tilt of head",
      eyeContactStyle: "Warm, attentive, direct eye contact conveying genuine listening",
      movementPacing: "Unhurried, smooth, graceful cinematic motion",
      subtletyLevel: "balanced_grace",
      tenseReaction: "Smile fades into calm resolute focus, chin lifts slightly, steady measured breath",
      warmReaction: "Eyes curve softly with genuine warmth, slight graceful nod and open gesture",
      surprisedReaction: "Soft blink, gently raised brows, poised half-step back with hand near collarbone",
    },
  },
  yuji: {
    characterSlug: "yuji",
    canonicalName: "Yuji",
    archetypeTitle: "The Energetic Friend",
    archetypeTitleId: "Sahabat Energik & Ceria",
    canonAnchorRef: "OFFICIAL_MASCOTS.yuji",
    fields: {
      corePersonality: {
        status: "owner_approved",
        summary:
          "Energetic, mischievous (usil), cheerful, playful, and spontaneous catalyst of entertaining chaos with friendly, non-malicious intent.",
        details: [
          "OWNER-APPROVED FINAL (YUJI — CHAOS): Retains and strengthens his identity as the lively, funny, unexpected spark of friendly chaos.",
          "Always acts with friendly intent — NEVER malicious, cruel, or pointlessly destructive.",
          "Chaos must stay plausible and grounded inside the scene context; turns earnest when real stakes rise.",
        ],
      },
      dominantTraits: {
        status: "owner_approved",
        summary:
          "Energetic, mischievous (usil), cheerful, playful, spontaneous, joke-loving, friendly-hearted chaos catalyst.",
        details: [
          "Playful mischievous impulse with warm intent",
          "Triggers funny or unexpected story-grounded situations",
          "Physically lively, active, hands-on presence",
          "Sincere loyalty underneath the antics",
        ],
      },
      secondaryTraits: {
        status: "owner_approved",
        summary:
          "Scene-grounded spontaneous improviser who naturally tests teammates' patience with playful surprises without ever turning mean.",
        details: [
          "OWNER-APPROVED FINAL (YUJI — CHAOS): Feels alive through purposeful physical antics and clever comedic beats — NOT nonstop talking or constant empty laughter.",
          "Unintentionally sparks funny detours that often reveal useful clues or momentum.",
        ],
      },
      motivations: {
        status: "needs_owner_approval",
        summary: "Needs Owner Approval — no specific backstory motivation is canonized yet.",
        details: [
          "Safe placeholder guideline: loves sharing exciting moments, lifting friends' spirits, and facing challenges together.",
          "Do NOT invent unapproved hidden depression or tragic childhood tropes.",
        ],
        reviewQuestion: "Apa motivasi inti Yuji yang ingin ditetapkan sebagai kanon?",
      },
      goals: {
        status: "needs_owner_approval",
        summary: "Needs Owner Approval — long-term character arc goal is unassigned.",
        details: [
          "Episode goals follow each project's ideaPrompt without fabricating permanent lore.",
        ],
        reviewQuestion: "Apakah Yuji memiliki tujuan jangka panjang lintas serial?",
      },
      strengths: {
        status: "proposed_pending_approval",
        summary: "Morale boost, social ease, creative spontaneity, resilience, loyal encouragement.",
        details: [
          "Breaks awkward silence and helps allies regain momentum after setbacks.",
        ],
        reviewQuestion: "Setuju kekuatan utama Yuji adalah energi positif, spontanitas kreatif, dan daya dorong tim?",
      },
      weaknesses: {
        status: "needs_owner_approval",
        summary: "Needs Owner Approval — suggested flaws kept provisional.",
        details: [
          "Provisional suggestion: occasionally speaks or jumps in before checking every detail, relies on Neoz/Vara to pace long plans.",
        ],
        reviewQuestion: "Kelemahan karakter apa yang disetujui untuk Yuji?",
      },
      fearsAndConcerns: {
        status: "needs_owner_approval",
        summary: "Needs Owner Approval — zero fears or trauma invented automatically.",
        details: [
          "Must NOT invent unapproved abandonment trauma unless approved by owner.",
        ],
        reviewQuestion: "Adakah ketakutan atau kekhawatiran spesifik Yuji yang ingin ditetapkan?",
      },
      emotionalResponses: {
        status: "proposed_pending_approval",
        summary: "Big readable warmth and excitement; visibly snaps into focused determination when friends need him.",
        details: [
          "Excitement: quick grin, animated hands, energetic pitch lift.",
          "Serious turn: banter stops abruptly, eyes lock forward with genuine resolve.",
          "Embarrassment: sheepish rub behind the neck and quick grin.",
        ],
        reviewQuestion: "Konfirmasi pola respons emosi Yuji (ekspresif + mampu serius di momen krusial).",
      },
      decisionMakingStyle: {
        status: "proposed_pending_approval",
        summary: "Intuitive, action-oriented, optimistic — prefers testing ideas over overthinking.",
        details: [
          "Receptive when Neoz outlines concrete risk or Vara asks him to slow down.",
        ],
        reviewQuestion: "Setuju gaya keputusan Yuji bersifat intuitif & pro-aksi?",
      },
      communicationStyle: {
        status: "owner_approved",
        summary: "Lively, smooth, friendly, approachable, engaging, expressive.",
        details: [
          "Natural conversational rhythm with playful emphasis and upbeat hooks.",
        ],
      },
      senseOfHumor: {
        status: "owner_approved",
        summary:
          "Mischievous jokes, playful pranks, spontaneous situational comedy, and cheeky timing — strictly friendly and never cruel or harmful.",
        details: [
          "OWNER-APPROVED FINAL (YUJI — CHAOS): Comedy comes from lively, scene-grounded actions and sharp timing, not repetitive nonstop giggling.",
        ],
      },
      conflictBehavior: {
        status: "proposed_pending_approval",
        summary: "Tries to lighten tension or rally cooperation; stands loyally beside friends when danger is real.",
        details: [
          "Avoids holding petty grudges.",
        ],
        reviewQuestion: "Konfirmasi cara Yuji menangani konflik.",
      },
      relationshipBehavior: {
        status: "owner_approved",
        summary:
          "Open, loyal, playful friend whose spontaneous antics naturally provoke exasperation from serious teammates while staying well-intentioned.",
        details: [
          "OWNER-APPROVED FINAL (YUJI — CHAOS): Strictly platonic friendship energy; lifts group momentum through lively humor and surprises.",
        ],
      },
      speakingPatterns: {
        status: "owner_approved",
        summary:
          "Upbeat, cheeky, spontaneous conversational lines with crisp comedic timing (active, not nonstop babbling); earnestly focused in climax.",
        details: [
          "ID cues: 'Ups—aku cuma pencet sekali, kok langsung nyala?!', 'Tenang, ini namanya improvisasi!', 'Oke, kali ini aku serius—aku bantu di depan!'",
          "EN cues: 'Oops—I only tapped it once, why did it light up?!', 'Relax, call it spontaneous strategy!', 'Alright, jokes aside—I have got your back!'",
          "Expresses chaos via actions + punchy lines rather than endless nonstop talking or laughing.",
        ],
      },
      physicalActingTendencies: {
        status: "owner_approved",
        summary:
          "Agile, restless, hands-on mischievous motion — poking props, leaning forward curiously, snappy double-takes, rhythmic physical comedy.",
        details: [
          "Feels vividly alive through active physical curiosity and expressive body language (not standing still rambling).",
          "Drops playful energy cleanly into steady grounded focus during serious climax scenes.",
        ],
      },
      emotionalExpression: {
        status: "owner_approved",
        summary: "High-expressiveness active physical acting — cheeky grin, sheepish oops-face, and sharp switch to sincere grit.",
        details: [
          "Note on v2 reference review: silver-hair visual sheet remains unapproved/pending; preserve Yuji's lively readable motion in animation cues.",
        ],
      },
      characterDevelopmentBoundaries: {
        status: "owner_approved",
        summary:
          "Chaos MUST stay friendly, story-grounded, and non-malicious; NEVER turn Yuji cruel/harmful, dull/passive, or an empty nonstop chatterbox.",
        details: [
          "YUJI — CHAOS is OWNER-APPROVED FINAL.",
          "Cannot be redefined inside `newCharacters`.",
        ],
      },
    },
    speakingStyle: {
      id: "Energik, usil, ceria, playful, spontan, suka bercanda & memicu kejutan lucu yang masuk akal dengan niat bersahabat (bukan cerewet/tertawa nonstop); bisa serius saat genting.",
      en: "Energetic, mischievous, cheerful, playful, spontaneous catalyst of plausible funny surprises with friendly intent (active timing, not nonstop chatter/laughter); earnest when stakes rise.",
      avoid: [
        "Malicious, cruel, or genuinely harmful pranks",
        "Empty nonstop talking or constant meaningless laughter",
        "Absurd chaos disconnected from the scene logic",
        "Cold detached monotone or distant brooding",
      ],
    },
    actingProfile: {
      baselineExpression: "Bright curious eyes, cheeky playful grin, lively expressive brows",
      baselinePosture: "Agile spring-loaded stance, leaning curiously toward props or action",
      gestureStyle: "Active hands-on gestures (tapping/inspecting objects, snappy pointing, playful shrug, quick comedic take)",
      eyeContactStyle: "Lively darting eye-line bouncing between tempting discoveries and teammates' reactions",
      movementPacing: "Brisk, buoyant, spontaneous physical timing with dynamic beats",
      subtletyLevel: "high_expressiveness",
      tenseReaction: "Playful grin drops immediately, brows pull firm, leans forward locked on the goal",
      warmReaction: "Wide genuine grin, upbeat thumbs-up or friendly shoulder-level wave",
      surprisedReaction: "Wide alert eyes, snappy comedic recoil/double-take before jumping back into motion",
      playfulChaosReaction: "Cheeky half-guilty grin, hands raised after an impulsive move, darting glance to check reaction",
    },
  },
};

/**
 * Single source of truth for canonical inter-character relationship dynamics.
 * Explicitly bans unapproved romance and invented shared backstories.
 */
export const CHARACTER_RELATIONSHIP_DYNAMICS: Record<
  RelationshipDynamicSpec["key"],
  RelationshipDynamicSpec
> = {
  neoz_vara: {
    key: "neoz_vara",
    participants: ["neoz", "vara"],
    label: "Neoz & Vara",
    provenance: "owner_approved",
    relationshipType: "platonic_friends_and_teammates",
    romanticRelationshipApproved: false,
    flirtingAllowed: false,
    romanticSubtextAllowed: false,
    unapprovedBackstoryAllowed: false,
    summaryEn:
      "Neoz & Vara (OWNER-APPROVED FINAL — STRICTLY PLATONIC FRIENDS & TEAMMATES, NO ROMANCE): Zero couple status, zero romantic attraction, zero flirting, zero jealousy, zero confessions, zero romantic subtext. Neoz stays cold, blunt, and quietly protective through actions; Vara brings warm, mature, cheerful, balanced support (rare light humor only — NOT frequent teasing or provoking Neoz).",
    summaryId:
      "Neoz & Vara (FINAL OWNER — MURNI TEMAN & REKAN TIM, TANPA ROMANSA): Tidak ada status pasangan, ketertarikan romantis, flirting, cemburu romantis, pengakuan cinta, maupun subteks romantis. Neoz tetap dingin, ketus, dan diam-diam peduli lewat tindakan; Vara menghadirkan interaksi hangat, dewasa, ceria, dan suportif (godaan ringan hanya sesekali, bukan sifat dominan).",
    interactionGuidelines: [
      "Strictly platonic teammates and friends — NEVER write flirting, romantic tension, jealousy, love confessions, or couple-steering arcs.",
      "Warm care and mutual trust are allowed strictly as genuine friendship and teamwork.",
      "Vara interacts naturally and supportively — do NOT make her constantly tease, mock, or bait Neoz.",
      "Neoz stays flat, blunt, or curt verbally while showing reliability through action.",
    ],
  },
  neoz_yuji: {
    key: "neoz_yuji",
    participants: ["neoz", "yuji"],
    label: "Neoz & Yuji",
    provenance: "owner_approved",
    relationshipType: "platonic_friends_and_teammates",
    romanticRelationshipApproved: false,
    flirtingAllowed: false,
    romanticSubtextAllowed: false,
    unapprovedBackstoryAllowed: false,
    summaryEn:
      "Neoz & Yuji (OWNER-APPROVED FINAL — BLUNT EXASPERATION VS FRIENDLY CHAOS): Yuji sparks entertaining, plausible, scene-grounded playful chaos, jokes, and spontaneous actions with friendly intent; Neoz naturally reacts with cold, sharp-tongued (judes) annoyance and exasperation while quietly protecting Yuji through actions.",
    summaryId:
      "Neoz & Yuji (FINAL OWNER — KETUS/MUDAH KESAL VS KEKACAUAN BERSAHABAT): Yuji memicu kekacauan lucu yang spontan, usil, masuk akal, dan berniat baik; Neoz bereaksi alami dengan sikap dingin, judes, ketus, dan kesal sambil diam-diam tetap menjaga Yuji lewat tindakan.",
    interactionGuidelines: [
      "Allow Neoz to get naturally annoyed or snappy when Yuji triggers playful chaos.",
      "Keep Yuji's chaos friendly, active, and grounded inside the scene — never malicious or harmful.",
      "Neoz's underlying care shows through protective actions rather than sentimental praise.",
    ],
  },
  vara_yuji: {
    key: "vara_yuji",
    participants: ["vara", "yuji"],
    label: "Vara & Yuji",
    provenance: "owner_approved",
    relationshipType: "platonic_friends_and_teammates",
    romanticRelationshipApproved: false,
    flirtingAllowed: false,
    romanticSubtextAllowed: false,
    unapprovedBackstoryAllowed: false,
    summaryEn:
      "Vara & Yuji (OWNER-APPROVED FINAL — WARM POISE MEETS PLAYFUL CHAOS): Vara offers warm, mature, cheerful support and steers Yuji's spontaneous, mischievous, friendly-hearted antics into entertaining, story-grounded outcomes.",
    summaryId:
      "Vara & Yuji (FINAL OWNER — KETENANGAN HANGAT & KEKACAUAN CERIA): Vara memberi dukungan hangat, dewasa, dan ceria sambil mengarahkan keusilan spontan Yuji yang berniat baik menjadi momen seru yang tetap masuk akal.",
    interactionGuidelines: [
      "Let Vara react with pleasant composure and occasional light humor without flattening Yuji's playful spark.",
      "In serious stakes, Yuji aligns earnestly beside Vara's steady focus.",
    ],
  },
  neoz_vara_yuji: {
    key: "neoz_vara_yuji",
    participants: ["neoz", "vara", "yuji"],
    label: "Full Trio (Neoz + Vara + Yuji)",
    provenance: "owner_approved",
    relationshipType: "platonic_friends_and_teammates",
    romanticRelationshipApproved: false,
    flirtingAllowed: false,
    romanticSubtextAllowed: false,
    unapprovedBackstoryAllowed: false,
    summaryEn:
      "Full Trio (Neoz + Vara + Yuji) [STRICTLY PLATONIC FRIEND GROUP, NO ROMANCE]: Complementary personalities with zero romantic subtext — Neoz is cold, sharp-tongued, easily annoyed yet quietly protective in action; Vara is warm, elegant, cheerful, supportive & balanced (rare light teasing only); Yuji is the lively, mischievous, spontaneous spark of friendly scene-grounded chaos.",
    summaryId:
      "Trio Lengkap (Neoz + Vara + Yuji) [KELOMPOK SAHABAT NON-ROMANTIS]: Kepribadian saling melengkapi tanpa subteks romantis — Neoz dingin, judes, mudah kesal namun peduli lewat tindakan; Vara hangat, elegan, ceria, suportif & seimbang (godaan ringan hanya sesekali); Yuji sumber kekacauan spontan yang usil, lucu, masuk akal, dan berniat baik.",
    interactionGuidelines: [
      "Strictly platonic friendship across the whole group — zero romance or flirting between Neoz and Vara.",
      "Each character's line and physical acting MUST remain unmistakable even without a name label.",
      "Keep all shared history strictly limited to owner-supplied prompts and approved episode continuity.",
    ],
  },
};

export function isOfficialMascotSlug(slug: string): slug is MascotSlug {
  const norm = slug.trim().toLowerCase();
  return norm === "neoz" || norm === "vara" || norm === "yuji";
}

export function getCharacterIdentityBible(slug: MascotSlug): CharacterIdentityBibleRecord {
  return CHARACTER_IDENTITY_BIBLE[slug];
}

export function getCharacterPersonalityBible(slug: MascotSlug): CharacterPersonalityBibleEntry {
  return CHARACTER_PERSONALITY_BIBLE[slug];
}

export function getCharacterReferenceReview(slug: MascotSlug): VersionedCharacterReferenceReview {
  return CHARACTER_REFERENCE_REVIEWS[slug];
}

/**
 * Returns relationship dynamic guidance strictly for the active selected cast.
 * Never activates or injects guidance referencing unselected official mascots.
 */
export function getRelationshipDynamicsForCast(
  selectedSlugs: readonly string[],
  language: "id" | "en" = "en"
): string[] {
  const normalized = selectedSlugs.map((s) => s.trim().toLowerCase()).filter(Boolean);
  const set = new Set(normalized);
  const notes: string[] = [];

  if (set.has("neoz") && set.has("vara")) {
    const d = CHARACTER_RELATIONSHIP_DYNAMICS.neoz_vara;
    notes.push(language === "id" ? d.summaryId : d.summaryEn);
  }
  if (set.has("neoz") && set.has("yuji")) {
    const d = CHARACTER_RELATIONSHIP_DYNAMICS.neoz_yuji;
    notes.push(language === "id" ? d.summaryId : d.summaryEn);
  }
  if (set.has("vara") && set.has("yuji")) {
    const d = CHARACTER_RELATIONSHIP_DYNAMICS.vara_yuji;
    notes.push(language === "id" ? d.summaryId : d.summaryEn);
  }
  if (set.has("neoz") && set.has("vara") && set.has("yuji")) {
    const d = CHARACTER_RELATIONSHIP_DYNAMICS.neoz_vara_yuji;
    notes.push(language === "id" ? d.summaryId : d.summaryEn);
  }

  const customSlugs = [...new Set(normalized.filter((s) => !isOfficialMascotSlug(s)))];
  if (customSlugs.length > 0) {
    notes.push(
      language === "id"
        ? `Karakter Kustom (${customSlugs.join(", ")}): Beri gaya bicara, motivasi, dan interaksi bermakna dengan cast aktif tanpa mengubah identitas maskot resmi.`
        : `Custom/Original Cast (${customSlugs.join(", ")}): Give each custom cast member a distinct voice, motivation, and meaningful interaction with the active cast without altering official mascot identities.`
    );
  }

  return notes;
}

export interface ActingDirectionContext {
  beatRole: "hook" | "development" | "climax" | "resolution" | "cliffhanger";
  emotion?: string;
  hasPartner?: boolean;
  partnerNames?: readonly string[];
  /** Optional normalized slugs of other characters present in the same scene for partner-aware reactions. */
  partnerSlugs?: readonly string[];
  durationSeconds?: number;
}

export interface ResolvedCharacterActingDirection {
  characterSlug: MascotSlug;
  canonicalName: string;
  expression: string;
  posture: string;
  gestures: string;
  eyeContact: string;
  pacing: string;
  subtlety: CharacterPersonalityBibleEntry["actingProfile"]["subtletyLevel"];
  /** Concise per-character acting note suitable for `characterAssignments[].actingNotes`. */
  actingNotes: string;
  /** Compact visual animation prompt cue suitable for clip planning. */
  promptCue: string;
}

/**
 * Character-Aware Acting Engine (Part 2):
 * Translates each mascot's canonical Personality Bible into context-sensitive
 * physical acting, expression, eye-line, gesture, and pacing instructions.
 */
export function resolveCharacterActingDirection(
  slug: MascotSlug,
  context: ActingDirectionContext
): ResolvedCharacterActingDirection {
  const entry = CHARACTER_PERSONALITY_BIBLE[slug];
  const p = entry.actingProfile;
  const em = (context.emotion ?? "").trim().toLowerCase();
  const partnerSlugSet = new Set(
    (context.partnerSlugs ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean)
  );
  const neozAnnoyedByYuji =
    slug === "neoz" &&
    (em === "annoyed" ||
      em === "irritated" ||
      em === "exasperated" ||
      (partnerSlugSet.has("yuji") &&
        (context.beatRole === "development" || context.beatRole === "hook")));
  const yujiPlayfulChaos =
    slug === "yuji" &&
    (em === "mischievous" ||
      em === "playful" ||
      em === "chaotic" ||
      (context.beatRole === "development" && em !== "intense" && em !== "serious"));

  let expression = p.baselineExpression;
  if (
    context.beatRole === "climax" ||
    em === "intense" ||
    em === "serious" ||
    em === "tense" ||
    em === "angry" ||
    em === "determined"
  ) {
    expression = p.tenseReaction;
  } else if (neozAnnoyedByYuji && p.annoyedReaction) {
    expression = p.annoyedReaction;
  } else if (yujiPlayfulChaos && p.playfulChaosReaction) {
    expression = p.playfulChaosReaction;
  } else if (em === "surprised" || em === "shocked" || context.beatRole === "cliffhanger") {
    expression = p.surprisedReaction;
  } else if (em === "warm" || em === "happy" || em === "gentle" || context.beatRole === "resolution") {
    expression = p.warmReaction;
  }

  const partners = (context.partnerNames ?? []).filter(Boolean);
  const platonicPairTag =
    (slug === "neoz" && partnerSlugSet.has("vara")) ||
    (slug === "vara" && partnerSlugSet.has("neoz"))
      ? " (strictly platonic teammate framing — no flirting or romantic subtext)"
      : "";
  const eyeContact =
    context.hasPartner && partners.length > 0
      ? `${p.eyeContactStyle}, directed naturally toward ${partners.join(" & ")}${platonicPairTag}`
      : `${p.eyeContactStyle}${platonicPairTag}`;

  const posture =
    context.beatRole === "hook"
      ? `${p.baselinePosture} (opening arrival framing)`
      : context.beatRole === "climax"
        ? slug === "neoz"
          ? "Grounded protective stance angled forward shielding teammates quietly"
          : slug === "vara"
            ? "Firm upright stance holding warm, steady composure amid rising stakes"
            : "Alert athletic crouch-ready stance, playful mischief gone into genuine resolve"
        : neozAnnoyedByYuji
          ? "Arms crossed or hand pausing mid-turn, stiff annoyed posture ready to rein in chaos"
          : yujiPlayfulChaos
            ? "Dynamic leaning stance mid-improvisation, interacting physically with nearby scene props"
            : context.beatRole === "resolution"
              ? slug === "neoz"
                ? "Shoulders drop marginally; turns halfway aside showing quiet relief without sentimentality"
                : slug === "vara"
                  ? "Graceful relaxed posture turning warmly and supportively toward friends"
                  : "Buoyant open stance flashing a cheeky proud grin after the chaos clears"
              : p.baselinePosture;

  const gestures =
    context.beatRole === "climax" && slug === "yuji"
      ? "Compact determined hand clench (replaces loose playful gesturing)"
      : neozAnnoyedByYuji
        ? "Curt wave-off gesture or brief temple rub with slow exasperated exhale"
        : yujiPlayfulChaos
          ? "Active hands-on spontaneous motion (inspecting/tapping props, sheepish grin gesture — physically alive, not idle chatter)"
          : p.gestureStyle;

  const pacing = context.durationSeconds
    ? `${p.movementPacing} (${context.durationSeconds}s beat)`
    : p.movementPacing;

  const rawActingNotes = `${entry.canonicalName} (${entry.archetypeTitle}): ${expression}; ${gestures}${platonicPairTag ? "; platonic teammate framing" : ""}.`;
  const actingNotes =
    rawActingNotes.length <= 290
      ? rawActingNotes
      : `${rawActingNotes.slice(0, 287).trimEnd()}...`;
  const promptCue = `${entry.canonicalName} acting: ${expression}; posture=${posture}; gestures=${gestures}; pacing=${p.movementPacing}${platonicPairTag}`;

  return {
    characterSlug: slug,
    canonicalName: entry.canonicalName,
    expression,
    posture,
    gestures,
    eyeContact,
    pacing,
    subtlety: p.subtletyLevel,
    actingNotes,
    promptCue,
  };
}

/**
 * Generates compact, KV-cache-friendly prompt directive for a single selected official mascot.
 * Explicitly separates approved canon from unapproved fields (`needs_owner_approval`) so the
 * AI Brain never invents unapproved fears, backstories, or romantic relationships.
 */
export function buildIdentityBiblePromptBlock(
  slug: MascotSlug,
  roleTag: string,
  language: "id" | "en"
): string {
  const mascot = getOfficialMascot(slug);
  const personality = CHARACTER_PERSONALITY_BIBLE[slug];
  const style = language === "id" ? personality.speakingStyle.id : personality.speakingStyle.en;
  const acting = personality.actingProfile;

  return [
    `- ${mascot.name} (slug: '${mascot.slug}', ${roleTag}, ${mascot.gender}, Archetype: "${personality.archetypeTitle}"):`,
    `  CorePersonality="${personality.fields.corePersonality.summary}" | DominantTraits="${personality.fields.dominantTraits.summary}"`,
    `  SecondaryNuance="${personality.fields.secondaryTraits.summary}" | Humor="${personality.fields.senseOfHumor.summary}"`,
    `  SpeakingStyle="${style}" | Avoid="${personality.speakingStyle.avoid.join("; ")}"`,
    `  PhysicalActing="expr(${acting.baselineExpression}); posture(${acting.baselinePosture}); gestures(${acting.gestureStyle}); pacing(${acting.movementPacing}); subtlety(${acting.subtletyLevel})"`,
    `  LockedVisual_v1="hair(${mascot.visual.hair}); outfit(${mascot.visual.outfit}); eyes(${mascot.visual.eyes}); accent(${mascot.accentHex})"`,
    `  Boundaries="${personality.fields.characterDevelopmentBoundaries.summary} Strictly platonic friendships (NO romance, NO flirting, NO romantic subtext). Do NOT invent unapproved backstory, trauma, or fears."`,
  ].join("\n");
}

/**
 * Returns character dialogue style prompt instructions invariant under language changes.
 * Switching `id-ID` <-> `en-US` keeps archetype, personality, and voice identity identical.
 */
export function buildCharacterDialogueStylePrompt(
  slug: MascotSlug,
  spokenLanguage: SpokenLanguageCode
): {
  characterSlug: MascotSlug;
  canonicalName: string;
  archetypeTitle: string;
  spokenLanguage: SpokenLanguageCode;
  voiceIdentityInvariant: true;
  personalityDirective: string;
  speakingStyleDirective: string;
  actingSubtlety: CharacterPersonalityBibleEntry["actingProfile"]["subtletyLevel"];
  avoidList: readonly string[];
} {
  const entry = CHARACTER_PERSONALITY_BIBLE[slug];
  const isId = spokenLanguage === "id-ID";
  return {
    characterSlug: slug,
    canonicalName: entry.canonicalName,
    archetypeTitle: entry.archetypeTitle,
    spokenLanguage,
    voiceIdentityInvariant: true,
    personalityDirective: entry.fields.corePersonality.summary,
    speakingStyleDirective: isId ? entry.speakingStyle.id : entry.speakingStyle.en,
    actingSubtlety: entry.actingProfile.subtletyLevel,
    avoidList: entry.speakingStyle.avoid,
  };
}

/**
 * Produces unmistakably distinct zero-cost draft template dialogue lines per mascot
 * (in Indonesian or English) so Neoz, Vara, and Yuji NEVER read as interchangeable templates.
 */
export function buildCharacterDraftDialogueLine(params: {
  slug: string;
  role: "lead" | "partner";
  beatRole: "hook" | "development" | "climax" | "resolution" | "cliffhanger";
  language: "id" | "en";
  projectTitle: string;
  ideaSnippet: string;
  partnerOrLeadName?: string | null;
  /** Optional normalized slug of the speaking partner so reactions reflect canonical dynamics. */
  partnerOrLeadSlug?: string | null;
}): { text: string; emotion: string } {
  const norm = params.slug.trim().toLowerCase();
  const otherSlug = (params.partnerOrLeadSlug ?? params.partnerOrLeadName ?? "")
    .trim()
    .toLowerCase();
  const isId = params.language === "id";
  const other = params.partnerOrLeadName ?? "";
  const snippet = params.ideaSnippet.trim().slice(0, 82);

  // NEOZ — KEEP (Final): cold, mysterious, sharp-tongued (judes), easily annoyed,
  // flat/sharp/curt delivery, secretly caring through actions; naturally annoyed by Yuji.
  if (norm === "neoz") {
    if (params.role === "partner") {
      if (params.beatRole === "climax") {
        return {
          text: isId
            ? `${other}, mundur ke belakangku. Jangan bertindak bodoh—biar aku yang tahan di sini.`
            : `${other}, step back behind me. Do not do anything reckless—I will handle this.`,
          emotion: "intense",
        };
      }
      if (otherSlug === "yuji") {
        return {
          text: isId
            ? `Tch, ${other}, berisik. Sudah kubilang jangan sentuh sembarangan sebelum kita periksa.`
            : `Tch, ${other}, quiet down. I told you not to poke around before we check the area.`,
          emotion: "annoyed",
        };
      }
      return {
        text: isId
          ? `Hm. Jangan buang waktu, ${other}. Ikuti rencana dan tetap waspada.`
          : `Hm. Do not waste time, ${other}. Stick to the plan and keep your guard up.`,
        emotion: "focused",
      };
    }
    switch (params.beatRole) {
      case "hook":
        return {
          text: isId
            ? `${params.projectTitle}. Merepotkan sekali... perhatikan sekeliling, ada yang janggal.`
            : `${params.projectTitle}. What a nuisance... watch the perimeter, something is off.`,
          emotion: "focused",
        };
      case "climax":
        return {
          text: isId
            ? "Cukup. Minggir ke belakangku—aku tidak mau ada yang terluka karena ceroboh."
            : "Enough. Get behind me—I am not cleaning up another careless mistake.",
          emotion: "intense",
        };
      case "cliffhanger":
        return {
          text: isId
            ? "Tch, belum selesai. Ini baru permukaannya saja."
            : "Tch, not finished yet. That was barely the surface.",
          emotion: "tense",
        };
      case "resolution":
        return {
          text: isId
            ? "Sudah beres. Lain kali jangan bikin repot lagi... lumayan juga kerja kalian."
            : "It is dealt with. Do not cause another mess next time... you held up fine.",
          emotion: "focused",
        };
      default:
        return otherSlug === "yuji"
          ? {
              text: isId
                ? `Hentikan tingkahmu sebentar dan lihat ini: ${snippet}.`
                : `Stop messing around for two seconds and read this: ${snippet}.`,
              emotion: "annoyed",
            }
          : {
              text: isId
                ? `Jangan banyak bicara. Cek faktanya dulu: ${snippet}.`
                : `Skip the chatter. Check the facts first: ${snippet}.`,
              emotion: "focused",
            };
    }
  }

  // VARA — SOFTEN + NO ROMANCE (Final): warm, elegant, mature, wise, cheerful, friendly,
  // supportive & balanced; teasing softened to rare light humor only; zero romantic subtext.
  if (norm === "vara") {
    if (params.role === "partner") {
      if (params.beatRole === "climax") {
        return {
          text: isId
            ? `${other}, tarik napas dulu. Aku dukung dari sini—kita hadapi sama-sama dengan tenang.`
            : `${other}, take a steady breath. I have your flank—let us handle this calmly together.`,
          emotion: "determined",
        };
      }
      if (otherSlug === "yuji") {
        return {
          text: isId
            ? `Pelan-pelan, ${other}, tapi idemu barusan sebenarnya ada benarnya juga kok. Ayo kita rapikan.`
            : `Easy there, ${other}—though your impulse actually uncovered a clue. Let us organize it.`,
          emotion: "warm",
        };
      }
      return {
        text: isId
          ? `Setuju, ${other}. Terima kasih sudah cek duluan—ayo kita lanjutkan dengan langkah yang rapi.`
          : `Good call, ${other}. Thanks for checking ahead—let us keep our next step steady.`,
        emotion: "warm",
      };
    }
    switch (params.beatRole) {
      case "hook":
        return {
          text: isId
            ? `${params.projectTitle} — ayo kita lihat bersama dengan tenang, suasana hari ini menarik juga.`
            : `${params.projectTitle} — let us take a calm look together; today already feels eventful.`,
          emotion: "warm",
        };
      case "climax":
        return {
          text: isId
            ? "Situasinya memang genting, tapi sebagai satu tim kita tidak akan mundur sekarang."
            : "The stakes are high, yet as a team we stand firm and see this through.",
          emotion: "determined",
        };
      case "cliffhanger":
        return {
          text: isId
            ? "Sepertinya petunjuk utamanya baru muncul. Kita siapkan langkah untuk babak berikutnya."
            : "It looks like the real clue just surfaced. Let us prepare for the next chapter.",
          emotion: "gentle",
        };
      case "resolution":
        return {
          text: isId
            ? "Syukurlah, semuanya berakhir rapi. Kerja tim yang menyenangkan hari ini!"
            : "What a relief—everything came together cleanly. Great teamwork today!",
          emotion: "warm",
        };
      default:
        return {
          text: isId
            ? `Mari kita susun pelan-pelan supaya makin jelas: ${snippet}.`
            : `Let us sort this out cheerfully and clearly: ${snippet}.`,
          emotion: "gentle",
        };
    }
  }

  // YUJI — CHAOS (Final): energetic, mischievous (usil), cheerful, playful, spontaneous catalyst
  // of plausible, scene-grounded funny chaos with friendly intent (active, not nonstop babbling).
  if (norm === "yuji") {
    if (params.role === "partner") {
      if (params.beatRole === "climax") {
        return {
          text: isId
            ? `Oke ${other}, usilnya pending dulu—lihat celah itu, aku langsung buka jalan!`
            : `Alright ${other}, pranks on hold—see that opening? I am clearing the path!`,
          emotion: "intense",
        };
      }
      if (otherSlug === "neoz") {
        return {
          text: isId
            ? `Ups—jangan melotot dulu, ${other}! Aku cuma geser tuas kecilnya, eh malah kebuka jalannya!`
            : `Oops—do not glare yet, ${other}! I only nudged the little latch and hey, the shortcut opened!`,
          emotion: "mischievous",
        };
      }
      return {
        text: isId
          ? `Tenang, ${other}! Aku punya ide spontan—coba aku cek tombol sebelah sini dulu!`
          : `Relax, ${other}! Spontaneous plan incoming—watch me test this switch real quick!`,
        emotion: "playful",
      };
    }
    switch (params.beatRole) {
      case "hook":
        return {
          text: isId
            ? `Eh tunggu—aku tadi tidak sengaja senggol ini di ${params.projectTitle}... kok langsung nyala?!`
            : `Wait—I totally bumped that latch in ${params.projectTitle}... why did it light up?!`,
          emotion: "playful",
        };
      case "climax":
        return {
          text: isId
            ? "Oke, bercandanya cukup dulu—aku yang mulai kekacauannya, aku juga yang bantu bereskan!"
            : "Alright, jokes aside—if my stunt kicked this off, I am right here to help finish it!",
          emotion: "intense",
        };
      case "cliffhanger":
        return {
          text: isId
            ? "Hah, serius berhenti pas bagian paling kacau?! Aku belum sempat coba tombol kedua!"
            : "Wait, it stops right as things get chaotic?! I did not even press the second switch yet!",
          emotion: "surprised",
        };
      case "resolution":
        return {
          text: isId
            ? "Tuh kan, beres juga! Sedikit improvisasi usil kadang berguna, kan?"
            : "See? Worked out great! A tiny spontaneous stunt pays off sometimes, right?",
          emotion: "happy",
        };
      default:
        return {
          text: isId
            ? `Ide spontan nih—coba kita potong jalur ke sini dulu: ${snippet}!`
            : `Spontaneous idea—let us take a cheeky shortcut right here: ${snippet}!`,
          emotion: "mischievous",
        };
    }
  }

  // Generic custom/original character fallback (non-mascot)
  if (params.role === "partner") {
    return {
      text: isId
        ? params.beatRole === "climax"
          ? `${other}, tunggu — ada sudut pandang lain yang perlu kita periksa!`
          : `Setuju, ${other}. Ayo kita selesaikan bersama.`
        : params.beatRole === "climax"
          ? `${other}, wait — there is another angle we should check!`
          : `Agreed, ${other}. Let us move forward together.`,
      emotion: params.beatRole === "climax" ? "surprised" : "focused",
    };
  }
  return {
    text: isId
      ? params.beatRole === "hook"
        ? `${params.projectTitle} — mari kita lihat apa yang sebenarnya terjadi di sini.`
        : params.beatRole === "cliffhanger"
          ? "Ini baru permulaan... babak berikutnya menunggu kita."
          : params.beatRole === "resolution"
            ? "Semuanya akhirnya terjawab dengan jelas."
            : `Fokus pada inti cerita: ${snippet}.`
      : params.beatRole === "hook"
        ? `${params.projectTitle} — let us uncover what is really happening here.`
        : params.beatRole === "cliffhanger"
          ? "This is only the beginning... the next chapter awaits."
          : params.beatRole === "resolution"
            ? "Everything finally clicks into place."
            : `Stay focused on the core beat: ${snippet}.`,
    emotion: params.beatRole === "climax" ? "intense" : "focused",
  };
}

export interface DistinctVoiceConflict {
  voiceId: string;
  characters: MascotSlug[];
}

/**
 * Checks whether any two official mascots (`neoz`, `vara`, `yuji`) share the same Voice ID.
 * Null/unassigned entries are ignored because unselected/unapproved voices are not locked yet.
 */
export function checkDistinctMascotVoiceIds(
  assignments: Partial<Record<MascotSlug, string | null | undefined>>
): { valid: boolean; conflicts: DistinctVoiceConflict[]; unverifiedVoiceIds: string[] } {
  const byVoice = new Map<string, MascotSlug[]>();
  const unverifiedVoiceIds: string[] = [];

  for (const mascot of OFFICIAL_MASCOTS) {
    const raw = assignments[mascot.slug];
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) continue;
    if (!VERIFIED_PRESET_SET.has(trimmed)) {
      unverifiedVoiceIds.push(trimmed);
    }
    const list = byVoice.get(trimmed) ?? [];
    list.push(mascot.slug);
    byVoice.set(trimmed, list);
  }

  const conflicts: DistinctVoiceConflict[] = [];
  for (const [voiceId, characters] of byVoice.entries()) {
    if (characters.length > 1) {
      conflicts.push({ voiceId, characters });
    }
  }

  return {
    valid: conflicts.length === 0 && unverifiedVoiceIds.length === 0,
    conflicts,
    unverifiedVoiceIds,
  };
}

/**
 * Throws if any two main mascots (`neoz`, `vara`, `yuji`) are assigned the same Voice ID
 * or an unverified Voice ID outside Kiosapi.id's official MiniMax Indonesian catalog.
 */
export function assertDistinctMascotVoiceIds(
  assignments: Partial<Record<MascotSlug, string | null | undefined>>
): void {
  const result = checkDistinctMascotVoiceIds(assignments);
  if (result.unverifiedVoiceIds.length > 0) {
    throw new Error(
      `Unverified MiniMax Indonesian Voice ID(s): ${result.unverifiedVoiceIds.join(", ")}. Only verified Kiosapi.id system presets are permitted.`
    );
  }
  if (result.conflicts.length > 0) {
    const detail = result.conflicts
      .map((c) => `'${c.voiceId}' shared by [${c.characters.join(", ")}]`)
      .join("; ");
    throw new Error(
      `Distinct Voice ID violation: Neoz, Vara, and Yuji must each have a unique Voice ID (${detail}).`
    );
  }
}

/**
 * Guards against silent mutation of an owner-approved Character Identity Bible entry.
 * Changes to approved visual/personality/voice identity fields require BOTH
 * `explicitOwnerApproval: true` AND a bumped `nextVersion > currentVersion`.
 */
export function assertApprovedIdentityNotOverwritten(params: {
  characterSlug: MascotSlug;
  existingApprovalStatus: OwnerApprovalStatus;
  existingVersion: number;
  existingSnapshot: {
    hair: string;
    eyes: string;
    outfit: string;
    personality: string;
    voice_id: string | null;
  };
  incomingSnapshot: {
    hair: string;
    eyes: string;
    outfit: string;
    personality: string;
    voice_id: string | null;
  };
  explicitOwnerApproval?: boolean;
  nextVersion?: number;
}): void {
  if (params.existingApprovalStatus !== "approved_locked") return;

  const changedFields: string[] = [];
  for (const key of ["hair", "eyes", "outfit", "personality", "voice_id"] as const) {
    if (params.existingSnapshot[key] !== params.incomingSnapshot[key]) {
      changedFields.push(key);
    }
  }
  if (changedFields.length === 0) return;

  const hasValidVersionBump =
    typeof params.nextVersion === "number" &&
    Number.isInteger(params.nextVersion) &&
    params.nextVersion > params.existingVersion;

  if (!params.explicitOwnerApproval || !hasValidVersionBump) {
    throw new Error(
      `Identity Lock Violation for '${params.characterSlug}': approved canon v${params.existingVersion} cannot mutate [${changedFields.join(", ")}] without explicit owner approval and an incremented version.`
    );
  }
}

/**
 * Documented private owner-only Supabase Storage architecture proposal (Section G).
 * PROPOSAL ONLY — zero buckets created and zero SQL executed automatically.
 */
export const PRIVATE_REFERENCE_STORAGE_PROPOSAL = {
  executed: false as const,
  requiresOwnerApproval: true as const,
  recommendedBucket: "references",
  bucketVisibility: "private" as const,
  publicUrlAllowed: false as const,
  pathConvention: "{owner_user_id}/character-references/{character_slug}/{kind}/{version}/{filename}",
  examples: {
    visual: "{owner_id}/character-references/neoz/visual/v2/reference-sheet.jpg",
    voice: "{owner_id}/character-references/vara/voice/v2/sample-active.mp3",
  },
  accessControl: [
    "Bucket set strictly to public = false.",
    "RLS on storage.objects restricts SELECT/INSERT/UPDATE/DELETE to authenticated owner where (storage.foldername(name))[1] = auth.uid()::text AND is_verified_studio_owner().",
    "Browser playback/preview uses short-lived server-minted signed URLs (e.g., 300s TTL) gated behind requireVerifiedOwnerApi().",
    "Watermark/copyright check & license approval required BEFORE uploading any asset to Storage or referencing it in external generation jobs.",
  ],
  localPrivateStagingFolder: ".private-references/ (gitignored, never inside public/)",
} as const;
