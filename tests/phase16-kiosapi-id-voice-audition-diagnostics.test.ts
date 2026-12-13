import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  classifyVoiceProviderError,
  KiosApiIdAdapter,
  mapHttpErrorToProviderError,
  ProviderError,
} from "@/lib/providers";
import { formatVoiceAuditionErrorMessage } from "@/lib/voice/approval-workflow";

const mockRequireVerifiedOwnerApi = vi.fn();
const mockRunAndPersistVoiceAudition = vi.fn();
const mockLoadVoiceStudioState = vi.fn();

vi.mock("@/lib/supabase/owner-auth", () => ({
  requireVerifiedOwnerApi: (...args: unknown[]) => mockRequireVerifiedOwnerApi(...args),
}));

vi.mock("@/lib/voice/voice-repository", () => ({
  runAndPersistVoiceAudition: (...args: unknown[]) => mockRunAndPersistVoiceAudition(...args),
  loadVoiceStudioState: (...args: unknown[]) => mockLoadVoiceStudioState(...args),
}));

const OWNER_ID = "00000000-0000-4000-8000-000000000001";

describe("Phase 16 — Kiosapi.id Live Voice Audition Diagnostics, Audio Validation & Error Classification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SHAA_ENABLE_PAID_VOICE_GENERATION = "true";
    mockRequireVerifiedOwnerApi.mockResolvedValue({
      ok: true,
      ownerId: OWNER_ID,
      email: "owner@shaaproduction.local",
    });
  });

  it("1. classifies all 8 distinct failure categories with sanitized diagnostics and zero secret leakage", () => {
    const cases: Array<{
      name: string;
      err: ProviderError;
      expectedCategory: string;
    }> = [
      {
        name: "invalid API key (401)",
        err: mapHttpErrorToProviderError({
          provider: "kiosapi_id",
          status: 401,
          bodyText: JSON.stringify({
            error: {
              message: "Invalid key kios_live_supersecret1234567890",
              code: "authentication_error",
            },
          }),
          endpoint: "https://api.kiosapi.id/v1/audio/speech",
          modelId: "minimax/speech-2.8-turbo",
          requestId: "req-auth-1",
          durationMs: 120,
        }),
        expectedCategory: "invalid_api_key",
      },
      {
        name: "invalid model (404 / model_not_found)",
        err: mapHttpErrorToProviderError({
          provider: "kiosapi_id",
          status: 400,
          bodyText: JSON.stringify({
            error: { message: "Model does not exist", code: "model_not_found" },
          }),
          endpoint: "https://api.kiosapi.id/v1/audio/speech",
          modelId: "minimax/speech-2.8-turbo",
        }),
        expectedCategory: "invalid_model",
      },
      {
        name: "invalid voice ID (400 voice_id)",
        err: mapHttpErrorToProviderError({
          provider: "kiosapi_id",
          status: 400,
          bodyText: JSON.stringify({
            error: { message: "Unknown voice_id supplied", code: "invalid_voice_id" },
          }),
          endpoint: "https://api.kiosapi.id/v1/audio/speech",
          modelId: "minimax/speech-2.8-turbo",
        }),
        expectedCategory: "invalid_voice_id",
      },
      {
        name: "invalid request payload (400)",
        err: mapHttpErrorToProviderError({
          provider: "kiosapi_id",
          status: 400,
          bodyText: JSON.stringify({
            error: { message: "speed must be between 0.25 and 4", code: "invalid_request_error" },
          }),
          endpoint: "https://api.kiosapi.id/v1/audio/speech",
          modelId: "minimax/speech-2.8-turbo",
        }),
        expectedCategory: "invalid_request_payload",
      },
      {
        name: "insufficient balance (402)",
        err: mapHttpErrorToProviderError({
          provider: "kiosapi_id",
          status: 402,
          bodyText: JSON.stringify({
            error: { message: "Saldo tidak cukup", code: "insufficient_balance" },
          }),
          endpoint: "https://api.kiosapi.id/v1/audio/speech",
          modelId: "minimax/speech-2.8-turbo",
        }),
        expectedCategory: "insufficient_balance",
      },
      {
        name: "provider unavailable (502 upstream_unavailable)",
        err: mapHttpErrorToProviderError({
          provider: "kiosapi_id",
          status: 502,
          bodyText: JSON.stringify({
            error: {
              message: "Layanan model sedang bermasalah. Coba lagi nanti.",
              type: "upstream_error",
              code: "upstream_unavailable",
            },
          }),
          endpoint: "https://api.kiosapi.id/v1/audio/speech",
          modelId: "minimax/speech-2.8-turbo",
          requestId: "cf-ray-999",
          durationMs: 2450,
        }),
        expectedCategory: "provider_unavailable",
      },
      {
        name: "timeout (504)",
        err: mapHttpErrorToProviderError({
          provider: "kiosapi_id",
          status: 504,
          bodyText: JSON.stringify({
            error: { message: "Generation timed out", code: "generation_timeout" },
          }),
          endpoint: "https://api.kiosapi.id/v1/audio/speech",
          modelId: "minimax/speech-2.8-turbo",
        }),
        expectedCategory: "timeout",
      },
      {
        name: "invalid audio response",
        err: new ProviderError({
          provider: "kiosapi_id",
          code: "INVALID_AUDIO_RESPONSE",
          httpStatus: 502,
          endpoint: "https://api.kiosapi.id/v1/audio/speech",
          modelId: "minimax/speech-2.8-turbo",
          message: "Returned HTML instead of MP3",
        }),
        expectedCategory: "invalid_audio_response",
      },
    ];

    for (const c of cases) {
      const classified = classifyVoiceProviderError(c.err);
      expect(classified.category, c.name).toBe(c.expectedCategory);
      expect(c.err.message).not.toContain("kios_live_supersecret1234567890");
    }

    const upstream502 = cases[5]!.err;
    expect(upstream502.requestId).toBe("cf-ray-999");
    expect(upstream502.durationMs).toBe(2450);
    expect(upstream502.upstreamCode).toBe("upstream_unavailable");
  });

  it("2. rejects HTTP 200 HTML/JSON/corrupt bytes as INVALID_AUDIO_RESPONSE and enforces single attempt (no retry)", async () => {
    const htmlFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("<html>502 Bad Gateway</html>", {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "x-request-id": "req-html-200",
        },
      })
    );
    const adapter1 = new KiosApiIdAdapter({
      apiKey: "kios_live_mock_key_00001",
      fetchImpl: htmlFetch,
    });
    await expect(
      adapter1.synthesizeSpeech({
        model: "minimax/speech-2.8-turbo",
        input: "Tes audio validasi",
        voice: "Indonesian_CalmWoman",
        responseFormat: "mp3",
        speed: 1.0,
      })
    ).rejects.toMatchObject({
      code: "INVALID_AUDIO_RESPONSE",
      requestId: "req-html-200",
      retryable: false,
    });
    expect(htmlFetch).toHaveBeenCalledTimes(1);

    // Random non-MP3 bytes disguised as audio/mpeg
    const corruptFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06]), {
        status: 200,
        headers: {
          "Content-Type": "audio/mpeg",
          "cf-ray": "ray-corrupt-1",
        },
      })
    );
    const adapter2 = new KiosApiIdAdapter({
      apiKey: "kios_live_mock_key_00002",
      fetchImpl: corruptFetch,
    });
    await expect(
      adapter2.synthesizeSpeech({
        model: "minimax/speech-2.8-turbo",
        input: "Tes audio korup",
        voice: "Indonesian_CalmWoman",
        responseFormat: "mp3",
        speed: 1.0,
      })
    ).rejects.toMatchObject({
      code: "INVALID_AUDIO_RESPONSE",
      requestId: "ray-corrupt-1",
    });
    expect(corruptFetch).toHaveBeenCalledTimes(1);

    // Valid MPEG sync MP3 (0xFF 0xFB) passes cleanly and preserves requestId & actualCostIdr
    const validMp3Fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00]), {
        status: 200,
        headers: {
          "Content-Type": "audio/mpeg",
          "x-request-id": "req-mp3-ok",
          "X-Kiosapi-Cost-IDR": "2500",
          "X-Kiosapi-Balance-IDR": "397000",
        },
      })
    );
    const adapter3 = new KiosApiIdAdapter({
      apiKey: "kios_live_mock_key_00003",
      fetchImpl: validMp3Fetch,
    });
    const okRes = await adapter3.synthesizeSpeech({
      model: "minimax/speech-2.8-turbo",
      input: "Halo dunia SHAA Productions.",
      voice: "Indonesian_CalmWoman",
      responseFormat: "mp3",
      speed: 1.0,
    });
    expect(okRes.requestId).toBe("req-mp3-ok");
    expect(okRes.actualCostIdr).toBe(2500);
    expect(okRes.remainingBalanceIdr).toBe(397000);
    expect(validMp3Fetch).toHaveBeenCalledTimes(1);
  });

  it("3. POST /api/voice/auditions maps ProviderError codes to accurate HTTP statuses and returns structured diagnostics", async () => {
    const { POST } = await import("@/app/api/voice/auditions/route");

    mockRunAndPersistVoiceAudition.mockRejectedValueOnce(
      mapHttpErrorToProviderError({
        provider: "kiosapi_id",
        status: 502,
        bodyText: JSON.stringify({
          error: {
            message: "Layanan model sedang bermasalah. Coba lagi nanti.",
            type: "upstream_error",
            code: "upstream_unavailable",
          },
        }),
        endpoint: "https://api.kiosapi.id/v1/audio/speech",
        modelId: "minimax/speech-2.8-turbo",
        requestId: "req-502-trace",
        durationMs: 1850,
      })
    );

    const res502 = await POST(
      new NextRequest("http://localhost/api/voice/auditions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          characterSlug: "vara",
          characterName: "Vara",
          voiceId: "Indonesian_CalmWoman",
          modelId: "minimax/speech-2.8-turbo",
          sampleType: "character_script",
          scriptText: "Tenang saja, kita masih punya cukup waktu bersama.",
          language: "id",
          speed: 1.0,
          executionMode: "live_paid",
        }),
      })
    );

    expect(res502.status).toBe(502);
    const json502 = (await res502.json()) as {
      error: string;
      code: string;
      errorCategory: string;
      diagnostics: Record<string, unknown>;
    };
    expect(json502.code).toBe("UPSTREAM_UNAVAILABLE");
    expect(json502.errorCategory).toBe("provider_unavailable");
    expect(json502.diagnostics).toMatchObject({
      provider: "kiosapi_id",
      endpoint: "https://api.kiosapi.id/v1/audio/speech",
      modelId: "minimax/speech-2.8-turbo",
      httpStatus: 502,
      upstreamCode: "upstream_unavailable",
      requestId: "req-502-trace",
      durationMs: 1850,
      characterSlug: "vara",
      voiceId: "Indonesian_CalmWoman",
    });

    const formatted = formatVoiceAuditionErrorMessage(json502, res502.status, "id");
    expect(formatted).toContain("HTTP 502");
    expect(formatted).toContain("upstream_unavailable");
    expect(formatted).toContain("req-502-trace");
    expect(formatted).toContain("minimax/speech-2.8-turbo");
  });

  it("4. runAndPersistVoiceAudition logs sanitized 502 failure to provider_logs without inserting voice_auditions or mutating voice_profiles", async () => {
    const providerLogSpy = vi.fn().mockResolvedValue(undefined);
    const dbInsertSpy = vi.fn();
    const storageUploadSpy = vi.fn();

    vi.resetModules();
    vi.doUnmock("@/lib/voice/voice-repository");
    vi.doMock("@/lib/supabase/server", () => ({
      createSupabaseServerClient: async () => null,
      createSupabaseAdminClient: () => ({
        from: (table: string) => ({
          insert: (...args: unknown[]) => {
            dbInsertSpy(table, ...args);
            return { select: () => ({ single: async () => ({ data: null, error: null }) }) };
          },
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
              }),
            }),
          }),
        }),
        storage: {
          from: () => ({ upload: storageUploadSpy }),
        },
      }),
    }));

    const failedSynth = vi.fn();
    vi.doMock("@/lib/providers", async (importOriginal) => {
      const actual = (await importOriginal()) as Record<string, unknown>;
      return {
        ...actual,
        createKiosApiIdAdapter: () => ({ synthesizeSpeech: failedSynth }),
        recordProviderLog: (...args: unknown[]) => providerLogSpy(...args),
        recordCostEntry: vi.fn(),
      };
    });

    const freshProviders = await import("@/lib/providers");
    failedSynth.mockRejectedValueOnce(
      freshProviders.mapHttpErrorToProviderError({
        provider: "kiosapi_id",
        status: 502,
        bodyText: JSON.stringify({
          error: {
            message: "Layanan model sedang bermasalah. Coba lagi nanti.",
            type: "upstream_unavailable",
            code: "upstream_unavailable",
          },
        }),
        endpoint: "https://api.kiosapi.id/v1/audio/speech",
        modelId: "minimax/speech-2.8-turbo",
        requestId: "a6943547283bc241-SIN",
        durationMs: 3303,
      })
    );

    const { runAndPersistVoiceAudition } = await import("@/lib/voice/voice-repository");
    await expect(
      runAndPersistVoiceAudition(OWNER_ID, {
        characterSlug: "neoz",
        characterName: "Neoz",
        voiceId: "Indonesian_BossyLeader",
        modelId: "minimax/speech-2.8-turbo",
        sampleType: "character_script",
        scriptText: "Jangan bergerak gegabah. Bayangan di balik gerbang itu bukan sekadar ilusi.",
        language: "id",
        speed: 0.94,
        executionMode: "live_paid",
      })
    ).rejects.toMatchObject({
      code: "UPSTREAM_UNAVAILABLE",
      httpStatus: 502,
      upstreamCode: "upstream_unavailable",
      requestId: "a6943547283bc241-SIN",
    });

    expect(failedSynth).toHaveBeenCalledTimes(1);
    expect(storageUploadSpy).not.toHaveBeenCalled();
    expect(dbInsertSpy).not.toHaveBeenCalled();
    expect(providerLogSpy).toHaveBeenCalledTimes(1);
    expect(providerLogSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: OWNER_ID,
        provider: "kiosapi_id",
        endpoint: "https://api.kiosapi.id/v1/audio/speech",
        httpMethod: "POST",
        httpStatus: 502,
        modelId: "minimax/speech-2.8-turbo",
        durationMs: 3303,
        success: false,
        metadata: expect.objectContaining({
          event: "voice_audition_live_failed",
          errorCategory: "provider_unavailable",
          upstreamCode: "upstream_unavailable",
          requestId: "a6943547283bc241-SIN",
          characterSlug: "neoz",
          voiceId: "Indonesian_BossyLeader",
        }),
      })
    );
  });
});
