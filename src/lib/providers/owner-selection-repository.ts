import { getDeepSeekConfig, sanitizeSecrets } from "@/lib/env";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import { createServerVideoProviderRouter } from "@/lib/video/video-repository";
import type { VideoProviderId } from "@/lib/video/types";
import {
  formatCompositeModelId,
  getBaselineCapabilityRegistry,
  validateCapabilitySelectionIdentity,
  validateOptionalProviderModelPair,
  type CapabilitySlot,
  type CatalogRowForValidation,
  type ModelVerificationStatus,
  type UnifiedProviderId,
} from "./capability-registry";
import { PRIMARY_TTS_MODEL_ID } from "./cost-calculator";
import { ProviderError } from "./errors";
import {
  buildClientSafeDefaultSelection,
  parsePersistedProviderSnapshot,
  resolveDefaultTtsModelForProvider,
  resolveDefaultVideoModelForProvider,
  toImmutableProjectProviderSnapshot,
  updateOwnerProviderSelectionSchema,
  type ImageProviderId,
  type LlmProviderId,
  type OwnerProviderSelectionRecord,
  type ProjectProviderSnapshot,
  type TtsProviderId,
  type UpdateOwnerProviderSelectionInput,
  type VoiceCloningProviderId,
} from "./owner-selection-types";

export {
  buildClientSafeDefaultSelection,
  resolveDefaultTtsModelForProvider,
  resolveDefaultVideoModelForProvider,
  updateOwnerProviderSelectionSchema,
  type ImageProviderId,
  type LlmProviderId,
  type OwnerProviderSelectionRecord,
  type ProjectProviderSnapshot,
  type TtsProviderId,
  type UpdateOwnerProviderSelectionInput,
  type VoiceCloningProviderId,
};

export const VERIFIED_VIDEO_MODELS_BY_PROVIDER: Record<VideoProviderId, readonly string[]> = {
  kiosapi: ["MiniMax-H3"],
  kiosapi_id: ["minimax/h3", "minimax/h3-i2v"],
};

export const SELECTABLE_TTS_MODELS_BY_PROVIDER: Record<TtsProviderId, readonly string[]> = {
  kiosapi: ["grok-tts", "minimax-speech-2.8-hd-tts", "elevenlabs-v4-tts"],
  kiosapi_id: [
    "xai/grok-tts",
    "minimax/speech-2.8-turbo",
    "minimax/speech-2.8-hd",
  ],
};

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
 * Validates independent `(provider, model)` pairings across Video, Audio/TTS, and optional
 * Voice Cloning / Image slots.
 * - Allows selecting `kiosapi` OR `kiosapi_id` independently for Audio/TTS and Video!
 * - Strictly rejects cross-provider model mixups (e.g. `kiosapi` + `xai/grok-tts` or
 *   `kiosapi_id` + `MiniMax-H3` or putting `voice-clone-tts` into standard `tts`).
 */
export function validateProviderModelPairing(
  input: {
    videoProvider: VideoProviderId;
    videoModel: string;
    ttsProvider: TtsProviderId;
    ttsModel: string;
    voiceCloningProvider?: VoiceCloningProviderId | null;
    voiceCloningModel?: string | null;
    imageProvider?: ImageProviderId | null;
    imageModel?: string | null;
    llmProvider?: LlmProviderId;
    llmModel?: string;
  },
  options: {
    catalogEntries?: ReadonlyArray<CatalogRowForValidation>;
    requireRegisteredOrCatalogMatch?: boolean;
  } = {}
): {
  videoCheck: ReturnType<typeof validateCapabilitySelectionIdentity>;
  ttsCheck: ReturnType<typeof validateCapabilitySelectionIdentity>;
  voiceCloningCheck: ReturnType<typeof validateCapabilitySelectionIdentity> | null;
  imageCheck: ReturnType<typeof validateCapabilitySelectionIdentity> | null;
  llmCheck: ReturnType<typeof validateCapabilitySelectionIdentity> | null;
} {
  const requireMatch = options.requireRegisteredOrCatalogMatch ?? true;
  const videoCheck = validateCapabilitySelectionIdentity({
    capability: "video",
    provider: input.videoProvider,
    modelId: input.videoModel,
    catalogEntries: options.catalogEntries,
    requireRegisteredOrCatalogMatch: requireMatch,
  });

  const ttsCheck = validateCapabilitySelectionIdentity({
    capability: "tts",
    provider: input.ttsProvider,
    modelId: input.ttsModel,
    catalogEntries: options.catalogEntries,
    requireRegisteredOrCatalogMatch: requireMatch,
  });

  const voiceCloningCheck = validateOptionalProviderModelPair({
    capability: "voice_cloning",
    provider: input.voiceCloningProvider,
    modelId: input.voiceCloningModel,
    catalogEntries: options.catalogEntries,
    requireRegisteredOrCatalogMatch: requireMatch,
  });

  const imageCheck = validateOptionalProviderModelPair({
    capability: "image",
    provider: input.imageProvider,
    modelId: input.imageModel,
    catalogEntries: options.catalogEntries,
    requireRegisteredOrCatalogMatch: requireMatch,
  });

  const llmCheck =
    input.llmProvider || input.llmModel
      ? validateCapabilitySelectionIdentity({
          capability: "llm",
          provider: input.llmProvider ?? "sumopod",
          modelId: input.llmModel ?? (getDeepSeekConfig()?.model ?? "deepseek-v4-flash"),
          catalogEntries: options.catalogEntries,
          requireRegisteredOrCatalogMatch: requireMatch,
        })
      : null;

  return { videoCheck, ttsCheck, voiceCloningCheck, imageCheck, llmCheck };
}

/**
 * Ensures authoritative baseline registry models exist in `public.provider_model_catalog`
 * via `ON CONFLICT DO NOTHING` (never overwrites live-synced rows and never inserts
 * unverified/arbitrary client or legacy model strings such as `deepseek-flash`), then loads
 * the owner's catalog entries for strict server-side integrity validation.
 */
async function loadAndEnsureBaselineCatalogForOwner(
  admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>,
  ownerId: string
): Promise<{
  catalogTableReady: boolean;
  entries: CatalogRowForValidation[];
}> {
  const baseline = getBaselineCapabilityRegistry();
  const seedRows = baseline.map((item) => ({
    user_id: ownerId,
    provider: item.provider,
    model_id: item.modelId,
    capability_category: item.capability,
    verification_status:
      item.provider === "kiosapi" &&
      (item.capability === "voice_cloning" || item.modelId === "voice-clone-tts")
        ? "documentation_pending"
        : item.verificationStatus,
    is_executable:
      item.provider === "kiosapi" &&
      (item.capability === "voice_cloning" || item.modelId === "voice-clone-tts")
        ? false
        : item.executableForPaidProduction && item.verificationStatus === "verified",
    currency: item.currency,
    token_groups: item.requiredTokenGroup ? [item.requiredTokenGroup] : [],
    pricing_summary: item.pricingSummary,
  }));

  const seedRes = await admin
    .from("provider_model_catalog")
    .upsert(seedRows, {
      onConflict: "user_id,provider,model_id",
      ignoreDuplicates: true,
    });

  if (seedRes.error) {
    if (isMissingTableError(seedRes.error)) {
      return { catalogTableReady: false, entries: [] };
    }
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to verify provider_model_catalog baseline: ${sanitizeSecrets(seedRes.error.message)}`,
    });
  }

  const listRes = await admin
    .from("provider_model_catalog")
    .select("provider, model_id, capability_category, verification_status, is_executable")
    .eq("user_id", ownerId);

  if (listRes.error) {
    if (isMissingTableError(listRes.error)) {
      return { catalogTableReady: false, entries: [] };
    }
    throw new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      retryable: false,
      message: `Failed to read provider_model_catalog: ${sanitizeSecrets(listRes.error.message)}`,
    });
  }

  const entries: CatalogRowForValidation[] = (listRes.data ?? []).map((r) => {
    const row = r as Record<string, unknown>;
    return {
      provider: String(row.provider) as UnifiedProviderId,
      modelId: String(row.model_id),
      capabilityCategory: String(row.capability_category) as CapabilitySlot | "audio_other",
      verificationStatus: String(row.verification_status) as ModelVerificationStatus,
      isExecutable: Boolean(row.is_executable),
    };
  });

  return { catalogTableReady: true, entries };
}

export function buildDefaultOwnerProviderSelection(
  ownerId: string,
  videoProvider: VideoProviderId = "kiosapi",
  ttsProvider: TtsProviderId = "kiosapi_id"
): OwnerProviderSelectionRecord {
  const configuredDeepSeek = getDeepSeekConfig()?.model?.trim();
  const deepseekModel =
    configuredDeepSeek && configuredDeepSeek !== "deepseek-flash"
      ? configuredDeepSeek
      : "deepseek-v4-flash";
  const nowIso = new Date().toISOString();
  const base = buildClientSafeDefaultSelection(
    ownerId,
    videoProvider,
    ttsProvider,
    deepseekModel,
    nowIso
  );
  const videoCheck = validateCapabilitySelectionIdentity({
    capability: "video",
    provider: base.videoProvider,
    modelId: base.videoModel,
  });
  const ttsCheck = validateCapabilitySelectionIdentity({
    capability: "tts",
    provider: base.ttsProvider,
    modelId: base.ttsModel,
  });
  return {
    ...base,
    videoVerificationStatus: videoCheck.verificationStatus,
    videoExecutableNow: videoCheck.executableForPaidProduction,
    ttsVerificationStatus: ttsCheck.verificationStatus,
    ttsExecutableNow: ttsCheck.executableForPaidProduction,
  };
}

/**
 * Loads the owner's independent provider & model selections across Video, Audio/TTS,
 * Voice Cloning, Image, and LLM capabilities.
 */
export async function loadOwnerProviderSelection(
  verifiedOwnerId: string
): Promise<OwnerProviderSelectionRecord> {
  const supabase = await createSupabaseServerClient();
  const configuredDeepSeek = getDeepSeekConfig()?.model?.trim();
  const deepseekModel =
    configuredDeepSeek && configuredDeepSeek !== "deepseek-flash"
      ? configuredDeepSeek
      : "deepseek-v4-flash";

  if (!supabase) {
    return buildDefaultOwnerProviderSelection(verifiedOwnerId, "kiosapi", "kiosapi_id");
  }

  const [prefRes, mediaRes] = await Promise.all([
    supabase
      .from("owner_provider_preferences")
      .select("*")
      .eq("user_id", verifiedOwnerId)
      .maybeSingle(),
    supabase
      .from("media_provider_state")
      .select("active_provider, updated_at")
      .eq("user_id", verifiedOwnerId)
      .eq("domain", "video")
      .maybeSingle(),
  ]);

  const mediaActiveProvider: VideoProviderId =
    !mediaRes.error && mediaRes.data?.active_provider === "kiosapi_id"
      ? "kiosapi_id"
      : "kiosapi";

  if (!prefRes.error && prefRes.data) {
    const row = prefRes.data as Record<string, unknown>;
    const videoProvider: VideoProviderId =
      row.video_provider === "kiosapi_id" ? "kiosapi_id" : "kiosapi";
    const videoModel =
      typeof row.video_model === "string" && row.video_model.trim()
        ? row.video_model.trim()
        : resolveDefaultVideoModelForProvider(videoProvider);

    const ttsProvider: TtsProviderId =
      row.tts_provider === "kiosapi" ? "kiosapi" : "kiosapi_id";
    const ttsModel =
      typeof row.tts_model === "string" && row.tts_model.trim()
        ? row.tts_model.trim()
        : resolveDefaultTtsModelForProvider(ttsProvider);

    const voiceCloningProvider: VoiceCloningProviderId | null =
      row.voice_cloning_provider === "kiosapi" ||
      row.voice_cloning_provider === "kiosapi_id"
        ? row.voice_cloning_provider
        : null;
    const voiceCloningModel =
      voiceCloningProvider &&
      typeof row.voice_cloning_model === "string" &&
      row.voice_cloning_model.trim()
        ? row.voice_cloning_model.trim()
        : null;

    const imageProvider: ImageProviderId | null =
      row.image_provider === "kiosapi" || row.image_provider === "kiosapi_id"
        ? row.image_provider
        : null;
    const imageModel =
      imageProvider && typeof row.image_model === "string" && row.image_model.trim()
        ? row.image_model.trim()
        : null;

    const llmProvider: LlmProviderId =
      row.llm_provider === "kiosapi" || row.llm_provider === "kiosapi_id"
        ? row.llm_provider
        : "sumopod";
    const llmModel =
      typeof row.llm_model === "string" && row.llm_model.trim()
        ? row.llm_model.trim()
        : deepseekModel;

    const videoCheck = validateCapabilitySelectionIdentity({
      capability: "video",
      provider: videoProvider,
      modelId: videoModel,
    });
    const ttsCheck = validateCapabilitySelectionIdentity({
      capability: "tts",
      provider: ttsProvider,
      modelId: ttsModel,
    });
    const vcCheck =
      voiceCloningProvider && voiceCloningModel
        ? validateCapabilitySelectionIdentity({
            capability: "voice_cloning",
            provider: voiceCloningProvider,
            modelId: voiceCloningModel,
          })
        : null;

    const updatedAt =
      typeof row.updated_at === "string" ? row.updated_at : new Date().toISOString();

    return {
      userId: verifiedOwnerId,
      videoProvider,
      videoModel,
      videoCompositeId: formatCompositeModelId(videoProvider, videoModel),
      videoVerificationStatus: videoCheck.verificationStatus,
      videoExecutableNow: videoCheck.executableForPaidProduction,
      ttsProvider,
      ttsModel,
      ttsCompositeId: formatCompositeModelId(ttsProvider, ttsModel),
      ttsVerificationStatus: ttsCheck.verificationStatus,
      ttsExecutableNow: ttsCheck.executableForPaidProduction,
      voiceCloningProvider: voiceCloningModel ? voiceCloningProvider : null,
      voiceCloningModel,
      voiceCloningVerificationStatus: vcCheck?.verificationStatus ?? null,
      voiceCloningExecutableNow: false,
      imageProvider: imageModel ? imageProvider : null,
      imageModel,
      llmProvider,
      llmModel,
      autoFallbackEnabled: false,
      primaryBackupHierarchy: "none",
      preferencesTableReady: true,
      persistenceSource: "owner_provider_preferences",
      snapshottedAt: updatedAt,
      updatedAt,
    };
  }

  const fallback = buildDefaultOwnerProviderSelection(
    verifiedOwnerId,
    mediaActiveProvider,
    "kiosapi_id"
  );
  const updatedAt =
    !mediaRes.error && typeof mediaRes.data?.updated_at === "string"
      ? mediaRes.data.updated_at
      : fallback.updatedAt;

  return {
    ...fallback,
    ttsModel: PRIMARY_TTS_MODEL_ID,
    preferencesTableReady: !isMissingTableError(prefRes.error),
    persistenceSource: "media_provider_state_fallback",
    snapshottedAt: updatedAt,
    updatedAt,
  };
}

/**
 * Persists owner's independent provider & model selections per capability.
 * - Changing Audio/TTS NEVER alters Video Generation, and changing Video Generation NEVER alters Audio/TTS.
 * - Only touches `media_provider_state` when `videoProvider` changed or explicit video verification was requested.
 * - Persists full multi-capability row into `public.owner_provider_preferences` when migration `000013` is applied.
 */
export async function saveOwnerProviderSelection(
  verifiedOwnerId: string,
  input: UpdateOwnerProviderSelectionInput
): Promise<{
  selection: OwnerProviderSelectionRecord;
  videoVerificationFailure: string | null;
  billedCostUsd: 0;
  billedCostIdr: 0;
}> {
  const current = await loadOwnerProviderSelection(verifiedOwnerId);

  const nextVideoProvider = input.videoProvider ?? current.videoProvider;
  const nextVideoModel =
    input.videoModel ??
    (nextVideoProvider !== current.videoProvider
      ? resolveDefaultVideoModelForProvider(nextVideoProvider)
      : current.videoModel);

  const nextTtsProvider: TtsProviderId = input.ttsProvider ?? current.ttsProvider;
  const nextTtsModel =
    input.ttsModel ??
    (nextTtsProvider !== current.ttsProvider
      ? resolveDefaultTtsModelForProvider(nextTtsProvider)
      : current.ttsModel);

  const nextVoiceCloningProvider: VoiceCloningProviderId | null =
    input.voiceCloningProvider !== undefined
      ? input.voiceCloningProvider
      : current.voiceCloningProvider;
  const nextVoiceCloningModel: string | null =
    input.voiceCloningModel !== undefined
      ? input.voiceCloningModel
      : nextVoiceCloningProvider === null
        ? null
        : current.voiceCloningModel ?? "voice-clone-tts";

  const nextImageProvider: ImageProviderId | null =
    input.imageProvider !== undefined ? input.imageProvider : current.imageProvider;
  const nextImageModel: string | null =
    input.imageModel !== undefined
      ? input.imageModel
      : nextImageProvider === null
        ? null
        : current.imageModel;

  const nextLlmProvider: LlmProviderId = input.llmProvider ?? current.llmProvider;
  const nextLlmModel = input.llmModel ?? current.llmModel;

  const admin = createSupabaseAdminClient();
  let catalogEntries: CatalogRowForValidation[] | undefined;
  if (admin) {
    const catCheck = await loadAndEnsureBaselineCatalogForOwner(admin, verifiedOwnerId);
    if (catCheck.catalogTableReady) {
      catalogEntries = catCheck.entries;
    }
  }

  // Strictly validate ALL 5 capability slots BEFORE mutating `media_provider_state`
  // or `owner_provider_preferences` so partial/invalid saves can NEVER leave split state.
  const { videoCheck, ttsCheck, voiceCloningCheck } = validateProviderModelPairing(
    {
      videoProvider: nextVideoProvider,
      videoModel: nextVideoModel,
      ttsProvider: nextTtsProvider,
      ttsModel: nextTtsModel,
      voiceCloningProvider: nextVoiceCloningProvider,
      voiceCloningModel: nextVoiceCloningModel,
      imageProvider: nextImageProvider,
      imageModel: nextImageModel,
      llmProvider: nextLlmProvider,
      llmModel: nextLlmModel,
    },
    { catalogEntries, requireRegisteredOrCatalogMatch: true }
  );

  // Only update `media_provider_state` if Video capability was actually changed or verified!
  // Changing Audio/TTS alone leaves Video router state untouched.
  const videoSelectionChanged =
    input.videoProvider !== undefined ||
    input.videoModel !== undefined ||
    Boolean(input.verifyVideoProviderFirst);

  if (videoSelectionChanged) {
    const router = createServerVideoProviderRouter();
    const routerResult = await router.selectVideoProvider(verifiedOwnerId, {
      provider: nextVideoProvider,
      ownerConfirmed: input.ownerConfirmed ?? true,
      verifyFirst: Boolean(input.verifyVideoProviderFirst),
      reason: `Owner independent video selection: ${nextVideoProvider}:${nextVideoModel} (no automatic fallback).`,
    });

    if (!routerResult.selected) {
      return {
        selection: current,
        videoVerificationFailure:
          routerResult.failureReason ??
          "Verifikasi gratis GET /v1/models belum berhasil untuk provider video yang dipilih.",
        billedCostUsd: 0,
        billedCostIdr: 0,
      };
    }
  }

  let preferencesTableReady = current.preferencesTableReady;
  let persistenceSource: OwnerProviderSelectionRecord["persistenceSource"] =
    "media_provider_state_fallback";
  const nowIso = new Date().toISOString();

  if (admin) {
    const vcBothSet = Boolean(nextVoiceCloningProvider && nextVoiceCloningModel);
    const imgBothSet = Boolean(nextImageProvider && nextImageModel);
    const { error } = await admin.from("owner_provider_preferences").upsert(
      {
        user_id: verifiedOwnerId,
        video_provider: nextVideoProvider,
        video_model: nextVideoModel,
        video_capability: "video",
        tts_provider: nextTtsProvider,
        tts_model: nextTtsModel,
        tts_capability: "tts",
        voice_cloning_provider: vcBothSet ? nextVoiceCloningProvider : null,
        voice_cloning_model: vcBothSet ? nextVoiceCloningModel : null,
        voice_cloning_capability: vcBothSet ? "voice_cloning" : null,
        image_provider: imgBothSet ? nextImageProvider : null,
        image_model: imgBothSet ? nextImageModel : null,
        image_capability: imgBothSet ? "image" : null,
        llm_provider: nextLlmProvider,
        llm_model: nextLlmModel,
        llm_capability: "llm",
        auto_fallback_enabled: false,
      },
      { onConflict: "user_id" }
    );

    if (!error) {
      preferencesTableReady = true;
      persistenceSource = "owner_provider_preferences";
    } else if (isMissingTableError(error)) {
      preferencesTableReady = false;
      persistenceSource = "media_provider_state_fallback";
    } else {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to save owner_provider_preferences: ${sanitizeSecrets(error.message)}`,
      });
    }
  }

  const savedSelection: OwnerProviderSelectionRecord = {
    userId: verifiedOwnerId,
    videoProvider: nextVideoProvider,
    videoModel: nextVideoModel,
    videoCompositeId: formatCompositeModelId(nextVideoProvider, nextVideoModel),
    videoVerificationStatus: videoCheck.verificationStatus,
    videoExecutableNow: videoCheck.executableForPaidProduction,
    ttsProvider: nextTtsProvider,
    ttsModel: nextTtsModel,
    ttsCompositeId: formatCompositeModelId(nextTtsProvider, nextTtsModel),
    ttsVerificationStatus: ttsCheck.verificationStatus,
    ttsExecutableNow: ttsCheck.executableForPaidProduction,
    voiceCloningProvider: nextVoiceCloningModel ? nextVoiceCloningProvider : null,
    voiceCloningModel: nextVoiceCloningModel,
    voiceCloningVerificationStatus: voiceCloningCheck?.verificationStatus ?? null,
    voiceCloningExecutableNow: false,
    imageProvider: nextImageModel ? nextImageProvider : null,
    imageModel: nextImageModel,
    llmProvider: nextLlmProvider,
    llmModel: nextLlmModel,
    autoFallbackEnabled: false,
    primaryBackupHierarchy: "none",
    preferencesTableReady,
    persistenceSource,
    snapshottedAt: nowIso,
    updatedAt: nowIso,
  };

  // Best-effort sync to active project & un-dispatched production run so switching provider
  // in Production Control Center immediately stays consistent with Stage 5 & Stage 6!
  if (admin && input.projectId) {
    const projectSnap = toImmutableProjectProviderSnapshot(savedSelection, nowIso);
    const { data: projRow } = await admin
      .from("projects")
      .select("packaging")
      .eq("user_id", verifiedOwnerId)
      .eq("id", input.projectId)
      .maybeSingle();
    if (projRow) {
      const currentPkg =
        projRow.packaging &&
        typeof projRow.packaging === "object" &&
        !Array.isArray(projRow.packaging)
          ? (projRow.packaging as Record<string, unknown>)
          : {};
      await admin
        .from("projects")
        .update({
          packaging: {
            ...currentPkg,
            providerConfigSnapshot: projectSnap,
          },
        })
        .eq("user_id", verifiedOwnerId)
        .eq("id", input.projectId);
    }
  }

  if (admin && input.productionRunId) {
    const [runRes, clipsRes] = await Promise.all([
      admin
        .from("production_runs")
        .select("id, status, diagnostics")
        .eq("user_id", verifiedOwnerId)
        .eq("id", input.productionRunId)
        .maybeSingle(),
      admin
        .from("production_clip_plans")
        .select("bound_provider, status")
        .eq("user_id", verifiedOwnerId)
        .eq("production_run_id", input.productionRunId),
    ]);
    if (runRes.data && runRes.data.status !== "completed") {
      const runRow = runRes.data as Record<string, unknown>;
      const prevDiag =
        runRow.diagnostics &&
        typeof runRow.diagnostics === "object" &&
        !Array.isArray(runRow.diagnostics)
          ? (runRow.diagnostics as Record<string, unknown>)
          : {};
      const boundClips = Array.isArray(clipsRes.data)
        ? (clipsRes.data as Array<Record<string, unknown>>).filter(
            (c) =>
              Boolean(c.bound_provider) &&
              (c.status === "completed" ||
                c.status === "processing" ||
                c.status === "needs_reconciliation")
          )
        : [];
      const existingSnap = parsePersistedProviderSnapshot(prevDiag.providerSnapshot);
      // Never switch videoProvider mid-run if clips are already bound/completed on a provider;
      // otherwise sync the full snapshot cleanly so dispatch strictly obeys the owner's new choice.
      const nextRunSnap =
        boundClips.length > 0 && existingSnap
          ? toImmutableProjectProviderSnapshot(
              {
                ...savedSelection,
                videoProvider: existingSnap.videoProvider,
                videoModel: existingSnap.videoModel,
              },
              nowIso
            )
          : toImmutableProjectProviderSnapshot(savedSelection, nowIso);
      await admin
        .from("production_runs")
        .update({
          diagnostics: {
            ...prevDiag,
            providerSnapshot: nextRunSnap,
          },
        })
        .eq("user_id", verifiedOwnerId)
        .eq("id", input.productionRunId)
        .neq("status", "completed");
    }
  }

  return {
    selection: savedSelection,
    videoVerificationFailure: null,
    billedCostUsd: 0,
    billedCostIdr: 0,
  };
}
