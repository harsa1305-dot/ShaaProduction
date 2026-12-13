import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GET as getHealth } from "@/app/api/health/route";
import { ProductionVoiceTtsPanel } from "@/components/ProductionVoiceTtsPanel";
import { VoiceApprovalWorkflowBoard } from "@/components/VoiceApprovalWorkflowBoard";
import { getKiosApiIdConfig, KIOSAPI_ID_DEFAULTS } from "@/lib/env";
import {
  calculateKiosApiIdTtsCostIdr,
  createKiosApiIdAdapter,
  getUnifiedVoiceEngineCapabilityStatus,
  isVoiceIdCompatibleWithModel,
  KIOSAPI_ID_GROK_VOICE_PRESETS,
  KIOSAPI_ID_INDONESIAN_VOICE_PRESETS,
  KIOSAPI_ID_TTS_IDR_PER_1K_CHARS,
  PRIMARY_TTS_MODEL_ID,
  ProviderError,
} from "@/lib/providers";
import type { ProductionRoomSnapshot } from "@/lib/production/types";
import {
  buildInitialMascotVoiceBible,
  executeVoiceAudition,
  MASCOT_AUDITION_SHORTLISTS,
  VOICE_TTS_MODELS,
} from "@/lib/voice";

const OWNER_ID = "00000000-0000-0000-0000-000000000001";

/** Minimal valid MPEG-1 Layer III MP3 frame (ID3v2 + sync header) for mock tests. */
function makeMinimalValidMp3Bytes(): Uint8Array {
  return new Uint8Array([
    0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0xff, 0xfb, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
}

describe("Phase 18 — Grok TTS (xai/grok-tts) Migration via Kiosapi.id", () => {
  it("configures xai/grok-tts as primary voice model (Rp 500/1k) while preserving MiniMax H3 video & legacy MiniMax Speech 2.8", async () => {
    expect(PRIMARY_TTS_MODEL_ID).toBe("xai/grok-tts");
    expect(KIOSAPI_ID_DEFAULTS.ttsModel).toBe("xai/grok-tts");
    expect(KIOSAPI_ID_DEFAULTS.legacyTtsTurboModel).toBe("minimax/speech-2.8-turbo");
    expect(KIOSAPI_ID_DEFAULTS.ttsHdModel).toBe("minimax/speech-2.8-hd");
    expect(KIOSAPI_ID_DEFAULTS.videoModel).toBe("minimax/h3");
    expect(KIOSAPI_ID_DEFAULTS.videoI2vModel).toBe("minimax/h3-i2v");

    const cfg = getKiosApiIdConfig({ KIOS_ID_API_KEY: "kios_live_test_key_12345678" });
    expect(cfg?.ttsModel).toBe("xai/grok-tts");
    expect(cfg?.videoModel).toBe("minimax/h3");

    // Pricing: Rp 500/1k for xai/grok-tts, preserved legacy rates
    expect(KIOSAPI_ID_TTS_IDR_PER_1K_CHARS["xai/grok-tts"]).toBe(500);
    expect(KIOSAPI_ID_TTS_IDR_PER_1K_CHARS["minimax/speech-2.8-turbo"]).toBe(2500);
    expect(KIOSAPI_ID_TTS_IDR_PER_1K_CHARS["minimax/speech-2.8-hd"]).toBe(4000);

    const grok1k = calculateKiosApiIdTtsCostIdr({ inputChars: 1000 });
    expect(grok1k.unitPriceIdr).toBe(500);
    expect(grok1k.netIdr).toBe(500);

    // Active catalog exposes ONLY xai/grok-tts
    expect(VOICE_TTS_MODELS.map((m) => m.id)).toEqual(["xai/grok-tts"]);

    const caps = getUnifiedVoiceEngineCapabilityStatus(true);
    expect(caps.primaryVoiceProvider).toBe("kiosapi_id");
    expect(caps.primaryModel).toBe("xai/grok-tts");
    expect(caps.pricingIdrPer1kChars.grokTts).toBe(500);
    expect(caps.legacyModels).toEqual(["minimax/speech-2.8-turbo", "minimax/speech-2.8-hd"]);

    // /api/health confirms Grok TTS voice + MiniMax H3 video
    const healthRes = await getHealth();
    const healthJson = (await healthRes.json()) as {
      config: {
        primaryVoiceProvider: string;
        primaryVoiceModel: string;
        primaryVideoProvider: string;
        primaryVideoModel: string;
      };
    };
    expect(healthJson.config.primaryVoiceProvider).toBe("kiosapi_id");
    expect(healthJson.config.primaryVoiceModel).toBe("xai/grok-tts");
    expect(healthJson.config.primaryVideoProvider).toBe("kiosapi");
    expect(healthJson.config.primaryVideoModel).toBe("MiniMax-H3");
  });

  it("enforces strict model-to-voice preset compatibility (NEVER sends MiniMax presets to Grok TTS or vice versa)", async () => {
    expect(KIOSAPI_ID_GROK_VOICE_PRESETS.map((p) => p.id)).toEqual([
      "leo",
      "ara",
      "rex",
      "eve",
      "sal",
    ]);
    expect(KIOSAPI_ID_INDONESIAN_VOICE_PRESETS).toHaveLength(9);

    expect(isVoiceIdCompatibleWithModel("leo", "xai/grok-tts")).toBe(true);
    expect(isVoiceIdCompatibleWithModel("ara", "xai/grok-tts")).toBe(true);
    expect(isVoiceIdCompatibleWithModel("rex", "xai/grok-tts")).toBe(true);
    expect(isVoiceIdCompatibleWithModel("Indonesian_BossyLeader", "xai/grok-tts")).toBe(false);
    expect(isVoiceIdCompatibleWithModel("Indonesian_CalmWoman", "xai/grok-tts")).toBe(false);
    expect(isVoiceIdCompatibleWithModel("leo", "minimax/speech-2.8-turbo")).toBe(false);
    expect(isVoiceIdCompatibleWithModel("Indonesian_CalmWoman", "minimax/speech-2.8-turbo")).toBe(
      true
    );

    const fetchMock = vi.fn();
    const adapter = createKiosApiIdAdapter({
      apiKey: "kios_live_test_key_12345678",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(
      adapter.synthesizeSpeech({
        input: "Halo dunia",
        voice: "Indonesian_BossyLeader",
        model: "xai/grok-tts",
      })
    ).rejects.toMatchObject({ code: "INVALID_VOICE_ID" });

    await expect(
      adapter.synthesizeSpeech({
        input: "Halo dunia",
        voice: "leo",
        model: "minimax/speech-2.8-turbo",
      })
    ).rejects.toMatchObject({ code: "INVALID_VOICE_ID" });

    // ZERO outbound network calls made for incompatible presets
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("builds exact xai/grok-tts payload with language='id', reads X-Kiosapi-Cost-IDR & requestId, validates MP3 magic bytes, and NEVER retries or falls back to MiniMax", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const fetchOk = vi.fn(async (_url: string, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return new Response(Buffer.from(makeMinimalValidMp3Bytes()), {
        status: 200,
        headers: {
          "content-type": "audio/mpeg",
          "x-kiosapi-cost-idr": "500",
          "x-kiosapi-balance-idr": "399000",
          "x-request-id": "req-grok-neoz-001",
        },
      });
    });

    const adapter = createKiosApiIdAdapter({
      apiKey: "kios_live_test_key_12345678",
      fetchImpl: fetchOk as unknown as typeof fetch,
    });

    const res = await adapter.synthesizeSpeech({
      input: "Jangan bergerak gegabah.",
      voice: "leo",
      language: "id",
      speed: 0.94,
    });

    expect(fetchOk).toHaveBeenCalledTimes(1);
    expect(capturedBodies[0]).toEqual({
      model: "xai/grok-tts",
      input: "Jangan bergerak gegabah.",
      voice: "leo",
      language: "id",
      option: "standard",
      response_format: "mp3",
      speed: 0.94,
    });
    expect(res.actualCostIdr).toBe(500);
    expect(res.remainingBalanceIdr).toBe(399000);
    expect(res.requestId).toBe("req-grok-neoz-001");
    expect(res.model).toBe("xai/grok-tts");

    // Error handling: HTTP 502 executes ONCE (maxAttempts = 1) and NEVER falls back to MiniMax
    const fetchFail = vi.fn(async () => {
      return new Response(
        JSON.stringify({ error: { code: "upstream_unavailable", message: "Grok upstream error" } }),
        { status: 502, headers: { "content-type": "application/json", "cf-ray": "ray-grok-502" } }
      );
    });
    const failingAdapter = createKiosApiIdAdapter({
      apiKey: "kios_live_test_key_12345678",
      fetchImpl: fetchFail as unknown as typeof fetch,
    });

    await expect(
      failingAdapter.synthesizeSpeech({ input: "Tes error", voice: "ara" })
    ).rejects.toMatchObject({
      code: "UPSTREAM_UNAVAILABLE",
      httpStatus: 502,
      modelId: "xai/grok-tts",
      requestId: "ray-grok-502",
    });
    expect(fetchFail).toHaveBeenCalledTimes(1);

    // Invalid magic bytes rejected
    const fetchCorrupt = vi.fn(async () => {
      return new Response(new Uint8Array([0x01, 0x02, 0x03, 0x04]), {
        status: 200,
        headers: { "content-type": "audio/mpeg", "x-request-id": "req-corrupt" },
      });
    });
    const corruptAdapter = createKiosApiIdAdapter({
      apiKey: "kios_live_test_key_12345678",
      fetchImpl: fetchCorrupt as unknown as typeof fetch,
    });
    await expect(
      corruptAdapter.synthesizeSpeech({ input: "Tes corrupt", voice: "rex" })
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it("executes Grok TTS auditions for Neoz (leo), Vara (ara), and Yuji (rex) keeping ownerDecision='pending' and grok-tts storage paths", async () => {
    expect(MASCOT_AUDITION_SHORTLISTS.neoz[0]).toBe("leo");
    expect(MASCOT_AUDITION_SHORTLISTS.vara[0]).toBe("ara");
    expect(MASCOT_AUDITION_SHORTLISTS.yuji[0]).toBe("rex");

    const mockAdapter = {
      synthesizeSpeech: vi.fn(async (req: { voice: string; model?: string; input: string }) => ({
        model: req.model ?? "xai/grok-tts",
        voice: req.voice,
        contentType: "audio/mpeg",
        bytes: makeMinimalValidMp3Bytes(),
        byteLength: 20,
        inputChars: req.input.length,
        actualCostIdr: 500,
        remainingBalanceIdr: 399000,
        estimatedCostIdr: 80,
        durationMs: 420,
        requestId: `req-${req.voice}`,
      })),
    };

    const uploaded: string[] = [];
    for (const [slug, name, voiceId] of [
      ["neoz", "Neoz", "leo"],
      ["vara", "Vara", "ara"],
      ["yuji", "Yuji", "rex"],
    ] as const) {
      const result = await executeVoiceAudition(
        OWNER_ID,
        {
          characterSlug: slug,
          characterName: name,
          voiceId,
          modelId: "xai/grok-tts",
          sampleType: "character_script",
          scriptText: "Ini adalah naskah audisi karakter Bahasa Indonesia.",
          language: "id",
          executionMode: "live_paid",
        },
        {
          allowPaidLiveGeneration: true,
          kiosApiIdAdapter: mockAdapter,
          uploadToPrivateAudioStorage: async ({ path: p }) => {
            uploaded.push(p);
          },
        }
      );

      expect(result.record.modelId).toBe("xai/grok-tts");
      expect(result.record.voiceId).toBe(voiceId);
      expect(result.record.actualCostIdr).toBe(500);
      expect(result.record.ownerDecision).toBe("pending");
      expect(result.record.storagePath).toContain(`/auditions/${slug}/grok-tts-${voiceId}-`);
      expect(result.diagnostics?.requestId).toBe(`req-${voiceId}`);
    }
    expect(uploaded).toHaveLength(3);
  });

  it("renders Grok TTS (xai/grok-tts) as active provider in VoiceApprovalWorkflowBoard and ProductionVoiceTtsPanel with zero active MiniMax Speech 2.8 labels", () => {
    const boardHtml = renderToStaticMarkup(
      React.createElement(VoiceApprovalWorkflowBoard, {
        lang: "id",
        paidVoiceGenerationEnabled: true,
        mascotBible: buildInitialMascotVoiceBible(),
        auditions: [],
        npcAssignments: [],
        playbackSessions: {},
        onStartVerifiedPlayback: async () => {},
        onPlaybackEnded: async () => {},
        onRefreshFromDb: async () => null,
        onDeleteNpc: async () => {},
      })
    );

    expect(boardHtml).toContain("Grok TTS (Rp 500/1k)");
    expect(boardHtml).toContain("xai/grok-tts");
    expect(boardHtml).not.toContain("MiniMax Speech 2.8");
    expect(boardHtml).not.toContain("minimax/speech-2.8-turbo");

    const mockSnapshot = {
      paidVideoGenerationEnabled: true,
      paidVoiceGenerationEnabled: true,
      phase4TablesReady: true,
      activeVideoProvider: "kiosapi",
      activeVideoProviderStatus: "primary_active",
      ffmpegAvailable: false,
      ffmpegVersion: null,
      ffmpegInstallHint: "",
      availableProjects: [],
      stage3CreativeApprovalStatus: "approved",
      stage4CharactersApproved: true,
      project: {
        id: "3d8d0ff7-6e41-4fdc-ae46-7cccd2d2a3fe",
        title: "Test",
        episodeTitle: null,
        episodeNumber: 1,
        storySummary: "Test",
        genres: [],
        platform: "youtube",
        presenterSlug: "neoz",
        dialogueLanguage: "id",
        aspectRatio: "16:9",
        targetResolution: "1080p",
        targetDurationSeconds: 18,
      },
      scenes: [],
      characters: [],
      approval: null,
      estimate: null,
      activeRun: null,
      clips: [],
      timeline: null,
      finalVideoAsset: null,
      teaserVideoAsset: null,
      subtitleStoragePath: null,
      publishingPackage: null,
      voiceAudioTakes: [],
      voiceReadiness: { ready: false, status: "voice_approval_required", missingSpeakers: ["Neoz"] },
      audioSyncDiagnostics: { targetLufs: -14, warnings: [], errors: [], lipSyncStatus: "data_unavailable" },
    } as ProductionRoomSnapshot;

    const panelHtml = renderToStaticMarkup(
      React.createElement(ProductionVoiceTtsPanel, {
        lang: "id",
        snapshot: mockSnapshot,
      })
    );
    expect(panelHtml).toContain("Grok TTS");
    expect(panelHtml).toContain("xai/grok-tts");
    expect(panelHtml).not.toContain("MiniMax Speech 2.8");
  });

  it("includes additive atomic SQL migration 20261213000012_grok_tts_voice_model_support.sql preserving legacy MiniMax rows", () => {
    const sqlPath = path.resolve(
      process.cwd(),
      "supabase/migrations/20261213000012_grok_tts_voice_model_support.sql"
    );
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toMatch(/\bbegin;/i);
    expect(sql).toMatch(/\bcommit;/i);
    expect(sql).toContain("chk_voice_auditions_model_id");
    expect(sql).toContain("chk_voice_auditions_no_mock_approval");
    expect(sql).toContain("chk_npc_voice_assignments_model_id");
    expect(sql).toContain("'xai/grok-tts'");
    expect(sql).toContain("'minimax/speech-2.8-turbo'");
    expect(sql).toContain("'minimax/speech-2.8-hd'");
    expect(sql).not.toMatch(/\b(delete\s+from|truncate\s+table|drop\s+table)\b/i);
  });
});
