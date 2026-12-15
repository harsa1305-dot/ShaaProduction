import crypto from "node:crypto";
import type { KiosApiIdTtsModelId } from "@/lib/providers/cost-calculator";
import { ProviderError } from "@/lib/providers/errors";
import type { KiosApiComTtsAdapter, KiosApiComTtsModelId } from "@/lib/providers/kiosapi-com-tts";
import type { KiosApiIdAdapter } from "@/lib/providers/kiosapi-id";
import {
  parsePersistedProviderSnapshot,
  type ProjectProviderSnapshot,
  type TtsProviderId,
} from "@/lib/providers/owner-selection-types";
import type { AssemblyAudioPathPayload } from "@/lib/worker/types";
import type { ProductionOrchestrator } from "./orchestrator";
import type { ProductionStoragePort } from "./storage-service";
import type { CharacterReferenceSummary } from "./types";

export interface MultiProviderDialogueLineInput {
  dialogueLineId: string;
  sceneId: string;
  characterSlug: string;
  voiceId: string;
  language: "id" | "en";
  text: string;
  startOffsetSeconds: number;
  speed?: number;
}

export interface MultiProviderCostEntry {
  userId: string;
  projectId: string;
  productionRunId: string;
  category: "voice_generation" | "video_generation";
  provider: "kiosapi" | "kiosapi_id";
  modelId: string;
  compositeModelId: string;
  currency: "USD" | "IDR";
  units: number;
  unitType: "1k_chars" | "seconds";
  estimatedCost: number;
  actualCost: number;
  billingIdempotencyKey: string;
  requestId: string | null;
}

export interface MultiProviderLogEntry {
  userId: string;
  projectId: string;
  productionRunId: string;
  capability: "tts" | "video";
  provider: "kiosapi" | "kiosapi_id";
  modelId: string;
  endpoint: string;
  httpStatus: number | null;
  durationMs: number;
  success: boolean;
  requestId: string | null;
  cfRay: string | null;
  errorMessage: string | null;
}

export interface MultiProviderTtsTrackOutcome {
  dialogueLineId: string;
  provider: TtsProviderId;
  modelId: string;
  compositeModelId: string;
  storagePath: string;
  durationSeconds: number;
  currency: "USD" | "IDR";
  actualCost: number;
  deduplicated: boolean;
}

export interface SimultaneousMultiProviderRunResult {
  productionRunId: string;
  projectId: string;
  providerSnapshot: ProjectProviderSnapshot;
  ttsProviderUsed: TtsProviderId;
  ttsModelUsed: string;
  videoProviderUsed: "kiosapi" | "kiosapi_id";
  videoModelUsed: string;
  audioTracks: MultiProviderTtsTrackOutcome[];
  archivedClipCount: number;
  subtitleStoragePath: string | null;
  assemblyJobId: string;
  ffmpegAudioPaths: AssemblyAudioPathPayload[];
  separatedCosts: {
    kiosapiUsd: number;
    kiosapiIdIdr: number;
    entries: MultiProviderCostEntry[];
  };
  providerLogs: MultiProviderLogEntry[];
  autoFallbackTriggered: false;
}

export interface SimultaneousMultiProviderDeps {
  orchestrator: ProductionOrchestrator;
  storage: ProductionStoragePort;
  kiosApiComTts?: KiosApiComTtsAdapter;
  kiosApiIdTts?: Pick<KiosApiIdAdapter, "synthesizeSpeech">;
  allowPaidVoiceGeneration: boolean;
  recordCost?: (entry: MultiProviderCostEntry) => Promise<void>;
  recordLog?: (entry: MultiProviderLogEntry) => Promise<void>;
}

function computeAudioIdempotencyKey(params: {
  projectId: string;
  productionRunId: string;
  dialogueLineId: string;
  provider: TtsProviderId;
  modelId: string;
  voiceId: string;
  language: string;
  text: string;
}): string {
  return crypto
    .createHash("sha256")
    .update(
      [
        params.projectId,
        params.productionRunId,
        params.dialogueLineId,
        params.provider,
        params.modelId,
        params.voiceId,
        params.language,
        params.text.trim(),
      ].join("|")
    )
    .digest("hex")
    .slice(0, 32);
}

/**
 * Executes a complete, simultaneous multi-provider production run (Master Prompt 2.4 & Consolidated Section 3):
 *   1. Reads the immutable `providerSnapshot` locked onto the `production_run` (so global config changes
 *      while the run is active NEVER alter this run's Audio/TTS or Video provider/model).
 *   2. Synthesizes dialogue/narration via the run's selected TTS provider (`kiosapi` USD OR `kiosapi_id` IDR)
 *      with `maxAttempts = 1`, SHA-256 idempotency storage reuse, and ZERO automatic fallback.
 *   3. Dispatches, polls, and archives anime video clips via the run's selected Video provider
 *      (`kiosapi` USD OR `kiosapi_id` IDR) with ZERO automatic fallback.
 *   4. Records strictly separated `cost_records` (USD vs IDR) and `provider_logs` per provider.
 *   5. Generates `.ass` subtitles and enqueues the unified FFmpeg assembly job combining both providers' assets.
 */
export async function executeSimultaneousMultiProviderRun(
  ownerId: string,
  params: {
    productionRunId: string;
    characterRegistry: CharacterReferenceSummary[];
    dialogueLines: MultiProviderDialogueLineInput[];
  },
  deps: SimultaneousMultiProviderDeps
): Promise<SimultaneousMultiProviderRunResult> {
  if (!deps.allowPaidVoiceGeneration && params.dialogueLines.length > 0) {
    throw new ProviderError({
      provider: "supabase",
      code: "UNSUPPORTED_CAPABILITY",
      retryable: false,
      message:
        "Paid voice generation is disabled (PAID_VOICE_GENERATION_ENABLED=false). Explicit owner approval is required.",
    });
  }

  // Inspect run's immutable providerSnapshot (locked at createPlannedRun)
  const storeAccess = (
    deps.orchestrator as unknown as {
      store: {
        getRunById: (
          uid: string,
          rid: string
        ) => Promise<{
          id: string;
          projectId: string;
          status: string;
          diagnostics?: Record<string, unknown>;
        } | null>;
      };
    }
  ).store;

  const run = await storeAccess.getRunById(ownerId, params.productionRunId);
  if (!run) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Production run '${params.productionRunId}' not found for verified owner.`,
    });
  }

  if (run.status === "completed") {
    throw new ProviderError({
      provider: "supabase",
      code: "UNSUPPORTED_CAPABILITY",
      retryable: false,
      message:
        "Completed Run Protection: completed production run is immutable and cannot be re-executed.",
    });
  }

  const snapshot = parsePersistedProviderSnapshot(run.diagnostics?.providerSnapshot);
  if (!snapshot) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: `Production run '${run.id}' does not carry an immutable providerSnapshot.`,
    });
  }

  const costEntries: MultiProviderCostEntry[] = [];
  const providerLogs: MultiProviderLogEntry[] = [];
  const audioTracks: MultiProviderTtsTrackOutcome[] = [];
  const ffmpegAudioPaths: AssemblyAudioPathPayload[] = [];

  const emitCost = async (entry: MultiProviderCostEntry) => {
    costEntries.push(entry);
    if (deps.recordCost) await deps.recordCost(entry);
  };

  const emitLog = async (entry: MultiProviderLogEntry) => {
    providerLogs.push(entry);
    if (deps.recordLog) await deps.recordLog(entry);
  };

  // ==========================================================================
  // STAGE 1: INDEPENDENT AUDIO / TTS PROVIDER EXECUTION (ZERO AUTO-FALLBACK)
  // ==========================================================================
  for (const line of params.dialogueLines) {
    const idemHash = computeAudioIdempotencyKey({
      projectId: run.projectId,
      productionRunId: run.id,
      dialogueLineId: line.dialogueLineId,
      provider: snapshot.ttsProvider,
      modelId: snapshot.ttsModel,
      voiceId: line.voiceId,
      language: line.language,
      text: line.text,
    });
    const storagePath = `${ownerId}/runs/${run.id}/audio/${line.dialogueLineId}-${idemHash}.mp3`;

    const alreadyUploaded = await deps.storage.exists({
      ownerId,
      bucket: "audio",
      path: storagePath,
    });

    if (alreadyUploaded) {
      audioTracks.push({
        dialogueLineId: line.dialogueLineId,
        provider: snapshot.ttsProvider,
        modelId: snapshot.ttsModel,
        compositeModelId: snapshot.ttsCompositeId,
        storagePath,
        durationSeconds: 3,
        currency: snapshot.ttsProvider === "kiosapi" ? "USD" : "IDR",
        actualCost: 0,
        deduplicated: true,
      });
      ffmpegAudioPaths.push({
        kind: "voice",
        bucket: "audio",
        path: storagePath,
        startOffsetSeconds: line.startOffsetSeconds,
        volume: 1,
      });
      continue;
    }

    if (snapshot.ttsProvider === "kiosapi") {
      if (!deps.kiosApiComTts) {
        throw new ProviderError({
          provider: "kiosapi",
          code: "CONFIG_ERROR",
          retryable: false,
          modelId: snapshot.ttsModel,
          message: `KiosAPI.com TTS adapter is not configured for '${snapshot.ttsCompositeId}'. Automatic fallback to Kiosapi.id is strictly disabled.`,
        });
      }

      try {
        const res = await deps.kiosApiComTts.synthesizeSpeech({
          model: snapshot.ttsModel as KiosApiComTtsModelId,
          input: line.text,
          voice: line.voiceId,
          language: line.language,
          speed: line.speed ?? 1.0,
          responseFormat: "mp3",
        });

        await deps.storage.upload({
          ownerId,
          bucket: "audio",
          path: storagePath,
          bytes: res.bytes,
          contentType: res.contentType,
          upsert: false,
        });

        const actualUsd = res.actualCostUsd ?? res.estimatedCostUsd;
        await emitLog({
          userId: ownerId,
          projectId: run.projectId,
          productionRunId: run.id,
          capability: "tts",
          provider: "kiosapi",
          modelId: snapshot.ttsModel,
          endpoint: "https://kiosapi.com/v1/audio/speech",
          httpStatus: 200,
          durationMs: res.durationMs,
          success: true,
          requestId: res.requestId,
          cfRay: res.cfRay,
          errorMessage: null,
        });

        await emitCost({
          userId: ownerId,
          projectId: run.projectId,
          productionRunId: run.id,
          category: "voice_generation",
          provider: "kiosapi",
          modelId: snapshot.ttsModel,
          compositeModelId: snapshot.ttsCompositeId,
          currency: "USD",
          units: Math.round((res.inputChars / 1000) * 10_000) / 10_000,
          unitType: "1k_chars",
          estimatedCost: res.estimatedCostUsd,
          actualCost: actualUsd,
          billingIdempotencyKey: `tts:${run.id}:${idemHash}`,
          requestId: res.requestId,
        });

        audioTracks.push({
          dialogueLineId: line.dialogueLineId,
          provider: "kiosapi",
          modelId: snapshot.ttsModel,
          compositeModelId: snapshot.ttsCompositeId,
          storagePath,
          durationSeconds: res.durationSeconds,
          currency: "USD",
          actualCost: actualUsd,
          deduplicated: false,
        });
      } catch (err) {
        const pErr =
          err instanceof ProviderError
            ? err
            : new ProviderError({
                provider: "kiosapi",
                code: "UNKNOWN_ERROR",
                retryable: false,
                message: err instanceof Error ? err.message : "KiosAPI.com TTS failed",
              });
        await emitLog({
          userId: ownerId,
          projectId: run.projectId,
          productionRunId: run.id,
          capability: "tts",
          provider: "kiosapi",
          modelId: snapshot.ttsModel,
          endpoint: "https://kiosapi.com/v1/audio/speech",
          httpStatus: pErr.httpStatus ?? null,
          durationMs: pErr.durationMs ?? 0,
          success: false,
          requestId: pErr.requestId ?? null,
          cfRay: pErr.cfRay ?? null,
          errorMessage: pErr.message,
        });
        // ZERO automatic fallback to Kiosapi.id!
        throw pErr;
      }
    } else {
      if (!deps.kiosApiIdTts) {
        throw new ProviderError({
          provider: "kiosapi_id",
          code: "CONFIG_ERROR",
          retryable: false,
          modelId: snapshot.ttsModel,
          message: `Kiosapi.id TTS adapter is not configured for '${snapshot.ttsCompositeId}'. Automatic fallback to KiosAPI.com is strictly disabled.`,
        });
      }

      try {
        const res = await deps.kiosApiIdTts.synthesizeSpeech(
          {
            model: snapshot.ttsModel as KiosApiIdTtsModelId,
            input: line.text,
            voice: line.voiceId,
            language: line.language,
            speed: line.speed ?? 1.0,
            responseFormat: "mp3",
          },
          { retry: { maxAttempts: 1 } }
        );

        await deps.storage.upload({
          ownerId,
          bucket: "audio",
          path: storagePath,
          bytes: res.bytes,
          contentType: res.contentType,
          upsert: false,
        });

        const actualIdr = res.actualCostIdr ?? res.estimatedCostIdr;
        await emitLog({
          userId: ownerId,
          projectId: run.projectId,
          productionRunId: run.id,
          capability: "tts",
          provider: "kiosapi_id",
          modelId: snapshot.ttsModel,
          endpoint: "https://api.kiosapi.id/v1/audio/speech",
          httpStatus: 200,
          durationMs: res.durationMs,
          success: true,
          requestId: res.requestId ?? null,
          cfRay: res.cfRay ?? null,
          errorMessage: null,
        });

        await emitCost({
          userId: ownerId,
          projectId: run.projectId,
          productionRunId: run.id,
          category: "voice_generation",
          provider: "kiosapi_id",
          modelId: snapshot.ttsModel,
          compositeModelId: snapshot.ttsCompositeId,
          currency: "IDR",
          units: Math.round((res.inputChars / 1000) * 10_000) / 10_000,
          unitType: "1k_chars",
          estimatedCost: res.estimatedCostIdr,
          actualCost: actualIdr,
          billingIdempotencyKey: `tts:${run.id}:${idemHash}`,
          requestId: res.requestId ?? null,
        });

        audioTracks.push({
          dialogueLineId: line.dialogueLineId,
          provider: "kiosapi_id",
          modelId: snapshot.ttsModel,
          compositeModelId: snapshot.ttsCompositeId,
          storagePath,
          durationSeconds: 3,
          currency: "IDR",
          actualCost: actualIdr,
          deduplicated: false,
        });
      } catch (err) {
        const pErr =
          err instanceof ProviderError
            ? err
            : new ProviderError({
                provider: "kiosapi_id",
                code: "UNKNOWN_ERROR",
                retryable: false,
                message: err instanceof Error ? err.message : "Kiosapi.id TTS failed",
              });
        await emitLog({
          userId: ownerId,
          projectId: run.projectId,
          productionRunId: run.id,
          capability: "tts",
          provider: "kiosapi_id",
          modelId: snapshot.ttsModel,
          endpoint: "https://api.kiosapi.id/v1/audio/speech",
          httpStatus: pErr.httpStatus ?? null,
          durationMs: pErr.durationMs ?? 0,
          success: false,
          requestId: pErr.requestId ?? null,
          cfRay: pErr.cfRay ?? null,
          errorMessage: pErr.message,
        });
        // ZERO automatic fallback to KiosAPI.com!
        throw pErr;
      }
    }

    ffmpegAudioPaths.push({
      kind: "voice",
      bucket: "audio",
      path: storagePath,
      startOffsetSeconds: line.startOffsetSeconds,
      volume: 1,
    });
  }

  // ==========================================================================
  // STAGE 2: INDEPENDENT VIDEO PROVIDER EXECUTION (BOUND TO SNAPSHOT)
  // ==========================================================================
  const dispatched = await deps.orchestrator.dispatchClips(ownerId, run.id, {
    characterRegistry: params.characterRegistry,
  });

  const failedClip = dispatched.outcomes.find((o) => o.action === "failed");
  if (failedClip) {
    throw new ProviderError({
      provider: snapshot.videoProvider,
      code: "UPSTREAM_UNAVAILABLE",
      retryable: false,
      modelId: snapshot.videoModel,
      message: `Video clip #${failedClip.clipOrder} failed on '${snapshot.videoCompositeId}' (${failedClip.errorMessage ?? "error"}). Automatic provider switching is disabled.`,
    });
  }

  const clipListAccess = (
    deps.orchestrator as unknown as {
      store: {
        listClipsForRun: (
          uid: string,
          rid: string
        ) => Promise<
          Array<{
            id: string;
            durationSeconds: number;
            estimatedCostUsd: number;
            estimatedCostIdr: number;
            actualCostUsd: number | null;
            actualCostIdr: number | null;
          }>
        >;
      };
    }
  ).store;

  const clipsBeforePoll = await clipListAccess.listClipsForRun(ownerId, run.id);
  let archivedClipCount = 0;

  for (const c of clipsBeforePoll) {
    const polled = await deps.orchestrator.pollAndArchiveClip(ownerId, run.id, c.id);
    if (polled.clip.status === "completed") {
      archivedClipCount += 1;
      const isUsd = snapshot.videoProvider === "kiosapi";
      await emitLog({
        userId: ownerId,
        projectId: run.projectId,
        productionRunId: run.id,
        capability: "video",
        provider: snapshot.videoProvider,
        modelId: snapshot.videoModel,
        endpoint: isUsd
          ? "https://kiosapi.com/v1/videos"
          : "https://api.kiosapi.id/v1/videos/generations",
        httpStatus: 200,
        durationMs: 0,
        success: true,
        requestId: polled.clip.videoProviderJobId,
        cfRay: null,
        errorMessage: null,
      });
      await emitCost({
        userId: ownerId,
        projectId: run.projectId,
        productionRunId: run.id,
        category: "video_generation",
        provider: snapshot.videoProvider,
        modelId: snapshot.videoModel,
        compositeModelId: snapshot.videoCompositeId,
        currency: isUsd ? "USD" : "IDR",
        units: c.durationSeconds,
        unitType: "seconds",
        estimatedCost: isUsd ? c.estimatedCostUsd : c.estimatedCostIdr,
        actualCost: isUsd
          ? polled.clip.actualCostUsd ?? c.estimatedCostUsd
          : polled.clip.actualCostIdr ?? c.estimatedCostIdr,
        billingIdempotencyKey: `video:${run.id}:${c.id}`,
        requestId: polled.clip.videoProviderJobId,
      });
    }
  }

  // ==========================================================================
  // STAGE 3: UNIFIED FFMPEG ASSEMBLY ENQUEUE (SUBTITLES OFF BY DEFAULT)
  // ==========================================================================
  const assembly = await deps.orchestrator.prepareSubtitlesAndEnqueueAssembly(
    ownerId,
    run.id,
    {
      audioPaths: ffmpegAudioPaths,
      includeSubtitles: false,
    }
  );

  let kiosapiUsd = 0;
  let kiosapiIdIdr = 0;
  for (const c of costEntries) {
    if (c.currency === "USD") {
      kiosapiUsd = Math.round((kiosapiUsd + c.actualCost) * 1_000_000) / 1_000_000;
    } else {
      kiosapiIdIdr = Math.round((kiosapiIdIdr + c.actualCost) * 100) / 100;
    }
  }

  return {
    productionRunId: run.id,
    projectId: run.projectId,
    providerSnapshot: snapshot,
    ttsProviderUsed: snapshot.ttsProvider,
    ttsModelUsed: snapshot.ttsModel,
    videoProviderUsed: snapshot.videoProvider,
    videoModelUsed: snapshot.videoModel,
    audioTracks,
    archivedClipCount,
    subtitleStoragePath: assembly.subtitleStoragePath,
    assemblyJobId: assembly.assemblyJob.id,
    ffmpegAudioPaths,
    separatedCosts: {
      kiosapiUsd,
      kiosapiIdIdr,
      entries: costEntries,
    },
    providerLogs,
    autoFallbackTriggered: false,
  };
}
