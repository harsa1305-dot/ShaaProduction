import { NextResponse } from "next/server";
import { ANIME_STYLE_BIBLE } from "@/lib/production/anime-style-bible";
import { buildConsolidatedLivePilotPackage } from "@/lib/production/pilot-planner";
import { getOwnerReferenceAssetAuditReport } from "@/lib/production/reference-assets";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { VERIFIED_VOICE_PROVIDER_MATRIX } from "@/lib/voice/reference-voice-strategy";
import { checkFfmpegAvailability } from "@/lib/worker/ffmpeg-assembler";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only READ-ONLY Real Production Readiness & Consolidated Live Pilot Approval Package
 * endpoint ($0.00 / Rp 0, zero paid API calls, zero external uploads, zero DB writes).
 */
export async function GET() {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const ffmpeg = await checkFfmpegAvailability();
  const referenceAssetAudit = getOwnerReferenceAssetAuditReport();
  const pilotPackage = buildConsolidatedLivePilotPackage({
    videoGenerationResolution: "768P",
    ffmpegAvailableLocally: ffmpeg.available,
  });

  return NextResponse.json(
    {
      animeStyleBible: {
        version: ANIME_STYLE_BIBLE.version,
        targetAesthetic: ANIME_STYLE_BIBLE.targetAesthetic,
        cleanBrandingRules: ANIME_STYLE_BIBLE.cleanBrandingRules,
      },
      ffmpeg: {
        available: ffmpeg.available,
        versionLine: ffmpeg.versionLine,
      },
      referenceAssetAudit,
      voiceCapabilityMatrix: VERIFIED_VOICE_PROVIDER_MATRIX,
      pilotPackage,
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
}
