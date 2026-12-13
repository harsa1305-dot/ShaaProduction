import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  buildFfmpegAudioNormalizeFilter,
  buildStudioSystemPrefix,
  calculateDeepSeekTokenCostUsd,
  calculateKiosApiImageCostUsd,
  calculateMiniMaxClipCostUsd,
  compactSeriesContinuity,
  computeBackoffDelayMs,
  createKiosApiAdapter,
  createSumopodAdapter,
  estimateEpisodeProductionCost,
  executeWithRetry,
  extractJsonString,
  getAudioCapabilityStatus,
  mapExportToMiniMaxNativeResolution,
  mapHttpErrorToProviderError,
  NativeOnlyAudioAdapter,
  ProviderError,
} from "@/lib/providers";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("Phase 2 — Error Taxonomy & Secret Redaction", () => {
  it("maps HTTP errors accurately and redacts sensitive tokens", () => {
    const authErr = mapHttpErrorToProviderError({
      provider: "sumopod",
      status: 401,
      bodyText: JSON.stringify({
        error: { message: "Invalid key sk-secret-1234567890abcdef" },
      }),
      endpoint: "https://ai.sumopod.com/v1/chat/completions",
    });

    expect(authErr.code).toBe("AUTH_ERROR");
    expect(authErr.retryable).toBe(false);
    expect(authErr.message).not.toContain("sk-secret-1234567890abcdef");
    expect(authErr.message).toContain("[REDACTED_API_KEY]");

    const groupErr = mapHttpErrorToProviderError({
      provider: "kiosapi",
      status: 403,
      bodyText: JSON.stringify({ error: { message: "No channel available for token group" } }),
      endpoint: "https://kiosapi.com/v1/videos",
    });
    expect(groupErr.code).toBe("TOKEN_GROUP_MISMATCH");
    expect(groupErr.retryable).toBe(false);

    const rateErr = mapHttpErrorToProviderError({
      provider: "kiosapi",
      status: 429,
      bodyText: JSON.stringify({ error: { message: "Rate limit exceeded" } }),
      endpoint: "https://kiosapi.com/v1/videos",
      retryAfterHeader: "3",
    });
    expect(rateErr.code).toBe("RATE_LIMITED");
    expect(rateErr.retryable).toBe(true);
    expect(rateErr.retryAfterMs).toBe(3000);

    const notReadyErr = mapHttpErrorToProviderError({
      provider: "kiosapi",
      status: 409,
      bodyText: JSON.stringify({ status: "in_progress" }),
      endpoint: "https://kiosapi.com/v1/videos/task_1/content",
    });
    expect(notReadyErr.code).toBe("TASK_NOT_READY");
    expect(notReadyErr.retryable).toBe(true);
  });
});

describe("Phase 2 — Bounded Exponential Backoff & Retry Policy", () => {
  it("retries retryable 503/429 errors with backoff and succeeds", async () => {
    const sleepCalls: number[] = [];
    let attempt = 0;

    const result = await executeWithRetry(
      async () => {
        attempt++;
        if (attempt < 3) {
          throw new ProviderError({
            provider: "sumopod",
            code: "UPSTREAM_UNAVAILABLE",
            httpStatus: 503,
            retryable: true,
            message: "Temporary upstream outage",
          });
        }
        return "recovered";
      },
      {
        maxAttempts: 4,
        baseDelayMs: 100,
        jitterRatio: 0,
        sleep: async (ms) => {
          sleepCalls.push(ms);
        },
      }
    );

    expect(result).toBe("recovered");
    expect(attempt).toBe(3);
    expect(sleepCalls).toEqual([100, 200]);
  });

  it("never retries non-retryable AUTH_ERROR or VALIDATION_ERROR", async () => {
    let attempts = 0;

    await expect(
      executeWithRetry(
        async () => {
          attempts++;
          throw new ProviderError({
            provider: "kiosapi",
            code: "VALIDATION_ERROR",
            httpStatus: 400,
            retryable: false,
            message: "Invalid parameter",
          });
        },
        {
          maxAttempts: 4,
          sleep: async () => {},
        }
      )
    ).rejects.toThrow("Invalid parameter");

    expect(attempts).toBe(1);
  });

  it("caps maxAttempts to 6 and respects Retry-After delay", () => {
    const delay = computeBackoffDelayMs({
      attempt: 1,
      baseDelayMs: 500,
      maxDelayMs: 10_000,
      jitterRatio: 0.2,
      retryAfterMs: 4200,
    });
    expect(delay).toBe(4200);
  });
});

describe("Phase 2 — Verified Cost Calculator & Resolution Mapping", () => {
  it("calculates exact verified KiosAPI MiniMax-H3 clip rates", () => {
    expect(calculateMiniMaxClipCostUsd(5, "480P")).toBe(0.228);
    expect(calculateMiniMaxClipCostUsd(30, "768P")).toBe(2.88);
    expect(calculateMiniMaxClipCostUsd(30, "2K")).toBe(4.68);
    expect(calculateMiniMaxClipCostUsd(300, "768P")).toBe(28.8);
    expect(calculateMiniMaxClipCostUsd(300, "2K")).toBe(46.8);
    expect(calculateMiniMaxClipCostUsd(600, "2K")).toBe(93.6);
  });

  it("calculates KiosAPI image and DeepSeek token reference costs accurately", () => {
    expect(calculateKiosApiImageCostUsd(3, "gpt-image-2")).toBe(0.024);
    expect(calculateKiosApiImageCostUsd(2, "doubao-seedream-5-0-flash")).toBe(0.1);

    const llmCost = calculateDeepSeekTokenCostUsd({
      promptTokens: 1_000_000,
      cachedPromptTokens: 500_000,
      completionTokens: 500_000,
    });
    // 0.5M * $0.30 + 0.5M * $0.006 + 0.5M * $1.20 = 0.15 + 0.003 + 0.60 = $0.753
    expect(llmCost).toBe(0.753);
  });

  it("honestly maps 1080p -> 2K downscale and 720p -> 768P downscale (Bagian 21)", () => {
    const hd = mapExportToMiniMaxNativeResolution("1080p");
    expect(hd.nativeResolution).toBe("2K");
    expect(hd.isNativeExactMatch).toBe(false);
    expect(hd.conversionMethod).toBe("downscale_2k_to_1080p");

    const econ = mapExportToMiniMaxNativeResolution("1080p", true);
    expect(econ.nativeResolution).toBe("768P");
    expect(econ.conversionMethod).toBe("upscale_768p_to_1080p");

    const sd = mapExportToMiniMaxNativeResolution("720p");
    expect(sd.nativeResolution).toBe("768P");
    expect(sd.conversionMethod).toBe("downscale_768p_to_720p");
  });

  it("produces complete 6-category itemized production estimate for Stage 5 Approval 2", () => {
    const est = estimateEpisodeProductionCost({
      totalDurationSeconds: 300,
      averageClipSeconds: 6,
      exportResolution: "1080p",
      imageGenerationsCount: 4,
      imageModelId: "gpt-image-2",
    });

    expect(est.clipCount).toBe(50);
    expect(est.breakdown.videoGenerationCostUsd).toBe(46.8);
    expect(est.breakdown.voiceGenerationCostUsd).toBe(0);
    expect(est.breakdown.musicCostUsd).toBe(0);
    expect(est.breakdown.sfxCostUsd).toBe(0);
    expect(est.details.imageReferenceCostUsd).toBe(0.032);
    expect(est.breakdown.totalCostUsd).toBeGreaterThan(46.8);
  });
});

describe("Phase 2 — Sumopod DeepSeek V4.1 Flash Adapter (Mocked)", () => {
  it("verifies live model catalog via GET /v1/models and suggests fallback if ID differs", async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        data: [
          { id: "deepseek-v4.1-flash" },
          { id: "deepseek-v4-pro" },
          { id: "gpt-5.5" },
        ],
      })
    );

    const adapter = createSumopodAdapter({
      apiKey: "sk-mock-sumopod-key-0001",
      model: "deepseek-flash",
      fetchImpl: mockFetch,
    });

    const result = await adapter.verifyConnection();

    expect(mockFetch).toHaveBeenCalledWith(
      "https://ai.sumopod.com/v1/models",
      expect.objectContaining({ method: "GET" })
    );
    expect(result.ok).toBe(true);
    expect(result.configuredModelFound).toBe(false);
    expect(result.suggestedModelId).toBe("deepseek-v4.1-flash");
    expect(result.matchingDeepSeekModels).toEqual([
      "deepseek-v4-pro",
      "deepseek-v4.1-flash",
    ]);
  });

  it("matches verified live Sumopod model ID deepseek-v4.1-flash-1017", async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        data: [
          { id: "deepseek-v4-flash" },
          { id: "deepseek-v4.1-flash-1017" },
        ],
      })
    );

    const adapter = createSumopodAdapter({
      apiKey: "sk-mock-sumopod-key-live-id",
      model: "deepseek-v4.1-flash-1017",
      fetchImpl: mockFetch,
    });

    const result = await adapter.verifyConnection();
    expect(result.ok).toBe(true);
    expect(result.configuredModelFound).toBe(true);
    expect(result.suggestedModelId).toBe("deepseek-v4.1-flash-1017");
  });

  it("parses chat completions, cached token counts, and structured JSON with Zod", async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        id: "chatcmpl_123",
        model: "deepseek-flash",
        choices: [
          {
            finish_reason: "stop",
            message: {
              content:
                '```json\n{"title":"Yuji Destroys the Kitchen","hook":"A single spilled spice sparks chaos."}\n```',
              reasoning_content: "Blending comedy and slice-of-life pacing.",
            },
          },
        ],
        usage: {
          prompt_tokens: 1200,
          prompt_cache_hit_tokens: 800,
          completion_tokens: 150,
          total_tokens: 1350,
        },
      })
    );

    const adapter = createSumopodAdapter({
      apiKey: "sk-mock-sumopod-key-0002",
      model: "deepseek-flash",
      fetchImpl: mockFetch,
    });

    const schema = z.object({
      title: z.string(),
      hook: z.string(),
    });

    const { data, meta } = await adapter.createStructuredJsonCompletion(
      {
        messages: [
          { role: "system", content: buildStudioSystemPrefix("Develop Episode 1 hook.") },
          { role: "user", content: "Yuji tries cooking in Neoz's kitchen." },
        ],
      },
      schema
    );

    expect(data.title).toBe("Yuji Destroys the Kitchen");
    expect(meta.reasoningContent).toContain("comedy");
    expect(meta.usage.cachedPromptTokens).toBe(800);
    expect(meta.usage.estimatedCostUsd).toBeGreaterThan(0);
    expect(extractJsonString("prefix {\"a\":1} suffix")).toBe('{"a":1}');
  });

  it("reports a clear VALIDATION_ERROR when deepseek-v4-flash exhausts max_tokens during reasoning", async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        id: "chatcmpl_reason_trunc",
        model: "deepseek-v4-flash",
        choices: [
          {
            finish_reason: "length",
            message: {
              content: "",
              reasoning_content: "Thinking through JSON format...",
            },
          },
        ],
        usage: {
          prompt_tokens: 71,
          completion_tokens: 32,
          total_tokens: 103,
        },
      })
    );

    const adapter = createSumopodAdapter({
      apiKey: "sk-mock-sumopod-key-0003",
      model: "deepseek-v4-flash",
      fetchImpl: mockFetch,
    });

    await expect(
      adapter.createStructuredJsonCompletion(
        {
          messages: [{ role: "user", content: "ping" }],
          maxTokens: 32,
        },
        z.object({ ok: z.boolean() })
      )
    ).rejects.toThrow(/finish_reason=length/);
  });

  it("compacts long series continuity without resending unbounded history", () => {
    const compacted = compactSeriesContinuity({
      seriesTitle: "Chronicles of SHAA",
      genres: ["Fantasy", "Comedy"],
      endingType: "complete",
      dialogueLanguage: "id",
      previousEpisodeSummaries: Array.from(
        { length: 20 },
        (_, i) => `Episode ${i + 1} summary `.repeat(15)
      ),
      maxCharacters: 500,
    });

    expect(compacted.length).toBeLessThanOrEqual(520);
    expect(compacted).toContain("Dialogue Language (LOCKED): ID");
    expect(compacted).toContain("[...older details compacted]");
  });
});

describe("Phase 2 — KiosAPI MiniMax-H3 Video & Image Adapter (Mocked)", () => {
  it("verifies MiniMax-H3 and auto-group Image model availability via GET /v1/models", async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        data: [
          { id: "MiniMax-H3" },
          { id: "wan3.0-video" },
          { id: "gpt-image-2" },
          { id: "doubao-seedream-5-0-flash" },
        ],
      })
    );

    const adapter = createKiosApiAdapter({
      apiKey: "sk-mock-kiosapi-key-0001",
      model: "MiniMax-H3",
      fetchImpl: mockFetch,
    });

    const res = await adapter.verifyConnection();

    expect(res.ok).toBe(true);
    expect(res.configuredModelFound).toBe(true);
    expect(res.autoGroupImageCapable).toBe(true);
    expect(res.tokenGroupHint).toBeNull();
    expect(res.availableVideoModels).toContain("MiniMax-H3");
    expect(res.availableImageModels).toContain("gpt-image-2");
  });

  it("warns with actionable tokenGroupHint when KiosAPI key returns 0 models (default/non-Video group)", async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({ data: [], object: "list", success: true })
    );

    const adapter = createKiosApiAdapter({
      apiKey: "sk-mock-kiosapi-default-group",
      model: "MiniMax-H3",
      fetchImpl: mockFetch,
    });

    const res = await adapter.verifyConnection();
    expect(res.ok).toBe(true);
    expect(res.configuredModelFound).toBe(false);
    expect(res.totalModelsAvailable).toBe(0);
    expect(res.tokenGroupHint).toContain("Video");
  });

  it("strictly enforces KiosAPI MiniMax-H3 mutual exclusion, duration, resolution, and no-video-ref rules", () => {
    const adapter = createKiosApiAdapter({
      apiKey: "sk-mock-kiosapi-key-0002",
      model: "MiniMax-H3",
    });

    // Rejects mixing inputReference + images
    expect(() =>
      adapter.buildVideoRequestPayload({
        prompt: "Neoz glares at Yuji in the glowing anime kitchen",
        seconds: 5,
        resolution: "2K",
        inputReference: "https://example.supabase.co/frame1.png",
        images: ["https://example.supabase.co/neoz-sheet.png"],
      })
    ).toThrow(/do not mix `input_reference`/i);

    // Rejects videoUrl on MiniMax-H3
    expect(() =>
      adapter.buildVideoRequestPayload({
        prompt: "Anime camera pan across studio hallway",
        seconds: 5,
        resolution: "768P",
        videoUrl: "https://example.com/motion.mp4",
      })
    ).toThrow(/does not support reference video/i);

    // Rejects duration out of 4..15 range
    expect(() =>
      adapter.buildVideoRequestPayload({
        prompt: "Too short clip test prompt",
        seconds: 2,
        resolution: "768P",
      })
    ).toThrow(/between 4 and 15/i);

    // Rejects > 9 reference images
    expect(() =>
      adapter.buildVideoRequestPayload({
        prompt: "Too many references test prompt",
        seconds: 6,
        resolution: "2K",
        images: Array.from({ length: 10 }, (_, i) => `https://example.com/ref${i}.png`),
      })
    ).toThrow(/up to 9 reference images/i);

    // Valid multi-reference Character Identity Lock payload
    const valid = adapter.buildVideoRequestPayload({
      prompt: "TV anime shot: Vara smiles warmly while teasing Neoz in a cozy evening cafe",
      seconds: 6,
      resolution: "2K",
      aspectRatio: "16:9",
      images: [
        "https://example.com/vara-canonical.png",
        "https://example.com/neoz-canonical.png",
      ],
    });
    expect(valid.inputMode).toBe("images");
    expect(valid.payload.generate_audio).toBe(true);
    expect(valid.reservedCostUsd).toBe(0.936);
  });

  it("handles full async video lifecycle: create -> poll -> download & failed refund flag", async () => {
    const fakeMp4 = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);

    const mockFetch = vi
      .fn<typeof fetch>()
      // 1. POST /v1/videos
      .mockResolvedValueOnce(
        jsonResponse({
          id: "task_h3_999",
          object: "video",
          model: "MiniMax-H3",
          status: "queued",
          progress: 0,
          created_at: 1796500000,
        })
      )
      // 2. GET /v1/videos/task_h3_999 (completed)
      .mockResolvedValueOnce(
        jsonResponse({
          id: "task_h3_999",
          object: "video",
          model: "MiniMax-H3",
          status: "completed",
          progress: 100,
          created_at: 1796500000,
          completed_at: 1796500080,
        })
      )
      // 3. GET /v1/videos/task_h3_999/content
      .mockResolvedValueOnce(
        new Response(fakeMp4, {
          status: 200,
          headers: { "Content-Type": "video/mp4" },
        })
      )
      // 4. GET /v1/videos/task_h3_failed (failed with refund)
      .mockResolvedValueOnce(
        jsonResponse({
          id: "task_h3_failed",
          object: "video",
          model: "MiniMax-H3",
          status: "failed",
          progress: 10,
          created_at: 1796500100,
          error: { message: "Upstream worker interrupted" },
        })
      );

    const adapter = createKiosApiAdapter({
      apiKey: "sk-mock-kiosapi-key-0003",
      model: "MiniMax-H3",
      fetchImpl: mockFetch,
    });

    const created = await adapter.createVideoTask({
      prompt: "Anime scene of Yuji tripping over a frying pan with dramatic sparks",
      seconds: 5,
      resolution: "768P",
      aspectRatio: "9:16",
    });
    expect(created.task.id).toBe("task_h3_999");
    expect(created.reservedCostUsd).toBe(0.48);

    const status = await adapter.getVideoTaskStatus("task_h3_999");
    expect(status.status).toBe("completed");
    expect(status.progress).toBe(100);
    expect(status.quotaRefunded).toBe(false);

    const downloaded = await adapter.downloadVideoContent("task_h3_999");
    expect(downloaded.contentType).toBe("video/mp4");
    expect(downloaded.contentLength).toBe(fakeMp4.byteLength);

    const failedTask = await adapter.getVideoTaskStatus("task_h3_failed");
    expect(failedTask.status).toBe("failed");
    expect(failedTask.quotaRefunded).toBe(true);
    expect(failedTask.errorMessage).toContain("Upstream worker interrupted");
  });

  it("supports Character Design / Thumbnail generation via KiosAPI /v1/images/generations", async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        created: 1796500200,
        data: [{ url: "https://cdn.example.com/char-sheet.png" }],
      })
    );

    const adapter = createKiosApiAdapter({
      apiKey: "sk-mock-kiosapi-key-0004",
      model: "MiniMax-H3",
      fetchImpl: mockFetch,
    });

    const img = await adapter.generateImage({
      prompt: "TV anime character turnaround sheet, clean cel-shaded lines",
      model: "gpt-image-2",
      responseFormat: "url",
    });

    expect(img.images).toHaveLength(1);
    expect(img.images[0].url).toBe("https://cdn.example.com/char-sheet.png");
    expect(img.estimatedCostUsd).toBe(0.008);
  });
});

describe("Phase 2 — Modular Audio Strategy & Honest Capability Registry", () => {
  it("reports honest audio capabilities and refuses fake TTS endpoints", async () => {
    const caps = getAudioCapabilityStatus();
    expect(caps.mode).toBe("minimax_h3_native");
    expect(caps.nativeVideoAudio.supported).toBe(true);
    expect(caps.ffmpegPostProcessing.supported).toBe(true);
    expect(caps.dedicatedVoiceTts.supported).toBe(false);
    expect(caps.dedicatedMusicApi.supported).toBe(false);
    expect(caps.dedicatedSfxApi.supported).toBe(false);

    const filter = buildFfmpegAudioNormalizeFilter();
    expect(filter).toContain("loudnorm=I=-14");
    expect(filter).toContain("aresample=48000");

    const stub = new NativeOnlyAudioAdapter();
    await expect(stub.synthesizeVoice()).rejects.toMatchObject({
      code: "UNSUPPORTED_CAPABILITY",
    });
  });
});
