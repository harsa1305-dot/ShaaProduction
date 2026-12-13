import { z } from "zod";
import { getDeepSeekConfig, sanitizeSecrets } from "@/lib/env";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";
import {
  PRIMARY_TTS_MODEL_ID,
  type KiosApiIdTtsModelId,
} from "./cost-calculator";
import { ProviderError } from "./errors";
import { createServerVideoProviderRouter } from "@/lib/video/video-repository";
import type { VideoProviderId } from "@/lib/video/types";

export type TtsProviderId = "kiosapi_id";
export type LlmProviderId = "sumopod";

export const VERIFIED_VIDEO_MODELS_BY_PROVIDER: Record<VideoProviderId, readonly string[]> = {
  kiosapi: ["MiniMax-H3"],
  kiosapi_id: ["minimax/h3", "minimax/h3-i2v"],
};

export const VERIFIED_TTS_MODELS_BY_PROVIDER: Record<
  TtsProviderId,
  readonly KiosApiIdTtsModelId[]
> = {
  kiosapi_id: [
    "xai/grok-tts",
    "minimax/speech-2.8-turbo",
    "minimax/speech-2.8-hd",
  ],
};

export interface OwnerProviderSelectionRecord {
  userId: string;
  videoProvider: VideoProviderId;
  videoModel: string;
  ttsProvider: TtsProviderId;
  ttsModel: KiosApiIdTtsModelId;
  llmProvider: LlmProviderId;
  llmModel: string;
  /** Permanently false: NO automatic fallback or provider switching. */
  autoFallbackEnabled: false;
  /** Permanently "none": NO primary/backup provider hierarchy. */
  primaryBackupHierarchy: "none";
  preferencesTableReady: boolean;
  persistenceSource: "owner_provider_preferences" | "media_provider_state_fallback";
  updatedAt: string;
}

export const updateOwnerProviderSelectionSchema = z
  .object({
    videoProvider: z.enum(["kiosapi", "kiosapi_id"]).optional(),
    videoModel: z.string().trim().min(1).max(120).optional(),
    ttsProvider: z.enum(["kiosapi_id"]).optional(),
    ttsModel: z
      .enum(["xai/grok-tts", "minimax/speech-2.8-turbo", "minimax/speech-2.8-hd"])
      .optional(),
    llmModel: z.string().trim().min(1).max(120).optional(),
    verifyVideoProviderFirst: z.boolean().optional().default(false),
    ownerConfirmed: z.boolean().optional().default(true),
  })
  .strict();

export type UpdateOwnerProviderSelectionInput = z.infer<
  typeof updateOwnerProviderSelectionSchema
>;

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

export function resolveDefaultVideoModelForProvider(provider: VideoProviderId): string {
  return provider === "kiosapi_id" ? "minimax/h3" : "MiniMax-H3";
}

export function validateProviderModelPairing(input: {
  videoProvider: VideoProviderId;
  videoModel: string;
  ttsProvider: TtsProviderId;
  ttsModel: KiosApiIdTtsModelId;
}): void {
  const allowedVideo = VERIFIED_VIDEO_MODELS_BY_PROVIDER[input.videoProvider];
  if (!allowedVideo.includes(input.videoModel)) {
    throw new ProviderError({
      provider: input.videoProvider,
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Video model '${input.videoModel}' is not verified for provider '${input.videoProvider}'. Allowed verified models: ${allowedVideo.join(", ")}.`,
    });
  }

  const allowedTts = VERIFIED_TTS_MODELS_BY_PROVIDER[input.ttsProvider];
  if (!allowedTts.includes(input.ttsModel)) {
    throw new ProviderError({
      provider: input.ttsProvider,
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `TTS model '${input.ttsModel}' is not verified for provider '${input.ttsProvider}'. Allowed verified models: ${allowedTts.join(", ")}.`,
    });
  }
}

export function buildDefaultOwnerProviderSelection(
  ownerId: string,
  videoProvider: VideoProviderId = "kiosapi"
): OwnerProviderSelectionRecord {
  const deepseekModel = getDeepSeekConfig()?.model ?? "deepseek-flash";
  return {
    userId: ownerId,
    videoProvider,
    videoModel: resolveDefaultVideoModelForProvider(videoProvider),
    ttsProvider: "kiosapi_id",
    ttsModel: PRIMARY_TTS_MODEL_ID,
    llmProvider: "sumopod",
    llmModel: deepseekModel,
    autoFallbackEnabled: false,
    primaryBackupHierarchy: "none",
    preferencesTableReady: false,
    persistenceSource: "media_provider_state_fallback",
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Loads the owner's independent provider & model selections.
 * Reads `public.owner_provider_preferences` when migrated, otherwise cleanly falls back
 * to `public.media_provider_state` (already live in Supabase Production) + defaults.
 */
export async function loadOwnerProviderSelection(
  verifiedOwnerId: string
): Promise<OwnerProviderSelectionRecord> {
  const supabase = await createSupabaseServerClient();
  const deepseekModel = getDeepSeekConfig()?.model ?? "deepseek-flash";

  if (!supabase) {
    return buildDefaultOwnerProviderSelection(verifiedOwnerId, "kiosapi");
  }

  const [prefRes, mediaRes] = await Promise.all([
    supabase
      .from("owner_provider_preferences")
      .select(
        "user_id, video_provider, video_model, tts_provider, tts_model, llm_provider, llm_model, updated_at"
      )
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
      typeof row.video_model === "string" &&
      VERIFIED_VIDEO_MODELS_BY_PROVIDER[videoProvider].includes(row.video_model)
        ? row.video_model
        : resolveDefaultVideoModelForProvider(videoProvider);
    const ttsModel: KiosApiIdTtsModelId =
      row.tts_model === "minimax/speech-2.8-turbo" ||
      row.tts_model === "minimax/speech-2.8-hd" ||
      row.tts_model === "xai/grok-tts"
        ? row.tts_model
        : PRIMARY_TTS_MODEL_ID;
    const llmModel =
      typeof row.llm_model === "string" && row.llm_model.trim().length > 0
        ? row.llm_model.trim()
        : deepseekModel;

    return {
      userId: verifiedOwnerId,
      videoProvider,
      videoModel,
      ttsProvider: "kiosapi_id",
      ttsModel,
      llmProvider: "sumopod",
      llmModel,
      autoFallbackEnabled: false,
      primaryBackupHierarchy: "none",
      preferencesTableReady: true,
      persistenceSource: "owner_provider_preferences",
      updatedAt:
        typeof row.updated_at === "string" ? row.updated_at : new Date().toISOString(),
    };
  }

  return {
    userId: verifiedOwnerId,
    videoProvider: mediaActiveProvider,
    videoModel: resolveDefaultVideoModelForProvider(mediaActiveProvider),
    ttsProvider: "kiosapi_id",
    ttsModel: PRIMARY_TTS_MODEL_ID,
    llmProvider: "sumopod",
    llmModel: deepseekModel,
    autoFallbackEnabled: false,
    primaryBackupHierarchy: "none",
    preferencesTableReady: !isMissingTableError(prefRes.error),
    persistenceSource: "media_provider_state_fallback",
    updatedAt:
      !mediaRes.error && typeof mediaRes.data?.updated_at === "string"
        ? mediaRes.data.updated_at
        : new Date().toISOString(),
  };
}

/**
 * Persists owner's independent provider & model selection.
 * - Syncs `videoProvider` to `public.media_provider_state` via `VideoProviderRouter.selectVideoProvider()`
 *   (works immediately on live Production with zero paid calls).
 * - Persists full multi-modality preferences (`videoModel`, `ttsProvider`, `ttsModel`, `llmModel`)
 *   into `public.owner_provider_preferences` when migration `000013` is applied.
 * - NEVER enables automatic fallback or primary/backup hierarchy.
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
  const nextTtsModel: KiosApiIdTtsModelId = input.ttsModel ?? current.ttsModel;
  const nextLlmModel = input.llmModel ?? current.llmModel;

  validateProviderModelPairing({
    videoProvider: nextVideoProvider,
    videoModel: nextVideoModel,
    ttsProvider: nextTtsProvider,
    ttsModel: nextTtsModel,
  });

  // 1. Always keep `media_provider_state` synchronized for VideoProviderRouter execution
  const router = createServerVideoProviderRouter();
  const routerResult = await router.selectVideoProvider(verifiedOwnerId, {
    provider: nextVideoProvider,
    ownerConfirmed: input.ownerConfirmed ?? true,
    verifyFirst: Boolean(input.verifyVideoProviderFirst),
    reason: `Owner independent selection: ${nextVideoProvider} (${nextVideoModel}) — no automatic fallback.`,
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

  // 2. Persist full multi-modality selection into `public.owner_provider_preferences` if table exists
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
        llm_provider: "sumopod",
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
      ttsProvider: nextTtsProvider,
      ttsModel: nextTtsModel,
      llmProvider: "sumopod",
      llmModel: nextLlmModel,
      autoFallbackEnabled: false,
      primaryBackupHierarchy: "none",
      preferencesTableReady,
      persistenceSource,
      updatedAt: nowIso,
    },
    videoVerificationFailure: null,
    billedCostUsd: 0,
    billedCostIdr: 0,
  };
}
