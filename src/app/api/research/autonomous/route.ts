import { NextResponse, type NextRequest } from "next/server";
import { SupabaseCreativeStore } from "@/lib/creative";
import { createSumopodAdapter, ProviderError } from "@/lib/providers";
import {
  autonomousResearchApiRequestSchema,
  runAutonomousDeepSeekResearch,
} from "@/lib/research";
import { checkApiRouteRateLimit, STUDIO_RATE_LIMITS } from "@/lib/security/rate-limit";
import {
  classifyStudioError,
  sanitizeStudioErrorText,
} from "@/lib/studio/error-classification";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

export const maxDuration = 300;

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only Autonomous DeepSeek Internet Research endpoint.
 * Accepts ONLY a projectId or topic/ideaPrompt — ZERO user URLs required!
 * Runs DeepSeek tool calling (Search → Read → Analyze → Verify → Expand → Synthesize)
 * via self-hosted SearXNG (when configured) + free open multi-engine fallback.
 */
export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const rate = checkApiRouteRateLimit(
    `autonomous-research:${auth.ownerId}`,
    STUDIO_RATE_LIMITS.creativeGenerate
  );
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Terlalu banyak permintaan riset otonom. Coba lagi dalam ${rate.retryAfterSec} detik.`,
        code: "RATE_LIMITED",
      },
      {
        status: 429,
        headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) },
      }
    );
  }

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

  const parsed = autonomousResearchApiRequestSchema.safeParse(json);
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
    const project = parsed.data.projectId
      ? await store.getProjectById(auth.ownerId, parsed.data.projectId)
      : null;

    if (parsed.data.projectId && !project) {
      return NextResponse.json(
        { error: "Project not found for verified studio owner.", code: "NOT_FOUND" },
        { status: 404, headers: SECURITY_HEADERS }
      );
    }

    const effectiveTopic =
      parsed.data.topic?.trim() || project?.title || parsed.data.ideaPrompt?.slice(0, 120) || "";
    const effectiveIdea = parsed.data.ideaPrompt?.trim() || project?.ideaPrompt || "";
    const effectiveContentType = project?.contentType ?? parsed.data.contentType;
    const effectiveLanguage = project?.dialogueLanguage ?? parsed.data.language;

    const adapter = createSumopodAdapter();
    const research = await runAutonomousDeepSeekResearch(
      {
        topic: effectiveTopic,
        ideaPrompt: effectiveIdea,
        contentType: effectiveContentType,
        language: effectiveLanguage,
        informationalSelection: project?.informationalSelection ?? null,
        forceResearch: parsed.data.forceResearch,
        maxIterations: parsed.data.maxIterations,
        maxSearches: parsed.data.maxSearches,
        maxPagesRead: parsed.data.maxPagesRead,
      },
      { adapter }
    );

    let persisted: { sourcesSaved: number; researchRecordUpdated: boolean } | null = null;
    if (project && research.researchPerformed) {
      persisted = await store.persistAutonomousResearchResult({
        ownerId: auth.ownerId,
        project,
        research,
      });
    }

    return NextResponse.json(
      {
        ok: true,
        projectId: project?.id ?? null,
        research,
        persisted,
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "VALIDATION_ERROR"
          ? 400
          : err.code === "AUTH_ERROR"
            ? 401
            : err.code === "CONFIG_ERROR"
              ? 503
              : err.code === "RATE_LIMITED"
                ? 429
                : err.code === "TIMEOUT"
                  ? 504
                  : err.code === "UPSTREAM_UNAVAILABLE" || err.code === "NETWORK_ERROR"
                    ? 502
                    : 500;
      const safeMsg = sanitizeStudioErrorText(err.message);
      const classified = classifyStudioError({
        error: safeMsg,
        httpStatus: status,
        code: err.code,
        provider: err.provider,
        context: "autonomous_research",
        lang: "id",
      });
      return NextResponse.json(
        {
          error: safeMsg,
          code: err.code,
          errorCategory: classified.category,
          provider: err.provider,
          modelId: err.modelId ?? "deepseek-v4-flash",
        },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      {
        error: "Failed to run autonomous DeepSeek internet research.",
        code: "UNKNOWN_ERROR",
        errorCategory: "server_internal_error",
        provider: "sumopod",
        modelId: "deepseek-v4-flash",
      },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
