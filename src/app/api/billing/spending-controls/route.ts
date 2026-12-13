import { NextResponse, type NextRequest } from "next/server";
import {
  getOwnerPaymentReadinessReport,
  loadOwnerSpendingControls,
  saveOwnerSpendingControls,
  spendingControlInputSchema,
} from "@/lib/billing";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

export async function GET() {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const controls = await loadOwnerSpendingControls(auth.ownerId);
  return NextResponse.json(
    {
      controls,
      capsEnforced: false,
      paymentReadiness: getOwnerPaymentReadinessReport(),
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
}

export async function POST(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  let json: unknown = {};
  const rawBody = await request.text();
  if (rawBody.trim().length > 0) {
    try {
      json = JSON.parse(rawBody);
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload.", code: "VALIDATION_ERROR" },
        { status: 400, headers: SECURITY_HEADERS }
      );
    }
  }

  try {
    assertNoClientUserIdOverride(json);
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "user_id cannot be set by client.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const parsed = spendingControlInputSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues.map((i) => i.message).join("; "),
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  const result = await saveOwnerSpendingControls(auth.ownerId, parsed.data);
  return NextResponse.json(
    {
      ok: true,
      saved: result.saved,
      capsEnforced: false,
      schemaReady: true,
      code: result.code,
      controls: result.controls,
      message:
        "Owner spending caps are removed. Unlimited owner spending is active while full cost tracking remains enabled.",
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
}
