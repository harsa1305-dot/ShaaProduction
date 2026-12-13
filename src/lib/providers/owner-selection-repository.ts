import { getDeepSeekConfig, sanitizeSecrets } from "@/lib/env";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import { createServerVideoProviderRouter } from "@/lib/video/video-repository";
import type { VideoProviderId } from "@/lib/video/types";
import {
  formatCompositeModelId,
  validateCapabilitySelectionIdentity,
} from "./capability-registry";
import { PRIMARY_TTS_MODEL_ID } from "./cost-calculator";
import { ProviderError } from "./errors";
import {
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
export function validateProviderModelPairing(input: {
  videoProvider: VideoProviderId;
  videoModel: string;
  ttsProvider: TtsProviderId;
  ttsModel: string;
  voiceCloningProvider?: VoiceCloningProviderId | null;
  voiceCloningModel?: string | null;
  imageProvider?: ImageProviderId | null;
  imageModel?: string | null;
}): {
  videoCheck: ReturnType<typeof validateCapabilitySelectionIdentity>;
  ttsCheck: ReturnType<typeof validateCapabilitySelectionIdentity>;
  voiceCloningCheck: ReturnType<typeof validateCapabilitySelectionIdentity> | null;
} {
  const videoCheck = validateCapabilitySelectionIdentity({
    capability: "video",
    provider: input.videoProvider,
    modelId: input.videoModel,
  });

  const ttsCheck = validateCapabilitySelectionIdentity({
    capability: "tts",
    provider: input.ttsProvider,
    modelId: input.ttsModel,
  });

  let voiceCloningCheck: ReturnType<typeof validateCapabilitySelectionIdentity> | null =
    null;
  if (input.voiceCloningProvider || input.voiceCloningModel) {
    if (!input.voiceCloningProvider || !input.voiceCloningModel) {
      throw new ProviderError({
        provider: input.voiceCloningProvider ?? "kiosapi",
        code: "VALIDATION_ERROR",
        retryable: false,
        message:
          "Voice Cloning configuration requires both voiceCloningProvider and voiceCloningModel (or both null).",
      });
    }
    voiceCloningCheck = validateCapabilitySelectionIdentity({
      capability: "voice_cloning",
      provider: input.voiceCloningProvider,
      modelId: input.voiceCloningModel,
    });
  }

  if (input.imageProvider || input.imageModel) {
    if (!input.imageProvider || !input.imageModel) {
      throw new ProviderError({
        provider: input.imageProvider ?? "kiosapi",
        code: "VALIDATION_ERROR",
        retryable: false,
        message:
          "Image Generation configuration requires both imageProvider and imageModel (or both null).",
      });
    }
    validateCapabilitySelectionIdentity({
      capability: "image",
      provider: input.imageProvider,
      modelId: input.imageModel,
    });
  }

  return { videoCheck, ttsCheck, voiceCloningCheck };
}

export function buildDefaultOwnerProviderSelection(
  ownerId: string,
  videoProvider: VideoProviderId = "kiosapi",
  ttsProvider: TtsProviderId = "kiosapi_id"
): OwnerProviderSelectionRecord {
  const deepseekModel = getDeepSeekConfig()?.model ?? "deepseek-flash";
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
  const deepseekModel = getDeepSeekConfig()?.model ?? "deepseek-flash";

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

  const { videoCheck, ttsCheck, voiceCloningCheck } = validateProviderModelPairing({
    videoProvider: nextVideoProvider,
    videoModel: nextVideoModel,
    ttsProvider: nextTtsProvider,
    ttsModel: nextTtsModel,
    voiceCloningProvider: nextVoiceCloningProvider,
    voiceCloningModel: nextVoiceCloningModel,
    imageProvider: nextImageProvider,
    imageModel: nextImageModel,
  });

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

  const admin = createSupabaseAdminClient();
  let preferencesTableReady = current.preferencesTableReady;
  let persistenceSource: OwnerProviderSelectionRecord["persistenceSource"] =
    "media_provider_state_fallback";
  const nowIso = new Date().toISOString();

  if (admin) {
    const { error } = await admin.from("owner_provider_preferences").upsert(
      {
        user_id: verifiedOwnerId,
        video_provider: nextVideoProvider,
        video_model: nextVideoModel,
        tts_provider: nextTtsProvider,
        tts_model: nextTtsModel,
        voice_cloning_provider: nextVoiceCloningModel ? nextVoiceCloningProvider : null,
        voice_cloning_model: nextVoiceCloningModel,
        image_provider: nextImageModel ? nextImageProvider : null,
        image_model: nextImageModel,
        llm_provider: nextLlmProvider,
        llm_model: nextLlmModel,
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

  return {
    selection: {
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
    },
    videoVerificationFailure: null,
    billedCostUsd: 0,
    billedCostIdr: 0,
  };
}
