import crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  getKiosApiIdConfig,
  getStudioConfigStatus,
  PROVIDER_ENDPOINTS,
  sanitizeSecrets,
} from "@/lib/env";
import {
  calculateKiosApiIdTtsCostIdr,
  calculateKiosApiIdVideoCostIdr,
  createKiosApiIdAdapter,
  estimateVoiceAuditionBatchIdr,
  isOfficialInsufficientBalanceError,
  KIOSAPI_ID_INDONESIAN_VOICE_PRESETS,
  mapExportToKiosApiIdVideoOption,
  mapHttpErrorToProviderError,
  verifyKiosApiIdWebhookSignature,
} from "@/lib/providers";

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("Phase 1 (Unified Media) — Preserved KIOS_ID_API_KEY & Secret Redaction", () => {
  it("reads preserved KIOS_ID_API_KEY without duplicate key env vars and never leaks secret", () => {
    const fakeEnv = {
      SUPABASE_URL: "https://demo.supabase.co",
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_demo_1234567890",
      SUPABASE_SECRET_KEY: "sb_secret_demo_999999999999999",
      DEEPSEEK_API_KEY: "sk-sumopod-demo-abcdef12345678",
      DEEPSEEK_MODEL: "deepseek-v4.1-flash-1017",
      MINIMAX_API_KEY: "sk-kiosapi-com-demo-9876543210",
      MINIMAX_MODEL: "MiniMax-H3",
      KIOS_ID_API_KEY: "kios_live_mock_secret_value_00001111",
    };

    const resolved = getKiosApiIdConfig(fakeEnv);
    expect(resolved).not.toBeNull();
    expect(resolved?.baseUrl).toBe("https://api.kiosapi.id/v1");
    expect(resolved?.ttsModel).toBe("minimax/speech-2.8-turbo");
    expect(resolved?.ttsHdModel).toBe("minimax/speech-2.8-hd");
    expect(resolved?.videoModel).toBe("minimax/h3");
    expect(resolved?.videoI2vModel).toBe("minimax/h3-i2v");

    const status = getStudioConfigStatus(fakeEnv);
    const serialized = JSON.stringify(status);
    expect(status.kiosapiIdReady).toBe(true);
    expect(status.endpoints.kiosapiIdBaseUrl).toBe("https://api.kiosapi.id/v1");
    expect(serialized).not.toContain("kios_live_mock_secret_value_00001111");
    expect(PROVIDER_ENDPOINTS.kiosapiId.audioSpeech).toBe(
      "https://api.kiosapi.id/v1/audio/speech"
    );
  });

  it("redacts kios_live_ and kios_test_ API keys via sanitizeSecrets()", () => {
    const raw =
      "Failed with kios_live_abcdef1234567890 and kios_test_9999888877776666";
    const cleaned = sanitizeSecrets(raw);
    expect(cleaned).not.toContain("kios_live_abcdef1234567890");
    expect(cleaned).not.toContain("kios_test_9999888877776666");
    expect(cleaned).toContain("[REDACTED_KIOSAPI_ID_KEY]");
  });
});

describe("Phase 1 (Unified Media) — Precision Error Classification", () => {
  it("distinguishes true insufficient_balance from spend_cap, rate_limit, auth, moderation, and expiry", () => {
    const insufficient = mapHttpErrorToProviderError({
      provider: "kiosapi_id",
      status: 402,
      bodyText: JSON.stringify({
        error: { code: "insufficient_balance", message: "Saldo tidak mencukupi" },
      }),
      endpoint: "https://api.kiosapi.id/v1/videos/generations",
    });
    expect(insufficient.code).toBe("INSUFFICIENT_BALANCE");
    expect(insufficient.retryable).toBe(false);
    expect(isOfficialInsufficientBalanceError(insufficient)).toBe(true);

    const spendCap = mapHttpErrorToProviderError({
      provider: "kiosapi_id",
      status: 402,
      bodyText: JSON.stringify({
        error: { code: "spend_cap_reached", message: "Monthly spend cap reached" },
      }),
      endpoint: "https://api.kiosapi.id/v1/audio/speech",
    });
    expect(spendCap.code).toBe("SPEND_CAP_REACHED");
    expect(isOfficialInsufficientBalanceError(spendCap)).toBe(false);

    const rateLimited = mapHttpErrorToProviderError({
      provider: "kiosapi",
      status: 429,
      bodyText: JSON.stringify({
        error: { code: "rate_limit_exceeded", message: "Too many requests per minute" },
      }),
      endpoint: "https://kiosapi.com/v1/videos",
      retryAfterHeader: "5",
    });
    expect(rateLimited.code).toBe("RATE_LIMITED");
    expect(rateLimited.retryable).toBe(true);
    expect(isOfficialInsufficientBalanceError(rateLimited)).toBe(false);

    const moderated = mapHttpErrorToProviderError({
      provider: "kiosapi_id",
      status: 422,
      bodyText: JSON.stringify({
        error: { code: "prompt_blocked", message: "Blocked by moderation" },
      }),
      endpoint: "https://api.kiosapi.id/v1/videos/generations",
    });
    expect(moderated.code).toBe("MODERATION_BLOCKED");
    expect(moderated.retryable).toBe(false);

    const expired = mapHttpErrorToProviderError({
      provider: "kiosapi_id",
      status: 410,
      bodyText: JSON.stringify({ error: { message: "Clip expired and pruned" } }),
      endpoint: "https://api.kiosapi.id/v1/jobs/123/video",
    });
    expect(expired.code).toBe("EXPIRED_ASSET");
    expect(expired.retryable).toBe(false);

    const timeout = mapHttpErrorToProviderError({
      provider: "kiosapi_id",
      status: 504,
      bodyText: JSON.stringify({
        error: { code: "generation_timeout", message: "Generation timed out" },
      }),
      endpoint: "https://api.kiosapi.id/v1/audio/speech",
    });
    expect(timeout.code).toBe("TIMEOUT");
    expect(timeout.retryable).toBe(true);
    expect(isOfficialInsufficientBalanceError(timeout)).toBe(false);
  });
});

describe("Phase 1 (Unified Media) — Verified Kiosapi.id IDR Cost Calculator", () => {
  it("calculates exact verified IDR rates for MiniMax Speech 2.8 Turbo & HD", () => {
    const turbo = calculateKiosApiIdTtsCostIdr({
      inputChars: 1000,
      modelId: "minimax/speech-2.8-turbo",
    });
    expect(turbo.unitPriceIdr).toBe(2500);
    expect(turbo.netIdr).toBe(2500);
    expect(turbo.currency).toBe("IDR");

    const turboDiscounted = calculateKiosApiIdTtsCostIdr({
      inputChars: 1000,
      modelId: "minimax/speech-2.8-turbo",
      discountPct: 10,
    });
    expect(turboDiscounted.netIdr).toBe(2250);

    const hd = calculateKiosApiIdTtsCostIdr({
      inputChars: 500,
      modelId: "minimax/speech-2.8-hd",
    });
    expect(hd.unitPriceIdr).toBe(4000);
    expect(hd.netIdr).toBe(2000);
  });

  it("calculates exact verified IDR rates for MiniMax H3 (768p & 2k, 4..12s)", () => {
    const clip768 = calculateKiosApiIdVideoCostIdr({
      durationSeconds: 6,
      option: "768p",
    });
    expect(clip768.unitPriceIdr).toBe(2500);
    expect(clip768.netIdr).toBe(15000);

    const clip2k = calculateKiosApiIdVideoCostIdr({
      durationSeconds: 5,
      option: "2k",
    });
    expect(clip2k.unitPriceIdr).toBe(4000);
    expect(clip2k.netIdr).toBe(20000);

    expect(() =>
      calculateKiosApiIdVideoCostIdr({ durationSeconds: 3, option: "768p" })
    ).toThrow(/between 4 and 12/i);

    expect(() =>
      calculateKiosApiIdVideoCostIdr({ durationSeconds: 13, option: "2k" })
    ).toThrow(/between 4 and 12/i);
  });

  it("maps target export resolution honestly and estimates voice audition batch cost in IDR", () => {
    expect(mapExportToKiosApiIdVideoOption("1080p").option).toBe("2k");
    expect(mapExportToKiosApiIdVideoOption("720p").option).toBe("768p");
    expect(mapExportToKiosApiIdVideoOption("1080p", true).option).toBe("768p");

    const audition = estimateVoiceAuditionBatchIdr({
      turboSamplesChars: Array(9).fill(200), // 1,800 chars -> Rp 4,500
      hdSamplesChars: Array(3).fill(200), // 600 chars -> Rp 2,400
    });
    expect(audition.turboCostIdr).toBe(4500);
    expect(audition.hdCostIdr).toBe(2400);
    expect(audition.totalEstimatedIdr).toBe(6900);
  });
});

describe("Phase 1 (Unified Media) — Kiosapi.id Core Adapter (Mocked)", () => {
  it("exposes all 9 verified native Indonesian voice presets", () => {
    expect(KIOSAPI_ID_INDONESIAN_VOICE_PRESETS).toHaveLength(9);
    const ids = KIOSAPI_ID_INDONESIAN_VOICE_PRESETS.map((v) => v.id);
    expect(ids).toContain("Indonesian_CalmWoman");
    expect(ids).toContain("Indonesian_ConfidentWoman");
    expect(ids).toContain("Indonesian_ReservedYoungMan");
    expect(ids).toContain("Indonesian_BossyLeader");
    expect(ids).toContain("Indonesian_DeterminedBoy");
    expect(ids).toContain("Indonesian_CaringMan");
  });

  it("verifies model discovery, balance, tier, and keeps video role as secondary_fallback", async () => {
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/models")) {
        return jsonResponse({
          data: [
            { id: "minimax/speech-2.8-turbo", kind: "audio", provider: "MiniMax", tier: "paid", health: "operational" },
            { id: "minimax/speech-2.8-hd", kind: "audio", provider: "MiniMax", tier: "paid", health: "operational" },
            { id: "minimax/h3", kind: "video", provider: "MiniMax", tier: "paid", health: "operational", media: { unit: "second", options: ["768p", "2k"] } },
            { id: "minimax/h3-i2v", kind: "video", provider: "MiniMax", tier: "paid", health: "operational", media: { unit: "second", options: ["768p", "2k"] } },
          ],
        });
      }
      if (url.endsWith("/saldo")) {
        return jsonResponse({
          balance_rupiah: 400000,
          bonus_tokens: 0,
          monthly_cap_rupiah: null,
          month_spend_rupiah: 0,
        });
      }
      if (url.endsWith("/tier")) {
        return jsonResponse({
          tier: "Reguler",
          discount_pct: 0,
          effective_discount_pct: 0,
          month_spend_rupiah: 0,
          prev_month_spend_rupiah: 0,
          next_tier: {
            tier: "Perunggu",
            discount_pct: 5,
            min_month_spend_rupiah: 200000,
            remaining_rupiah: 200000,
          },
        });
      }
      return jsonResponse({ error: { message: "Unexpected route" } }, 404);
    });

    const adapter = createKiosApiIdAdapter({
      apiKey: "kios_live_mock_unit_test_0001",
      fetchImpl: mockFetch,
    });

    expect(adapter.videoEngineRole).toBe("secondary_fallback");

    const verify = await adapter.verifyConnection();
    expect(verify.ok).toBe(true);
    expect(verify.role.voiceEngine).toBe("primary");
    expect(verify.role.videoEngine).toBe("secondary_fallback");
    expect(verify.ttsModels.turboFound).toBe(true);
    expect(verify.ttsModels.hdFound).toBe(true);
    expect(verify.videoModels.t2vFound).toBe(true);
    expect(verify.videoModels.i2vFound).toBe(true);
    expect(verify.videoModels.t2vOptions).toEqual(["768p", "2k"]);
    expect(verify.balance?.balanceRupiah).toBe(400000);
    expect(verify.tier?.tier).toBe("Reguler");
  });

  it("synthesizes MP3 speech via POST /v1/audio/speech and parses Cost & Balance IDR headers", async () => {
    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00]);
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(fakeMp3, {
        status: 200,
        headers: {
          "Content-Type": "audio/mpeg",
          "X-Kiosapi-Cost-IDR": "425",
          "X-Kiosapi-Balance-IDR": "399575",
        },
      })
    );

    const adapter = createKiosApiIdAdapter({
      apiKey: "kios_live_mock_unit_test_0002",
      fetchImpl: mockFetch,
    });

    const result = await adapter.synthesizeSpeech({
      input:
        "Selamat datang di dunia SHAA Productions. Hari ini, kita akan memulai sebuah petualangan baru.",
      voice: "Indonesian_ReservedYoungMan",
      model: "minimax/speech-2.8-turbo",
      responseFormat: "mp3",
      speed: 1.0,
    });

    expect(mockFetch).toHaveBeenCalledWith(
      "https://api.kiosapi.id/v1/audio/speech",
      expect.objectContaining({ method: "POST" })
    );
    expect(result.contentType).toBe("audio/mpeg");
    expect(result.byteLength).toBe(fakeMp3.byteLength);
    expect(result.actualCostIdr).toBe(425);
    expect(result.remainingBalanceIdr).toBe(399575);
    expect(result.voice).toBe("Indonesian_ReservedYoungMan");
  });

  it("strictly validates Secondary Video T2V vs I2V payloads and handles full async lifecycle", async () => {
    const fakeMp4 = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);

    const mockFetch = vi
      .fn<typeof fetch>()
      // 1. POST /v1/videos/generations
      .mockResolvedValueOnce(
        jsonResponse(
          {
            job_id: "11111111-2222-3333-4444-555555555555",
            status: "running",
            poll_url: "https://api.kiosapi.id/v1/jobs/11111111-2222-3333-4444-555555555555",
            estimate_rupiah: 20000,
          },
          202
        )
      )
      // 2. GET /v1/jobs/{id} (succeeded)
      .mockResolvedValueOnce(
        jsonResponse({
          status: "succeeded",
          video_url: "https://api.kiosapi.id/v1/jobs/11111111-2222-3333-4444-555555555555/video",
          expires_at: "2026-12-07T00:00:00Z",
          cost_rupiah: 20000,
        })
      )
      // 3. GET /v1/jobs/{id}/video
      .mockResolvedValueOnce(
        new Response(fakeMp4, {
          status: 200,
          headers: { "Content-Type": "video/mp4" },
        })
      );

    const adapter = createKiosApiIdAdapter({
      apiKey: "kios_live_mock_unit_test_0003",
      fetchImpl: mockFetch,
    });

    // Rejects T2V with imageBase64
    expect(() =>
      adapter.buildVideoRequestPayload({
        mode: "t2v",
        prompt: "Anime rooftop sunset panorama",
        durationSeconds: 5,
        option: "2k",
        imageBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB",
      })
    ).toThrow(/does not accept an input image/i);

    // Rejects I2V without imageBase64
    expect(() =>
      adapter.buildVideoRequestPayload({
        mode: "i2v",
        prompt: "Neoz walks calmly down the neon street",
        durationSeconds: 5,
        option: "2k",
      })
    ).toThrow(/requires a base64 reference/i);

    // Rejects duration > 12s (Kiosapi.id max is 12s)
    expect(() =>
      adapter.buildVideoRequestPayload({
        mode: "t2v",
        prompt: "Long cinematic anime chase scene",
        durationSeconds: 14,
        option: "768p",
      })
    ).toThrow(/maximum duration is 12/i);

    // Valid I2V request strips data URL prefix and completes lifecycle
    const accepted = await adapter.createVideoJob({
      mode: "i2v",
      prompt: "TV anime shot: Vara smiles warmly while greeting Neoz",
      durationSeconds: 5,
      option: "2k",
      aspectRatio: "16:9",
      imageBase64: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB",
      imageMime: "image/png",
    });

    expect(accepted.jobId).toBe("11111111-2222-3333-4444-555555555555");
    expect(accepted.model).toBe("minimax/h3-i2v");
    expect(accepted.estimateRupiah).toBe(20000);

    const sentBody = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body));
    expect(sentBody.image).toBe("iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB");
    expect(sentBody.image_mime).toBe("image/png");

    const polled = await adapter.getVideoJobStatus(accepted.jobId);
    expect(polled.status).toBe("succeeded");
    expect(polled.costRupiah).toBe(20000);

    const downloaded = await adapter.downloadVideo(accepted.jobId);
    expect(downloaded.contentType).toBe("video/mp4");
    expect(downloaded.contentLength).toBe(fakeMp4.byteLength);
  });

  it("never auto-retries POST video creation on network timeout (duplicate billing protection)", async () => {
    const timeoutErr = new Error("Request timed out");
    timeoutErr.name = "TimeoutError";
    const mockFetch = vi.fn<typeof fetch>().mockRejectedValue(timeoutErr);

    const adapter = createKiosApiIdAdapter({
      apiKey: "kios_live_mock_unit_test_0004",
      fetchImpl: mockFetch,
    });

    await expect(
      adapter.createVideoJob({
        mode: "t2v",
        prompt: "Anime skyline over Tokyo at dusk",
        durationSeconds: 5,
        option: "768p",
      })
    ).rejects.toMatchObject({
      code: "TIMEOUT",
      retryable: false,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("verifies Kiosapi.id HMAC-SHA256 webhook signature correctly", () => {
    const apiKey = "kios_live_mock_webhook_key_123456";
    const rawBody = JSON.stringify({ event: "job.succeeded", job_id: "abc" });
    const secret = crypto.createHash("sha256").update(apiKey).digest("hex");
    const validSig =
      "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex");

    expect(
      verifyKiosApiIdWebhookSignature({
        rawBody,
        signatureHeader: validSig,
        apiKey,
      })
    ).toBe(true);

    expect(
      verifyKiosApiIdWebhookSignature({
        rawBody: rawBody + " ",
        signatureHeader: validSig,
        apiKey,
      })
    ).toBe(false);
  });
});
