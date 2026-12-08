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
  };
}

export interface RelationshipDynamicSpec {
  key: "neoz_vara" | "neoz_yuji" | "vara_yuji" | "neoz_vara_yuji";
  participants: readonly MascotSlug[];
  label: string;
  provenance: CanonFieldProvenance;
  romanticRelationshipApproved: false;
  unapprovedBackstoryAllowed: false;
  summaryEn: string;
  summaryId: string;
  interactionGuidelines: readonly string[];
  priorCanonNote?: string;
}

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

const YUJI_VOICE_CANDIDATE_ASSET: PrivateReferenceAssetDescriptor = {
  version: "v2-voice-2026-12-07",
  role: "voice_reference",
  status: "active_candidate_pending_review",
  intakeFilename: "uploaded_media_0_1796686682997.mp3",
  mimeType: "audio/mpeg",
  byteSize: 156953,
  storagePolicy: "private_owner_only",
  publicExposureAllowed: false,
  gitCommitAllowed: false,
  externalProviderUploadAllowed: false,
  licenseReviewStatus: "pending_owner_confirmation",
  watermarkNotes: "Owner-supplied MP3 voice reference sample; retain privately as non-public reference only.",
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
    supersededVoiceAssets: [],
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
      "The Cold Rebel — quiet, composed, assertive, courageous, observant, analytical, fiercely loyal in action rather than words.",
    speaking_personality:
      "Terse, economical, direct phrasing; low measured cadence; dry understated understatement; rarely wastes words or raises voice unnecessarily.",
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
      "The Gentle Heart — calm, warm, elegant, patient, empathetic, diplomatic, emotionally grounded, quietly assertive when protecting others or principles.",
    speaking_personality:
      "Unhurried, soothing, articulate, empathetic phrasing; reassuring melodic flow that clarifies tension without harshness.",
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
      "The Energetic Friend — friendly, youthful, energetic, expressive, playful, humorous, encouraging, capable of turning genuinely serious when stakes matter.",
    speaking_personality:
      "Conversational, upbeat, rhythmic, bright phrasing with playful emphasis and warm camaraderie; drops jokes immediately in earnest high-stakes beats.",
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
        summary: "Cold, composed, quiet rebel who is secretly deeply protective and loyal.",
        details: [
          "Projects calm authority and guarded composure under pressure.",
          "Expresses care through protective actions rather than sentimental speeches.",
        ],
      },
      dominantTraits: {
        status: "owner_approved",
        summary: "Quiet, composed, assertive, observant, analytical, secretly caring.",
        details: ["Cool & aloof exterior", "Observant strategist", "Courageous under risk", "Protective of allies"],
      },
      secondaryTraits: {
        status: "proposed_pending_approval",
        summary: "Dry bluntness, low patience for recklessness, reluctant warmth.",
        details: [
          "May sound blunt or curt when urgency rises.",
          "Noticeably softens posture in quiet moments with trusted teammates.",
        ],
        priorCanonDiff:
          "Prior v1 `OFFICIAL_MASCOTS.neoz` included 'judes / mudah kesal' (sharp-tongued / easily annoyed), whereas the new baseline emphasizes quiet, composed analytical control. Confirm whether Neoz should stay mostly stoic or retain frequent visible irritation.",
        reviewQuestion:
          "Pertahankan sifat 'judes / mudah kesal' dari v1 (terutama ke Yuji), atau perhalus menjadi dingin-tenang yang jarang terpancing?",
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
        status: "proposed_pending_approval",
        summary: "Restrained exterior; emotions surface through micro-expressions, sighs, and tense stillness.",
        details: [
          "Anger: colder, quieter, sharper gaze before ever raising voice.",
          "Worry: checks surroundings, steps between danger and allies, issues terse instructions.",
          "Amusement: brief understated smirk or quiet scoff.",
        ],
        reviewQuestion: "Konfirmasi pola respons emosi Neoz yang cenderung tertahan dan minim ledakan.",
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
        summary: "Direct, concise, low-fluff, calm, firm.",
        details: [
          "Prefers short declarative sentences and crisp imperatives.",
          "Lets silence do part of the work.",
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
        status: "proposed_pending_approval",
        summary: "Non-romantic, fiercely loyal teammate dynamic (no unapproved romance or shared history).",
        details: [
          "Values trust built through reliability.",
          "Respects Vara's calm insight; keeps watch over Yuji's impulsive leaps.",
        ],
        reviewQuestion: "Konfirmasi batas relasi Neoz tetap murni rekan/tim tanpa romansa kecuali diminta owner.",
      },
      speakingPatterns: {
        status: "owner_approved",
        summary: "Short, grounded, decisive lines; natural Indonesian without slangy hyper-excitement.",
        details: [
          "ID cues: 'Jangan gegabah.', 'Lihat polanya dulu.', 'Cukup. Kita bergerak sekarang.'",
          "EN cues: 'Stay sharp.', 'Watch the angle.', 'Enough talk. Move.'",
          "Avoids excessive exclamation marks, bubbly filler, or overly flowery speeches.",
        ],
      },
      physicalActingTendencies: {
        status: "owner_approved",
        summary: "Minimal efficient gestures, upright guarded stance, piercing steady eye contact, slow deliberate turns.",
        details: [
          "Subtle brow furrow, sidelong glance, jaw tighten instead of exaggerated flailing.",
          "Arms relaxed near pockets/jacket or crossed defensively when observing.",
          "Deliberate grounded footwork and calm breathing rhythm.",
        ],
      },
      emotionalExpression: {
        status: "owner_approved",
        summary: "Subtle, controlled, high-restraint anime acting (micro-expressions carry weight).",
        details: [
          "Rare genuine smile or softened gaze carries major dramatic impact.",
        ],
      },
      characterDevelopmentBoundaries: {
        status: "owner_approved",
        summary: "Gradual trust/warmth growth allowed; NEVER flip Neoz into loud goofball or cruel villain.",
        details: [
          "Core identity remains immutable during ordinary AI script generation.",
          "Cannot be redefined inside `newCharacters`.",
        ],
      },
    },
    speakingStyle: {
      id: "Singkat, lugas, dingin, tenang, analitis, minim basa-basi, tegas saat melindungi.",
      en: "Terse, direct, cool-headed, analytical, economical phrasing, firm when protective.",
      avoid: [
        "Excessive exclamation marks or bubbly slang",
        "Overly long sentimental monologues",
        "Goofy slapstick catchphrases or hyperactive banter",
      ],
    },
    actingProfile: {
      baselineExpression: "Stoic calm face, narrow observant eyes, relaxed guarded brow",
      baselinePosture: "Tall grounded stance, shoulders steady, hands poised or tucked calmly",
      gestureStyle: "Minimal, sharp, purposeful gestures (slight chin tilt, brief hand stop)",
      eyeContactStyle: "Steady penetrating gaze or sharp sidelong glance",
      movementPacing: "Slow, deliberate, controlled weight transfer",
      subtletyLevel: "high_restraint",
      tenseReaction: "Eyes narrow slightly, jaw sets, subtle forward lean into protective readiness",
      warmReaction: "Brief barely-there smirk, eyes soften for a beat before glancing away",
      surprisedReaction: "Split-second pupil contraction and halted step without exaggerated panic",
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
        summary: "Calm, warm, elegant, patient, empathetic, diplomatic anchor who can be firmly assertive when needed.",
        details: [
          "Brings emotional clarity, grace, and steadying warmth to tense scenes.",
          "Gentleness comes from maturity and strength, never passivity or weakness.",
        ],
      },
      dominantTraits: {
        status: "owner_approved",
        summary: "Calm, warm, elegant, patient, empathetic, diplomatic, wise.",
        details: ["Graceful composure", "High emotional perception", "Steady moral anchor", "Firm when boundaries matter"],
      },
      secondaryTraits: {
        status: "proposed_pending_approval",
        summary: "Quiet wit, encouraging diplomacy, optional light teasing of Neoz (pending confirmation).",
        details: [
          "Notices unspoken feelings beneath blunt words.",
          "Uses calm humor to defuse rising friction.",
        ],
        priorCanonDiff:
          "Prior v1 `OFFICIAL_MASCOTS.vara` included 'suka menggoda Neoz' (loves teasing Neoz), whereas the new baseline highlights gentle, patient, diplomatic poise. Confirm whether subtle playful teasing of Neoz remains approved.",
        reviewQuestion:
          "Apakah kebiasaan Vara 'menggoda Neoz secara halus' dari v1 tetap dipertahankan atau diperlembut?",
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
        status: "proposed_pending_approval",
        summary: "Light, gentle wit, affectionate observation, polite smile-inducing remarks.",
        details: [
          "Never cruel, mocking, or loud.",
        ],
        reviewQuestion: "Setuju humor Vara berupa wit halus yang hangat?",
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
        status: "proposed_pending_approval",
        summary: "Warm, supportive mentor-peer presence (no unapproved romance or backstory).",
        details: [
          "Understands Neoz's protective intent beneath his reserve; nurtures and channels Yuji's optimism.",
        ],
        reviewQuestion: "Konfirmasi batas relasi Vara tetap non-romantis kecuali diarahkan owner.",
      },
      speakingPatterns: {
        status: "owner_approved",
        summary: "Smooth, graceful, clear sentences with welcoming cadence and empathetic framing.",
        details: [
          "ID cues: 'Tenang dulu, kita lihat pelan-pelan ya.', 'Mari kita pahami dari dua sisi.', 'Percaya padaku, kita bisa melewatinya bersama.'",
          "EN cues: 'Take a breath—let us look closer.', 'There is still a calmer way through this.', 'Trust the moment; we will handle it together.'",
          "Avoids harsh aggressive bark or hyperactive chaotic chatter.",
        ],
      },
      physicalActingTendencies: {
        status: "owner_approved",
        summary: "Fluid poised posture, gentle open-palm gestures, warm attentive eye contact, calm graceful pacing.",
        details: [
          "Soft head tilt when listening attentively; composed hand placement near chest or side.",
          "Smooth unhurried turns and balanced silhouette.",
        ],
      },
      emotionalExpression: {
        status: "owner_approved",
        summary: "Expressive yet refined warmth — reassuring eyes and dignified micro-gestures.",
        details: [
          "Communicates empathy immediately even in quiet reaction shots.",
        ],
      },
      characterDevelopmentBoundaries: {
        status: "owner_approved",
        summary: "May show deeper resolve or quiet vulnerability over time; NEVER flip into aggressive bully or helpless damsel.",
        details: [
          "Core identity remains immutable during ordinary AI script generation.",
          "Cannot be redefined inside `newCharacters`.",
        ],
      },
    },
    speakingStyle: {
      id: "Hangat, lembut, tenang, elegan, jelas, diplomatis, menenangkan namun tetap tegas saat diperlukan.",
      en: "Warm, gentle, poised, articulate, soothing, diplomatic, quietly assertive when needed.",
      avoid: [
        "Curt cold dismissal or blunt icy rejection",
        "Loud reckless shouting or slapstick panic",
        "Overly stiff robotic legalese",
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
        summary: "Friendly, youthful, energetic, expressive, playful, humorous ally who turns genuinely sincere when stakes get serious.",
        details: [
          "Brings spark, approachability, and momentum to every group scene.",
          "Heartfelt loyalty underneath the playful energy.",
        ],
      },
      dominantTraits: {
        status: "owner_approved",
        summary: "Friendly, youthful, energetic, expressive, playful, humorous, encouraging.",
        details: ["Infectious optimism", "Quick lively wit", "Warm camaraderie", "Capable of earnest focus"],
      },
      secondaryTraits: {
        status: "proposed_pending_approval",
        summary: "Spontaneous curiosity, occasional impulsive leaps, unexpected intuition.",
        details: [
          "Spots creative or overlooked angles precisely because he thinks outside rigid boxes.",
        ],
        priorCanonDiff:
          "Prior v1 `OFFICIAL_MASCOTS.yuji` emphasized 'usil / sering membuat kekacauan' (mischievous chaos-maker), whereas the new baseline highlights friendly, smooth-talking, encouraging energy capable of turning serious. Confirm preferred mischief/chaos level.",
        reviewQuestion:
          "Seberapa kuat porsi 'usil / biang kekacauan' dari v1 untuk Yuji dibanding versi 'sahabat ceria & suportif'?",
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
        status: "proposed_pending_approval",
        summary: "Playful banter, quick witty riffs, light self-aware exaggeration, friendly teasing.",
        details: [
          "Always warm-hearted — breaks tension without hurting allies.",
        ],
        reviewQuestion: "Setuju gaya humor Yuji bersifat ramah, cepat, dan cair?",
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
        status: "proposed_pending_approval",
        summary: "Open, loyal, energizing friend dynamic (no unapproved romance or backstory).",
        details: [
          "Playfully bounces off Neoz's stoicism; appreciates Vara's encouragement and guidance.",
        ],
        reviewQuestion: "Konfirmasi batas relasi Yuji tetap murni persahabatan/tim.",
      },
      speakingPatterns: {
        status: "owner_approved",
        summary: "Upbeat, smooth, lively conversational Indonesian/English with punchy comedic lift; concise & earnest in climax.",
        details: [
          "ID cues: 'Eh, tunggu dulu—lihat ini!', 'Serius nih? Ini bakal seru banget!', 'Oke, kali ini aku serius—aku di belakang kalian.'",
          "EN cues: 'Wait a second—check this out!', 'Alright, now things are getting fun!', 'Jokes aside—I have got your back.'",
          "Avoids monotone gloom or overly formal stiff lecturing.",
        ],
      },
      physicalActingTendencies: {
        status: "owner_approved",
        summary: "Dynamic agile stance, expressive hand gestures, lively eyebrow/shoulder motion, energetic tempo.",
        details: [
          "Leans in enthusiastically when pointing out discoveries; rhythmic shifts in weight.",
          "Drops animation energy cleanly into steady grounded focus during serious scenes.",
        ],
      },
      emotionalExpression: {
        status: "owner_approved",
        summary: "High-expressiveness readable acting (with authentic switch to grounded sincerity at stakes).",
        details: [
          "Note on v2 reference review: silver-hair visual sheet has a calmer default face — animate eyes/mouth/hands deliberately to preserve Yuji's energetic personality if v2 is approved.",
        ],
      },
      characterDevelopmentBoundaries: {
        status: "owner_approved",
        summary: "Can mature and show serious grit; NEVER reduce him to brainless comic nuisance or cynical edgelord.",
        details: [
          "Core identity remains immutable during ordinary AI script generation.",
          "Cannot be redefined inside `newCharacters`.",
        ],
      },
    },
    speakingStyle: {
      id: "Ceria, ramah, lincah, cair, ekspresif, penuh semangat dan humor hangat; bisa serius dan tulus saat genting.",
      en: "Friendly, upbeat, smooth, lively, expressive, warm playful humor; earnestly serious when stakes rise.",
      avoid: [
        "Cold detached monotone or distant brooding",
        "Stiff overly formal speech",
        "Cruel sarcasm or cynical apathy",
      ],
    },
    actingProfile: {
      baselineExpression: "Bright engaged eyes, friendly confident grin, lively expressive brows",
      baselinePosture: "Agile relaxed stance, slight forward energy, dynamic weight shift",
      gestureStyle: "Expressive open gestures (pointing, upbeat shoulder shrug, quick animated beat hands)",
      eyeContactStyle: "Eager animated eye-line darting between discovery and teammates",
      movementPacing: "Brisk, buoyant, snappy reaction timing",
      subtletyLevel: "high_expressiveness",
      tenseReaction: "Playful grin drops immediately, brows pull firm, leans forward locked on the goal",
      warmReaction: "Wide encouraging grin, upbeat nod or friendly open-hand wave",
      surprisedReaction: "Wide alert eyes, expressive leaning beat-take with raised hand before reacting fast",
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
    provenance: "proposed_pending_approval",
    romanticRelationshipApproved: false,
    unapprovedBackstoryAllowed: false,
    summaryEn:
      "Neoz & Vara (team/mutual respect — non-romantic): Neoz brings cool analytical restraint and quiet protectiveness; Vara balances him with calm warmth, perceptive empathy, and diplomatic clarity that softens his guarded stance.",
    summaryId:
      "Neoz & Vara (rekan saling menghargai — non-romantis): Neoz membawa ketenangan analitis dan sikap protektif; Vara menyeimbangkannya dengan kehangatan tenang, empati tajam, dan diplomasi yang melunakkan sikap kaku Neoz.",
    interactionGuidelines: [
      "Neoz keeps statements concise; Vara reads the intent beneath and translates it calmly.",
      "Do NOT write unapproved romantic subplots or invented past relationship history.",
    ],
    priorCanonNote:
      "Optional gentle teasing by Vara (from v1 `OFFICIAL_MASCOTS`) is awaiting owner confirmation.",
  },
  neoz_yuji: {
    key: "neoz_yuji",
    participants: ["neoz", "yuji"],
    label: "Neoz & Yuji",
    provenance: "proposed_pending_approval",
    romanticRelationshipApproved: false,
    unapprovedBackstoryAllowed: false,
    summaryEn:
      "Neoz & Yuji (composed-vs-energetic foil): Yuji sparks momentum with upbeat humor, friendly spontaneity, and unexpected observations; Neoz anchors tactics with dry deadpan restraint and keeps impulsive gambits safe.",
    summaryId:
      "Neoz & Yuji (kontras tenang-vs-energik): Yuji memicu momentum lewat humor hangat, spontanitas ramah, dan pengamatan tak terduga; Neoz menjaga strategi dengan ketenangan deadpan agar langkah impulsif tetap aman.",
    interactionGuidelines: [
      "Contrast Yuji's lively rhythm directly against Neoz's short clipped answers.",
      "Never let friction become cruel or hostile — underlying teammate trust remains clear.",
    ],
  },
  vara_yuji: {
    key: "vara_yuji",
    participants: ["vara", "yuji"],
    label: "Vara & Yuji",
    provenance: "proposed_pending_approval",
    romanticRelationshipApproved: false,
    unapprovedBackstoryAllowed: false,
    summaryEn:
      "Vara & Yuji (warm poise meets bright enthusiasm): Vara offers encouraging, mature steadiness while guiding Yuji's lively intuition and humor into constructive breakthroughs.",
    summaryId:
      "Vara & Yuji (ketenangan hangat bertemu antusiasme ceria): Vara memberi ketenangan dewasa yang suportif sambil mengarahkan intuisi dan humor Yuji menjadi solusi cerdas.",
    interactionGuidelines: [
      "Let Vara respond warmly without flattening Yuji's cheerful energy.",
      "In serious beats, Yuji rallies around Vara's calm resolve.",
    ],
  },
  neoz_vara_yuji: {
    key: "neoz_vara_yuji",
    participants: ["neoz", "vara", "yuji"],
    label: "Full Trio (Neoz + Vara + Yuji)",
    provenance: "proposed_pending_approval",
    romanticRelationshipApproved: false,
    unapprovedBackstoryAllowed: false,
    summaryEn:
      "Full Trio (Neoz + Vara + Yuji): Give each distinct dramatic weight without merging voices — Neoz drives strategy & tension, Vara drives emotional clarity & synthesis, Yuji drives momentum, warmth, humor & fresh angles.",
    summaryId:
      "Trio Lengkap (Neoz + Vara + Yuji): Beri porsi dramatis berbeda tanpa menyeragamkan suara — Neoz memimpin strategi/tensi, Vara menjaga kejernihan emosi/sintesis, Yuji mendorong momentum, humor hangat, dan sudut pandang segar.",
    interactionGuidelines: [
      "Each character's line MUST be identifiable by cadence & personality alone even without a name label.",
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
  } else if (em === "surprised" || em === "shocked" || context.beatRole === "cliffhanger") {
    expression = p.surprisedReaction;
  } else if (em === "warm" || em === "happy" || em === "gentle" || context.beatRole === "resolution") {
    expression = p.warmReaction;
  }

  const partners = (context.partnerNames ?? []).filter(Boolean);
  const eyeContact =
    context.hasPartner && partners.length > 0
      ? `${p.eyeContactStyle}, directed naturally toward ${partners.join(" & ")}`
      : p.eyeContactStyle;

  const posture =
    context.beatRole === "hook"
      ? `${p.baselinePosture} (opening arrival framing)`
      : context.beatRole === "climax"
        ? slug === "neoz"
          ? "Grounded protective stance angled forward, tension locked in shoulders"
          : slug === "vara"
            ? "Firm upright stance holding steady composure amid rising stakes"
            : "Alert athletic crouch-ready stance, playful slouch gone into genuine resolve"
        : context.beatRole === "resolution"
          ? slug === "neoz"
            ? "Shoulders relax subtly; composed sideways stance looking across the horizon"
            : slug === "vara"
              ? "Graceful relaxed posture turning warmly toward allies"
              : "Buoyant open stance celebrating relief with upbeat energy"
          : p.baselinePosture;

  const gestures =
    context.beatRole === "climax" && slug === "yuji"
      ? "Compact determined hand clench (replaces loose playful gesturing)"
      : p.gestureStyle;

  const pacing = context.durationSeconds
    ? `${p.movementPacing} (${context.durationSeconds}s beat)`
    : p.movementPacing;

  const actingNotes = `${entry.canonicalName} (${entry.archetypeTitle}): ${expression}; ${gestures}; ${eyeContact}.`;
  const promptCue = `${entry.canonicalName} acting: ${expression}; posture=${posture}; gestures=${gestures}; pacing=${p.movementPacing}`;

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
    `  SpeakingStyle="${style}" | Avoid="${personality.speakingStyle.avoid.join("; ")}"`,
    `  PhysicalActing="expr(${acting.baselineExpression}); posture(${acting.baselinePosture}); gestures(${acting.gestureStyle}); pacing(${acting.movementPacing}); subtlety(${acting.subtletyLevel})"`,
    `  LockedVisual_v1="hair(${mascot.visual.hair}); outfit(${mascot.visual.outfit}); eyes(${mascot.visual.eyes}); accent(${mascot.accentHex})"`,
    `  Boundaries="${personality.fields.characterDevelopmentBoundaries.summary} Do NOT invent unapproved backstory, trauma, fears, or romance."`,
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
}): { text: string; emotion: string } {
  const norm = params.slug.trim().toLowerCase();
  const isId = params.language === "id";
  const other = params.partnerOrLeadName ?? "";
  const snippet = params.ideaSnippet.trim().slice(0, 82);

  if (norm === "neoz") {
    if (params.role === "partner") {
      if (params.beatRole === "climax") {
        return {
          text: isId
            ? `${other}, berhenti sebentar. Polanya berubah—jangan ambil langkah gegabah.`
            : `${other}, hold. The pattern shifted—do not rush in blind.`,
          emotion: "intense",
        };
      }
      return {
        text: isId
          ? `Tetap fokus, ${other}. Kita jalankan sesuai rencana.`
          : `Stay sharp, ${other}. Stick to the plan.`,
        emotion: "focused",
      };
    }
    switch (params.beatRole) {
      case "hook":
        return {
          text: isId
            ? `${params.projectTitle}. Perhatikan sekeliling—ada yang tidak beres di sini.`
            : `${params.projectTitle}. Watch closely—something here does not add up.`,
          emotion: "focused",
        };
      case "climax":
        return {
          text: isId
            ? "Cukup. Tetap di belakangku—kita hentikan di titik ini."
            : "Enough. Stay behind me—we cut this off right here.",
          emotion: "intense",
        };
      case "cliffhanger":
        return {
          text: isId
            ? "Belum selesai. Ini baru permukaannya."
            : "Not over yet. That was only the surface.",
          emotion: "tense",
        };
      case "resolution":
        return {
          text: isId
            ? "Masalahnya sudah jelas. Kerja bagus."
            : "It is settled. Well handled.",
          emotion: "focused",
        };
      default:
        return {
          text: isId
            ? `Lihat faktanya dulu: ${snippet}.`
            : `Read the facts first: ${snippet}.`,
          emotion: "focused",
        };
    }
  }

  if (norm === "vara") {
    if (params.role === "partner") {
      if (params.beatRole === "climax") {
        return {
          text: isId
            ? `${other}, tarik napas dulu. Aku melihat jalan yang lebih tenang untuk menyelesaikan ini.`
            : `${other}, take a breath. There is a steadier way through this.`,
          emotion: "determined",
        };
      }
      return {
        text: isId
          ? `Tenang saja, ${other}. Kita langkah perlahan dan jaga satu sama lain.`
          : `Easy now, ${other}. Let us take it steadily and look out for one another.`,
        emotion: "warm",
      };
    }
    switch (params.beatRole) {
      case "hook":
        return {
          text: isId
            ? `${params.projectTitle} — mari kita pahami ceritanya dengan tenang, perlahan saja.`
            : `${params.projectTitle} — let us listen closely and unfold this with care.`,
          emotion: "warm",
        };
      case "climax":
        return {
          text: isId
            ? "Aku mengerti ini berat, tapi kita tidak boleh mundur sekarang."
            : "I know the weight of this moment, yet we stand firm here.",
          emotion: "determined",
        };
      case "cliffhanger":
        return {
          text: isId
            ? "Rasanya masih ada pesan yang menunggu untuk kita temukan berikutnya."
            : "Something gentle yet unresolved is still waiting beyond this chapter.",
          emotion: "gentle",
        };
      case "resolution":
        return {
          text: isId
            ? "Syukurlah, semuanya terasa jauh lebih jernih sekarang. Terima kasih sudah bertahan."
            : "I am relieved—everything feels much clearer now. Thank you for staying steady.",
          emotion: "warm",
        };
      default:
        return {
          text: isId
            ? `Mari kita lihat dari sisi yang lebih hangat: ${snippet}.`
            : `Let us look closer from a calmer angle: ${snippet}.`,
          emotion: "gentle",
        };
    }
  }

  if (norm === "yuji") {
    if (params.role === "partner") {
      if (params.beatRole === "climax") {
        return {
          text: isId
            ? `Hei ${other}, kali ini aku serius—lihat sudut itu, aku siap bantu di depan!`
            : `Hey ${other}, jokes aside—look at that opening, I have got your back!`,
          emotion: "intense",
        };
      }
      return {
        text: isId
          ? `Siap, ${other}! Ayo gerak sebelum momennya lewat—pasti seru!`
          : `Count me in, ${other}! Let us move before we miss the spark!`,
        emotion: "happy",
      };
    }
    switch (params.beatRole) {
      case "hook":
        return {
          text: isId
            ? `Eh, lihat! ${params.projectTitle} baru saja dimulai—ayo kita cek bareng!`
            : `Whoa, check it out! ${params.projectTitle} just kicked off—let us dive in!`,
          emotion: "happy",
        };
      case "climax":
        return {
          text: isId
            ? "Oke, bercandanya cukup dulu—kita tidak akan membiarkan ini gagal!"
            : "Alright, no joking around this time—we are not letting this slip!",
          emotion: "intense",
        };
      case "cliffhanger":
        return {
          text: isId
            ? "Tunggu, serius nih berhenti di sini?! Babak berikutnya bakal gila sih!"
            : "Wait, no way it stops right here?! Next chapter is going to be wild!",
          emotion: "surprised",
        };
      case "resolution":
        return {
          text: isId
            ? "Yes! Akhirnya beres juga—keren banget kita hari ini!"
            : "Yes! We actually pulled it off—what a run today!",
          emotion: "happy",
        };
      default:
        return {
          text: isId
            ? `Bayangkan deh serunya bagian ini: ${snippet}!`
            : `Wait until you see this angle: ${snippet}!`,
          emotion: "happy",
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
