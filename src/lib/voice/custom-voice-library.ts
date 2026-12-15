import { z } from "zod";
import { sanitizeSecrets } from "@/lib/env";
import {
  getBaselineCapabilityRegistry,
  validateCapabilitySelectionIdentity,
} from "@/lib/providers/capability-registry";
import { ProviderError } from "@/lib/providers/errors";
import {
  KIOSAPI_ID_GROK_VOICE_PRESETS,
  KIOSAPI_ID_INDONESIAN_VOICE_PRESETS,
} from "@/lib/providers/voice-presets";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

export type CustomVoiceProviderId = "kiosapi_id" | "kiosapi";
export type CustomVoiceSourceType =
  | "verified_preset"
  | "owner_custom_voice_id"
  | "reference_audio_unverified";
export type CustomVoiceVerificationStatus =
  | "verified"
  | "partially_verified"
  | "documentation_pending"
  | "credentials_required"
  | "temporarily_unavailable"
  | "unsupported"
  | "archived";
export type CustomVoiceApprovalStatus = "draft" | "approved" | "rejected" | "archived";

export interface CustomVoiceLibraryEntry {
  id: string;
  userId: string;
  slug: string;
  displayName: string;
  characterSlug: string | null;
  provider: CustomVoiceProviderId;
  modelId: string;
  compositeModelId: string;
  providerVoiceId: string | null;
  sourceType: CustomVoiceSourceType;
  language: "id" | "en";
  referenceStorageBucket: "audio" | "references" | null;
  referenceStoragePath: string | null;
  version: number;
  verificationStatus: CustomVoiceVerificationStatus;
  approvalStatus: CustomVoiceApprovalStatus;
  notes: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CustomVoiceLibrarySnapshot {
  tableReady: boolean;
  entries: CustomVoiceLibraryEntry[];
  verifiedBuiltInPresets: {
    grokTts: ReadonlyArray<{
      id: string;
      label: string;
      gender: string;
      tone: string;
      modelId: "xai/grok-tts";
      provider: "kiosapi_id";
      rateIdrPer1kChars: 500;
    }>;
    legacyMiniMaxIndonesian: ReadonlyArray<{
      id: string;
      label: string;
      gender: string;
      tone: string;
      provider: "kiosapi_id";
    }>;
  };
  voiceCloningStatus: {
    modelId: "voice-clone-tts";
    provider: "kiosapi";
    compositeModelId: "kiosapi:voice-clone-tts";
    verificationStatus: "documentation_pending";
    executableNow: false;
    persistentVoiceIdSupported: "not_verified";
    summary: string;
  };
}

const SLUG_REGEX = /^[a-z0-9][a-z0-9_-]{1,62}$/;

export const createCustomVoiceEntrySchema = z
  .object({
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        SLUG_REGEX,
        "Slug must be lowercase alphanumeric with hyphens/underscores (2-63 chars)."
      ),
    displayName: z.string().trim().min(2).max(120),
    characterSlug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(SLUG_REGEX)
      .nullable()
      .optional(),
    provider: z.enum(["kiosapi_id", "kiosapi"]),
    modelId: z.string().trim().min(1).max(120),
    providerVoiceId: z.string().trim().min(1).max(160).nullable().optional(),
    sourceType: z
      .enum(["verified_preset", "owner_custom_voice_id", "reference_audio_unverified"])
      .default("reference_audio_unverified"),
    language: z.enum(["id", "en"]).default("id"),
    referenceStorageBucket: z.enum(["audio", "references"]).nullable().optional(),
    referenceStoragePath: z.string().trim().min(1).max(400).nullable().optional(),
    notes: z.string().max(1500).default(""),
  })
  .strict()
  .superRefine((val, ctx) => {
    const hasBucket = val.referenceStorageBucket !== null && val.referenceStorageBucket !== undefined;
    const hasPath = val.referenceStoragePath !== null && val.referenceStoragePath !== undefined;
    if (hasBucket !== hasPath) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["referenceStorageBucket"],
        message:
          "referenceStorageBucket and referenceStoragePath must either both be null/omitted or both be populated.",
      });
    }
  });

export const updateCustomVoiceEntrySchema = z
  .object({
    entryId: z.string().uuid(),
    displayName: z.string().trim().min(2).max(120).optional(),
    characterSlug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(SLUG_REGEX)
      .nullable()
      .optional(),
    providerVoiceId: z.string().trim().min(1).max(160).nullable().optional(),
    approvalStatus: z.enum(["draft", "approved", "rejected", "archived"]).optional(),
    notes: z.string().max(1500).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

function isMissingTableError(err: { code?: unknown; message?: unknown } | null): boolean {
  if (!err) return false;
  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    /does not exist|could not find the table/i.test(msg)
  );
}

/**
 * Pure policy classifier: determines whether a Custom Voice Library entry may be
 * marked `verified` or MUST stay fail-closed (`documentation_pending`, `credentials_required`, etc.).
 *
 * Guarantees unverified `kiosapi` / `voice-clone-tts` entries can NEVER falsely be
 * treated as live-executable cloning voices before official provider docs & verification!
 */
export function resolveCustomVoiceVerificationStatus(input: {
  provider: CustomVoiceProviderId;
  modelId: string;
  providerVoiceId: string | null;
  sourceType: CustomVoiceSourceType;
  isActive?: boolean;
}): CustomVoiceVerificationStatus {
  if (input.isActive === false) return "archived";

  // KiosAPI.com Audio group (`voice-clone-tts`, `grok-tts`, `minimax-speech-2.8-hd-tts`, etc.)
  // currently lacks verified official endpoint/parameter documentation on docs.kiosapi.com.
  if (input.provider === "kiosapi") {
    return "documentation_pending";
  }

  if (input.sourceType === "reference_audio_unverified" || !input.providerVoiceId) {
    return "documentation_pending";
  }

  if (
    input.modelId === "xai/grok-tts" &&
    KIOSAPI_ID_GROK_VOICE_PRESETS.some((p) => p.id === input.providerVoiceId)
  ) {
    return "verified";
  }

  if (
    (input.modelId === "minimax/speech-2.8-turbo" ||
      input.modelId === "minimax/speech-2.8-hd") &&
    KIOSAPI_ID_INDONESIAN_VOICE_PRESETS.some((p) => p.id === input.providerVoiceId)
  ) {
    // Temporarily unavailable: 14/14 live Production calls failed with HTTP 502 upstream_unavailable.
    // Never mark verified/executable until verified upstream recovery.
    return "temporarily_unavailable";
  }

  return "documentation_pending";
}

function normalizeStoredVerificationStatus(raw: unknown): CustomVoiceVerificationStatus {
  if (raw === "verified" || raw === "verified_executable") return "verified";
  if (raw === "partially_verified") return "partially_verified";
  if (raw === "credentials_required") return "credentials_required";
  if (raw === "temporarily_unavailable") return "temporarily_unavailable";
  if (raw === "unsupported") return "unsupported";
  if (raw === "archived") return "archived";
  return "documentation_pending";
}

function mapCustomVoiceRow(r: Record<string, unknown>): CustomVoiceLibraryEntry {
  const provider: CustomVoiceProviderId =
    r.provider === "kiosapi" ? "kiosapi" : "kiosapi_id";
  const modelId = String(r.model_id ?? (provider === "kiosapi" ? "grok-tts" : "xai/grok-tts"));
  const sourceType: CustomVoiceSourceType =
    r.source_type === "verified_preset" || r.source_type === "owner_custom_voice_id"
      ? r.source_type
      : "reference_audio_unverified";
  const verificationStatus = normalizeStoredVerificationStatus(r.verification_status);
  const approvalStatus: CustomVoiceApprovalStatus =
    r.approval_status === "approved" ||
    r.approval_status === "rejected" ||
    r.approval_status === "archived"
      ? r.approval_status
      : "draft";
  return {
    id: String(r.id ?? ""),
    userId: String(r.user_id ?? ""),
    slug: String(r.slug ?? ""),
    displayName: String(r.display_name ?? ""),
    characterSlug: typeof r.character_slug === "string" ? r.character_slug : null,
    provider,
    modelId,
    compositeModelId: `${provider}:${modelId}`,
    providerVoiceId:
      typeof r.provider_voice_id === "string" ? r.provider_voice_id : null,
    sourceType,
    language: r.language === "en" ? "en" : "id",
    referenceStorageBucket:
      r.reference_storage_bucket === "audio" || r.reference_storage_bucket === "references"
        ? r.reference_storage_bucket
        : null,
    referenceStoragePath:
      typeof r.reference_storage_path === "string" ? r.reference_storage_path : null,
    version: Math.max(1, Number(r.version ?? 1)),
    verificationStatus,
    approvalStatus,
    notes: typeof r.notes === "string" ? r.notes : "",
    isActive: r.is_active !== false,
    createdAt: String(r.created_at ?? ""),
    updatedAt: String(r.updated_at ?? ""),
  };
}

export function buildVerifiedBuiltInPresetsCatalog(): CustomVoiceLibrarySnapshot["verifiedBuiltInPresets"] {
  return {
    grokTts: KIOSAPI_ID_GROK_VOICE_PRESETS.map((p) => ({
      id: p.id,
      label: p.displayName,
      gender: p.gender,
      tone: p.documentedNote,
      modelId: "xai/grok-tts",
      provider: "kiosapi_id",
      rateIdrPer1kChars: 500,
    })),
    legacyMiniMaxIndonesian: KIOSAPI_ID_INDONESIAN_VOICE_PRESETS.map((p) => ({
      id: p.id,
      label: p.id,
      gender: p.gender,
      tone: p.documentedNote,
      provider: "kiosapi_id",
    })),
  };
}

export async function loadCustomVoiceLibrarySnapshot(
  verifiedOwnerId: string,
  options: { includeArchived?: boolean } = {}
): Promise<CustomVoiceLibrarySnapshot> {
  const baseVoiceCloningStatus: CustomVoiceLibrarySnapshot["voiceCloningStatus"] = {
    modelId: "voice-clone-tts",
    provider: "kiosapi",
    compositeModelId: "kiosapi:voice-clone-tts",
    verificationStatus: "documentation_pending",
    executableNow: false,
    persistentVoiceIdSupported: "not_verified",
    summary:
      "Model `kiosapi:voice-clone-tts` terdeteksi pada katalog publik KiosAPI.com (grup `Audio`), tetapi dokumentasi endpoint/parameter resmi, persistent Voice ID, satuan harga, dan API key grup `Audio` belum tersedia. Eksekusi cloning dikunci fail-closed tanpa asumsi.",
  };

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return {
      tableReady: false,
      entries: [],
      verifiedBuiltInPresets: buildVerifiedBuiltInPresetsCatalog(),
      voiceCloningStatus: baseVoiceCloningStatus,
    };
  }

  let query = supabase
    .from("custom_voice_library")
    .select("*")
    .eq("user_id", verifiedOwnerId)
    .order("updated_at", { ascending: false });

  if (!options.includeArchived) {
    query = query.eq("is_active", true);
  }

  const { data, error } = await query;
  if (error) {
    if (isMissingTableError(error)) {
      return {
        tableReady: false,
        entries: [],
        verifiedBuiltInPresets: buildVerifiedBuiltInPresetsCatalog(),
        voiceCloningStatus: baseVoiceCloningStatus,
      };
    }
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to read custom_voice_library: ${sanitizeSecrets(error.message)}`,
    });
  }

  const entries = Array.isArray(data)
    ? (data as Array<Record<string, unknown>>).map(mapCustomVoiceRow)
    : [];

  return {
    tableReady: true,
    entries,
    verifiedBuiltInPresets: buildVerifiedBuiltInPresetsCatalog(),
    voiceCloningStatus: baseVoiceCloningStatus,
  };
}

export async function createCustomVoiceLibraryEntry(
  verifiedOwnerId: string,
  input: z.infer<typeof createCustomVoiceEntrySchema>
): Promise<CustomVoiceLibraryEntry> {
  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const capabilityCategory: "tts" | "voice_cloning" =
    input.modelId === "voice-clone-tts" ? "voice_cloning" : "tts";

  // Enforce composite identity + capability check (blocks e.g. video models like MiniMax-H3)
  validateCapabilitySelectionIdentity({
    capability: capabilityCategory,
    provider: input.provider,
    modelId: input.modelId,
    requireRegisteredOrCatalogMatch: true,
  });

  const hasBucket =
    input.referenceStorageBucket !== null && input.referenceStorageBucket !== undefined;
  const hasPath =
    input.referenceStoragePath !== null && input.referenceStoragePath !== undefined;
  if (hasBucket !== hasPath) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "referenceStorageBucket and referenceStoragePath must both be NULL or both be populated.",
    });
  }

  if (
    input.referenceStoragePath &&
    (input.referenceStoragePath.includes("..") ||
      !input.referenceStoragePath.startsWith(`${verifiedOwnerId}/`))
  ) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "referenceStoragePath must stay inside the verified owner's private storage prefix.",
    });
  }

  const verificationStatus = resolveCustomVoiceVerificationStatus({
    provider: input.provider,
    modelId: input.modelId,
    providerVoiceId: input.providerVoiceId ?? null,
    sourceType: input.sourceType,
    isActive: true,
  });

  // Ensure baseline catalog entry exists for composite FK `fk_custom_voice_library_catalog`
  const baselineMatch = getBaselineCapabilityRegistry().find(
    (b) =>
      b.provider === input.provider &&
      b.modelId === input.modelId &&
      b.capability === capabilityCategory
  );
  if (baselineMatch) {
    await admin
      .from("provider_model_catalog")
      .upsert(
        {
          user_id: verifiedOwnerId,
          provider: baselineMatch.provider,
          model_id: baselineMatch.modelId,
          capability_category: baselineMatch.capability,
          verification_status:
            baselineMatch.provider === "kiosapi" &&
            (baselineMatch.capability === "voice_cloning" ||
              baselineMatch.modelId === "voice-clone-tts")
              ? "documentation_pending"
              : baselineMatch.verificationStatus,
          is_executable:
            baselineMatch.provider === "kiosapi" &&
            (baselineMatch.capability === "voice_cloning" ||
              baselineMatch.modelId === "voice-clone-tts")
              ? false
              : baselineMatch.executableForPaidProduction &&
                baselineMatch.verificationStatus === "verified",
          currency: baselineMatch.currency,
          token_groups: baselineMatch.requiredTokenGroup
            ? [baselineMatch.requiredTokenGroup]
            : [],
          pricing_summary: baselineMatch.pricingSummary,
        },
        { onConflict: "user_id,provider,model_id", ignoreDuplicates: true }
      );
  }

  const { data, error } = await admin
    .from("custom_voice_library")
    .insert({
      user_id: verifiedOwnerId,
      slug: input.slug,
      display_name: input.displayName,
      character_slug: input.characterSlug ?? null,
      provider: input.provider,
      model_id: input.modelId,
      capability_category: capabilityCategory,
      provider_voice_id: input.providerVoiceId ?? null,
      source_type: input.sourceType,
      language: input.language,
      reference_storage_bucket: hasBucket ? input.referenceStorageBucket : null,
      reference_storage_path: hasPath ? input.referenceStoragePath : null,
      version: 1,
      verification_status: verificationStatus,
      approval_status: "draft",
      notes: input.notes,
      is_active: true,
    })
    .select("*")
    .single();

  if (error) {
    if (isMissingTableError(error)) {
      throw new ProviderError({
        provider: "supabase",
        code: "CONFIG_ERROR",
        retryable: false,
        message:
          "Tabel `public.custom_voice_library` belum tersedia di Supabase. Jalankan migrasi `20261214000013_unified_studio_controls_and_voice_library.sql` setelah persetujuan eksplisit owner.",
      });
    }
    if (String(error.code ?? "") === "23505") {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Slug '${input.slug}' sudah ada di Custom Voice Library.`,
      });
    }
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to save custom voice entry: ${sanitizeSecrets(error.message)}`,
    });
  }

  return mapCustomVoiceRow(data as Record<string, unknown>);
}

export async function updateCustomVoiceLibraryEntry(
  verifiedOwnerId: string,
  input: z.infer<typeof updateCustomVoiceEntrySchema>
): Promise<CustomVoiceLibraryEntry> {
  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new ProviderError({
      provider: "supabase",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Supabase server admin client is not configured.",
    });
  }

  const { data: existing, error: fetchErr } = await admin
    .from("custom_voice_library")
    .select("*")
    .eq("id", input.entryId)
    .eq("user_id", verifiedOwnerId)
    .maybeSingle();

  if (fetchErr) {
    if (isMissingTableError(fetchErr)) {
      throw new ProviderError({
        provider: "supabase",
        code: "CONFIG_ERROR",
        retryable: false,
        message:
          "Tabel `public.custom_voice_library` belum tersedia di Supabase (migrasi 000013 belum diterapkan).",
      });
    }
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to read custom voice entry: ${sanitizeSecrets(fetchErr.message)}`,
    });
  }
  if (!existing) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "Custom voice entry not found for verified studio owner.",
    });
  }

  const row = existing as Record<string, unknown>;
  const provider: CustomVoiceProviderId =
    row.provider === "kiosapi" ? "kiosapi" : "kiosapi_id";
  const nextProviderVoiceId =
    input.providerVoiceId !== undefined
      ? input.providerVoiceId
      : typeof row.provider_voice_id === "string"
        ? row.provider_voice_id
        : null;
  const nextIsActive =
    input.isActive !== undefined ? input.isActive : row.is_active !== false;
  const verificationStatus = resolveCustomVoiceVerificationStatus({
    provider,
    modelId: String(row.model_id ?? "xai/grok-tts"),
    providerVoiceId: nextProviderVoiceId,
    sourceType:
      row.source_type === "verified_preset" || row.source_type === "owner_custom_voice_id"
        ? row.source_type
        : "reference_audio_unverified",
    isActive: nextIsActive,
  });

  if (input.approvalStatus === "approved" && verificationStatus !== "verified") {
    throw new ProviderError({
      provider,
      code: "UNSUPPORTED_CAPABILITY",
      retryable: false,
      message: `Cannot approve Custom Voice Library entry while verification_status is '${verificationStatus}'. Only 'verified' entries with a confirmed provider_voice_id can be approved.`,
    });
  }

  const patch: Record<string, unknown> = {
    verification_status: verificationStatus,
    version: Math.max(1, Number(row.version ?? 1)) + 1,
  };
  if (input.displayName !== undefined) patch.display_name = input.displayName;
  if (input.characterSlug !== undefined) patch.character_slug = input.characterSlug;
  if (input.providerVoiceId !== undefined) patch.provider_voice_id = input.providerVoiceId;
  if (input.approvalStatus !== undefined) {
    patch.approval_status = input.approvalStatus;
  } else if (!nextIsActive && row.approval_status === "approved") {
    patch.approval_status = "archived";
  }
  if (input.notes !== undefined) patch.notes = input.notes;
  if (input.isActive !== undefined) patch.is_active = input.isActive;

  const { data: updated, error: updateErr } = await admin
    .from("custom_voice_library")
    .update(patch)
    .eq("id", input.entryId)
    .eq("user_id", verifiedOwnerId)
    .select("*")
    .single();

  if (updateErr || !updated) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to update custom voice entry: ${sanitizeSecrets(updateErr?.message ?? "No row")}`,
    });
  }

  return mapCustomVoiceRow(updated as Record<string, unknown>);
}
