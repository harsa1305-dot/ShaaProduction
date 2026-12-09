import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  KiosApiIdVerificationResult,
  KiosApiVerificationResult,
  SumopodVerificationResult,
} from "@/lib/providers";

const mockRequireVerifiedOwnerApi = vi.fn();
const mockRecordProviderLog = vi.fn();
const mockSumopodVerify = vi.fn<() => Promise<SumopodVerificationResult>>();
const mockKiosApiVerify = vi.fn<() => Promise<KiosApiVerificationResult>>();
const mockKiosApiIdVerify = vi.fn<() => Promise<KiosApiIdVerificationResult>>();

vi.mock("@/lib/supabase/owner-auth", () => ({
  requireVerifiedOwnerApi: () => mockRequireVerifiedOwnerApi(),
}));

vi.mock("@/lib/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/providers")>();
  return {
    ...actual,
    createSumopodAdapter: () => ({ verifyConnection: mockSumopodVerify }),
    createKiosApiAdapter: () => ({ verifyConnection: mockKiosApiVerify }),
    createKiosApiIdAdapter: () => ({ verifyConnection: mockKiosApiIdVerify }),
    recordProviderLog: (...args: unknown[]) => mockRecordProviderLog(...args),
  };
});

import { POST } from "@/app/api/providers/verify/route";
import {
  KiosApiIdAdapter,
  KiosApiMiniMaxAdapter,
  SumopodDeepSeekAdapter,
} from "@/lib/providers";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";

const ENV_KEYS = [
  "NODE_ENV",
  "VERCEL",
  "VERCEL_ENV",
  "VERCEL_TARGET_ENV",
  "VERCEL_GIT_COMMIT_REF",
  "SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_SECRET_KEY",
  "DEEPSEEK_API_KEY",
  "DEEPSEEK_MODEL",
  "MINIMAX_API_KEY",
  "MINIMAX_MODEL",
  "KIOS_ID_API_KEY",
] as const;

const envRef = process.env as Record<string, string | undefined>;
const savedEnv: Record<string, string | undefined> = {};

function makeSuccessResults() {
  const sumopod: SumopodVerificationResult = {
    ok: true,
    provider: "sumopod",
    baseUrl: "https://ai.sumopod.com/v1",
    configuredModel: "deepseek-v4.1-flash-1017",
    configuredModelFound: true,
    totalModelsAvailable: 12,
    matchingDeepSeekModels: ["deepseek-v4.1-flash-1017"],
    suggestedModelId: "deepseek-v4.1-flash-1017",
    durationMs: 42,
  };
  const kiosapi: KiosApiVerificationResult = {
    ok: true,
    provider: "kiosapi",
    baseUrl: "https://kiosapi.com/v1",
    configuredModel: "MiniMax-H3",
    configuredModelFound: true,
    totalModelsAvailable: 8,
    availableVideoModels: ["MiniMax-H3"],
    availableImageModels: [],
    autoGroupImageCapable: false,
    tokenGroupHint: null,
    durationMs: 55,
  };
  const kiosapiId: KiosApiIdVerificationResult = {
    ok: true,
    provider: "kiosapi_id",
    baseUrl: "https://api.kiosapi.id/v1",
    role: { voiceEngine: "primary", videoEngine: "secondary_fallback" },
    totalModelsAvailable: 40,
    ttsModels: {
      turboId: "minimax/speech-2.8-turbo",
      turboFound: true,
      turboHealth: "operational",
      hdId: "minimax/speech-2.8-hd",
      hdFound: true,
      hdHealth: "operational",
    },
    videoModels: {
      t2vId: "minimax/h3",
      t2vFound: true,
      t2vOptions: ["768p", "2k"],
      t2vHealth: "operational",
      i2vId: "minimax/h3-i2v",
      i2vFound: true,
      i2vOptions: ["768p", "2k"],
      i2vHealth: "operational",
    },
    verifiedIndonesianPresetsCount: 9,
    balance: {
      balanceRupiah: 50000,
      bonusTokens: 0,
      monthlyCapRupiah: null,
      monthSpendRupiah: 0,
      durationMs: 18,
    },
    tier: {
      tier: "standard",
      discountPct: 0,
      effectiveDiscountPct: 0,
      monthSpendRupiah: 0,
      prevMonthSpendRupiah: 0,
      nextTier: null,
      durationMs: 15,
    },
    durationMs: 61,
  };
  return { sumopod, kiosapi, kiosapiId };
}

function makeFailureResults() {
  const sumopod: SumopodVerificationResult = {
    ok: false,
    provider: "sumopod",
    baseUrl: "https://ai.sumopod.com/v1",
    configuredModel: "deepseek-v4.1-flash-1017",
    configuredModelFound: false,
    totalModelsAvailable: 0,
    matchingDeepSeekModels: [],
    suggestedModelId: null,
    durationMs: 31,
    error: { code: "NETWORK_ERROR", message: "Upstream unavailable", httpStatus: 503 },
  };
  const kiosapi: KiosApiVerificationResult = {
    ok: false,
    provider: "kiosapi",
    baseUrl: "https://kiosapi.com/v1",
    configuredModel: "MiniMax-H3",
    configuredModelFound: false,
    totalModelsAvailable: 0,
    availableVideoModels: [],
    availableImageModels: [],
    autoGroupImageCapable: false,
    tokenGroupHint: null,
    durationMs: 28,
    error: { code: "AUTH_ERROR", message: "Unauthorized token", httpStatus: 401 },
  };
  const kiosapiId: KiosApiIdVerificationResult = {
    ok: false,
    provider: "kiosapi_id",
    baseUrl: "https://api.kiosapi.id/v1",
    role: { voiceEngine: "primary", videoEngine: "secondary_fallback" },
    totalModelsAvailable: 0,
    ttsModels: {
      turboId: "minimax/speech-2.8-turbo",
      turboFound: false,
      turboHealth: null,
      hdId: "minimax/speech-2.8-hd",
      hdFound: false,
      hdHealth: null,
    },
    videoModels: {
      t2vId: "minimax/h3",
      t2vFound: false,
      t2vOptions: [],
      t2vHealth: null,
      i2vId: "minimax/h3-i2v",
      i2vFound: false,
      i2vOptions: [],
      i2vHealth: null,
    },
    verifiedIndonesianPresetsCount: 9,
    balance: null,
    tier: null,
    durationMs: 19,
    error: { code: "AUTH_ERROR", message: "Invalid Kiosapi.id key", httpStatus: 401 },
  };
  return { sumopod, kiosapi, kiosapiId };
}

function setupMockSuccessAdapters() {
  const ok = makeSuccessResults();
  mockSumopodVerify.mockResolvedValue(ok.sumopod);
  mockKiosApiVerify.mockResolvedValue(ok.kiosapi);
  mockKiosApiIdVerify.mockResolvedValue(ok.kiosapiId);
  return ok;
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of ENV_KEYS) {
    savedEnv[key] = envRef[key];
  }
  envRef.NODE_ENV = "test";
  delete envRef.VERCEL;
  delete envRef.VERCEL_ENV;
  delete envRef.VERCEL_TARGET_ENV;
  delete envRef.VERCEL_GIT_COMMIT_REF;

  envRef.SUPABASE_URL = "https://mock-project.supabase.co";
  envRef.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_mock_key_123456";
  envRef.SUPABASE_SECRET_KEY = "sb_secret_mock_key_123456";
  envRef.DEEPSEEK_API_KEY = "mock-deepseek-key-123456";
  envRef.DEEPSEEK_MODEL = "deepseek-v4.1-flash-1017";
  envRef.MINIMAX_API_KEY = "mock-minimax-key-123456";
  envRef.MINIMAX_MODEL = "MiniMax-H3";
  envRef.KIOS_ID_API_KEY = "mock-kios-id-key-123456";

  mockRequireVerifiedOwnerApi.mockResolvedValue({
    ok: true,
    ownerId: OWNER_ID,
    ownerEmail: "owner@example.com",
  });
  mockRecordProviderLog.mockResolvedValue(undefined);
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete envRef[key];
    } else {
      envRef[key] = savedEnv[key];
    }
  }
});

describe("Preview-Safe Fail-Closed Provider Verification (/api/providers/verify)", () => {
  it("1. fails closed with zero logs when VERCEL_ENV is missing under NODE_ENV=production (with or without VERCEL=1)", async () => {
    setupMockSuccessAdapters();

    // Case 1a: Vercel Preview with System Environment Variables disabled (VERCEL & VERCEL_ENV both absent)
    envRef.NODE_ENV = "production";
    delete envRef.VERCEL;
    delete envRef.VERCEL_ENV;
    delete envRef.VERCEL_TARGET_ENV;

    const resWithoutVercelFlag = await POST();
    expect(resWithoutVercelFlag.status).toBe(200);
    expect(mockSumopodVerify).toHaveBeenCalledTimes(1);
    expect(mockKiosApiVerify).toHaveBeenCalledTimes(1);
    expect(mockKiosApiIdVerify).toHaveBeenCalledTimes(1);
    expect(mockRecordProviderLog).not.toHaveBeenCalled();

    // Case 1b: VERCEL=1 with missing VERCEL_ENV under NODE_ENV=production
    envRef.VERCEL = "1";
    const resWithVercelFlag = await POST();
    expect(resWithVercelFlag.status).toBe(200);
    expect(mockRecordProviderLog).not.toHaveBeenCalled();
  });

  it("2. fails closed with zero logs for unknown VERCEL_ENV values (staging, qa, custom) regardless of VERCEL flag", async () => {
    setupMockSuccessAdapters();
    envRef.NODE_ENV = "development";

    for (const unknownEnv of ["staging", "qa", "custom", " STAGING ", "QA"]) {
      delete envRef.VERCEL;
      envRef.VERCEL_ENV = unknownEnv;
      delete envRef.VERCEL_TARGET_ENV;

      const res = await POST();
      expect(res.status).toBe(200);
      expect(mockRecordProviderLog).not.toHaveBeenCalled();
    }
  });

  it("3. fails closed with zero logs for unknown VERCEL_TARGET_ENV values", async () => {
    setupMockSuccessAdapters();
    envRef.NODE_ENV = "development";

    for (const unknownTarget of ["staging", "qa", "custom", " Preview ", "preprod"]) {
      delete envRef.VERCEL;
      delete envRef.VERCEL_ENV;
      envRef.VERCEL_TARGET_ENV = unknownTarget;

      const res = await POST();
      expect(res.status).toBe(200);
      expect(mockRecordProviderLog).not.toHaveBeenCalled();

      // Even if VERCEL_ENV is "development", an unknown VERCEL_TARGET_ENV must fail closed
      envRef.VERCEL_ENV = "development";
      const resWithDev = await POST();
      expect(resWithDev.status).toBe(200);
      expect(mockRecordProviderLog).not.toHaveBeenCalled();
    }
  });

  it("4. preserves local logging when VERCEL_ENV=development (non-Vercel local dev) and blocks when VERCEL=1", async () => {
    setupMockSuccessAdapters();
    envRef.NODE_ENV = "development";
    envRef.VERCEL_ENV = "development";
    delete envRef.VERCEL;
    delete envRef.VERCEL_TARGET_ENV;

    const resLocal = await POST();
    expect(resLocal.status).toBe(200);
    expect(mockRecordProviderLog).toHaveBeenCalledTimes(3);

    // Explicitly normalized whitespace/casing for local development
    mockRecordProviderLog.mockClear();
    envRef.VERCEL_ENV = " Development ";
    envRef.VERCEL_TARGET_ENV = " development ";
    const resLocalCased = await POST();
    expect(resLocalCased.status).toBe(200);
    expect(mockRecordProviderLog).toHaveBeenCalledTimes(3);

    // When VERCEL=1 (e.g. vercel dev), condition B requires VERCEL !== "1" -> fail closed
    mockRecordProviderLog.mockClear();
    envRef.VERCEL = "1";
    envRef.VERCEL_ENV = "development";
    delete envRef.VERCEL_TARGET_ENV;
    const resVercelDev = await POST();
    expect(resVercelDev.status).toBe(200);
    expect(mockRecordProviderLog).not.toHaveBeenCalled();
  });

  it("5. preserves local logging with missing VERCEL_ENV/VERCEL_TARGET_ENV ONLY when NODE_ENV=development and VERCEL !== 1", async () => {
    setupMockSuccessAdapters();
    delete envRef.VERCEL_ENV;
    delete envRef.VERCEL_TARGET_ENV;

    // Local development (NODE_ENV=development, VERCEL unset) -> logs 3x
    envRef.NODE_ENV = "development";
    delete envRef.VERCEL;
    const resLocal = await POST();
    expect(resLocal.status).toBe(200);
    expect(mockRecordProviderLog).toHaveBeenCalledTimes(3);

    // NODE_ENV=production without VERCEL_ENV -> 0 logs (fail closed)
    mockRecordProviderLog.mockClear();
    envRef.NODE_ENV = "production";
    delete envRef.VERCEL;
    const resProdNoEnv = await POST();
    expect(resProdNoEnv.status).toBe(200);
    expect(mockRecordProviderLog).not.toHaveBeenCalled();

    // VERCEL=1 without VERCEL_ENV even under NODE_ENV=development -> 0 logs (fail closed)
    mockRecordProviderLog.mockClear();
    envRef.NODE_ENV = "development";
    envRef.VERCEL = "1";
    const resVercelNoEnv = await POST();
    expect(resVercelNoEnv.status).toBe(200);
    expect(mockRecordProviderLog).not.toHaveBeenCalled();
  });

  it("6. preserves exact Production logging (3 logs on success and failure) with whitespace/casing normalization and branch independence", async () => {
    envRef.NODE_ENV = "production";
    envRef.VERCEL = "1";
    envRef.VERCEL_ENV = " PRODUCTION ";
    envRef.VERCEL_TARGET_ENV = " Production ";
    // Branch name must never suppress explicit Production logging
    envRef.VERCEL_GIT_COMMIT_REF = "phase4/anime-production";

    setupMockSuccessAdapters();

    const resOk = await POST();
    const bodyOk = await resOk.json();

    expect(resOk.status).toBe(200);
    expect(bodyOk.runtimeEnvironment).toBe("vercel_production");
    expect(mockRecordProviderLog).toHaveBeenCalledTimes(3);
    expect(mockRecordProviderLog).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        userId: OWNER_ID,
        provider: "sumopod",
        endpoint: "https://ai.sumopod.com/v1/models",
        httpMethod: "GET",
        httpStatus: 200,
        success: true,
      })
    );
    expect(mockRecordProviderLog).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        userId: OWNER_ID,
        provider: "kiosapi",
        endpoint: "https://kiosapi.com/v1/models",
        httpMethod: "GET",
        httpStatus: 200,
        success: true,
      })
    );
    expect(mockRecordProviderLog).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        userId: OWNER_ID,
        provider: "kiosapi_id",
        endpoint: "https://api.kiosapi.id/v1/models",
        httpMethod: "GET",
        httpStatus: 200,
        success: true,
      })
    );

    // Production with empty VERCEL_TARGET_ENV on failure path -> still logs 3x
    mockRecordProviderLog.mockClear();
    delete envRef.VERCEL_TARGET_ENV;
    envRef.VERCEL_ENV = "production";
    const fail = makeFailureResults();
    mockSumopodVerify.mockResolvedValue(fail.sumopod);
    mockKiosApiVerify.mockResolvedValue(fail.kiosapi);
    mockKiosApiIdVerify.mockResolvedValue(fail.kiosapiId);

    const resFail = await POST();
    expect(resFail.status).toBe(200);
    expect(mockRecordProviderLog).toHaveBeenCalledTimes(3);
    expect(mockRecordProviderLog).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ provider: "sumopod", httpStatus: 503, success: false })
    );
    expect(mockRecordProviderLog).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ provider: "kiosapi", httpStatus: 401, success: false })
    );
    expect(mockRecordProviderLog).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ provider: "kiosapi_id", httpStatus: 401, success: false })
    );
  });

  it("7. fails closed with zero logs on conflicting environment indicators (e.g. VERCEL_ENV=production + VERCEL_TARGET_ENV=preview)", async () => {
    setupMockSuccessAdapters();
    envRef.NODE_ENV = "production";
    envRef.VERCEL = "1";

    const conflictingPairs: Array<{ vercelEnv: string; targetEnv: string }> = [
      { vercelEnv: "production", targetEnv: "preview" },
      { vercelEnv: "PRODUCTION", targetEnv: " Preview " },
      { vercelEnv: "production", targetEnv: "staging" },
      { vercelEnv: "production", targetEnv: "development" },
      { vercelEnv: "preview", targetEnv: "production" },
    ];

    for (const pair of conflictingPairs) {
      envRef.VERCEL_ENV = pair.vercelEnv;
      envRef.VERCEL_TARGET_ENV = pair.targetEnv;

      const res = await POST();
      expect(res.status).toBe(200);
      expect(mockRecordProviderLog).not.toHaveBeenCalled();
    }
  });

  it("8. logs only configured providers in Production and zero providers in Preview under partial provider configuration", async () => {
    setupMockSuccessAdapters();
    delete envRef.DEEPSEEK_API_KEY;
    delete envRef.KIOS_ID_API_KEY;
    // Only MINIMAX_API_KEY (kiosapi) remains configured

    // Production: only kiosapi verified & logged (1 log total)
    envRef.NODE_ENV = "production";
    envRef.VERCEL = "1";
    envRef.VERCEL_ENV = "production";
    delete envRef.VERCEL_TARGET_ENV;

    const prodRes = await POST();
    const prodBody = await prodRes.json();
    expect(prodRes.status).toBe(200);
    expect(mockSumopodVerify).not.toHaveBeenCalled();
    expect(mockKiosApiVerify).toHaveBeenCalledTimes(1);
    expect(mockKiosApiIdVerify).not.toHaveBeenCalled();
    expect(mockRecordProviderLog).toHaveBeenCalledTimes(1);
    expect(mockRecordProviderLog).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "kiosapi", httpStatus: 200, success: true })
    );
    expect(prodBody.connectionStatuses).toEqual({
      sumopod: "not_configured",
      kiosapi: "verified",
      kiosapi_id: "not_configured",
    });

    // Preview: only kiosapi verified, ZERO logs written
    vi.clearAllMocks();
    mockRequireVerifiedOwnerApi.mockResolvedValue({
      ok: true,
      ownerId: OWNER_ID,
      ownerEmail: "owner@example.com",
    });
    setupMockSuccessAdapters();
    envRef.VERCEL_ENV = "preview";

    const previewRes = await POST();
    const previewBody = await previewRes.json();
    expect(previewRes.status).toBe(200);
    expect(mockSumopodVerify).not.toHaveBeenCalled();
    expect(mockKiosApiVerify).toHaveBeenCalledTimes(1);
    expect(mockKiosApiIdVerify).not.toHaveBeenCalled();
    expect(mockRecordProviderLog).not.toHaveBeenCalled();
    expect(previewBody.connectionStatuses).toEqual({
      sumopod: "not_configured",
      kiosapi: "verified",
      kiosapi_id: "not_configured",
    });
  });

  it("9. preserves authentication and authorization guards (401, 403, and 503) with zero provider checks and zero logs", async () => {
    for (const env of ["preview", "production"] as const) {
      envRef.NODE_ENV = "production";
      envRef.VERCEL = "1";
      envRef.VERCEL_ENV = env;

      mockRequireVerifiedOwnerApi.mockResolvedValueOnce({
        ok: false,
        response: NextResponse.json({ error: "Unauthorized", code: "UNAUTHORIZED" }, { status: 401 }),
      });
      expect((await POST()).status).toBe(401);

      mockRequireVerifiedOwnerApi.mockResolvedValueOnce({
        ok: false,
        response: NextResponse.json({ error: "Forbidden", code: "OWNER_FORBIDDEN" }, { status: 403 }),
      });
      expect((await POST()).status).toBe(403);

      mockRequireVerifiedOwnerApi.mockResolvedValueOnce({
        ok: false,
        response: NextResponse.json(
          { error: "Unable to verify studio owner profile.", code: "OWNER_VERIFICATION_FAILED" },
          { status: 503 }
        ),
      });
      expect((await POST()).status).toBe(503);
    }

    expect(mockSumopodVerify).not.toHaveBeenCalled();
    expect(mockKiosApiVerify).not.toHaveBeenCalled();
    expect(mockKiosApiIdVerify).not.toHaveBeenCalled();
    expect(mockRecordProviderLog).not.toHaveBeenCalled();
  });

  it("10. skips recordProviderLog() in Preview on both successful and failed verification while still verifying all 3 providers", async () => {
    envRef.NODE_ENV = "production";
    envRef.VERCEL = "1";
    envRef.VERCEL_ENV = "preview";
    // Git branch name must never bypass Preview isolation
    envRef.VERCEL_GIT_COMMIT_REF = "main";

    setupMockSuccessAdapters();
    const resOk = await POST();
    const bodyOk = await resOk.json();

    expect(resOk.status).toBe(200);
    expect(mockSumopodVerify).toHaveBeenCalledTimes(1);
    expect(mockKiosApiVerify).toHaveBeenCalledTimes(1);
    expect(mockKiosApiIdVerify).toHaveBeenCalledTimes(1);
    expect(mockRecordProviderLog).not.toHaveBeenCalled();
    expect(bodyOk.runtimeEnvironment).toBe("vercel_preview");
    expect(bodyOk.billedCostUsd).toBe(0);
    expect(bodyOk.billedCostIdr).toBe(0);
    expect(bodyOk.connectionStatuses).toEqual({
      sumopod: "verified",
      kiosapi: "verified",
      kiosapi_id: "verified",
    });

    // Preview failure path (also test whitespace/casing normalization)
    envRef.VERCEL_ENV = " Preview ";
    const fail = makeFailureResults();
    mockSumopodVerify.mockResolvedValue(fail.sumopod);
    mockKiosApiVerify.mockResolvedValue(fail.kiosapi);
    mockKiosApiIdVerify.mockResolvedValue(fail.kiosapiId);

    const resFail = await POST();
    const bodyFail = await resFail.json();

    expect(resFail.status).toBe(200);
    expect(mockSumopodVerify).toHaveBeenCalledTimes(2);
    expect(mockKiosApiVerify).toHaveBeenCalledTimes(2);
    expect(mockKiosApiIdVerify).toHaveBeenCalledTimes(2);
    expect(mockRecordProviderLog).not.toHaveBeenCalled();
    expect(bodyFail.connectionStatuses).toEqual({
      sumopod: "provider_unavailable",
      kiosapi: "unauthorized",
      kiosapi_id: "unauthorized",
    });
  });

  it("11. keeps API response JSON structure and payloads identical between Preview and Production", async () => {
    setupMockSuccessAdapters();
    envRef.NODE_ENV = "production";
    envRef.VERCEL = "1";

    envRef.VERCEL_ENV = "preview";
    delete envRef.VERCEL_TARGET_ENV;
    const previewBody = await (await POST()).json();

    envRef.VERCEL_ENV = "production";
    const prodBody = await (await POST()).json();

    expect(Object.keys(previewBody).sort()).toEqual(Object.keys(prodBody).sort());
    expect(Object.keys(previewBody.connectionStatuses).sort()).toEqual(
      Object.keys(prodBody.connectionStatuses).sort()
    );
    expect(Object.keys(previewBody.kiosapiIdDiagnosis).sort()).toEqual(
      Object.keys(prodBody.kiosapiIdDiagnosis).sort()
    );
    expect(previewBody.sumopod).toEqual(prodBody.sumopod);
    expect(previewBody.kiosapi).toEqual(prodBody.kiosapi);
    expect(previewBody.kiosapiId).toEqual(prodBody.kiosapiId);
    expect(previewBody.audioCapabilities).toEqual(prodBody.audioCapabilities);
  });

  it("12. confirms provider adapters issue strictly free read-only GET requests and parse KiosApiIdTierResult ({ tier: 'standard' })", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method });

      if (url.endsWith("/saldo")) {
        return new Response(
          JSON.stringify({ balance_rupiah: 25000, bonus_tokens: 0, month_spend_rupiah: 0 }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          }
        );
      }
      if (url.endsWith("/tier")) {
        return new Response(
          JSON.stringify({
            tier: "standard",
            discount_pct: 0,
            effective_discount_pct: 0,
            month_spend_rupiah: 0,
            prev_month_spend_rupiah: 0,
            next_tier: null,
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          }
        );
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const sumopod = new SumopodDeepSeekAdapter({
      apiKey: "mock-sumopod-key-123456",
      model: "deepseek-v4.1-flash-1017",
      fetchImpl: mockFetch,
    });
    const kiosapi = new KiosApiMiniMaxAdapter({
      apiKey: "mock-kiosapi-key-123456",
      model: "MiniMax-H3",
      fetchImpl: mockFetch,
    });
    const kiosapiId = new KiosApiIdAdapter({
      apiKey: "mock-kiosid-key-123456",
      fetchImpl: mockFetch,
    });

    await sumopod.verifyConnection();
    await kiosapi.verifyConnection();
    const kiosIdRes = await kiosapiId.verifyConnection();

    expect(kiosIdRes.ok).toBe(true);
    expect(kiosIdRes.tier?.tier).toBe("standard");
    expect(kiosIdRes.tier?.discountPct).toBe(0);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(calls.map((c) => c.url).sort()).toEqual([
      "https://ai.sumopod.com/v1/models",
      "https://api.kiosapi.id/v1/models",
      "https://api.kiosapi.id/v1/saldo",
      "https://api.kiosapi.id/v1/tier",
      "https://kiosapi.com/v1/models",
    ]);
  });
});
