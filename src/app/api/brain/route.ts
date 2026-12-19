import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  authorizeBrainAction,
  BRAIN_MIGRATION_FILE,
  DEFAULT_MAXIMUM_INTELLIGENCE_POLICY,
  evaluateFinalRenderedMedia,
  resolveFixedBrainModelIdentity,
  SHAA_AI_BRAIN_IDENTITY,
  SupabaseBrainRepository,
  type BrainRequestedAction,
} from "@/lib/brain";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

export const maxDuration = 300;

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const writeMemoryActionSchema = z
  .object({
    action: z.literal("write_memory"),
    category: z.enum(["owner_preference", "knowledge", "production", "learning"]),
    memoryKey: z.string().trim().min(1).max(120),
    title: z.string().trim().min(2).max(180),
    content: z.string().trim().min(6).max(2000),
    confidence: z.number().min(0).max(1).default(1),
    verificationStatus: z
      .enum(["owner_confirmed", "verified", "supported", "disputed", "unverified"])
      .default("owner_confirmed"),
    relatedProjectId: z.string().uuid().nullable().optional(),
    relatedEntitySlug: z.string().trim().max(64).nullable().optional(),
    tags: z.array(z.string().trim().max(48)).max(16).optional(),
    changeReason: z.string().trim().max(240).optional(),
  })
  .strict();

const ingestKnowledgeActionSchema = z
  .object({
    action: z.literal("ingest_knowledge"),
    topic: z.string().trim().min(2).max(180),
    claim: z.string().trim().min(8).max(1200),
    claimKind: z.enum(["fact", "interpretation", "hypothesis", "unverified"]).default("fact"),
    verificationStatus: z
      .enum(["verified", "supported", "disputed", "unverified"])
      .default("verified"),
    confidence: z.number().min(0).max(1).default(0.9),
    sources: z
      .array(
        z
          .object({
            title: z.string().trim().min(2).max(200),
            url: z.string().trim().url().max(500),
            publisher: z.string().trim().max(120).default(""),
            publishedDate: z.string().trim().max(40).nullable().optional(),
          })
          .strict()
      )
      .max(10)
      .default([]),
    relatedProjectId: z.string().uuid().nullable().optional(),
    tags: z.array(z.string().trim().max(48)).max(16).optional(),
  })
  .strict();

const evaluateFinalMediaActionSchema = z
  .object({
    action: z.literal("evaluate_final_media"),
    filePathOrStoragePath: z.string().trim().min(3).max(400),
    fileSizeBytes: z.number().int().min(0),
    expectedAspectRatio: z.enum(["16:9", "9:16"]),
    targetDurationSeconds: z.number().min(4).max(900),
    width: z.number().int().min(1),
    height: z.number().int().min(1),
    fps: z.number().min(1).max(120),
    videoCodec: z.string().trim().min(1).max(60),
    videoDurationSeconds: z.number().min(0),
    hasAudioStream: z.boolean(),
    audioCodec: z.string().trim().max(60).nullable().optional(),
    audioDurationSeconds: z.number().min(0).nullable().optional(),
    audioSyncDriftSeconds: z.number().nullable().optional(),
    meanVolumeDb: z.number().nullable().optional(),
    maxVolumeDb: z.number().nullable().optional(),
    corruptPacketCount: z.number().int().min(0).optional(),
  })
  .strict();

const authorizeCheckActionSchema = z
  .object({
    action: z.literal("authorize_action_check"),
    requestedAction: z.string().trim().min(2).max(80),
    actor: z.enum(["ai_brain_autonomous", "verified_owner"]).default("ai_brain_autonomous"),
    explicitOwnerApproval: z.boolean().optional(),
  })
  .strict();

const brainPostSchema = z.discriminatedUnion("action", [
  writeMemoryActionSchema,
  ingestKnowledgeActionSchema,
  evaluateFinalMediaActionSchema,
  authorizeCheckActionSchema,
]);

/**
 * Owner-only SHAA AI Brain Control & Inspection API (`GET /api/brain`).
 * Costs $0.00 — never invokes paid LLM/video/audio generation and never leaks secrets.
 */
export async function GET() {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const repo = new SupabaseBrainRepository();
  const hydrated = await repo.hydrateBrainStores(auth.ownerId);
  const fixedModel = resolveFixedBrainModelIdentity();

  return NextResponse.json(
    {
      identity: SHAA_AI_BRAIN_IDENTITY,
      fixedModel,
      resourcePolicy: DEFAULT_MAXIMUM_INTELLIGENCE_POLICY,
      fineTuningAssessment: hydrated.learningEngine.assessFineTuningReadiness(),
      persistence: {
        schemaApplied: hydrated.schemaApplied,
        migrationFile: BRAIN_MIGRATION_FILE,
        memoryStats: hydrated.memoryStore.getStats(),
        knowledgeStats: hydrated.knowledgeEngine.getStats(),
        ragIndexVersion: hydrated.learningEngine.version,
        ragRecordsCount: hydrated.learningEngine.getAllRecords().length,
      },
      timestamp: new Date().toISOString(),
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
}

/**
 * Owner-only SHAA AI Brain Memory, Knowledge, Media Evaluation & Rule Engine API (`POST /api/brain`).
 * Strictly authenticated, server-validated, and $0.00 (no paid API calls).
 */
export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const rate = checkApiRouteRateLimit(
    `brain-control:${auth.ownerId}`,
    STUDIO_RATE_LIMITS.brainControl
  );
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Terlalu banyak permintaan AI Brain. Coba lagi dalam ${rate.retryAfterSec} detik.`,
        code: "RATE_LIMITED",
      },
      {
        status: 429,
        headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) },
      }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload.", code: "VALIDATION_ERROR" },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    assertNoClientUserIdOverride(body);
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "user_id cannot be supplied by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const parsed = brainPostSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues.map((i) => i.message).join("; "),
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const repo = new SupabaseBrainRepository();
  const payload = parsed.data;

  if (payload.action === "authorize_action_check") {
    const decision = authorizeBrainAction({
      action: payload.requestedAction as BrainRequestedAction,
      actor: payload.actor,
      explicitOwnerApproval: payload.explicitOwnerApproval,
    });
    return NextResponse.json({ decision }, { status: 200, headers: SECURITY_HEADERS });
  }

  if (payload.action === "evaluate_final_media") {
    const report = evaluateFinalRenderedMedia(payload);
    return NextResponse.json({ report }, { status: 200, headers: SECURITY_HEADERS });
  }

  const hydrated = await repo.hydrateBrainStores(auth.ownerId);

  if (payload.action === "write_memory") {
    const outcome = hydrated.memoryStore.writeMemory({
      category: payload.category,
      memoryKey: payload.memoryKey,
      title: payload.title,
      content: payload.content,
      source: "owner_explicit",
      confidence: payload.confidence,
      verificationStatus: payload.verificationStatus,
      actor: "verified_owner",
      relatedProjectId: payload.relatedProjectId ?? null,
      relatedEntitySlug: payload.relatedEntitySlug ?? null,
      tags: payload.tags,
      changeReason: payload.changeReason,
    });

    if (!outcome.accepted || !outcome.entry) {
      return NextResponse.json(
        { error: outcome.reason, conflicts: outcome.conflicts, code: "VALIDATION_ERROR" },
        { status: 400, headers: SECURITY_HEADERS }
      );
    }

    const persistRes = hydrated.schemaApplied
      ? await repo.persistMemoryEntry(auth.ownerId, outcome.entry)
      : { persisted: false, schemaApplied: false };

    return NextResponse.json(
      {
        accepted: true,
        reason: outcome.reason,
        entry: outcome.entry,
        conflicts: outcome.conflicts,
        persistedToDatabase: persistRes.persisted,
        schemaApplied: persistRes.schemaApplied,
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  }

  // ingest_knowledge
  const nowIso = new Date().toISOString();
  const ingestOutcome = hydrated.knowledgeEngine.upsertEntry({
    topic: payload.topic,
    claim: payload.claim,
    claimKind: payload.claimKind,
    verificationStatus: payload.verificationStatus,
    confidence: payload.confidence,
    sources: payload.sources.map((s) => ({
      title: s.title,
      url: s.url,
      publisher: s.publisher,
      publishedDate: s.publishedDate ?? null,
      accessedAt: nowIso,
    })),
    provenance: {
      ingestedBy: "owner_verified",
      projectId: payload.relatedProjectId ?? null,
    },
    tags: payload.tags,
    nowIso,
  });

  if (!ingestOutcome.accepted || !ingestOutcome.entry) {
    return NextResponse.json(
      {
        error: ingestOutcome.reason,
        conflicts: ingestOutcome.conflictsDetected,
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const persistRes = hydrated.schemaApplied
    ? await repo.persistKnowledgeEntry(auth.ownerId, ingestOutcome.entry)
    : { persisted: false, schemaApplied: false };

  return NextResponse.json(
    {
      accepted: true,
      reason: ingestOutcome.reason,
      entry: ingestOutcome.entry,
      conflictsDetected: ingestOutcome.conflictsDetected,
      persistedToDatabase: persistRes.persisted,
      schemaApplied: persistRes.schemaApplied,
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
}
