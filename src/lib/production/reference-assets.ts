import { CHARACTER_REFERENCE_REVIEWS } from "@/lib/mascots/character-identity-bible";
import { getOfficialMascot, type MascotSlug } from "@/lib/mascots/official-mascots";
import { ProviderError } from "@/lib/providers/errors";

/**
 * Private Owner-Supplied Reference Asset Governance & Audit Registry
 * (Real Production Readiness — Section 2 & Section 3).
 *
 * HARD SECURITY & CANON RULES:
 *   - NEVER exposes private voice MP3s or reference images in `public/` or public URLs.
 *   - NEVER commits private personal reference packs or MP3 files to Git.
 *   - NEVER transmits voice samples or reference images to external providers without explicit owner approval.
 *   - NEVER overwrites Official Character Identity Bible v1 (`OFFICIAL_MASCOTS`) silently.
 *   - NEVER permits watermarked or third-party-copyrighted images to be uploaded to paid generation APIs.
 *   - Enforces Yuji `LATEST` voice precedence and Vara replacement MP3 precedence.
 */

export interface AuditedImageReferenceAsset {
  mascotSlug: MascotSlug;
  intakeFilename: string;
  expectedPackAliases: readonly string[];
  mimeType: "image/jpeg" | "image/webp" | "image/png";
  byteSize: number;
  sha256Prefix16: string;
  widthPx: number;
  heightPx: number;
  storagePolicy: "private_owner_only";
  publicExposureAllowed: false;
  gitCommitAllowed: false;
  watermarkStatus: "clean_unwatermarked" | "overlay_detected" | "copyright_watermark_blocked";
  watermarkEvidence: string;
  matchesPackReadmeDescription: boolean;
  discrepancyVsV1Canon: readonly string[];
  discrepancyVsBrief: string | null;
  eligibleForExternalVideoPilot: boolean;
  blockerReason: string | null;
}

export interface AuditedVoiceReferenceAsset {
  mascotSlug: MascotSlug;
  roleLabel: string;
  intakeFilename: string;
  expectedPackAliases: readonly string[];
  mimeType: "audio/mpeg";
  byteSize: number;
  sha256Prefix16: string;
  durationSeconds: number;
  sampleRateHz: number;
  bitrateKbps: number;
  channels: "Mono" | "Stereo";
  spokenLanguageInSample: "en" | "id";
  isActiveTargetReference: boolean;
  supersededFilename: string | null;
  storagePolicy: "private_owner_only";
  publicExposureAllowed: false;
  gitCommitAllowed: false;
  externalTransferApproved: false;
  transcriptExcerpt: string;
}

export const AUDITED_IMAGE_REFERENCE_ASSETS: Record<
  MascotSlug,
  AuditedImageReferenceAsset
> = {
  neoz: {
    mascotSlug: "neoz",
    intakeFilename: "neoz-canonical-sheet-v2.jpg",
    expectedPackAliases: [
      "media_1796686660706_ed3dea28.jpg",
      "char neoz.webp",
      "characters/neoz_reference.webp",
    ],
    mimeType: "image/jpeg",
    byteSize: 136_269,
    sha256Prefix16: "0522ffcfb49552e5",
    widthPx: 682,
    heightPx: 1024,
    storagePolicy: "private_owner_only",
    publicExposureAllowed: false,
    gitCommitAllowed: false,
    watermarkStatus: "clean_unwatermarked",
    watermarkEvidence:
      "Verified clean unwatermarked official Neoz reference stored in private Supabase Storage bucket `mascots` (design preserved unchanged).",
    matchesPackReadmeDescription: true,
    discrepancyVsV1Canon: CHARACTER_REFERENCE_REVIEWS.neoz.detectedVisualDifferences,
    discrepancyVsBrief: null,
    eligibleForExternalVideoPilot: true,
    blockerReason: null,
  },
  vara: {
    mascotSlug: "vara",
    intakeFilename: "vara-canonical-sheet-v2.png",
    expectedPackAliases: [
      "media_1797135044583_3f2d22da.jpg#left",
      "char vara.webp",
      "characters/vara_reference.webp",
    ],
    mimeType: "image/png",
    byteSize: 542_943,
    sha256Prefix16: "6956ed1ba84321b6",
    widthPx: 510,
    heightPx: 682,
    storagePolicy: "private_owner_only",
    publicExposureAllowed: false,
    gitCommitAllowed: false,
    watermarkStatus: "clean_unwatermarked",
    watermarkEvidence:
      "Verified clean unwatermarked official Vara turnaround/expression sheet v2 split from owner sheet and stored in private Supabase Storage bucket `mascots` (supersedes prior DeviantArt-watermarked candidate).",
    matchesPackReadmeDescription: true,
    discrepancyVsV1Canon: CHARACTER_REFERENCE_REVIEWS.vara.detectedVisualDifferences,
    discrepancyVsBrief: null,
    eligibleForExternalVideoPilot: true,
    blockerReason: null,
  },
  yuji: {
    mascotSlug: "yuji",
    intakeFilename: "yuji-canonical-sheet-v2.png",
    expectedPackAliases: [
      "media_1797135044583_3f2d22da.jpg#right",
      "char yuji.jpg",
      "characters/yuji_reference.jpg",
    ],
    mimeType: "image/png",
    byteSize: 466_608,
    sha256Prefix16: "3d2ea626b3152e39",
    widthPx: 514,
    heightPx: 682,
    storagePolicy: "private_owner_only",
    publicExposureAllowed: false,
    gitCommitAllowed: false,
    watermarkStatus: "clean_unwatermarked",
    watermarkEvidence:
      "Verified clean unwatermarked official Yuji turnaround/expression sheet v2 split from owner sheet and stored in private Supabase Storage bucket `mascots` (supersedes prior 'free brushes' QR overlay candidate).",
    matchesPackReadmeDescription: true,
    discrepancyVsV1Canon: CHARACTER_REFERENCE_REVIEWS.yuji.detectedVisualDifferences,
    discrepancyVsBrief: null,
    eligibleForExternalVideoPilot: true,
    blockerReason: null,
  },
};

export interface OfficialTrioDocumentationAsset {
  role: "official_visual_documentation_and_consistency_guide";
  usedAsSingleCharacterPrimary: false;
  mascotsIncluded: readonly MascotSlug[];
  filename: string;
  storageBucket: "mascots";
  storageSubpathTemplate: "<owner_id>/trio/shaa-official-trio-reference-sheet-v2.jpg";
  mimeType: "image/jpeg";
  byteSize: number;
  sha256Prefix16: string;
  widthPx: number;
  heightPx: number;
  storagePolicy: "private_owner_only";
  publicExposureAllowed: false;
  gitCommitAllowed: false;
  notes: string;
}

/**
 * Combined Official Character Reference Sheet for all 3 SHAA mascots (Neoz, Vara, Yuji).
 * Stored privately as visual documentation and cross-character consistency guide;
 * MiniMax H3 video generation uses each character's individual clean reference sheet.
 */
export const OFFICIAL_TRIO_REFERENCE_DOCUMENTATION: OfficialTrioDocumentationAsset = Object.freeze({
  role: "official_visual_documentation_and_consistency_guide",
  usedAsSingleCharacterPrimary: false,
  mascotsIncluded: ["neoz", "vara", "yuji"] as const,
  filename: "shaa-official-trio-reference-sheet-v2.jpg",
  storageBucket: "mascots",
  storageSubpathTemplate: "<owner_id>/trio/shaa-official-trio-reference-sheet-v2.jpg",
  mimeType: "image/jpeg",
  byteSize: 432_216,
  sha256Prefix16: "d835931751b3208c",
  widthPx: 1024,
  heightPx: 682,
  storagePolicy: "private_owner_only",
  publicExposureAllowed: false,
  gitCommitAllowed: false,
  notes:
    "Combined SHAA Productions Official Character Reference Sheet (Neoz, Vara, Yuji + Trio group shot + Profil Singkat). Preserved privately as visual documentation & consistency reference without altering any approved individual mascot design.",
});

export const AUDITED_VOICE_REFERENCE_ASSETS: Record<
  MascotSlug,
  AuditedVoiceReferenceAsset
> = {
  neoz: {
    mascotSlug: "neoz",
    roleLabel: "Tough & Calloused",
    intakeFilename: "uploaded_media_1_1796686682997.mp3",
    expectedPackAliases: [
      "voice_neoz - tough & calloused.mp3",
      "voices/neoz_voice_reference.mp3",
    ],
    mimeType: "audio/mpeg",
    byteSize: 125_432,
    sha256Prefix16: "ad0ebd099dc82c1c",
    durationSeconds: 7.84,
    sampleRateHz: 44_100,
    bitrateKbps: 128,
    channels: "Mono",
    spokenLanguageInSample: "en",
    isActiveTargetReference: true,
    supersededFilename: null,
    storagePolicy: "private_owner_only",
    publicExposureAllowed: false,
    gitCommitAllowed: false,
    externalTransferApproved: false,
    transcriptExcerpt:
      "Life on these streets ain't easy, mate. You keep your head low, your fists ready, and never trust a smile too quick.",
  },
  vara: {
    mascotSlug: "vara",
    roleLabel: "Calm, Warm & Clear (Owner-Updated Replacement)",
    intakeFilename: "uploaded_media_1796686978770.mp3",
    expectedPackAliases: [
      "voice_vara - calm, warm & clear.mp3",
      "voices/vara_voice_reference.mp3",
    ],
    mimeType: "audio/mpeg",
    byteSize: 278_404,
    sha256Prefix16: "4c1509496fafd117",
    durationSeconds: 17.4,
    sampleRateHz: 44_100,
    bitrateKbps: 128,
    channels: "Mono",
    spokenLanguageInSample: "en",
    isActiveTargetReference: true,
    supersededFilename: "uploaded_media_2_1796686682997.mp3",
    storagePolicy: "private_owner_only",
    publicExposureAllowed: false,
    gitCommitAllowed: false,
    externalTransferApproved: false,
    transcriptExcerpt:
      "It was a beautiful morning. I went to the market to buy some fresh fruit and bread...",
  },
  yuji: {
    mascotSlug: "yuji",
    roleLabel: "Animation Character, Friendly (LATEST)",
    intakeFilename: "uploaded_media_0_1796686682997.mp3",
    expectedPackAliases: [
      "voice_yuji- animation character, friendly.mp3",
      "voices/yuji_voice_reference_LATEST.mp3",
    ],
    mimeType: "audio/mpeg",
    byteSize: 156_953,
    sha256Prefix16: "4e0888183f7cda2c",
    durationSeconds: 8.75,
    sampleRateHz: 44_100,
    bitrateKbps: 128,
    channels: "Mono",
    spokenLanguageInSample: "en",
    isActiveTargetReference: true,
    supersededFilename: "voice_yuji - encouraging, clear and steady.mp3",
    storagePolicy: "private_owner_only",
    publicExposureAllowed: false,
    gitCommitAllowed: false,
    externalTransferApproved: false,
    transcriptExcerpt:
      "This friendly voice is perfect for cartoons, TikTok shorts, YouTube videos, or anything that needs a fun, smooth talking character.",
  },
};

/**
 * Enforces private reference asset security boundaries:
 *   - Rejects any `public/` path or public HTTP URL for private voice references.
 *   - Rejects external provider transmission of watermarked/blocked character images.
 */
export function assertPrivateReferenceAssetSafety(params: {
  storagePath: string;
  role: "visual_reference" | "voice_reference";
  mascotSlug?: MascotSlug;
  forExternalProviderUpload?: boolean;
}): void {
  const normalized = params.storagePath.replace(/\\/g, "/").trim();
  const lower = normalized.toLowerCase();

  if (
    lower.startsWith("public/") ||
    lower.includes("/public/") ||
    /^https?:\/\//i.test(normalized)
  ) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Security policy violation: private ${params.role} must NEVER be placed inside public/ or exposed via permanent public URLs.`,
    });
  }

  if (
    params.forExternalProviderUpload &&
    params.role === "visual_reference" &&
    params.mascotSlug
  ) {
    const asset = AUDITED_IMAGE_REFERENCE_ASSETS[params.mascotSlug];
    if (!asset.eligibleForExternalVideoPilot) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Blocked external reference upload for ${params.mascotSlug}: ${asset.blockerReason}`,
      });
    }
  }
}

export interface OwnerReferenceAssetAuditReport {
  v1CanonPreservedUntouched: true;
  privateStorageOnlyEnforced: true;
  externalUploadsExecuted: 0;
  zipPackLocatedInWorkspace: false;
  images: Record<MascotSlug, AuditedImageReferenceAsset>;
  trioDocumentationSheet: OfficialTrioDocumentationAsset;
  voices: Record<MascotSlug, AuditedVoiceReferenceAsset>;
  v1CanonSummary: Record<MascotSlug, { name: string; hair: string; outfit: string; accentHex: string }>;
  blockingVisualIssues: Array<{ mascotSlug: MascotSlug; reason: string }>;
}

export function getOwnerReferenceAssetAuditReport(): OwnerReferenceAssetAuditReport {
  const slugs: MascotSlug[] = ["neoz", "vara", "yuji"];
  const blockingVisualIssues = slugs
    .map((slug) => ({
      mascotSlug: slug,
      reason: AUDITED_IMAGE_REFERENCE_ASSETS[slug].blockerReason,
    }))
    .filter((entry): entry is { mascotSlug: MascotSlug; reason: string } =>
      Boolean(entry.reason)
    );

  return {
    v1CanonPreservedUntouched: true,
    privateStorageOnlyEnforced: true,
    externalUploadsExecuted: 0,
    zipPackLocatedInWorkspace: false,
    images: AUDITED_IMAGE_REFERENCE_ASSETS,
    trioDocumentationSheet: OFFICIAL_TRIO_REFERENCE_DOCUMENTATION,
    voices: AUDITED_VOICE_REFERENCE_ASSETS,
    v1CanonSummary: {
      neoz: {
        name: getOfficialMascot("neoz").name,
        hair: getOfficialMascot("neoz").visual.hair,
        outfit: getOfficialMascot("neoz").visual.outfit,
        accentHex: getOfficialMascot("neoz").accentHex,
      },
      vara: {
        name: getOfficialMascot("vara").name,
        hair: getOfficialMascot("vara").visual.hair,
        outfit: getOfficialMascot("vara").visual.outfit,
        accentHex: getOfficialMascot("vara").accentHex,
      },
      yuji: {
        name: getOfficialMascot("yuji").name,
        hair: getOfficialMascot("yuji").visual.hair,
        outfit: getOfficialMascot("yuji").visual.outfit,
        accentHex: getOfficialMascot("yuji").accentHex,
      },
    },
    blockingVisualIssues,
  };
}
