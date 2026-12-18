import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createProjectInputSchema } from "@/lib/creative/types";
import { buildSceneVoiceTimeline } from "@/lib/production/voice-integration";
import {
  buildInitialProductionVoiceCueStates,
  buildProductionVoiceSynthesizePayload,
  type ProductionVoiceCueState,
} from "@/lib/production/voice-tts-client";
import type { ProductionRoomSnapshot } from "@/lib/production/types";
import { KiosApiIdAdapter } from "@/lib/providers/kiosapi-id";
import { ProviderError } from "@/lib/providers/errors";
import {
  buildClientSafeDefaultSelection,
  parsePersistedProviderSnapshot,
  toImmutableProjectProviderSnapshot,
} from "@/lib/providers/owner-selection-types";
import { buildFinalVideoLibraryItems } from "@/lib/studio/final-video-library";
import {
  CANONICAL_VOICE_PERSONAS,
  checkVoicePersonaCompatibility,
  estimateManualVoiceCost,
  executeVoiceAudition,
  getVoiceModelDescriptor,
  GROK_CANONICAL_PERSONA_VOICE_MAP,
  InMemoryAudioTakeStore,
  MANUAL_VOICE_PROVIDER_CATALOG,
  resolvePersonaVoiceForModel,
  validateManualVoiceSelectionShape,
  type VoiceIdentityBibleEntry,
  type VoiceModelDescriptor,
} from "@/lib/voice";
import {
  handleProductionVoiceSynthesize,
  productionVoiceSynthesizeSchema,
} from "@/lib/voice/production-tts-handler";
import {
  assertValidConfiguredVoiceSelection,
  getConfiguredVoiceProviderOptionsSync,
  getRegisteredVoiceProviderEntries,
  isVoiceProviderConfigured,
  registerVoiceProviderEntry,
} from "@/lib/voice/provider-registry";
import {
  resolveApprovedVoiceForProductionSynthesis,
  SupabaseAudioTakeStore,
} from "@/lib/voice/supabase-audio-take-store";
import { GET as getVoiceProvidersRoute } from "@/app/api/voice/providers/route";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const SCENE_ID = "33333333-3333-4333-8333-333333333333";
const RUN_ID = "44444444-4444-4444-8444-444444444444";
const PROFILE_ID = "55555555-5555-4555-8555-555555555555";

const mockRequireOwner = async () => ({
  ok: true as const,
  ownerId: OWNER_ID,
  ownerEmail: "owner@shaa.studio",
});

const mockRateLimit = () => ({
  allowed: true,
  limit: 60,
  remaining: 59,
  retryAfterSec: 0,
});

function buildValidMp3Buffer(frames = 24): Uint8Array {
  // MPEG-1 Layer III 128 kbps 44.1 kHz stereo frame = 417 bytes (0xFF 0xFB 0x90 0x00)
  const frameSize = 417;
  const buf = new Uint8Array(frameSize * frames);
  for (let i = 0; i < frames; i += 1) {
    const off = i * frameSize;
    buf[off] = 0xff;
    buf[off + 1] = 0xfb;
    buf[off + 2] = 0x90;
    buf[off + 3] = 0x00;
  }
  return buf;
}

function createMockFetchMp3(options: {
  costIdr?: number;
  balanceIdr?: number;
  requestId?: string;
} = {}) {
  const bytes = buildValidMp3Buffer(30);
  return vi.fn<typeof fetch>(async () => {
    const headers = new Headers({
      "content-type": "audio/mpeg",
      "x-kiosapi-cost-idr": String(options.costIdr ?? 50),
      "x-kiosapi-balance-idr": String(options.balanceIdr ?? 24500),
      "x-request-id": options.requestId ?? "req-grok-mock-001",
      "cf-ray": "a6943547283bc241-SIN",
    });
    return new Response(bytes.buffer as ArrayBuffer, {
      status: 200,
      headers,
    });
  });
}

function makeJsonPostRequest(body: unknown, url = "http://localhost/api/production/voice/synthesize") {
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Phase 27 — Manual AI Voice Provider & Model Selection (Mocked, $0.00)", () => {
  describe("1. Extensible Voice Provider Registry & Configured-Only Filtering", () => {
    it("exposes ONLY genuinely configured voice providers and NEVER leaks API keys or fake providers", () => {
      const none = getConfiguredVoiceProviderOptionsSync({});
      expect(none).toHaveLength(0);
      expect(isVoiceProviderConfigured("kiosapi_id", {})).toBe(false);

      // Even if MINIMAX_API_KEY (KiosAPI.com video key) is configured, KiosAPI.com has NO verified TTS adapter
      const videoOnly = getConfiguredVoiceProviderOptionsSync({
        MINIMAX_API_KEY: "sk-video-only-secret-xyz",
      });
      expect(videoOnly).toHaveLength(0);
      expect(JSON.stringify(videoOnly)).not.toContain("sk-video-only-secret-xyz");

      // With KIOS_ID_API_KEY configured, ONLY Kiosapi.id appears, with zero secret leakage
      const idOnly = getConfiguredVoiceProviderOptionsSync({
        KIOS_ID_API_KEY: "kios-id-top-secret-999999",
      });
      expect(idOnly.map((p) => p.id)).toEqual(["kiosapi_id"]);
      expect(idOnly[0]?.currency).toBe("IDR");
      expect(idOnly[0]?.models.map((m) => m.modelId)).toEqual([
        "xai/grok-tts",
        "minimax/speech-2.8-turbo",
        "minimax/speech-2.8-hd",
      ]);
      // Only xai/grok-tts is verified & executable; legacy MiniMax models are honestly unavailable
      const grok = idOnly[0]?.models.find((m) => m.modelId === "xai/grok-tts");
      const mmTurbo = idOnly[0]?.models.find((m) => m.modelId === "minimax/speech-2.8-turbo");
      const mmHd = idOnly[0]?.models.find((m) => m.modelId === "minimax/speech-2.8-hd");
      expect(grok?.executable).toBe(true);
      expect(grok?.availabilityStatus).toBe("verified");
      expect(mmTurbo?.executable).toBe(false);
      expect(mmTurbo?.availabilityStatus).toBe("temporarily_unavailable");
      expect(mmHd?.executable).toBe(false);
      expect(mmHd?.availabilityStatus).toBe("temporarily_unavailable");
      expect(JSON.stringify(idOnly)).not.toContain("kios-id-top-secret-999999");
      expect(isVoiceProviderConfigured("kiosapi_id", { KIOS_ID_API_KEY: "k" })).toBe(true);
    });

    it("has extensible registry entries matching the verified catalog and supports custom registration", () => {
      const initialEntries = getRegisteredVoiceProviderEntries();
      expect(initialEntries.map((e) => e.descriptor.id)).toEqual(
        MANUAL_VOICE_PROVIDER_CATALOG.map((d) => d.id)
      );

      // Verify registerVoiceProviderEntry cleanly re-registers without breaking registry invariants
      const original = initialEntries[0]!;
      registerVoiceProviderEntry(original);
      expect(getRegisteredVoiceProviderEntries().map((e) => e.descriptor.id)).toEqual([
        "kiosapi_id",
      ]);
    });

    it("rejects incompatible providers, mismatched models, unavailable legacy models, and invalid parameters", () => {
      const validEnv = { KIOS_ID_API_KEY: "kios-id-valid" };

      const valid = assertValidConfiguredVoiceSelection({
        provider: "kiosapi_id",
        modelId: "xai/grok-tts",
        language: "id",
        responseFormat: "mp3",
        inputChars: 120,
        speed: 1.0,
        env: validEnv,
      });
      expect(valid.provider).toBe("kiosapi_id");
      expect(valid.modelId).toBe("xai/grok-tts");
      expect(valid.currency).toBe("IDR");

      // Unverified provider (kiosapi / elevenlabs / fake) rejected fail-closed
      for (const badProvider of ["kiosapi", "elevenlabs", "fake_provider"]) {
        const res = validateManualVoiceSelectionShape({
          provider: badProvider,
          modelId: "grok-tts",
        });
        expect(res.valid).toBe(false);
        expect(() =>
          assertValidConfiguredVoiceSelection({
            provider: badProvider,
            modelId: "grok-tts",
            env: validEnv,
          })
        ).toThrowError(ProviderError);
      }

      // Mismatched model under kiosapi_id rejected
      expect(() =>
        assertValidConfiguredVoiceSelection({
          provider: "kiosapi_id",
          modelId: "MiniMax-H3",
          env: validEnv,
        })
      ).toThrowError(ProviderError);

      // Unavailable legacy MiniMax Speech rejected when executable is required
      expect(() =>
        assertValidConfiguredVoiceSelection({
          provider: "kiosapi_id",
          modelId: "minimax/speech-2.8-turbo",
          requireExecutable: true,
          env: validEnv,
        })
      ).toThrowError(ProviderError);

      // Invalid audio format, speed, and char count rejected
      expect(
        validateManualVoiceSelectionShape({
          provider: "kiosapi_id",
          modelId: "xai/grok-tts",
          responseFormat: "ogg_invalid",
        }).valid
      ).toBe(false);
      expect(
        validateManualVoiceSelectionShape({
          provider: "kiosapi_id",
          modelId: "xai/grok-tts",
          speed: 5.5,
        }).valid
      ).toBe(false);
      expect(
        validateManualVoiceSelectionShape({
          provider: "kiosapi_id",
          modelId: "xai/grok-tts",
          inputChars: 9500,
        }).valid
      ).toBe(false);

      // Missing KIOS_ID_API_KEY fails closed with CONFIG_ERROR (never leaks secret)
      expect(() =>
        assertValidConfiguredVoiceSelection({
          provider: "kiosapi_id",
          modelId: "xai/grok-tts",
          env: {},
        })
      ).toThrowError(/KIOS_ID_API_KEY/);
    });
  });

  describe("2. Strict Provider Routing — Zero Silent Fallback or Model Downgrade", () => {
    it("routes strictly to owner-selected kiosapi_id + xai/grok-tts and persists provider + run lineage", async () => {
      const store = new InMemoryAudioTakeStore();
      const mockFetch = createMockFetchMp3({ costIdr: 18, balanceIdr: 31200 });
      const adapter = new KiosApiIdAdapter({
        apiKey: "test-kios-id-key-secret",
        fetchImpl: mockFetch,
      });

      const req = makeJsonPostRequest({
        projectId: PROJECT_ID,
        sceneId: SCENE_ID,
        productionRunId: RUN_ID,
        dialogueLineId: "line-neoz-01",
        characterSlug: "neoz",
        text: "Jangan gegabah. Periksa bayangan di atap sebelah timur.",
        language: "id",
        provider: "kiosapi_id",
        modelId: "xai/grok-tts",
        voiceId: "leo",
        responseFormat: "mp3",
      });

      const res = await handleProductionVoiceSynthesize(req, {
        requireOwner: mockRequireOwner,
        checkRateLimit: mockRateLimit,
        allowPaidVoiceGeneration: true,
        resolveApprovedVoice: async () => ({
          speakerSlug: "neoz",
          speakerName: "Neoz",
          isNpc: false,
          voiceProfileId: PROFILE_ID,
          voiceProfileVersion: 1,
          voiceId: "leo",
          modelId: "xai/grok-tts",
          approvedAt: "2026-12-15T00:00:00.000Z",
          approvedSpeed: 0.96,
          baselineSpeed: 0.96,
        }),
        createStore: () => store,
        createAdapter: () => adapter,
        shouldPersistLogs: () => false,
      });

      expect(res.status).toBe(201);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.ok).toBe(true);
      expect(body.provider).toBe("kiosapi_id");
      expect(body.modelId).toBe("xai/grok-tts");
      expect(body.voiceId).toBe("leo");
      expect(body.productionRunId).toBe(RUN_ID);
      expect(body.deduplicated).toBe(false);
      expect(body.billedCostIdr).toBe(18);
      expect(body.costHeaderVerified).toBe(true);

      // Verify exact upstream payload sent to Kiosapi.id
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const fetchInit = mockFetch.mock.calls[0]?.[1];
      const sentBody = JSON.parse(String(fetchInit?.body)) as Record<string, unknown>;
      expect(sentBody.model).toBe("xai/grok-tts");
      expect(sentBody.voice).toBe("leo");
      expect(sentBody.language).toBe("id");

      // Verify persisted take carries full provider lineage
      const takes = await store.listTakesForCue(OWNER_ID, PROJECT_ID, "line-neoz-01");
      expect(takes).toHaveLength(1);
      expect(takes[0]).toMatchObject({
        provider: "kiosapi_id",
        modelId: "xai/grok-tts",
        characterSlug: "neoz",
        voiceId: "leo",
        language: "id",
        productionRunId: RUN_ID,
        dialogueLineId: "line-neoz-01",
      });
    });

    it("rejects unverified kiosapi provider and unavailable MiniMax Speech with ZERO silent fallback", async () => {
      const spyFetch = vi.fn<typeof fetch>();
      const reqKiosCom = makeJsonPostRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "line-01",
        characterSlug: "vara",
        text: "Tes provider belum terverifikasi.",
        language: "id",
        provider: "kiosapi",
        modelId: "grok-tts",
        responseFormat: "mp3",
      });

      const resCom = await handleProductionVoiceSynthesize(reqKiosCom, {
        requireOwner: mockRequireOwner,
        checkRateLimit: mockRateLimit,
        allowPaidVoiceGeneration: true,
        createAdapter: () =>
          new KiosApiIdAdapter({ apiKey: "never-called", fetchImpl: spyFetch }),
        shouldPersistLogs: () => false,
      });

      expect(resCom.status).toBe(403);
      const bodyCom = (await resCom.json()) as Record<string, unknown>;
      expect(bodyCom.code).toBe("UNSUPPORTED_CAPABILITY");
      expect(bodyCom.recoveryOptions).toEqual([
        "switch_provider_manually",
        "switch_model_manually",
      ]);
      expect(spyFetch).not.toHaveBeenCalled();

      // Unavailable legacy MiniMax model rejected fail-closed in production mode (no mock adapter override)
      const reqLegacy = makeJsonPostRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "line-02",
        characterSlug: "vara",
        text: "Tes model legacy tidak aktif.",
        language: "id",
        provider: "kiosapi_id",
        modelId: "minimax/speech-2.8-turbo",
        responseFormat: "mp3",
      });

      const resLegacy = await handleProductionVoiceSynthesize(reqLegacy, {
        requireOwner: mockRequireOwner,
        checkRateLimit: mockRateLimit,
        allowPaidVoiceGeneration: true,
        shouldPersistLogs: () => false,
      });

      expect(resLegacy.status).toBe(403);
      const bodyLegacy = (await resLegacy.json()) as Record<string, unknown>;
      expect(bodyLegacy.code).toBe("UNSUPPORTED_CAPABILITY");
      expect(String(bodyLegacy.error)).toMatch(/temporarily_unavailable/i);
    });

    it("halts cleanly on insufficient balance (HTTP 402) without switching provider or retrying", async () => {
      const store = new InMemoryAudioTakeStore();
      const mockFetch = vi.fn<typeof fetch>(async () => {
        return new Response(
          JSON.stringify({
            error: {
              code: "insufficient_balance",
              message: "Saldo Kiosapi.id tidak mencukupi untuk xai/grok-tts.",
            },
          }),
          {
            status: 402,
            headers: {
              "content-type": "application/json",
              "x-request-id": "req-low-bal-001",
            },
          }
        );
      });
      const adapter = new KiosApiIdAdapter({
        apiKey: "test-secret-bal",
        fetchImpl: mockFetch,
      });

      const req = makeJsonPostRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "line-bal-01",
        characterSlug: "yuji",
        text: "Ayo kita mulai sekarang!",
        language: "id",
        provider: "kiosapi_id",
        modelId: "xai/grok-tts",
        voiceId: "rex",
        responseFormat: "mp3",
      });

      const res = await handleProductionVoiceSynthesize(req, {
        requireOwner: mockRequireOwner,
        checkRateLimit: mockRateLimit,
        allowPaidVoiceGeneration: true,
        resolveApprovedVoice: async () => ({
          speakerSlug: "yuji",
          speakerName: "Yuji",
          isNpc: false,
          voiceProfileId: PROFILE_ID,
          voiceProfileVersion: 1,
          voiceId: "rex",
          modelId: "xai/grok-tts",
          approvedAt: "2026-12-15T00:00:00.000Z",
          approvedSpeed: 1.06,
          baselineSpeed: 1.06,
        }),
        createStore: () => store,
        createAdapter: () => adapter,
        shouldPersistLogs: () => false,
      });

      expect(res.status).toBe(402);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.code).toBe("INSUFFICIENT_BALANCE");
      expect(body.recoveryOptions).toEqual([
        "retry_same_provider_and_model",
        "switch_provider_manually",
        "switch_model_manually",
      ]);
      // Strict maxAttempts = 1 and ZERO fallback
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(body)).not.toContain("test-secret-bal");
    });
  });

  describe("3. Voice Persona Compatibility (Neoz, Vara, Yuji) & Locked Voice Protection", () => {
    it("preserves canonical mascot identities (Neoz male, Vara female, Yuji male) and validates locked Grok voices", () => {
      expect(CANONICAL_VOICE_PERSONAS.neoz.gender).toBe("male");
      expect(CANONICAL_VOICE_PERSONAS.vara.gender).toBe("female");
      expect(CANONICAL_VOICE_PERSONAS.yuji.gender).toBe("male");

      const cases = [
        { slug: "neoz", voiceId: "leo", gender: "male" },
        { slug: "vara", voiceId: "ara", gender: "female" },
        { slug: "yuji", voiceId: "rex", gender: "male" },
      ] as const;

      for (const c of cases) {
        const res = checkVoicePersonaCompatibility({
          characterSlug: c.slug,
          approvedStatus: "approved",
          isLocked: true,
          lockedVoiceId: c.voiceId,
          lockedProvider: "kiosapi_id",
          selectedProvider: "kiosapi_id",
          selectedModelId: "xai/grok-tts",
        });
        expect(res.compatible).toBe(true);
        expect(res.status).toBe("compatible_locked");
        expect(res.gender).toBe(c.gender);
        expect(res.lockedVoiceId).toBe(c.voiceId);
        expect(res.requiresAuditionWorkflow).toBe(false);
      }
    });

    it("maps locked MiniMax Voice IDs (Neoz/Vara/Yuji) seamlessly to Grok TTS without unlocking Voice Bible, while still blocking unapproved drafts & unavailable models", () => {
      // Exact locked MiniMax Voice IDs in Production Voice Bible:
      // Neoz: Indonesian_BossyLeader -> Grok 'leo'
      // Vara: Indonesian_ConfidentWoman -> Grok 'ara'
      // Yuji: Indonesian_CaringMan -> Grok 'rex'
      const lockedMiniMaxCases = [
        {
          slug: "neoz",
          name: "Neoz",
          minimaxId: "Indonesian_BossyLeader",
          expectedGrok: "leo",
          gender: "male",
        },
        {
          slug: "vara",
          name: "Vara",
          minimaxId: "Indonesian_ConfidentWoman",
          expectedGrok: "ara",
          gender: "female",
        },
        {
          slug: "yuji",
          name: "Yuji",
          minimaxId: "Indonesian_CaringMan",
          expectedGrok: "rex",
          gender: "male",
        },
      ] as const;

      for (const c of lockedMiniMaxCases) {
        expect(GROK_CANONICAL_PERSONA_VOICE_MAP[c.slug]).toBe(c.expectedGrok);

        const compat = checkVoicePersonaCompatibility({
          characterSlug: c.slug,
          characterName: c.name,
          approvedStatus: "approved",
          isLocked: true,
          lockedVoiceId: c.minimaxId,
          lockedProvider: "kiosapi_id",
          selectedProvider: "kiosapi_id",
          selectedModelId: "xai/grok-tts",
        });

        expect(compat.compatible).toBe(true);
        expect(compat.status).toBe("compatible_mapped_grok");
        expect(compat.mappingMode).toBe("provider_mapped_grok");
        expect(compat.effectiveVoiceId).toBe(c.expectedGrok);
        // Preserves locked MiniMax Voice ID untouched!
        expect(compat.lockedVoiceId).toBe(c.minimaxId);
        expect(compat.gender).toBe(c.gender);
        expect(compat.requiresAuditionWorkflow).toBe(false);

        // And legacy MiniMax resolution STILL returns the exact saved MiniMax Voice ID!
        const legacyRes = resolvePersonaVoiceForModel({
          characterSlug: c.slug,
          characterName: c.name,
          lockedVoiceId: c.minimaxId,
          selectedProvider: "kiosapi_id",
          selectedModelId: "minimax/speech-2.8-turbo",
        });
        expect(legacyRes.compatible).toBe(true);
        expect(legacyRes.mappingMode).toBe("direct_locked");
        expect(legacyRes.effectiveVoiceId).toBe(c.minimaxId);
        expect(legacyRes.preservedLockedVoiceId).toBe(c.minimaxId);
      }

      // Unavailable legacy model still reports model_unavailable without modifying locked voice
      const unavailable = checkVoicePersonaCompatibility({
        characterSlug: "neoz",
        approvedStatus: "approved",
        isLocked: true,
        lockedVoiceId: "Indonesian_BossyLeader",
        lockedProvider: "kiosapi_id",
        selectedProvider: "kiosapi_id",
        selectedModelId: "minimax/speech-2.8-turbo",
      });
      expect(unavailable.compatible).toBe(false);
      expect(unavailable.status).toBe("model_unavailable");
      expect(unavailable.lockedVoiceId).toBe("Indonesian_BossyLeader");

      // Unapproved draft still requires owner Voice Audition Studio approval
      const draft = checkVoicePersonaCompatibility({
        characterSlug: "yuji",
        approvedStatus: "draft",
        isLocked: false,
        lockedVoiceId: null,
        lockedProvider: "kiosapi_id",
        selectedProvider: "kiosapi_id",
        selectedModelId: "xai/grok-tts",
      });
      expect(draft.compatible).toBe(false);
      expect(draft.status).toBe("unapproved_draft");
      expect(draft.requiresAuditionWorkflow).toBe(true);
    });

    it("routes locked MiniMax Neoz, Vara, and Yuji cleanly to Grok TTS without ever sending MiniMax Voice IDs to Grok, and preserves legacy MiniMax execution", async () => {
      const store = new InMemoryAudioTakeStore();
      const mockFetch = createMockFetchMp3({ costIdr: 20, balanceIdr: 30000 });
      const adapter = new KiosApiIdAdapter({ apiKey: "test-grok-map", fetchImpl: mockFetch });

      const lockedMascots = [
        {
          slug: "neoz",
          name: "Neoz",
          minimaxId: "Indonesian_BossyLeader" as const,
          expectedGrok: "leo",
          speed: 0.94,
          text: "Tetap tenang. Periksa setiap sudut gerbang itu.",
        },
        {
          slug: "vara",
          name: "Vara",
          minimaxId: "Indonesian_ConfidentWoman" as const,
          expectedGrok: "ara",
          speed: 0.98,
          text: "Kita masih punya waktu, mari susun langkah bersama.",
        },
        {
          slug: "yuji",
          name: "Yuji",
          minimaxId: "Indonesian_CaringMan" as const,
          expectedGrok: "rex",
          speed: 1.07,
          text: "Wih keren! Ayo cepat masuk sebelum Neoz curiga!",
        },
      ] as const;

      // 1) All 3 locked MiniMax mascots synthesize cleanly on Grok TTS (`xai/grok-tts`) WITHOUT sending MiniMax IDs!
      for (let i = 0; i < lockedMascots.length; i += 1) {
        const m = lockedMascots[i]!;
        const req = makeJsonPostRequest({
          projectId: PROJECT_ID,
          sceneId: SCENE_ID,
          productionRunId: RUN_ID,
          dialogueLineId: `line-grok-mapped-${m.slug}`,
          characterSlug: m.slug,
          text: m.text,
          language: "id",
          provider: "kiosapi_id",
          modelId: "xai/grok-tts",
          // Even if an older client passes the locked MiniMax Voice ID, server maps cleanly without failing or leaking it to Grok!
          voiceId: m.minimaxId,
          responseFormat: "mp3",
        });

        const res = await handleProductionVoiceSynthesize(req, {
          requireOwner: mockRequireOwner,
          checkRateLimit: mockRateLimit,
          allowPaidVoiceGeneration: true,
          resolveApprovedVoice: async () => ({
            speakerSlug: m.slug,
            speakerName: m.name,
            isNpc: false,
            voiceProfileId: PROFILE_ID,
            voiceProfileVersion: 1,
            voiceId: m.minimaxId,
            lockedBibleVoiceId: m.minimaxId,
            modelId: "minimax/speech-2.8-turbo",
            approvedAt: "2026-12-10T00:00:00.000Z",
            approvedSpeed: m.speed,
            baselineSpeed: m.speed,
          }),
          createStore: () => store,
          createAdapter: () => adapter,
          shouldPersistLogs: () => false,
        });

        expect(res.status).toBe(201);
        const body = (await res.json()) as Record<string, unknown>;
        expect(body.ok).toBe(true);
        expect(body.provider).toBe("kiosapi_id");
        expect(body.modelId).toBe("xai/grok-tts");
        expect(body.voiceId).toBe(m.expectedGrok);
        expect(body.lockedBibleVoiceId).toBe(m.minimaxId);
        expect(body.voiceMappingMode).toBe("provider_mapped_grok");
        expect(body.ffmpegAudioTrackPayload).toMatchObject({
          kind: "voice",
          bucket: "audio",
        });

        // Assert exact outbound HTTP payload sent to Kiosapi.id Grok TTS NEVER contains MiniMax Voice ID!
        const fetchInit = mockFetch.mock.calls[i]?.[1];
        const sentBody = JSON.parse(String(fetchInit?.body)) as Record<string, unknown>;
        expect(sentBody.model).toBe("xai/grok-tts");
        expect(sentBody.voice).toBe(m.expectedGrok);
        expect(sentBody.voice).not.toBe(m.minimaxId);
        expect(sentBody.language).toBe("id");
        expect(sentBody.response_format).toBe("mp3");
      }

      // 2) All 3 locked mascots STILL execute cleanly with their exact MiniMax Voice IDs when legacy MiniMax is selected!
      const legacyFetch = createMockFetchMp3({ costIdr: 120, balanceIdr: 29000 });
      const legacyAdapter = new KiosApiIdAdapter({
        apiKey: "test-minimax-legacy",
        fetchImpl: legacyFetch,
      });

      for (let i = 0; i < lockedMascots.length; i += 1) {
        const m = lockedMascots[i]!;
        const req = makeJsonPostRequest({
          projectId: PROJECT_ID,
          sceneId: SCENE_ID,
          productionRunId: RUN_ID,
          dialogueLineId: `line-minimax-legacy-${m.slug}`,
          characterSlug: m.slug,
          text: m.text,
          language: "id",
          provider: "kiosapi_id",
          modelId: "minimax/speech-2.8-turbo",
          voiceId: m.minimaxId,
          responseFormat: "mp3",
        });

        const res = await handleProductionVoiceSynthesize(req, {
          requireOwner: mockRequireOwner,
          checkRateLimit: mockRateLimit,
          allowPaidVoiceGeneration: true,
          resolveApprovedVoice: async () => ({
            speakerSlug: m.slug,
            speakerName: m.name,
            isNpc: false,
            voiceProfileId: PROFILE_ID,
            voiceProfileVersion: 1,
            voiceId: m.minimaxId,
            lockedBibleVoiceId: m.minimaxId,
            modelId: "minimax/speech-2.8-turbo",
            approvedAt: "2026-12-10T00:00:00.000Z",
            approvedSpeed: m.speed,
            baselineSpeed: m.speed,
          }),
          createStore: () => store,
          createAdapter: () => legacyAdapter,
          shouldPersistLogs: () => false,
        });

        expect(res.status).toBe(201);
        const body = (await res.json()) as Record<string, unknown>;
        expect(body.modelId).toBe("minimax/speech-2.8-turbo");
        expect(body.voiceId).toBe(m.minimaxId);
        expect(body.voiceMappingMode).toBe("direct_locked");

        const sentBody = JSON.parse(String(legacyFetch.mock.calls[i]?.[1]?.body)) as Record<
          string,
          unknown
        >;
        expect(sentBody.model).toBe("minimax/speech-2.8-turbo");
        expect(sentBody.voice).toBe(m.minimaxId);
      }

      // 3) Unauthorized voice override (e.g. forcing Neoz to speak with Vara's 'ara') is STILL blocked (HTTP 400)!
      const tamperFetch = vi.fn<typeof fetch>();
      const tamperReq = makeJsonPostRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "line-tamper-neoz",
        characterSlug: "neoz",
        text: "Tidak boleh mengganti suara Neoz ke Vara.",
        language: "id",
        provider: "kiosapi_id",
        modelId: "xai/grok-tts",
        voiceId: "ara",
        responseFormat: "mp3",
      });
      const tamperRes = await handleProductionVoiceSynthesize(tamperReq, {
        requireOwner: mockRequireOwner,
        checkRateLimit: mockRateLimit,
        allowPaidVoiceGeneration: true,
        resolveApprovedVoice: async () => ({
          speakerSlug: "neoz",
          speakerName: "Neoz",
          isNpc: false,
          voiceProfileId: PROFILE_ID,
          voiceProfileVersion: 1,
          voiceId: "Indonesian_BossyLeader",
          lockedBibleVoiceId: "Indonesian_BossyLeader",
          modelId: "minimax/speech-2.8-turbo",
          approvedAt: "2026-12-10T00:00:00.000Z",
          approvedSpeed: 0.94,
          baselineSpeed: 0.94,
        }),
        createStore: () => store,
        createAdapter: () =>
          new KiosApiIdAdapter({ apiKey: "never-called", fetchImpl: tamperFetch }),
        shouldPersistLogs: () => false,
      });
      expect(tamperRes.status).toBe(400);
      expect(tamperFetch).not.toHaveBeenCalled();
    });

    it("resolves locked MiniMax rows from Supabase voice_profiles cleanly for Grok without mutating DB, supports Grok audition preview & timeline without false lock errors", async () => {
      // 1) Mocked Supabase admin with Neoz locked on Indonesian_BossyLeader (MiniMax)
      const updateSpy = vi.fn();
      const mockSupabase = {
        from: (table: string) => {
          if (table === "projects") {
            return {
              select: () => ({
                eq: function eq() {
                  return this;
                },
                maybeSingle: async () => ({ data: { id: PROJECT_ID }, error: null }),
              }),
            };
          }
          if (table === "characters") {
            return {
              select: () => ({
                eq: function eq() {
                  return this;
                },
                maybeSingle: async () => ({
                  data: { id: "char-neoz-id", name: "Neoz", slug: "neoz" },
                  error: null,
                }),
              }),
            };
          }
          if (table === "voice_profiles") {
            return {
              select: () => ({
                eq: function eq() {
                  return this;
                },
                order: function order() {
                  return this;
                },
                limit: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: PROFILE_ID,
                      version: 1,
                      provider: "kiosapi_id",
                      model_id: "minimax/speech-2.8-turbo",
                      provider_voice_id: "Indonesian_BossyLeader",
                      is_locked: true,
                      approved_status: "approved",
                      approved_at: "2026-12-10T00:00:00.000Z",
                      personality_profile: { approvedSpeed: 0.94 },
                    },
                    error: null,
                  }),
                }),
              }),
              update: updateSpy,
            };
          }
          return {
            select: () => ({
              eq: function eq() {
                return this;
              },
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          };
        },
      };

      const resolved = await resolveApprovedVoiceForProductionSynthesis(
        {
          ownerId: OWNER_ID,
          projectId: PROJECT_ID,
          characterSlug: "neoz",
          requestedModelId: "xai/grok-tts",
        },
        { adminClient: mockSupabase as never }
      );
      expect(resolved.voiceId).toBe("leo");
      expect(resolved.lockedBibleVoiceId).toBe("Indonesian_BossyLeader");
      expect(resolved.voiceMappingMode).toBe("provider_mapped_grok");
      expect(resolved.modelId).toBe("xai/grok-tts");
      // voice_profiles row is NEVER mutated or unlocked!
      expect(updateSpy).not.toHaveBeenCalled();

      // 2) Voice Audition Studio can preview Grok TTS (`xai/grok-tts` + `leo`) without being blocked by locked MiniMax Voice Bible
      const auditionRes = await executeVoiceAudition(OWNER_ID, {
        characterSlug: "neoz",
        characterName: "Neoz",
        voiceId: "leo",
        modelId: "xai/grok-tts",
        sampleType: "character_script",
        scriptText: "Jangan bergerak gegabah di dekat gerbang itu.",
        language: "id",
        speed: 0.94,
        executionMode: "mock_preview",
      });
      expect(auditionRes.record.modelId).toBe("xai/grok-tts");
      expect(auditionRes.record.voiceId).toBe("leo");

      // 3) Production Voice Timeline & Production Room UI payload cleanly map locked MiniMax Bible -> Grok preset & Rp 500/1k estimate
      const lockedBible: VoiceIdentityBibleEntry[] = [
        {
          characterSlug: "neoz",
          characterName: "Neoz",
          voiceProfileId: PROFILE_ID,
          provider: "kiosapi_id",
          modelId: "minimax/speech-2.8-turbo",
          approvedVoiceId: "Indonesian_BossyLeader",
          voiceVersion: 1,
          approvedStatus: "approved",
          isLocked: true,
          approvedAt: "2026-12-10T00:00:00.000Z",
          personalityProfile: {
            traitsId: ["Dingin"],
            traitsEn: ["Cold"],
            desiredVoice: "Rendah",
            avoid: "Ceria",
          },
        },
      ];

      const timeline = buildSceneVoiceTimeline({
        scenes: [
          {
            sceneId: SCENE_ID,
            sceneNumber: 1,
            title: "Opening",
            durationSeconds: 6,
            promptVisual: "2D TV anime rooftop",
            cameraDirection: "Slow dolly",
            environmentLock: "Rooftop",
            continuityNotes: "",
            characterSlugs: ["neoz"],
            dialogueCues: [
              {
                id: "cue-neoz-grok-1",
                speakerSlug: "neoz",
                speakerName: "Neoz",
                text: "Kita mulai malam ini.",
                language: "id",
                startSec: 0,
                endSec: 2,
                // Already carries Grok mapped voiceId 'leo' alongside locked MiniMax Bible 'Indonesian_BossyLeader'
                providerVoiceId: "leo",
              },
            ],
            audioDirection: {
              mood: "tense",
              bgmCue: "",
              sfxCues: [],
              ambientCue: "",
              targetLufs: -14,
              nativeAudioEnabled: false,
            },
            subtitleDirection: {
              enabled: false,
              language: "id",
              position: "bottom_safe",
              speakerStyled: false,
              notes: "",
            },
          },
        ],
        mascotBible: lockedBible,
        npcAssignments: [],
        audioMode: "voice_bible_tts_mix",
        allowPaidVoiceGeneration: true,
      });
      expect(timeline.ready).toBe(true);
      expect(timeline.status).toBe("ready");

      // Production Room UI cue state & payload map MiniMax -> Grok and estimate at Rp 500 / 1k chars!
      const mockSnapshot = {
        project: { id: PROJECT_ID },
        characters: [
          {
            slug: "neoz",
            name: "Neoz",
            isOfficialMascot: true,
            voiceApproved: true,
            voiceProfileId: PROFILE_ID,
            voiceVersion: 1,
            providerVoiceId: "Indonesian_BossyLeader",
            voiceModelId: "minimax/speech-2.8-turbo",
          },
        ],
        scenes: [
          {
            sceneId: SCENE_ID,
            sceneNumber: 1,
            title: "Opening",
            durationSeconds: 6,
            dialogueCues: [
              {
                id: "cue-ui-1",
                speakerSlug: "neoz",
                speakerName: "Neoz",
                text: "a".repeat(1000),
                language: "id" as const,
                startSec: 0,
                endSec: 5,
              },
            ],
          },
        ],
        voiceAudioTakes: [],
      } as unknown as ProductionRoomSnapshot;

      const grokCues = buildInitialProductionVoiceCueStates(mockSnapshot, "xai/grok-tts");
      expect(grokCues).toHaveLength(1);
      expect(grokCues[0]?.lockedVoiceId).toBe("Indonesian_BossyLeader");
      expect(grokCues[0]?.effectiveVoiceId).toBe("leo");
      expect(grokCues[0]?.voiceMappingMode).toBe("provider_mapped_grok");
      expect(grokCues[0]?.estimatedCostIdr).toBe(500); // Rp 500 / 1,000 chars for Grok TTS!

      const grokPayload = buildProductionVoiceSynthesizePayload({
        projectId: PROJECT_ID,
        productionRunId: RUN_ID,
        provider: "kiosapi_id",
        modelId: "xai/grok-tts",
        cue: grokCues[0]!,
      });
      expect(grokPayload.modelId).toBe("xai/grok-tts");
      expect(grokPayload.voiceId).toBe("leo"); // NEVER Indonesian_BossyLeader!
    });

    it("preserves exact locked voice identity across Indonesian (id) and English (en) without swapping speakers", async () => {
      const store = new InMemoryAudioTakeStore();
      const mockFetch = createMockFetchMp3({ costIdr: 22, balanceIdr: 28000 });
      const adapter = new KiosApiIdAdapter({ apiKey: "test-en-id", fetchImpl: mockFetch });

      for (const language of ["id", "en"] as const) {
        const req = makeJsonPostRequest({
          projectId: PROJECT_ID,
          dialogueLineId: `line-vara-${language}`,
          characterSlug: "vara",
          text:
            language === "id"
              ? "Tenang saja, kita selesaikan perlahan bersama."
              : "Take a breath; we will figure this out calmly together.",
          language,
          provider: "kiosapi_id",
          modelId: "xai/grok-tts",
          voiceId: "ara",
          responseFormat: "mp3",
        });

        const res = await handleProductionVoiceSynthesize(req, {
          requireOwner: mockRequireOwner,
          checkRateLimit: mockRateLimit,
          allowPaidVoiceGeneration: true,
          resolveApprovedVoice: async () => ({
            speakerSlug: "vara",
            speakerName: "Vara",
            isNpc: false,
            voiceProfileId: PROFILE_ID,
            voiceProfileVersion: 1,
            voiceId: "ara",
            modelId: "xai/grok-tts",
            approvedAt: "2026-12-15T00:00:00.000Z",
            approvedSpeed: 0.98,
            baselineSpeed: 0.98,
          }),
          createStore: () => store,
          createAdapter: () => adapter,
          shouldPersistLogs: () => false,
        });

        expect(res.status).toBe(201);
        const body = (await res.json()) as Record<string, unknown>;
        expect(body.voiceId).toBe("ara");
        expect(body.language).toBe(language);
        expect(body.spokenLanguageCode).toBe(language === "id" ? "id-ID" : "en-US");
      }

      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });

  describe("4. Voice Cost Estimation — Honest Rates, Currency Isolation, Zero Fake Prices", () => {
    it("calculates exact IDR per-segment and total cost for Kiosapi.id xai/grok-tts and isolates USD vs IDR", () => {
      const est = estimateManualVoiceCost({
        provider: "kiosapi_id",
        modelId: "xai/grok-tts",
        language: "id",
        segments: [
          { id: "seg-1", speakerName: "Neoz", charCount: 1000 },
          { id: "seg-2", speakerName: "Vara", charCount: 2000 },
        ],
        balance: {
          available: 1000,
          currency: "IDR",
          status: "live",
          capturedAt: "2026-12-18T00:00:00Z",
          noteId: "Live",
          noteEn: "Live",
        },
      });

      expect(est.currency).toBe("IDR");
      expect(est.pricingAvailable).toBe(true);
      expect(est.pricingVerified).toBe(true);
      expect(est.billingUnit).toBe("per_1k_chars");
      expect(est.unitRate).toBe(500);
      expect(est.totalChars).toBe(3000);
      expect(est.segmentCount).toBe(2);
      expect(est.segments[0]?.amount).toBe(500);
      expect(est.segments[1]?.amount).toBe(1000);
      expect(est.totalEstimatedCost).toBe(1500);
      expect(est.balanceSufficient).toBe(false); // Rp 1,000 < Rp 1,500

      // USD balance must NEVER be compared against IDR cost!
      const mismatchedCurrency = estimateManualVoiceCost({
        provider: "kiosapi_id",
        modelId: "xai/grok-tts",
        totalChars: 1000,
        balance: {
          available: 50,
          currency: "USD",
          status: "manual_snapshot",
          capturedAt: "2026-12-18T00:00:00Z",
          noteId: "USD",
          noteEn: "USD",
        },
      });
      expect(mismatchedCurrency.currency).toBe("IDR");
      expect(mismatchedCurrency.balanceSufficient).toBeNull();
    });

    it("never fabricates prices when model pricing is unverified or unavailable", () => {
      const base = getVoiceModelDescriptor("kiosapi_id", "xai/grok-tts")!;
      const unpriced: VoiceModelDescriptor = {
        ...base,
        pricing: {
          ...base.pricing,
          available: false,
          verified: false,
          billingUnit: "unknown",
          unitRate: null,
        },
      };

      const est = estimateManualVoiceCost({
        provider: "kiosapi_id",
        modelId: "xai/grok-tts",
        totalChars: 2400,
        customModelOverride: unpriced,
      });

      expect(est.pricingAvailable).toBe(false);
      expect(est.totalEstimatedCost).toBeNull();
      expect(est.formattedTotal).toBe("Estimasi biaya belum pasti");
      expect(est.segments[0]?.amount).toBeNull();
      expect(est.segments[0]?.uncertain).toBe(true);
    });
  });

  describe("5. Production Integration, Independence from Video Selection, Idempotency & Full Lineage", () => {
    it("keeps Video Provider Selection and Voice Provider Selection 100% independent across schemas & snapshots", () => {
      const parsed = createProjectInputSchema.safeParse({
        title: "Episode 01 — Gerbang Senja",
        ideaPrompt: "Neoz, Vara, dan Yuji menyelidiki sinyal misterius di menara kota.",
        contentType: "entertainment",
        genres: ["Action"],
        platform: "youtube",
        presenterSlugs: ["neoz", "vara", "yuji"],
        targetDurationSeconds: 60,
        aspectRatio: "16:9",
        videoProvider: "kiosapi",
        videoModel: "MiniMax-H3",
        voiceProvider: "kiosapi_id",
        voiceModel: "xai/grok-tts",
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.videoProvider).toBe("kiosapi");
        expect(parsed.data.videoModel).toBe("MiniMax-H3");
        expect(parsed.data.voiceProvider).toBe("kiosapi_id");
        expect(parsed.data.voiceModel).toBe("xai/grok-tts");
      }

      // Changing videoProvider to kiosapi_id does NOT alter ttsProvider/ttsModel
      const defaultSel = buildClientSafeDefaultSelection(OWNER_ID, "kiosapi", "kiosapi_id");
      const snapA = toImmutableProjectProviderSnapshot({
        ...defaultSel,
        videoProvider: "kiosapi",
        videoModel: "MiniMax-H3",
        ttsProvider: "kiosapi_id",
        ttsModel: "xai/grok-tts",
      });
      const snapB = toImmutableProjectProviderSnapshot({
        ...defaultSel,
        videoProvider: "kiosapi_id",
        videoModel: "minimax/h3",
        ttsProvider: snapA.ttsProvider,
        ttsModel: snapA.ttsModel,
      });
      const parsedB = parsePersistedProviderSnapshot(snapB);
      expect(parsedB?.videoProvider).toBe("kiosapi_id");
      expect(parsedB?.videoModel).toBe("minimax/h3");
      expect(parsedB?.ttsProvider).toBe("kiosapi_id");
      expect(parsedB?.ttsModel).toBe("xai/grok-tts");

      // Final Video Library propagates BOTH video and voice provider lineage cleanly
      const libItems = buildFinalVideoLibraryItems({
        runs: [
          {
            id: RUN_ID,
            project_id: PROJECT_ID,
            episode_id: null,
            title: "Episode 01 — Gerbang Senja",
            status: "completed",
            final_video_asset_id: "vid-asset-1",
            teaser_video_asset_id: null,
            diagnostics: { providerSnapshot: snapA },
            completed_at: "2026-12-18T08:00:00.000Z",
            created_at: "2026-12-18T07:50:00.000Z",
          },
        ],
        assets: [
          {
            id: "vid-asset-1",
            project_id: PROJECT_ID,
            episode_id: null,
            asset_type: "assembled_episode",
            storage_bucket: "exports",
            storage_path: `${OWNER_ID}/projects/${PROJECT_ID}/final.mp4`,
            native_resolution: "768P",
            export_resolution: "1080p",
            resolution_disclosure: "Upscaled",
            aspect_ratio: "16:9",
            fps: 24,
            duration_seconds: 30,
            file_size_bytes: 12_000_000,
            has_native_audio: true,
            branding_applied: true,
            archived_at: "2026-12-18T08:00:00.000Z",
            created_at: "2026-12-18T08:00:00.000Z",
          },
        ],
        projects: [
          {
            id: PROJECT_ID,
            series_id: null,
            title: "Episode 01 — Gerbang Senja",
            content_type: "entertainment",
            genres: ["Action"],
            dialogue_language: "id",
            platform: "youtube",
            packaging: { providerConfigSnapshot: snapA },
          },
        ],
        episodes: [],
        series: [],
      });

      expect(libItems).toHaveLength(1);
      expect(libItems[0]?.videoProvider).toBe("kiosapi");
      expect(libItems[0]?.videoModel).toBe("MiniMax-H3");
      expect(libItems[0]?.voiceProvider).toBe("kiosapi_id");
      expect(libItems[0]?.voiceModel).toBe("xai/grok-tts");
    });

    it("reuses identical dialogue synthesis idempotently at Rp 0 (zero double billing) and persists full audio_assets metadata", async () => {
      const uploadedObjects = new Map<string, Uint8Array>();
      const insertedRows: Array<Record<string, unknown>> = [];

      const mockAdmin = {
        from: (table: string) => {
          if (table === "audio_assets") {
            return {
              select: () => ({
                eq: function eq() {
                  return this;
                },
                order: function order() {
                  return this;
                },
                limit: async () => ({ data: insertedRows, error: null }),
              }),
              update: () => ({
                eq: function eq() {
                  return this;
                },
              }),
              insert: (row: Record<string, unknown>) => {
                const stored = {
                  ...row,
                  id: `asset-${insertedRows.length + 1}`,
                  created_at: "2026-12-18T08:00:00.000Z",
                };
                insertedRows.push(stored);
                return {
                  select: () => ({
                    single: async () => ({
                      data: { id: stored.id, created_at: stored.created_at },
                      error: null,
                    }),
                  }),
                };
              },
            };
          }
          // cost_records
          return {
            select: () => ({
              eq: function eq() {
                return this;
              },
              limit: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
            insert: async () => ({ error: null }),
          };
        },
      };

      const store = new SupabaseAudioTakeStore({
        adminClient: mockAdmin as never,
        storage: {
          upload: async ({ path, bytes }) => {
            uploadedObjects.set(path, bytes);
            return {
              bucket: "audio",
              path,
              byteLength: bytes.byteLength,
              contentType: "audio/mpeg",
              sha256Checksum: "mock-sha256-checksum",
            };
          },
          uploadFromFile: vi.fn(),
          download: vi.fn(),
          exists: async ({ path }) => uploadedObjects.has(path),
          createSignedUrl: vi.fn(),
        },
      });

      const mockFetch = createMockFetchMp3({ costIdr: 14, balanceIdr: 25000 });
      const adapter = new KiosApiIdAdapter({ apiKey: "test-idemp", fetchImpl: mockFetch });

      const payload = {
        projectId: PROJECT_ID,
        sceneId: SCENE_ID,
        productionRunId: RUN_ID,
        dialogueLineId: "line-idemp-01",
        characterSlug: "neoz",
        text: "Tetap waspada di sektor utara.",
        language: "id" as const,
        provider: "kiosapi_id" as const,
        modelId: "xai/grok-tts",
        voiceId: "leo",
        responseFormat: "mp3" as const,
      };

      const deps = {
        requireOwner: mockRequireOwner,
        checkRateLimit: mockRateLimit,
        allowPaidVoiceGeneration: true,
        resolveApprovedVoice: async () => ({
          speakerSlug: "neoz",
          speakerName: "Neoz",
          isNpc: false,
          voiceProfileId: PROFILE_ID,
          voiceProfileVersion: 1,
          voiceId: "leo" as const,
          modelId: "xai/grok-tts" as const,
          approvedAt: "2026-12-15T00:00:00.000Z",
          approvedSpeed: 0.96,
          baselineSpeed: 0.96,
        }),
        createStore: () => store,
        createAdapter: () => adapter,
        shouldPersistLogs: () => false,
      };

      // First call generates & persists audio
      const first = await handleProductionVoiceSynthesize(makeJsonPostRequest(payload), deps);
      expect(first.status).toBe(201);
      const firstBody = (await first.json()) as Record<string, unknown>;
      expect(firstBody.deduplicated).toBe(false);
      expect(firstBody.billedCostIdr).toBe(14);
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // Verify audio_assets row contains complete provider & run lineage metadata
      const persistedMeta = insertedRows[0]?.metadata as Record<string, unknown>;
      expect(persistedMeta).toMatchObject({
        provider: "kiosapi_id",
        modelId: "xai/grok-tts",
        voiceId: "leo",
        voiceProfileId: PROFILE_ID,
        characterSlug: "neoz",
        dialogueLineId: "line-idemp-01",
        productionRunId: RUN_ID,
        generationStatus: "completed",
      });

      // Second identical call (retry/replay) reuses idempotent asset at Rp 0 with ZERO upstream calls
      const second = await handleProductionVoiceSynthesize(makeJsonPostRequest(payload), deps);
      expect(second.status).toBe(200);
      const secondBody = (await second.json()) as Record<string, unknown>;
      expect(secondBody.deduplicated).toBe(true);
      expect(secondBody.billedCostIdr).toBe(0);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("builds strict client TTS payload carrying owner-selected provider, modelId, and productionRunId without forbidden fields", () => {
      const cue: ProductionVoiceCueState = {
        sceneId: SCENE_ID,
        sceneNumber: 1,
        sceneTitle: "Opening",
        dialogueLineId: "line-client-1",
        speakerSlug: "yuji",
        speakerName: "Yuji",
        isOfficialMascot: true,
        text: "Serius nih kita berangkat sekarang?",
        charCount: 36,
        language: "id",
        startOffsetSeconds: 1.2,
        offsetMs: 0,
        voiceApproved: true,
        voiceProfileId: PROFILE_ID,
        voiceVersion: 1,
        npcAssignmentId: null,
        lockedVoiceId: "rex",
        lockedModelId: "xai/grok-tts",
        status: "not_created",
        audioAssetId: null,
        storageBucket: null,
        storagePath: null,
        takeVersion: 0,
        totalTakeVersions: 0,
        durationSeconds: null,
        idempotencyHash: null,
        estimatedCostIdr: 18,
        billedCostIdr: null,
        lastDeduplicated: false,
        errorCode: null,
        errorMessage: null,
      };

      const payload = buildProductionVoiceSynthesizePayload({
        projectId: PROJECT_ID,
        productionRunId: RUN_ID,
        provider: "kiosapi_id",
        modelId: "xai/grok-tts",
        cue,
      });

      expect(payload.provider).toBe("kiosapi_id");
      expect(payload.modelId).toBe("xai/grok-tts");
      expect(payload.productionRunId).toBe(RUN_ID);
      expect(payload.voiceId).toBe("rex");
      expect(payload.responseFormat).toBe("mp3");
      expect(productionVoiceSynthesizeSchema.safeParse(payload).success).toBe(true);
      expect("user_id" in payload).toBe(false);
      expect("isMockPreview" in payload).toBe(false);
    });
  });

  describe("6. Security — Owner Auth, Forbidden Overrides & Client Manipulation Rejection", () => {
    it("rejects unauthenticated access to GET /api/voice/providers with zero secret exposure", async () => {
      const req = new NextRequest("http://localhost/api/voice/providers", {
        method: "GET",
      });
      const res = await getVoiceProvidersRoute(req);
      expect([401, 403, 503]).toContain(res.status);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.providers).toBeUndefined();
    });

    it("rejects non-owner callers, client user_id overrides, mock impersonation flags, and paid-gate OFF", async () => {
      // Non-owner rejected (403)
      const nonOwnerRes = await handleProductionVoiceSynthesize(
        makeJsonPostRequest({
          projectId: PROJECT_ID,
          dialogueLineId: "line-sec-1",
          characterSlug: "neoz",
          text: "Halo",
          provider: "kiosapi_id",
          modelId: "xai/grok-tts",
        }),
        {
          requireOwner: async () => ({
            ok: false,
            response: new Response(JSON.stringify({ error: "Forbidden" }), {
              status: 403,
            }) as never,
          }),
        }
      );
      expect(nonOwnerRes.status).toBe(403);

      // Client user_id override rejected (400)
      const userIdOverrideRes = await handleProductionVoiceSynthesize(
        makeJsonPostRequest({
          user_id: "99999999-9999-4999-8999-999999999999",
          projectId: PROJECT_ID,
          dialogueLineId: "line-sec-2",
          characterSlug: "neoz",
          text: "Halo",
        }),
        {
          requireOwner: mockRequireOwner,
          checkRateLimit: mockRateLimit,
          allowPaidVoiceGeneration: true,
        }
      );
      expect(userIdOverrideRes.status).toBe(400);

      // Mock impersonation field rejected by strict schema (400)
      const mockSpoofRes = await handleProductionVoiceSynthesize(
        makeJsonPostRequest({
          projectId: PROJECT_ID,
          dialogueLineId: "line-sec-3",
          characterSlug: "neoz",
          text: "Halo",
          isMockPreview: true,
        }),
        {
          requireOwner: mockRequireOwner,
          checkRateLimit: mockRateLimit,
          allowPaidVoiceGeneration: true,
        }
      );
      expect(mockSpoofRes.status).toBe(400);

      // Paid voice gate OFF fails closed (403) BEFORE any DB/TTS call
      const paidOffRes = await handleProductionVoiceSynthesize(
        makeJsonPostRequest({
          projectId: PROJECT_ID,
          dialogueLineId: "line-sec-4",
          characterSlug: "neoz",
          text: "Halo",
          provider: "kiosapi_id",
          modelId: "xai/grok-tts",
        }),
        {
          requireOwner: mockRequireOwner,
          checkRateLimit: mockRateLimit,
          allowPaidVoiceGeneration: false,
        }
      );
      expect(paidOffRes.status).toBe(403);

      // Manipulated unknown provider rejected by schema (400)
      const fakeProviderRes = await handleProductionVoiceSynthesize(
        makeJsonPostRequest({
          projectId: PROJECT_ID,
          dialogueLineId: "line-sec-5",
          characterSlug: "neoz",
          text: "Halo",
          provider: "elevenlabs",
          modelId: "eleven_v3",
        }),
        {
          requireOwner: mockRequireOwner,
          checkRateLimit: mockRateLimit,
          allowPaidVoiceGeneration: true,
        }
      );
      expect(fakeProviderRes.status).toBe(400);
    });
  });
});
