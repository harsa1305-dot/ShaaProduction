import { NextResponse, type NextRequest } from "next/server";
import { ProviderError } from "@/lib/providers/errors";
import { requireVerifiedOwnerApi } from "@/lib/supabase/owner-auth";
import { assertNoClientUserIdOverride } from "@/lib/voice";
import {
  createCustomVoiceEntrySchema,
  createCustomVoiceLibraryEntry,
  loadCustomVoiceLibrarySnapshot,
  updateCustomVoiceEntrySchema,
  updateCustomVoiceLibraryEntry,
} from "@/lib/voice/custom-voice-library";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Owner-only Custom Voice Library endpoints ($0.00 / Rp 0).
 * Never mutates `public.voice_profiles` approval/lock state and never calls unverified cloning APIs.
 */
export async function GET(request: NextRequest) {
  const auth = await requireVerifiedOwnerApi({ headers: SECURITY_HEADERS });
  if (!auth.ok) return auth.response;

  const includeArchived = request.nextUrl.searchParams.get("includeArchived") === "true";
  try {
    const library = await loadCustomVoiceLibrarySnapshot(auth.ownerId, { includeArchived });
    return NextResponse.json(
      { ...library, billedCostUsd: 0, billedCostIdr: 0 },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Failed to load Custom Voice Library.",
        code: "UNKNOWN_ERROR",
      },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}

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

  const parsed = createCustomVoiceEntrySchema.safeParse(json);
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
    const entry = await createCustomVoiceLibraryEntry(auth.ownerId, parsed.data);
    return NextResponse.json(
      { created: true, entry, billedCostUsd: 0, billedCostIdr: 0 },
      { status: 201, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "VALIDATION_ERROR" ? 400 : err.code === "CONFIG_ERROR" ? 503 : 500;
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to save custom voice entry.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}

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

  const parsed = updateCustomVoiceEntrySchema.safeParse(json);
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
    const entry = await updateCustomVoiceLibraryEntry(auth.ownerId, parsed.data);
    return NextResponse.json(
      { updated: true, entry, billedCostUsd: 0, billedCostIdr: 0 },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      const status =
        err.code === "VALIDATION_ERROR" ? 400 : err.code === "CONFIG_ERROR" ? 503 : 500;
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status, headers: SECURITY_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Failed to update custom voice entry.", code: "UNKNOWN_ERROR" },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
