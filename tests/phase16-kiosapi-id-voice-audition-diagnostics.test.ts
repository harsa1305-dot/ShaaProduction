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

    vi.doUnmock("@/lib/providers");
    vi.doUnmock("@/lib/supabase/server");
    vi.doMock("@/lib/voice/voice-repository", () => ({
      runAndPersistVoiceAudition: (...args: unknown[]) => mockRunAndPersistVoiceAudition(...args),
      loadVoiceStudioState: (...args: unknown[]) => mockLoadVoiceStudioState(...args),
    }));
    vi.resetModules();
  });

  it("5. captures cf-ray, x-request-id, X-Kiosapi-Cost-IDR, X-Kiosapi-Balance-IDR & sanitized body on 502 Grok TTS failure without claiming zero cost", async () => {
    const fetch502 = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            message: "Layanan model sedang bermasalah. Coba lagi nanti.",
            type: "upstream_error",
            code: "upstream_unavailable",
          },
        }),
        {
          status: 502,
          headers: {
            "Content-Type": "application/json",
            "x-request-id": "req-grok-502-xyz",
            "cf-ray": "a69814f40ddd5fff-SIN",
            "X-Kiosapi-Cost-IDR": "0",
            "X-Kiosapi-Balance-IDR": "398000",
          },
        }
      )
    );

    const adapter = new KiosApiIdAdapter({
      apiKey: "kios_live_secret_do_not_leak_9999",
      fetchImpl: fetch502,
    });

    let caught: unknown;
    try {
      await adapter.synthesizeSpeech({
        model: "xai/grok-tts",
        input: "Tes diagnostik Grok TTS 502.",
        voice: "leo",
        language: "id",
        responseFormat: "mp3",
        speed: 0.94,
      });
    } catch (err) {
      caught = err;
    }

    // Strict maxAttempts=1: ZERO auto-retry and ZERO MiniMax fallback
    expect(fetch502).toHaveBeenCalledTimes(1);
    expect(caught).toBeInstanceOf(ProviderError);
    const pe = caught as ProviderError;
    expect(pe.code).toBe("UPSTREAM_UNAVAILABLE");
    expect(pe.httpStatus).toBe(502);
    expect(pe.modelId).toBe("xai/grok-tts");
    expect(pe.requestId).toBe("req-grok-502-xyz");
    expect(pe.cfRay).toBe("a69814f40ddd5fff-SIN");
    expect(pe.billedCostIdrHeader).toBe(0);
    expect(pe.remainingBalanceIdrHeader).toBe(398000);
    expect(pe.responseOrigin).toBe("provider_gateway");
    expect(pe.upstreamBodySnippet).toContain("upstream_unavailable");
    expect(pe.message).not.toContain("kios_live_secret_do_not_leak_9999");

    const classified = classifyVoiceProviderError(pe);
    expect(classified.category).toBe("provider_unavailable");
    expect(classified.hintId).toContain("xai/grok-tts");
    expect(classified.hintId).not.toContain("tidak ditagih bila gagal");
    expect(classified.hintId).toContain("tanpa fallback ke MiniMax");
  });

  it("6. distinguishes all 5 core categories: upstream 502, timeout 504, invalid request 400, insufficient balance 402, and internal app error 500", async () => {
    const internalErr = new ProviderError({
      provider: "supabase",
      code: "UNKNOWN_ERROR",
      httpStatus: 500,
      endpoint: "voice_auditions.insert",
      modelId: "xai/grok-tts",
      responseOrigin: "shaa_application",
      message: "Database write failed after synthesis",
    });

    const cInternal = classifyVoiceProviderError(internalErr);
    expect(cInternal.category).toBe("internal_application_error");
    expect(cInternal.labelId).toContain("Kesalahan Internal Aplikasi");

    const { POST } = await import("@/app/api/voice/auditions/route");
    mockRunAndPersistVoiceAudition.mockRejectedValueOnce(new Error("Unexpected internal failure"));
    const res500 = await POST(
      new NextRequest("http://localhost/api/voice/auditions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          characterSlug: "neoz",
          characterName: "Neoz",
          voiceId: "leo",
          modelId: "xai/grok-tts",
          sampleType: "character_script",
          scriptText: "Jangan bergerak gegabah di dekat gerbang itu.",
          language: "id",
          speed: 0.94,
          executionMode: "live_paid",
        }),
      })
    );
    expect(res500.status).toBe(500);
    const json500 = (await res500.json()) as {
      code: string;
      errorCategory: string;
      diagnostics: { responseOrigin: string; labelId: string };
    };
    expect(json500.errorCategory).toBe("internal_application_error");
    expect(json500.diagnostics.responseOrigin).toBe("shaa_application");
    expect(json500.diagnostics.labelId).toContain("Kesalahan Internal Aplikasi");

    // Verify formatVoiceAuditionErrorMessage includes distinct cf-ray & X-Kiosapi-Cost-IDR
    const formatted = formatVoiceAuditionErrorMessage(
      {
        error: "kiosapi_id upstream error (502): Layanan model sedang bermasalah.",
        errorCategory: "provider_unavailable",
        diagnostics: {
          modelId: "xai/grok-tts",
          httpStatus: 502,
          upstreamCode: "upstream_unavailable",
          requestId: "req-1",
          cfRay: "ray-999-SIN",
          billedCostIdrHeader: 500,
          durationMs: 3200,
          labelId: "Provider Upstream Bermasalah (HTTP 502)",
          hintId: "Periksa GET /v1/saldo.",
        },
      },
      502,
      "id"
    );
    expect(formatted).toContain("reqId: req-1");
    expect(formatted).toContain("cf-ray: ray-999-SIN");
    expect(formatted).toContain("X-Kiosapi-Cost-IDR: Rp 500");
    expect(formatted).toContain("xai/grok-tts");
  });

  it("7. POST /api/production/voice/synthesize returns distinct HTTP codes & sanitized diagnostics for 502, 504, 402, 400, and 500", async () => {
    const { handleProductionVoiceSynthesize } = await import(
      "@/lib/voice/production-tts-handler"
    );
    const { KiosApiIdAdapter: FreshKiosApiIdAdapter } = await import("@/lib/providers");
    const { InMemoryAudioTakeStore } = await import("@/lib/voice");

    const logSpy = vi.fn().mockResolvedValue(undefined);
    const PROJECT_ID = "00000000-0000-4000-8000-0000000000aa";

    const makeReq = (lineId: string) =>
      new NextRequest("http://localhost/api/production/voice/synthesize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          dialogueLineId: lineId,
          characterSlug: "neoz",
          text: "Tetap di belakangku sekarang.",
          language: "id",
          modelId: "xai/grok-tts",
          voiceId: "leo",
          responseFormat: "mp3",
          startOffsetSeconds: 0,
        }),
      });

    const makeDeps = (fetchImpl: typeof fetch) => ({
      requireOwner: async () => ({
        ok: true as const,
        ownerId: OWNER_ID,
        ownerEmail: "owner@shaaproduction.local",
      }),
      checkRateLimit: () => ({ allowed: true, limit: 10, remaining: 10, retryAfterSec: 0 }),
      allowPaidVoiceGeneration: true,
      resolveApprovedVoice: async () => ({
        speakerSlug: "neoz",
        speakerName: "Neoz",
        isNpc: false,
        voiceProfileId: "00000000-0000-4000-8000-0000000000bb",
        voiceProfileVersion: 2,
        voiceId: "leo" as const,
        modelId: "xai/grok-tts" as const,
        approvedAt: "2026-12-13T12:50:00Z",
        approvedSpeed: 0.94,
        baselineSpeed: 0.94,
      }),
      createStore: () => new InMemoryAudioTakeStore(),
      createAdapter: () =>
        new FreshKiosApiIdAdapter({
          apiKey: "kios_live_secret_prod_tts_key",
          fetchImpl,
        }),
      recordLog: logSpy,
      shouldPersistLogs: () => true,
    });

    // 502 upstream_unavailable
    const fetch502 = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            message: "Layanan model sedang bermasalah. Coba lagi nanti.",
            code: "upstream_unavailable",
          },
        }),
        {
          status: 502,
          headers: {
            "x-request-id": "req-prod-502",
            "cf-ray": "ray-prod-502-IAD",
            "X-Kiosapi-Balance-IDR": "398000",
          },
        }
      )
    );
    const res502 = await handleProductionVoiceSynthesize(makeReq("line-502"), makeDeps(fetch502));
    expect(res502.status).toBe(502);
    expect(fetch502).toHaveBeenCalledTimes(1);
    const body502 = (await res502.json()) as {
      errorCategory: string;
      diagnostics: Record<string, unknown>;
    };
    expect(body502.errorCategory).toBe("provider_unavailable");
    expect(body502.diagnostics).toMatchObject({
      modelId: "xai/grok-tts",
      httpStatus: 502,
      upstreamCode: "upstream_unavailable",
      requestId: "req-prod-502",
      cfRay: "ray-prod-502-IAD",
      responseOrigin: "provider_gateway",
      remainingBalanceIdrHeader: 398000,
    });
    expect(logSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provider: "kiosapi_id",
        httpStatus: 502,
        modelId: "xai/grok-tts",
        success: false,
        metadata: expect.objectContaining({
          event: "production_voice_tts_failed",
          errorCategory: "provider_unavailable",
          requestId: "req-prod-502",
          cfRay: "ray-prod-502-IAD",
          responseOrigin: "provider_gateway",
        }),
      })
    );

    // 504 timeout
    const fetch504 = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({ error: { message: "Timeout", code: "generation_timeout" } }),
        { status: 504, headers: { "cf-ray": "ray-prod-504-IAD" } }
      )
    );
    const res504 = await handleProductionVoiceSynthesize(makeReq("line-504"), makeDeps(fetch504));
    expect(res504.status).toBe(504);
    expect(fetch504).toHaveBeenCalledTimes(1);
    expect(((await res504.json()) as { errorCategory: string }).errorCategory).toBe("timeout");

    // 402 insufficient balance
    const fetch402 = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({ error: { message: "Saldo tidak cukup", code: "insufficient_balance" } }),
        { status: 402 }
      )
    );
    const res402 = await handleProductionVoiceSynthesize(makeReq("line-402"), makeDeps(fetch402));
    expect(res402.status).toBe(402);
    expect(((await res402.json()) as { errorCategory: string }).errorCategory).toBe(
      "insufficient_balance"
    );

    // 400 invalid request
    const fetch400 = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({ error: { message: "Bad parameter", code: "invalid_request_error" } }),
        { status: 400 }
      )
    );
    const res400 = await handleProductionVoiceSynthesize(makeReq("line-400"), makeDeps(fetch400));
    expect(res400.status).toBe(400);
    expect(((await res400.json()) as { errorCategory: string }).errorCategory).toBe(
      "invalid_request_payload"
    );

    // 500 internal application error (non-ProviderError thrown by store)
    const res500 = await handleProductionVoiceSynthesize(makeReq("line-500"), {
      ...makeDeps(fetch502),
      createStore: () => {
        throw new Error("Simulated unexpected internal error");
      },
    });
    expect(res500.status).toBe(500);
    const body500 = (await res500.json()) as {
      errorCategory: string;
      diagnostics: { responseOrigin: string };
    };
    expect(body500.errorCategory).toBe("internal_application_error");
    expect(body500.diagnostics.responseOrigin).toBe("shaa_application");
  });
});
