import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { describe, expect, it, vi } from "vitest";
import type { ProductionStoragePort } from "@/lib/production/storage-service";
import { KiosApiIdAdapter } from "@/lib/providers/kiosapi-id";
import {
  InMemoryAudioTakeStore,
  PAID_VOICE_GENERATION_ENABLED,
  probeMp3AudioBytes,
  synthesizeOrReuseAudioTake,
} from "@/lib/voice";
import { handleProductionVoiceSynthesize } from "@/lib/voice/production-tts-handler";
import {
  resolveApprovedVoiceForProductionSynthesis,
  SupabaseAudioTakeStore,
} from "@/lib/voice/supabase-audio-take-store";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const EPISODE_ID = "33333333-3333-4333-8333-333333333333";
const SCENE_ID = "44444444-4444-4444-8444-444444444444";
const NEOZ_CHAR_ID = "55555555-5555-4555-8555-555555555555";
const NEOZ_PROFILE_ID = "66666666-6666-4666-8666-666666666666";
const VARA_CHAR_ID = "77777777-7777-4777-8777-777777777777";
const VARA_PROFILE_ID = "88888888-8888-4888-8888-888888888888";

/**
 * Builds valid MPEG-1 Layer III CBR 128kbps @ 44100Hz frames (417 bytes/frame, ~26.122ms/frame)
 * with optional ID3v2 header, Xing/VBRI VBR headers, and trailing ID3v1 TAG block.
 */
function buildSyntheticMp3(options: {
  frames?: number;
  withId3v2?: boolean;
  withId3v1Tail?: boolean;
  xingTotalFrames?: number;
  vbriTotalFrames?: number;
} = {}): Uint8Array {
  const frameCount = options.frames ?? 40;
  const frameLen = 417; // MPEG1 Layer III, 128kbps, 44100Hz, no padding
  const id3v2Len = options.withId3v2 ? 20 : 0;
  const id3v1Len = options.withId3v1Tail ? 128 : 0;
  const totalLen = id3v2Len + frameCount * frameLen + id3v1Len;
  const out = new Uint8Array(totalLen);

  let offset = 0;
  if (options.withId3v2) {
    out[0] = 0x49; // 'I'
    out[1] = 0x44; // 'D'
    out[2] = 0x33; // '3'
    out[3] = 0x03; // v2.3
    out[4] = 0x00;
    out[5] = 0x00;
    // Syncsafe size = 10 bytes body
    out[9] = 10;
    offset = 20;
  }

  for (let f = 0; f < frameCount; f += 1) {
    const base = offset + f * frameLen;
    out[base] = 0xff;
    out[base + 1] = 0xfb; // MPEG1 Layer III, no CRC
    out[base + 2] = 0x90; // 128kbps, 44100Hz, no padding
    out[base + 3] = 0xc4; // mono (sideInfo = 17 bytes)
  }

  if (options.xingTotalFrames && options.xingTotalFrames > 0) {
    // Frame 0 + 4-byte header + 17-byte mono side info = offset + 21
    const xingOff = offset + 21;
    out[xingOff] = 0x58; // 'X'
    out[xingOff + 1] = 0x69; // 'i'
    out[xingOff + 2] = 0x6e; // 'n'
    out[xingOff + 3] = 0x67; // 'g'
    const view = new DataView(out.buffer);
    view.setUint32(xingOff + 4, 0x01, false); // frames flag
    view.setUint32(xingOff + 8, options.xingTotalFrames, false);
  } else if (options.vbriTotalFrames && options.vbriTotalFrames > 0) {
    const vbriOff = offset + 4 + 32;
    out[vbriOff] = 0x56; // 'V'
    out[vbriOff + 1] = 0x42; // 'B'
    out[vbriOff + 2] = 0x52; // 'R'
    out[vbriOff + 3] = 0x49; // 'I'
    const view = new DataView(out.buffer);
    view.setUint32(vbriOff + 14, options.vbriTotalFrames, false);
  }

  if (options.withId3v1Tail) {
    const tail = totalLen - 128;
    out[tail] = 0x54; // 'T'
    out[tail + 1] = 0x41; // 'A'
    out[tail + 2] = 0x47; // 'G'
  }

  return out;
}

/**
 * 100% isolated in-memory Supabase + Private Storage test harness.
 * Zero network calls, zero real Supabase connections, zero paid API calls.
 */
function createMockSupabaseHarness(options: {
  neozLocked?: boolean;
  varaLocked?: boolean;
  neozVoiceId?: string;
  varaVoiceId?: string;
  npcRows?: Array<Record<string, unknown>>;
} = {}) {
  const tables: Record<string, Array<Record<string, unknown>>> = {
    projects: [{ id: PROJECT_ID, user_id: OWNER_ID }],
    episodes: [{ id: EPISODE_ID, project_id: PROJECT_ID, user_id: OWNER_ID }],
    scenes: [{ id: SCENE_ID, project_id: PROJECT_ID, user_id: OWNER_ID }],
    characters: [
      { id: NEOZ_CHAR_ID, user_id: OWNER_ID, slug: "neoz", name: "Neoz", is_official_mascot: true },
      { id: VARA_CHAR_ID, user_id: OWNER_ID, slug: "vara", name: "Vara", is_official_mascot: true },
    ],
    voice_profiles: [
      ...(options.neozLocked !== false
        ? [
            {
              id: NEOZ_PROFILE_ID,
              user_id: OWNER_ID,
              character_id: NEOZ_CHAR_ID,
              character_name: "Neoz",
              version: 2,
              provider: "kiosapi_id",
              model_id: "minimax/speech-2.8-turbo",
              provider_voice_id: options.neozVoiceId ?? "Indonesian_BossyLeader",
              is_locked: true,
              approved_status: "approved",
              approved_at: "2026-12-10T00:00:00.000Z",
            },
          ]
        : []),
      ...(options.varaLocked
        ? [
            {
              id: VARA_PROFILE_ID,
              user_id: OWNER_ID,
              character_id: VARA_CHAR_ID,
              character_name: "Vara",
              version: 1,
              provider: "kiosapi_id",
              model_id: "minimax/speech-2.8-hd",
              provider_voice_id: options.varaVoiceId ?? "Indonesian_CalmWoman",
              is_locked: true,
              approved_status: "approved",
              approved_at: "2026-12-10T01:00:00.000Z",
            },
          ]
        : []),
    ],
    npc_voice_assignments: options.npcRows ?? [],
    audio_assets: [],
    cost_records: [],
  };

  let seq = 0;

  function matchesFilter(row: Record<string, unknown>, col: string, val: unknown): boolean {
    if (col.includes("->>")) {
      const [jsonCol, key] = col.split("->>");
      const obj = row[jsonCol!];
      if (!obj || typeof obj !== "object") return false;
      return String((obj as Record<string, unknown>)[key!] ?? "") === String(val);
    }
    return row[col] === val;
  }

  function makeQuery(table: string) {
    const filters: Array<{ col: string; val: unknown }> = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let limitCount: number | null = null;
    let pendingUpdate: Record<string, unknown> | null = null;
    let pendingInsert: Record<string, unknown> | null = null;

    const executeSelect = () => {
      let rows = [...(tables[table] ?? [])].filter((r) =>
        filters.every((f) => matchesFilter(r, f.col, f.val))
      );
      if (orderCol) {
        const col = orderCol;
        rows.sort((a, b) => {
          const av = a[col];
          const bv = b[col];
          if (typeof av === "number" && typeof bv === "number") {
            return orderAsc ? av - bv : bv - av;
          }
          return orderAsc
            ? String(av ?? "").localeCompare(String(bv ?? ""))
            : String(bv ?? "").localeCompare(String(av ?? ""));
        });
      }
      if (limitCount !== null) {
        rows = rows.slice(0, limitCount);
      }
      return rows;
    };

    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (col: string, val: unknown) => {
        filters.push({ col, val });
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      limit: (n: number) => {
        limitCount = n;
        return builder;
      },
      update: (patch: Record<string, unknown>) => {
        pendingUpdate = patch;
        return builder;
      },
      insert: (row: Record<string, unknown>) => {
        pendingInsert = row;
        return builder;
      },
      maybeSingle: async () => {
        const rows = executeSelect();
        return { data: rows[0] ?? null, error: null };
      },
      single: async () => {
        if (pendingInsert) {
          seq += 1;
          const created = {
            id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(seq).padStart(12, "0")}`,
            created_at: new Date(1796940000000 + seq * 1000).toISOString(),
            ...pendingInsert,
          };
          tables[table]!.push(created);
          pendingInsert = null;
          return { data: created, error: null };
        }
        const rows = executeSelect();
        return { data: rows[0] ?? null, error: null };
      },
      then: (resolve: (value: unknown) => void) => {
        if (pendingInsert) {
          seq += 1;
          const created = {
            id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(seq).padStart(12, "0")}`,
            created_at: new Date(1796940000000 + seq * 1000).toISOString(),
            ...pendingInsert,
          };
          tables[table]!.push(created);
          pendingInsert = null;
          resolve({ data: [created], error: null });
          return;
        }
        if (pendingUpdate) {
          const patch = pendingUpdate;
          pendingUpdate = null;
          const matched = (tables[table] ?? []).filter((r) =>
            filters.every((f) => matchesFilter(r, f.col, f.val))
          );
          for (const row of matched) {
            Object.assign(row, patch);
          }
          resolve({ data: matched, error: null });
          return;
        }
        resolve({ data: executeSelect(), error: null });
      },
    };
    return builder;
  }

  const adminClient = {
    from: (table: string) => makeQuery(table),
  } as unknown as SupabaseClient;

  const blobs = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const uploadSpy = vi.fn(
    async (params: {
      ownerId: string;
      bucket: "clips" | "audio" | "subtitles" | "exports" | "mascots" | "references";
      path: string;
      bytes: Uint8Array;
      contentType: string;
      upsert?: boolean;
    }) => {
      const key = `${params.bucket}/${params.path}`;
      if (params.upsert === false && blobs.has(key)) {
        throw new Error(`Duplicate storage object rejected: ${key}`);
      }
      blobs.set(key, { bytes: params.bytes, contentType: params.contentType });
      return {
        bucket: params.bucket,
        path: params.path,
        byteLength: params.bytes.byteLength,
        contentType: params.contentType,
        sha256Checksum: "a".repeat(64),
      };
    }
  );

  const storage: ProductionStoragePort = {
    upload: uploadSpy,
    async download({ bucket, path }) {
      const hit = blobs.get(`${bucket}/${path}`);
      if (!hit) throw new Error("Missing object");
      return { bytes: hit.bytes, byteLength: hit.bytes.byteLength };
    },
    async createSignedUrl({ bucket, path }) {
      return {
        bucket,
        path,
        signedUrl: `https://staging.example.supabase.co/signed/${path}`,
        expiresInSeconds: 300,
        expiresAt: new Date().toISOString(),
      };
    },
    async exists({ bucket, path }) {
      return blobs.has(`${bucket}/${path}`);
    },
  };

  return { adminClient, storage, tables, blobs, uploadSpy };
}

const ALLOW_RATE_LIMIT = () => ({
  allowed: true as const,
  limit: 20,
  remaining: 19,
  retryAfterSec: 0,
});

function makeRequest(body: Record<string, unknown>) {
  return new NextRequest("http://localhost/api/production/voice/synthesize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Prioritas P0 — Production TTS Pipeline (KiosAPI.id MiniMax Speech 2.8, Isolated Mock Tests, Rp 0)", () => {
  it("1. keeps PAID_VOICE_GENERATION_ENABLED=false and fails closed on POST /api/production/voice/synthesize (owner-only, anti-spoofing, anti-mock)", async () => {
    expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);

    const resolveSpy = vi.fn();
    const storeSpy = vi.fn();
    const adapterSpy = vi.fn();

    // 1a. Unauthenticated -> 401
    const unauth = await handleProductionVoiceSynthesize(
      makeRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "s1-l1",
        characterSlug: "neoz",
        text: "Jangan gegabah.",
      }),
      {
        requireOwner: async () => ({
          ok: false,
          response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
        }),
        resolveApprovedVoice: resolveSpy,
        createStore: storeSpy,
        createAdapter: adapterSpy,
      }
    );
    expect(unauth.status).toBe(401);

    // 1b. Non-owner -> 403
    const nonOwner = await handleProductionVoiceSynthesize(
      makeRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "s1-l1",
        characterSlug: "neoz",
        text: "Jangan gegabah.",
      }),
      {
        requireOwner: async () => ({
          ok: false,
          response: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
        }),
        resolveApprovedVoice: resolveSpy,
        createStore: storeSpy,
        createAdapter: adapterSpy,
      }
    );
    expect(nonOwner.status).toBe(403);

    const verifiedOwner = async () => ({
      ok: true as const,
      ownerId: OWNER_ID,
      ownerEmail: "owner@shaa.local",
    });

    // 1c. Client user_id spoofing -> 400
    const spoof = await handleProductionVoiceSynthesize(
      makeRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "s1-l1",
        characterSlug: "neoz",
        text: "Jangan gegabah.",
        user_id: "99999999-9999-4999-8999-999999999999",
      }),
      {
        requireOwner: verifiedOwner,
        checkRateLimit: ALLOW_RATE_LIMIT,
        resolveApprovedVoice: resolveSpy,
      }
    );
    expect(spoof.status).toBe(400);

    // 1d. Mock / non-MP3 payload injection rejected by strict schema -> 400
    const mockAttempt = await handleProductionVoiceSynthesize(
      makeRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "s1-l1",
        characterSlug: "neoz",
        text: "Jangan gegabah.",
        executionMode: "mock_preview",
      }),
      {
        requireOwner: verifiedOwner,
        checkRateLimit: ALLOW_RATE_LIMIT,
        resolveApprovedVoice: resolveSpy,
      }
    );
    expect(mockAttempt.status).toBe(400);

    // 1e. Default PAID_VOICE_GENERATION_ENABLED=false -> fail-closed 403 BEFORE any DB/Storage/TTS call
    const paidBlocked = await handleProductionVoiceSynthesize(
      makeRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "s1-l1",
        characterSlug: "neoz",
        text: "Jangan gegabah.",
      }),
      {
        requireOwner: verifiedOwner,
        checkRateLimit: ALLOW_RATE_LIMIT,
        resolveApprovedVoice: resolveSpy,
        createStore: storeSpy,
        createAdapter: adapterSpy,
      }
    );
    expect(paidBlocked.status).toBe(403);
    expect(paidBlocked.headers.get("Cache-Control")).toBe("private, no-store");
    const blockedBody = (await paidBlocked.json()) as {
      code: string;
      paidVoiceGenerationEnabled: boolean;
    };
    expect(blockedBody.code).toBe("UNSUPPORTED_CAPABILITY");
    expect(blockedBody.paidVoiceGenerationEnabled).toBe(false);
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(storeSpy).not.toHaveBeenCalled();
    expect(adapterSpy).not.toHaveBeenCalled();
  });

  it("2. accurately probes MP3 duration (ID3v2+CBR+ID3v1, Xing VBR, VBRI VBR), defaults responseFormat to mp3, and rejects corrupt MP3 payloads", async () => {
    // CBR + ID3v2 + trailing ID3v1 TAG (50 frames * 1152 / 44100 = 1306ms)
    const cbrMp3 = buildSyntheticMp3({ frames: 50, withId3v2: true, withId3v1Tail: true });
    const cbrProbe = probeMp3AudioBytes(cbrMp3);
    expect(cbrProbe.valid).toBe(true);
    expect(cbrProbe.frameCount).toBe(50);
    expect(cbrProbe.sampleRateHz).toBe(44100);
    expect(cbrProbe.bitrateKbps).toBe(128);
    expect(cbrProbe.vbrMode).toBe("cbr_walk");
    expect(cbrProbe.durationMs).toBe(1306);

    // Xing VBR header (100 frames * 1152 / 44100 = 2612ms)
    const xingMp3 = buildSyntheticMp3({ frames: 4, withId3v2: true, xingTotalFrames: 100 });
    const xingProbe = probeMp3AudioBytes(xingMp3);
    expect(xingProbe.valid).toBe(true);
    expect(xingProbe.vbrMode).toBe("xing");
    expect(xingProbe.frameCount).toBe(100);
    expect(xingProbe.durationMs).toBe(2612);

    // Fraunhofer VBRI VBR header (80 frames * 1152 / 44100 = 2090ms)
    const vbriMp3 = buildSyntheticMp3({ frames: 4, vbriTotalFrames: 80 });
    const vbriProbe = probeMp3AudioBytes(vbriMp3);
    expect(vbriProbe.valid).toBe(true);
    expect(vbriProbe.vbrMode).toBe("vbri");
    expect(vbriProbe.frameCount).toBe(80);
    expect(vbriProbe.durationMs).toBe(2090);

    // Corrupt / JSON error disguised as audio/mpeg MUST fail probe & abort upload
    const corruptJson = new Uint8Array(Buffer.from('{"error":"upstream failed"}', "utf8"));
    expect(probeMp3AudioBytes(corruptJson).valid).toBe(false);

    const store = new InMemoryAudioTakeStore();
    let capturedFormat: string | undefined;
    const corruptAdapter = {
      synthesizeSpeech: vi.fn(async (req: { responseFormat?: string }) => {
        capturedFormat = req.responseFormat;
        return {
          model: "minimax/speech-2.8-turbo",
          voice: "Indonesian_BossyLeader",
          contentType: "audio/mpeg",
          bytes: corruptJson,
          byteLength: corruptJson.byteLength,
          inputChars: 20,
          actualCostIdr: 50,
          remainingBalanceIdr: 49950,
          estimatedCostIdr: 50,
          durationMs: 40,
        };
      }),
    } as unknown as KiosApiIdAdapter;

    await expect(
      synthesizeOrReuseAudioTake(
        {
          userId: OWNER_ID,
          projectId: PROJECT_ID,
          dialogueLineId: "cue-corrupt",
          characterSlug: "neoz",
          voiceId: "Indonesian_BossyLeader",
          modelId: "minimax/speech-2.8-turbo",
          text: "Tes audio korup.",
          executionMode: "live_paid",
          maxCapIdr: 500,
        },
        {
          store,
          kiosApiIdAdapter: corruptAdapter,
          allowLivePaidOverride: true,
        }
      )
    ).rejects.toThrow(/invalid or unreadable MP3/i);

    // Default responseFormat MUST be "mp3" and corrupt audio MUST NOT be stored
    expect(capturedFormat).toBe("mp3");
    expect(await store.listTakesForCue(OWNER_ID, PROJECT_ID, "cue-corrupt")).toHaveLength(0);
    expect(store.getBillingCount()).toBe(0);
  });

  it("3. persists MP3 via SupabaseAudioTakeStore to private audio bucket & audio_assets, enforces Voice Bible lock, idempotency reuse (Rp 0), actual header cost, and FFmpeg Worker payload", async () => {
    const harness = createMockSupabaseHarness({ neozLocked: true, varaLocked: false });
    const mp3Bytes = buildSyntheticMp3({ frames: 60, withId3v2: true }); // ~1567ms
    const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const parsedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      fetchCalls.push({ url: String(input), body: parsedBody });
      return new Response(Buffer.from(mp3Bytes), {
        status: 200,
        headers: {
          "Content-Type": "audio/mpeg",
          "X-Kiosapi-Cost-IDR": "78.5",
          "X-Kiosapi-Balance-IDR": "49921.5",
        },
      });
    };

    const adapter = new KiosApiIdAdapter({
      apiKey: "kios_test_isolated_key_1234567890",
      fetchImpl: mockFetch,
    });
    const store = new SupabaseAudioTakeStore({
      adminClient: harness.adminClient,
      storage: harness.storage,
    });

    const commonDeps = {
      requireOwner: async () => ({
        ok: true as const,
        ownerId: OWNER_ID,
        ownerEmail: "owner@shaa.local",
      }),
      checkRateLimit: ALLOW_RATE_LIMIT,
      allowPaidVoiceGeneration: true,
      resolveApprovedVoice: (p: Parameters<typeof resolveApprovedVoiceForProductionSynthesis>[0]) =>
        resolveApprovedVoiceForProductionSynthesis(p, { adminClient: harness.adminClient }),
      createStore: () => store,
      createAdapter: () => adapter,
      getSpendingCapIdr: () => 5000,
      shouldPersistLogs: () => false,
    };

    // 3a. Unlocked mascot (Vara) -> rejected 409 TASK_NOT_READY (never auto-selects fallback!)
    const unapprovedRes = await handleProductionVoiceSynthesize(
      makeRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "s1-vara-1",
        characterSlug: "vara",
        text: "Tenang saja, kita masih punya waktu.",
      }),
      commonDeps
    );
    expect(unapprovedRes.status).toBe(409);
    expect(fetchCalls).toHaveLength(0);

    // 3b. Attempt to override locked Neoz voice -> rejected 400 VALIDATION_ERROR
    const overrideRes = await handleProductionVoiceSynthesize(
      makeRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "s1-neoz-1",
        characterSlug: "neoz",
        voiceId: "Indonesian_CaringMan",
        text: "Jangan bergerak gegabah.",
      }),
      commonDeps
    );
    expect(overrideRes.status).toBe(400);
    expect(fetchCalls).toHaveLength(0);

    // 3c. Approved locked Neoz synthesis -> 201, exact MP3 duration, exact X-Kiosapi-Cost-IDR, FFmpeg-compatible payload
    const firstRes = await handleProductionVoiceSynthesize(
      makeRequest({
        projectId: PROJECT_ID,
        episodeId: EPISODE_ID,
        sceneId: SCENE_ID,
        dialogueLineId: "s1-neoz-1",
        characterSlug: "neoz",
        text: "Jangan bergerak gegabah. Tetap di belakangku.",
        language: "id",
        startOffsetSeconds: 1.5,
        expressive: {
          emotion: "cold",
          pauseBeforeMs: 120,
          interruptionMode: "tight_turn",
        },
        maxCapIdr: 500,
      }),
      commonDeps
    );
    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as {
      ok: boolean;
      deduplicated: boolean;
      audioAssetId: string;
      storageBucket: string;
      storagePath: string;
      voiceId: string;
      modelId: string;
      voiceProfileId: string;
      voiceProfileVersion: number;
      takeVersion: number;
      durationMs: number;
      billedCostIdr: number;
      remainingBalanceIdr: number;
      costHeaderVerified: boolean;
      billingRecorded: boolean;
      isMockPreview: boolean;
      ffmpegAudioTrackPayload: {
        kind: string;
        bucket: string;
        path: string;
        startOffsetSeconds: number;
        offsetMs: number;
        volume: number;
        muted: boolean;
      };
    };
    expect(firstBody.ok).toBe(true);
    expect(firstBody.deduplicated).toBe(false);
    expect(firstBody.storageBucket).toBe("audio");
    expect(firstBody.storagePath.startsWith(`${OWNER_ID}/projects/${PROJECT_ID}/`)).toBe(true);
    expect(firstBody.storagePath.endsWith(".mp3")).toBe(true);
    expect(firstBody.voiceId).toBe("Indonesian_BossyLeader");
    expect(firstBody.modelId).toBe("minimax/speech-2.8-turbo");
    expect(firstBody.voiceProfileId).toBe(NEOZ_PROFILE_ID);
    expect(firstBody.voiceProfileVersion).toBe(2);
    expect(firstBody.takeVersion).toBe(1);
    expect(firstBody.durationMs).toBe(1567);
    expect(firstBody.billedCostIdr).toBe(78.5);
    expect(firstBody.remainingBalanceIdr).toBe(49921.5);
    expect(firstBody.costHeaderVerified).toBe(true);
    expect(firstBody.billingRecorded).toBe(true);
    expect(firstBody.isMockPreview).toBe(false);
    expect(firstBody.ffmpegAudioTrackPayload).toEqual(
      expect.objectContaining({
        kind: "voice",
        bucket: "audio",
        path: firstBody.storagePath,
        startOffsetSeconds: 1.5,
        offsetMs: 120,
        muted: false,
      })
    );

    // Verified KiosAPI.id payload uses ONLY OpenAPI-supported fields & response_format="mp3"
    // Neoz canonical baseline speed (0.94) + "cold" emotion delta (-0.08) = 0.86 (clamped within 0.75–1.35)
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]!.body).toEqual({
      model: "minimax/speech-2.8-turbo",
      input: "Jangan bergerak gegabah. Tetap di belakangku.",
      voice: "Indonesian_BossyLeader",
      option: "standard",
      response_format: "mp3",
      speed: 0.86,
    });
    expect(harness.uploadSpy).toHaveBeenCalledTimes(1);
    expect(harness.tables.audio_assets).toHaveLength(1);
    expect(harness.tables.cost_records).toHaveLength(1);
    expect(harness.tables.cost_records[0]!.total_cost_idr).toBe(78.5);

    // 3d. Identical replay -> HTTP 200, deduplicated at Rp 0, ZERO duplicate TTS/Storage/billing
    const replayRes = await handleProductionVoiceSynthesize(
      makeRequest({
        projectId: PROJECT_ID,
        episodeId: EPISODE_ID,
        sceneId: SCENE_ID,
        dialogueLineId: "s1-neoz-1",
        characterSlug: "neoz",
        text: "Jangan  bergerak   gegabah.  Tetap di belakangku.", // normalized whitespace matches hash!
        language: "id",
        startOffsetSeconds: 1.5,
        expressive: {
          emotion: "cold",
          pauseBeforeMs: 120,
          interruptionMode: "tight_turn",
        },
        maxCapIdr: 500,
      }),
      commonDeps
    );
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as {
      deduplicated: boolean;
      audioAssetId: string;
      billedCostIdr: number;
      billingRecorded: boolean;
    };
    expect(replayBody.deduplicated).toBe(true);
    expect(replayBody.audioAssetId).toBe(firstBody.audioAssetId);
    expect(replayBody.billedCostIdr).toBe(0);
    expect(replayBody.billingRecorded).toBe(false);
    expect(fetchCalls).toHaveLength(1);
    expect(harness.uploadSpy).toHaveBeenCalledTimes(1);
    expect(harness.tables.audio_assets).toHaveLength(1);
    expect(harness.tables.cost_records).toHaveLength(1);

    // 3e. Explicit regenerate -> appends v2 while keeping v1 inactive & intact in DB + Storage
    const regenRes = await handleProductionVoiceSynthesize(
      makeRequest({
        projectId: PROJECT_ID,
        episodeId: EPISODE_ID,
        sceneId: SCENE_ID,
        dialogueLineId: "s1-neoz-1",
        characterSlug: "neoz",
        text: "Jangan bergerak gegabah. Tetap di belakangku.",
        language: "id",
        regenerate: true,
        maxCapIdr: 500,
      }),
      commonDeps
    );
    expect(regenRes.status).toBe(201);
    const regenBody = (await regenRes.json()) as { takeVersion: number; deduplicated: boolean };
    expect(regenBody.deduplicated).toBe(false);
    expect(regenBody.takeVersion).toBe(2);
    expect(harness.tables.audio_assets).toHaveLength(2);
    expect(
      (harness.tables.audio_assets[0]!.metadata as Record<string, unknown>).isActiveTake
    ).toBe(false);
    expect(
      (harness.tables.audio_assets[1]!.metadata as Record<string, unknown>).isActiveTake
    ).toBe(true);
    expect(harness.blobs.size).toBe(2);
  });

  it("4. enforces strict anti-mock isolation in SupabaseAudioTakeStore (mock audio can NEVER masquerade as real audio)", async () => {
    const harness = createMockSupabaseHarness({ neozLocked: true });
    const store = new SupabaseAudioTakeStore({
      adminClient: harness.adminClient,
      storage: harness.storage,
    });

    await expect(
      synthesizeOrReuseAudioTake(
        {
          userId: OWNER_ID,
          projectId: PROJECT_ID,
          dialogueLineId: "s1-mock-attempt",
          characterSlug: "neoz",
          voiceId: "Indonesian_BossyLeader",
          modelId: "minimax/speech-2.8-turbo",
          text: "Mock tidak boleh masuk produksi.",
          executionMode: "mock_preview",
        },
        { store }
      )
    ).rejects.toThrow(/mock or unit-test preview audio cannot be stored/i);

    expect(harness.uploadSpy).not.toHaveBeenCalled();
    expect(harness.tables.audio_assets).toHaveLength(0);

    // Even if a legacy poisoned mock row existed in audio_assets, findByIdempotencyHash MUST ignore it
    harness.tables.audio_assets.push({
      id: "poison-mock-1",
      user_id: OWNER_ID,
      project_id: PROJECT_ID,
      asset_type: "voice_track",
      storage_bucket: "audio",
      storage_path: `${OWNER_ID}/projects/${PROJECT_ID}/cues/fake/mock.wav`,
      language: "id",
      duration_seconds: 1,
      metadata: {
        idempotencyHash: "abc123poison",
        voiceId: "Indonesian_BossyLeader",
        isMockPreview: true,
        provider: "mock_preview",
      },
    });

    expect(await store.findByIdempotencyHash(OWNER_ID, "abc123poison")).toBeNull();
  });

  it("5. enforces maxCapIdr + spending controls BEFORE provider call and preserves maxAttempts=1 on provider failures (402 / 504 / 429)", async () => {
    const harness = createMockSupabaseHarness({ neozLocked: true, varaLocked: true });
    const store = new SupabaseAudioTakeStore({
      adminClient: harness.adminClient,
      storage: harness.storage,
    });

    const verifiedDeps = (mockFetch: typeof fetch, spendingCapIdr: number | null = 5000) => ({
      requireOwner: async () => ({
        ok: true as const,
        ownerId: OWNER_ID,
        ownerEmail: "owner@shaa.local",
      }),
      checkRateLimit: ALLOW_RATE_LIMIT,
      allowPaidVoiceGeneration: true,
      resolveApprovedVoice: (p: Parameters<typeof resolveApprovedVoiceForProductionSynthesis>[0]) =>
        resolveApprovedVoiceForProductionSynthesis(p, { adminClient: harness.adminClient }),
      createStore: () => store,
      createAdapter: () =>
        new KiosApiIdAdapter({
          apiKey: "kios_test_isolated_key_1234567890",
          fetchImpl: mockFetch,
        }),
      getSpendingCapIdr: () => spendingCapIdr,
      shouldPersistLogs: () => false,
    });

    // 5a. Exceeds request maxCapIdr (1000 chars HD = Rp 4,000 > cap Rp 1,000) -> 400 BEFORE fetch!
    const capSpy = vi.fn<typeof fetch>();
    const overCap = await handleProductionVoiceSynthesize(
      makeRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "s1-overcap",
        characterSlug: "vara",
        modelId: "minimax/speech-2.8-hd",
        text: "a".repeat(1000),
        maxCapIdr: 1000,
      }),
      verifiedDeps(capSpy)
    );
    expect(overCap.status).toBe(400);
    expect(capSpy).not.toHaveBeenCalled();

    // 5b. Exceeds owner spending control cap (spending cap Rp 500 < request cap Rp 10,000) -> 400 BEFORE fetch!
    const overControl = await handleProductionVoiceSynthesize(
      makeRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "s1-overcontrol",
        characterSlug: "vara",
        modelId: "minimax/speech-2.8-hd",
        text: "b".repeat(500), // Rp 2,000 > Rp 500 spending control
        maxCapIdr: 10_000,
      }),
      verifiedDeps(capSpy, 500)
    );
    expect(overControl.status).toBe(400);
    expect(capSpy).not.toHaveBeenCalled();

    // 5c. Provider 504 timeout -> strictly 1 attempt (maxAttempts=1, zero retry double-billing), HTTP 502, 0 uploads/DB rows
    const timeoutFetch = vi.fn<typeof fetch>(
      async () => new Response("gateway timeout", { status: 504 })
    );
    const timeoutRes = await handleProductionVoiceSynthesize(
      makeRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "s1-timeout",
        characterSlug: "neoz",
        text: "Tes timeout tunggal.",
        maxCapIdr: 1000,
      }),
      verifiedDeps(timeoutFetch)
    );
    expect(timeoutRes.status).toBe(502);
    expect(timeoutFetch).toHaveBeenCalledTimes(1);

    // 5d. Provider 402 insufficient_balance -> strictly 1 attempt, HTTP 402
    const balanceFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ error: { code: "insufficient_balance" } }), { status: 402 })
    );
    const balanceRes = await handleProductionVoiceSynthesize(
      makeRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "s1-balance",
        characterSlug: "neoz",
        text: "Tes saldo habis.",
        maxCapIdr: 1000,
      }),
      verifiedDeps(balanceFetch)
    );
    expect(balanceRes.status).toBe(402);
    expect(balanceFetch).toHaveBeenCalledTimes(1);

    // 5e. Provider 429 rate limit -> strictly 1 attempt, HTTP 429
    const rateFetch = vi.fn<typeof fetch>(
      async () => new Response("rate_limit_exceeded", { status: 429 })
    );
    const rateRes = await handleProductionVoiceSynthesize(
      makeRequest({
        projectId: PROJECT_ID,
        dialogueLineId: "s1-rate",
        characterSlug: "neoz",
        text: "Tes rate limit.",
        maxCapIdr: 1000,
      }),
      verifiedDeps(rateFetch)
    );
    expect(rateRes.status).toBe(429);
    expect(rateFetch).toHaveBeenCalledTimes(1);

    expect(harness.uploadSpy).not.toHaveBeenCalled();
    expect(harness.tables.audio_assets).toHaveLength(0);
    expect(harness.tables.cost_records).toHaveLength(0);
  });
});
