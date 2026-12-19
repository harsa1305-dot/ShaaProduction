import { z } from "zod";
import type { VideoProviderId } from "@/lib/video/types";
import {
  formatCompositeModelId,
  validateCapabilitySelectionIdentity,
  type ModelVerificationStatus,
} from "./capability-registry";

export type TtsProviderId = "kiosapi" | "kiosapi_id";
export type VoiceCloningProviderId = "kiosapi" | "kiosapi_id";
export type ImageProviderId = "kiosapi" | "kiosapi_id";
export type LlmProviderId = "sumopod" | "kiosapi" | "kiosapi_id";

export interface ProjectProviderSnapshot {
  videoProvider: VideoProviderId;
  videoModel: string;
  videoCompositeId: string;
  ttsProvider: TtsProviderId;
  ttsModel: string;
  ttsCompositeId: string;
  voiceCloningProvider: VoiceCloningProviderId | null;
  voiceCloningModel: string | null;
  imageProvider: ImageProviderId | null;
  imageModel: string | null;
  llmProvider: LlmProviderId;
  llmModel: string;
  autoFallbackEnabled: false;
  primaryBackupHierarchy: "none";
  snapshottedAt: string;
}

export interface OwnerProviderSelectionRecord extends ProjectProviderSnapshot {
  userId: string;
  videoVerificationStatus: ModelVerificationStatus;
  videoExecutableNow: boolean;
  ttsVerificationStatus: ModelVerificationStatus;
  ttsExecutableNow: boolean;
  voiceCloningVerificationStatus: ModelVerificationStatus | null;
  voiceCloningExecutableNow: false;
  preferencesTableReady: boolean;
  persistenceSource: "owner_provider_preferences" | "media_provider_state_fallback";
  updatedAt: string;
}

export const updateOwnerProviderSelectionSchema = z
  .object({
    videoProvider: z.enum(["kiosapi", "kiosapi_id"]).optional(),
    videoModel: z.string().trim().min(1).max(120).optional(),
    ttsProvider: z.enum(["kiosapi", "kiosapi_id"]).optional(),
    ttsModel: z.string().trim().min(1).max(120).optional(),
    voiceCloningProvider: z.enum(["kiosapi", "kiosapi_id"]).nullable().optional(),
    voiceCloningModel: z.string().trim().min(1).max(120).nullable().optional(),
    imageProvider: z.enum(["kiosapi", "kiosapi_id"]).nullable().optional(),
    imageModel: z.string().trim().min(1).max(120).nullable().optional(),
    llmProvider: z.enum(["sumopod", "kiosapi", "kiosapi_id"]).optional(),
    llmModel: z.string().trim().min(1).max(120).optional(),
    projectId: z.string().uuid().nullable().optional(),
    productionRunId: z.string().uuid().nullable().optional(),
    verifyVideoProviderFirst: z.boolean().optional().default(false),
    ownerConfirmed: z.boolean().optional().default(true),
  })
  .strict()
  .superRefine((val, ctx) => {
    const vcProviderExplicitNull = val.voiceCloningProvider === null;
    const vcModelExplicitNull = val.voiceCloningModel === null;
    const vcProviderSet = typeof val.voiceCloningProvider === "string";
    const vcModelSet = typeof val.voiceCloningModel === "string";
    if ((vcProviderExplicitNull && vcModelSet) || (vcProviderSet && vcModelExplicitNull)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["voiceCloningProvider"],
        message:
          "voiceCloningProvider and voiceCloningModel must either both be null or both be populated.",
      });
    }

    const imgProviderExplicitNull = val.imageProvider === null;
    const imgModelExplicitNull = val.imageModel === null;
    const imgProviderSet = typeof val.imageProvider === "string";
    const imgModelSet = typeof val.imageModel === "string";
    if ((imgProviderExplicitNull && imgModelSet) || (imgProviderSet && imgModelExplicitNull)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["imageProvider"],
        message:
          "imageProvider and imageModel must either both be null or both be populated.",
      });
    }
  });

export type UpdateOwnerProviderSelectionInput = z.infer<
  typeof updateOwnerProviderSelectionSchema
>;

export function resolveDefaultVideoModelForProvider(provider: VideoProviderId): string {
  return provider === "kiosapi_id" ? "minimax/h3" : "MiniMax-H3";
}

export function resolveDefaultTtsModelForProvider(provider: TtsProviderId): string {
  return provider === "kiosapi" ? "grok-tts" : "xai/grok-tts";
}

export function buildClientSafeDefaultSelection(
  userId: string,
  videoProvider: VideoProviderId = "kiosapi",
  ttsProvider: TtsProviderId = "kiosapi_id",
  llmModel = "deepseek-v4-flash",
  nowIso = ""
): OwnerProviderSelectionRecord {
  const videoModel = resolveDefaultVideoModelForProvider(videoProvider);
  const ttsModel = resolveDefaultTtsModelForProvider(ttsProvider);
  return {
    userId,
    videoProvider,
    videoModel,
    videoCompositeId: formatCompositeModelId(videoProvider, videoModel),
    videoVerificationStatus: videoProvider === "kiosapi" ? "verified" : "partially_verified",
    videoExecutableNow: videoProvider === "kiosapi",
    ttsProvider,
    ttsModel,
    ttsCompositeId: formatCompositeModelId(ttsProvider, ttsModel),
    ttsVerificationStatus: ttsProvider === "kiosapi_id" ? "verified" : "documentation_pending",
    ttsExecutableNow: ttsProvider === "kiosapi_id",
    voiceCloningProvider: "kiosapi",
    voiceCloningModel: "voice-clone-tts",
    voiceCloningVerificationStatus: "documentation_pending",
    voiceCloningExecutableNow: false,
    imageProvider: null,
    imageModel: null,
    llmProvider: "sumopod",
    llmModel,
    autoFallbackEnabled: false,
    primaryBackupHierarchy: "none",
    preferencesTableReady: false,
    persistenceSource: "media_provider_state_fallback",
    snapshottedAt: nowIso,
    updatedAt: nowIso,
  };
}

export function toImmutableProjectProviderSnapshot(
  selection: Pick<
    ProjectProviderSnapshot,
    | "videoProvider"
    | "videoModel"
    | "ttsProvider"
    | "ttsModel"
    | "voiceCloningProvider"
    | "voiceCloningModel"
    | "imageProvider"
    | "imageModel"
    | "llmProvider"
    | "llmModel"
  >,
  snapshottedAt = new Date().toISOString()
): ProjectProviderSnapshot {
  return {
    videoProvider: selection.videoProvider,
    videoModel: selection.videoModel,
    videoCompositeId: formatCompositeModelId(
      selection.videoProvider,
      selection.videoModel
    ),
    ttsProvider: selection.ttsProvider,
    ttsModel: selection.ttsModel,
    ttsCompositeId: formatCompositeModelId(selection.ttsProvider, selection.ttsModel),
    voiceCloningProvider: selection.voiceCloningProvider,
    voiceCloningModel: selection.voiceCloningModel,
    imageProvider: selection.imageProvider,
    imageModel: selection.imageModel,
    llmProvider: selection.llmProvider,
    llmModel: selection.llmModel,
    autoFallbackEnabled: false,
    primaryBackupHierarchy: "none",
    snapshottedAt,
  };
}

export function parsePersistedProviderSnapshot(
  raw: unknown
): ProjectProviderSnapshot | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const videoProvider: VideoProviderId | null =
    obj.videoProvider === "kiosapi" || obj.videoProvider === "kiosapi_id"
      ? obj.videoProvider
      : null;
  const ttsProvider: TtsProviderId | null =
    obj.ttsProvider === "kiosapi" || obj.ttsProvider === "kiosapi_id"
      ? obj.ttsProvider
      : null;
  if (!videoProvider || !ttsProvider) return null;

  const videoModel =
    typeof obj.videoModel === "string" && obj.videoModel.trim()
      ? obj.videoModel.trim()
      : resolveDefaultVideoModelForProvider(videoProvider);
  const ttsModel =
    typeof obj.ttsModel === "string" && obj.ttsModel.trim()
      ? obj.ttsModel.trim()
      : resolveDefaultTtsModelForProvider(ttsProvider);

  try {
    validateCapabilitySelectionIdentity({
      capability: "video",
      provider: videoProvider,
      modelId: videoModel,
    });
    validateCapabilitySelectionIdentity({
      capability: "tts",
      provider: ttsProvider,
      modelId: ttsModel,
    });
  } catch {
    return null;
  }

  const rawVcProvider = obj.voiceCloningProvider;
  const rawVcModel = obj.voiceCloningModel;
  const hasVcProvider = rawVcProvider !== null && rawVcProvider !== undefined;
  const hasVcModel =
    typeof rawVcModel === "string" && rawVcModel.trim().length > 0;
  if (hasVcProvider !== hasVcModel) {
    return null;
  }
  const voiceCloningProvider: VoiceCloningProviderId | null =
    rawVcProvider === "kiosapi" || rawVcProvider === "kiosapi_id"
      ? rawVcProvider
      : null;
  const voiceCloningModel =
    voiceCloningProvider && typeof rawVcModel === "string" && rawVcModel.trim()
      ? rawVcModel.trim()
      : null;
  if (hasVcProvider && (!voiceCloningProvider || !voiceCloningModel)) {
    return null;
  }

  const rawImgProvider = obj.imageProvider;
  const rawImgModel = obj.imageModel;
  const hasImgProvider = rawImgProvider !== null && rawImgProvider !== undefined;
  const hasImgModel =
    typeof rawImgModel === "string" && rawImgModel.trim().length > 0;
  if (hasImgProvider !== hasImgModel) {
    return null;
  }
  const imageProvider: ImageProviderId | null =
    rawImgProvider === "kiosapi" || rawImgProvider === "kiosapi_id"
      ? rawImgProvider
      : null;
  const imageModel =
    imageProvider && typeof rawImgModel === "string" && rawImgModel.trim()
      ? rawImgModel.trim()
      : null;
  if (hasImgProvider && (!imageProvider || !imageModel)) {
    return null;
  }

  const llmProvider: LlmProviderId =
    obj.llmProvider === "kiosapi" || obj.llmProvider === "kiosapi_id"
      ? obj.llmProvider
      : "sumopod";
  const llmModel =
    typeof obj.llmModel === "string" && obj.llmModel.trim()
      ? obj.llmModel.trim()
      : "deepseek-v4-flash";

  try {
    if (voiceCloningProvider && voiceCloningModel) {
      validateCapabilitySelectionIdentity({
        capability: "voice_cloning",
        provider: voiceCloningProvider,
        modelId: voiceCloningModel,
      });
    }
    if (imageProvider && imageModel) {
      validateCapabilitySelectionIdentity({
        capability: "image",
        provider: imageProvider,
        modelId: imageModel,
      });
    }
    validateCapabilitySelectionIdentity({
      capability: "llm",
      provider: llmProvider,
      modelId: llmModel,
    });
  } catch {
    return null;
  }

  return toImmutableProjectProviderSnapshot(
    {
      videoProvider,
      videoModel,
      ttsProvider,
      ttsModel,
      voiceCloningProvider,
      voiceCloningModel,
      imageProvider,
      imageModel,
      llmProvider,
      llmModel,
    },
    typeof obj.snapshottedAt === "string" ? obj.snapshottedAt : new Date().toISOString()
  );
}
