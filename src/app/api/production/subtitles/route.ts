import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { planEpisodeClips } from "@/lib/production/clip-planner";
import { loadProductionRoomSnapshot } from "@/lib/production/production-repository";
import {
  extractGlobalSubtitleCuesFromClips,
  generateAnimeAssSubtitle,
} from "@/lib/production/subtitle-generator";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const subtitlePreviewSchema = z
  .object({
    projectId: z.string().uuid(),
    language: z.enum(["id", "en"]).optional(),
    includeSpeakerPrefix: z.boolean().optional().default(false),
  })
  .strict();

/**
 * Owner-only zero-cost endpoint generating genuine anime `.ass` subtitle preview output
 * directly from persisted scenes & dialogue cues ($0.00 / Rp 0).
 */
export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload.", code: "VALIDATION_ERROR" },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    assertNoClientUserIdOverride(json);
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "user_id cannot be supplied by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const parsed = subtitlePreviewSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join("; "), code: "VALIDATION_ERROR" },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const snapshot = await loadProductionRoomSnapshot(auth.ownerId, parsed.data.projectId);
  if (!snapshot.project || snapshot.project.id !== parsed.data.projectId) {
    return NextResponse.json(
      { error: "Project not found for verified studio owner.", code: "NOT_FOUND" },
      { status: 404, headers: SECURITY_HEADERS }
    );
  }

  if (snapshot.scenes.length === 0) {
    return NextResponse.json(
      { error: "Project has no scenes yet. Generate story in /review first.", code: "VALIDATION_ERROR" },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const lang = parsed.data.language ?? snapshot.project.dialogueLanguage;
  const plan = planEpisodeClips({
    runKey: snapshot.activeRun?.id ?? snapshot.project.id,
    targetDurationSeconds: snapshot.project.targetDurationSeconds,
    exportResolution: snapshot.project.targetResolution,
    scenes: snapshot.scenes,
  });

  const cues = extractGlobalSubtitleCuesFromClips(
    plan.clips.map((c) => ({
      ...c,
      dialogueCues: c.dialogueCues.map((d) => ({ ...d, language: lang })),
    })),
    lang
  );

  const generated = generateAnimeAssSubtitle({
    ownerId: auth.ownerId,
    runId: snapshot.activeRun?.id ?? snapshot.project.id,
    title: snapshot.project.title,
    language: lang,
    aspectRatio: snapshot.project.aspectRatio,
    cues,
    includeSpeakerPrefix: parsed.data.includeSpeakerPrefix,
  });

  return NextResponse.json(
    {
      format: generated.format,
      language: generated.language,
      aspectRatio: generated.aspectRatio,
      playResX: generated.playResX,
      playResY: generated.playResY,
      cueCount: generated.cueCount,
      byteLength: generated.byteLength,
      suggestedStoragePath: generated.suggestedStoragePath,
      content: generated.content,
      billedCostUsd: 0,
      billedCostIdr: 0,
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
}
