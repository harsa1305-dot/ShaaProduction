import { NextResponse, type NextRequest } from "next/server";
import {
  generateStoryRequestSchema,
  generateStructuredStoryBundle,
  SupabaseCreativeStore,
} from "@/lib/creative";
import { createSumopodAdapter, ProviderError } from "@/lib/providers";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only Stage 2 Story & Storyboard Generation endpoint.
 * - `draft_template`: $0.00 deterministic blueprint derived strictly from project inputs.
 * - `live_deepseek`: invokes Sumopod DeepSeek V4.1 Flash ONLY when `confirmDeepSeekCall: true`.
 * Always persists Zod-validated script, scenes (4–12s), storyboards, environments,
 * isolated research sources, and series-scoped new characters (never modifying Neoz/Vara/Yuji).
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

  const parsed = generateStoryRequestSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues.map((i) => i.message).join("; "),
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    const store = new SupabaseCreativeStore();
    const project = await store.getProjectById(auth.ownerId, parsed.data.projectId);
    if (!project) {
      return NextResponse.json(
        { error: "Project not found for verified studio owner.", code: "NOT_FOUND" },
        { status: 404, headers: SECURITY_HEADERS }
      );
    }

    const adapter =
      parsed.data.executionMode === "live_deepseek" ? createSumopodAdapter() : null;

    const generated = await generateStructuredStoryBundle({
      project,
      executionMode: parsed.data.executionMode,
      confirmDeepSeekCall: parsed.data.confirmDeepSeekCall,
      revisionFeedback: parsed.data.revisionFeedback,
      verifiedSources: parsed.data.informationalSources,
      deepseekAdapter: adapter,
    });

    const saved = await store.persistGeneratedStoryBundle({
      ownerId: auth.ownerId,
      project,
      story: generated.story,
      generationSource: generated.generationSource,
      deepseekMeta: generated.deepseekMeta,
    });

    return NextResponse.json(
      {
        generated: true,
        generationSource: generated.generationSource,
        strippedOfficialSlugs: generated.strippedOfficialSlugs,
        billedCostUsd: generated.billedCostUsd,
        billedCostIdr: 0,
        saved,
        story: generated.story,
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "VALIDATION_ERROR"
          ? 400
          : err.code === "CONFIG_ERROR"
            ? 503
            : err.code === "RATE_LIMITED"
              ? 429
              : 500;
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to generate creative story bundle.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
