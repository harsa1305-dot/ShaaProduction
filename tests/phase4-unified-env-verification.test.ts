import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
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
import { ProviderVerificationCard } from "@/components/ProviderVerificationCard";
import { SettingsVerificationSection } from "@/components/SettingsVerificationSection";
import { getStudioConfigStatus } from "@/lib/env";
import { getAudioCapabilityStatus } from "@/lib/providers/audio-adapter";
import {
  buildAuthFailureEnvVerification,
  buildInitialEnvVerification,
  buildUnifiedEnvVerification,
  createSingleFlightVerifier,
  ENV_VERIFICATION_STORAGE_KEY,
  ENV_VERIFICATION_TTL_MS,
  getEnvVerificationStatusLabel,
  readCachedVerificationPayload,
  writeCachedVerificationPayload,
  type StorageLike,
  type UnifiedProviderVerifyPayload,
} from "@/lib/providers/env-verification";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";

const SECRET_FIXTURES = {
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_mock_secret_value_888888",
  SUPABASE_SECRET_KEY: "sb_secret_test_mock_secret_value_999999",
  DEEPSEEK_API_KEY: "sk-deepseek-mock-secret-value-777777",
  MINIMAX_API_KEY: "sk-minimax-mock-secret-value-666666",
  KIOS_ID_API_KEY: "kios_live_mock_secret_value_555555",
} as const;

const ENV_KEYS = [
  "NODE_ENV",
  "VERCEL",
  "VERCEL_ENV",
  "VERCEL_TARGET_ENV",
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

function createMemoryStorage(): StorageLike & { dump(): Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

function makeAllSuccessAdapters(overrides?: {
  sumopod?: Partial<SumopodVerificationResult>;
  kiosapi?: Partial<KiosApiVerificationResult>;
  kiosapiId?: Partial<KiosApiIdVerificationResult>;
}) {
  const sumopod: SumopodVerificationResult = {
    ok: true,
    provider: "sumopod",
    baseUrl: "https://ai.sumopod.com/v1",
    configuredModel: "deepseek-v4-flash",
    configuredModelFound: true,
    totalModelsAvailable: 14,
    matchingDeepSeekModels: ["deepseek-v4-flash"],
    suggestedModelId: "deepseek-v4-flash",
    durationMs: 41,
    ...overrides?.sumopod,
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
    durationMs: 53,
    ...overrides?.kiosapi,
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
      balanceRupiah: 75000,
      bonusTokens: 0,
      monthlyCapRupiah: null,
      monthSpendRupiah: 0,
      durationMs: 22,
    },
    tier: {
      tier: "standard",
      discountPct: 0,
      effectiveDiscountPct: 0,
      monthSpendRupiah: 0,
      prevMonthSpendRupiah: 0,
      nextTier: null,
      durationMs: 18,
    },
    durationMs: 64,
    ...overrides?.kiosapiId,
  };

  mockSumopodVerify.mockResolvedValue(sumopod);
  mockKiosApiVerify.mockResolvedValue(kiosapi);
  mockKiosApiIdVerify.mockResolvedValue(kiosapiId);
  return { sumopod, kiosapi, kiosapiId };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of ENV_KEYS) {
    savedEnv[key] = envRef[key];
  }

  envRef.NODE_ENV = "production";
  envRef.VERCEL = "1";
  envRef.VERCEL_ENV = "preview";
  delete envRef.VERCEL_TARGET_ENV;

  envRef.SUPABASE_URL = "https://mock-project.supabase.co";
  envRef.SUPABASE_PUBLISHABLE_KEY = SECRET_FIXTURES.SUPABASE_PUBLISHABLE_KEY;
  envRef.SUPABASE_SECRET_KEY = SECRET_FIXTURES.SUPABASE_SECRET_KEY;
  envRef.DEEPSEEK_API_KEY = SECRET_FIXTURES.DEEPSEEK_API_KEY;
  envRef.DEEPSEEK_MODEL = "deepseek-v4-flash";
  envRef.MINIMAX_API_KEY = SECRET_FIXTURES.MINIMAX_API_KEY;
  envRef.MINIMAX_MODEL = "MiniMax-H3";
  envRef.KIOS_ID_API_KEY = SECRET_FIXTURES.KIOS_ID_API_KEY;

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

describe("Unified One-Click Environment Verification (/settings + POST /api/providers/verify)", () => {
  it("1. runs a single unified workflow per click invoking auth and each provider adapter exactly once", async () => {
    makeAllSuccessAdapters();

    const verifier = createSingleFlightVerifier(async () => {
      const res = await POST();
      return (await res.json()) as UnifiedProviderVerifyPayload;
    });

    const payload = await verifier.run();

    expect(mockRequireVerifiedOwnerApi).toHaveBeenCalledTimes(1);
    expect(mockSumopodVerify).toHaveBeenCalledTimes(1);
    expect(mockKiosApiVerify).toHaveBeenCalledTimes(1);
    expect(mockKiosApiIdVerify).toHaveBeenCalledTimes(1);
    expect(payload.billedCostUsd).toBe(0);
    expect(payload.billedCostIdr).toBe(0);
    expect(payload.envVerification.items).toHaveLength(8);
  });

  it("2. updates all 8 Environment Variables rows to green (verified/ready) with zero 'Configured, not verified' when all checks pass", async () => {
    makeAllSuccessAdapters();

    const res = await POST();
    expect(res.status).toBe(200);
    const body = (await res.json()) as UnifiedProviderVerifyPayload;

    expect(body.envVerification.overallStatus).toBe("all_passed");
    expect(body.envVerification.summary).toEqual({
      total: 8,
      passed: 8,
      verified: 6,
      ready: 2,
      configuredNotVerified: 0,
      notConfigured: 0,
      failed: 0,
    });

    const statusByKey = Object.fromEntries(
      body.envVerification.items.map((item) => [item.key, item.status])
    );
    expect(statusByKey).toEqual({
      SUPABASE_URL: "verified",
      SUPABASE_PUBLISHABLE_KEY: "verified",
      SUPABASE_SECRET_KEY: "verified",
      DEEPSEEK_API_KEY: "verified",
      DEEPSEEK_MODEL: "ready",
      MINIMAX_API_KEY: "verified",
      MINIMAX_MODEL: "ready",
      KIOS_ID_API_KEY: "verified",
    });

    // Ensure labels match Bahasa Indonesia display requirements
    expect(getEnvVerificationStatusLabel("verified", "id")).toBe("Terverifikasi");
    expect(getEnvVerificationStatusLabel("ready", "id")).toBe("Siap");
    expect(getEnvVerificationStatusLabel("configured_not_verified", "id")).toBe(
      "Configured, not verified"
    );
    expect(getEnvVerificationStatusLabel("not_configured", "id")).toBe(
      "Belum dikonfigurasi"
    );
    expect(getEnvVerificationStatusLabel("failed", "id")).toBe("Verifikasi gagal");

    // Verify unified Settings UI mounts single verification button and all 8 variable keys
    const initialHtml = renderToStaticMarkup(
      React.createElement(SettingsVerificationSection, {
        lang: "id",
        initialEnvStatus: getStudioConfigStatus(),
        audioCapabilities: getAudioCapabilityStatus(),
        configTitle: "Status Environment Variables & Endpoint Backend",
        configDesc: "Secrets tidak pernah dikirim ke browser.",
        endpointsNote: "Endpoints locked in backend.",
      })
    );
    expect(initialHtml.match(/Uji Koneksi &amp; Model ID/g)?.length).toBeGreaterThanOrEqual(1);
    expect(initialHtml.match(/<button/g)?.length).toBe(1);
    for (const key of [
      "SUPABASE_URL",
      "SUPABASE_PUBLISHABLE_KEY",
      "SUPABASE_SECRET_KEY",
      "DEEPSEEK_API_KEY",
      "DEEPSEEK_MODEL",
      "MINIMAX_API_KEY",
      "MINIMAX_MODEL",
      "KIOS_ID_API_KEY",
    ]) {
      expect(initialHtml).toContain(key);
    }

    // Verify controlled ProviderVerificationCard renders live unified banner from the exact same payload
    const verifiedCardHtml = renderToStaticMarkup(
      React.createElement(ProviderVerificationCard, {
        lang: "id",
        audioCapabilities: getAudioCapabilityStatus(),
        loading: false,
        result: body,
        requestError: null,
        onVerify: () => undefined,
      })
    );
    expect(verifiedCardHtml).toContain("Seluruh 8/8 Environment Variables terverifikasi");
    expect(verifiedCardHtml).toContain("SUPABASE_URL: OK");
    expect(verifiedCardHtml).toContain("SECRET_KEY (Read-only SELECT): OK (0 writes)");
  });

  it("3. isolates partial failures to affected rows only and keeps KiosAPI.com strictly separate from Kiosapi.id", async () => {
    // KiosAPI.com fails 401 while Supabase, Sumopod, and Kiosapi.id all succeed
    makeAllSuccessAdapters({
      kiosapi: {
        ok: false,
        configuredModelFound: false,
        totalModelsAvailable: 0,
        availableVideoModels: [],
        error: { code: "AUTH_ERROR", message: "Invalid KiosAPI.com token", httpStatus: 401 },
      },
    });

    const bodyA = (await (await POST()).json()) as UnifiedProviderVerifyPayload;
    expect(bodyA.envVerification.overallStatus).toBe("partial_failure");
    const mapA = Object.fromEntries(
      bodyA.envVerification.items.map((item) => [item.key, item.status])
    );
    expect(mapA).toEqual({
      SUPABASE_URL: "verified",
      SUPABASE_PUBLISHABLE_KEY: "verified",
      SUPABASE_SECRET_KEY: "verified",
      DEEPSEEK_API_KEY: "verified",
      DEEPSEEK_MODEL: "ready",
      MINIMAX_API_KEY: "failed",
      MINIMAX_MODEL: "failed",
      KIOS_ID_API_KEY: "verified",
    });

    // Reverse: Kiosapi.id fails 503 while KiosAPI.com, Sumopod, and Supabase all succeed
    makeAllSuccessAdapters({
      kiosapiId: {
        ok: false,
        totalModelsAvailable: 0,
        balance: null,
        tier: null,
        error: { code: "NETWORK_ERROR", message: "Kiosapi.id timeout", httpStatus: 503 },
      },
    });

    const bodyB = (await (await POST()).json()) as UnifiedProviderVerifyPayload;
    expect(bodyB.envVerification.overallStatus).toBe("partial_failure");
    const mapB = Object.fromEntries(
      bodyB.envVerification.items.map((item) => [item.key, item.status])
    );
    expect(mapB.MINIMAX_API_KEY).toBe("verified");
    expect(mapB.MINIMAX_MODEL).toBe("ready");
    expect(mapB.KIOS_ID_API_KEY).toBe("failed");
  });

  it("4. never marks Supabase rows green when Supabase owner authentication fails (HTTP 401 / auth flag false)", async () => {
    makeAllSuccessAdapters();
    mockRequireVerifiedOwnerApi.mockResolvedValueOnce({
      ok: false,
      response: NextResponse.json(
        { error: "Unauthorized — studio owner session required.", code: "UNAUTHORIZED" },
        { status: 401 }
      ),
    });

    const res = await POST();
    expect(res.status).toBe(401);
    expect(mockSumopodVerify).not.toHaveBeenCalled();
    expect(mockKiosApiVerify).not.toHaveBeenCalled();
    expect(mockKiosApiIdVerify).not.toHaveBeenCalled();
    expect(mockRecordProviderLog).not.toHaveBeenCalled();

    const errJson = (await res.json()) as { error: string; code: string };
    const failureReport = buildAuthFailureEnvVerification(getStudioConfigStatus(), {
      httpStatus: res.status,
      errorCode: errJson.code,
      errorMessage: errJson.error,
    });
    const byKey = Object.fromEntries(
      failureReport.items.map((item) => [item.key, item.status])
    );
    expect(byKey.SUPABASE_URL).toBe("failed");
    expect(byKey.SUPABASE_PUBLISHABLE_KEY).toBe("failed");
    expect(byKey.SUPABASE_SECRET_KEY).toBe("configured_not_verified");
    expect(failureReport.overallStatus).toBe("failed");
    expect(failureReport.summary.passed).toBe(0);

    // Also confirm direct normalizer guard when publishableKeyAuthOk=false
    const { sumopod, kiosapi, kiosapiId } = makeAllSuccessAdapters();
    const directReport = buildUnifiedEnvVerification({
      envStatus: getStudioConfigStatus(),
      supabase: {
        urlValid: true,
        connectionOk: false,
        publishableKeyAuthOk: false,
        secretKeyReadOnlySelectOk: false,
        durationMs: 12,
      },
      sumopod,
      kiosapi,
      kiosapiId,
    });
    const directMap = Object.fromEntries(
      directReport.items.map((item) => [item.key, item.status])
    );
    expect(directMap.SUPABASE_URL).toBe("failed");
    expect(directMap.SUPABASE_PUBLISHABLE_KEY).toBe("failed");
    expect(directMap.SUPABASE_SECRET_KEY).toBe("failed");
  });

  it("5. never marks SUPABASE_SECRET_KEY green when service-role read-only SELECT fails (HTTP 503)", async () => {
    makeAllSuccessAdapters();
    mockRequireVerifiedOwnerApi.mockResolvedValueOnce({
      ok: false,
      response: NextResponse.json(
        {
          error: "Unable to verify studio owner profile. Access denied.",
          code: "OWNER_VERIFICATION_FAILED",
        },
        { status: 503 }
      ),
    });

    const res = await POST();
    expect(res.status).toBe(503);
    expect(mockSumopodVerify).not.toHaveBeenCalled();
    expect(mockRecordProviderLog).not.toHaveBeenCalled();

    const errJson = (await res.json()) as { error: string; code: string };
    const failureReport = buildAuthFailureEnvVerification(getStudioConfigStatus(), {
      httpStatus: res.status,
      errorCode: errJson.code,
      errorMessage: errJson.error,
    });
    const byKey = Object.fromEntries(
      failureReport.items.map((item) => [item.key, item.status])
    );
    expect(byKey.SUPABASE_SECRET_KEY).toBe("failed");
    expect(byKey.SUPABASE_URL).toBe("failed");
    expect(byKey.SUPABASE_PUBLISHABLE_KEY).toBe("configured_not_verified");
    expect(failureReport.summary.passed).toBe(0);

    // Direct normalizer check when auth succeeded but service-role SELECT failed
    const { sumopod, kiosapi, kiosapiId } = makeAllSuccessAdapters();
    const directReport = buildUnifiedEnvVerification({
      envStatus: getStudioConfigStatus(),
      supabase: {
        urlValid: true,
        connectionOk: true,
        publishableKeyAuthOk: true,
        secretKeyReadOnlySelectOk: false,
        durationMs: 19,
      },
      sumopod,
      kiosapi,
      kiosapiId,
    });
    const directMap = Object.fromEntries(
      directReport.items.map((item) => [item.key, item.status])
    );
    expect(directMap.SUPABASE_SECRET_KEY).toBe("failed");
    expect(directReport.overallStatus).toBe("partial_failure");
  });

  it("6. marks model status as failed (never green) when Model ID is not found in live provider catalog", async () => {
    envRef.DEEPSEEK_MODEL = "deepseek-flash";
    makeAllSuccessAdapters({
      sumopod: {
        ok: true,
        configuredModel: "deepseek-flash",
        configuredModelFound: false,
        matchingDeepSeekModels: ["deepseek-v4-flash"],
        suggestedModelId: "deepseek-v4-flash",
      },
      kiosapi: {
        ok: true,
        configuredModel: "MiniMax-H3",
        configuredModelFound: false,
        availableVideoModels: ["MiniMax-Other"],
      },
    });

    const body = (await (await POST()).json()) as UnifiedProviderVerifyPayload;
    expect(body.envVerification.overallStatus).toBe("partial_failure");
    const byKey = Object.fromEntries(
      body.envVerification.items.map((item) => [item.key, item])
    );
    // API keys succeeded (GET /v1/models returned 200), but model IDs failed exact match
    expect(byKey.DEEPSEEK_API_KEY.status).toBe("verified");
    expect(byKey.DEEPSEEK_MODEL.status).toBe("failed");
    expect(byKey.DEEPSEEK_MODEL.detailId).toContain("deepseek-v4-flash");

    expect(byKey.MINIMAX_API_KEY.status).toBe("verified");
    expect(byKey.MINIMAX_MODEL.status).toBe("failed");
  });

  it("7. never fabricates configured/green status when API keys are missing", async () => {
    delete envRef.DEEPSEEK_API_KEY;
    delete envRef.KIOS_ID_API_KEY;
    makeAllSuccessAdapters();

    const body = (await (await POST()).json()) as UnifiedProviderVerifyPayload;
    expect(mockSumopodVerify).not.toHaveBeenCalled();
    expect(mockKiosApiIdVerify).not.toHaveBeenCalled();
    expect(mockKiosApiVerify).toHaveBeenCalledTimes(1);

    const byKey = Object.fromEntries(
      body.envVerification.items.map((item) => [item.key, item])
    );
    expect(byKey.DEEPSEEK_API_KEY.configured).toBe(false);
    expect(byKey.DEEPSEEK_API_KEY.status).toBe("not_configured");
    expect(byKey.DEEPSEEK_MODEL.status).toBe("configured_not_verified");
    expect(byKey.KIOS_ID_API_KEY.configured).toBe(false);
    expect(byKey.KIOS_ID_API_KEY.status).toBe("not_configured");
    expect(byKey.MINIMAX_API_KEY.status).toBe("verified");
    expect(body.envVerification.overallStatus).toBe("partial_failure");
  });

  it("8. prevents duplicate requests on rapid double-click via synchronous single-flight guard", async () => {
    let resolveFetch!: (val: string) => void;
    const mockFetch = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveFetch = resolve;
        })
    );

    const verifier = createSingleFlightVerifier(mockFetch);
    expect(verifier.isRunning()).toBe(false);

    const click1 = verifier.run();
    const click2 = verifier.run();
    const click3 = verifier.run();

    expect(verifier.isRunning()).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    resolveFetch("done-1");
    const [r1, r2, r3] = await Promise.all([click1, click2, click3]);
    expect(r1).toBe("done-1");
    expect(r2).toBe("done-1");
    expect(r3).toBe("done-1");
    expect(verifier.isRunning()).toBe(false);

    // Subsequent click after completion executes cleanly once
    const nextRun = verifier.run();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    resolveFetch("done-2");
    expect(await nextRun).toBe("done-2");
  });

  it("9. guarantees zero secret values reach browser JSON response or sessionStorage cache", async () => {
    makeAllSuccessAdapters({
      sumopod: {
        ok: false,
        configuredModelFound: false,
        error: {
          code: "AUTH_ERROR",
          message: `Upstream rejected Authorization: Bearer ${SECRET_FIXTURES.DEEPSEEK_API_KEY}`,
          httpStatus: 401,
        },
      },
      kiosapiId: {
        ok: false,
        error: {
          code: "AUTH_ERROR",
          message: `Rejected key ${SECRET_FIXTURES.KIOS_ID_API_KEY}`,
          httpStatus: 401,
        },
      },
    });

    const body = (await (await POST()).json()) as UnifiedProviderVerifyPayload;
    const storage = createMemoryStorage();
    writeCachedVerificationPayload(storage, body);

    const responseText = JSON.stringify(body);
    const storageText = JSON.stringify(storage.dump());

    for (const secretValue of Object.values(SECRET_FIXTURES)) {
      expect(responseText).not.toContain(secretValue);
      expect(storageText).not.toContain(secretValue);
    }

    // Also never expose owner email or ID in verification payload
    expect(responseText).not.toContain("owner@example.com");
    expect(responseText).not.toContain(OWNER_ID);

    // Every secret row must strictly keep safePreview === null
    for (const item of body.envVerification.items) {
      if (item.isSecret) {
        expect(item.safePreview).toBeNull();
      }
    }
  });

  it("10. writes zero database logs in Vercel Preview and ambiguous environments", async () => {
    makeAllSuccessAdapters();

    // Preview environment
    envRef.VERCEL_ENV = "preview";
    const previewRes = await POST();
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as UnifiedProviderVerifyPayload;
    expect(previewBody.envVerification.overallStatus).toBe("all_passed");
    expect(mockRecordProviderLog).not.toHaveBeenCalled();

    // Fail-closed: missing VERCEL_ENV under NODE_ENV=production
    delete envRef.VERCEL_ENV;
    delete envRef.VERCEL;
    const ambiguousRes = await POST();
    expect(ambiguousRes.status).toBe(200);
    expect(mockRecordProviderLog).not.toHaveBeenCalled();
  });

  it("11. preserves exact Production logging behavior (3 ordered logs) alongside unified verification report", async () => {
    envRef.NODE_ENV = "production";
    envRef.VERCEL = "1";
    envRef.VERCEL_ENV = "production";
    delete envRef.VERCEL_TARGET_ENV;

    makeAllSuccessAdapters();

    const res = await POST();
    expect(res.status).toBe(200);
    const body = (await res.json()) as UnifiedProviderVerifyPayload;

    expect(body.runtimeEnvironment).toBe("vercel_production");
    expect(body.envVerification.overallStatus).toBe("all_passed");
    expect(body.envVerification.summary.passed).toBe(8);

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
  });

  it("12. enforces browser session verification TTL expiration and reverts cleanly to unverified state", async () => {
    makeAllSuccessAdapters();
    const baseMs = Date.parse("2026-12-10T01:00:00.000Z");

    const body = (await (await POST()).json()) as UnifiedProviderVerifyPayload;
    const pinnedPayload: UnifiedProviderVerifyPayload = {
      ...body,
      verifiedAt: new Date(baseMs).toISOString(),
      envVerification: {
        ...body.envVerification,
        verifiedAt: new Date(baseMs).toISOString(),
        expiresAt: new Date(baseMs + ENV_VERIFICATION_TTL_MS).toISOString(),
        ttlMs: ENV_VERIFICATION_TTL_MS,
      },
    };

    const storage = createMemoryStorage();
    writeCachedVerificationPayload(storage, pinnedPayload, baseMs);
    expect(storage.getItem(ENV_VERIFICATION_STORAGE_KEY)).not.toBeNull();

    // Fresh before TTL expires (5 minutes later)
    const fresh = readCachedVerificationPayload(storage, {
      nowMs: baseMs + 5 * 60 * 1000,
      expectedRuntimeEnvironment: "vercel_preview",
    });
    expect(fresh.state).toBe("fresh");
    if (fresh.state === "fresh") {
      expect(fresh.remainingMs).toBe(5 * 60 * 1000);
      expect(fresh.payload.envVerification.overallStatus).toBe("all_passed");
    }

    // Expired at exact TTL boundary (10 minutes later) -> removes stale cache entry
    const expired = readCachedVerificationPayload(storage, {
      nowMs: baseMs + ENV_VERIFICATION_TTL_MS,
      expectedRuntimeEnvironment: "vercel_preview",
    });
    expect(expired.state).toBe("expired");
    if (expired.state === "expired") {
      expect(expired.lastVerifiedAt).toBe(new Date(baseMs).toISOString());
    }
    expect(storage.getItem(ENV_VERIFICATION_STORAGE_KEY)).toBeNull();

    // Reverted initial state shows configured_not_verified (never stale green!)
    const reverted = buildInitialEnvVerification(getStudioConfigStatus());
    expect(reverted.overallStatus).toBe("unverified");
    expect(reverted.summary.passed).toBe(0);
    expect(reverted.summary.configuredNotVerified).toBe(8);

    // Mismatched runtime environment invalidates cache safely
    writeCachedVerificationPayload(storage, pinnedPayload, baseMs);
    const mismatched = readCachedVerificationPayload(storage, {
      nowMs: baseMs + 1000,
      expectedRuntimeEnvironment: "vercel_production",
    });
    expect(mismatched.state).toBe("empty");
    expect(storage.getItem(ENV_VERIFICATION_STORAGE_KEY)).toBeNull();
  });
});
