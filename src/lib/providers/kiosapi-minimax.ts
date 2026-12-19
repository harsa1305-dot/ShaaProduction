import { z } from "zod";
import { getMiniMaxConfig, PROVIDER_ENDPOINTS } from "@/lib/env";
import {
  calculateKiosApiImageCostUsd,
  calculateMiniMaxClipCostUsd,
  type MiniMaxNativeResolution,
} from "./cost-calculator";
import { mapHttpErrorToProviderError, ProviderError } from "./errors";
import { executeWithRetry, type RetryPolicyOptions } from "./retry";
import { AI_SOCKET_TIMEOUT_MS } from "./timeout-policy";

export type KiosApiAspectRatio =
  | "16:9"
  | "9:16"
  | "1:1"
  | "4:3"
  | "3:4"
  | "3:2"
  | "2:3"
  | "21:9";

export type KiosApiVideoStatus = "queued" | "in_progress" | "completed" | "failed";

/**
 * Strict schema enforcing verified official KiosAPI `/v1/videos` rules for `MiniMax-H3`:
 * - duration (`seconds`): 4..15 seconds
 * - native resolution: `480P` | `768P` | `2K`
 * - mutual exclusion: NEVER mix `input_reference` (first frame) and `images` (reference media)
 * - max 9 reference images
 * - reference video (`video_url`/`videos`) is NOT supported on MiniMax-H3 via KiosAPI
 */
export const miniMaxVideoRequestSchema = z
  .object({
    prompt: z.string().trim().min(5, "Video prompt must be at least 5 characters").max(7000),
    model: z.string().trim().min(1).optional(),
    seconds: z.number().int().min(4, "MiniMax-H3 duration must be between 4 and 15 seconds").max(15).default(5),
    resolution: z.enum(["480P", "768P", "2K"]).default("2K"),
    aspectRatio: z
      .enum(["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "21:9"])
      .default("16:9"),
    /** First-frame Image-to-Video URL (cannot be combined with `images`). */
    inputReference: z.string().url().optional(),
    /** Up to 9 visual reference image URLs for Character Identity Lock (cannot be combined with `inputReference`). */
    images: z.array(z.string().url()).max(9, "MiniMax-H3 supports up to 9 reference images").optional(),
    /** Native stereo audiovisual generation (dialogue + SFX + BGM). Defaults to true per studio Audio Strategy. */
    generateAudio: z.boolean().default(true),
    /** Unsupported on MiniMax-H3 via KiosAPI — explicitly rejected if provided. */
    videoUrl: z.string().optional(),
    videos: z.array(z.string()).optional(),
  })
  .superRefine((val, ctx) => {
    const hasFirstFrame = Boolean(val.inputReference);
    const hasRefImages = Boolean(val.images && val.images.length > 0);

    if (hasFirstFrame && hasRefImages) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["images"],
        message:
          "KiosAPI rule violation: do not mix `input_reference` (first frame) with `images` (reference images) in the same request.",
      });
    }

    if (val.videoUrl || (val.videos && val.videos.length > 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["videoUrl"],
        message:
          "KiosAPI MiniMax-H3 does not support reference video inputs (`video_url` / `videos`). Use `images` or `input_reference` instead.",
      });
    }
  });

export type CreateMiniMaxVideoInput = z.input<typeof miniMaxVideoRequestSchema>;

export interface KiosApiVideoTask {
  id: string;
  object: "video";
  model: string;
  status: KiosApiVideoStatus;
  progress: number;
  createdAt: number;
  completedAt: number | null;
  errorMessage: string | null;
  /** Per official KiosAPI billing docs, reserved quota is automatically refunded when status === "failed". */
  quotaRefunded: boolean;
}

export interface CreateMiniMaxVideoResult {
  task: KiosApiVideoTask;
  reservedCostUsd: number;
  nativeResolution: MiniMaxNativeResolution;
  seconds: number;
  inputMode: "text" | "input_reference" | "images";
  durationMs: number;
}

export interface DownloadedVideoResult {
  taskId: string;
  contentType: string;
  contentLength: number;
  bytes: Uint8Array;
  durationMs: number;
}

export const kiosApiImageRequestSchema = z.object({
  prompt: z.string().trim().min(5).max(4000),
  /** Defaults to gpt-image-2 ($0.008/image in KiosAPI Image / auto group). */
  model: z.string().trim().min(1).default("gpt-image-2"),
  n: z.number().int().min(1).max(4).default(1),
  size: z.enum(["1024x1024", "1536x1024", "1024x1536"]).default("1024x1024"),
  quality: z.enum(["low", "medium", "high", "auto"]).default("high"),
  responseFormat: z.enum(["b64_json", "url"]).default("b64_json"),
  outputFormat: z.enum(["png", "webp", "jpeg"]).optional(),
});

export type GenerateKiosApiImageInput = z.input<typeof kiosApiImageRequestSchema>;

export interface GeneratedImageItem {
  b64Json?: string;
  url?: string;
}

export interface GenerateKiosApiImageResult {
  model: string;
  created: number;
  images: GeneratedImageItem[];
  estimatedCostUsd: number;
  durationMs: number;
}

export interface KiosApiVerificationResult {
  ok: boolean;
  provider: "kiosapi";
  baseUrl: string;
  configuredModel: string;
  configuredModelFound: boolean;
  totalModelsAvailable: number;
  availableVideoModels: string[];
  availableImageModels: string[];
  autoGroupImageCapable: boolean;
  tokenGroupHint: string | null;
  durationMs: number;
  error?: {
    code: string;
    message: string;
    httpStatus: number | null;
  };
}

export interface KiosApiClientOptions {
  apiKey?: string;
  model?: string;
  fetchImpl?: typeof fetch;
}

interface RawVideoTaskResponse {
  id?: string;
  object?: string;
  model?: string;
  status?: string;
  progress?: number;
  created_at?: number;
  completed_at?: number;
  error?: { message?: string } | string;
}

interface RawModelsListResponse {
  data?: Array<{ id?: string; owned_by?: string }>;
}

interface RawImageResponse {
  created?: number;
  data?: Array<{ b64_json?: string; url?: string }>;
}

function normalizeVideoTask(raw: RawVideoTaskResponse, fallbackModel: string): KiosApiVideoTask {
  const status: KiosApiVideoStatus =
    raw.status === "queued" ||
    raw.status === "in_progress" ||
    raw.status === "completed" ||
    raw.status === "failed"
      ? raw.status
      : "queued";

  const errorMessage =
    typeof raw.error === "string"
      ? raw.error
      : raw.error && typeof raw.error === "object"
        ? raw.error.message ?? null
        : null;

  return {
    id: raw.id ?? "",
    object: "video",
    model: raw.model ?? fallbackModel,
    status,
    progress: typeof raw.progress === "number" ? Math.max(0, Math.min(100, raw.progress)) : 0,
    createdAt: raw.created_at ?? Math.floor(Date.now() / 1000),
    completedAt: raw.completed_at ?? null,
    errorMessage,
    quotaRefunded: status === "failed",
  };
}

export class KiosApiMiniMaxAdapter {
  private readonly apiKey: string;
  private readonly defaultModel: string;
  private readonly fetchImpl: typeof fetch;
  public readonly baseUrl = PROVIDER_ENDPOINTS.kiosapi.baseUrl;

  constructor(options: KiosApiClientOptions = {}) {
    const envCfg = getMiniMaxConfig();
    const apiKey = (options.apiKey ?? envCfg?.apiKey ?? "").trim();
    const model = (options.model ?? envCfg?.model ?? "MiniMax-H3").trim();

    if (!apiKey) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "CONFIG_ERROR",
        retryable: false,
        message: "MINIMAX_API_KEY is not configured in environment variables.",
      });
    }

    this.apiKey = apiKey;
    this.defaultModel = model || "MiniMax-H3";
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /**
   * Builds and strictly validates a KiosAPI `/v1/videos` payload without making any network call.
   * Useful for pre-flight validation and deterministic unit testing.
   */
  buildVideoRequestPayload(input: CreateMiniMaxVideoInput): {
    payload: Record<string, unknown>;
    model: string;
    seconds: number;
    resolution: MiniMaxNativeResolution;
    inputMode: "text" | "input_reference" | "images";
    reservedCostUsd: number;
  } {
    const parsed = miniMaxVideoRequestSchema.safeParse(input);
    if (!parsed.success) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "VALIDATION_ERROR",
        retryable: false,
        endpoint: PROVIDER_ENDPOINTS.kiosapi.videos,
        modelId: input.model ?? this.defaultModel,
        message: parsed.error.issues
          .map((i) => `${i.path.join(".") || "payload"}: ${i.message}`)
          .join("; "),
      });
    }

    const v = parsed.data;
    const model = v.model ?? this.defaultModel;
    const payload: Record<string, unknown> = {
      model,
      prompt: v.prompt,
      seconds: v.seconds,
      resolution: v.resolution,
      aspect_ratio: v.aspectRatio,
      generate_audio: v.generateAudio,
    };

    let inputMode: "text" | "input_reference" | "images" = "text";
    if (v.inputReference) {
      payload.input_reference = v.inputReference;
      inputMode = "input_reference";
    } else if (v.images && v.images.length > 0) {
      payload.images = v.images;
      inputMode = "images";
    }

    return {
      payload,
      model,
      seconds: v.seconds,
      resolution: v.resolution,
      inputMode,
      reservedCostUsd: calculateMiniMaxClipCostUsd(v.seconds, v.resolution),
    };
  }

  /**
   * Non-billed connectivity & Token Group capability verification (`GET /v1/models`).
   * Verifies `MiniMax-H3` availability (Video group) and Image models availability (`auto` group).
   * Costs $0.00.
   */
  async verifyConnection(timeoutMs = 15_000): Promise<KiosApiVerificationResult> {
    const started = Date.now();
    const endpoint = PROVIDER_ENDPOINTS.kiosapi.models;

    try {
      const response = await this.fetchImpl(endpoint, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      const bodyText = await response.text();
      const durationMs = Date.now() - started;

      if (!response.ok) {
        const mapped = mapHttpErrorToProviderError({
          provider: "kiosapi",
          status: response.status,
          bodyText,
          endpoint,
          modelId: this.defaultModel,
          retryAfterHeader: response.headers.get("retry-after"),
        });
        return {
          ok: false,
          provider: "kiosapi",
          baseUrl: this.baseUrl,
          configuredModel: this.defaultModel,
          configuredModelFound: false,
          totalModelsAvailable: 0,
          availableVideoModels: [],
          availableImageModels: [],
          autoGroupImageCapable: false,
          tokenGroupHint: null,
          durationMs,
          error: {
            code: mapped.code,
            message: mapped.message,
            httpStatus: mapped.httpStatus ?? null,
          },
        };
      }

      const parsed = JSON.parse(bodyText) as RawModelsListResponse;
      const ids = (parsed.data ?? [])
        .map((entry) => entry.id)
        .filter((id): id is string => typeof id === "string" && id.length > 0);

      const availableVideoModels = ids
        .filter((id) => /minimax-h3|wan3|seedance|grok-imagine-video/i.test(id))
        .sort((a, b) => a.localeCompare(b));

      const availableImageModels = ids
        .filter((id) => /gpt-image|seedream|flash-image|pro-image|grok-imagine-image/i.test(id))
        .sort((a, b) => a.localeCompare(b));

      const configuredModelFound = ids.includes(this.defaultModel);

      let tokenGroupHint: string | null = null;
      if (ids.length === 0) {
        tokenGroupHint =
          "KiosAPI returned 0 models for this API key. In KiosAPI Dashboard (Console → Tokens), create a token specifically in the `Video` group (the `default` group has 0 models and `auto` excludes `Video`).";
      } else if (!configuredModelFound) {
        tokenGroupHint = `Model '${this.defaultModel}' is not enabled on this KiosAPI token's group. Create MINIMAX_API_KEY in the KiosAPI \`Video\` group.`;
      }

      return {
        ok: true,
        provider: "kiosapi",
        baseUrl: this.baseUrl,
        configuredModel: this.defaultModel,
        configuredModelFound,
        totalModelsAvailable: ids.length,
        availableVideoModels,
        availableImageModels,
        autoGroupImageCapable: availableImageModels.length > 0,
        tokenGroupHint,
        durationMs,
      };
    } catch (err) {
      const durationMs = Date.now() - started;
      const isTimeout = err instanceof Error && err.name === "TimeoutError";
      const mapped = new ProviderError({
        provider: "kiosapi",
        code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
        endpoint,
        modelId: this.defaultModel,
        message:
          err instanceof Error
            ? `KiosAPI connection check failed: ${err.message}`
            : "KiosAPI connection check failed due to a network error.",
        cause: err,
      });

      return {
        ok: false,
        provider: "kiosapi",
        baseUrl: this.baseUrl,
        configuredModel: this.defaultModel,
        configuredModelFound: false,
        totalModelsAvailable: 0,
        availableVideoModels: [],
        availableImageModels: [],
        autoGroupImageCapable: false,
        tokenGroupHint: null,
        durationMs,
        error: {
          code: mapped.code,
          message: mapped.message,
          httpStatus: null,
        },
      };
    }
  }

  /**
   * Starts an asynchronous MiniMax-H3 video generation task (`POST /v1/videos`).
   * IMPORTANT: Caller MUST enforce Stage 5 Approval 2 before invoking this paid endpoint.
   */
  async createVideoTask(
    input: CreateMiniMaxVideoInput,
    options: { timeoutMs?: number; retry?: RetryPolicyOptions } = {}
  ): Promise<CreateMiniMaxVideoResult> {
    const built = this.buildVideoRequestPayload(input);
    const endpoint = PROVIDER_ENDPOINTS.kiosapi.videos;
    const timeoutMs = options.timeoutMs ?? AI_SOCKET_TIMEOUT_MS.videoTaskSubmit;
    const started = Date.now();

    // Note: Keep maxAttempts conservative on POST creation to avoid accidental duplicate reservations
    const retryConfig: RetryPolicyOptions = {
      maxAttempts: options.retry?.maxAttempts ?? 2,
      ...options.retry,
    };

    const task = await executeWithRetry(async () => {
      let response: Response;
      try {
        response = await this.fetchImpl(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(built.payload),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const isTimeout = err instanceof Error && err.name === "TimeoutError";
        throw new ProviderError({
          provider: "kiosapi",
          code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
          endpoint,
          modelId: built.model,
          retryable: true,
          message:
            err instanceof Error
              ? `KiosAPI video task submit network error: ${err.message}`
              : "KiosAPI video task submit network error",
          cause: err,
        });
      }

      const bodyText = await response.text();
      if (!response.ok) {
        throw mapHttpErrorToProviderError({
          provider: "kiosapi",
          status: response.status,
          bodyText,
          endpoint,
          modelId: built.model,
          retryAfterHeader: response.headers.get("retry-after"),
        });
      }

      const raw = JSON.parse(bodyText) as RawVideoTaskResponse;
      const normalized = normalizeVideoTask(raw, built.model);
      if (!normalized.id) {
        throw new ProviderError({
          provider: "kiosapi",
          code: "UPSTREAM_UNAVAILABLE",
          retryable: false,
          endpoint,
          modelId: built.model,
          message: "KiosAPI returned a video task response without a task ID.",
        });
      }
      return normalized;
    }, retryConfig);

    return {
      task,
      reservedCostUsd: built.reservedCostUsd,
      nativeResolution: built.resolution,
      seconds: built.seconds,
      inputMode: built.inputMode,
      durationMs: Date.now() - started,
    };
  }

  /**
   * Polls the current state of an asynchronous KiosAPI video task (`GET /v1/videos/{id}`).
   */
  async getVideoTaskStatus(
    taskId: string,
    options: { timeoutMs?: number; retry?: RetryPolicyOptions } = {}
  ): Promise<KiosApiVideoTask> {
    const cleanId = taskId.trim();
    if (!cleanId) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "VALIDATION_ERROR",
        retryable: false,
        endpoint: PROVIDER_ENDPOINTS.kiosapi.videos,
        message: "Video task ID is required to poll status.",
      });
    }

    const endpoint = `${PROVIDER_ENDPOINTS.kiosapi.videos}/${encodeURIComponent(cleanId)}`;
    const timeoutMs = options.timeoutMs ?? AI_SOCKET_TIMEOUT_MS.videoTaskPoll;

    return executeWithRetry(async () => {
      let response: Response;
      try {
        response = await this.fetchImpl(endpoint, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const isTimeout = err instanceof Error && err.name === "TimeoutError";
        throw new ProviderError({
          provider: "kiosapi",
          code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
          endpoint,
          retryable: true,
          message:
            err instanceof Error
              ? `KiosAPI poll network error: ${err.message}`
              : "KiosAPI poll network error",
          cause: err,
        });
      }

      const bodyText = await response.text();
      if (!response.ok) {
        throw mapHttpErrorToProviderError({
          provider: "kiosapi",
          status: response.status,
          bodyText,
          endpoint,
          retryAfterHeader: response.headers.get("retry-after"),
        });
      }

      const raw = JSON.parse(bodyText) as RawVideoTaskResponse;
      return normalizeVideoTask(raw, this.defaultModel);
    }, options.retry);
  }

  /**
   * Downloads the rendered MP4 video stream for a completed task (`GET /v1/videos/{id}/content`).
   */
  async downloadVideoContent(
    taskId: string,
    options: { timeoutMs?: number; retry?: RetryPolicyOptions } = {}
  ): Promise<DownloadedVideoResult> {
    const cleanId = taskId.trim();
    if (!cleanId) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "VALIDATION_ERROR",
        retryable: false,
        endpoint: PROVIDER_ENDPOINTS.kiosapi.videos,
        message: "Video task ID is required to download MP4 content.",
      });
    }

    const endpoint = `${PROVIDER_ENDPOINTS.kiosapi.videos}/${encodeURIComponent(cleanId)}/content`;
    const timeoutMs = options.timeoutMs ?? AI_SOCKET_TIMEOUT_MS.videoContentDownload;
    const started = Date.now();

    return executeWithRetry(async () => {
      let response: Response;
      try {
        response = await this.fetchImpl(endpoint, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const isTimeout = err instanceof Error && err.name === "TimeoutError";
        throw new ProviderError({
          provider: "kiosapi",
          code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
          endpoint,
          retryable: true,
          message:
            err instanceof Error
              ? `KiosAPI download network error: ${err.message}`
              : "KiosAPI download network error",
          cause: err,
        });
      }

      if (!response.ok) {
        const bodyText = await response.text();
        throw mapHttpErrorToProviderError({
          provider: "kiosapi",
          status: response.status,
          bodyText,
          endpoint,
          retryAfterHeader: response.headers.get("retry-after"),
        });
      }

      const arrayBuf = await response.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      const contentType = response.headers.get("content-type") ?? "video/mp4";

      return {
        taskId: cleanId,
        contentType,
        contentLength: bytes.byteLength,
        bytes,
        durationMs: Date.now() - started,
      };
    }, options.retry);
  }

  /**
   * Generates anime character design sheets or thumbnails via KiosAPI `POST /v1/images/generations`.
   * Requires Token Group `auto` (confirmed by owner) or `Image`.
   */
  async generateImage(
    input: GenerateKiosApiImageInput,
    options: { timeoutMs?: number; retry?: RetryPolicyOptions } = {}
  ): Promise<GenerateKiosApiImageResult> {
    const parsed = kiosApiImageRequestSchema.safeParse(input);
    if (!parsed.success) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "VALIDATION_ERROR",
        retryable: false,
        endpoint: PROVIDER_ENDPOINTS.kiosapi.imagesGenerations,
        message: parsed.error.issues
          .map((i) => `${i.path.join(".") || "payload"}: ${i.message}`)
          .join("; "),
      });
    }

    const v = parsed.data;
    const endpoint = PROVIDER_ENDPOINTS.kiosapi.imagesGenerations;
    const timeoutMs = options.timeoutMs ?? AI_SOCKET_TIMEOUT_MS.imageGeneration;
    const started = Date.now();

    const body: Record<string, unknown> = {
      model: v.model,
      prompt: v.prompt,
      n: v.n,
      size: v.size,
      quality: v.quality,
      response_format: v.responseFormat,
    };
    if (v.outputFormat) {
      body.output_format = v.outputFormat;
    }

    return executeWithRetry(async () => {
      let response: Response;
      try {
        response = await this.fetchImpl(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const isTimeout = err instanceof Error && err.name === "TimeoutError";
        throw new ProviderError({
          provider: "kiosapi",
          code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
          endpoint,
          modelId: v.model,
          retryable: true,
          message:
            err instanceof Error
              ? `KiosAPI image generation network error: ${err.message}`
              : "KiosAPI image generation network error",
          cause: err,
        });
      }

      const bodyText = await response.text();
      if (!response.ok) {
        throw mapHttpErrorToProviderError({
          provider: "kiosapi",
          status: response.status,
          bodyText,
          endpoint,
          modelId: v.model,
          retryAfterHeader: response.headers.get("retry-after"),
        });
      }

      const raw = JSON.parse(bodyText) as RawImageResponse;
      const images: GeneratedImageItem[] = (raw.data ?? []).map((item) => ({
        b64Json: item.b64_json,
        url: item.url,
      }));

      return {
        model: v.model,
        created: raw.created ?? Math.floor(Date.now() / 1000),
        images,
        estimatedCostUsd: calculateKiosApiImageCostUsd(images.length || v.n, v.model),
        durationMs: Date.now() - started,
      };
    }, options.retry);
  }
}

export function createKiosApiAdapter(
  options?: KiosApiClientOptions
): KiosApiMiniMaxAdapter {
  return new KiosApiMiniMaxAdapter(options);
}
