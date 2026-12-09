import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createServerProductionOrchestrator } from "@/lib/production/production-repository";
import { ProviderError } from "@/lib/providers/errors";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const teaserRequestSchema = z
  .object({
    runId: z.string().uuid(),
    clipOrders: z.array(z.number().int().min(1)).max(10).optional(),
    maxTeaserSeconds: z.number().int().min(6).max(35).optional(),
  })
  .strict();

/**
 * Owner-only endpoint enqueuing a ~30-second vertical 9:16 TikTok promotional teaser
 * assembly job for the local modular FFmpeg worker.
 *
 * Strictly reuses already-completed & archived episode clips ($0.00 / Rp 0 extra provider cost).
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
        error:
          err instanceof Error
            ? err.message
            : "user_id cannot be supplied by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const parsed = teaserRequestSchema.safeParse(json);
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
    const orchestrator = createServerProductionOrchestrator();
    const result = await orchestrator.enqueueTikTokTeaserAssembly(
      auth.ownerId,
      parsed.data.runId,
      {
        clipOrders: parsed.data.clipOrders,
        maxTeaserSeconds: parsed.data.maxTeaserSeconds,
      }
    );
    return NextResponse.json(
      {
        ok: true,
        ...result,
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "VALIDATION_ERROR"
          ? 400
          : err.code === "TASK_NOT_READY"
            ? 409
            : err.code === "CONFIG_ERROR"
              ? 503
              : 500;
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to enqueue 30-second TikTok teaser assembly.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
