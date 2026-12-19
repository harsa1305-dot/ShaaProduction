import { NextResponse, type NextRequest } from "next/server";
import { getRun, start } from "workflow/api";
import { z } from "zod";
import { socialMediaMetadataEditSchema } from "@/lib/brain/social-metadata-generator";
import {
  ensureSocialMetadataForRun,
  loadPersistedSocialMetadata,
  saveOwnerEditedSocialMetadata,
} from "@/lib/production/social-metadata-service";
import { ProviderError } from "@/lib/providers/errors";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";
import { socialMetadataWorkflow } from "@/workflows/social-metadata-workflow";

export const maxDuration = 300;

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const generatePublishingSchema = z
  .object({
    projectId: z.string().uuid(),
    productionRunId: z.string().uuid(),
    useAiBrain: z.boolean().optional().default(true),
    forceRegenerate: z.boolean().optional().default(false),
    /** When true, launches durable Vercel Workflow in the background (zero timeout). */
    asyncMode: z.boolean().optional().default(false),
  })
  .strict();

function mapProviderErrorResponse(err: ProviderError) {
  const status =
    err.code === "VALIDATION_ERROR"
      ? 422
      : err.code === "CONFIG_ERROR"
        ? 503
        : err.code === "RATE_LIMITED"
          ? 429
          : err.code === "AUTH_ERROR"
            ? 502
            : 500;
  return NextResponse.json(
    {
      error: err.message,
      code: err.code,
      upstreamCode: err.upstreamCode ?? null,
      responseOrigin: err.responseOrigin ?? null,
    },
    { status, headers: SECURITY_HEADERS }
  );
}

/**
 * GET /api/production/publishing?productionRunId=... | ?projectId=...
 * Loads already-persisted social media metadata WITHOUT calling DeepSeek.
 */
export async function GET(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const productionRunId = request.nextUrl.searchParams.get("productionRunId");
  const projectId = request.nextUrl.searchParams.get("projectId");
  const workflowRunId = request.nextUrl.searchParams.get("workflowRunId");
  if (!productionRunId && !projectId) {
    return NextResponse.json(
      { error: "Provide productionRunId or projectId query parameter.", code: "VALIDATION_ERROR" },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const persisted = await loadPersistedSocialMetadata(auth.ownerId, {
    productionRunId,
    projectId,
  });

  let workflowStatus: string | null = null;
  if (workflowRunId && !persisted) {
    try {
      const wf = getRun(workflowRunId);
      if (await wf.exists) {
        workflowStatus = await wf.status;
      }
    } catch {
      workflowStatus = null;
    }
  }

  return NextResponse.json(
    {
      ok: true,
      found: Boolean(persisted),
      socialMetadata: persisted?.metadata ?? null,
      productionRunId: persisted?.productionRunId ?? productionRunId ?? null,
      projectId: persisted?.projectId ?? projectId ?? null,
      workflowStatus,
      autoPublishEnabled: false,
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
}

/**
 * POST /api/production/publishing
 * Owner-only endpoint generating (via SHAA AI Brain v2 on fixed `deepseek-v4-flash`)
 * or returning cached persisted Social Media Metadata in `public.production_publishing_packages`.
 *
 * Guarantees:
 *   - Cached by `productionRunId` (never re-calls DeepSeek unless `forceRegenerate: true`).
 *   - Strictly validates JSON output & rejects `finish_reason=length` partial responses BEFORE saving.
 *   - Never auto-publishes to any social platform (`autoPublishEnabled: false`).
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

  const parsed = generatePublishingSchema.safeParse(json);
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
    if (parsed.data.asyncMode) {
      if (!parsed.data.forceRegenerate) {
        const existing = await loadPersistedSocialMetadata(auth.ownerId, {
          productionRunId: parsed.data.productionRunId,
        });
        if (existing) {
          return NextResponse.json(
            {
              ok: true,
              cached: true,
              asyncStarted: false,
              socialMetadata: existing.metadata,
              autoPublishEnabled: false,
            },
            { status: 200, headers: SECURITY_HEADERS }
          );
        }
      }
      try {
        const wfRun = await start(socialMetadataWorkflow, [
          {
            ownerId: auth.ownerId,
            projectId: parsed.data.projectId,
            productionRunId: parsed.data.productionRunId,
            useAiBrain: parsed.data.useAiBrain,
            forceRegenerate: parsed.data.forceRegenerate,
          },
        ]);
        return NextResponse.json(
          {
            ok: true,
            asyncStarted: true,
            workflowRunId: wfRun.runId,
            productionRunId: parsed.data.productionRunId,
            autoPublishEnabled: false,
          },
          { status: 202, headers: SECURITY_HEADERS }
        );
      } catch (wfErr) {
        console.warn(
          "[SHAA Durable] socialMetadataWorkflow start() unavailable; running under Fluid Compute 300s:",
          wfErr instanceof Error ? wfErr.message : String(wfErr)
        );
      }
    }

    const result = await ensureSocialMetadataForRun({
      ownerId: auth.ownerId,
      projectId: parsed.data.projectId,
      productionRunId: parsed.data.productionRunId,
      useAiBrain: parsed.data.useAiBrain,
      forceRegenerate: parsed.data.forceRegenerate,
      allowDeterministicFallback: false,
    });

    return NextResponse.json(
      {
        ok: true,
        cached: result.cached,
        publishingPackage: result.publishingPackage,
        socialMetadata: result.socialMetadata,
        autoPublishEnabled: false,
        aiUsage: result.aiMeta?.usage ?? null,
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      return mapProviderErrorResponse(err);
    }
    return NextResponse.json(
      { error: "Failed to generate or persist publishing metadata.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}

/**
 * PATCH /api/production/publishing
 * Owner-only endpoint saving manual owner edits to persisted Social Media Metadata.
 * Marks `generationSource: "owner_edited"` and preserves `autoPublishEnabled: false`.
 */
export async function PATCH(request: NextRequest) {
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

  const parsed = socialMediaMetadataEditSchema.safeParse(json);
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
    const result = await saveOwnerEditedSocialMetadata(auth.ownerId, parsed.data);
    return NextResponse.json(
      {
        ok: true,
        saved: true,
        publishingPackage: result.publishingPackage,
        socialMetadata: result.socialMetadata,
        autoPublishEnabled: false,
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      return mapProviderErrorResponse(err);
    }
    return NextResponse.json(
      { error: "Failed to save edited social media metadata.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
