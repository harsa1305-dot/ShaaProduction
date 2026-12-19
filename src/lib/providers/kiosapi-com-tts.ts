import { z } from "zod";
import { PROVIDER_ENDPOINTS, sanitizeSecrets } from "@/lib/env";
import { probeAudioDurationFromBytes } from "@/lib/voice/audio-analysis";
import { mapHttpErrorToProviderError, ProviderError } from "./errors";
import { AI_SOCKET_TIMEOUT_MS } from "./timeout-policy";

/**
 * Dedicated, strictly isolated KiosAPI.com Audio / TTS Adapter (`kiosapi` USD billing).
 *
 * Architectural Separation Guarantees (Master Prompt 2.5 & 10):
 *   - Completely separate from `KiosApiMiniMaxAdapter` (`POST /v1/videos`) and
 *     `KiosApiIdAdapter` (`POST https://api.kiosapi.id/v1/audio/speech` IDR).
 *   - Never conflates `kiosapi:minimax-speech-2.8-hd-tts` or `kiosapi:grok-tts`
 *     with `kiosapi_id:minimax/speech-2.8-hd` or `kiosapi_id:xai/grok-tts`.
 *   - Dedicated Audio-group API key (`KIOSAPI_AUDIO_API_KEY`); NEVER silently sends the
 *     `Video`-only `MINIMAX_API_KEY` token.
 *   - Enforces `maxAttempts = 1` (zero automatic retry, zero double billing) and
 *     ZERO automatic fallback to Kiosapi.id.
 *   - FAIL-CLOSED by default (`schemaVerified = false`): refuses live Production HTTP calls
 *     until official `docs.kiosapi.com` Audio endpoint & request/response schema are verified.
 */

export const KIOSAPI_COM_TTS_MODELS = [
  "grok-tts",
  "minimax-speech-2.8-hd-tts",
  "elevenlabs-v4-tts",
] as const;

export type KiosApiComTtsModelId = (typeof KIOSAPI_COM_TTS_MODELS)[number];

export const kiosApiComSpeechRequestSchema = z
  .object({
    model: z.enum(KIOSAPI_COM_TTS_MODELS),
    input: z.string().trim().min(1).max(8000),
    voice: z.string().trim().min(1).max(120),
    language: z.enum(["id", "en"]).optional(),
    speed: z.number().min(0.25).max(4.0).default(1.0),
    responseFormat: z.enum(["mp3", "wav"]).default("mp3"),
  })
  .strict();

export type SynthesizeKiosApiComSpeechInput = z.input<
  typeof kiosApiComSpeechRequestSchema
>;

export interface SynthesizeKiosApiComSpeechResult {
  provider: "kiosapi";
  model: KiosApiComTtsModelId;
  compositeModelId: string;
  voice: string;
  contentType: string;
  bytes: Uint8Array;
  byteLength: number;
  inputChars: number;
  durationSeconds: number;
  estimatedCostUsd: number;
  actualCostUsd: number | null;
  currency: "USD";
  durationMs: number;
  requestId: string | null;
  cfRay: string | null;
}

export interface KiosApiComTtsAdapterOptions {
  apiKey?: string;
  endpointUrl?: string;
  /**
   * Fail-closed gate: defaults strictly to `false` because `docs.kiosapi.com` does not yet
   * publish an official Audio TTS endpoint/schema specification.
   * May be set to `true` ONLY in isolated mock/fixture tests or once official docs are verified.
   */
  schemaVerified?: boolean;
  /** Verified USD rate per 1k chars once official pricing unit is confirmed. */
  verifiedUsdPer1kChars?: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class KiosApiComTtsAdapter {
  private readonly apiKey: string;
  private readonly endpointUrl: string;
  private readonly schemaVerified: boolean;
  private readonly verifiedUsdPer1kChars: number;
  private readonly fetchImpl: typeof fetch;
  private readonly defaultTimeoutMs: number;

  constructor(options: KiosApiComTtsAdapterOptions = {}) {
    this.apiKey = (options.apiKey ?? process.env.KIOSAPI_AUDIO_API_KEY ?? "").trim();
    this.endpointUrl =
      options.endpointUrl ?? `${PROVIDER_ENDPOINTS.kiosapi.baseUrl}/audio/speech`;
    this.schemaVerified = Boolean(options.schemaVerified);
    this.verifiedUsdPer1kChars = options.verifiedUsdPer1kChars ?? 0;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.defaultTimeoutMs = options.timeoutMs ?? AI_SOCKET_TIMEOUT_MS.voiceTtsSynthesize;
  }

  async synthesizeSpeech(
    rawInput: SynthesizeKiosApiComSpeechInput
  ): Promise<SynthesizeKiosApiComSpeechResult> {
    const parsed = kiosApiComSpeechRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "VALIDATION_ERROR",
        retryable: false,
        responseOrigin: "shaa_validation",
        message: parsed.error.issues
          .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
          .join("; "),
      });
    }

    const input = parsed.data;
    const compositeModelId = `kiosapi:${input.model}`;

    // 1. Strict Fail-Closed Schema Verification Gate (NO assumptions, NO auto-fallback!)
    if (!this.schemaVerified) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "UNSUPPORTED_CAPABILITY",
        retryable: false,
        modelId: input.model,
        endpoint: this.endpointUrl,
        responseOrigin: "shaa_validation",
        message: `Execution blocked (fail-closed, no automatic fallback): '${compositeModelId}' is marked 'documentation_pending' because docs.kiosapi.com has not yet published official Audio/TTS endpoint & payload schema documentation.`,
      });
    }

    // 2. Dedicated Audio Token Group Credential Check
    if (!this.apiKey) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "CONFIG_ERROR",
        retryable: false,
        modelId: input.model,
        endpoint: this.endpointUrl,
        responseOrigin: "shaa_validation",
        message: `Execution blocked: KIOSAPI_AUDIO_API_KEY (Audio token group) is not configured for '${compositeModelId}'. The Video-group MINIMAX_API_KEY cannot invoke Audio-group models.`,
      });
    }

    // 3. Single attempt ONLY (`maxAttempts = 1`) — zero automatic retries!
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.defaultTimeoutMs);

    let res: Response;
    try {
      res = await this.fetchImpl(this.endpointUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "audio/mpeg, audio/wav, application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: input.model,
          input: input.input,
          voice: input.voice,
          ...(input.language ? { language: input.language } : {}),
          response_format: input.responseFormat,
          speed: input.speed,
        }),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const durationMs = Date.now() - startedAt;
      const isAbort =
        err instanceof Error &&
        (err.name === "AbortError" || /aborted|timeout/i.test(err.message));
      throw new ProviderError({
        provider: "kiosapi",
        code: isAbort ? "TIMEOUT" : "NETWORK_ERROR",
        retryable: false,
        endpoint: this.endpointUrl,
        modelId: input.model,
        durationMs,
        responseOrigin: "network_transport",
        message: sanitizeSecrets(
          err instanceof Error
            ? `KiosAPI.com Audio transport error: ${err.message}`
            : "KiosAPI.com Audio network failure"
        ),
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }

    const durationMs = Date.now() - startedAt;
    const requestId =
      res.headers.get("x-request-id") ??
      res.headers.get("x-oneapi-request-id") ??
      undefined;
    const cfRay = res.headers.get("cf-ray") ?? undefined;

    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      throw mapHttpErrorToProviderError({
        provider: "kiosapi",
        status: res.status,
        bodyText,
        endpoint: this.endpointUrl,
        modelId: input.model,
        requestId,
        cfRay,
        durationMs,
      });
    }

    const arrayBuf = await res.arrayBuffer();
    const bytes = new Uint8Array(arrayBuf);
    const contentType = res.headers.get("content-type") ?? "audio/mpeg";

    if (bytes.byteLength < 64 || contentType.includes("application/json")) {
      throw new ProviderError({
        provider: "kiosapi",
        code: "INVALID_AUDIO_RESPONSE",
        retryable: false,
        httpStatus: res.status,
        endpoint: this.endpointUrl,
        modelId: input.model,
        requestId,
        cfRay,
        durationMs,
        responseOrigin: "provider_gateway",
        message: `KiosAPI.com returned non-audio or empty payload for '${compositeModelId}' (${bytes.byteLength} bytes, content-type=${contentType}).`,
      });
    }

    const probe = probeAudioDurationFromBytes(bytes, input.responseFormat);
    const inputChars = input.input.length;
    const estimatedCostUsd =
      Math.round(((inputChars / 1000) * this.verifiedUsdPer1kChars) * 1_000_000) /
      1_000_000;
    const costUsdHeaderRaw = res.headers.get("x-kiosapi-cost-usd");
    const parsedHeaderUsd =
      costUsdHeaderRaw !== null && costUsdHeaderRaw.trim() !== ""
        ? Number(costUsdHeaderRaw)
        : Number.NaN;
    const actualCostUsd = Number.isFinite(parsedHeaderUsd)
      ? Math.max(0, parsedHeaderUsd)
      : estimatedCostUsd;

    return {
      provider: "kiosapi",
      model: input.model,
      compositeModelId,
      voice: input.voice,
      contentType,
      bytes,
      byteLength: bytes.byteLength,
      inputChars,
      durationSeconds: Math.max(0.25, probe.durationSeconds ?? 0.25),
      estimatedCostUsd,
      actualCostUsd,
      currency: "USD",
      durationMs,
      requestId: requestId ?? null,
      cfRay: cfRay ?? null,
    };
  }
}
